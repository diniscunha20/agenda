'use strict';

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/tasks',
].join(' ');
const CAL = 'https://www.googleapis.com/calendar/v3';
const TASKS = 'https://tasks.googleapis.com/tasks/v1';
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const DAYS = 7;

const state = {
  token: null, expires: 0, view: 'today', addType: 'event',
  calendars: [], events: [], tasks: [], loaded: false, loading: false,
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

function dayName(d) {
  const today = startOfDay(new Date());
  const diff = Math.round((startOfDay(d) - today) / 86400000);
  if (diff === 0) return 'Hoje';
  if (diff === 1) return 'Amanhã';
  if (diff === -1) return 'Ontem';
  const s = fmtDay(d, { weekday: 'long', day: 'numeric', month: 'short' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeColor = (c) => /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#4f46e5';
const safeUrl = (u) => /^https:\/\//.test(u || '') ? u : '#';

/* ---------- datas escritas no texto ("15 dez 15h", "hoje", "sexta às 10h") ---------- */
const MONTHS = { jan: 0, fev: 1, mar: 2, abr: 3, mai: 4, jun: 5, jul: 6, ago: 7, set: 8, out: 9, nov: 10, dez: 11 };
const WEEKDAYS = { dom: 0, domingo: 0, seg: 1, segunda: 1, ter: 2, terca: 2, qua: 3, quarta: 3, qui: 4, quinta: 4, sex: 5, sexta: 5, sab: 6, sabado: 6 };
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

const TIME_RULES = [
  { re: /(?:^|\s)(?:(?:as|a|pelas|ate)\s+)?(\d{1,2})(?:h(\d{2})?|:(\d{2}))(?:m|min)?\s*$/, fn: (m) => [+m[1], +(m[2] || m[3] || 0)] },
  { re: /(?:^|\s)(?:as|pelas)\s+(\d{1,2})\s*$/, fn: (m) => [+m[1], 0] },
];
const DATE_RULES = [
  { re: /(?:^|\s)(?:(?:para|ate)\s+)?(depois de amanha|amanha|hoje)\s*$/,
    fn: (m) => addDays(today(), { hoje: 0, amanha: 1, 'depois de amanha': 2 }[m[1]]) },
  { re: /(?:^|\s)(?:em|daqui a)\s+(\d{1,3})\s+dias?\s*$/, fn: (m) => addDays(today(), +m[1]) },
  { re: /(?:^|\s)(?:(?:na|no|ate|para)\s+)?(proxim[ao]\s+)?(segunda|terca|quarta|quinta|sexta|sabado|domingo|seg|ter|qua|qui|sex|sab|dom)(?:[\s-]feira)?\s*$/,
    fn: (m) => {
      const t = today();
      let diff = (WEEKDAYS[m[2]] - t.getDay() + 7) % 7;
      if (m[1] && diff === 0) diff = 7;
      return addDays(t, diff);
    } },
  { re: /(?:^|\s)(?:(?:dia|a|ate|para|no)\s+)?(\d{1,2})\s*(?:de\s+)?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?(?:\s+(?:de\s+)?(\d{4}))?\s*$/,
    fn: (m) => (m[3] ? validDate(+m[3], MONTHS[m[2]], +m[1]) : nextOccurrence(MONTHS[m[2]], +m[1])) },
  { re: /(?:^|\s)(?:(?:dia|a|ate|para|no)\s+)?(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?\s*$/,
    fn: (m) => {
      if (!m[3]) return nextOccurrence(+m[2] - 1, +m[1]);
      const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
      return validDate(y, +m[2] - 1, +m[1]);
    } },
  { re: /(?:^|\s)dia\s+(\d{1,2})\s*$/,
    fn: (m) => {
      const t = today();
      const dt = validDate(t.getFullYear(), t.getMonth(), +m[1]);
      if (dt && dt >= t) return dt;
      const n = new Date(t.getFullYear(), t.getMonth() + 1, 1);
      return validDate(n.getFullYear(), n.getMonth(), +m[1]);
    } },
];

function parseQuick(text) {
  let cut = text.length, date = null, time = null;
  for (let round = 0; round < 3; round++) {
    while (cut > 0 && /[\s,;–-]/.test(text[cut - 1])) cut--;
    const norm = deaccent(text.slice(0, cut));
    let hit = false;
    if (!time) {
      for (const r of TIME_RULES) {
        const m = norm.match(r.re);
        if (!m) continue;
        const [h, mi] = r.fn(m);
        if (h < 24 && mi < 60) { time = `${pad(h)}:${pad(mi)}`; cut = m.index; hit = true; }
        break;
      }
    }
    if (!hit && !date) {
      for (const r of DATE_RULES) {
        const m = norm.match(r.re);
        if (!m) continue;
        const d = r.fn(m);
        if (d) { date = d; cut = m.index; hit = true; }
        break;
      }
    }
    if (!hit) break;
  }
  if (!date && !time) return null;
  const title = text.slice(0, cut).replace(/[\s,;:–-]+$/, '').trim();
  if (!title) return null;
  if (!date) date = today();
  const day = dayName(date);
  const label = (['Hoje', 'Amanhã'].includes(day) ? day : fmtDay(date, { weekday: 'short', day: 'numeric', month: 'short' })) + (time ? ` · ${time}` : '');
  return { title, date, time, label };
}

/* ---------- UI helpers ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

function setLoading(on) {
  state.loading = on;
  $('#refresh').classList.toggle('spin', on);
}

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
  store.set('auth', { token: state.token, expires: state.expires });
  store.set('authed', true);
  showApp();
  loadAll();
}

function login() {
  if (!configOk()) { toast('Falta o CLIENT_ID em config.js'); return; }
  if (!tokenClient) { toast('A carregar o Google… tenta outra vez.'); return; }
  tokenClient.requestAccessToken({ prompt: store.get('authed') ? '' : 'consent' });
}

function tokenValid() { return state.token && Date.now() < state.expires; }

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

async function loadEvents() {
  const start = startOfDay(new Date());
  const end = addDays(start, DAYS);
  const params = new URLSearchParams({
    timeMin: start.toISOString(), timeMax: end.toISOString(),
    singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
  });
  const lists = await Promise.all(state.calendars.map((c) =>
    api(`${CAL}/calendars/${encodeURIComponent(c.id)}/events?${params}`)
      .then((d) => (d.items || []).map((e) => ({ ...e, _color: c.backgroundColor, _cal: c.summaryOverride || c.summary })))
      .catch((err) => { if (err.message === 'auth') throw err; return []; })));
  state.events = lists.flat()
    .filter((e) => e.status !== 'cancelled' && e.start)
    .sort((a, b) => evStart(a) - evStart(b));
}

async function loadTasks() {
  const params = new URLSearchParams({ showCompleted: 'false', showHidden: 'false', maxResults: '100' });
  const d = await api(`${TASKS}/lists/@default/tasks?${params}`);
  state.tasks = (d.items || []).filter((t) => t.title && t.status !== 'completed').sort((a, b) => {
    const da = taskDue(a), db = taskDue(b);
    if (da && db) return da - db;
    if (da) return -1;
    if (db) return 1;
    return (a.position || '').localeCompare(b.position || '');
  });
}

async function loadAll() {
  if (state.loading) return;
  if (!tokenValid()) { needLogin(); return; }
  setLoading(true);
  try {
    await Promise.all([loadCalendars().then(loadEvents), loadTasks()]);
    state.loaded = true;
    store.set('cache', { events: state.events, tasks: state.tasks, at: Date.now() });
    render();
  } catch (err) {
    if (err.message !== 'auth') toast('Erro ao carregar: ' + err.message);
  } finally {
    setLoading(false);
  }
}

async function completeTask(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  state.tasks = state.tasks.filter((x) => x.id !== id);
  render();
  try {
    await api(`${TASKS}/lists/@default/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'completed' }),
    });
    toast('Tarefa concluída ✓');
  } catch (err) {
    state.tasks.push(t);
    render();
    if (err.message !== 'auth') toast('Erro: ' + err.message);
  }
}

/* ---------- render ---------- */
function eventsOnDay(day) {
  const s = startOfDay(day), e = addDays(s, 1);
  return state.events.filter((ev) => evStart(ev) < e && evEnd(ev) > s);
}

function eventHtml(ev, day) {
  let time;
  if (!ev.start.dateTime) time = 'Dia todo';
  else {
    const s = evStart(ev), e = evEnd(ev), d0 = startOfDay(day), d1 = addDays(d0, 1);
    time = `${s < d0 ? '…' : hm(s)}<small>${e > d1 ? '…' : hm(e)}</small>`;
  }
  return `<a class="item ev" href="${esc(safeUrl(ev.htmlLink))}" target="_blank" rel="noopener">
    <span class="bar" style="background:${safeColor(ev._color)}"></span>
    <span class="time">${time}</span>
    <span class="body"><span class="title">${esc(ev.summary || '(sem título)')}</span>
    ${ev.location ? `<span class="meta">${esc(ev.location)}</span>` : ''}</span>
  </a>`;
}

function taskHtml(t, showDue = true) {
  const due = taskDue(t);
  const overdue = due && due < startOfDay(new Date());
  return `<div class="item task">
    <button class="check" data-task="${esc(t.id)}" aria-label="Concluir ${esc(t.title)}"></button>
    <span class="body"><span class="title">${esc(t.title)}</span>
    ${t.notes ? `<span class="meta">${esc(t.notes)}</span>` : ''}</span>
    ${showDue && due ? `<span class="due ${overdue ? 'late' : ''}">${esc(dayName(due))}</span>` : ''}
  </div>`;
}

const empty = (msg) => `<p class="empty">${msg}</p>`;
const group = (title, inner, count) => `<section class="group"><h3>${title}${count != null ? `<span>${count}</span>` : ''}</h3>${inner}</section>`;

function renderToday() {
  const today = startOfDay(new Date());
  const evs = eventsOnDay(today);
  const tasks = state.tasks.filter((t) => { const d = taskDue(t); return d && d <= today; });
  return group('Eventos', evs.length ? evs.map((e) => eventHtml(e, today)).join('') : empty('Nada marcado para hoje.'), evs.length)
    + group('Tarefas', tasks.length ? tasks.map((t) => taskHtml(t, taskDue(t) < today)).join('') : empty('Sem tarefas para hoje. 🎉'), tasks.length);
}

function renderWeek() {
  const today = startOfDay(new Date());
  let html = '';
  for (let i = 0; i < DAYS; i++) {
    const day = addDays(today, i);
    const evs = eventsOnDay(day);
    const tasks = state.tasks.filter((t) => { const d = taskDue(t); return d && +d === +day; });
    const inner = evs.map((e) => eventHtml(e, day)).join('') + tasks.map((t) => taskHtml(t, false)).join('');
    html += group(dayName(day), inner || empty('Livre'), null);
  }
  return html;
}

function renderTasks() {
  const today = startOfDay(new Date());
  const late = [], now = [], next = [], none = [];
  for (const t of state.tasks) {
    const d = taskDue(t);
    if (!d) none.push(t); else if (d < today) late.push(t); else if (+d === +today) now.push(t); else next.push(t);
  }
  if (!state.tasks.length) return empty('Não tens tarefas por fazer. 🎉');
  const g = (title, list, due) => list.length ? group(title, list.map((t) => taskHtml(t, due)).join(''), list.length) : '';
  return g('Atrasadas', late, true) + g('Hoje', now, false) + g('Próximas', next, true) + g('Sem data', none, false);
}

function render() {
  const titles = { today: 'Hoje', week: 'Próximos 7 dias', tasks: 'Tarefas' };
  $('#view-title').textContent = titles[state.view];
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  if (!state.loaded) return;
  const fn = { today: renderToday, week: renderWeek, tasks: renderTasks }[state.view];
  $('#content').innerHTML = fn();
}

/* ---------- formulário ---------- */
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
  hint.textContent = quick.ignored
    ? `Data ignorada · tocar para usar ${r.label}`
    : `📅 ${r.label} · tocar para ignorar`;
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
  else if (state.addType === 'task') $('#add-form').date.value = '';
  renderQuick();
}

function setAddType(type) {
  state.addType = type;
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
  $('.event-only').classList.toggle('hidden', type !== 'event');
  $('#date-label').textContent = type === 'event' ? 'Data' : 'Data (opcional)';
}

function openSheet() {
  const f = $('#add-form');
  f.reset();
  const now = new Date();
  const h = Math.min(now.getHours() + 1, 22);
  const type = state.view === 'tasks' ? 'task' : 'event';
  f.date.value = type === 'event' ? ymd(now) : '';
  f.start.value = `${pad(h)}:00`;
  f.end.value = `${pad(h + 1)}:00`;
  quick.result = null; quick.ignored = false; quick.key = '';
  renderQuick();
  setAddType(type);
  toggleTimes();
  $('#sheet').showModal();
  setTimeout(() => f.title.focus(), 50);
}

function toggleTimes() {
  $('.times').classList.toggle('hidden', $('#add-form').allDay.checked);
}

async function onSubmit(ev) {
  ev.preventDefault();
  const f = $('#add-form');
  const q = quick.result && !quick.ignored ? quick.result : null;
  const title = q ? q.title : f.title.value.trim();
  const date = f.date.value;
  let notes = f.notes.value.trim();
  // O Google Tasks só guarda o dia, por isso a hora fica nas notas.
  if (q && q.time && state.addType === 'task') notes = `🕒 ${q.time}${notes ? '\n' + notes : ''}`;
  if (!title) return;
  const btn = $('#save');
  btn.disabled = true;
  try {
    if (state.addType === 'event') {
      if (!date) { toast('Escolhe a data.'); return; }
      const body = { summary: title };
      if (notes) body.description = notes;
      if (f.allDay.checked) {
        body.start = { date };
        body.end = { date: ymd(addDays(parseYmd(date), 1)) };
      } else {
        const s = f.start.value, e = f.end.value;
        if (!s || !e) { toast('Indica a hora de início e fim.'); return; }
        const endDate = e <= s ? ymd(addDays(parseYmd(date), 1)) : date;
        body.start = { dateTime: `${date}T${s}:00`, timeZone: TZ };
        body.end = { dateTime: `${endDate}T${e}:00`, timeZone: TZ };
      }
      await api(`${CAL}/calendars/primary/events`, { method: 'POST', body: JSON.stringify(body) });
      await loadEvents();
      toast('Evento adicionado ao Google Calendar ✓');
    } else {
      const body = { title };
      if (notes) body.notes = notes;
      if (date) body.due = `${date}T00:00:00.000Z`;
      await api(`${TASKS}/lists/@default/tasks`, { method: 'POST', body: JSON.stringify(body) });
      await loadTasks();
      toast('Tarefa adicionada ✓');
    }
    $('#sheet').close();
    render();
  } catch (err) {
    if (err.message === 'auth') $('#sheet').close();
    else toast('Erro: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

/* ---------- arranque ---------- */
function init() {
  const label = fmtDay(new Date(), { weekday: 'long', day: 'numeric', month: 'long' });
  $('#today-label').textContent = label.charAt(0).toUpperCase() + label.slice(1);

  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    state.view = b.dataset.view; render(); window.scrollTo({ top: 0 });
  }));
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setAddType(b.dataset.type)));
  $('#login-btn').addEventListener('click', login);
  $('#refresh').addEventListener('click', () => tokenValid() ? loadAll() : login());
  $('#fab').addEventListener('click', openSheet);
  $('#cancel').addEventListener('click', () => $('#sheet').close());
  $('#add-form').addEventListener('submit', onSubmit);
  $('#add-form').allDay.addEventListener('change', toggleTimes);
  $('#add-form').title.addEventListener('input', onTitleInput);
  $('#quick-hint').addEventListener('click', toggleQuick);
  $('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') $('#sheet').close(); });
  $('#content').addEventListener('click', (e) => {
    const b = e.target.closest('[data-task]');
    if (b) { b.classList.add('done'); setTimeout(() => completeTask(b.dataset.task), 250); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && tokenValid()) loadAll();
  });

  // Mostra o que estava em cache enquanto carrega
  const cache = store.get('cache');
  if (cache) { state.events = cache.events || []; state.tasks = cache.tasks || []; state.loaded = true; render(); }

  const auth = store.get('auth');
  if (auth && auth.expires > Date.now()) {
    state.token = auth.token; state.expires = auth.expires;
    showApp(); loadAll();
  } else {
    needLogin();
  }
  initAuth();

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();
