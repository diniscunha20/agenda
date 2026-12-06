// Tema e fundos personalizáveis. Corre antes da página aparecer, para não haver "piscar" de cores.
(function () {
  const KEY = 'theme';
  const DEFAULT = { mode: 'auto', accent: '#6366f1', bg: 'none', intensity: 45, image: '' };

  const ACCENTS = [
    ['#6366f1', 'Índigo'], ['#8b5cf6', 'Violeta'], ['#ec4899', 'Rosa'], ['#ef4444', 'Vermelho'],
    ['#f97316', 'Laranja'], ['#eab308', 'Amarelo'], ['#10b981', 'Verde'], ['#06b6d4', 'Ciano'],
    ['#3b82f6', 'Azul'], ['#64748b', 'Grafite'],
  ];

  // --- padrões em SVG simples. c = cor, a = opacidade ---
  const px = (map, size, ox, oy, c, a) => map.flatMap((row, y) => [...row].map((ch, x) => (ch === 'X'
    ? `<rect x='${ox + x * size}' y='${oy + y * size}' width='${size}' height='${size}' fill='${c}' fill-opacity='${a}'/>` : ''))).join('');
  const HEART = ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];
  const STAR = ['..X..', '..X..', 'XXXXX', '..X..', '..X..'];

  function sausage(x, y, len, rot, c, a) {
    const h = len / 2;
    return `<g transform='translate(${x} ${y}) rotate(${rot})'>`
      + `<rect x='${-h}' y='-5.5' width='${len}' height='11' rx='5.5' fill='${c}' fill-opacity='${a}'/>`
      + `<path d='M${-h - 1} 0h-4M${h + 1} 0h4' stroke='${c}' stroke-opacity='${a}' stroke-width='2' stroke-linecap='round'/>`
      + `<path d='M${-h + 6} -2.2h${len * 0.35}' stroke='#fff' stroke-opacity='${Math.min(0.5, a)}' stroke-width='1.6' stroke-linecap='round'/>`
      + '</g>';
  }
  const SAUSAGES = [[24, 22, 30, -18], [78, 18, 38, 24], [118, 40, 26, 80], [40, 64, 34, 52], [92, 76, 30, -40],
    [20, 112, 28, 10], [64, 116, 40, -12], [116, 110, 24, 64], [58, 36, 18, 130], [100, 130, 20, 160]];

  const PATTERNS = {
    none: { name: 'Nenhum', svg: () => '' },
    dots: { name: 'Pontos', svg: (c, a) => `<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22'><circle cx='11' cy='11' r='1.7' fill='${c}' fill-opacity='${a * 1.6}'/></svg>` },
    grid: { name: 'Grelha', svg: (c, a) => `<svg xmlns='http://www.w3.org/2000/svg' width='28' height='28'><path d='M28 0H0V28' fill='none' stroke='${c}' stroke-opacity='${a}' stroke-width='1'/></svg>` },
    hearts: { name: 'Corações 8-bit', svg: (c, a) => `<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64'>${px(HEART, 3, 6, 8, c, a)}${px(HEART, 3, 38, 40, c, a)}</svg>` },
    sausages: { name: 'Caos de salsichas', svg: (c, a) => `<svg xmlns='http://www.w3.org/2000/svg' width='140' height='140'>${SAUSAGES.map(([x, y, l, r]) => sausage(x, y, l, r, c, a)).join('')}</svg>` },
    stars: { name: 'Estrelas pixel', svg: (c, a) => `<svg xmlns='http://www.w3.org/2000/svg' width='72' height='72'>${px(STAR, 3, 8, 10, c, a)}${px(STAR, 2, 46, 44, c, a)}<rect x='52' y='14' width='3' height='3' fill='${c}' fill-opacity='${a}'/><rect x='18' y='56' width='3' height='3' fill='${c}' fill-opacity='${a}'/></svg>` },
    waves: { name: 'Ondas', svg: (c, a) => `<svg xmlns='http://www.w3.org/2000/svg' width='80' height='28'><path d='M0 14 Q20 2 40 14 T80 14' fill='none' stroke='${c}' stroke-opacity='${a}' stroke-width='1.6'/></svg>` },
    confetti: { name: 'Confetes', svg: (c, a) => `<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96' fill='${c}' fill-opacity='${a * 1.3}'>`
      + "<rect x='10' y='12' width='9' height='4' rx='2' transform='rotate(30 14 14)'/><circle cx='54' cy='20' r='3'/>"
      + "<rect x='76' y='40' width='9' height='4' rx='2' transform='rotate(-40 80 42)'/><circle cx='22' cy='62' r='2.5'/>"
      + "<rect x='46' y='70' width='9' height='4' rx='2' transform='rotate(70 50 72)'/><circle cx='84' cy='84' r='2'/>"
      + `<path d='M30 36q4-6 8 0t8 0' fill='none' stroke='${c}' stroke-opacity='${a * 1.3}' stroke-width='2' stroke-linecap='round'/></svg>` },
    checker: { name: 'Xadrez', svg: (c, a) => `<svg xmlns='http://www.w3.org/2000/svg' width='40' height='40' fill='${c}' fill-opacity='${a * 0.6}'><rect width='20' height='20'/><rect x='20' y='20' width='20' height='20'/></svg>` },
  };

  const get = () => {
    try { return { ...DEFAULT, ...(JSON.parse(localStorage.getItem(KEY)) || {}) }; } catch { return { ...DEFAULT }; }
  };
  const alphaFor = (t) => 0.05 + (Number(t.intensity) / 100) * 0.3;

  function patternUrl(id, color, alpha) {
    const p = PATTERNS[id];
    const svg = p ? p.svg(color, alpha.toFixed(3)) : '';
    return svg ? `url("data:image/svg+xml,${encodeURIComponent(svg)}")` : 'none';
  }

  function apply(t = get()) {
    const root = document.documentElement;
    root.dataset.theme = t.mode;
    root.style.setProperty('--accent', t.accent);
    let image = 'none', size = 'auto';
    if (t.bg === 'image' && t.image) {
      const veil = (0.92 - (Number(t.intensity) / 100) * 0.75).toFixed(2);
      image = `linear-gradient(rgb(var(--bg-rgb) / ${veil}), rgb(var(--bg-rgb) / ${veil})), url("${t.image}")`;
      size = 'cover';
    } else if (t.bg !== 'none') {
      image = patternUrl(t.bg, t.accent, alphaFor(t));
    }
    root.style.setProperty('--bg-image', image);
    root.style.setProperty('--bg-size', size);
    // Cor das barras do sistema/browser = fundo da app (nada de cor néon à volta).
    const LIGHT = '#f5f5f9', DARK = '#0e0e13';
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
      const isDarkMeta = (m.media || '').includes('dark');
      m.content = t.mode === 'light' ? LIGHT : t.mode === 'dark' ? DARK : (isDarkMeta ? DARK : LIGHT);
    });
    root.style.colorScheme = t.mode === 'auto' ? '' : t.mode;
  }

  function set(patch) {
    const t = { ...get(), ...patch };
    try { localStorage.setItem(KEY, JSON.stringify(t)); } catch {
      if (patch.image) { alert('A imagem é demasiado grande para guardar. Experimenta outra.'); return get(); }
    }
    apply(t);
    return t;
  }

  window.Theme = { get, set, apply, reset: () => set({ ...DEFAULT }), ACCENTS, PATTERNS, patternUrl, alphaFor, DEFAULT };
  apply();
}());
