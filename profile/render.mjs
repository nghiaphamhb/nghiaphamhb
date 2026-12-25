// Draws every card (light and dark) into profile/cards/ and writes README.md.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CARDS = path.join(HERE, 'cards');
const FULL = 1280;
const HALF = 630;

const cfg = JSON.parse(await readFile(path.join(HERE, 'config.json'), 'utf8'));

// ---------------------------------------------------------------- helpers

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}
function num(n) {
  return String(+n.toFixed(2));
}
function truncate(s, max) {
  return s.length > max ? `${s.slice(0, Math.max(1, max - 3)).trimEnd()}...` : s;
}
// JetBrains Mono glyphs are all 0.6em wide.
function textWidth(s, size) {
  return s.length * size * 0.6;
}
function wrap(s, max, lines) {
  const out = [''];
  for (const word of s.split(/\s+/)) {
    const next = out.at(-1) ? `${out.at(-1)} ${word}` : word;
    if (next.length <= max || !out.at(-1)) out[out.length - 1] = next;
    else out.push(word);
  }
  if (out.length > lines) out.splice(lines - 1, Infinity, out.slice(lines - 1).join(' '));
  return out.map((l) => truncate(l, max));
}
// Seeded random numbers, so the same config always draws the same card.
function random(seed) {
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
function mix(a, b, t) {
  const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}
function shades(squares, count) {
  return Array.from({ length: count }, (_, i) => {
    const p = 1 + (i / (count - 1)) * 3;
    const k = Math.min(3, Math.floor(p));
    return mix(squares[k], squares[k + 1], p - k);
  });
}
const DAY = 86_400_000;
function formatDate(iso, year = true) {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year && { year: 'numeric' }), timeZone: 'UTC' });
}
function formatRange(a, b) {
  if (a === b) return formatDate(a);
  return `${formatDate(a, a.slice(0, 4) !== b.slice(0, 4))} - ${formatDate(b)}`;
}

// ---------------------------------------------------------------- data

async function loadData() {
  try {
    return { data: JSON.parse(await readFile(path.join(HERE, 'data/github.json'), 'utf8')), sample: false };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const rnd = random('sample');
  const today = Math.floor(Date.now() / DAY) * DAY;
  const start = today - (364 + new Date(today).getUTCDay()) * DAY;
  const days = [];
  for (let t = start; t <= today; t += DAY) {
    const i = days.length;
    const busy = (i > 200 && i < 224) || rnd() < 0.55;
    const count = busy ? 1 + Math.floor(rnd() ** 2 * 12) : 0;
    days.push({ date: new Date(t).toISOString().slice(0, 10), count, level: count && Math.min(4, Math.ceil(count / 3)) });
  }
  return {
    sample: true,
    data: {
      stats: { commits: 640, prs: 48, issues: 12, stars: 30, repos: 24 },
      languages: { JavaScript: 40, TypeScript: 25, Python: 18, Java: 10, CSS: 5, HTML: 2 },
      calendar: { total: days.reduce((s, d) => s + d.count, 0), days },
    },
  };
}

const { data, sample } = await loadData();

function streaks(days) {
  const runs = [];
  let run = null;
  days.forEach((d, i) => {
    if (!d.count) run = null;
    else if (run) run.end = i;
    else runs.push((run = { start: i, end: i }));
  });
  const length = (r) => (r ? r.end - r.start + 1 : 0);
  const longest = runs.reduce((best, r) => (length(r) >= length(best) ? r : best), null);
  // A day without contributions yet does not break the streak until it is over.
  const last = runs.at(-1);
  const current = last && last.end >= days.length - 2 ? last : null;
  return { longest, current, length };
}

// ---------------------------------------------------------------- card

const LOOP = 13; // seconds
const CLEAR = 12.3;
const fontDir = path.join(path.dirname(createRequire(import.meta.url).resolve('jetbrains-mono/package.json')), 'fonts/webfonts');
const fonts = {
  500: await readFile(path.join(fontDir, 'JetBrainsMono-Medium.woff2')),
  700: await readFile(path.join(fontDir, 'JetBrainsMono-Bold.woff2')),
};

const HIDDEN = {
  pop: 'opacity:0;transform:scale(.2)',
  fade: 'opacity:0',
  drop: 'opacity:0;transform:translateY(-70px)',
  flip: 'opacity:0;transform:scaleX(0)',
  grow: 'transform:scaleY(0)',
  ring: 'opacity:0;fill-opacity:0;transform:scale(.2)',
};
const SHOWN = {
  pop: 'opacity:1;transform:scale(1)',
  fade: 'opacity:1',
  drop: 'opacity:1;transform:translateY(0)',
  flip: 'opacity:1;transform:scaleX(1)',
  grow: 'transform:scaleY(1)',
  ring: 'opacity:1;fill-opacity:0;transform:scale(1)',
};
const DURATION = { pop: 0.3, fade: 0.25, drop: 0.35, flip: 0.45, grow: 0.4, ring: 0.7 };

class Card {
  constructor(width, height, theme, label) {
    Object.assign(this, { width, height, theme, label, body: [], defs: [], css: new Map(), chars: { 500: new Set(), 700: new Set() } });
  }
  add(...parts) {
    this.body.push(...parts);
  }
  // Every element shares one loop: its own class only changes when it appears,
  // so everything holds together and clears together.
  anim(type, at) {
    const t = Math.round(at * 20) / 20;
    const name = `${type}${Math.round(t * 100)}`;
    if (!this.css.has(name)) {
      const pct = (s) => `${num((s / LOOP) * 100)}%`;
      const mid = { pop: 'opacity:1;transform:scale(1.15)', ring: 'opacity:1;fill-opacity:.95;transform:scale(1.25)' }[type];
      this.css.set(
        name,
        `@keyframes ${name}{0%,${pct(t)}{${HIDDEN[type]}}` +
          (mid ? `${pct(t + DURATION[type] * 0.55)}{${mid}}` : '') +
          `${pct(t + DURATION[type])},${pct(CLEAR)}{${SHOWN[type]}}${pct(CLEAR + 0.4)},100%{${HIDDEN[type]}}}.${name}{animation-name:${name}}`,
      );
    }
    return `a ${name}`;
  }
  // The opposite: there from the start, gone at `at`. Invisible in the finished card.
  vanish(at) {
    const t = Math.round(at * 20) / 20;
    const name = `off${Math.round(t * 100)}`;
    if (!this.css.has(name)) {
      const pct = (s) => `${num((s / LOOP) * 100)}%`;
      this.css.set(
        name,
        `@keyframes ${name}{0%,${pct(t)}{opacity:1;transform:scale(1)}${pct(t + 0.3)},100%{opacity:0;transform:scale(.2)}}.${name}{animation-name:${name}}`,
      );
    }
    return `a ${name}`;
  }
  text(x, y, str, { size = 20, fill = this.theme.text, weight = 500, anchor = 'start', cls = '' } = {}) {
    for (const ch of String(str)) this.chars[weight].add(ch);
    this.add(
      `<text x="${num(x)}" y="${num(y)}" font-size="${size}" fill="${fill}"${weight === 700 ? ' font-weight="700"' : ''}` +
        `${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}${cls && ` class="${cls}"`} xml:space="preserve">${esc(str)}</text>`,
    );
  }
  square(x, y, s, fill, cls = '', extra = '') {
    return `<rect x="${num(x)}" y="${num(y)}" width="${num(s)}" height="${num(s)}" rx="${num(s * 0.2)}" fill="${fill}"${cls && ` class="${cls}"`}${extra}/>`;
  }
  // Many same-coloured squares as a single path keeps big grids light.
  squares(points, s, fill, cls = '') {
    if (!points.length) return;
    const r = num(s * 0.2);
    const l = num(s - 2 * r);
    const d = points
      .map(([x, y]) => `M${num(x + +r)} ${num(y)}h${l}a${r} ${r} 0 0 1 ${r} ${r}v${l}a${r} ${r} 0 0 1-${r} ${r}h-${l}a${r} ${r} 0 0 1-${r}-${r}v-${l}a${r} ${r} 0 0 1 ${r}-${r}z`)
      .join('');
    this.add(`<path fill="${fill}"${cls && ` class="${cls}"`} d="${d}"/>`);
  }
  heading(title, note = '') {
    this.add(this.square(32, 29, 18, this.theme.squares[3]));
    this.text(62, 45, title, { size: 22, weight: 700 });
    if (note) this.text(62 + textWidth(title, 22) + 16, 45, note, { size: 16, fill: this.theme.muted });
  }
  sampleLabel() {
    if (!sample) return;
    const w = 128;
    this.add(`<rect x="${this.width - w - 28}" y="24" width="${w}" height="28" rx="6" fill="none" stroke="${this.theme.muted}"/>`);
    this.text(this.width - 28 - w / 2, 43, 'Sample data', { size: 16, fill: this.theme.muted, anchor: 'middle' });
  }
  async toString() {
    const { width: w, height: h, theme } = this;
    const faces = await Promise.all(
      Object.entries(this.chars)
        .filter(([, set]) => set.size)
        .map(async ([weight, set]) => {
          const font = await subsetFont(fonts[weight], [...set].sort().join(''), { targetFormat: 'woff2' });
          return `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`;
        }),
    );
    const css =
      `${faces.join('')}text{font-family:JBM,monospace;font-weight:500;font-variant-ligatures:none}text[font-weight="700"]{font-weight:700}` +
      `@media (prefers-reduced-motion:no-preference){.a{animation-duration:${LOOP}s;animation-iteration-count:infinite;animation-timing-function:ease-out;transform-box:fill-box;transform-origin:center}` +
      `[class*=grow]{transform-origin:top}${[...this.css.values()].join('')}}`;
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(this.label)}">` +
      `<style>${css}</style>${this.defs.length ? `<defs>${this.defs.join('')}</defs>` : ''}` +
      `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="14" fill="${theme.card}" stroke="${theme.border}" stroke-width="2"/>` +
      `${this.body.join('')}</svg>\n`
    );
  }
}

// ---------------------------------------------------------------- photo

// Returns 1600 cells: null for background, else brightness from 0 to 1.
async function readFace() {
  const N = 40;
  const SCALE = 8;
  const S = N * SCALE;
  const { file, crop } = cfg.photo;
  const rgba = await sharp(path.join(HERE, file))
    .extract({ left: crop.left, top: crop.top, width: crop.size, height: crop.size })
    .resize(S, S, { kernel: 'cubic' })
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer();
  const px = new Uint8Array(S * S * 3);
  // A photo with a transparent background says itself where the person is.
  const opaque = new Uint8Array(S * S);
  for (let i = 0; i < S * S; i++) {
    px.set(rgba.subarray(i * 4, i * 4 + 3), i * 3);
    opaque[i] = rgba[i * 4 + 3] > 127 ? 1 : 0;
  }
  const cutout = opaque.includes(0);
  const luma = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) luma[i] = 0.2126 * px[i * 3] + 0.7152 * px[i * 3 + 1] + 0.0722 * px[i * 3 + 2];

  // Skin is orange and only half saturated, unlike grass, leaves, sky or white paint.
  const isSkin = (i) => {
    const [r, g, b] = [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]];
    if (r <= g || g <= b) return false;
    const hue = (60 * (g - b)) / (r - b);
    const saturation = (r - b) / r;
    return hue > 8 && hue < 36 && saturation > 0.2 && saturation < 0.72;
  };

  const fill = (seeds, open) => {
    const seen = new Uint8Array(S * S);
    const stack = seeds.filter(open);
    stack.forEach((i) => (seen[i] = 1));
    let size = 0;
    while (stack.length) {
      const i = stack.pop();
      size++;
      const x = i % S;
      for (const j of [x > 0 ? i - 1 : -1, x < S - 1 ? i + 1 : -1, i - S, i + S]) {
        if (j >= 0 && j < S * S && !seen[j] && open(j)) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    return { seen, size };
  };
  // Without transparency, the portrait needs a dark outline: flood the background from the top and the sides up to it,
  // and never into skin, where the outline can be too thin to stop it.
  const edge = [];
  for (let i = 0; i < S; i++) edge.push(i, i * S, i * S + S - 1);
  const background = fill(edge, (i) => luma[i] > 62 && !isSkin(i)).seen;
  // Then keep only the biggest remaining shape, which drops stray dark leaves and bushes.
  const done = new Uint8Array(S * S);
  let person = { size: 0, seen: done };
  if (cutout) person = { size: S * S, seen: opaque };
  for (let i = 0; !cutout && i < S * S; i++) {
    if (background[i] || done[i]) continue;
    const shape = fill([i], (j) => !background[j]);
    shape.seen.forEach((v, j) => v && (done[j] = 1));
    if (shape.size > person.size) person = shape;
  }

  const cells = [];
  for (let cy = 0; cy < N; cy++) {
    for (let cx = 0; cx < N; cx++) {
      const inside = [];
      for (let y = 0; y < SCALE; y++) {
        for (let x = 0; x < SCALE; x++) {
          const i = (cy * SCALE + y) * S + cx * SCALE + x;
          if (person.seen[i]) inside.push(luma[i]);
        }
      }
      if (inside.length < (SCALE * SCALE) / 2) cells.push(null);
      // Pulling towards the darkest pixel keeps thin lines such as the mouth.
      else cells.push((inside.reduce((a, b) => a + b, 0) / inside.length) * 0.7 + Math.min(...inside) * 0.3);
    }
  }
  const sorted = cells.filter((c) => c !== null).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.02)];
  const hi = sorted[Math.floor(sorted.length * 0.98)];
  return cells.map((c) => (c === null ? null : Math.min(1, Math.max(0, (c - lo) / (hi - lo || 1)))));
}

// ---------------------------------------------------------------- pixel font and icons

const GLYPHS = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01111 10000 10000 10000 10000 10000 01111', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01111 10000 10000 10011 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10011 10001 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
};

const LINE_ICONS = {
  email: '<rect x="2" y="4.5" width="20" height="15" rx="2"/><path d="M2.5 6.5 12 13.5l9.5-7"/>',
  linkedin: '<rect x="2.5" y="2.5" width="19" height="19" rx="3"/><path d="M7.5 10.5v6.5M7.5 7v.1M11.5 17v-6.5M11.5 13.5c0-4 5-4 5 0V17"/>',
  java: '<path d="M4 10h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 11h1.5a2.5 2.5 0 0 1 0 5H17M8 3c-1.500 1.500 1.500 2.500 0 4M13 3c-1.500 1.500 1.500 2.500 0 4"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.500 4l-3 16"/>',
};
const iconList = Object.values(simpleIcons);
function icon(name, x, y, size, color) {
  const key = name.toLowerCase();
  const found = !LINE_ICONS[key] && iconList.find((i) => i.slug === key || i.title?.toLowerCase() === key);
  const at = `transform="translate(${num(x)} ${num(y)}) scale(${num(size / 24)})"`;
  if (found) return `<path ${at} fill="${color}" d="${found.path}"/>`;
  return `<g ${at} fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${LINE_ICONS[key] ?? LINE_ICONS.code}</g>`;
}

const LANGUAGE_COLORS = {
  JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5', Java: '#b07219', C: '#555555', 'C++': '#f34b7d', 'C#': '#178600',
  HTML: '#e34c26', CSS: '#663399', PHP: '#4F5D95', OCaml: '#ef7a08', Haskell: '#5e5086', Go: '#00ADD8', Rust: '#dea584',
  Ruby: '#701516', Kotlin: '#A97BFF', Swift: '#F05138', Dart: '#00B4AB', Shell: '#89e051', Vue: '#41b883', 'Jupyter Notebook': '#DA5B0B',
};

// ---------------------------------------------------------------- cards

const face = await readFace();

function header(theme, dark) {
  const c = new Card(FULL, 420, theme, headerAlt);
  // Portrait
  const rnd = random('face');
  const palette = shades(theme.squares, 7);
  const empty = [];
  const groups = new Map();
  face.forEach((v, i) => {
    const [x, y] = [i % 40, Math.floor(i / 40)];
    const point = [30 + x * 9, 30 + y * 9];
    if (v === null) return empty.push(point);
    const shade = Math.min(6, Math.floor((dark ? v : 1 - v) * 7));
    const delay = Math.round((0.1 + (x + y) * 0.025 + rnd() * 0.4) * 10) / 10;
    const key = `${delay}|${shade}`;
    groups.set(key, [...(groups.get(key) ?? []), point]);
  });
  c.squares(empty, 7.5, theme.squares[0]);
  for (const [key, points] of groups) {
    const [delay, shade] = key.split('|').map(Number);
    c.squares(points, 7.5, palette[shade], c.anim('fade', delay));
  }

  // Name
  const name = [...cfg.name.replace(/[đĐ]/g, 'D').normalize('NFD').toUpperCase()].filter((ch) => GLYPHS[ch]).slice(0, 8);
  const nameCols = name.length * 6 - 1;
  const [left, space, rows] = [430, 820, 9];
  const pitch = Math.min(26, Math.floor(space / (nameCols + 2)));
  const cols = Math.floor(space / pitch);
  const lines = [cfg.role, cfg.location].filter(Boolean);
  const top = (420 - rows * pitch - 16 - lines.length * 36) / 2;
  const first = Math.floor((cols - nameCols) / 2);
  const size = pitch * 0.84;
  const noise = random('noise');
  const lit = [];
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      const [x, y] = [left + col * pitch, top + row * pitch];
      const n = col - first;
      const on = n >= 0 && n < nameCols && n % 6 < 5 && GLYPHS[name[Math.floor(n / 6)]].split(' ')[row - 1]?.[n % 6] === '1';
      const final = on ? (noise() < 0.25 ? 4 : 3) : noise() < 0.12 ? 1 : 0;
      const before = Math.floor(noise() ** 1.6 * 5);
      if (on) lit.push([x, y]);
      c.add(
        `<g class="${c.anim('pop', (col + row) * 0.025 + noise() * 0.25)}">${c.square(x, y, size, theme.squares[final])}` +
          `${c.square(x, y, size, theme.squares[before], c.vanish(1.6 + col * (1.6 / cols)), ' opacity="0"')}</g>`,
      );
    }
  }
  // Light sweeping over the name only
  c.defs.push(
    `<clipPath id="n">${lit.map(([x, y]) => c.square(x, y, size, '#000')).join('')}</clipPath>`,
    '<linearGradient id="s"><stop stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".65"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>',
  );
  const p = (s) => `${num((s / LOOP) * 100)}%`;
  const [from, to] = ['transform:translateX(0)', `transform:translateX(${space + 240}px)`];
  c.css.set(
    'sweep',
    `@keyframes sweep{0%,${p(3.5)}{opacity:1;${from}}${p(5)}{opacity:1;${to}}${p(5.01)}{opacity:0;${to}}${p(5.02)}{opacity:0;${from}}${p(8)}{opacity:1;${from}}${p(9.5)}{opacity:1;${to}}${p(9.51)},100%{opacity:0;${to}}}.sweep{animation-name:sweep}`,
  );
  c.add(`<g clip-path="url(#n)"><rect class="a sweep" opacity="0" x="${left - 240}" y="${num(top)}" width="240" height="${rows * pitch}" fill="url(#s)"/></g>`);

  lines.forEach((line, i) => {
    const y = top + rows * pitch + 44 + i * 36;
    const cls = c.anim('fade', 3 + i * 0.25);
    const main = line === cfg.role;
    c.add(c.square(left, y - 15, 14, theme.squares[main ? 3 : 2], cls));
    const size = Math.min(24, Math.floor((space - 30) / (line.length * 0.6)));
    c.text(left + 28, y, line, { size, fill: main ? theme.text : theme.muted, cls });
  });
  return c;
}

function about(theme) {
  const ROW = 58;
  const items = cfg.about;
  const c = new Card(FULL, 92 + items.length * ROW, theme, aboutAlt);
  c.heading('git log --graph');
  items.forEach(({ message, date }, i) => {
    const y = 104 + i * ROW;
    const t = 0.4 + i * 0.8;
    if (i < items.length - 1) {
      c.add(`<rect x="39" y="${y}" width="4" height="${ROW}" fill="${theme.squares[2]}" class="${c.anim('grow', t + 0.35)}"/>`);
    }
    c.add(c.square(31, y - 10, 20, theme.squares[i ? 3 : 4], c.anim('pop', t)));
    const cls = c.anim('fade', t + 0.15);
    const hash = createHash('sha1').update(message + date).digest('hex').slice(0, 7);
    let x = 76;
    const put = (str, opts) => {
      c.text(x, y + 7, str, { size: 20, cls, ...opts });
      x += textWidth(str, 20) + 16;
    };
    put(hash, { fill: theme.squares[3] });
    if (!i) put('(HEAD -> main)', { weight: 700 });
    put(truncate(message, Math.floor((FULL - 32 - textWidth(date, 20) - 20 - x) / 12)));
    c.text(FULL - 32, y + 7, date, { size: 20, fill: theme.muted, anchor: 'end', cls });
  });
  return c;
}

function stack(theme) {
  const items = cfg.stack.items.slice(0, 16);
  const [pitch, tile] = [153, 141];
  const c = new Card(FULL, 80 + Math.ceil(items.length / 8) * pitch + 16, theme, stackAlt);
  c.heading('Stack');
  items.forEach((name, i) => {
    const [x, y] = [34 + (i % 8) * pitch, 76 + Math.floor(i / 8) * pitch];
    const cls = c.anim('flip', 0.2 + i * 0.14);
    c.add(`<g class="${cls}"><rect x="${x}" y="${y}" width="${tile}" height="${tile}" rx="14" fill="${theme.squares[0]}"/>`, icon(name, x + 47, y + 30, 47, theme.squares[3]));
    c.text(x + tile / 2, y + 114, truncate(name, 12), { size: 17, anchor: 'middle' });
    c.add('</g>');
  });
  return c;
}

const HALF_HEIGHT = 352;

function stats(theme) {
  const c = new Card(HALF, HALF_HEIGHT, theme, statsAlt);
  c.heading('Stats', 'log scale');
  c.sampleLabel();
  const entries = statEntries;
  const max = Math.max(1, ...entries.map(([, v]) => v));
  const [pitch, size, rows, base] = [20, 17, 10, 290];
  const slot = (HALF - 48) / entries.length;
  entries.forEach(([label, value], i) => {
    const mid = 24 + slot * (i + 0.5);
    const height = value ? Math.max(1, Math.round((Math.log10(value + 1) / Math.log10(max + 1)) * rows)) : 0;
    const row = (r) => [-1, 0, 1].map((k) => [mid + k * pitch - size / 2, base - r * pitch]);
    c.squares(Array.from({ length: rows }, (_, r) => row(r)).flat(), size, theme.squares[0]);
    for (let r = 0; r < height; r++) {
      const shade = theme.squares[1 + Math.min(3, Math.floor((r / rows) * 4))];
      c.squares(row(r), size, shade, c.anim('drop', 0.2 + i * 0.25 + r * 0.13));
    }
    // The number sits on top of its tower, on a patch that hides the empty squares behind it.
    const y = base - height * pitch + 10;
    const cls = c.anim('fade', 0.5 + i * 0.25 + height * 0.13);
    const str = value.toLocaleString('en-US');
    const w = Math.max(3 * pitch, textWidth(str, 20) + 8);
    if (height < rows) c.add(`<rect x="${num(mid - w / 2)}" y="${y - 13}" width="${num(w)}" height="${2 * pitch - 18 + 1}" fill="${theme.card}" class="${cls}"/>`);
    c.text(mid, y + 4, str, { size: 20, weight: 700, anchor: 'middle', cls });
    c.text(mid, base + 44, label, { size: 17, fill: theme.muted, anchor: 'middle' });
  });
  return c;
}

// Whole percentages that always add up to 100.
function languageShares() {
  const hidden = new Set(cfg.hideLanguages ?? []);
  const all = Object.entries(data.languages).filter(([n, size]) => size > 0 && !hidden.has(n)).sort((a, b) => b[1] - a[1]);
  const total = all.reduce((s, [, v]) => s + v, 0);
  if (!total) return [];
  const top = all.slice(0, 5).map(([name, v]) => ({ name, exact: (v / total) * 100 }));
  const rest = all.slice(5).reduce((s, [, v]) => s + v, 0);
  if (rest) top.push({ name: 'Other', exact: (rest / total) * 100 });
  top.forEach((l) => (l.pct = Math.floor(l.exact)));
  const missing = 100 - top.reduce((s, l) => s + l.pct, 0);
  [...top].sort((a, b) => b.exact - b.pct - (a.exact - a.pct)).slice(0, missing).forEach((l) => l.pct++);
  return top;
}

function languages(theme) {
  const c = new Card(HALF, HALF_HEIGHT, theme, languagesAlt);
  c.heading('Languages');
  c.sampleLabel();
  const [pitch, size, x0, y0] = [26, 22, 32, 72];
  const at = (i) => [x0 + (i % 10) * pitch, y0 + Math.floor(i / 10) * pitch];
  const colors = shades(theme.squares, 6).reverse();
  c.squares(Array.from({ length: 100 }, (_, i) => at(i)), size, theme.squares[0]);
  let i = 0;
  shares.forEach(({ name, pct }, k) => {
    const y = y0 + 20 + k * 38;
    const cls = c.anim('fade', 0.2 + i * 0.027);
    c.add(c.square(322, y - 15, 18, colors[k], cls));
    c.text(350, y, truncate(name, 17), { size: 19, cls });
    c.text(HALF - 32, y, pct ? `${pct}%` : '<1%', { size: 19, weight: 700, anchor: 'end', cls });
    for (let n = 0; n < pct; n++, i++) c.add(c.square(...at(i), size, colors[k], c.anim('pop', 0.2 + i * 0.027)));
  });
  if (!shares.length) c.text(322, y0 + 20, 'No languages yet', { size: 19, fill: theme.muted });
  if (!sample && cfg.hideLanguages?.some((n) => data.languages[n])) {
    c.text(322, y0 + 254, truncate(`without ${cfg.hideLanguages.join(', ')}`, 30), { size: 15, fill: theme.muted });
  }
  return c;
}

function streak(theme) {
  const c = new Card(FULL, 300, theme, streakAlt);
  c.heading('Contributions', 'last 12 months');
  c.sampleLabel();
  const { days, total } = data.calendar;
  const offset = new Date(days[0].date).getUTCDay();
  const cols = Math.ceil((days.length + offset) / 7);
  const pitch = Math.min(17, Math.floor(901 / cols));
  const size = pitch * 0.8;
  const [x0, y0] = [32, 106];
  const at = (i) => [x0 + Math.floor((i + offset) / 7) * pitch, y0 + ((i + offset) % 7) * pitch];

  let lastLabel = -99;
  days.forEach((d, i) => {
    const [x] = at(i);
    if (d.date.endsWith('-01') && x - lastLabel > 40 && x < x0 + 870) {
      c.text(x, y0 - 12, formatDate(d.date, false).slice(0, 3), { size: 15, fill: theme.muted });
      lastLabel = x;
    }
  });
  c.squares(days.map((_, i) => at(i)), size, theme.squares[0]);
  const rnd = random('ripple');
  days.forEach((d, i) => {
    if (d.level) c.add(c.square(...at(i), size, theme.squares[d.level], c.anim('pop', 0.1 + Math.floor(i / 7) * 0.035 + rnd() * 0.3)));
  });

  const { longest, current, length } = streakInfo;
  if (longest) {
    const step = Math.min(0.12, 2.5 / length(longest));
    for (let i = longest.start; i <= longest.end; i++) {
      const [x, y] = at(i);
      c.add(c.square(x, y, size, theme.text, c.anim('ring', 2.4 + (i - longest.start) * step), ` fill-opacity="0" stroke="${theme.text}" stroke-width="2"`));
    }
  }

  const ly = y0 + 7 * pitch + 32;
  c.text(x0, ly, 'Less', { size: 15, fill: theme.muted });
  theme.squares.forEach((color, i) => c.add(c.square(x0 + 46 + i * 18, ly - 12, 14, color)));
  c.text(x0 + 142, ly, 'More', { size: 15, fill: theme.muted });
  c.add(c.square(x0 + 212, ly - 12, 13, 'none', '', ` stroke="${theme.text}" stroke-width="2"`));
  c.text(x0 + 234, ly, 'Longest streak', { size: 15, fill: theme.muted });

  const range = (r) => (r ? formatRange(days[r.start].date, days[r.end].date) : 'No streak right now');
  const plural = (n) => `${n} day${n === 1 ? '' : 's'}`;
  [
    [total.toLocaleString('en-US'), 'total', formatRange(days[0].date, days.at(-1).date)],
    [plural(length(current)), 'current', range(current)],
    [plural(length(longest)), 'longest', range(longest)],
  ].forEach(([value, label, dates], i) => {
    const y = 106 + i * 68;
    const cls = c.anim('fade', 1.4 + i * 0.3);
    c.text(968, y, value, { size: 30, weight: 700, cls });
    c.text(968 + textWidth(value, 30) + 12, y, label, { size: 17, fill: theme.muted, cls });
    c.text(968, y + 25, dates, { size: 16, fill: theme.muted, cls });
  });
  return c;
}

function projectsHeading(theme) {
  const c = new Card(FULL, 78, theme, 'Projects');
  c.heading('Projects', `${cfg.projects.length} repositories`);
  const rnd = random('projects');
  for (let i = 0; i < 24; i++) {
    c.add(c.square(FULL - 32 - (24 - i) * 22, 30, 18, theme.squares[Math.floor(rnd() * 5)], c.anim('pop', 0.1 + i * 0.06)));
  }
  return c;
}

function project(theme, p) {
  const c = new Card(HALF, 212, theme, projectAlt(p));
  const rnd = random(p.name);
  for (let i = 0; i < 15; i++) {
    const [col, row] = [i % 5, Math.floor(i / 5)];
    c.add(c.square(HALF - 32 - (5 - col) * 18 + 4, 28 + row * 18, 14, theme.squares[Math.floor(rnd() * 5)], c.anim('pop', 0.1 + (col + row) * 0.12)));
  }
  const size = Math.min(24, Math.floor(440 / (p.name.length * 0.6)));
  c.text(32, 50, p.name, { size, weight: 700 });
  wrap(p.description, 41, 2).forEach((line, i) => c.text(32, 82 + i * 25, line, { size: 18, fill: theme.muted }));
  let x = 32;
  (p.tags ?? []).slice(0, 3).forEach((tag, i) => {
    const w = textWidth(tag, 16) + 22;
    if (x + w > HALF - 32) return;
    const cls = c.anim('pop', 0.7 + i * 0.2);
    c.add(`<g class="${cls}"><rect x="${num(x)}" y="126" width="${num(w)}" height="30" rx="6" fill="${theme.squares[0]}"/>`);
    c.text(x + w / 2, 146, tag, { size: 16, anchor: 'middle' });
    c.add('</g>');
    x += w + 10;
  });
  c.add(c.square(32, 174, 16, LANGUAGE_COLORS[p.language] ?? theme.squares[3], c.anim('pop', 1.4)));
  c.text(58, 188, p.language, { size: 17, fill: theme.muted });
  return c;
}

function link(theme, l) {
  const c = new Card(296, 80, theme, l.label);
  const w = 30 + 14 + textWidth(l.label, 22);
  const x = (296 - w) / 2;
  c.add(`<g class="${c.anim('pop', 0.3)}">${icon(l.icon, x, 25, 30, theme.squares[3])}</g>`);
  c.text(x + 44, 48, l.label, { size: 22, weight: 700 });
  for (let i = 0; i < 12; i++) c.add(c.square(32 + i * 20, 63, 6, theme.squares[2], c.anim('pop', 0.5 + i * 0.07)));
  return c;
}

function footer(theme) {
  const c = new Card(FULL, 170, theme, footerAlt);
  c.text(32, 50, '$', { size: 22, weight: 700, fill: theme.squares[3] });
  c.text(58, 50, 'git push origin main', { size: 22, cls: c.anim('fade', 0.2) });
  const count = 55;
  const pitch = (FULL - 64 + 4) / count;
  const at = (i) => [32 + i * pitch, 74];
  const palette = shades(theme.squares, 7);
  c.squares(Array.from({ length: count }, (_, i) => at(i)), pitch - 4, theme.squares[0]);
  for (let i = 0; i < count; i++) c.add(c.square(...at(i), pitch - 4, palette[Math.floor((i / count) * 7)], c.anim('pop', 0.7 + i * 0.045)));
  c.text(32, 138, 'Everything up-to-date', { size: 22, fill: theme.muted, cls: c.anim('fade', 3.4) });
  return c;
}

// ---------------------------------------------------------------- alt texts

const shares = languageShares();
const streakInfo = streaks(data.calendar.days);
const statEntries = ['commits', 'prs', 'issues', 'stars', 'repos'].map((k) => [k === 'prs' ? 'PRs' : k, data.stats[k]]);
const note = sample ? ' (sample data)' : '';
const headerAlt = [cfg.name, cfg.role, cfg.location].filter(Boolean).join(' - ');
const aboutAlt = `About me: ${cfg.about.map((a) => `${a.message} (${a.date})`).join('; ')}`;
const stackAlt = `Stack: ${cfg.stack.items.slice(0, 16).join(', ')}`;
const statsAlt = `GitHub stats${note}: ${statEntries.map(([l, v]) => `${v} ${l}`).join(', ')}`;
const languagesAlt = `Languages${note}: ${shares.map((l) => `${l.name} ${l.pct || '<1'}%`).join(', ')}`;
const streakAlt =
  `Contributions${note}: ${data.calendar.total} in the last 12 months, current streak ${streakInfo.length(streakInfo.current)} days, ` +
  `longest streak ${streakInfo.length(streakInfo.longest)} days`;
const projectAlt = (p) => `${p.name}: ${p.description} (${p.language})`;
const footerAlt = 'git push origin main: Everything up-to-date';

// ---------------------------------------------------------------- output

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const rows = [
  [{ id: 'header', draw: header, width: '100%' }],
  [{ id: 'about', draw: about, width: '100%' }],
  ...(cfg.stack.show ? [[{ id: 'stack', draw: stack, width: '100%' }]] : []),
  [{ id: 'stats', draw: stats, width: '49%' }, { id: 'languages', draw: languages, width: '49%' }],
  [{ id: 'streak', draw: streak, width: '100%' }],
  [{ id: 'projects', draw: projectsHeading, width: '100%' }],
];
for (let i = 0; i < cfg.projects.length; i += 2) {
  rows.push(cfg.projects.slice(i, i + 2).map((p) => ({ id: `project-${slug(p.name)}`, draw: (t) => project(t, p), width: '49%', url: p.url })));
}
rows.push(cfg.links.map((l) => ({ id: `link-${slug(l.label)}`, draw: (t) => link(t, l), width: '23%', url: l.url })));
rows.push([{ id: 'footer', draw: footer, width: '100%' }]);

await mkdir(CARDS, { recursive: true });
const written = new Set();
const cards = rows.flat();
await Promise.all(
  cards.flatMap((card) =>
    ['light', 'dark'].map(async (mode) => {
      const drawn = card.draw(cfg.colors[mode], mode === 'dark');
      card.alt = drawn.label;
      const file = `${card.id}-${mode}.svg`;
      written.add(file);
      await writeFile(path.join(CARDS, file), await drawn.toString());
    }),
  ),
);
// Remove cards that are no longer in the config.
for (const file of await readdir(CARDS)) {
  if (file.endsWith('.svg') && !written.has(file)) await rm(path.join(CARDS, file));
}

const picture = (card) => {
  const src = `profile/cards/${card.id}`;
  const html =
    `<picture><source media="(prefers-color-scheme: dark)" srcset="${src}-dark.svg">` +
    `<source media="(prefers-color-scheme: light)" srcset="${src}-light.svg">` +
    `<img src="${src}-light.svg" width="${card.width}" alt="${esc(card.alt)}"></picture>`;
  return card.url ? `<a href="${esc(card.url)}">${html}</a>` : html;
};
const readme =
  '<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->\n\n' +
  rows.filter((r) => r.length).map((r) => `<p align="center">\n${r.map((card) => `  ${picture(card)}`).join('\n')}\n</p>\n`).join('\n');
await writeFile(path.join(HERE, '../README.md'), readme);
console.log(`Drew ${written.size} cards${sample ? ' with sample data' : ''} and wrote README.md.`);
