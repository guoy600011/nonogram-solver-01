// Nonogram solver core — no file I/O, no clock, no randomness.
//
// Technique: exact line solving by a finite-automaton DP over each row and
// column (which cells are filled in some consistent placement of the line's
// blocks, which are empty in some), iterated over all lines to a fixed point;
// then probing — tentatively applying each placement of the most constrained
// line and eliminating the ones that contradict; then deterministic
// backtracking over that line's placements as a last resort. All budgets are
// counted in line analyses ("steps"), never in wall time, so two runs of the
// same input produce byte-identical output by construction.
//
// Cell values: UNKNOWN (-1), EMPTY (0), FILLED (1).

export const UNKNOWN = -1;
export const EMPTY = 0;
export const FILLED = 1;

const COUNT_CAP = 1e12; // placement counts are only compared and capped, never exact beyond this

// Scratch buffers for analyzeLine, grown to the largest line seen and reused
// (analyzeLine never re-enters itself, so sharing is safe). This runs
// millions of times in a search; per-call allocation dominated the cost.
let _F = new Uint8Array(0);
let _B = new Uint8Array(0);
let _C = new Float64Array(0);
function scratch(need) {
  if (_F.length < need) { _F = new Uint8Array(need); _B = new Uint8Array(need); _C = new Float64Array(need); }
  _F.fill(0, 0, need); _B.fill(0, 0, need); _C.fill(0, 0, need);
}

// ---------------------------------------------------------------------------
// Line analysis.
//
// A line is a clue (block lengths, [] for an empty clue) plus the currently
// known cells. The placements of the blocks form a small automaton whose
// states are (block index k, run length t): t = 0 means "between blocks",
// t in 1..blocks[k] means "inside block k with t cells placed". One forward
// and one backward pass over the cells give, per cell, whether some
// consistent placement fills it and whether some consistent placement leaves
// it empty. A cell that can only be one value is forced.
// ---------------------------------------------------------------------------

function lineAutomaton(blocks) {
  const m = blocks.length;
  const off = new Array(m + 1);
  off[0] = 0;
  for (let k = 0; k < m; k++) off[k + 1] = off[k] + blocks[k] + 1;
  const S = off[m] + 1; // states (0,0)..(m-1,blocks[m-1]) plus (m,0)
  const onEmpty = new Int32Array(S).fill(-1);
  const onFilled = new Int32Array(S).fill(-1);
  for (let k = 0; k <= m; k++) {
    for (let t = 0; t <= (k < m ? blocks[k] : 0); t++) {
      const s = off[k] + t;
      if (t === 0) onEmpty[s] = s; // staying between blocks across an empty cell
      else if (t === blocks[k]) onEmpty[s] = off[k + 1]; // block finished: separator cell
      if (k < m && t < blocks[k]) onFilled[s] = s + 1; // extend (or start) block k
    }
  }
  const accept = new Uint8Array(S);
  accept[off[m]] = 1;
  if (m > 0) accept[off[m - 1] + blocks[m - 1]] = 1; // last block ends flush with the line end
  return { S, onEmpty, onFilled, accept, start: 0 };
}

// A line's automaton depends only on its clue, and a puzzle's clue arrays
// are stable objects, so cache automata by clue identity — rebuilding them
// on every analysis was a large slice of the per-step cost.
const _automatonCache = new WeakMap();
function automatonFor(blocks) {
  let a = _automatonCache.get(blocks);
  if (!a) { a = lineAutomaton(blocks); _automatonCache.set(blocks, a); }
  return a;
}

// Full analysis of one line against its known cells.
// Returns null on contradiction, else { forced, count } where forced[i] is
// FILLED/EMPTY when every consistent placement agrees on cell i, else
// UNKNOWN, and count is the number of consistent placements (capped).
// With wantCount false the placement counting is skipped (it is a large
// slice of the cost) and count is 0 — callers that need the count pass
// true; see propagate for how the cached counts stay exact where it
// matters.
export function analyzeLine(blocks, known, wantCount = true) {
  const n = known.length;
  const { S, onEmpty, onFilled, accept, start } = automatonFor(blocks);
  scratch((n + 1) * S);
  const F = _F, B = _B, cnt = _C;
  F[start] = 1;
  cnt[start] = 1;
  for (let i = 0; i < n; i++) {
    const fi = i * S, fi1 = (i + 1) * S;
    const kv = known[i];
    for (let s = 0; s < S; s++) {
      if (!F[fi + s]) continue;
      const c = cnt[fi + s];
      if (kv !== FILLED) { const t = onEmpty[s]; if (t >= 0) { F[fi1 + t] = 1; if (wantCount) cnt[fi1 + t] = Math.min(COUNT_CAP, cnt[fi1 + t] + c); } }
      if (kv !== EMPTY) { const t = onFilled[s]; if (t >= 0) { F[fi1 + t] = 1; if (wantCount) cnt[fi1 + t] = Math.min(COUNT_CAP, cnt[fi1 + t] + c); } }
    }
  }
  let total = 0;
  for (let s = 0; s < S; s++) if (accept[s]) { B[n * S + s] = 1; total += wantCount ? cnt[n * S + s] : (F[n * S + s] ? 1 : 0); }
  if (total === 0) return null;
  for (let i = n - 1; i >= 0; i--) {
    const bi = i * S, bi1 = (i + 1) * S;
    const kv = known[i];
    for (let s = 0; s < S; s++) {
      let ok = false;
      if (kv !== FILLED) { const t = onEmpty[s]; if (t >= 0 && B[bi1 + t]) ok = true; }
      if (!ok && kv !== EMPTY) { const t = onFilled[s]; if (t >= 0 && B[bi1 + t]) ok = true; }
      B[bi + s] = ok ? 1 : 0;
    }
  }
  if (!B[start]) return null;
  const forced = new Int8Array(n).fill(UNKNOWN);
  for (let i = 0; i < n; i++) {
    const fi = i * S, fi1 = (i + 1) * S;
    let canFill = false, canEmpty = false;
    for (let s = 0; s < S; s++) {
      if (!F[fi + s]) continue;
      if (!canEmpty) { const t = onEmpty[s]; if (t >= 0 && B[fi1 + t] && known[i] !== FILLED) canEmpty = true; }
      if (!canFill) { const t = onFilled[s]; if (t >= 0 && B[fi1 + t] && known[i] !== EMPTY) canFill = true; }
      if (canFill && canEmpty) break;
    }
    if (!canFill && !canEmpty) return null; // unreachable given B[start], kept as a guard
    if (canFill && !canEmpty) forced[i] = FILLED;
    else if (canEmpty && !canFill) forced[i] = EMPTY;
  }
  return { forced, count: wantCount ? Math.min(COUNT_CAP, total) : 0 };
}

// Enumerate up to `cap` placements of a line, as Int8Arrays of EMPTY/FILLED
// per cell, in a fixed order (empty branch before filled branch at every
// cell). Returns [] on contradiction.
export function enumeratePlacements(blocks, known, cap) {
  const n = known.length;
  const { S, onEmpty, onFilled, accept, start } = automatonFor(blocks);
  // Backward reachability only: B[i][s] = state s at cell i can still complete.
  const B = new Uint8Array((n + 1) * S);
  for (let s = 0; s < S; s++) B[n * S + s] = accept[s];
  for (let i = n - 1; i >= 0; i--) {
    const bi = i * S, bi1 = (i + 1) * S;
    const kv = known[i];
    for (let s = 0; s < S; s++) {
      let ok = false;
      if (kv !== FILLED) { const t = onEmpty[s]; if (t >= 0 && B[bi1 + t]) ok = true; }
      if (!ok && kv !== EMPTY) { const t = onFilled[s]; if (t >= 0 && B[bi1 + t]) ok = true; }
      B[bi + s] = ok ? 1 : 0;
    }
  }
  if (!B[start]) return [];
  const out = [];
  const cur = new Int8Array(n);
  const walk = (i, s) => {
    if (out.length >= cap) return;
    if (i === n) { if (accept[s]) out.push(cur.slice()); return; }
    const bi1 = (i + 1) * S;
    const kv = known[i];
    if (kv !== FILLED) { const t = onEmpty[s]; if (t >= 0 && B[bi1 + t]) { cur[i] = EMPTY; walk(i + 1, t); } }
    if (out.length >= cap) return;
    if (kv !== EMPTY) { const t = onFilled[s]; if (t >= 0 && B[bi1 + t]) { cur[i] = FILLED; walk(i + 1, t); } }
  };
  walk(0, start);
  return out;
}

// ---------------------------------------------------------------------------
// Whole-puzzle search.
//
// State: grid (Int8Array, row-major), clues, and a work counter. Propagation
// runs line analyses from a dirty-line queue until a fixed point. Search then
// probes, and if probing stalls, branches — both on the unsolved line with
// the fewest consistent placements (rows scanned before columns, lowest
// index first, so every choice is deterministic).
// ---------------------------------------------------------------------------

const PROBE_MAX = 64;      // probe a line only when it has at most this many placements
const BRANCH_MAX = 64;     // branch on a line's placements only up to this many; else branch on one cell

class BudgetOut extends Error {}

function makeState(w, h, rowClues, colClues, work) {
  return {
    w, h, grid: new Int8Array(w * h).fill(UNKNOWN), rowClues, colClues, work,
    unknownCount: w * h,
    // Placement count of each line as of its last analysis. At a propagation
    // fixed point every line's cached count reflects the current grid (any
    // later change would have re-queued the line), so pickLine reads these
    // instead of re-analyzing the whole grid at every search node.
    rowCount: new Float64Array(h).fill(Infinity),
    colCount: new Float64Array(w).fill(Infinity),
  };
}

function cloneState(st) {
  return {
    w: st.w, h: st.h, grid: st.grid.slice(), rowClues: st.rowClues, colClues: st.colClues, work: st.work,
    unknownCount: st.unknownCount,
    rowCount: st.rowCount.slice(), colCount: st.colCount.slice(),
  };
}

function lineKnown(st, isRow, idx) {
  const { w, h, grid } = st;
  if (isRow) return grid.slice(idx * w, idx * w + w);
  const out = new Int8Array(h);
  for (let r = 0; r < h; r++) out[r] = grid[r * w + idx];
  return out;
}

function analyze(st, isRow, idx) {
  st.work.steps++;
  if (st.work.steps > st.work.limit) throw new BudgetOut();
  const blocks = isRow ? st.rowClues[idx] : st.colClues[idx];
  const res = analyzeLine(blocks, lineKnown(st, isRow, idx));
  if (isRow) st.rowCount[idx] = res === null ? 0 : res.count;
  else st.colCount[idx] = res === null ? 0 : res.count;
  return res;
}

// Propagate to a fixed point. With no seeds, every line starts queued (the
// opening pass). With seeds, only the given lines start queued — the right
// call for a trial state that differs from a fixed point in one line, where
// re-analyzing the whole grid would waste most of the budget. Returns false
// on contradiction.
function propagate(st, seedRows, seedCols) {
  const { w, h, grid } = st;
  const rowQ = [], colQ = [];
  const rowIn = new Uint8Array(h), colIn = new Uint8Array(w);
  const pushRow = (r) => { if (!rowIn[r]) { rowIn[r] = 1; rowQ.push(r); } };
  const pushCol = (c) => { if (!colIn[c]) { colIn[c] = 1; colQ.push(c); } };
  if (seedRows === undefined) { for (let r = 0; r < h; r++) pushRow(r); for (let c = 0; c < w; c++) pushCol(c); }
  else { for (const r of seedRows) pushRow(r); for (const c of seedCols) pushCol(c); }
  while (rowQ.length || colQ.length) {
    // Rows before columns, lowest queued first — a fixed service order.
    let isRow, idx;
    if (rowQ.length) { isRow = true; idx = rowQ.shift(); rowIn[idx] = 0; }
    else { isRow = false; idx = colQ.shift(); colIn[idx] = 0; }
    const res = analyze(st, isRow, idx);
    if (res === null) return false;
    const n = isRow ? w : h;
    for (let i = 0; i < n; i++) {
      const v = res.forced[i];
      if (v === UNKNOWN) continue;
      const r = isRow ? idx : i, c = isRow ? i : idx;
      const at = r * w + c;
      if (grid[at] === UNKNOWN) { grid[at] = v; st.unknownCount--; if (isRow) pushCol(c); else pushRow(r); }
      else if (grid[at] !== v) return false; // cannot happen: forced agrees with known by construction
    }
  }
  return true;
}

function unknownsLeft(st) {
  return st.unknownCount;
}

// The unsolved line with the fewest consistent placements, or null when the
// grid is full. At a propagation fixed point a line still has unknown cells
// iff its cached placement count is at least 2 (a line with exactly one
// consistent placement has every cell forced, and propagation has set
// them), so the scan is over the cached counts alone — no line is
// re-analyzed or even re-read here. Rows scan before columns, lowest
// index first.
function pickLine(st) {
  for (;;) {
    let best = null;
    for (let r = 0; r < st.h; r++) {
      const count = st.rowCount[r];
      if (count === 0) return { contra: true };
      if (count >= 2 && (!best || count < best.count)) best = { isRow: true, idx: r, count };
    }
    for (let c = 0; c < st.w; c++) {
      const count = st.colCount[c];
      if (count === 0) return { contra: true };
      if (count >= 2 && (!best || count < best.count)) best = { isRow: false, idx: c, count };
    }
    if (!best) return null;
    best.known = lineKnown(st, best.isRow, best.idx);
    best.blocks = best.isRow ? st.rowClues[best.idx] : st.colClues[best.idx];
    // A cached count can be a stale overestimate (see analyze): if the
    // line is in fact fully known, pin its count to the true value 1 and
    // pick again, rather than branching on a line with nothing to decide.
    let hasUnknown = false;
    for (let i = 0; i < best.known.length; i++) if (best.known[i] === UNKNOWN) { hasUnknown = true; break; }
    if (hasUnknown) return best;
    if (best.isRow) st.rowCount[best.idx] = 1; else st.colCount[best.idx] = 1;
  }
}

function applyMask(st, isRow, idx, placement, n) {
  const { w, grid } = st;
  for (let i = 0; i < n; i++) {
    const r = isRow ? idx : i, c = isRow ? i : idx;
    if (grid[r * w + c] === UNKNOWN) st.unknownCount--;
    grid[r * w + c] = placement[i];
  }
}

// Seeds for re-propagation after one line was (re)assigned: the line itself
// plus every line crossing it.
function seedsForLine(st, isRow, idx) {
  if (isRow) return { rows: [idx], cols: Array.from({ length: st.w }, (_, i) => i) };
  return { rows: Array.from({ length: st.h }, (_, i) => i), cols: [idx] };
}

// Search: propagate, probe, branch. Returns true when the grid is a full,
// consistent assignment (every line's DP accepts a full line only when its
// runs match the clue exactly, so a full grid after propagation is a
// solution). Probing runs only at the root: a probing round costs one
// propagation per placement of the tightest line, and at depth that cost
// multiplies by the branching factor — measured, it ate the entire budget
// within a few hundred nodes while plain propagate-and-branch nodes are
// ~50x cheaper.
function search(st, seedRows, seedCols, depth = 0) {
  if (!propagate(st, seedRows, seedCols)) return false;
  if (unknownsLeft(st) === 0) return true;
  // Probing rounds at shallow depth: eliminate placements of the tightest
  // line that lead to contradiction, apply whatever the survivors force,
  // repeat.
  for (let round = 0; depth <= 2 && round < 4; round++) {
    const pick = pickLine(st);
    if (pick === null) return true;
    if (pick.contra) return false;
    if (pick.count > PROBE_MAX) break;
    const placements = enumeratePlacements(pick.blocks, pick.known, PROBE_MAX + 1);
    if (placements.length === 0) return false;
    if (placements.length > PROBE_MAX) break; // count was capped low; do not probe a flood
    const n = pick.isRow ? st.w : st.h;
    const seeds = seedsForLine(st, pick.isRow, pick.idx);
    const survivors = [];
    for (const p of placements) {
      const trial = cloneState(st);
      applyMask(trial, pick.isRow, pick.idx, p, n);
      if (propagate(trial, seeds.rows, seeds.cols)) survivors.push(p);
    }
    if (survivors.length === 0) return false;
    if (survivors.length === placements.length) break; // probing taught nothing: branch instead
    // Apply the intersection of the surviving placements.
    let changed = false;
    for (let i = 0; i < n; i++) {
      const r = pick.isRow ? pick.idx : i, c = pick.isRow ? i : pick.idx;
      if (st.grid[r * st.w + c] !== UNKNOWN) continue;
      const v = survivors[0][i];
      let agree = true;
      for (let j = 1; j < survivors.length; j++) if (survivors[j][i] !== v) { agree = false; break; }
      if (agree) { st.grid[r * st.w + c] = v; st.unknownCount--; changed = true; }
    }
    if (!changed) break;
    if (!propagate(st, seeds.rows, seeds.cols)) return false;
    if (unknownsLeft(st) === 0) return true;
  }
  // Branching. On a tight line (few placements) branch on its placements.
  // On a loose line, enumerating placements is a flood and each trial is a
  // whole line to propagate — branch instead on the line's centre-most
  // unknown cell: the trial then seeds propagation with just its row and
  // column, which is an order of magnitude cheaper per node.
  const pick = pickLine(st);
  if (pick === null) return true;
  if (pick.contra) return false;
  const n = pick.isRow ? st.w : st.h;
  if (pick.count <= BRANCH_MAX) {
    const placements = enumeratePlacements(pick.blocks, pick.known, BRANCH_MAX + 1);
    const seeds = seedsForLine(st, pick.isRow, pick.idx);
    for (const p of placements) {
      const trial = cloneState(st);
      applyMask(trial, pick.isRow, pick.idx, p, n);
      if (search(trial, seeds.rows, seeds.cols, depth + 1)) { st.grid.set(trial.grid); st.unknownCount = trial.unknownCount; return true; }
    }
    return false;
  }
  let cell = -1, bestDist = Infinity;
  for (let i = 0; i < n; i++) {
    if (pick.known[i] !== UNKNOWN) continue;
    const d = Math.abs(i - (n - 1) / 2);
    if (d < bestDist) { bestDist = d; cell = i; }
  }
  const r = pick.isRow ? pick.idx : cell, c = pick.isRow ? cell : pick.idx;
  for (const v of [FILLED, EMPTY]) {
    const trial = cloneState(st);
    trial.grid[r * trial.w + c] = v;
    trial.unknownCount--;
    if (search(trial, [r], [c], depth + 1)) { st.grid.set(trial.grid); st.unknownCount = trial.unknownCount; return true; }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Completion guide for one line: per boundary, the set of automaton states
// that can still complete the line through its known cells (a backward
// pass). Used to sample placements consistent with known cells.
// ---------------------------------------------------------------------------

function lineGuide(blocks, known) {
  const n = known.length;
  const { S, onEmpty, onFilled, accept, start } = automatonFor(blocks);
  const Bnd = new Array(n + 1);
  let top = 0n;
  for (let s = 0; s < S; s++) if (accept[s]) top |= 1n << BigInt(s);
  Bnd[n] = top;
  for (let i = n - 1; i >= 0; i--) {
    const kv = known[i];
    const next = Bnd[i + 1];
    let bits = 0n;
    for (let s = 0; s < S; s++) {
      let ok = false;
      if (kv !== FILLED) { const t = onEmpty[s]; if (t >= 0 && ((next >> BigInt(t)) & 1n)) ok = true; }
      if (!ok && kv !== EMPTY) { const t = onFilled[s]; if (t >= 0 && ((next >> BigInt(t)) & 1n)) ok = true; }
      if (ok) bits |= 1n << BigInt(s);
    }
    Bnd[i] = bits;
  }
  return { S, onEmpty, onFilled, accept, start, Bnd, n };
}

// ---------------------------------------------------------------------------
// Line-repair local search — for the loose regime, where exact search
// thrashes: random grids near 50% density whose tightest line still has
// millions of placements, but which have very many solutions. The grid is
// always complete. A line's penalty is 0 exactly when its runs match the
// clue, and grows with the run-length mismatch. Each move takes a worst
// line and replaces it with the valid placement closest to its current
// cells (a min-cost DP over the same automaton), zeroing that line while
// disturbing the crossing lines as little as any valid placement can.
// Stagnation is broken by deterministic perturbations and restarts. All
// variation comes from a fixed-seed LCG (Math.imul arithmetic only), so
// two runs are byte-identical by construction.
// ---------------------------------------------------------------------------

function makeRng(seed) {
  let s = seed | 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return (s >>> 0) / 4294967296;
  };
}

// Penalty of a complete line: 0 iff its filled runs are exactly the clue.
function runPenalty(cells, blocks) {
  let runs = 0, cur = 0, pen = 0;
  const m = blocks.length;
  for (let i = 0; i <= cells.length; i++) {
    if (i < cells.length && cells[i] === FILLED) { cur++; continue; }
    if (cur > 0) {
      if (runs < m) pen += Math.abs(cur - blocks[runs]);
      runs++; cur = 0;
    }
  }
  return pen + 8 * Math.abs(runs - m);
}

// A placement of a line consistent with its known cells, walked along the
// completion guide with rng choices — used to build the starting grid.
function samplePlacement(blocks, known, rng) {
  const guide = lineGuide(blocks, known);
  const n = known.length;
  const out = new Int8Array(n);
  let s = guide.start;
  for (let i = 0; i < n; i++) {
    const opts = [];
    if (known[i] !== FILLED) { const t = guide.onEmpty[s]; if (t >= 0 && ((guide.Bnd[i + 1] >> BigInt(t)) & 1n)) opts.push([t, EMPTY]); }
    if (known[i] !== EMPTY) { const t = guide.onFilled[s]; if (t >= 0 && ((guide.Bnd[i + 1] >> BigInt(t)) & 1n)) opts.push([t, FILLED]); }
    const [t, v] = opts[Math.floor(rng() * opts.length)];
    out[i] = v;
    s = t;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Margin-preserving swap search — for the loose regime, where exact search
// thrashes and whole-line repair is too coarse: random grids near 50%
// density whose tightest line still has millions of placements, but which
// have very many solutions.
//
// Construction: every row starts as a valid placement (so row penalties
// are 0 and row sums are exact), then 2x2 swaps fix the column sums to
// their clue totals. From there the only moves are 2x2 interchanges —
// flip (r1,c1),(r2,c2) one way and (r1,c2),(r2,c1) the other — which
// preserve every row and column sum exactly, so the search walks the
// space of margin-exact grids minimizing the total run penalty. (The set
// of binary matrices with fixed margins is connected under interchanges,
// so a solution is always reachable.) Moves are chosen by sampling
// candidate swaps around a penalized line and taking the best; stagnation
// triggers random kicks and then restarts. Cells already known from
// phase 1 are never touched. All variation comes from a fixed-seed LCG
// (Math.imul arithmetic only), so two runs are byte-identical.
// ---------------------------------------------------------------------------

const SWAP_CANDIDATES = 14; // candidate swaps evaluated per move
const SWAP_STUCK = 250;     // moves without a new best total before a kick
const SWAP_RESTART = 4000;  // moves before a fresh restart

export function repairSearch(w, h, rowClues, colClues, known, repairLimit, trace) {
  const seedBase = (Math.imul(w + 1, 1000003) ^ Math.imul(h + 1, 9176) ^ 0x5bd1) | 0;
  const grid = new Int8Array(w * h);
  const rowPen = new Float64Array(h);
  const colPen = new Float64Array(w);
  const rowTarget = rowClues.map((b) => b.reduce((a, x) => a + x, 0));
  const colTarget = colClues.map((b) => b.reduce((a, x) => a + x, 0));
  let moves = 0;

  const rowCells = (r) => grid.slice(r * w, r * w + w);
  const colCells = (c) => { const out = new Int8Array(h); for (let r = 0; r < h; r++) out[r] = grid[r * w + c]; return out; };
  const totalOf = () => { let t = 0; for (let r = 0; r < h; r++) t += rowPen[r]; for (let c = 0; c < w; c++) t += colPen[c]; return t; };
  const free = (r, c) => known[r * w + c] === UNKNOWN;

  // Build a margin-exact starting grid for one rng stream. Returns false
  // if the column margins cannot be met by swaps on free cells.
  const init = (rng) => {
    for (let r = 0; r < h; r++) {
      const placement = samplePlacement(rowClues[r], known.slice(r * w, r * w + w), rng);
      for (let c = 0; c < w; c++) grid[r * w + c] = placement[c];
    }
    const colSum = new Array(w).fill(0);
    for (let c = 0; c < w; c++) for (let r = 0; r < h; r++) colSum[c] += grid[r * w + c] === FILLED ? 1 : 0;
    // Fix column margins: move a filled cell from an over-full column to
    // an under-full one within a single row (row sums unchanged).
    for (let guard = 0; guard < 100000; guard++) {
      let over = -1, under = -1;
      for (let c = 0; c < w; c++) { if (colSum[c] > colTarget[c]) over = c; if (colSum[c] < colTarget[c]) under = c; }
      if (over < 0 && under < 0) break;
      if (over < 0 || under < 0) return false;
      let done = false;
      const startRow = Math.floor(rng() * h);
      for (let k = 0; k < h && !done; k++) {
        const r = (startRow + k) % h;
        if (grid[r * w + over] === FILLED && grid[r * w + under] === EMPTY && free(r, over) && free(r, under)) {
          grid[r * w + over] = EMPTY; grid[r * w + under] = FILLED;
          colSum[over]--; colSum[under]++;
          done = true;
        }
      }
      if (!done) return false;
    }
    for (let r = 0; r < h; r++) rowPen[r] = runPenalty(rowCells(r), rowClues[r]);
    for (let c = 0; c < w; c++) colPen[c] = runPenalty(colCells(c), colClues[c]);
    return true;
  };

  // Penalty of one line as it would look after flipping the given cells
  // (flat grid indices) — evaluated on a scratch copy.
  const scratchRow = new Int8Array(Math.max(w, h));
  const penAfter = (isRow, idx, flips) => {
    const n = isRow ? w : h;
    for (let i = 0; i < n; i++) scratchRow[i] = isRow ? grid[idx * w + i] : grid[i * w + idx];
    for (const f of flips) {
      const r = Math.floor(f / w), c = f % w;
      if (isRow ? r === idx : c === idx) {
        const i = isRow ? c : r;
        scratchRow[i] = scratchRow[i] === FILLED ? EMPTY : FILLED;
      }
    }
    return runPenalty(scratchRow.slice(0, n), isRow ? rowClues[idx] : colClues[idx]);
  };

  let rng = makeRng(seedBase + 7919);
  if (!init(rng)) return { grid: known.slice(), solved: false, repairs: 0 };
  let total = totalOf();
  let best = total;
  let sinceBest = 0;
  let restarts = 0;

  while (moves < repairLimit && total > 0) {
    // Anchor on a penalized line, chosen with probability ~ its penalty.
    let pick = rng() * total;
    let anchorIsRow = true, anchor = 0;
    let acc = 0, found = false;
    for (let r = 0; r < h && !found; r++) { acc += rowPen[r]; if (acc > pick) { anchorIsRow = true; anchor = r; found = true; } }
    for (let c = 0; c < w && !found; c++) { acc += colPen[c]; if (acc > pick) { anchorIsRow = false; anchor = c; found = true; } }
    if (!found) { anchorIsRow = true; anchor = 0; }

    // Sample candidate 2x2 swaps touching the anchor line; keep the best.
    let bestDelta = Infinity, bestSwap = null;
    for (let t = 0; t < SWAP_CANDIDATES; t++) {
      let r1, r2, c1, c2;
      if (anchorIsRow) { r1 = anchor; r2 = Math.floor(rng() * h); c1 = Math.floor(rng() * w); c2 = Math.floor(rng() * w); }
      else { c1 = anchor; c2 = Math.floor(rng() * w); r1 = Math.floor(rng() * h); r2 = Math.floor(rng() * h); }
      if (r1 === r2 || c1 === c2) continue;
      const a = grid[r1 * w + c1], b = grid[r1 * w + c2], d = grid[r2 * w + c1], e = grid[r2 * w + c2];
      if (!(a === e && b === d && a !== b)) continue; // not an interchange pattern
      if (!(free(r1, c1) && free(r1, c2) && free(r2, c1) && free(r2, c2))) continue;
      const flips = [r1 * w + c1, r1 * w + c2, r2 * w + c1, r2 * w + c2];
      const delta = penAfter(true, r1, flips) + penAfter(true, r2, flips) + penAfter(false, c1, flips) + penAfter(false, c2, flips)
        - rowPen[r1] - rowPen[r2] - colPen[c1] - colPen[c2];
      if (delta < bestDelta) { bestDelta = delta; bestSwap = { r1, r2, c1, c2, flips }; }
    }
    if (bestSwap && bestDelta <= 0) {
      const { r1, r2, c1, c2, flips } = bestSwap;
      for (const f of flips) grid[f] = grid[f] === FILLED ? EMPTY : FILLED;
      rowPen[r1] = penAfter(true, r1, []); rowPen[r2] = penAfter(true, r2, []);
      colPen[c1] = penAfter(false, c1, []); colPen[c2] = penAfter(false, c2, []);
      total += bestDelta;
    } else {
      // No improving swap sampled: kick — one random interchange anywhere.
      for (let t = 0; t < 40; t++) {
        const r1 = Math.floor(rng() * h), r2 = Math.floor(rng() * h), c1 = Math.floor(rng() * w), c2 = Math.floor(rng() * w);
        if (r1 === r2 || c1 === c2) continue;
        const a = grid[r1 * w + c1], b = grid[r1 * w + c2], d = grid[r2 * w + c1], e = grid[r2 * w + c2];
        if (!(a === e && b === d && a !== b)) continue;
        if (!(free(r1, c1) && free(r1, c2) && free(r2, c1) && free(r2, c2))) continue;
        const flips = [r1 * w + c1, r1 * w + c2, r2 * w + c1, r2 * w + c2];
        const delta = penAfter(true, r1, flips) + penAfter(true, r2, flips) + penAfter(false, c1, flips) + penAfter(false, c2, flips)
          - rowPen[r1] - rowPen[r2] - colPen[c1] - colPen[c2];
        for (const f of flips) grid[f] = grid[f] === FILLED ? EMPTY : FILLED;
        rowPen[r1] = penAfter(true, r1, []); rowPen[r2] = penAfter(true, r2, []);
        colPen[c1] = penAfter(false, c1, []); colPen[c2] = penAfter(false, c2, []);
        total += delta;
        break;
      }
    }
    moves++;
    if (trace && moves % 100 === 0) trace.push(total);
    if (total < best) { best = total; sinceBest = 0; } else sinceBest++;
    if (sinceBest >= SWAP_STUCK) sinceBest = 0; // kicks already fire on any non-improving move
    if (moves % SWAP_RESTART === 0 && total > 0 && moves < repairLimit) {
      restarts++;
      rng = makeRng(seedBase + Math.imul(restarts + 1, 7919));
      if (!init(rng)) break;
      total = totalOf();
      best = total;
    }
  }
  // Verify from scratch before claiming a solution — the incremental
  // penalties are a guide, not the proof.
  let solved = true;
  for (let r = 0; r < h && solved; r++) if (runPenalty(rowCells(r), rowClues[r]) !== 0) solved = false;
  for (let c = 0; c < w && solved; c++) if (runPenalty(colCells(c), colClues[c]) !== 0) solved = false;
  return { grid, solved, repairs: moves };
}

// Solve one puzzle. stepLimit bounds the total line analyses across the
// whole search; on exhaustion the best grid reached is still returned with
// its unknowns left as UNKNOWN (the caller renders them as empty cells, so
// the instance is always answered with a well-formed grid).
export function solvePuzzle(w, h, rowClues, colClues, stepLimit, repairLimit = 4000) {
  const work = { steps: 0, limit: stepLimit };
  const st = makeState(w, h, rowClues, colClues, work);
  let solved = false;
  try {
    solved = search(st);
  } catch (e) {
    if (!(e instanceof BudgetOut)) throw e;
    solved = false; // st.grid keeps whatever propagation had established
  }
  let repairs = 0;
  if (!solved) {
    // Phase 2: line-repair local search, seeded from the sound partial
    // assignment phase 1 reached.
    const res = repairSearch(w, h, rowClues, colClues, st.grid, repairLimit);
    repairs = res.repairs;
    if (res.solved) { st.grid.set(res.grid); solved = true; }
  }
  return { grid: st.grid, solved, steps: work.steps, repairs };
}
