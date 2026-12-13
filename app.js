'use strict';

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/drive.appdata',
].join(' ');
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UP = 'https://www.googleapis.com/upload/drive/v3';
const CAL = 'https://www.googleapis.com/calendar/v3';
const TASKS = 'https://tasks.googleapis.com/tasks/v1';
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const DAYS = 7;
const PALETTE = ['#6366f1', '#ec4899', '#f59e0b', '#10b981', '#06b6d4', '#ef4444', '#8b5cf6', '#84cc16'];
const enc = encodeURIComponent;

const state = {
  token: null, expires: 0, view: 'today', addType: 'event',
  calendars: [], events: [], tasks: [], loaded: false, loading: false,
  group: null,        // filtro de grupo ativo
  expandedDay: null,  // dia aberto na vista Semana (yyyy-mm-dd)
  dayOffset: 0,       // dia mostrado na aba Hoje (0 = hoje)
  weekOffset: 0,      // semana visível no calendário (0 = a semana de hoje, de segunda a domingo)
  calFrom: -1,        // primeira semana carregada no calendário (relativa à de hoje)
  calTo: 5,           // última semana carregada
  detail: null,       // { kind: 'event'|'task', key }
  editing: null,      // { kind, e|t } quando o formulário está a editar
  formGroup: '',      // grupo escolhido no formulário
  editTaskTime: '',
  newGroupColor: PALETTE[0],
  pages: {},          // key ("group:Nome" | "task:id") -> { id, content, updated, dirty }
  page: null,         // { key, editing }
  driveOk: false, driveErr: '',
  mention: null,      // contexto do @ no editor
};
let tokenClient = null;

const $ = (s) => document.querySelector(s);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

/* ---------- datas ---------- */
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fmtDay = (d, opts) => d.toLocaleDateString('pt-PT', opts);
const evStart = (e) => e.start.dateTime ? new Date(e.start.dateTime) : parseYmd(e.start.date);
const evEnd = (e) => e.end.dateTime ? new Date(e.end.dateTime) : parseYmd(e.end.date);
const taskDue = (t) => t.due ? parseYmd(t.due) : null;
const sameDay = (a, b) => ymd(a) === ymd(b);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function dayName(d) {
  const diff = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400000);
  if (diff === 0) return 'Hoje';
  if (diff === 1) return 'Amanhã';
  if (diff === -1) return 'Ontem';
  return cap(fmtDay(d, { weekday: 'long', day: 'numeric', month: 'short' }));
}

function longDate(d) {
  const o = { weekday: 'long', day: 'numeric', month: 'long' };
  if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
  return cap(fmtDay(d, o));
}

function relTime(s, e) {
  const now = new Date();
  if (now >= s && now < e) return 'A decorrer';
  if (now >= e) return 'Já terminou';
  const min = Math.round((s - now) / 60000);
  if (min < 60) return `Daqui a ${min} min`;
  if (sameDay(s, now)) return `Daqui a ${Math.round(min / 60)} h`;
  const days = Math.round((startOfDay(s) - startOfDay(now)) / 86400000);
  return days === 1 ? 'Amanhã' : `Daqui a ${days} dias`;
}

function fmtMinutes(m) {
  if (m === 0) return 'Na hora';
  if (m < 60) return `${m} min antes`;
  if (m < 1440) return `${Math.round(m / 60)} h antes`;
  const d = Math.round(m / 1440);
  return `${d} dia${d > 1 ? 's' : ''} antes`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeColor = (c) => /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#4f46e5';
const safeUrl = (u) => /^https:\/\//.test(u || '') ? u : '#';

// Descrições do Google Calendar vêm muitas vezes em HTML: convertemos para texto simples.
function htmlToText(html) {
  if (!html) return '';
  const prepared = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n');
  const doc = new DOMParser().parseFromString(prepared, 'text/html');
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}
const linkify = (text) => esc(text).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);

/* ---------- datas escritas no texto ("18h de amanhã", "sexta às 10h", "amanhã de manhã ligar ao João") ---------- */
const MONTHS = { jan: 0, fev: 1, mar: 2, abr: 3, mai: 4, jun: 5, jul: 6, ago: 7, set: 8, out: 9, nov: 10, dez: 11 };
// "ter" fica de fora das abreviaturas porque é um verbo muito comum.
const WEEKDAYS = { dom: 0, domingo: 0, seg: 1, segunda: 1, terca: 2, qua: 3, quarta: 3, qui: 4, quinta: 4, sex: 5, sexta: 5, sab: 6, sabado: 6 };
const today = () => startOfDay(new Date());
// Tira acentos letra a letra, mantendo o comprimento para os índices baterem certo.
const deaccent = (s) => s.split('').map((c) => c.normalize('NFD')[0]).join('').toLowerCase();
function validDate(y, m, d) {
  const dt = new Date(y, m, d);
  return dt.getFullYear() === y && dt.getMonth() === m && dt.getDate() === d ? dt : null;
}
function nextOccurrence(m, d) {
  const t = today();
  const dt = validDate(t.getFullYear(), m, d);
  return dt && dt < t ? validDate(t.getFullYear() + 1, m, d) : dt;
}
function nextMonday() {
  const t = today();
  return addDays(t, ((8 - t.getDay()) % 7) || 7);
}

const B = '(?=$|[\\s,.;!?)])';            // fim de palavra
const PRE_T = '(?:(?:as|a|pelas|ate|por volta das)\\s+)?';
const PRE_D = '(?:(?:para|ate|de|do|no|na|dia|a|em)\\s+)?';
const rx = (s) => new RegExp(s);
const PERIOD = { manha: 9, tarde: 15, noite: 20, almoco: 13, jantar: 20, madrugada: 3 };

const TIME_RULES = [
  // daqui a 2 horas / em 30 min
  { re: rx(`(?:^|\\s)(?:em|daqui a|dentro de)\\s+(\\d{1,3})\\s*(min|minutos?|h|horas?)${B}`),
    fn: (m) => { const d = new Date(Date.now() + Number(m[1]) * (m[2].startsWith('h') ? 3600000 : 60000)); return { h: d.getHours(), mi: d.getMinutes(), date: startOfDay(d) }; } },
  // 6 da tarde / 9h30 da manhã
  { re: rx(`(?:^|\\s)${PRE_T}(\\d{1,2})(?:[h:](\\d{2}))?h?\\s+(?:da|de)\\s+(manha|tarde|noite|madrugada)${B}`),
    fn: (m) => { let h = Number(m[1]); if ((m[3] === 'tarde' || m[3] === 'noite') && h < 12) h += 12; return { h, mi: Number(m[2] || 0) }; } },
  // 6pm
  { re: rx(`(?:^|\\s)${PRE_T}(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)${B}`),
    fn: (m) => ({ h: (Number(m[1]) % 12) + (m[3] === 'pm' ? 12 : 0), mi: Number(m[2] || 0) }) },
  // 18h, 18H, 18h30, 18:30, às 18h
  { re: rx(`(?:^|\\s)${PRE_T}(\\d{1,2})(?:h(\\d{2})?|:(\\d{2}))(?:m|min|h)?${B}`),
    fn: (m) => ({ h: Number(m[1]), mi: Number(m[2] || m[3] || 0) }) },
  // às 18
  { re: rx(`(?:^|\\s)(?:as|pelas)\\s+(\\d{1,2})${B}`), fn: (m) => ({ h: Number(m[1]), mi: 0 }) },
  // de manhã / à tarde / à noite / ao almoço
  { re: rx(`(?:^|\\s)(?:de|a|ao|pela|pelo|durante a|durante o)\\s+(manha|tarde|noite|almoco|jantar|madrugada)${B}`),
    fn: (m) => ({ h: PERIOD[m[1]], mi: 0 }) },
  // meio-dia / meia-noite
  { re: rx(`(?:^|\\s)(?:ao\\s+|a\\s+)?(meio[ -]dia|meia[ -]noite)${B}`), fn: (m) => ({ h: m[1].startsWith('meio') ? 12 : 0, mi: 0 }) },
];

const DATE_RULES = [
  { re: rx(`(?:^|\\s)${PRE_D}(depois de amanha|amanha|hoje|logo)${B}`),
    fn: (m) => addDays(today(), { hoje: 0, logo: 0, amanha: 1, 'depois de amanha': 2 }[m[1]]) },
  { re: rx(`(?:^|\\s)(?:em|daqui a|dentro de)\\s+(\\d{1,3})\\s+dias?${B}`), fn: (m) => addDays(today(), Number(m[1])) },
  { re: rx(`(?:^|\\s)(?:em|daqui a|dentro de)\\s+(\\d{1,2})\\s+semanas?${B}`), fn: (m) => addDays(today(), 7 * Number(m[1])) },
  { re: rx(`(?:^|\\s)(?:(?:na|no|ate|para|a|de)\\s+)?(?:(proxim[ao])\\s+)?(segunda|terca|quarta|quinta|sexta|sabado|domingo|seg|qua|qui|sex|sab|dom)(?:[\\s-]feira)?(\\s+que\\s+vem|\\s+da\\s+proxima\\s+semana)?${B}`),
    fn: (m) => {
      const wd = WEEKDAYS[m[2]];
      if (m[3] && m[3].includes('semana')) return addDays(nextMonday(), (wd + 6) % 7);
      const t = today();
      let diff = (wd - t.getDay() + 7) % 7;
      if ((m[1] || m[3]) && diff === 0) diff = 7;
      return addDays(t, diff);
    } },
  { re: rx(`(?:^|\\s)(?:(?:este|neste|no|ao|para o)\\s+)?fim[\\s-]de[\\s-]semana${B}`),
    fn: () => { const t = today(); return t.getDay() === 0 ? t : addDays(t, (6 - t.getDay() + 7) % 7); } },
  { re: rx(`(?:^|\\s)(?:na\\s+|para a\\s+)?(?:proxima\\s+semana|semana\\s+que\\s+vem)${B}`), fn: () => nextMonday() },
  { re: rx(`(?:^|\\s)${PRE_D}(\\d{1,2})\\s*(?:de\\s+)?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\\.?(?:\\s+(?:de\\s+)?(\\d{4}))?${B}`),
    fn: (m) => (m[3] ? validDate(Number(m[3]), MONTHS[m[2]], Number(m[1])) : nextOccurrence(MONTHS[m[2]], Number(m[1]))) },
  { re: rx(`(?:^|\\s)${PRE_D}(\\d{1,2})[/.-](\\d{1,2})(?:[/.-](\\d{4}|\\d{2}))?${B}`),
    fn: (m) => {
      if (!m[3]) return nextOccurrence(Number(m[2]) - 1, Number(m[1]));
      const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
      return validDate(y, Number(m[2]) - 1, Number(m[1]));
    } },
  { re: rx(`(?:^|\\s)dia\\s+(\\d{1,2})${B}`),
    fn: (m) => {
      const t = today();
      const dt = validDate(t.getFullYear(), t.getMonth(), Number(m[1]));
      if (dt && dt >= t) return dt;
      const n = new Date(t.getFullYear(), t.getMonth() + 1, 1);
      return validDate(n.getFullYear(), n.getMonth(), Number(m[1]));
    } },
];

// Última ocorrência de uma regra no texto, sem sobrepor a zona já usada (avoid).
function lastMatch(re, norm, avoid) {
  const g = new RegExp(re.source, 'g');
  let m, best = null;
  while ((m = g.exec(norm))) {
    const start = m.index + (/^\s/.test(m[0]) ? 1 : 0);
    const end = m.index + m[0].length;
    if (!avoid || end <= avoid[0] || start >= avoid[1]) best = { m, start, end };
    if (g.lastIndex === m.index) g.lastIndex++;
  }
  return best;
}

const CONNECTOR_END = /(?:^|[\s,;–-])(?:de|do|da|no|na|as|a|para|pelas|pela|em|ate|e|ao|dia)[\s,;–-]*$/;
function cleanTitle(t, capitalize) {
  t = t.replace(/\s{2,}/g, ' ').trim();
  for (let i = 0; i < 4; i++) {
    const m = deaccent(t).match(CONNECTOR_END);
    if (!m || m.index === 0) break;
    t = t.slice(0, m.index).trim();
  }
  t = t.replace(/[\s,;:–-]+$/, '').replace(/^[\s,;:–-]+/, '').replace(/\s+([,;.])/g, '$1');
  return capitalize ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

function parseQuick(text) {
  const norm = deaccent(text);
  let time = null, date = null, explicitDate = false;
  const spans = [];
  for (const r of TIME_RULES) {
    const hit = lastMatch(r.re, norm);
    if (!hit) continue;
    const v = r.fn(hit.m);
    if (!v || v.h > 23 || v.mi > 59) continue;
    time = `${pad(v.h)}:${pad(v.mi)}`;
    if (v.date) { date = v.date; explicitDate = true; }
    spans.push([hit.start, hit.end]);
    break;
  }
  if (!date) {
    for (const r of DATE_RULES) {
      const hit = lastMatch(r.re, norm, spans[0]);
      if (!hit) continue;
      const d = r.fn(hit.m);
      if (!d) continue;
      date = d;
      explicitDate = true;
      spans.push([hit.start, hit.end]);
      break;
    }
  }
  if (!date && !time) return null;
  let rest = text;
  [...spans].sort((a, b) => b[0] - a[0]).forEach(([s, e]) => { rest = `${rest.slice(0, s)} ${rest.slice(e)}`; });
  const title = cleanTitle(rest, spans.some(([s]) => s <= 1) || /^[A-ZÀ-Ý]/.test(text));
  if (!title) return null;
  if (!date) {
    // Só a hora: se já passou hoje, fica para amanhã.
    date = time && time <= hm(new Date()) ? addDays(today(), 1) : today();
  }
  const day = dayName(date);
  const label = (['Hoje', 'Amanhã'].includes(day) ? day : fmtDay(date, { weekday: 'short', day: 'numeric', month: 'short' })) + (time ? ` · ${time}` : '');
  return { title, date, time, label, explicitDate };
}

/* ---------- grupos e metadados ---------- */
// Grupos: o nome viaja com os dados (eventos: extendedProperties; tarefas: linha "🏷 Nome" nas notas).
// As cores ficam guardadas neste dispositivo.
const getGroups = () => store.get('groups') || [];
const saveGroups = (g) => store.set('groups', g);
const groupColor = (name) => (getGroups().find((g) => g.name === name) || {}).color || '#8a8a99';
const writable = (c) => c.accessRole === 'owner' || c.accessRole === 'writer';
const evKey = (e) => `${e._calId}|${e.id}`;
const canEdit = (e) => e._writable && (!e.organizer || e.organizer.self);

function evMeta(e) {
  const p = (e.extendedProperties && e.extendedProperties.private) || {};
  const local = (store.get('evmeta') || {})[evKey(e)] || {};
  return { group: p.agendaGroup || local.group || '', notes: p.agendaNotes || local.notes || '' };
}

const TIME_LINE = /^🕒 (\d{2}:\d{2})\n?/u;
const TAG_LINE = /\n?🏷 ([^\n]+)\s*$/u;
function taskMeta(t) {
  let n = t.notes || '', time = '', group = '';
  const a = n.match(TIME_LINE);
  if (a) { time = a[1]; n = n.slice(a[0].length); }
  const b = n.match(TAG_LINE);
  if (b) { group = b[1].trim(); n = n.slice(0, b.index); }
  return { time, group, notes: n.trim() };
}
const buildTaskNotes = ({ time, group, notes }) =>
  [time ? `🕒 ${time}` : '', notes || '', group ? `🏷 ${group}` : ''].filter(Boolean).join('\n');

function allGroupNames() {
  const names = new Set(getGroups().map((g) => g.name));
  state.events.forEach((e) => { const g = evMeta(e).group; if (g) names.add(g); });
  state.tasks.forEach((t) => { const g = taskMeta(t).group; if (g) names.add(g); });
  return [...names];
}
function groupUses(name) {
  return state.events.filter((e) => evMeta(e).group === name).length
    + state.tasks.filter((t) => taskMeta(t).group === name).length;
}

function replaceEvent(old, updated) {
  const merged = { ...updated, _calId: old._calId, _color: old._color, _cal: old._cal, _writable: old._writable };
  state.events = state.events.map((e) => (evKey(e) === evKey(old) ? merged : e));
  saveCache();
  return merged;
}

async function setEvMeta(e, patch) {
  if (e._writable) {
    const priv = { ...((e.extendedProperties && e.extendedProperties.private) || {}) };
    if ('group' in patch) priv.agendaGroup = patch.group || '';
    if ('notes' in patch) priv.agendaNotes = patch.notes || '';
    const upd = await api(`${CAL}/calendars/${enc(e._calId)}/events/${enc(e.id)}`, {
      method: 'PATCH', body: JSON.stringify({ extendedProperties: { private: priv } }),
    });
    return replaceEvent(e, upd);
  }
  const all = store.get('evmeta') || {};
  all[evKey(e)] = { ...(all[evKey(e)] || {}), ...patch };
  store.set('evmeta', all);
  return e;
}

async function patchTask(t, body) {
  const upd = await api(`${TASKS}/lists/@default/tasks/${enc(t.id)}`, { method: 'PATCH', body: JSON.stringify(body) });
  state.tasks = state.tasks.map((x) => (x.id === t.id ? upd : x));
  saveCache();
  return upd;
}

/* ---------- UI helpers ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  const ok = /✓\s*$/.test(msg);
  t.innerHTML = (ok ? icon('circle-check', 18) : '') + `<span>${esc(msg.replace(/\s*✓\s*$/, ''))}</span>`;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

function setLoading(on) {
  state.loading = on;
  $('#refresh').classList.toggle('spin', on);
}

function confirmDialog(msg, okText = 'Apagar') {
  return new Promise((resolve) => {
    const d = $('#confirm');
    $('#confirm-msg').textContent = msg;
    $('#confirm-ok').textContent = okText;
    const done = (v) => { if (d.open) d.close(); resolve(v); };
    $('#confirm-ok').onclick = () => done(true);
    $('#confirm-cancel').onclick = () => done(false);
    d.oncancel = () => resolve(false);
    d.showModal();
  });
}

const fail = (err) => { if (err.message !== 'auth') toast('Erro: ' + err.message); };

/* ---------- autenticação ---------- */
function configOk() {
  return window.CONFIG && CONFIG.CLIENT_ID && !CONFIG.CLIENT_ID.startsWith('COLOCA');
}

function waitForGoogle() {
  return new Promise((resolve) => {
    const check = () => (window.google && google.accounts && google.accounts.oauth2) ? resolve() : setTimeout(check, 100);
    check();
  });
}

async function initAuth() {
  if (!configOk()) { $('#config-warning').classList.remove('hidden'); return; }
  await waitForGoogle();
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CONFIG.CLIENT_ID,
    scope: SCOPES,
    callback: onToken,
    error_callback: (err) => {
      if (err && err.type !== 'popup_closed') toast('Não foi possível entrar: ' + (err.message || err.type));
    },
  });
}

function onToken(resp) {
  if (resp.error) { toast('Erro no login: ' + resp.error); return; }
  if (!google.accounts.oauth2.hasGrantedAllScopes(resp,
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/tasks')) {
    toast('Precisas de autorizar o calendário e as tarefas.');
  }
  state.token = resp.access_token;
  state.expires = Date.now() + (Number(resp.expires_in) - 60) * 1000;
  state.driveOk = google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE);
  state.driveErr = state.driveOk ? '' : 'scope';
  store.set('auth', { token: state.token, expires: state.expires, scope: resp.scope || '' });
  store.set('authed', true);
  showApp();
  if (pendingRetry) { const f = pendingRetry; pendingRetry = null; setTimeout(f, 50); }
  if (state.page) renderPage();
  loadAll();
}

function login() {
  if (!configOk()) { toast('Falta o CLIENT_ID em config.js'); return; }
  if (!tokenClient) { toast('A carregar o Google… tenta outra vez.'); return; }
  tokenClient.requestAccessToken({ prompt: store.get('authed') ? '' : 'consent' });
}

function tokenValid() { return state.token && Date.now() < state.expires; }

// Se a ligação ao Google expirou, renova-a já (tem de ser dentro do toque do utilizador)
// e repete a ação assim que houver sessão. Devolve true se se pode avançar já.
let pendingRetry = null;
function ensureAuth(retry) {
  if (tokenValid()) return true;
  pendingRetry = retry;
  if (tokenClient) {
    toast('A renovar a ligação ao Google…');
    tokenClient.requestAccessToken({ prompt: '' });
  } else {
    needLogin();
    toast('Toca em Continuar para voltar a ligar ao Google.');
  }
  return false;
}

function needLogin() {
  const again = store.get('authed');
  $('#login-title').textContent = again ? 'Sessão expirada' : 'Liga a tua conta Google';
  $('#login-text').textContent = again
    ? 'Por segurança, a ligação ao Google dura cerca de 1 hora. Toca para continuar.'
    : 'Para veres e adicionares eventos e tarefas do teu Google Calendar.';
  $('#login-btn').textContent = again ? 'Continuar' : 'Entrar com Google';
  $('#login').classList.remove('hidden');
  $('#fab').classList.add('hidden');
  if (!state.loaded) $('#content').innerHTML = '';
}

function showApp() {
  $('#login').classList.add('hidden');
  $('#fab').classList.remove('hidden');
}

/* ---------- API ---------- */
async function api(url, opts = {}) {
  if (!tokenValid()) { needLogin(); throw new Error('auth'); }
  const res = await fetch(url, {
    ...opts,
    headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (res.status === 401) {
    state.token = null; store.del('auth'); needLogin();
    throw new Error('auth');
  }
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error.message; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}

async function loadCalendars() {
  const d = await api(`${CAL}/users/me/calendarList?minAccessRole=reader`);
  state.calendars = (d.items || []).filter((c) => c.selected || c.primary);
}

const evRange = { start: null, end: null };
async function fetchEvents(start, end) {
  const params = new URLSearchParams({
    timeMin: start.toISOString(), timeMax: end.toISOString(),
    singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
  });
  const lists = await Promise.all(state.calendars.map((c) =>
    api(`${CAL}/calendars/${enc(c.id)}/events?${params}`)
      .then((d) => (d.items || []).map((e) => ({
        ...e, _calId: c.id, _color: c.backgroundColor, _cal: c.summaryOverride || c.summary, _writable: writable(c),
      })))
      .catch((err) => { if (err.message === 'auth') throw err; return []; })));
  return lists.flat().filter((e) => e.status !== 'cancelled' && e.start);
}
const loadedRanges = [];
async function ensureEventsFor(day, days = 1) {
  if (!tokenValid() || !evRange.start) return;
  const start = startOfDay(day), end = addDays(start, days);
  const covered = (a, b) => (a >= evRange.start && b <= evRange.end) || loadedRanges.some(([x, y]) => a >= x && b <= y);
  if (covered(start, end)) return;
  loadedRanges.push([start, end]);
  try {
    const extra = await fetchEvents(start, end);
    const keys = new Set(state.events.map(evKey));
    state.events = state.events.concat(extra.filter((e) => !keys.has(evKey(e)))).sort((a, b) => evStart(a) - evStart(b));
    render();
  } catch (err) { if (err.message !== 'auth') console.error(err); }
}

async function loadEvents() {
  const start = addDays(startOfDay(new Date()), -1);
  const end = addDays(start, 33);
  evRange.start = start; evRange.end = end;
  state.events = (await fetchEvents(start, end)).sort((a, b) => evStart(a) - evStart(b));
}

async function loadTasks() {
  // Dois pedidos: o filtro de data de conclusão da Google esconde as tarefas por fazer.
  const base = `${TASKS}/lists/@default/tasks?`;
  const [open, done] = await Promise.all([
    api(base + new URLSearchParams({ showCompleted: 'false', showHidden: 'true', maxResults: '100' })),
    api(base + new URLSearchParams({ showCompleted: 'true', showHidden: 'true', maxResults: '100', completedMin: addDays(today(), -14).toISOString() })),
  ]);
  const byId = new Map();
  [...(open.items || []), ...(done.items || [])].forEach((t) => byId.set(t.id, t));
  state.tasks = [...byId.values()].filter((t) => t.title && !t.deleted).map(applyPending).sort((a, b) => {
    const da = taskDue(a), db = taskDue(b);
    if (da && db) return da - db;
    if (da) return -1;
    if (db) return 1;
    return (a.position || '').localeCompare(b.position || '');
  });
}

function saveCache() {
  store.set('cache', { events: state.events, tasks: state.tasks, calendars: state.calendars, at: Date.now() });
}

async function loadAll() {
  if (state.loading) return;
  if (!tokenValid()) { needLogin(); return; }
  setLoading(true);
  try {
    await Promise.all([loadCalendars().then(loadEvents), loadTasks()]);
    state.loaded = true;
    saveCache();
    render();
  } catch (err) {
    if (err.message !== 'auth') toast('Erro ao carregar: ' + err.message);
  } finally {
    setLoading(false);
  }
  loadPages();
}

// Estado acabado de mudar no telemóvel: ganha a uma lista antiga que chegue do servidor.
const pending = new Map(); // id -> { status, at }
const isDone = (t) => !!t && t.status === 'completed';
function applyPending(t) {
  const p = pending.get(t.id);
  if (!p || Date.now() - p.at > 120000) return t;
  return { ...t, status: p.status, completed: p.status === 'completed' ? (t.completed || new Date().toISOString()) : undefined };
}

function refreshAllViews() {
  for (const fn of [render, renderPage, renderDetail]) {
    try { fn(); } catch (err) { console.error(err); }
  }
}

async function toggleTask(id, forceDone) {
  if (!ensureAuth(() => toggleTask(id, forceDone))) { refreshAllViews(); return; }
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  const done = forceDone !== undefined ? forceDone : !isDone(t);
  const before = { ...t };
  const status = done ? 'completed' : 'needsAction';
  pending.set(id, { status, at: Date.now() });
  const body = done ? { status } : { status, completed: null };
  const req = api(`${TASKS}/lists/@default/tasks/${enc(id)}`, { method: 'PATCH', body: JSON.stringify(body) });
  state.tasks = state.tasks.map((x) => (x.id === id ? applyPending(x) : x));
  setTimeout(refreshAllViews, 260);
  try {
    const upd = await req;
    state.tasks = state.tasks.map((x) => (x.id === id ? applyPending(upd) : x));
    saveCache();
    toast(done ? 'Tarefa concluída ✓' : 'Tarefa reaberta');
  } catch (err) {
    pending.delete(id);
    state.tasks = state.tasks.map((x) => (x.id === id ? before : x));
    refreshAllViews();
    if (err.message === 'auth') toast('A sessão do Google expirou. Toca em Continuar e volta a tentar.');
    else toast('Não foi possível atualizar a tarefa: ' + err.message);
  }
}
const completeTask = (id) => toggleTask(id, true);

/* ---------- listas ---------- */
const visibleEvent = (e) => !state.group || evMeta(e).group === state.group;
const visibleTask = (t) => !state.group || taskMeta(t).group === state.group;

function eventsOnDay(day) {
  const s = startOfDay(day), e = addDays(s, 1);
  return state.events.filter((ev) => evStart(ev) < e && evEnd(ev) > s && visibleEvent(ev));
}

const tagHtml = (g) => (g ? `<span class="tag" style="--c:${safeColor(groupColor(g))}">${esc(g)}</span>` : '');

function eventHtml(ev, day) {
  let time;
  if (!ev.start.dateTime) time = 'Dia todo';
  else {
    const s = evStart(ev), e = evEnd(ev), d0 = startOfDay(day), d1 = addDays(d0, 1);
    time = `${s < d0 ? '…' : hm(s)}<small>${e > d1 ? '…' : hm(e)}</small>`;
  }
  const now = new Date();
  const live = ev.start.dateTime && evStart(ev) <= now && evEnd(ev) > now;
  const g = evMeta(ev).group;
  const sub = ev.location ? esc(ev.location) : '';
  return `<button type="button" class="item ev${live ? ' live' : ''}" data-k="e:${esc(evKey(ev))}" data-ev="${esc(evKey(ev))}">
    <span class="bar" style="background:${safeColor(ev._color)}"></span>
    <span class="time">${time}</span>
    <span class="body"><span class="title">${esc(ev.summary || '(sem título)')}</span>
    ${g || sub ? `<span class="meta">${tagHtml(g)}${sub}</span>` : ''}</span>
    <span class="chev">${icon('chevron-right', 18)}</span>
  </button>`;
}

function taskHtml(t, showDue = true, prefix = 't') {
  const m = taskMeta(t);
  const due = taskDue(t);
  const done = isDone(t);
  const overdue = !done && due && due < today();
  const sub = [m.time ? `${icon('clock', 13)}${m.time}` : '', m.notes ? esc(m.notes.split('\n')[0]) : ''].filter(Boolean).join(' · ');
  return `<div class="item task${done ? ' is-done' : ''}${prefix === 'tl' ? ' is-late' : ''}" data-k="${prefix}:${esc(t.id)}">
    <button type="button" class="check${done ? ' done' : ''}" data-task="${esc(t.id)}" aria-label="${done ? 'Reabrir' : 'Concluir'} ${esc(t.title)}">${icon('check', 14)}</button>
    <button type="button" class="body open" data-task-open="${esc(t.id)}"><span class="title">${esc(t.title)}</span>
    ${m.group || sub ? `<span class="meta">${tagHtml(m.group)}${sub}</span>` : ''}</button>
    ${showDue && due ? `<span class="due ${overdue ? 'late' : ''}">${esc(dayName(due))}</span>` : ''}
  </div>`;
}

const openFirst = (list) => [...list.filter((t) => !isDone(t)), ...list.filter(isDone)];
const doneOn = (t, day) => isDone(t) && t.completed && sameDay(new Date(t.completed), day);
const empty = (msg) => `<p class="empty">${msg}</p>`;
const group = (title, inner, count) => `<section class="group" data-k="g:${esc(String(title).replace(/<[^>]*>/g, ''))}"><h3>${title}${count != null ? `<span>${count}</span>` : ''}</h3>${inner}</section>`;

const selectedDay = () => addDays(today(), state.dayOffset);

function dayNavHtml(d0) {
  const label = cap(fmtDay(d0, { weekday: 'short', day: 'numeric', month: 'short' }));
  return `<div class="day-nav">
    <button type="button" class="icon-btn" data-day="-1" aria-label="Dia anterior">${icon('chevron-left', 20)}</button>
    <div class="day-label"><b>${esc(dayName(d0))}</b><small>${esc(label)}</small></div>
    ${state.dayOffset !== 0 ? `<button type="button" class="pill-btn" data-day="0">${icon('calendar-check', 15)}Hoje</button>` : ''}
    <button type="button" class="icon-btn" data-day="1" aria-label="Dia seguinte">${icon('chevron-right', 20)}</button>
  </div>`;
}

function renderToday() {
  const d0 = selectedDay();
  const isToday = state.dayOffset === 0;
  const evs = eventsOnDay(d0);
  // Tarefas de dias anteriores que ficaram por fazer: só no dia de hoje, em destaque e primeiro.
  const overdue = isToday ? state.tasks
    .filter((t) => !isDone(t) && visibleTask(t) && taskDue(t) && taskDue(t) < d0)
    .sort((a, b) => taskDue(b) - taskDue(a)) : [];
  const tasks = openFirst(state.tasks.filter((t) => {
    if (!visibleTask(t)) return false;
    const d = taskDue(t);
    if (isDone(t)) return (d && +d === +d0) || doneOn(t, d0);
    return d && +d === +d0;
  }));
  const overdueHtml = overdue.length
    ? `<section class="group overdue" data-k="overdue"><h3>${icon('history', 14)}Ficou por fazer<span>${overdue.length}</span></h3>${overdue.map((t) => taskHtml(t, true)).join('')}</section>`
    : '';
  const emptyTasks = isToday ? `${icon('party-popper', 16)} Sem tarefas para hoje.` : 'Sem tarefas para este dia.';
  const emptyEvents = isToday ? `${icon('coffee', 16)} Nada marcado para hoje.` : 'Nada marcado.';
  return overdueHtml + '<div class="view-grid today-grid" data-k="grid-today">'
    + group('Tarefas', tasks.length ? tasks.map((t) => taskHtml(t, false)).join('') : empty(emptyTasks), tasks.length)
    + group('Eventos', evs.length ? evs.map((e) => eventHtml(e, d0)).join('') : empty(emptyEvents), evs.length)
    + '</div>';
}

function goToDay(date) {
  const prev = state.dayOffset;
  state.dayOffset = Math.round((startOfDay(date) - today()) / 86400000);
  if (state.view !== 'today') { state.view = 'today'; render('fade'); window.scrollTo({ top: 0 }); }
  else if (state.dayOffset !== prev) render(state.dayOffset > prev ? 'slide-l' : 'slide-r');
  ensureEventsFor(selectedDay());
}

function changeDay(delta) {
  const prev = state.dayOffset;
  state.dayOffset = delta === 0 ? 0 : state.dayOffset + delta;
  if (state.dayOffset === prev) return;
  render(state.dayOffset > prev ? 'slide-l' : 'slide-r');
  ensureEventsFor(selectedDay());
}

function quickAddHtml(day) {
  const k = ymd(day);
  return `<div class="quick-add" data-k="qa:${k}">
    <form class="qa-form" data-qa="${k}">
      <input name="qa" placeholder="Nova tarefa para ${esc(dayName(day).toLowerCase())}…" autocomplete="off" enterkeyhint="done">
      <button type="submit" class="qa-go" aria-label="Adicionar tarefa">${icon('plus', 18)}</button>
    </form>
    <div class="qa-actions">
      <button type="button" data-qa-event="${k}">${icon('calendar-plus', 15)}Evento</button>
      <button type="button" data-qa-open="${k}">${icon('calendar-days', 15)}Ver dia</button>
    </div>
  </div>`;
}

/* ---------- Semana: calendário contínuo (segunda a domingo), carregado à medida do scroll ---------- */
const mondayOf = (d) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
const calWeek = (off) => addDays(mondayOf(today()), 7 * off);
const weekStart = () => calWeek(state.weekOffset);
function rangeLabel(monday, long) {
  const b = addDays(monday, 6);
  const o = long ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short' };
  return monday.getMonth() === b.getMonth() ? `${monday.getDate()} – ${fmtDay(b, o)}` : `${fmtDay(monday, o)} – ${fmtDay(b, o)}`;
}
const weekRangeLabel = (long) => rangeLabel(weekStart(), long);
const weekName = (off) => (off === 0 ? 'Esta semana' : off === 1 ? 'Próxima semana' : off === -1 ? 'Semana passada' : '');

function dayColHtml(day) {
  const k = ymd(day);
  const t0 = today();
  const open = state.expandedDay === k;
  const isToday = sameDay(day, t0);
  const evs = eventsOnDay(day);
  const tasks = openFirst(state.tasks.filter((t) => { const d = taskDue(t); return d && +d === +day && visibleTask(t); }));
  // No dia de hoje mostra também o que ficou por fazer de dias anteriores.
  const late = isToday ? state.tasks
    .filter((t) => !isDone(t) && visibleTask(t) && taskDue(t) && taskDue(t) < t0)
    .sort((a, b) => taskDue(a) - taskDue(b)) : [];
  const lateHtml = late.length
    ? `<div class="late-box" data-k="late:${k}"><div class="late-head">${icon('history', 13)}Ficou por fazer<span>${late.length}</span></div>${late.map((t) => taskHtml(t, true, 'tl')).join('')}</div>`
    : '';
  const inner = lateHtml + evs.map((e) => eventHtml(e, day)).join('') + tasks.map((t) => taskHtml(t, false)).join('');
  const n = evs.length + tasks.length;
  const wd = isToday ? 'Hoje' : cap(fmtDay(day, { weekday: 'short' }).replace('.', ''));
  return `<section class="group day-col${isToday ? ' is-today' : ''}${day < t0 ? ' is-past' : ''}${open ? ' expanded' : ''}" data-k="d:${k}" data-date="${k}">
    <h3><button type="button" class="day-head" data-expand="${k}" aria-expanded="${open}">
      <span>${wd}</span><b class="dnum">${day.getDate()}</b>${n ? `<span class="cnt">${n}</span>` : ''}
      <span class="day-add">${icon(open ? 'x' : 'plus', 15)}</span></button></h3>
    ${open ? quickAddHtml(day) : ''}
    ${inner || (open ? '' : '<p class="empty free">Livre</p>')}</section>`;
}

function renderWeek() {
  let html = '<div class="cal-sentinel" data-k="s-top"></div>';
  for (let w = state.calFrom; w <= state.calTo; w++) {
    const m = calWeek(w);
    const k = ymd(m);
    let days = '';
    for (let i = 0; i < 7; i++) days += dayColHtml(addDays(m, i));
    const name = weekName(w);
    html += `<section class="cal-week${w === 0 ? ' is-current' : ''}" data-k="w:${k}" data-woff="${w}">
      <h2 class="cal-week-head"><span>${esc(cap(rangeLabel(m, true)))}</span>${name ? `<small>${name}</small>` : ''}</h2>
      <div class="view-grid week-grid" data-k="g:${k}">${days}</div></section>`;
  }
  html += '<div class="cal-sentinel" data-k="s-bot"></div>';
  return `<div class="cal" data-k="cal">${html}</div>`;
}

const headerH = () => ($('.top').getBoundingClientRect().bottom || 0) + ($('#groupbar').offsetHeight || 0);

let calLockUntil = 0;   // durante um salto (setas, Hoje, data) não carregar semanas novas
function scrollToEl(el, smooth) {
  if (!el) return;
  const y = Math.max(0, el.getBoundingClientRect().top + scrollY - headerH() - 8);
  // saltos grandes são instantâneos; os pequenos deslizam
  const far = Math.abs(y - scrollY) > innerHeight * 1.2;
  calLockUntil = performance.now() + (smooth && !far ? 900 : 150);
  window.scrollTo({ top: y, behavior: smooth && !far ? 'smooth' : 'auto' });
}

function ensureWeekLoaded(off) {
  let changed = false;
  if (off < state.calFrom) { const old = state.calFrom; state.calFrom = off - 1; ensureEventsFor(calWeek(state.calFrom), (old - state.calFrom) * 7); changed = true; }
  if (off + 3 > state.calTo) { const old = state.calTo; state.calTo = off + 5; ensureEventsFor(calWeek(old + 1), (state.calTo - old) * 7); changed = true; }
  if (changed) render();
}

function scrollToWeek(off, smooth = true) {
  ensureWeekLoaded(off);
  state.weekOffset = off;
  updateHeader();
  scrollToEl(document.querySelector(`.cal-week[data-woff="${off}"]`), smooth);
}

function scrollToDay(day, smooth = true) {
  const off = Math.round((mondayOf(day) - mondayOf(today())) / (7 * 86400000));
  ensureWeekLoaded(off);
  state.weekOffset = off;
  updateHeader();
  // no telemóvel vai ao próprio dia; no PC (semana em linha) vai ao início da semana
  const wide = matchMedia('(min-width: 1280px)').matches;
  scrollToEl(document.querySelector(wide ? `.cal-week[data-woff="${off}"]` : `[data-date="${ymd(day)}"]`), smooth);
}

function changeWeek(delta) {
  if (delta === 0) scrollToDay(today());
  else scrollToWeek(state.weekOffset + delta);
}

// Ao fazer scroll: descobrir a semana visível e carregar mais semanas perto das pontas.
let calTicking = false, calBusy = false;
function onCalScroll() {
  if (state.view !== 'week' || calTicking) return;
  calTicking = true;
  requestAnimationFrame(() => {
    calTicking = false;
    const top = headerH() + 40;
    const weeks = document.querySelectorAll('.cal-week');
    let vis = null;
    for (const w of weeks) { if (w.getBoundingClientRect().bottom > top) { vis = w; break; } }
    if (vis) {
      const off = Number(vis.dataset.woff);
      if (off !== state.weekOffset) { state.weekOffset = off; updateHeader(); }
    }
    if (calBusy || performance.now() < calLockUntil) return;
    const nearBottom = document.documentElement.scrollHeight - (scrollY + innerHeight) < 900;
    const nearTop = scrollY < 300;
    if (nearBottom && state.calTo < 60) {
      calBusy = true;
      const old = state.calTo;
      state.calTo += 3;
      render();
      ensureEventsFor(calWeek(old + 1), 21);
      setTimeout(() => { calBusy = false; }, 250);
    } else if (nearTop && state.calFrom > -52) {
      calBusy = true;
      const first = document.querySelector('.cal-week');
      pendingAnchor = first ? first.getAttribute('data-k') : null;
      const old = state.calFrom;
      state.calFrom -= 2;
      render();
      ensureEventsFor(calWeek(state.calFrom), (old - state.calFrom) * 7);
      setTimeout(() => { calBusy = false; }, 250);
    }
  });
}

async function quickAddTask(dayKey, text) {
  const r = parseQuick(text);
  const title = r ? r.title : text;
  const due = r && r.explicitDate ? ymd(r.date) : dayKey;
  const body = { title, notes: buildTaskNotes({ time: r && r.time, group: state.group || '', notes: '' }), due: `${due}T00:00:00.000Z` };
  const t = await api(`${TASKS}/lists/@default/tasks`, { method: 'POST', body: JSON.stringify(body) });
  state.tasks.push(t);
  state.tasks.sort((a, b) => (taskDue(a) || 8.64e15) - (taskDue(b) || 8.64e15));
  saveCache();
  return { t, due };
}

function renderTasks() {
  const t0 = today();
  const all = state.tasks.filter(visibleTask);
  const list = all.filter((t) => !isDone(t));
  const finished = all.filter(isDone).sort((a, b) => (b.completed || '').localeCompare(a.completed || ''));
  const late = [], now = [], next = [], none = [];
  for (const t of list) {
    const d = taskDue(t);
    if (!d) none.push(t); else if (d < t0) late.push(t); else if (+d === +t0) now.push(t); else next.push(t);
  }
  if (!all.length) return empty(state.group ? 'Sem tarefas neste grupo.' : `${icon('party-popper', 16)} Não tens tarefas por fazer.`);
  const g = (title, items, due) => items.length ? group(title, items.map((t) => taskHtml(t, due)).join(''), items.length) : '';
  const byDay = (items) => {
    const map = new Map();
    items.forEach((t) => { const k = ymd(taskDue(t)); if (!map.has(k)) map.set(k, []); map.get(k).push(t); });
    return [...map.entries()].map(([k, list]) =>
      `<div class="subday" data-k="s:${k}"><h4>${icon('calendar', 13)}${esc(dayName(parseYmd(k)))}<span>${list.length}</span></h4>${list.map((t) => taskHtml(t, false)).join('')}</div>`).join('');
  };
  const nextHtml = next.length ? group('Próximas', byDay(next), next.length) : '';
  return `<div class="view-grid tasks-grid" data-k="grid-tasks">${g('Atrasadas', late, true) + g('Hoje', now, false) + nextHtml + g('Sem data', none, false) + (list.length ? '' : empty(`${icon('party-popper', 16)} Tudo feito!`)) + g('Concluídas (14 dias)', finished, false)}</div>`;
}

function groupChips(current, attr, withNew = true) {
  return allGroupNames().map((n) =>
    `<button type="button" class="chip${current === n ? ' on' : ''}" data-${attr}="${esc(n)}" style="--c:${safeColor(groupColor(n))}"><i></i>${esc(n)}</button>`).join('')
    + (withNew ? `<button type="button" class="chip ghost-chip" data-manage>${icon('plus', 14)}Novo grupo</button>` : '');
}

function renderGroupBar() {
  const bar = $('#groupbar');
  if (!state.loaded || !tokenValid()) { bar.innerHTML = ''; return; }
  const names = allGroupNames();
  if (state.group && !names.includes(state.group)) state.group = null;
  bar.innerHTML = `<button type="button" class="chip${!state.group ? ' on' : ''}" data-filter="">Todos</button>`
    + groupChips(state.group, 'filter', false)
    + `<button type="button" class="chip ghost-chip" data-manage>${names.length ? icon('settings', 14) + 'Gerir grupos' : icon('plus', 14) + 'Criar grupo'}</button>`;
}

/* Atualiza só o que mudou: mantém os elementos existentes (sem repetir animações nem perder foco)
   e faz os restantes deslizarem para o novo sítio. O elemento tocado fica no mesmo lugar do ecrã. */
const IMG_RE = /^!\[[^\]\n]*\]\(img:([A-Za-z0-9_-]+)\)\s*$/;
const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-k') : null);
function morphNode(from, to) {
  for (const a of [...from.attributes]) if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
  for (const a of [...to.attributes]) if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
  if (from.tagName === 'TEXTAREA' || from.tagName === 'INPUT') return;
  morphChildren(from, to);
}
function morphChildren(from, to) {
  const oldKids = [...from.childNodes];
  const newKids = [...to.childNodes];
  const keyed = new Map();
  oldKids.forEach((n) => { const k = keyOf(n); if (k) keyed.set(k, n); });
  const used = new Set();
  let p = 0;
  // 1) emparelhar o novo com o que já existe
  const plan = newKids.map((nk) => {
    const k = keyOf(nk);
    let match = null;
    if (k) {
      const m = keyed.get(k);
      if (m && m.nodeName === nk.nodeName && !used.has(m)) match = m;
    } else {
      while (p < oldKids.length && (used.has(oldKids[p]) || keyOf(oldKids[p]))) p++;
      const c = oldKids[p];
      if (c && c.nodeName === nk.nodeName) { match = c; p++; }
    }
    if (match) used.add(match);
    return match;
  });
  // 2) tirar primeiro o que desapareceu, para não ter de mover (e reanimar) o que fica
  oldKids.forEach((n) => { if (!used.has(n)) from.removeChild(n); });
  // 3) atualizar no sítio; só mover/inserir quando a ordem mudou mesmo
  plan.forEach((match, idx) => {
    const nk = newKids[idx];
    const ref = from.childNodes[idx] || null;
    if (match) {
      if (match.nodeType === 1) morphNode(match, nk);
      else if (match.nodeValue !== nk.nodeValue) match.nodeValue = nk.nodeValue;
      if (ref !== match) from.insertBefore(match, ref);
    } else {
      from.insertBefore(nk, ref);
    }
  });
}

// Elemento a manter fixo no ecrã na próxima atualização (quando cresce para mostrar mais).
let pendingAnchor = null;

function patchHTML(container, html) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 1) posições antes
  const before = new Map();
  container.querySelectorAll('[data-k]').forEach((el) => before.set(el.getAttribute('data-k'), el.getBoundingClientRect()));
  const anchorKey = pendingAnchor;
  pendingAnchor = null;
  const anchorTop = anchorKey && before.get(anchorKey) ? before.get(anchorKey).top : null;
  // 2) aplicar só as diferenças
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const wrap = document.createElement(container.tagName);
  wrap.append(tpl.content);
  morphChildren(container, wrap);
  // 3) manter o elemento tocado no mesmo sítio do ecrã
  if (anchorKey && anchorTop !== null) {
    const a = container.querySelector(`[data-k="${CSS.escape(anchorKey)}"]`);
    if (a) {
      const diff = a.getBoundingClientRect().top - anchorTop;
      if (Math.abs(diff) > 1) {
        const scroller = container.closest('.panel') || null;
        if (scroller) scroller.scrollTop += diff; else window.scrollBy(0, diff);
      }
    }
  }
  if (reduce) return;
  // 4) FLIP: o resto desliza das posições antigas para as novas
  const deltas = new Map();
  container.querySelectorAll('[data-k]').forEach((el) => {
    const k = el.getAttribute('data-k');
    const old = before.get(k);
    if (!old) { el.classList.add('just-added'); return; }
    const now = el.getBoundingClientRect();
    let dx = old.left - now.left, dy = old.top - now.top;
    const parent = el.parentElement && el.parentElement.closest('[data-k]');
    const pd = parent && deltas.get(parent);
    if (pd) { dx -= pd.dx; dy -= pd.dy; }
    deltas.set(el, { dx: old.left - now.left, dy: old.top - now.top });
    if ((Math.abs(dx) > 1 || Math.abs(dy) > 1) && Math.abs(dy) < innerHeight * 1.5) {
      el.style.transition = 'none';
      el.style.transform = `translate(${dx}px, ${dy}px)`;
      requestAnimationFrame(() => {
        el.style.transition = 'transform 0.38s cubic-bezier(0.22, 1, 0.36, 1)';
        el.style.transform = '';
        el.addEventListener('transitionend', () => { el.style.transition = ''; }, { once: true });
      });
    }
  });
}

const VIEW_ORDER = ['today', 'week', 'tasks'];
function render(anim) {
  updateHeader();
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  moveIndicator();
  renderGroupBar();
  renderSideGroups();
  if (!state.loaded) return;
  const fn = { today: renderToday, week: renderWeek, tasks: renderTasks }[state.view];
  const c = $('#content');
  const html = (state.group ? groupPageCard(state.group) : '') + fn();
  if (anim || !c.firstElementChild) {
    c.innerHTML = html;
    if (anim) { c.classList.remove('slide-l', 'slide-r', 'fade'); void c.offsetWidth; c.classList.add(anim); }
  } else {
    patchHTML(c, html);
  }
}

function updateHeader() {
  const titles = { today: 'Hoje', week: 'Semana', tasks: 'Tarefas' };
  const sd = selectedDay();
  const shortDay = ['Hoje', 'Amanhã', 'Ontem'].includes(dayName(sd)) ? dayName(sd) : cap(fmtDay(sd, { weekday: 'short', day: 'numeric', month: 'numeric' }));
  const weekTitle = weekName(state.weekOffset) || weekRangeLabel(false);
  const base = state.view === 'today' ? (matchMedia('(max-width: 959px)').matches ? shortDay : dayName(sd))
    : state.view === 'week' ? weekTitle : titles[state.view];
  const nav = state.view === 'today' || state.view === 'week';
  $('#title-row').classList.toggle('day-mode', nav);
  $('#eyebrow-row').classList.toggle('day-mode', nav);
  $('#day-today').classList.toggle('hidden', !((state.view === 'today' && state.dayOffset !== 0) || (state.view === 'week' && state.weekOffset !== 0)));
  $('#day-today').querySelector('.lbl').textContent = state.view === 'week' ? 'Esta semana' : 'Hoje';
  $('#day-prev').setAttribute('aria-label', state.view === 'week' ? 'Semana anterior' : 'Dia anterior');
  $('#day-next').setAttribute('aria-label', state.view === 'week' ? 'Semana seguinte' : 'Dia seguinte');
  $('#day-input').value = ymd(state.view === 'week' ? weekStart() : selectedDay());
  $('#view-title').textContent = state.group ? `${base} · ${state.group}` : base;
  const small = matchMedia('(max-width: 959px)').matches && state.view === 'today';
  $('#today-label').textContent = state.view === 'week'
    ? cap(weekRangeLabel(!matchMedia('(max-width: 959px)').matches))
    : cap(fmtDay(state.view === 'today' ? selectedDay() : new Date(), { weekday: small ? 'short' : 'long', day: 'numeric', month: small ? 'short' : 'long' }));
}

function switchView(view) {
  if (view === state.view) {
    if (view === 'today' && state.dayOffset !== 0) changeDay(0);
    if (view === 'week') changeWeek(0);
    return;
  }
  const dir = VIEW_ORDER.indexOf(view) > VIEW_ORDER.indexOf(state.view) ? 'slide-l' : 'slide-r';
  state.view = view;
  if (view === 'week') { state.weekOffset = 0; state.calFrom = -1; state.calTo = 5; ensureEventsFor(calWeek(-1), 7 * 7); }
  render(dir);
  if (view === 'week') requestAnimationFrame(() => scrollToDay(today(), false));
  else window.scrollTo({ top: 0, behavior: 'smooth' });
}

function moveIndicator() {
  const b = document.querySelector('.tabs button.active');
  const ind = document.querySelector('.tab-ind');
  if (!b || !ind || !b.offsetWidth) return;
  ind.style.width = `${b.offsetWidth}px`;
  ind.style.transform = `translateX(${b.offsetLeft}px)`;
}

function renderSideGroups() {
  const box = $('#side-groups');
  if (!box) return;
  const names = state.loaded ? allGroupNames() : [];
  box.innerHTML = `<button type="button" class="side-group${!state.group ? ' on' : ''}" data-filter="">${icon('inbox', 17)}<span>Todos</span></button>`
    + names.map((n) => `<button type="button" class="side-group${state.group === n ? ' on' : ''}" data-filter="${esc(n)}" style="--c:${safeColor(groupColor(n))}"><i></i><span>${esc(n)}</span><small>${groupUses(n) || ''}</small></button>`).join('')
    + `<button type="button" class="side-group manage" data-manage>${icon(names.length ? 'settings' : 'plus', 16)}<span>${names.length ? 'Gerir grupos' : 'Criar grupo'}</span></button>`;
}

/* ---------- personalizar (tema e fundos) ---------- */
function renderSettings() {
  const t = Theme.get();
  const modes = [['auto', 'monitor', 'Automático'], ['light', 'sun', 'Claro'], ['dark', 'moon', 'Escuro']];
  const accentKnown = Theme.ACCENTS.some(([c]) => c === t.accent);
  const alpha = Math.max(0.12, Theme.alphaFor(t));
  $('#settings-body').innerHTML = `
    <section class="set-sec"><h3>Aparência</h3>
      <div class="seg">${modes.map(([m, ic, l]) => `<button type="button" data-mode="${m}" class="${t.mode === m ? 'active' : ''}">${icon(ic, 16)}${l}</button>`).join('')}</div>
    </section>
    <section class="set-sec"><h3>Cor de destaque</h3>
      <div class="swatches">
        ${Theme.ACCENTS.map(([c, n]) => `<button type="button" data-accent="${c}" class="${t.accent === c ? 'on' : ''}" style="background:${c}" title="${n}" aria-label="${n}"></button>`).join('')}
        <label class="swatch custom${accentKnown ? '' : ' on'}" title="Outra cor">${icon('palette', 15)}<input type="color" id="accent-custom" value="${esc(t.accent)}"></label>
      </div>
    </section>
    <section class="set-sec"><h3>Fundo</h3>
      <div class="bg-grid">
        ${Object.entries(Theme.PATTERNS).map(([id, p]) => `<button type="button" class="bg-tile${t.bg === id ? ' on' : ''}" data-bg="${id}"
          style="background-image:${Theme.patternUrl(id, t.accent, alpha).replace(/"/g, '&quot;')}"><span>${p.name}</span></button>`).join('')}
        <button type="button" class="bg-tile upload${t.bg === 'image' ? ' on' : ''}" data-bg-upload
          ${t.image ? `style="background-image:url(&quot;${t.image}&quot;);background-size:cover"` : ''}>${t.image ? '' : icon('image', 22)}<span>${t.image ? 'A tua imagem' : 'Escolher imagem'}</span></button>
      </div>
      ${t.image ? '<button type="button" class="ghost small" data-bg-change>Trocar imagem</button>' : ''}
    </section>
    <section class="set-sec"><h3>Intensidade do fundo</h3>
      <input type="range" id="bg-intensity" min="0" max="100" value="${t.intensity}" ${t.bg === 'none' ? 'disabled' : ''}>
    </section>`;
}

function openSettings() {
  renderSettings();
  $('#settings-sheet').showModal();
}

function onSettingsClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mode) Theme.set({ mode: b.dataset.mode });
  else if (b.dataset.accent) Theme.set({ accent: b.dataset.accent });
  else if (b.dataset.bg) Theme.set({ bg: b.dataset.bg });
  else if (b.dataset.bgChange !== undefined) { $('#bg-file').click(); return; }
  else if (b.dataset.bgUpload !== undefined) {
    if (Theme.get().image) Theme.set({ bg: 'image' });
    else { $('#bg-file').click(); return; }
  } else return;
  renderSettings();
}

// Reduz a imagem escolhida para caber no armazenamento do browser.
function onBgFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => {
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.width * k);
    cv.height = Math.round(img.height * k);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    URL.revokeObjectURL(url);
    let data = cv.toDataURL('image/jpeg', 0.8);
    if (data.length > 1500000) data = cv.toDataURL('image/jpeg', 0.6);
    Theme.set({ image: data, bg: 'image' });
    renderSettings();
  };
  img.onerror = () => toast('Não foi possível abrir essa imagem.');
  img.src = url;
}

/* ---------- página de detalhes ---------- */
const findEvent = (key) => state.events.find((e) => evKey(e) === key);
const findTask = (id) => state.tasks.find((t) => t.id === id);

/* Painéis empilhados (detalhes, página) com suporte ao botão "voltar" do telemóvel. */
const panels = [];
let ignorePops = 0;
function showPanel(id) {
  const idx = panels.indexOf(id);
  if (idx !== -1) {
    const n = panels.length - 1 - idx;
    if (n > 0) { ignorePops++; history.go(-n); for (let i = 0; i < n; i++) hideTopPanel(); }
  } else {
    panels.push(id);
    history.pushState({ panel: id }, '');
  }
  const el = $('#' + id);
  clearTimeout(el._closeTimer);
  el.classList.remove('closing');
  el.style.zIndex = String(30 + panels.indexOf(id));
  el.classList.remove('hidden');
  $('#scrim').classList.add('show');
  el.scrollTop = 0;
  document.body.classList.add('noscroll');
}
function hideTopPanel() {
  const id = panels.pop();
  if (!id) return;
  const el = $('#' + id);
  el.classList.add('closing');
  el._closeTimer = setTimeout(() => { el.classList.add('hidden'); el.classList.remove('closing'); }, 230);
  if (!panels.length) $('#scrim').classList.remove('show');
  if (id === 'detail') state.detail = null;
  if (id === 'page') onPageHidden();
  if (!panels.length) document.body.classList.remove('noscroll');
}
function closeTopPanel() { if (panels.length) history.back(); }

function openDetail(kind, key) {
  state.detail = { kind, key };
  $('#detail-body').innerHTML = '';
  renderDetail();
  showPanel('detail');
}
function hideDetail() {
  if (panels[panels.length - 1] === 'detail') closeTopPanel();
}
function closeDetail() { hideDetail(); }

const STATUS = { accepted: ['check', 'Vai'], declined: ['x', 'Não vai'], tentative: ['circle-help', 'Talvez'], needsAction: ['clock', 'Sem resposta'] };

function reminderText(e) {
  const r = e.reminders;
  if (!r || r.useDefault) return 'Lembrete padrão do calendário';
  if (!r.overrides || !r.overrides.length) return 'Sem lembretes';
  return r.overrides.map((o) => fmtMinutes(o.minutes)).join(', ');
}

function eventDetailHtml(e) {
  const m = evMeta(e);
  const s = evStart(e), en = evEnd(e);
  let dateLine, timeLine;
  if (!e.start.dateTime) {
    const last = addDays(en, -1);
    dateLine = sameDay(s, last) ? longDate(s) : `${longDate(s)} – ${longDate(last)}`;
    timeLine = 'Dia inteiro';
  } else if (sameDay(s, en)) {
    dateLine = longDate(s);
    timeLine = `${hm(s)} – ${hm(en)}`;
  } else {
    dateLine = `${longDate(s)}, ${hm(s)}`;
    timeLine = `até ${longDate(en)}, ${hm(en)}`;
  }
  const entry = ((e.conferenceData && e.conferenceData.entryPoints) || []).find((p) => p.entryPointType === 'video');
  const video = safeUrl(e.hangoutLink || (entry && entry.uri));
  const self = (e.attendees || []).find((a) => a.self);
  const canRsvp = self && !(e.organizer && e.organizer.self);
  const guests = (e.attendees || []).filter((a) => !a.resource);
  const desc = htmlToText(e.description);
  const organizer = e.organizer && !e.organizer.self && (e.organizer.displayName || e.organizer.email);

  return `
  <div class="d-hero" style="--c:${safeColor(e._color)}">
    <h2>${esc(e.summary || '(sem título)')}</h2>
    <p class="d-when">${esc(dateLine)}</p>
    <p class="d-time">${esc(timeLine)} <span class="pill">${esc(relTime(s, en))}</span></p>
    ${e.recurringEventId ? `<p class="d-meta">${icon('repeat', 14)}Evento recorrente</p>` : ''}
  </div>
  ${video !== '#' ? `<a class="d-btn primary" href="${esc(video)}" target="_blank" rel="noopener">${icon('video', 18)}Entrar na videochamada</a>` : ''}
  ${canRsvp ? `<section class="d-card"><h3>Vais?</h3><div class="seg rsvp">${[['accepted', 'Sim'], ['tentative', 'Talvez'], ['declined', 'Não']]
    .map(([v, l]) => `<button type="button" data-rsvp="${v}" class="${self.responseStatus === v ? 'active' : ''}">${l}</button>`).join('')}</div></section>` : ''}
  <section class="d-card"><h3>Grupo</h3><div class="chips">${groupChips(m.group, 'setgroup')}</div></section>
  <section class="d-card">
    <h3>As minhas notas <span id="notes-status" class="d-status"></span></h3>
    <textarea id="detail-notes" rows="3" maxlength="1000" placeholder="Notas só tuas: o que levar, o que preparar…">${esc(m.notes)}</textarea>
    ${!e._writable ? '<p class="d-muted small">Este calendário é só de leitura, por isso as notas e o grupo ficam guardados só neste dispositivo.</p>' : ''}
  </section>
  <section class="d-card d-list">
    <div class="d-row"><span class="d-ic">${icon('calendar', 16)}</span><span><i class="dot" style="background:${safeColor(e._color)}"></i>${esc(e._cal || '')}</span></div>
    ${e.location ? `<a class="d-row" href="https://www.google.com/maps/search/?api=1&query=${enc(e.location)}" target="_blank" rel="noopener"><span class="d-ic">${icon('map-pin', 16)}</span><span>${esc(e.location)}<small>Abrir no mapa</small></span></a>` : ''}
    <div class="d-row"><span class="d-ic">${icon('bell', 16)}</span><span>${esc(reminderText(e))}</span></div>
    ${organizer ? `<div class="d-row"><span class="d-ic">${icon('user', 16)}</span><span>Organizado por ${esc(organizer)}</span></div>` : ''}
  </section>
  ${desc ? `<section class="d-card"><h3>Descrição</h3><p class="d-desc">${linkify(desc)}</p></section>` : ''}
  ${backlinksHtml('e', evKey(e), 'Mencionado em')}
  ${guests.length ? `<section class="d-card"><h3>Convidados (${guests.length})</h3>${guests.map((a) => {
    const [ic, label] = STATUS[a.responseStatus] || STATUS.needsAction;
    return `<div class="d-guest"><span class="st st-${esc(a.responseStatus || 'needsAction')}" title="${label}">${icon(ic, 13)}</span>
      <span>${esc(a.displayName || a.email)}${a.organizer ? ' <small>organizador</small>' : ''}${a.self ? ' <small>tu</small>' : ''}</span></div>`;
  }).join('')}</section>` : ''}
  <div class="d-foot">
    ${navigator.share ? '<button type="button" class="d-btn" id="d-share">Partilhar</button>' : ''}
    <a class="d-btn" href="${esc(safeUrl(e.htmlLink))}" target="_blank" rel="noopener">Abrir no Google Calendar</a>
  </div>`;
}

function taskDetailHtml(t) {
  const m = taskMeta(t);
  const due = taskDue(t);
  return `
  <div class="d-hero" style="--c:var(--accent)">
    <h2>${esc(t.title)}</h2>
    <p class="d-when">${due ? esc(longDate(due)) : 'Sem data'}${m.time ? ` · ${m.time}` : ''}</p>
    ${due && due < today() ? '<p class="d-time"><span class="pill late">Atrasada</span></p>' : ''}
  </div>
  ${isDone(t)
    ? `<p class="d-meta">${icon('check-check', 15)}Concluída ${t.completed ? esc(dayName(new Date(t.completed)).toLowerCase()) : ''}</p>
       <button type="button" class="d-btn" id="d-complete">${icon('rotate-ccw', 18)}Reabrir tarefa</button>`
    : `<button type="button" class="d-btn primary" id="d-complete">${icon('check', 18)}Marcar como feita</button>`}
  <section class="d-card"><h3>Grupo</h3><div class="chips">${groupChips(m.group, 'settaskgroup')}</div></section>
  ${taskPageCard(t)}
  ${backlinksHtml('t', t.id, 'Mencionada em')}
  ${m.notes ? `<section class="d-card"><h3>Notas</h3><p class="d-desc">${linkify(m.notes)}</p></section>` : ''}`;
}

function renderDetail() {
  setTimeout(() => hydrateImages($('#detail')), 0);
  const d = state.detail;
  if (!d) return;
  const body = $('#detail-body');
  if (d.kind === 'event') {
    const e = findEvent(d.key);
    if (!e) { hideDetail(); return; }
    if (body.firstElementChild) patchHTML(body, eventDetailHtml(e)); else body.innerHTML = eventDetailHtml(e);
    $('#detail-edit').classList.toggle('hidden', !canEdit(e));
    $('#detail-delete').classList.toggle('hidden', !e._writable);
  } else {
    const t = findTask(d.key);
    if (!t) { hideDetail(); return; }
    if (body.firstElementChild) patchHTML(body, taskDetailHtml(t)); else body.innerHTML = taskDetailHtml(t);
    $('#detail-edit').classList.remove('hidden');
    $('#detail-delete').classList.remove('hidden');
  }
}

async function onDetailClick(ev) {
  const d = state.detail;
  if (!d) return;
  const el = ev.target.closest('button');
  if (!el) return;
  try {
    if (el.dataset.manage !== undefined) { openGroups(); return; }
    if (d.kind === 'event') {
      const e = findEvent(d.key);
      if (el.dataset.setgroup !== undefined) {
        const cur = evMeta(e).group;
        await setEvMeta(e, { group: cur === el.dataset.setgroup ? '' : el.dataset.setgroup });
        renderDetail(); render();
      } else if (el.dataset.rsvp) {
        const attendees = e.attendees.map((a) => (a.self ? { ...a, responseStatus: el.dataset.rsvp } : a));
        const upd = await api(`${CAL}/calendars/${enc(e._calId)}/events/${enc(e.id)}`, { method: 'PATCH', body: JSON.stringify({ attendees }) });
        replaceEvent(e, upd);
        renderDetail();
        toast('Resposta enviada ✓');
      } else if (el.id === 'd-share') {
        const s = evStart(e);
        const when = e.start.dateTime ? `${longDate(s)}, ${hm(s)}` : longDate(s);
        navigator.share({ title: e.summary, text: [e.summary, when, e.location].filter(Boolean).join('\n') }).catch(() => {});
      }
    } else {
      const t = findTask(d.key);
      if (el.dataset.settaskgroup !== undefined) {
        const m = taskMeta(t);
        m.group = m.group === el.dataset.settaskgroup ? '' : el.dataset.settaskgroup;
        await patchTask(t, { notes: buildTaskNotes(m) });
        renderDetail(); render();
      } else if (el.id === 'd-complete') {
        toggleTask(t.id);
      }
    }
  } catch (err) { fail(err); }
}

let notesTimer;
function onDetailInput(ev) {
  if (ev.target.id !== 'detail-notes' || !state.detail) return;
  const key = state.detail.key;
  const value = ev.target.value;
  $('#notes-status').textContent = 'a guardar…';
  clearTimeout(notesTimer);
  notesTimer = setTimeout(async () => {
    const e = findEvent(key);
    if (!e) return;
    try {
      await setEvMeta(e, { notes: value });
      const st = $('#notes-status');
      if (st) st.innerHTML = `${icon('check', 13)}guardado`;
    } catch (err) { fail(err); }
  }, 700);
}

// Apaga um evento ou tarefa (com confirmação). Devolve true se apagou.
async function deleteItem(kind, key) {
  if (!ensureAuth(() => deleteItem(kind, key).then((ok) => { if (ok) { if (state.detail) closeDetail(); refreshAllViews(); } }))) return false;
  try {
    if (kind === 'event') {
      const e = findEvent(key);
      if (!e) return false;
      const msg = e.recurringEventId ? 'Apagar só esta ocorrência do evento?' : `Apagar "${e.summary || 'evento'}" do Google Calendar?`;
      if (!await confirmDialog(msg)) return false;
      await api(`${CAL}/calendars/${enc(e._calId)}/events/${enc(e.id)}`, { method: 'DELETE' });
      state.events = state.events.filter((x) => evKey(x) !== key);
      toast('Evento apagado');
    } else {
      const t = findTask(key);
      if (!t) return false;
      if (!await confirmDialog(`Apagar a tarefa "${t.title}"?`)) return false;
      await api(`${TASKS}/lists/@default/tasks/${enc(t.id)}`, { method: 'DELETE' });
      state.tasks = state.tasks.filter((x) => x.id !== t.id);
      toast('Tarefa apagada');
    }
    saveCache();
    return true;
  } catch (err) { fail(err); return false; }
}

async function deleteCurrent() {
  const d = state.detail;
  if (!d) return;
  if (await deleteItem(d.kind, d.key)) { closeDetail(); refreshAllViews(); }
}

/* ---------- menu ao manter premido (telemóvel) ou botão direito (PC) ---------- */
const ITEM_SEL = '[data-k^="t:"], [data-k^="tl:"], [data-k^="e:"]';
let ctxOpen = null;        // { kind, key, row }
let swallowClick = false;  // o "clique" que vem a seguir a um toque longo não deve abrir o item

function ctxTarget(row) {
  const k = row.getAttribute('data-k');
  const id = k.slice(k.indexOf(':') + 1);
  return k.startsWith('e:') ? { kind: 'event', key: id } : { kind: 'task', key: id };
}

function openCtxMenu(row, x, y) {
  if (ctxOpen && ctxOpen.row === row) return;
  closeCtxMenu();
  const { kind, key } = ctxTarget(row);
  const item = kind === 'task' ? findTask(key) : findEvent(key);
  if (!item) return;
  const acts = [];
  if (kind === 'task') {
    acts.push(isDone(item) ? ['toggle', 'rotate-ccw', 'Reabrir'] : ['toggle', 'check', 'Concluir']);
    acts.push(['edit', 'pencil', 'Editar']);
    acts.push(['delete', 'trash-2', 'Apagar']);
  } else {
    acts.push(['open', 'external-link', 'Abrir detalhes']);
    if (canEdit(item)) acts.push(['edit', 'pencil', 'Editar']);
    if (item._writable) acts.push(['delete', 'trash-2', 'Apagar']);
  }
  const menu = $('#ctx-menu');
  menu.innerHTML = `<div class="ctx-title">${esc(kind === 'task' ? item.title : (item.summary || '(sem título)'))}</div>`
    + acts.map(([a, ic, l]) => `<button type="button" role="menuitem" data-act="${a}" class="${a === 'delete' ? 'danger-text' : ''}">${icon(ic, 17)}<span>${l}</span></button>`).join('');
  ctxOpen = { kind, key, row, at: Date.now(), fingerDown: false };
  row.classList.add('ctx-on');
  menu.classList.remove('hidden');
  $('#ctx-scrim').classList.remove('hidden');
  // posicionar junto ao item, sem sair do ecrã
  const r = row.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let left = Math.min(Math.max(8, (x != null ? x : r.left + 16) - 20), innerWidth - mw - 8);
  let top = r.bottom + 6;
  let origin = 'top';
  if (top + mh > innerHeight - 8) { top = Math.max(8, r.top - mh - 6); origin = 'bottom'; }
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.transformOrigin = `${origin} left`;
  menu.classList.remove('show'); void menu.offsetWidth; menu.classList.add('show');
  const first = menu.querySelector('button');
  if (first && matchMedia('(hover: hover)').matches) first.focus({ preventScroll: true });
}

function closeCtxMenu() {
  if (!ctxOpen) return;
  ctxOpen.row.classList.remove('ctx-on');
  ctxOpen = null;
  $('#ctx-menu').classList.add('hidden');
  $('#ctx-menu').classList.remove('show');
  $('#ctx-scrim').classList.add('hidden');
}

async function onCtxAction(e) {
  const b = e.target.closest('[data-act]');
  if (!b || !ctxOpen) return;
  const { kind, key } = ctxOpen;
  const act = b.dataset.act;
  closeCtxMenu();
  if (act === 'toggle') toggleTask(key);
  else if (act === 'open') openDetail(kind, key);
  else if (act === 'edit') {
    if (kind === 'task') openSheet({ task: findTask(key) });
    else openSheet({ event: findEvent(key) });
  } else if (act === 'delete') {
    if (await deleteItem(kind, key)) refreshAllViews();
  }
}

function setupLongPress(container) {
  const HOLD = 420;
  let timer = null, start = null, row = null;
  const cancel = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (row) { row.classList.remove('pressing'); row = null; }
  };
  const begin = (r, x, y) => {
    cancel();
    row = r; start = { x, y };
    r.classList.add('pressing');
    timer = setTimeout(() => {
      timer = null;
      const target = row;
      row = null;
      if (!target) return;
      target.classList.remove('pressing');
      swallowClick = true;
      if (navigator.vibrate) navigator.vibrate(12);
      openCtxMenu(target, start.x, start.y);
      if (ctxOpen) ctxOpen.fingerDown = true;
    }, HOLD);
  };
  // Toque (telemóvel): eventos de toque, que o iPhone não cancela a meio do gesto
  container.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { cancel(); return; }
    const r = e.target.closest(ITEM_SEL);
    if (!r) return;
    begin(r, e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  container.addEventListener('touchmove', (e) => {
    if (!timer || !start) return;
    const t = e.touches[0];
    if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) cancel();
  }, { passive: true });
  const release = () => {
    cancel();
    if (ctxOpen && ctxOpen.fingerDown) {
      // largou o dedo: o menu fica aberto; ignorar o "clique" que o sistema gera a seguir
      setTimeout(() => { if (ctxOpen) ctxOpen.fingerDown = false; swallowClick = false; }, 450);
    }
  };
  container.addEventListener('touchend', release, { passive: true });
  container.addEventListener('touchcancel', release, { passive: true });
  // Rato (PC): botão direito
  container.addEventListener('contextmenu', (e) => {
    const r = e.target.closest(ITEM_SEL);
    if (!r) return;
    e.preventDefault();
    cancel();
    openCtxMenu(r, e.clientX, e.clientY);
  });
}

function editCurrent() {
  const d = state.detail;
  if (!d) return;
  if (d.kind === 'event') openSheet({ event: findEvent(d.key) });
  else openSheet({ task: findTask(d.key) });
}

/* ---------- grupos (gestão) ---------- */
function renderGroupsSheet() {
  const names = allGroupNames();
  $('#groups-list').innerHTML = names.length
    ? names.map((n) => `<div class="g-row">
        <button type="button" class="dotbtn" data-cycle="${esc(n)}" style="background:${safeColor(groupColor(n))}" aria-label="Mudar cor de ${esc(n)}"></button>
        <span>${esc(n)}</span><small>${groupUses(n)} itens</small>
        <button type="button" class="x" data-delgroup="${esc(n)}" aria-label="Remover ${esc(n)}">${icon('x', 16)}</button>
      </div>`).join('')
    : '<p class="d-muted small">Ainda não tens grupos.</p>';
  $('#group-swatches').innerHTML = PALETTE.map((c) =>
    `<button type="button" data-swatch="${c}" class="${c === state.newGroupColor ? 'on' : ''}" style="background:${c}" aria-label="Cor"></button>`).join('');
}

function openGroups() {
  renderGroupsSheet();
  $('#groups-sheet').showModal();
}

function onGroupsClick(ev) {
  const el = ev.target.closest('button');
  if (!el) return;
  if (el.dataset.swatch) { state.newGroupColor = el.dataset.swatch; renderGroupsSheet(); }
  else if (el.dataset.cycle) {
    const name = el.dataset.cycle;
    const groups = getGroups();
    const g = groups.find((x) => x.name === name);
    const next = PALETTE[(PALETTE.indexOf(g ? g.color : '') + 1) % PALETTE.length];
    if (g) g.color = next; else groups.push({ name, color: next });
    saveGroups(groups);
    renderGroupsSheet();
  } else if (el.dataset.delgroup) {
    const name = el.dataset.delgroup;
    saveGroups(getGroups().filter((g) => g.name !== name));
    if (groupUses(name)) toast(`"${name}" continua nos itens que o usam. Tira-o deles para desaparecer.`);
    if (state.group === name) state.group = null;
    renderGroupsSheet();
  } else if (el.id === 'groups-close') {
    $('#groups-sheet').close();
  }
}

function onGroupAdd(ev) {
  ev.preventDefault();
  const input = $('#group-form').gname;
  const name = input.value.trim().replace(/\s+/g, ' ').slice(0, 30);
  if (!name) return;
  const groups = getGroups();
  if (groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) { toast('Esse grupo já existe.'); return; }
  groups.push({ name, color: state.newGroupColor });
  saveGroups(groups);
  state.newGroupColor = PALETTE[(PALETTE.indexOf(state.newGroupColor) + 1) % PALETTE.length];
  input.value = '';
  if ($('#sheet').open) state.formGroup = name;
  renderGroupsSheet();
}

function onGroupsClosed() {
  render();
  renderDetail();
  if ($('#sheet').open) renderFormGroups();
}

/* ---------- formulário (criar e editar) ---------- */
const quick = { result: null, ignored: false, key: '' };

function applyQuick() {
  const r = quick.result;
  if (!r || quick.ignored) return;
  const f = $('#add-form');
  f.date.value = ymd(r.date);
  if (r.time) {
    const h = (Number(r.time.slice(0, 2)) + 1) % 24;
    f.allDay.checked = false;
    f.start.value = r.time;
    f.end.value = `${pad(h)}:${r.time.slice(3)}`;
    toggleTimes();
  }
}

function renderQuick() {
  const hint = $('#quick-hint');
  const r = quick.result;
  if (!r) { hint.classList.add('hidden'); return; }
  hint.classList.remove('hidden');
  hint.classList.toggle('off', quick.ignored);
  hint.innerHTML = quick.ignored
    ? `Data ignorada · tocar para usar ${r.label}`
    : `${icon('calendar', 14)}${esc(r.label)} · tocar para ignorar`;
}

function onTitleInput() {
  const r = parseQuick($('#add-form').title.value);
  const key = r ? `${ymd(r.date)} ${r.time || ''}` : '';
  if (key !== quick.key) {
    quick.key = key;
    quick.result = r;
    quick.ignored = false;
    applyQuick();
  } else {
    quick.result = r;
  }
  renderQuick();
}

function toggleQuick() {
  quick.ignored = !quick.ignored;
  if (!quick.ignored) applyQuick();
  else if (state.addType === 'task' && !state.editing) $('#add-form').date.value = '';
  renderQuick();
}

function setAddType(type) {
  state.addType = type;
  document.querySelectorAll('.seg button[data-type]').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
  $('.event-only').classList.toggle('hidden', type !== 'event');
  $('#date-label').textContent = type === 'event' ? 'Data' : 'Data (opcional)';
  $('#notes-label').textContent = type === 'event' ? 'Descrição' : 'Notas';
}

function renderFormGroups() {
  $('#form-groups').innerHTML = groupChips(state.formGroup, 'formgroup');
}

function fillCalendars(selected) {
  const sel = $('#add-form').calendar;
  const cals = state.calendars.filter(writable);
  sel.innerHTML = cals.map((c) => `<option value="${esc(c.id)}">${esc(c.summaryOverride || c.summary)}</option>`).join('')
    || '<option value="primary">Principal</option>';
  const prim = cals.find((c) => c.primary);
  sel.value = selected || (prim && prim.id) || sel.options[0].value;
}

function reminderValue(e) {
  const r = e.reminders;
  if (!r || r.useDefault) return 'default';
  if (!r.overrides || !r.overrides.length) return 'none';
  return String(r.overrides[0].minutes);
}
function reminderBody(v) {
  if (v === 'default') return { useDefault: true };
  if (v === 'none') return { useDefault: false, overrides: [] };
  return { useDefault: false, overrides: [{ method: 'popup', minutes: Number(v) }] };
}
function setReminder(v) {
  const sel = $('#add-form').reminder;
  if (![...sel.options].some((o) => o.value === v)) {
    const o = document.createElement('option');
    o.value = v; o.textContent = fmtMinutes(Number(v));
    sel.appendChild(o);
  }
  sel.value = v;
}

function openSheet(opts = {}) {
  const f = $('#add-form');
  f.reset();
  state.editing = null;
  quick.result = null; quick.ignored = false; quick.key = '';
  renderQuick();
  const now = new Date();
  const h = Math.min(now.getHours() + 1, 22);
  f.start.value = `${pad(h)}:00`;
  f.end.value = `${pad(h + 1)}:00`;

  if (opts.event) {
    const e = opts.event;
    state.editing = { kind: 'event', e };
    setAddType('event');
    const s = evStart(e), en = evEnd(e);
    f.title.value = e.summary || '';
    f.date.value = ymd(s);
    f.allDay.checked = !e.start.dateTime;
    if (e.start.dateTime) { f.start.value = hm(s); f.end.value = hm(en); }
    f.location.value = e.location || '';
    f.notes.value = htmlToText(e.description);
    fillCalendars(e._calId);
    setReminder(reminderValue(e));
    state.formGroup = evMeta(e).group;
  } else if (opts.task) {
    const t = opts.task, m = taskMeta(t);
    state.editing = { kind: 'task', t };
    setAddType('task');
    f.title.value = t.title;
    f.date.value = t.due ? t.due.slice(0, 10) : '';
    f.notes.value = m.notes;
    state.formGroup = m.group;
    state.editTaskTime = m.time;
  } else if (opts.preset) {
    setAddType(opts.preset.type || 'task');
    f.date.value = opts.preset.date || '';
    fillCalendars();
    setReminder('default');
    state.formGroup = state.group || '';
  } else {
    setAddType('task');
    f.date.value = state.view === 'tasks' ? '' : ymd(state.view === 'today' ? selectedDay() : now);
    fillCalendars();
    setReminder('default');
    state.formGroup = state.group || '';
  }
  const editing = !!state.editing;
  $('#type-seg').classList.toggle('hidden', editing);
  $('#cal-field').classList.toggle('hidden', editing);
  $('#sheet-title').textContent = editing ? (state.editing.kind === 'event' ? 'Editar evento' : 'Editar tarefa') : 'Novo';
  $('#save').textContent = editing ? 'Guardar alterações' : 'Guardar';
  renderFormGroups();
  toggleTimes();
  $('#sheet').showModal();
  if (!editing) setTimeout(() => f.title.focus(), 50);
}

function toggleTimes() {
  $('.times').classList.toggle('hidden', $('#add-form').allDay.checked);
}

async function onSubmit(ev) {
  ev.preventDefault();
  if (!ensureAuth(() => { if ($('#sheet').open) $('#add-form').requestSubmit(); })) return;
  const f = $('#add-form');
  const q = quick.result && !quick.ignored ? quick.result : null;
  const title = q ? q.title : f.title.value.trim();
  const date = f.date.value;
  const notes = f.notes.value.trim();
  const ed = state.editing;
  if (!title) return;
  const btn = $('#save');
  btn.disabled = true;
  try {
    if (state.addType === 'event') {
      if (!date) { toast('Escolhe a data.'); return; }
      const body = { summary: title, location: f.location.value.trim(), reminders: reminderBody(f.reminder.value) };
      if (!ed || notes !== htmlToText(ed.e.description)) body.description = notes;
      if (f.allDay.checked) {
        let span = 1;
        if (ed && !ed.e.start.dateTime) span = Math.max(1, Math.round((evEnd(ed.e) - evStart(ed.e)) / 86400000));
        body.start = { date };
        body.end = { date: ymd(addDays(parseYmd(date), span)) };
        if (ed) { Object.assign(body.start, { dateTime: null, timeZone: null }); Object.assign(body.end, { dateTime: null, timeZone: null }); }
      } else {
        const s = f.start.value, e = f.end.value;
        if (!s || !e) { toast('Indica a hora de início e fim.'); return; }
        const endDate = e <= s ? ymd(addDays(parseYmd(date), 1)) : date;
        body.start = { dateTime: `${date}T${s}:00`, timeZone: TZ };
        body.end = { dateTime: `${endDate}T${e}:00`, timeZone: TZ };
        if (ed) { body.start.date = null; body.end.date = null; }
      }
      if (ed) {
        const old = ed.e;
        if (old._writable) {
          const priv = { ...((old.extendedProperties && old.extendedProperties.private) || {}), agendaGroup: state.formGroup || '' };
          body.extendedProperties = { private: priv };
        }
        const upd = await api(`${CAL}/calendars/${enc(old._calId)}/events/${enc(old.id)}`, { method: 'PATCH', body: JSON.stringify(body) });
        const merged = replaceEvent(old, upd);
        if (!old._writable) await setEvMeta(merged, { group: state.formGroup });
        state.events.sort((a, b) => evStart(a) - evStart(b));
        toast('Evento atualizado ✓');
      } else {
        if (state.formGroup) body.extendedProperties = { private: { agendaGroup: state.formGroup } };
        if (!body.location) delete body.location;
        const calId = f.calendar.value || 'primary';
        await api(`${CAL}/calendars/${enc(calId)}/events`, { method: 'POST', body: JSON.stringify(body) });
        await loadEvents();
        saveCache();
        toast('Evento adicionado ao Google Calendar ✓');
      }
    } else {
      const time = (q && q.time) || (ed ? state.editTaskTime : '');
      const fullNotes = buildTaskNotes({ time, group: state.formGroup, notes });
      if (ed) {
        await patchTask(ed.t, { title, notes: fullNotes, due: date ? `${date}T00:00:00.000Z` : null });
        toast('Tarefa atualizada ✓');
      } else {
        const body = { title, notes: fullNotes };
        if (date) body.due = `${date}T00:00:00.000Z`;
        await api(`${TASKS}/lists/@default/tasks`, { method: 'POST', body: JSON.stringify(body) });
        await loadTasks();
        saveCache();
        toast('Tarefa adicionada ✓');
      }
    }
    $('#sheet').close();
    render();
    renderDetail();
  } catch (err) {
    if (err.message === 'auth') ensureAuth(() => { if ($('#sheet').open) $('#add-form').requestSubmit(); });
    else toast('Erro: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

/* ---------- páginas (estilo Notion), guardadas na Google Drive ---------- */
// Cada página é um ficheiro JSON na pasta escondida da app na Drive (appDataFolder),
// com o nome igual à chave: "group:Nome" ou "task:<id>". Também fica uma cópia local.
state.pages = store.get('pages') || {};
const savePagesLocal = () => store.set('pages', state.pages);

async function loadPages() {
  if (!state.driveOk || !tokenValid()) return;
  try {
    const d = await api(`${DRIVE}/files?spaces=appDataFolder&fields=files(id,name,modifiedTime)&pageSize=1000`);
    await Promise.all((d.files || []).filter((f) => /^(group|task):/.test(f.name)).map(async (f) => {
      const p = state.pages[f.name];
      const mod = Date.parse(f.modifiedTime);
      if (p && p.dirty) { p.id = p.id || f.id; return; }
      if (p && p.id === f.id && p.updated >= mod) return;
      const data = await api(`${DRIVE}/files/${enc(f.id)}?alt=media`);
      state.pages[f.name] = { id: f.id, content: (data && data.content) || '', updated: mod };
    }));
    savePagesLocal();
    Object.keys(state.pages).forEach((k) => { if (state.pages[k].dirty) syncPage(k); });
    render();
    renderDetail();
    if (state.page && !state.page.editing) renderPage();
  } catch (err) {
    if (err.message === 'auth') return;
    state.driveOk = false;
    state.driveErr = err.message;
    if (state.page) renderPage();
  }
}

async function syncPage(key) {
  const p = state.pages[key];
  if (!p || !state.driveOk) return;
  if (p.syncing) { p.again = true; return; }
  p.syncing = true;
  setPageStatus('a guardar…');
  const body = JSON.stringify({ key, content: p.content, updated: Date.now() });
  try {
    let f;
    if (p.id) {
      f = await api(`${DRIVE_UP}/files/${enc(p.id)}?uploadType=media&fields=id,modifiedTime`, { method: 'PATCH', body });
    } else {
      const b = 'agenda' + Math.random().toString(36).slice(2);
      const meta = JSON.stringify({ name: key, parents: ['appDataFolder'], mimeType: 'application/json' });
      const multipart = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
      f = await api(`${DRIVE_UP}/files?uploadType=multipart&fields=id,modifiedTime`, {
        method: 'POST', body: multipart, headers: { 'Content-Type': `multipart/related; boundary=${b}` },
      });
    }
    p.id = f.id;
    p.updated = Date.parse(f.modifiedTime);
    if (!p.again) p.dirty = false;
    savePagesLocal();
    setPageStatus('guardado na Drive ✓');
  } catch (err) {
    if (err.message !== 'auth') { state.driveOk = false; state.driveErr = err.message; if (state.page) renderPage(); }
  } finally {
    p.syncing = false;
    if (p.again) { p.again = false; syncPage(key); }
  }
}

let pageTimer;
function setPageContent(key, content) {
  const p = state.pages[key] || (state.pages[key] = { content: '' });
  p.content = content;
  p.dirty = true;
  savePagesLocal();
  clearTimeout(pageTimer);
  if (state.driveOk) { setPageStatus('a escrever…'); pageTimer = setTimeout(() => syncPage(key), 1000); }
  else setPageStatus('guardado só neste dispositivo');
}

function setPageStatus(text) {
  if (!state.page) return;
  const ok = text.includes('✓');
  const ic = ok ? (text.includes('Drive') ? 'cloud' : 'check') : (text.includes('dispositivo') ? 'hard-drive' : '');
  $('#page-status').innerHTML = (ic ? icon(ic, 14) : '') + esc(text.replace(/\s*✓/, ''));
}

const pageContent = (key) => (state.pages[key] && state.pages[key].content) || '';
function pageTitle(key) {
  if (key.startsWith('group:')) return key.slice(6);
  if (key.startsWith('task:')) { const t = findTask(key.slice(5)); return t ? t.title : 'Tarefa'; }
  return key;
}
function pageGroup(key) {
  if (key.startsWith('group:')) return key.slice(6);
  const t = key.startsWith('task:') && findTask(key.slice(5));
  return t ? taskMeta(t).group : '';
}

/* --- markdown simples: títulos, listas, caixas de verificação, negrito, links e menções --- */
function mentionChip(kind, rawId, title) {
  const id = decodeURIComponent(rawId);
  const item = kind === 't' ? findTask(id) : findEvent(id);
  const label = item ? (kind === 't' ? item.title : item.summary || title) : title;
  const live = item && !(kind === 't' && isDone(item));
  const ic = live ? (kind === 't' ? 'square-check' : 'calendar') : (kind === 't' ? 'check-check' : 'calendar');
  const tip = live ? '' : (kind === 't' ? ' title="Tarefa concluída"' : ' title="Evento passado ou apagado"');
  return `<button type="button" class="mention${live ? '' : ' done'}"${tip} data-mention="${kind}" data-mid="${esc(id)}">${icon(ic, 14)}${esc(label)}</button>`;
}
function mdInline(s) {
  const tokens = [];
  // As menções saem primeiro, para os links e o negrito não lhes tocarem.
  let h = s.replace(/@\[([^\]\n]+)\]\((t|e):([^)\s]+)\)/g, (_, title, k, id) => { tokens.push(mentionChip(k, id, title)); return `\u0000${tokens.length - 1}\u0000`; });
  h = esc(h)
    .replace(/https?:\/\/[^\s<\u0000]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  return h.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[+i]);
}
function renderMd(src, interactive = true) {
  const out = [];
  let list = false;
  const closeList = () => { if (list) { out.push('</ul>'); list = false; } };
  src.split('\n').forEach((line, i) => {
    let m;
    if ((m = line.match(/^\s*[-*] \[( |x|X)\] ?(.*)$/))) {
      if (!list) { out.push('<ul>'); list = true; }
      const mIds = [...m[2].matchAll(/@\[[^\]\n]+\]\(t:([^)\s]+)\)/g)].map((x) => decodeURIComponent(x[1]));
      const done = m[1] !== ' ' || (mIds.length > 0 && mIds.every((id) => !findTask(id) || isDone(findTask(id))));
      out.push(`<li class="todo${done ? ' done' : ''}"><button type="button" class="cb" ${interactive ? `data-line="${i}"` : 'disabled'} aria-label="Marcar">${icon('check', 13)}</button><span>${mdInline(m[2])}</span></li>`);
    } else if ((m = line.match(/^\s*[-*] (.*)$/))) {
      if (!list) { out.push('<ul>'); list = true; }
      out.push(`<li class="bullet"><span>${mdInline(m[1])}</span></li>`);
    } else {
      closeList();
      if ((m = line.match(IMG_RE))) out.push(`<figure class="md-img"><img data-img-src="${esc(m[1])}" alt="Foto"></figure>`);
      else if ((m = line.match(/^(#{1,3}) (.*)$/))) out.push(`<h${m[1].length + 2}>${mdInline(m[2])}</h${m[1].length + 2}>`);
      else if (!line.trim()) out.push('<div class="sp"></div>');
      else out.push(`<p>${mdInline(line)}</p>`);
    }
  });
  closeList();
  return out.join('');
}

/* --- cartões que levam às páginas --- */
function groupPageCard(name) {
  const key = `group:${name}`;
  const first = (pageContent(key).split('\n').find((l) => l.trim()) || 'Brainstorm, ponto de situação, próximos passos…').replace(IMG_RE, 'Foto');
  return `<button type="button" class="page-card" data-k="pc" data-open-page="${esc(key)}" style="--c:${safeColor(groupColor(name))}">
    <span class="pc-icon">${icon('notebook-pen', 20)}</span>
    <span class="pc-body"><b>Página de ${esc(name)}</b><small>${esc(first.replace(/@\[([^\]]+)\]\([^)]+\)/g, '@$1').replace(/^[#\-*\s[\]x]+/i, ''))}</small></span>
    <span class="chev">${icon('chevron-right', 18)}</span></button>`;
}
function taskPageCard(t) {
  const key = `task:${t.id}`;
  const content = pageContent(key).trim();
  return `<section class="d-card"><h3>Página da tarefa</h3>
    ${content ? `<div class="md md-preview">${renderMd(content.split('\n').slice(0, 8).join('\n'), false)}</div>` : '<p class="d-muted small">Um sítio para pensares como vais avançar, apontar ideias e o ponto de situação.</p>'}
    <button type="button" class="d-btn inline" data-open-page="${esc(key)}">${icon('notebook-pen', 16)}${content ? 'Abrir página' : 'Começar a escrever'}</button></section>`;
}
function backlinks(kind, id) {
  const needle = `](${kind}:${enc(id)})`;
  return Object.keys(state.pages).filter((k) => pageContent(k).includes(needle));
}
function backlinksHtml(kind, id, label) {
  const links = backlinks(kind, id);
  if (!links.length) return '';
  return `<section class="d-card"><h3>${label}</h3><div class="chips">${links.map((k) =>
    `<button type="button" class="chip" data-open-page="${esc(k)}">${icon('notebook-pen', 14)}${esc(pageTitle(k))}</button>`).join('')}</div></section>`;
}

/* --- painel da página --- */
function openPage(key) {
  state.page = { key, editing: false };
  hideMentionBox();
  $('#page-status').textContent = '';
  renderPage();
  showPanel('page');
}

function onPageHidden() {
  const p = state.page;
  state.page = null;
  hideMentionBox();
  if (p && state.pages[p.key] && state.pages[p.key].dirty) { clearTimeout(pageTimer); syncPage(p.key); }
  render();
  renderDetail();
}

function renderPage() {
  const pg = state.page;
  if (!pg) return;
  setTimeout(() => hydrateImages($('#page')), 0);
  const content = pageContent(pg.key);
  $('#page-kind').textContent = pg.key.startsWith('group:') ? 'Página do grupo' : 'Página da tarefa';
  $('#page-title').textContent = pageTitle(pg.key);
  $('#page-mode').textContent = pg.editing ? 'Concluir' : 'Editar';
  $('#page-view').classList.toggle('hidden', pg.editing);
  $('#page-edit').classList.toggle('hidden', !pg.editing);
  if (!pg.editing) {
    $('#page-view').innerHTML = content.trim()
      ? renderMd(content)
      : '<p class="d-muted page-empty">Página vazia. Toca aqui para começar a escrever.<br><br>Dica: escreve <b>@</b> para mencionar uma tarefa ou evento, ou <b>@add</b> seguido do texto para criar uma tarefa (ex.: “@add Rever capítulo 2 sexta 15h”).</p>';
  }
  const banner = $('#page-drive');
  banner.classList.toggle('hidden', state.driveOk);
  if (!state.driveOk) {
    $('#page-drive-text').textContent = state.driveErr && state.driveErr !== 'scope'
      ? `Não foi possível usar a Google Drive (${state.driveErr}). Por agora, a página fica guardada só neste dispositivo.`
      : 'Para guardares as páginas na Google Drive (e as veres no telemóvel e no PC), a app precisa de uma nova autorização. Até lá, ficam só neste dispositivo.';
  }
  // Por baixo: tarefas e eventos do grupo (página de grupo) ou ligações (página de tarefa)
  let items = '';
  if (pg.key.startsWith('group:')) {
    const name = pg.key.slice(6);
    const tasks = openFirst(state.tasks.filter((t) => taskMeta(t).group === name));
    const evs = state.events.filter((e) => evMeta(e).group === name);
    items = group('Tarefas do grupo', tasks.length ? tasks.map((t) => taskHtml(t)).join('') : empty('Nenhuma tarefa neste grupo.'), tasks.length)
      + (evs.length ? group('Próximos eventos', evs.map((e) => eventHtml(e, evStart(e))).join(''), evs.length) : '');
  } else {
    const t = findTask(pg.key.slice(5));
    if (t) items = `<button type="button" class="d-btn" data-task-open="${esc(t.id)}">Ver detalhes da tarefa</button>`;
  }
  const pi = $('#page-items');
  if (pi.firstElementChild && items) patchHTML(pi, items); else pi.innerHTML = items;
  if (!$('#page-status').textContent) setPageStatus(state.driveOk ? '' : 'só neste dispositivo');
}

/* --- editor formatado (contenteditable): menções como chips enquanto escreves --- */
function lineClass(line) {
  if (/^#{1,3} /.test(line)) return 'l-h';
  if (/^\s*[-*] \[(x|X)\]/.test(line)) return 'l-todo done';
  if (/^\s*[-*] \[ \]/.test(line)) return 'l-todo';
  if (/^\s*[-*] /.test(line)) return 'l-li';
  return '';
}
function chipEl(kind, id, title) {
  const item = kind === 't' ? findTask(id) : findEvent(id);
  const label = item ? (kind === 't' ? item.title : item.summary || title) : title;
  const live = item && !(kind === 't' && isDone(item));
  return `<span class="mention${live ? '' : ' done'}" contenteditable="false" data-k="${kind}" data-id="${esc(id)}" data-title="${esc(label)}">${icon(live ? (kind === 't' ? 'square-check' : 'calendar') : (kind === 't' ? 'check-check' : 'calendar'), 14)}${esc(label)}</span>`;
}
const imgBlockHtml = (id) => `<div class="l-img" contenteditable="false" data-img="${esc(id)}"><img data-img-src="${esc(id)}" alt="Foto"><button type="button" class="img-x" aria-label="Remover foto">${icon('x', 16)}</button></div>`;
function mdToEditorHtml(src) {
  return src.split('\n').map((line) => {
    const im = line.match(IMG_RE);
    if (im) return imgBlockHtml(im[1]);
    const html = esc(line).replace(/@\[([^\]\n]+)\]\((t|e):([^)\s]+)\)/g, (_, title, k, id) => {
      // o texto já foi escapado: desfazemos o escape só para guardar o título/id nos atributos
      const un = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
      return chipEl(k, decodeURIComponent(un(id)), un(title));
    });
    return `<div class="${lineClass(line)}">${html || '<br>'}</div>`;
  }).join('');
}
function serializeEditor(root) {
  let out = '';
  const walk = (node) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) out += n.nodeValue.replace(/ /g, ' ');
      else if (n.nodeType === 1) {
        if (n.classList.contains('mention')) out += mentionText(n.dataset.k, n.dataset.id, n.dataset.title).trimEnd();
        else if (n.classList.contains('l-img')) {
          if (n.dataset.img) { if (out && !out.endsWith('\n')) out += '\n'; out += `![](img:${n.dataset.img})\n`; }
        }
        else if (n.tagName === 'BR') out += '\n';
        else if (n.tagName === 'DIV' || n.tagName === 'P') {
          if (out && !out.endsWith('\n')) out += '\n';
          walk(n);
          if (!out.endsWith('\n')) out += '\n';
        } else walk(n);
      }
    }
  };
  walk(root);
  return out.replace(/\n$/, '');
}
function styleLines() {
  for (const el of $('#page-text').children) {
    if (el.tagName === 'DIV' && !el.classList.contains('l-img')) el.className = lineClass(el.textContent);
  }
}
function caretToEnd(el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}

function setEditing(on) {
  setTimeout(() => hydrateImages($('#page')), 0);
  const pg = state.page;
  if (!pg) return;
  pg.editing = on;
  hideMentionBox();
  if (on) {
    const ed = $('#page-text');
    ed.innerHTML = mdToEditorHtml(pageContent(pg.key));
    renderPage();
    ed.focus();
    caretToEnd(ed);
  } else {
    renderPage();
  }
}

function currentLineEl() {
  const ed = $('#page-text');
  const s = getSelection();
  if (!s.rangeCount) return null;
  let n = s.anchorNode;
  while (n && n.parentNode !== ed) n = n.parentNode;
  return n;
}
function insertAtLineStart(prefix) {
  const ed = $('#page-text');
  ed.focus();
  let line = currentLineEl();
  if (!line) { ed.insertAdjacentHTML('beforeend', '<div><br></div>'); line = ed.lastChild; }
  if (line.nodeType === 3) { const d = document.createElement('div'); ed.insertBefore(d, line); d.appendChild(line); line = d; }
  const r = document.createRange();
  r.setStart(line, 0);
  r.collapse(true);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
  document.execCommand('insertText', false, prefix);
  if (line.lastChild && line.lastChild.tagName === 'BR' && line.childNodes.length > 1) line.lastChild.remove();
  caretToEnd(line);
  onPageInput();
}
function onToolbarClick(e) {
  if (e.target.closest('[data-photo]')) { e.preventDefault(); $('#photo-input').click(); return; }
  const b = e.target.closest('[data-ins]');
  if (!b) return;
  e.preventDefault();
  const v = b.dataset.ins;
  if (v === '@') {
    $('#page-text').focus();
    const ctx = textBeforeCaret();
    document.execCommand('insertText', false, ctx && ctx.text && !/\s$/.test(ctx.text) ? ' @' : '@');
    onPageInput();
  } else insertAtLineStart(v);
}

function hideMentionBox() {
  state.mention = null;
  const box = $('#mention-box');
  if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
}

function mentionCandidates(q, groupName) {
  const n = deaccent(q);
  const items = [
    ...state.tasks.filter((t) => !isDone(t)).map((t) => ({ kind: 't', id: t.id, title: t.title, group: taskMeta(t).group, sub: t.due ? dayName(taskDue(t)) : 'Tarefa' })),
    ...state.events.map((e) => ({ kind: 'e', id: evKey(e), title: e.summary || '(sem título)', group: evMeta(e).group, sub: `${dayName(evStart(e))}${e.start.dateTime ? ' ' + hm(evStart(e)) : ''}` })),
  ].filter((x) => !n || deaccent(x.title).includes(n));
  items.sort((a, b) => (b.group === groupName) - (a.group === groupName));
  return items.slice(0, 6);
}

// Texto antes do cursor dentro do nó de texto atual (as menções partem o texto em nós diferentes).
function textBeforeCaret() {
  const s = getSelection();
  if (!s.rangeCount || !s.isCollapsed) return null;
  const node = s.anchorNode;
  if (!node || node.nodeType !== 3 || !$('#page-text').contains(node)) return { node: null, offset: 0, text: '' };
  return { node, offset: s.anchorOffset, text: node.nodeValue.slice(0, s.anchorOffset).replace(/ /g, ' ') };
}

function onPageInput() {
  const pg = state.page;
  if (!pg || !pg.editing) return;
  const ed = $('#page-text');
  styleLines();
  setPageContent(pg.key, serializeEditor(ed));
  const ctx = textBeforeCaret();
  const box = $('#mention-box');
  let m;
  if (ctx && ctx.node && (m = ctx.text.match(/(?:^|\s)@add\s+(.+)$/i))) {
    const text = m[1].trim();
    const r = parseQuick(text);
    state.mention = { type: 'add', node: ctx.node, start: ctx.text.lastIndexOf('@'), end: ctx.offset, text };
    const g = pageGroup(pg.key);
    box.innerHTML = `<button type="button" class="mb-item create" data-create>
      <span>${icon('plus', 16)}</span><span><b>Criar tarefa “${esc(r ? r.title : text)}”</b>
      <small>${r ? esc(r.label) + ' · ' : ''}${g ? 'grupo ' + esc(g) + ' · ' : ''}toca ou carrega Enter</small></span></button>`;
    box.classList.remove('hidden');
  } else if (ctx && ctx.node && (m = ctx.text.match(/(?:^|\s)@([^\s@]{0,30})$/))) {
    const q = m[1];
    const list = mentionCandidates(q, pageGroup(pg.key));
    state.mention = { type: 'mention', node: ctx.node, start: ctx.offset - q.length - 1, end: ctx.offset };
    box.innerHTML = list.map((x) => `<button type="button" class="mb-item" data-pick="${x.kind}" data-pid="${esc(x.id)}" data-ptitle="${esc(x.title)}">
        <span>${icon(x.kind === 't' ? 'square-check' : 'calendar', 16)}</span><span><b>${esc(x.title)}</b><small>${esc(x.sub)}${x.group ? ' · ' + esc(x.group) : ''}</small></span></button>`).join('')
      + '<div class="mb-hint">Escreve <b>@add</b> e o texto para criar uma tarefa nova</div>';
    box.classList.remove('hidden');
  } else {
    hideMentionBox();
  }
}

function replaceMention(kind, id, title) {
  const ctx = state.mention;
  if (!ctx || !ctx.node || !ctx.node.isConnected) { hideMentionBox(); return; }
  const r = document.createRange();
  r.setStart(ctx.node, Math.max(0, ctx.start));
  r.setEnd(ctx.node, Math.min(ctx.node.nodeValue.length, ctx.end));
  r.deleteContents();
  const tmp = document.createElement('div');
  tmp.innerHTML = chipEl(kind, id, title);
  const chip = tmp.firstChild;
  const space = document.createTextNode(' ');
  r.insertNode(space);
  r.insertNode(chip);
  const s = getSelection();
  const after = document.createRange();
  after.setStart(space, 1);
  after.collapse(true);
  s.removeAllRanges();
  s.addRange(after);
  hideMentionBox();
  $('#page-text').focus();
  onPageInput();
}
const mentionText = (kind, id, title) => `@[${String(title).replace(/[\]\n]/g, ' ').trim()}](${kind}:${enc(id)}) `;

async function createFromAdd() {
  const ctx = state.mention;
  if (!ctx || ctx.type !== 'add' || !state.page) return;
  const r = parseQuick(ctx.text);
  const title = r ? r.title : ctx.text;
  const groupName = pageGroup(state.page.key);
  const body = { title, notes: buildTaskNotes({ time: r && r.time, group: groupName, notes: '' }) };
  if (r) body.due = `${ymd(r.date)}T00:00:00.000Z`;
  try {
    const t = await api(`${TASKS}/lists/@default/tasks`, { method: 'POST', body: JSON.stringify(body) });
    state.tasks.push(t);
    saveCache();
    replaceMention('t', t.id, t.title);
    toast(`Tarefa criada${r ? ' para ' + r.label : ''} ✓`);
  } catch (err) { fail(err); }
}

function onMentionBoxClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  e.preventDefault();
  if (b.dataset.create !== undefined) createFromAdd();
  else if (b.dataset.pick) replaceMention(b.dataset.pick, b.dataset.pid, b.dataset.ptitle);
}

function onPageKeydown(e) {
  if (e.key === 'Enter' && state.mention && state.mention.type === 'add') { e.preventDefault(); createFromAdd(); }
  else if (e.key === 'Escape' && state.mention) hideMentionBox();
}

function onPagePaste(e) {
  const cd = e.clipboardData || window.clipboardData;
  const files = [...(cd.files || [])].filter((f) => f.type.startsWith('image/'));
  e.preventDefault();
  if (files.length) { addPhotos(files); return; }
  document.execCommand('insertText', false, cd.getData('text/plain'));
}

/* ---------- fotos nas páginas (guardadas na pasta privada da app na Drive) ---------- */
const IMG_CACHE = 'agenda-img-v1';
const imgUrls = new Map(); // id -> URL local (blob)
const imgKey = (id) => `https://agenda.local/img/${id}`;

async function imageUrl(id) {
  if (imgUrls.has(id)) return imgUrls.get(id);
  let blob = null;
  try { const hit = await (await caches.open(IMG_CACHE)).match(imgKey(id)); if (hit) blob = await hit.blob(); } catch { /* sem cache */ }
  if (!blob) {
    if (!tokenValid()) return null;
    const res = await fetch(`${DRIVE}/files/${enc(id)}?alt=media`, { headers: { Authorization: 'Bearer ' + state.token } });
    if (!res.ok) return null;
    blob = await res.blob();
    try { await (await caches.open(IMG_CACHE)).put(imgKey(id), new Response(blob)); } catch { /* sem cache */ }
  }
  const url = URL.createObjectURL(blob);
  imgUrls.set(id, url);
  return url;
}

function hydrateImages(root = document) {
  root.querySelectorAll('img[data-img-src]:not([src])').forEach(async (img) => {
    img.setAttribute('src', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
    img.classList.add('loading');
    const url = await imageUrl(img.dataset.imgSrc).catch(() => null);
    if (url) { img.src = url; img.classList.remove('loading'); } else img.classList.add('broken');
  });
}

// Reduz a foto (máx. 1600 px, JPEG) para poupar espaço e acelerar.
function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1600 / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      cv.toBlob((b) => (b ? resolve(b) : reject(new Error('imagem'))), 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Não foi possível abrir a imagem')); };
    img.src = url;
  });
}

async function uploadImage(blob) {
  const b = 'agendaimg' + Math.random().toString(36).slice(2);
  const meta = JSON.stringify({ name: `img-${Date.now()}.jpg`, parents: ['appDataFolder'], mimeType: 'image/jpeg' });
  const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: image/jpeg\r\n\r\n`, blob, `\r\n--${b}--`]);
  const f = await api(`${DRIVE_UP}/files?uploadType=multipart&fields=id`, { method: 'POST', body, headers: { 'Content-Type': `multipart/related; boundary=${b}` } });
  imgUrls.set(f.id, URL.createObjectURL(blob));
  try { await (await caches.open(IMG_CACHE)).put(imgKey(f.id), new Response(blob)); } catch { /* sem cache */ }
  return f.id;
}

let editorRange = null; // posição do cursor no editor (para inserir a foto no sítio certo)
document.addEventListener('selectionchange', () => {
  const sel = getSelection();
  if (sel.rangeCount && $('#page-text') && $('#page-text').contains(sel.anchorNode)) editorRange = sel.getRangeAt(0).cloneRange();
});

function insertImageBlockPlaceholder() {
  const ed = $('#page-text');
  let line = null;
  if (editorRange && ed.contains(editorRange.startContainer)) {
    line = editorRange.startContainer;
    while (line && line.parentNode !== ed) line = line.parentNode;
  }
  const ph = document.createElement('div');
  ph.className = 'l-img uploading';
  ph.contentEditable = 'false';
  ph.innerHTML = `<span class="img-wait">${icon('image', 20)}A carregar foto…</span>`;
  if (line && line.nextSibling) ed.insertBefore(ph, line.nextSibling);
  else if (line) ed.appendChild(ph);
  else ed.appendChild(ph);
  if (!ph.nextSibling || ph.nextSibling.classList?.contains('l-img')) {
    const after = document.createElement('div');
    after.innerHTML = '<br>';
    ed.insertBefore(after, ph.nextSibling);
  }
  return ph;
}

async function addPhotos(files) {
  if (!state.page || !state.page.editing) return;
  if (!state.driveOk) { toast('Para guardar fotos, autoriza primeiro a Google Drive (botão na página).'); return; }
  if (!ensureAuth(() => addPhotos(files))) return;
  for (const file of files) {
    const ph = insertImageBlockPlaceholder();
    try {
      const id = await uploadImage(await shrinkImage(file));
      const tmp = document.createElement('div');
      tmp.innerHTML = imgBlockHtml(id);
      const block = tmp.firstChild;
      ph.replaceWith(block);
      hydrateImages(block);
      const next = block.nextSibling;
      if (next) { const r = document.createRange(); r.selectNodeContents(next); r.collapse(true); const s2 = getSelection(); s2.removeAllRanges(); s2.addRange(r); }
      onPageInput();
    } catch (err) {
      ph.remove();
      fail(err);
    }
  }
}

function openLightbox(src) {
  const lb = $('#lightbox');
  lb.querySelector('img').src = src;
  lb.classList.remove('hidden');
}

function onPageViewClick(e) {
  const cb = e.target.closest('[data-line]');
  if (cb) {
    const lines = pageContent(state.page.key).split('\n');
    const i = Number(cb.dataset.line);
    lines[i] = lines[i].replace(/\[( |x|X)\]/, (m, c) => (c === ' ' ? '[x]' : '[ ]'));
    setPageContent(state.page.key, lines.join('\n'));
    renderPage();
    return;
  }
  if (e.target.closest('button, a')) return;
  setEditing(true);
}

function openMention(kind, id) {
  if (kind === 't') {
    if (findTask(id)) openDetail('task', id);
    else toast('Esta tarefa foi apagada ou concluída há mais de 14 dias.');
  } else if (findEvent(id)) openDetail('event', id);
  else toast('Este evento já passou, foi apagado ou é para daqui a mais de 7 dias.');
}

/* ---------- arranque ---------- */
function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon, Number(el.dataset.size) || 18));
    el.classList.add('ic-box');
    el.removeAttribute('data-icon');
  });
}

function init() {
  hydrateIcons();
  $('#today-label').textContent = cap(fmtDay(new Date(), { weekday: 'long', day: 'numeric', month: 'long' }));

  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
  window.addEventListener('resize', moveIndicator);
  $('#side-new').addEventListener('click', () => openSheet());
  $('#side-groups').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.manage !== undefined) openGroups();
    else if (b.dataset.filter !== undefined) { state.group = b.dataset.filter || null; render('fade'); }
  });
  $('#scrim').addEventListener('click', closeTopPanel);
  document.querySelectorAll('[data-open-settings]').forEach((b) => b.addEventListener('click', openSettings));
  $('#settings-body').addEventListener('click', onSettingsClick);
  $('#settings-body').addEventListener('input', (e) => {
    if (e.target.id === 'accent-custom') Theme.set({ accent: e.target.value });
    if (e.target.id === 'bg-intensity') Theme.set({ intensity: Number(e.target.value) });
  });
  $('#settings-body').addEventListener('change', (e) => { if (e.target.id === 'accent-custom') renderSettings(); });
  $('#bg-file').addEventListener('change', onBgFile);
  $('#settings-close').addEventListener('click', () => $('#settings-sheet').close());
  $('#settings-reset').addEventListener('click', () => { Theme.reset(); renderSettings(); });
  $('#settings-sheet').addEventListener('click', (e) => { if (e.target.id === 'settings-sheet') $('#settings-sheet').close(); });
  document.querySelectorAll('.seg button[data-type]').forEach((b) => b.addEventListener('click', () => setAddType(b.dataset.type)));
  $('#login-btn').addEventListener('click', login);
  $('#refresh').addEventListener('click', () => (tokenValid() ? loadAll() : login()));
  $('#fab').addEventListener('click', () => openSheet());
  $('#cancel').addEventListener('click', () => $('#sheet').close());
  $('#add-form').addEventListener('submit', onSubmit);
  $('#add-form').allDay.addEventListener('change', toggleTimes);
  $('#add-form').title.addEventListener('input', onTitleInput);
  $('#quick-hint').addEventListener('click', toggleQuick);
  $('#form-groups').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.manage !== undefined) openGroups();
    else if (b.dataset.formgroup !== undefined) {
      state.formGroup = state.formGroup === b.dataset.formgroup ? '' : b.dataset.formgroup;
      renderFormGroups();
    }
  });
  $('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') $('#sheet').close(); });

  $('#day-prev').addEventListener('click', () => (state.view === 'week' ? changeWeek(-1) : changeDay(-1)));
  $('#day-next').addEventListener('click', () => (state.view === 'week' ? changeWeek(1) : changeDay(1)));
  $('#day-today').addEventListener('click', () => (state.view === 'week' ? changeWeek(0) : changeDay(0)));
  $('#day-pick').addEventListener('click', () => {
    const inp = $('#day-input');
    inp.value = ymd(selectedDay());
    try { inp.showPicker(); } catch { inp.focus(); inp.click(); }
  });
  $('#day-input').addEventListener('change', (e) => {
    if (!e.target.value) return;
    const picked = parseYmd(e.target.value);
    if (state.view === 'week') scrollToDay(picked);
    else goToDay(picked);
  });
  window.addEventListener('scroll', onCalScroll, { passive: true });
  $('#content').addEventListener('submit', async (e) => {
    const f = e.target.closest('.qa-form');
    if (!f) return;
    e.preventDefault();
    const input = f.qa;
    const text = input.value.trim();
    if (!text) return;
    if (!ensureAuth(() => f.requestSubmit())) return;
    input.disabled = true;
    try {
      const { due } = await quickAddTask(f.dataset.qa, text);
      if (due !== f.dataset.qa) state.expandedDay = due;
      render();
      const again = document.querySelector(`.qa-form[data-qa="${state.expandedDay}"] input`);
      if (again) again.focus();
      toast(`Tarefa adicionada${due !== f.dataset.qa ? ' para ' + dayName(parseYmd(due)).toLowerCase() : ''} ✓`);
    } catch (err) { input.disabled = false; fail(err); }
  });
  $('#content').addEventListener('click', (e) => {
    const ex = e.target.closest('[data-expand]');
    if (ex) {
      state.expandedDay = state.expandedDay === ex.dataset.expand ? null : ex.dataset.expand;
      pendingAnchor = `d:${ex.dataset.expand}`;
      render();
      const inp = document.querySelector(`.qa-form[data-qa="${state.expandedDay}"] input`);
      if (inp && matchMedia('(hover: hover)').matches) inp.focus();
      return;
    }
    const qe = e.target.closest('[data-qa-event]');
    if (qe) { openSheet({ preset: { type: 'event', date: qe.dataset.qaEvent } }); return; }
    const qo = e.target.closest('[data-qa-open]');
    if (qo) { goToDay(parseYmd(qo.dataset.qaOpen)); return; }
    const done = e.target.closest('[data-task]');
    if (done) { done.classList.toggle('done'); setTimeout(() => toggleTask(done.dataset.task), 200); return; }
    const evb = e.target.closest('[data-ev]');
    if (evb) { openDetail('event', evb.dataset.ev); return; }
    const tb = e.target.closest('[data-task-open]');
    if (tb) openDetail('task', tb.dataset.taskOpen);
  });
  let touch = null;
  $('#content').addEventListener('touchstart', (e) => {
    if ((state.view !== 'today' && state.view !== 'week') || e.touches.length !== 1) { touch = null; return; }
    touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
  }, { passive: true });
  $('#content').addEventListener('touchend', (e) => {
    if (!touch) return;
    const dx = e.changedTouches[0].clientX - touch.x;
    const dy = e.changedTouches[0].clientY - touch.y;
    if (Math.abs(dx) > 70 && Math.abs(dy) < 45 && Date.now() - touch.t < 600) {
      if (state.view === 'week') changeWeek(dx < 0 ? 1 : -1); else changeDay(dx < 0 ? 1 : -1);
    }
    touch = null;
  }, { passive: true });
  $('#groupbar').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.manage !== undefined) openGroups();
    else if (b.dataset.filter !== undefined) { state.group = b.dataset.filter || null; render('fade'); }
  });

  setupLongPress($('#content'));
  setupLongPress($('#page-items'));
  document.addEventListener('click', (e) => {
    if (swallowClick && !e.target.closest('#ctx-menu')) { e.preventDefault(); e.stopPropagation(); swallowClick = false; }
  }, true);
  $('#ctx-menu').addEventListener('click', onCtxAction);
  $('#ctx-scrim').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (ctxOpen && ctxOpen.fingerDown) return; // ainda é o dedo que abriu o menu
    closeCtxMenu();
  });
  $('#ctx-scrim').addEventListener('contextmenu', (e) => e.preventDefault());
  $('#ctx-menu').addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtxMenu(); });

  $('#detail-back').addEventListener('click', closeDetail);
  $('#detail-edit').addEventListener('click', editCurrent);
  $('#detail-delete').addEventListener('click', deleteCurrent);
  $('#detail-body').addEventListener('click', onDetailClick);
  $('#detail-body').addEventListener('input', onDetailInput);
  window.addEventListener('popstate', () => {
    if (ignorePops) { ignorePops--; return; }
    hideTopPanel();
  });

  // Páginas
  $('#page-back').addEventListener('click', closeTopPanel);
  $('#page-mode').addEventListener('click', () => setEditing(!state.page.editing));
  $('#page-view').addEventListener('click', onPageViewClick);
  $('#page-text').addEventListener('input', onPageInput);
  $('#page-text').addEventListener('keydown', onPageKeydown);
  $('#page-text').addEventListener('paste', onPagePaste);
  $('#page-text').addEventListener('dragover', (e) => { if ([...(e.dataTransfer.items || [])].some((i) => i.type.startsWith('image/'))) e.preventDefault(); });
  $('#page-text').addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    addPhotos(files);
  });
  $('#page-text').addEventListener('click', (e) => {
    const x = e.target.closest('.img-x');
    if (x) { e.preventDefault(); const blk = x.closest('.l-img'); blk.remove(); onPageInput(); return; }
    const im = e.target.closest('.l-img img');
    if (im && im.src) openLightbox(im.src);
  });
  $('#photo-input').addEventListener('change', (e) => {
    const files = [...e.target.files].filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    if (files.length) addPhotos(files);
  });
  $('#page-view').addEventListener('click', (e) => {
    const im = e.target.closest('.md-img img');
    if (im && im.src) { e.stopPropagation(); openLightbox(im.src); }
  }, true);
  $('#lightbox').addEventListener('click', () => $('#lightbox').classList.add('hidden'));
  $('#page-text').addEventListener('keyup', (e) => { if (e.key.startsWith('Arrow')) onPageInput(); });
  $('#page-text').addEventListener('click', onPageInput);
  $('#md-toolbar').addEventListener('mousedown', (e) => e.preventDefault());
  $('#md-toolbar').addEventListener('click', onToolbarClick);
  $('#mention-box').addEventListener('mousedown', (e) => e.preventDefault());
  $('#mention-box').addEventListener('click', onMentionBoxClick);
  $('#page-drive-btn').addEventListener('click', () => {
    if (!tokenClient) { toast('A carregar o Google… tenta outra vez.'); return; }
    tokenClient.requestAccessToken({ prompt: 'consent' });
  });
  $('#page-items').addEventListener('click', (e) => {
    const done = e.target.closest('[data-task]');
    if (done) { done.classList.toggle('done'); setTimeout(() => toggleTask(done.dataset.task), 200); return; }
    const evb = e.target.closest('[data-ev]');
    if (evb) { openDetail('event', evb.dataset.ev); return; }
    const tb = e.target.closest('[data-task-open]');
    if (tb) openDetail('task', tb.dataset.taskOpen);
  });
  // Ligações para páginas e menções, em qualquer sítio da app
  document.addEventListener('click', (e) => {
    const op = e.target.closest('[data-open-page]');
    if (op) { openPage(op.dataset.openPage); return; }
    const mn = e.target.closest('[data-mention]');
    if (mn) openMention(mn.dataset.mention, mn.dataset.mid);
  });

  $('#groups-sheet').addEventListener('click', onGroupsClick);
  $('#groups-sheet').addEventListener('close', onGroupsClosed);
  $('#group-form').addEventListener('submit', onGroupAdd);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && tokenValid() && !panels.length && !$('#sheet').open) loadAll();
  });

  const cache = store.get('cache');
  if (cache) {
    state.events = cache.events || []; state.tasks = cache.tasks || []; state.calendars = cache.calendars || [];
    state.loaded = true;
  }

  const auth = store.get('auth');
  if (auth && auth.expires > Date.now()) {
    state.token = auth.token; state.expires = auth.expires;
    state.driveOk = (auth.scope || '').includes(DRIVE_SCOPE);
    state.driveErr = state.driveOk ? '' : 'scope';
    showApp(); render(); loadAll();
  } else {
    needLogin(); render();
  }
  initAuth();

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();
