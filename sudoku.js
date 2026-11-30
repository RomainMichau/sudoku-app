/* Sudoku engine: generation, solving, logical grading, hints. Works in browser & node. */
(function (root) {
  const BIT = (d) => 1 << (d - 1);
  const ALL = 511;
  const POP = new Uint8Array(512);
  for (let i = 1; i < 512; i++) POP[i] = POP[i >> 1] + (i & 1);
  const rowOf = (i) => (i / 9) | 0, colOf = (i) => i % 9;
  const boxOf = (i) => ((rowOf(i) / 3) | 0) * 3 + ((colOf(i) / 3) | 0);

  const UNITS = [];
  for (let r = 0; r < 9; r++) UNITS.push({ type: 'row', idx: r, cells: Array.from({ length: 9 }, (_, c) => r * 9 + c) });
  for (let c = 0; c < 9; c++) UNITS.push({ type: 'column', idx: c, cells: Array.from({ length: 9 }, (_, r) => r * 9 + c) });
  for (let b = 0; b < 9; b++) {
    const cells = [];
    for (let i = 0; i < 81; i++) if (boxOf(i) === b) cells.push(i);
    UNITS.push({ type: 'box', idx: b, cells });
  }
  const PEERS = Array.from({ length: 81 }, (_, i) => {
    const s = new Set();
    for (const u of UNITS) if (u.cells.includes(i)) u.cells.forEach((c) => c !== i && s.add(c));
    return [...s];
  });
  const sees = (a, b) => a !== b && PEERS[a].includes(b);

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /* ---------- backtracking solver ---------- */
  function candidatesOf(grid) {
    const cand = new Array(81).fill(0);
    const rows = new Array(9).fill(0), cols = new Array(9).fill(0), boxes = new Array(9).fill(0);
    for (let i = 0; i < 81; i++) if (grid[i]) {
      const b = BIT(grid[i]); rows[rowOf(i)] |= b; cols[colOf(i)] |= b; boxes[boxOf(i)] |= b;
    }
    for (let i = 0; i < 81; i++) if (!grid[i]) cand[i] = ALL & ~(rows[rowOf(i)] | cols[colOf(i)] | boxes[boxOf(i)]);
    return cand;
  }

  // counts solutions up to `limit`; returns {count, solution}
  function solve(grid, limit = 2, rng = null) {
    const g = grid.slice();
    const rows = new Array(9).fill(0), cols = new Array(9).fill(0), boxes = new Array(9).fill(0);
    for (let i = 0; i < 81; i++) if (g[i]) {
      const b = BIT(g[i]);
      if ((rows[rowOf(i)] | cols[colOf(i)] | boxes[boxOf(i)]) & b) return { count: 0, solution: null };
      rows[rowOf(i)] |= b; cols[colOf(i)] |= b; boxes[boxOf(i)] |= b;
    }
    let count = 0, solution = null;
    function rec() {
      let best = -1, bestMask = 0, bestN = 10;
      for (let i = 0; i < 81; i++) if (!g[i]) {
        const m = ALL & ~(rows[rowOf(i)] | cols[colOf(i)] | boxes[boxOf(i)]);
        const n = POP[m];
        if (n < bestN) { best = i; bestMask = m; bestN = n; if (n <= 1) break; }
      }
      if (best < 0) { count++; if (!solution) solution = g.slice(); return count >= limit; }
      if (bestN === 0) return false;
      const ds = [];
      for (let d = 1; d <= 9; d++) if (bestMask & BIT(d)) ds.push(d);
      if (rng) shuffle(ds, rng);
      const r = rowOf(best), c = colOf(best), b = boxOf(best);
      for (const d of ds) {
        const bit = BIT(d);
        g[best] = d; rows[r] |= bit; cols[c] |= bit; boxes[b] |= bit;
        if (rec()) return true;
        g[best] = 0; rows[r] &= ~bit; cols[c] &= ~bit; boxes[b] &= ~bit;
      }
      return false;
    }
    rec();
    return { count, solution };
  }

  /* ---------- logical techniques ----------
     Each finder returns a step or null:
     { tech, level, place:[cell,digit]?, elim:[[cell,mask]...]?, cells:[...], digit, text }  */
  const L = { naked: 1, hidden: 2, locked: 3, pair: 3, adv: 4 };
  const digitsOf = (m) => { const o = []; for (let d = 1; d <= 9; d++) if (m & BIT(d)) o.push(d); return o; };
  const uname = (u) => `${u.type} ${u.idx + 1}`;

  function nakedSingle(grid, cand) {
    for (let i = 0; i < 81; i++) if (!grid[i] && POP[cand[i]] === 1) {
      const d = digitsOf(cand[i])[0];
      return { tech: 'Naked single', level: L.naked, place: [i, d], cells: [i], digit: d,
        text: `Naked single: only ${d} fits this cell.` };
    }
    return null;
  }
  function hiddenSingle(grid, cand) {
    for (const u of UNITS) for (let d = 1; d <= 9; d++) {
      let pos = -1, n = 0;
      for (const c of u.cells) if (!grid[c] && cand[c] & BIT(d)) { pos = c; n++; }
      if (n === 1) return { tech: 'Hidden single', level: L.hidden, place: [pos, d], cells: [pos], digit: d, unit: u,
        text: `Hidden single: ${d} can only go in this cell of ${uname(u)}.` };
    }
    return null;
  }
  function locked(grid, cand) {
    // pointing: digit in box confined to one row/col -> remove elsewhere in that line
    for (const box of UNITS.filter((u) => u.type === 'box')) for (let d = 1; d <= 9; d++) {
      const cs = box.cells.filter((c) => !grid[c] && cand[c] & BIT(d));
      if (cs.length < 2) continue;
      for (const kind of ['row', 'column']) {
        const f = kind === 'row' ? rowOf : colOf;
        if (cs.every((c) => f(c) === f(cs[0]))) {
          const line = UNITS.find((u) => u.type === kind && u.idx === f(cs[0]));
          const elim = line.cells.filter((c) => !box.cells.includes(c) && !grid[c] && cand[c] & BIT(d)).map((c) => [c, BIT(d)]);
          if (elim.length) return { tech: 'Pointing', level: L.locked, elim, cells: cs, digit: d,
            text: `Pointing: in box ${box.idx + 1}, ${d} is confined to ${uname(line)}, so it leaves the rest of that line.` };
        }
      }
    }
    // claiming: digit in row/col confined to one box -> remove elsewhere in box
    for (const line of UNITS.filter((u) => u.type !== 'box')) for (let d = 1; d <= 9; d++) {
      const cs = line.cells.filter((c) => !grid[c] && cand[c] & BIT(d));
      if (cs.length < 2 || !cs.every((c) => boxOf(c) === boxOf(cs[0]))) continue;
      const box = UNITS.find((u) => u.type === 'box' && u.idx === boxOf(cs[0]));
      const elim = box.cells.filter((c) => !line.cells.includes(c) && !grid[c] && cand[c] & BIT(d)).map((c) => [c, BIT(d)]);
      if (elim.length) return { tech: 'Claiming', level: L.locked, elim, cells: cs, digit: d,
        text: `Claiming: in ${uname(line)}, ${d} must be in box ${box.idx + 1}, so it leaves the rest of that box.` };
    }
    return null;
  }
  function combos(arr, k, start = 0, cur = [], out = []) {
    if (cur.length === k) { out.push(cur.slice()); return out; }
    for (let i = start; i < arr.length; i++) { cur.push(arr[i]); combos(arr, k, i + 1, cur, out); cur.pop(); }
    return out;
  }
  function nakedSubset(n, level, name) {
    return (grid, cand) => {
      for (const u of UNITS) {
        const cs = u.cells.filter((c) => !grid[c] && POP[cand[c]] >= 2 && POP[cand[c]] <= n);
        for (const combo of combos(cs, n)) {
          const m = combo.reduce((a, c) => a | cand[c], 0);
          if (POP[m] !== n) continue;
          const elim = u.cells.filter((c) => !grid[c] && !combo.includes(c) && cand[c] & m).map((c) => [c, cand[c] & m]);
          if (elim.length) return { tech: name, level, elim, cells: combo, digit: 0,
            text: `${name}: ${digitsOf(m).join('/')} are locked in these ${n} cells of ${uname(u)}.` };
        }
      }
      return null;
    };
  }
  function hiddenPair(grid, cand) {
    for (const u of UNITS) for (const [a, b] of combos([1, 2, 3, 4, 5, 6, 7, 8, 9], 2)) {
      const ca = u.cells.filter((c) => !grid[c] && cand[c] & BIT(a));
      const cb = u.cells.filter((c) => !grid[c] && cand[c] & BIT(b));
      if (ca.length !== 2 || cb.length !== 2 || ca[0] !== cb[0] || ca[1] !== cb[1]) continue;
      const keep = BIT(a) | BIT(b);
      const elim = ca.filter((c) => cand[c] & ~keep).map((c) => [c, cand[c] & ~keep]);
      if (elim.length) return { tech: 'Hidden pair', level: L.pair, elim, cells: ca, digit: 0,
        text: `Hidden pair: ${a}/${b} only fit these two cells of ${uname(u)}.` };
    }
    return null;
  }
  function xwing(grid, cand) {
    for (const kind of ['row', 'column']) {
      const lines = UNITS.filter((u) => u.type === kind);
      const other = kind === 'row' ? colOf : rowOf;
      for (let d = 1; d <= 9; d++) {
        const pairs = lines.map((l) => ({ l, cs: l.cells.filter((c) => !grid[c] && cand[c] & BIT(d)) })).filter((x) => x.cs.length === 2);
        for (const [p, q] of combos(pairs, 2)) {
          if (other(p.cs[0]) !== other(q.cs[0]) || other(p.cs[1]) !== other(q.cs[1])) continue;
          const cols = [other(p.cs[0]), other(p.cs[1])];
          const cross = UNITS.filter((u) => u.type !== kind && u.type !== 'box' && cols.includes(u.idx));
          const elim = [];
          for (const cl of cross) for (const c of cl.cells)
            if (!grid[c] && cand[c] & BIT(d) && !p.cs.includes(c) && !q.cs.includes(c)) elim.push([c, BIT(d)]);
          if (elim.length) return { tech: 'X-Wing', level: L.adv, elim, cells: [...p.cs, ...q.cs], digit: d,
            text: `X-Wing on ${d}: it forms a rectangle, so ${d} leaves the other cells of those ${kind === 'row' ? 'columns' : 'rows'}.` };
        }
      }
    }
    return null;
  }
  function xyWing(grid, cand) {
    for (let p = 0; p < 81; p++) {
      if (grid[p] || POP[cand[p]] !== 2) continue;
      const [a, b] = digitsOf(cand[p]);
      const peers = PEERS[p].filter((c) => !grid[c] && POP[cand[c]] === 2);
      for (const p1 of peers) for (const p2 of peers) {
        if (p1 >= p2) continue;
        const m1 = cand[p1], m2 = cand[p2];
        for (const [x, y] of [[a, b], [b, a]]) {
          // p1 = {x,z}, p2 = {y,z}
          const z1 = m1 & ~BIT(x), z2 = m2 & ~BIT(y);
          if (!(m1 & BIT(x)) || m1 & BIT(y) || !(m2 & BIT(y)) || m2 & BIT(x)) continue;
          if (z1 !== z2 || POP[z1] !== 1) continue;
          const elim = [];
          for (let c = 0; c < 81; c++) if (!grid[c] && c !== p1 && c !== p2 && cand[c] & z1 && sees(c, p1) && sees(c, p2)) elim.push([c, z1]);
          if (elim.length) return { tech: 'XY-Wing', level: L.adv, elim, cells: [p, p1, p2], digit: 0,
            text: `XY-Wing: any outcome of the pivot removes ${digitsOf(z1)[0]} from cells seeing both pincers.` };
        }
      }
    }
    return null;
  }
  const TECHNIQUES = [nakedSingle, hiddenSingle, locked, nakedSubset(2, L.pair, 'Naked pair'), hiddenPair,
    nakedSubset(3, L.adv, 'Naked triple'), xwing, xyWing];

  function findStep(grid, cand, maxLevel = 99) {
    for (const t of TECHNIQUES) { const s = t(grid, cand); if (s && s.level <= maxLevel) return s; }
    return null;
  }
  function applyStep(grid, cand, s) {
    if (s.place) {
      const [i, d] = s.place; grid[i] = d; cand[i] = 0;
      for (const p of PEERS[i]) cand[p] &= ~BIT(d);
    }
    if (s.elim) for (const [c, m] of s.elim) cand[c] &= ~m;
  }

  // grade puzzle: returns {solved, level (hardest technique level), counts}
  function grade(puzzle) {
    const grid = puzzle.slice(), cand = candidatesOf(grid);
    let level = 0, steps = 0, hiddenCount = 0;
    while (grid.includes(0)) {
      const s = findStep(grid, cand);
      if (!s) return { solved: false, level: 5, steps, hiddenCount };
      level = Math.max(level, s.level); steps++;
      if (s.tech === 'Hidden single') hiddenCount++;
      applyStep(grid, cand, s);
      for (let i = 0; i < 81; i++) if (!grid[i] && cand[i] === 0) return { solved: false, level: 5, steps, hiddenCount };
    }
    return { solved: true, level, steps, hiddenCount };
  }

  /* ---------- generation ---------- */
  const DIFFS = ['easy', 'medium', 'hard', 'expert', 'master'];
  // target clue range and accepted logic level
  const SPEC = {
    easy:   { clues: [38, 44], ok: (g) => g.solved && g.level <= 1 },
    medium: { clues: [32, 37], ok: (g) => g.solved && g.level === 2 && g.steps >= 1 },
    hard:   { clues: [28, 33], ok: (g) => g.solved && g.level === 3 },
    expert: { clues: [22, 28], ok: (g) => g.solved && g.level === 4 },
    // master: beyond every technique the engine knows (needs chains / forcing / trial)
    master: { clues: [20, 24], ok: (g) => !g.solved },
  };

  function carve(solution, target, rng) {
    const puzzle = solution.slice();
    const order = shuffle([...Array(81).keys()], rng);
    let clues = 81;
    for (const i of order) {
      if (clues <= target) break;
      const keep = puzzle[i]; puzzle[i] = 0;
      if (solve(puzzle, 2).count !== 1) puzzle[i] = keep; else clues--;
    }
    return puzzle;
  }

  function generate(difficulty, seed) {
    const rng = mulberry32(seed == null ? (Math.random() * 4294967296) >>> 0 : seed);
    const spec = SPEC[difficulty];
    let best = null;
    for (let attempt = 0; attempt < 60; attempt++) {
      const solution = solve(new Array(81).fill(0), 1, rng).solution;
      const target = spec.clues[0] + ((rng() * (spec.clues[1] - spec.clues[0] + 1)) | 0);
      const puzzle = carve(solution, target, rng);
      const g = grade(puzzle);
      if (spec.ok(g)) return { puzzle, solution, difficulty, grade: g };
      if (!best) best = { puzzle, solution, difficulty, grade: g };
    }
    return best; // fallback: valid unique puzzle
  }

  const api = { generate, solve, grade, candidatesOf, findStep, applyStep, PEERS, UNITS, POP, BIT, ALL, rowOf, colOf, boxOf, DIFFS, mulberry32, digitsOf };
  if (typeof module !== 'undefined') module.exports = api; else root.Sudoku = api;
})(typeof self !== 'undefined' ? self : this);
