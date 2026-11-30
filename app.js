(() => {
'use strict';
const S = Sudoku;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const BIT = S.BIT;

/* ---------- storage ---------- */
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const store = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const DEFAULTS = { theme: 'auto', hlLines: true, hlSame: true, showErrors: true, mistakeLimit: false, autoClean: true,
  notesOnStart: false, showTimer: true, vibrate: true, sound: false, hideDone: true };
let settings = { ...DEFAULTS, ...load('sudoku.settings', {}) };
const emptyDiff = () => ({ played: 0, won: 0, best: null, total: 0, streak: 0, bestStreak: 0, flawless: 0 });
let stats = load('sudoku.stats', null) || { easy: emptyDiff(), medium: emptyDiff(), hard: emptyDiff(), expert: emptyDiff(), master: emptyDiff(), daily: {} };
for (const k of ['easy','medium','hard','expert','master']) stats[k] = stats[k] || emptyDiff();
let G = load('sudoku.game', null);           // current game
const saveStats = () => store('sudoku.stats', stats);
const saveGame = () => G && store('sudoku.game', G);
const saveSettings = () => store('sudoku.settings', settings);

/* ---------- state ---------- */
let sel = -1, pencil = false, lockDigit = 0, hlDigit = 0, timerId = null, paused = false;
const cells = [];

/* ---------- helpers ---------- */
const fmt = (s) => s == null ? '–' : `${String((s / 60) | 0).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const seedOf = (str) => { let h = 2166136261; for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const DAILY_DIFF = ['medium', 'easy', 'medium', 'hard', 'medium', 'hard', 'expert'];
const buzz = (n = 8) => settings.vibrate && navigator.vibrate && navigator.vibrate(n);
let actx;
function beep(f = 600, ms = 60) {
  if (!settings.sound) return;
  try {
    actx = actx || new AudioContext();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = f; g.gain.value = 0.05; o.connect(g); g.connect(actx.destination);
    o.start(); o.stop(actx.currentTime + ms / 1000);
  } catch {}
}
const grid = () => G.values.map((v, i) => v || 0);
// digits we can trust (givens + correct entries)
function trusted() { return G.values.map((v, i) => (v && v === G.solution[i] ? v : 0)); }
const conflicts = (i) => {
  const v = G.values[i]; if (!v) return false;
  return S.PEERS[i].some((p) => G.values[p] === v);
};

/* ---------- navigation ---------- */
function show(name) {
  $$('.screen').forEach((s) => s.classList.toggle('hidden', s.id !== name));
  if (name === 'home') renderHome();
  if (name === 'stats') renderStats();
  if (name === 'settings') renderSettings();
  if (name === 'game') { history.pushState({ g: 1 }, ''); }
  startTimer(name === 'game');
}
window.addEventListener('popstate', () => { if (!$('#game').classList.contains('hidden')) { saveGame(); show('home'); } });
document.addEventListener('click', (e) => {
  const n = e.target.closest('[data-nav]'); if (n) show(n.dataset.nav);
  const g = e.target.closest('[data-new]'); if (g) newGame(g.dataset.new);
});

/* ---------- theme ---------- */
function applyTheme() {
  let t = settings.theme;
  if (t === 'auto') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.body.dataset.theme = t;
  $('#themeColor').content = { light: '#f4f6fb', dark: '#12151d', black: '#000000' }[t];
}

/* ---------- game lifecycle ---------- */
function abandonCheck() {
  if (G && !G.done && G.moves > 0 && !G.daily) { stats[G.diff].streak = 0; saveStats(); }
}
function newGame(diff, daily = null) {
  abandonCheck();
  $('#loading').classList.remove('hidden');
  setTimeout(() => {
    const seed = daily ? seedOf('daily' + daily) : null;
    const r = S.generate(diff, seed);
    G = { diff, daily, puzzle: r.puzzle, solution: r.solution, values: r.puzzle.map((v) => v || 0),
      notes: new Array(81).fill(0), mistakes: 0, time: 0, moves: 0, history: [], future: [], done: false };
    if (settings.notesOnStart) fillNotes(false);
    if (!daily) stats[diff].played++;
    saveStats(); saveGame();
    sel = -1; hlDigit = 0; lockDigit = 0; pencil = false; paused = false;
    $('#loading').classList.add('hidden');
    show('game'); render();
  }, 30);
}
function resumeGame() { sel = -1; hlDigit = 0; lockDigit = 0; paused = false; show('game'); render(); }

function startTimer(on) {
  clearInterval(timerId);
  if (!on) return;
  timerId = setInterval(() => {
    if (G && !G.done && !paused && !document.hidden) { G.time++; $('#timer').textContent = fmt(G.time); if (G.time % 5 === 0) saveGame(); }
  }, 1000);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) saveGame(); });
addEventListener('pagehide', saveGame);

/* ---------- history ---------- */
function snapshot() { G.history.push({ v: G.values.slice(), n: G.notes.slice() }); if (G.history.length > 300) G.history.shift(); G.future = []; }
function undo() {
  if (!G.history.length || G.done) return;
  G.future.push({ v: G.values.slice(), n: G.notes.slice() });
  const s = G.history.pop(); G.values = s.v; G.notes = s.n; saveGame(); render();
}
function redo() {
  if (!G.future.length || G.done) return;
  G.history.push({ v: G.values.slice(), n: G.notes.slice() });
  const s = G.future.pop(); G.values = s.v; G.notes = s.n; saveGame(); render();
}

/* ---------- notes ---------- */
// Remove notes made stale by placed digits (any note whose digit already sits in its row/col/box).
function cleanStale() {
  const t = trusted();
  for (let i = 0; i < 81; i++) {
    if (t[i]) continue;
    let m = G.notes[i]; if (!m) continue;
    for (const p of S.PEERS[i]) if (t[p]) m &= ~BIT(t[p]);
    G.notes[i] = m;
  }
  for (let i = 0; i < 81; i++) if (G.values[i]) G.notes[i] = 0;
}
// THE one-click button: fill every empty cell with all its valid candidates.
function fillNotes(record = true) {
  if (record) snapshot();
  const cand = S.candidatesOf(trusted());
  for (let i = 0; i < 81; i++) G.notes[i] = G.values[i] ? 0 : cand[i];
  if (record) { saveGame(); render(); setMsg('All notes filled in. Stale ones disappear automatically as you play.'); buzz(15); beep(700); }
}

/* ---------- actions ---------- */
function place(i, d) {
  if (G.done || paused) return;
  if (G.puzzle[i]) return;
  if (pencil) {
    if (G.values[i]) return;
    snapshot(); G.notes[i] ^= BIT(d); G.moves++;
  } else {
    if (G.values[i] === d) { snapshot(); G.values[i] = 0; }
    else {
      if (G.values[i] && G.values[i] === G.solution[i]) return; // locked-in correct value
      snapshot();
      G.values[i] = d; G.notes[i] = 0; G.moves++;
      if (d !== G.solution[i]) {
        G.mistakes++; buzz(60); beep(200, 120);
        if (settings.mistakeLimit && G.mistakes >= 3) return gameOver();
      } else {
        beep(660); buzz(8);
        if (settings.autoClean) cleanStale();
      }
    }
  }
  hlDigit = 0;
  saveGame(); render(); cells[i].classList.add('pop');
  checkWin();
}
function erase() {
  if (G.done || sel < 0 || G.puzzle[sel]) return;
  if (G.values[sel] && G.values[sel] === G.solution[sel]) return;
  if (!G.values[sel] && !G.notes[sel]) return;
  snapshot(); G.values[sel] = 0; G.notes[sel] = 0; saveGame(); render();
}
function setMsg(t) { $('#msg').textContent = t || ''; }

function checkWin() {
  if (G.done || G.values.some((v, i) => v !== G.solution[i])) return;
  G.done = true; saveGame();
  const st = stats[G.diff];
  if (G.daily) stats.daily[G.daily] = G.time;
  else {
    st.won++; st.total += G.time; st.best = st.best == null ? G.time : Math.min(st.best, G.time);
    st.streak++; st.bestStreak = Math.max(st.bestStreak, st.streak); if (!G.mistakes) st.flawless++;
  }
  saveStats(); buzz([30, 40, 30, 40, 60]); beep(880, 200);
  render();
  setTimeout(() => modal(`<h2>🎉 Solved!</h2><div class="muted">${G.daily ? 'Daily challenge ' + G.daily : G.diff}</div>
    <div><b style="font-size:32px">${fmt(G.time)}</b></div>
    <div class="muted">${G.mistakes} mistake${G.mistakes === 1 ? '' : 's'}${!G.daily && st.best === G.time ? ' · 🏆 Best time!' : ''}</div>
    ${G.daily ? '' : `<button class="p" data-m="again">New ${G.diff} game</button>`}<button data-m="home">Home</button>`), 500);
}
function gameOver() {
  G.done = true; if (!G.daily) stats[G.diff].streak = 0; saveStats(); saveGame(); render();
  modal(`<h2>Game over</h2><div class="muted">3 mistakes</div>
    <button class="p" data-m="retry">Retry this puzzle</button><button data-m="again">New ${G.diff} game</button><button data-m="home">Home</button>`);
}
function modal(html) {
  $('#modalCard').innerHTML = html; $('#modal').classList.remove('hidden');
}
$('#modal').addEventListener('click', (e) => {
  const b = e.target.closest('[data-m]'); if (!b) return;
  $('#modal').classList.add('hidden');
  const m = b.dataset.m;
  if (m === 'home') show('home');
  if (m === 'again') newGame(G.diff);
  if (m === 'retry') {
    G.values = G.puzzle.slice(); G.notes.fill(0); G.mistakes = 0; G.time = 0; G.moves = 0; G.history = []; G.future = []; G.done = false;
    if (!G.daily) stats[G.diff].played++; saveStats(); saveGame(); render();
  }
  if (m === 'confirm-reset') { stats = { easy: emptyDiff(), medium: emptyDiff(), hard: emptyDiff(), expert: emptyDiff(), master: emptyDiff(), daily: {} }; saveStats(); renderStats(); }
});

/* ---------- board rendering ---------- */
function buildBoard() {
  const b = $('#board'); b.innerHTML = '';
  for (let i = 0; i < 81; i++) {
    const c = document.createElement('button');
    c.className = `cell r${S.rowOf(i)} c${S.colOf(i)}`;
    c.addEventListener('click', () => onCell(i));
    b.appendChild(c); cells.push(c);
  }
  const pad = $('#pad');
  for (let d = 1; d <= 9; d++) {
    const k = document.createElement('button'); k.dataset.d = d; k.innerHTML = `${d}<small></small>`;
    let timer, long = false;
    const start = () => { long = false; timer = setTimeout(() => { long = true; lockDigit = lockDigit === d ? 0 : d; buzz(25); render(); }, 450); };
    const end = (e) => { clearTimeout(timer); };
    k.addEventListener('touchstart', start, { passive: true }); k.addEventListener('mousedown', start);
    k.addEventListener('touchend', end); k.addEventListener('mouseup', end); k.addEventListener('touchmove', end);
    k.addEventListener('click', () => { if (long) { long = false; return; } onPad(d); });
    k.addEventListener('contextmenu', (e) => e.preventDefault());
    pad.appendChild(k);
  }
}
function onCell(i) {
  if (paused) return;
  if (lockDigit) {
    sel = i;
    if (!G.puzzle[i]) { place(i, lockDigit); return; }
  }
  sel = i; hlDigit = 0; buzz(4); render();
}
function onPad(d) {
  if (paused || G.done) return;
  buzz(6);
  const editable = sel >= 0 && !G.puzzle[sel] && !(G.values[sel] && G.values[sel] === G.solution[sel]);
  if (editable) place(sel, d);
  else { hlDigit = hlDigit === d ? 0 : d; render(); }
}
function render() {
  if (!G) return;
  const t = G.values;
  const selV = sel >= 0 ? t[sel] : 0;
  const dig = selV || hlDigit || lockDigit;
  const r0 = sel >= 0 ? S.rowOf(sel) : -1, c0 = sel >= 0 ? S.colOf(sel) : -1, b0 = sel >= 0 ? S.boxOf(sel) : -1;
  for (let i = 0; i < 81; i++) {
    const el = cells[i], v = t[i];
    let cls = `cell r${S.rowOf(i)} c${S.colOf(i)}`;
    if (G.puzzle[i]) cls += ' given';
    if (sel >= 0 && settings.hlLines && i !== sel && (S.rowOf(i) === r0 || S.colOf(i) === c0 || S.boxOf(i) === b0)) cls += ' peer';
    if (dig && settings.hlSame && v === dig) cls += ' same';
    if (i === sel) cls += ' sel';
    if (v && !G.puzzle[i] && ((settings.showErrors && v !== G.solution[i]) || conflicts(i))) cls += ' err';
    else if (v && G.puzzle[i] && conflicts(i)) cls += ' err';
    el.className = cls;
    let html = '';
    if (v) html = v;
    else if (G.notes[i]) {
      html = '<div class="notes">';
      for (let d = 1; d <= 9; d++) { const has = G.notes[i] & BIT(d); html += `<span class="${has && dig === d && settings.hlSame ? 'hl' : ''}">${has ? d : ''}</span>`; }
      html += '</div>';
    }
    if (el._h !== html) { el.innerHTML = html; el._h = html; }
  }
  // pad
  const counts = new Array(10).fill(0);
  G.values.forEach((v, i) => { if (v && v === G.solution[i]) counts[v]++; });
  $$('#pad button').forEach((b) => {
    const d = +b.dataset.d, left = 9 - counts[d];
    b.querySelector('small').textContent = left > 0 ? left : '';
    b.classList.toggle('done', settings.hideDone && left <= 0);
    b.classList.toggle('lock', lockDigit === d);
    b.classList.toggle('noted', pencil && sel >= 0 && !G.values[sel] && !!(G.notes[sel] & BIT(d)));
  });
  $('#diffLabel').textContent = G.daily ? `Daily · ${G.diff}` : G.diff;
  $('#mistakes').textContent = `Mistakes ${G.mistakes}${settings.mistakeLimit ? '/3' : ''}`;
  $('#empties').textContent = `${G.values.filter((v) => !v).length} empty`;
  $('#timer').textContent = fmt(G.time);
  $('.timer').style.visibility = settings.showTimer ? 'visible' : 'hidden';
  $('#pencil').classList.toggle('on', pencil);
  $('#pencilState').textContent = pencil ? 'ON' : 'OFF';
  $('#undo').disabled = !G.history.length; $('#redo').disabled = !G.future.length;
  $('#overlay').classList.toggle('hidden', !paused);
  $('#overlay').textContent = '⏸ Paused – tap to resume';
  if (lockDigit) setMsg(`Quick-fill: tap cells to ${pencil ? 'note' : 'place'} ${lockDigit}. Long-press ${lockDigit} to stop.`);
  else if ($('#msg').textContent.startsWith('Quick-fill')) setMsg('');
}


/* ---------- strategy guide ---------- */
/* mini illustrations (inline SVG, 20 units per cell) */
const GS = 20;
const svgW = (cols, rows, body, w) => `<svg class="gsvg" style="max-width:${w || cols * 36}px" viewBox="0 0 ${cols * GS} ${rows * GS}">${body}</svg>`;
const fill = (c, r, cls) => `<rect class="${cls}" x="${c * GS}" y="${r * GS}" width="${GS}" height="${GS}"/>`;
const num = (c, r, t, cls = '') => `<text class="gn ${cls}" x="${c * GS + GS / 2}" y="${r * GS + GS / 2 + 4}">${t}</text>`;
const cand = (c, r, t, cls = '') => `<text class="gc ${cls}" x="${c * GS + GS / 2}" y="${r * GS + GS / 2 + 2}">${t}</text>`;
const dot = (c, r, cls) => `<circle class="${cls}" cx="${c * GS + GS / 2}" cy="${r * GS + GS / 2}" r="4.5"/>`;
const xmark = (c, r) => `<path class="gx" d="M${c * GS + 4} ${r * GS + 4}L${c * GS + GS - 4} ${r * GS + GS - 4}M${c * GS + GS - 4} ${r * GS + 4}L${c * GS + 4} ${r * GS + GS - 4}"/>`;
function lines(cols, rows, box) {
  let o = '';
  for (let i = 0; i <= cols; i++) o += `<line class="${box && i % 3 === 0 ? 'gl2' : 'gl'}" x1="${i * GS}" y1="0" x2="${i * GS}" y2="${rows * GS}"/>`;
  for (let i = 0; i <= rows; i++) o += `<line class="${box && i % 3 === 0 ? 'gl2' : 'gl'}" x1="0" y1="${i * GS}" x2="${cols * GS}" y2="${i * GS}"/>`;
  return o;
}
const ILL = {
  scan() {
    let f = '', t = '';
    for (const r of [1, 2]) for (let c = 0; c < 9; c++) f += fill(c, r, 'f-peer');
    for (const c of [0, 1]) for (let r = 0; r < 9; r++) if (r > 2) f += fill(c, r, 'f-peer');
    f += fill(2, 0, 'f-key');
    for (const [c, r] of [[5, 1], [0, 5], [1, 7], [8, 2]]) t += num(c, r, 5, 'g-given');
    t += num(2, 0, 5, 'g-ok');
    return svgW(9, 9, f + lines(9, 9, true) + t, 300);
  },
  naked() {
    let f = fill(6, 0, 'f-key'), t = '';
    [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => d !== 7).forEach((d, i) => { const c = i < 6 ? i : i + 1; t += num(c, 0, d, 'g-given'); });
    t += num(6, 0, 7, 'g-ok');
    return svgW(9, 1, f + lines(9, 1, true) + t, 330);
  },
  hidden() {
    const m = [['2 6 9', '2 9', '6 9'], ['2 6', '2 4 6', '2 9'], ['6 9', '2 9', '2 6']];
    let f = fill(1, 1, 'f-key'), t = '';
    m.forEach((row, r) => row.forEach((s, c) => { t += (r === 1 && c === 1) ? cand(c, r, s.replace('4', '<tspan class="g-ok gb">4</tspan>')) : cand(c, r, s); }));
    return svgW(3, 3, f + lines(3, 3, false) + t, 170);
  },
  pointing() {
    const big = (c, r, t) => `<text class="gn gm g-ok" x="${c * GS + GS / 2}" y="${r * GS + GS / 2 + 3.5}">${t}</text>`;
    const gone = (c, r, t) => `<text class="gn gm g-bad gs" x="${c * GS + GS / 2}" y="${r * GS + GS / 2 + 3.5}">${t}</text>`;
    // pointing: the 6 of the box sits on one row -> clear the rest of that row
    let f = '', t = '';
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) f += fill(c, r, 'f-peer');
    f += fill(0, 1, 'f-key') + fill(1, 1, 'f-key');
    for (let c = 3; c < 9; c++) f += fill(c, 1, 'f-bad');
    t += big(0, 1, 6) + big(1, 1, 6);
    for (let c = 3; c < 9; c++) t += gone(c, 1, 6);
    const A = svgW(9, 3, f + lines(9, 3, true) + t, 330);
    // claiming: the 6 of the row sits in one box -> clear the rest of that box
    f = ''; t = '';
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) f += fill(c, r, 'f-peer');
    f += fill(0, 0, 'f-key') + fill(1, 0, 'f-key');
    for (let r = 1; r < 3; r++) for (let c = 0; c < 3; c++) f += fill(c, r, 'f-bad');
    t += big(0, 0, 6) + big(1, 0, 6);
    for (let r = 1; r < 3; r++) for (let c = 0; c < 3; c++) t += gone(c, r, 6);
    const B = svgW(9, 3, f + lines(9, 3, true) + t, 330);
    return `<div class="gcap"><b>Pointing</b>: in this box the 6 can only be in the middle row, so it leaves the rest of that row.</div>${A}` +
      `<div class="gcap"><b>Claiming</b>: in this row the 6 can only be in the first box, so it leaves the rest of that box.</div>${B}`;
  },
  pair() {
    const T = (s, bad) => s.split(' ').map((d) => bad.includes(d) ? `<tspan class="g-bad">${d}</tspan>` : d).join(' ');
    const cs = [['1 3', '3'], ['3 7', ''], ['3 5 7', '37'], ['5 8', ''], ['7 8', '7'], ['3 7', ''], ['1 5', ''], ['5 8', ''], ['1 3', '3']];
    let f = fill(1, 0, 'f-key') + fill(5, 0, 'f-key'), t = '';
    cs.forEach(([s, bad], c) => { t += cand(c, 0, (c === 1 || c === 5) ? `<tspan class="g-ok gb">3 7</tspan>` : T(s, bad)); });
    return svgW(9, 1, f + lines(9, 1, true) + t, 330);
  },
  xwing() {
    let f = '', t = '';
    for (const c of [2, 7]) for (let r = 0; r < 9; r++) f += fill(c, r, 'f-peer');
    for (const [c, r] of [[2, 1], [7, 1], [2, 6], [7, 6]]) { f += fill(c, r, 'f-key'); t += cand(c, r, '6', 'g-ok gb'); }
    for (const [c, r] of [[2, 3], [2, 8], [7, 4], [7, 8]]) t += cand(c, r, '6', 'g-bad gs');
    for (const r of [1, 6]) t += `<text class="gc" x="${9 * GS + 2}" y="${r * GS + 12}" style="text-anchor:start">row</text>`;
    const main = svgW(9, 9, f + lines(9, 9, true) + t, 300);
    const two = (a, b) => {
      let g = '', x = '';
      for (const [c, r] of [[0, 0], [1, 0], [0, 1], [1, 1]]) g += fill(c, r, 'f-hl');
      for (const [c, r] of [a, b]) { g += fill(c, r, 'f-key'); x += num(c, r, 6, 'g-ok'); }
      return svgW(2, 2, g + lines(2, 2, false) + x, 90);
    };
    return `<div class="gcap">Digit 6. In two rows it fits in only two cells, in the same two columns (green).</div>${main}` +
      `<div class="gcap">So the 6s must land on one diagonal of the rectangle, either way:</div>` +
      `<div class="gpair">${two([0, 0], [1, 1])}<span>or</span>${two([1, 0], [0, 1])}</div>` +
      `<div class="gcap">Both columns get their 6 from the rectangle, so every other 6 in those columns (red) can go.</div>`;
  },
  xy() {
    let f = fill(1, 1, 'f-key') + fill(4, 1, 'f-hl') + fill(1, 4, 'f-hl') + fill(4, 4, 'f-bad'), t = '';
    t += `<path class="ga" d="M${1 * GS + 16} ${1 * GS + 17}L${4 * GS + 4} ${1 * GS + 17}M${1 * GS + 17} ${1 * GS + 16}L${1 * GS + 17} ${4 * GS + 4}"/>`;
    t += cand(1, 1, '1 2', 'gb') + cand(4, 1, '1 3') + cand(1, 4, '2 3') + cand(4, 4, '3', 'g-bad');
    t += `<text class="gc" x="${1 * GS + 10}" y="${1 * GS - 2}">pivot</text><text class="gc" x="${4 * GS + 10}" y="${1 * GS - 2}">pincer</text><text class="gc" x="${1 * GS + 10}" y="${5 * GS + 7}">pincer</text>`;
    return svgW(5, 5.5, f + lines(5, 5, false) + t, 220).replace('viewBox="0 0 100 110"', 'viewBox="0 -4 100 114"');
  },
  chain() {
    const xs = [4, 50, 96, 142], lab = ['7', '2', '9', '4'], cs = ['4 7', '7 2', '2 9', '9 4'];
    let o = '';
    xs.forEach((x, i) => {
      o += `<rect class="${i === 0 ? 'f-key' : 'f-hl'} gb2" x="${x}" y="14" width="38" height="24" rx="4"/>`;
      o += `<text class="gc" x="${x + 19}" y="29">${cs[i]}</text>`;
      o += `<text class="gc g-ok gb" x="${x + 19}" y="10">${i === 0 ? 'if ' : ''}${lab[i]}</text>`;
      if (i < 3) o += `<path class="ga" d="M${x + 39.5} 26L${x + 45.5} 26M${x + 43} 23.5L${x + 45.5} 26L${x + 43} 28.5"/>`;
    });
    return svgW(10, 2, o, 340).replace('viewBox="0 0 200 40"', 'viewBox="0 0 188 44"');
  },
};
const GUIDE = [
  ['Start here: the basics', `Every row, column and 3×3 box holds 1–9 exactly once. Tap <b>✨ Fill all notes</b> (or turn on "Fill notes at game start") so each empty cell shows its candidates, then work from the cells and digits with the fewest options.`],
  ['1 · Scanning', `Pick a digit and look at where it already sits. Every placed copy rules out its row, column and box. In a box, if the digit has only one free cell left, that is its place. Do a full pass for each digit 1–9, then repeat: new numbers unlock new scans. Tip: tap a number on the pad (with no cell selected) to highlight all its copies.`,
    'scan', 'The four 5s block every cell of the top-left box except one: the 5 goes there.'],
  ['2 · Naked single', `A cell with only one candidate left. Easiest and most common step. Look at the most filled rows, columns and boxes first.`,
    'naked', 'Eight digits are already in this row, so the empty cell can only be 7.'],
  ['3 · Hidden single', `A digit that fits in only one cell of a row, column or box, even if that cell still has other candidates. Check each unit digit by digit.`,
    'hidden', 'In this box the 4 is a candidate in just one cell, so it goes there.'],
  ['4 · Pointing & claiming', `<b>Pointing:</b> if a digit in a box is confined to one row or column, remove it from the rest of that line. <b>Claiming:</b> if in a row or column a digit can only go in one box, remove it from the other cells of that box. Great for unblocking Hard puzzles.`,
    'pointing', ''],
  ['5 · Naked & hidden pairs', `<b>Naked pair:</b> two cells in a unit with the same two candidates (e.g. 3/7): those digits can be removed from every other cell of the unit. <b>Hidden pair:</b> two digits that fit in only the same two cells of a unit: erase all other candidates from those two cells. Triples work the same way with three cells.`,
    'pair', 'Two cells hold only 3/7, so 3 and 7 are removed (red) from every other cell of the row.'],
  ['6 · X-Wing', `Pick one digit, say 6.<br>1. Find two rows where the 6 fits in only two cells each, in the <b>same two columns</b>.<br>2. Those four cells form a rectangle.<br>3. The two 6s of those rows must sit on one diagonal of it: top-left + bottom-right, or top-right + bottom-left.<br>4. Either way, each of the two columns gets its 6 from the rectangle, so you can erase the 6 from <b>every other cell</b> of those two columns.<br>Works the same with rows and columns swapped.`,
    'xwing', ''],
  ['7 · XY-Wing', `A pivot cell with candidates {A,B} sees two pincer cells {A,C} and {B,C}. Whatever the pivot is, one pincer becomes C, so C can be removed from any cell that sees both pincers.`,
    'xy', 'Pivot 1/2, pincers 1/3 and 2/3: either way a pincer is 3, so 3 leaves the cell that sees both.'],
  ['Master level: chains & trial', `Master puzzles cannot be finished with the techniques above alone. Look for bi-value cells (two candidates) and follow a chain: "if this is A, that must be B, so the next is C…". If a guess leads to a contradiction, the opposite is true. Also look for Swordfish (X-Wing with three lines), XYZ-Wing and coloring on a single digit. Use notes heavily and rely on Undo to back out of a trial.`,
    'chain', 'Assuming the first cell is 7 forces 2, then 9, then 4. If that clashes with a peer, the first cell is not 7.'],
  ['Good habits', `• Fill notes first, then keep them clean (auto-remove stale notes is on by default).<br>• Always look for singles before any advanced pattern.<br>• When stuck, switch digit or unit: don't stare at one spot.<br>• Long-press a pad digit for quick-fill: tap many cells to place or note that digit.<br>• If something looks impossible, an earlier number is probably wrong: check for red cells.`],
];
let guideWasPaused = false;
function openGuide() {
  $('#guideBody').innerHTML = GUIDE.map(([t, b, k, cap]) => `<div class="card2"><h3>${t}</h3><div class="gtext">${b}</div>${k ? `<div class="gill">${ILL[k]()}${cap ? `<div class="gcap">${cap}</div>` : ''}</div>` : ''}</div>`).join('');
  guideWasPaused = paused; paused = true; if (G) render();
  $('#guide').classList.remove('hidden'); $('#guideBody').scrollTop = 0;
}
function closeGuide() {
  $('#guide').classList.add('hidden');
  paused = guideWasPaused; if (G && !$('#game').classList.contains('hidden')) render();
}
$('#guideBtn').onclick = openGuide; $('#guideHome').onclick = openGuide; $('#guideClose').onclick = closeGuide;

/* ---------- buttons ---------- */
$('#undo').onclick = undo; $('#redo').onclick = redo; $('#erase').onclick = erase;
$('#pencil').onclick = () => { pencil = !pencil; render(); };
$('#autonotes').onclick = () => { if (!G.done && !paused) fillNotes(true); };
$('#pause').onclick = () => { paused = !paused; render(); };
$('#overlay').onclick = () => { paused = false; render(); };
$('#back').onclick = () => { saveGame(); history.back(); };
$('#resume').onclick = resumeGame;
$('#daily').onclick = () => {
  const d = todayStr();
  if (G && G.daily === d && !G.done) return resumeGame();
  if (stats.daily[d] != null) return modal(`<h2>Daily done ✅</h2><div class="muted">You solved today's challenge in ${fmt(stats.daily[d])}.<br>Come back tomorrow!</div><button data-m="home">OK</button>`);
  newGame(DAILY_DIFF[new Date().getDay()], d);
};
document.addEventListener('keydown', (e) => {
  if ($('#game').classList.contains('hidden') || !G) return;
  if (/^[1-9]$/.test(e.key)) onPad(+e.key);
  else if (e.key === 'Backspace' || e.key === 'Delete') erase();
  else if (e.key === 'n') { pencil = !pencil; render(); }
  else if (e.key === 'z') undo(); else if (e.key === 'y') redo();
  else if (e.key === 'a') fillNotes(true);
  else if (e.key.startsWith('Arrow') && sel >= 0) {
    const [dr, dc] = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    e.preventDefault();
    sel = (((S.rowOf(sel) + dr) % 9) + 9) % 9 * 9 + (((S.colOf(sel) + dc) % 9) + 9) % 9; render();
  }
});

/* ---------- home / stats / settings ---------- */
function renderHome() {
  const r = $('#resume');
  if (G && !G.done) { r.classList.remove('hidden'); r.innerHTML = `Continue ${G.daily ? 'daily' : G.diff}<small>${fmt(G.time)} · ${G.values.filter((v, i) => v && !G.puzzle[i]).length} filled</small>`; }
  else r.classList.add('hidden');
  const d = todayStr(), done = stats.daily[d] != null;
  $('#daily').innerHTML = `📅 Daily challenge<small>${done ? 'Completed ✓ ' + fmt(stats.daily[d]) : DAILY_DIFF[new Date().getDay()] + ' · new puzzle every day'}</small>`;
  const won = DIFFS().reduce((a, k) => a + stats[k].won, 0);
  $('#homeStats').textContent = `${won} puzzles solved · ${Object.keys(stats.daily).length} daily trophies 🏆`;
}
const DIFFS = () => ['easy', 'medium', 'hard', 'expert', 'master'];
function dailyStreak() {
  let n = 0; const d = new Date();
  if (stats.daily[todayStr()] == null) d.setDate(d.getDate() - 1);
  for (;;) {
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (stats.daily[k] == null) return n; n++; d.setDate(d.getDate() - 1);
  }
}
function renderStats() {
  let h = '';
  for (const k of DIFFS()) {
    const s = stats[k], rate = s.played ? Math.round((100 * s.won) / s.played) : 0;
    h += `<div class="card2"><h3>${k}</h3><div class="grid2">
      <div><b>${s.played}</b><span>Played</span></div><div><b>${s.won} (${rate}%)</b><span>Won</span></div>
      <div><b>${fmt(s.best)}</b><span>Best time</span></div><div><b>${fmt(s.won ? Math.round(s.total / s.won) : null)}</b><span>Average time</span></div>
      <div><b>${s.streak}</b><span>Current streak</span></div><div><b>${s.bestStreak}</b><span>Best streak</span></div>
      <div><b>${s.flawless}</b><span>Flawless wins</span></div></div></div>`;
  }
  const days = Object.keys(stats.daily), now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1), n = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  let cal = '<div class="cal">' + ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x) => `<b>${x}</b>`).join('');
  cal += '<span style="background:none"></span>'.repeat((first.getDay() + 6) % 7);
  for (let i = 1; i <= n; i++) {
    const k = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(i).padStart(2, '0')}`;
    cal += `<span class="${stats.daily[k] != null ? 'ok' : ''} ${i === now.getDate() ? 'today' : ''}">${i}</span>`;
  }
  cal += '</div>';
  h += `<div class="card2"><h3>Daily challenges</h3><div class="grid2"><div><b>${days.length}</b><span>Trophies</span></div><div><b>${dailyStreak()}</b><span>Daily streak</span></div></div><br>${cal}</div>`;
  h += `<button class="row danger" id="resetStats">Reset statistics</button>`;
  $('#statsBody').innerHTML = h;
  $('#resetStats').onclick = () => modal('<h2>Reset stats?</h2><div class="muted">This cannot be undone.</div><button class="p" data-m="confirm-reset">Reset</button><button data-m="x">Cancel</button>');
}
const TOGGLES = [
  ['hlLines', 'Highlight row, column & box', 'Colour the lines of the selected cell'],
  ['hlSame', 'Highlight same numbers', 'Also highlights matching notes'],
  ['showErrors', 'Show wrong numbers', 'Wrong entries turn red immediately'],
  ['mistakeLimit', 'Limit to 3 mistakes', 'Game over on the 3rd mistake'],
  ['autoClean', 'Auto-remove stale notes', 'Notes vanish when a number is placed in their row/column/box'],
  ['notesOnStart', 'Fill notes at game start', 'Every new game starts with all notes filled'],
  ['hideDone', 'Dim completed numbers', 'Number pad dims a digit once all 9 are placed'],
  ['showTimer', 'Show timer', ''], ['vibrate', 'Vibration', ''], ['sound', 'Sound effects', ''],
];
function renderSettings() {
  let h = `<div class="row"><div>Theme</div><select id="theme">${['auto', 'light', 'dark', 'black'].map((t) => `<option ${settings.theme === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`;
  for (const [k, t, s] of TOGGLES) h += `<div class="row" data-t="${k}"><div>${t}${s ? `<small>${s}</small>` : ''}</div><div class="switch ${settings[k] ? 'on' : ''}"></div></div>`;
  $('#settingsBody').innerHTML = h;
  $('#theme').onchange = (e) => { settings.theme = e.target.value; saveSettings(); applyTheme(); };
  $$('#settingsBody [data-t]').forEach((r) => r.onclick = () => {
    settings[r.dataset.t] = !settings[r.dataset.t]; saveSettings(); r.querySelector('.switch').classList.toggle('on'); if (G) render();
  });
}

/* ---------- init ---------- */
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
buildBoard();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (G && !G.done) resumeGame(); else show('home');
})();
