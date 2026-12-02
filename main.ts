// Nonogram solver entry — file I/O shell around solver.ts.
//
// Reads every puzzle in the input directory, solves the smaller ones first
// (they are cheap and bank their points early), and always writes a
// well-formed solution grid for every puzzle: a puzzle whose search budget
// runs out is answered with its propagated cells and the rest empty, which
// scores 0 for that instance but keeps the entry "passed".
//
// Budgets are work counts from solver.ts, never wall time, so runs are
// deterministic: a per-puzzle cap by area, drawn from one set-wide pool of
// line analyses — the small puzzles spend almost nothing, the mediums get
// the depth that solved them in testing, and the big ones share what is
// left instead of each burning a full cap.
//
// Local run on the kit practice set:
//   MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { solvePuzzle, FILLED } from './solver.ts';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Set-wide pool of phase-1 line analyses (see solver.ts), spent in solve
// order. Sized so the whole set stays far inside the 60 s wall on a
// several-times-slower grader: in local testing the pool's worst case is
// ~14 s, and solved puzzles stop spending the moment they finish.
const STEP_POOL = 460000;

// Per-puzzle caps by area: the small band solves in a few hundred steps,
// the medium band is where deep search paid off (a 49x40 practice puzzle
// solved at ~161k), the big band gets a bounded share.
function stepCapFor(w, h) {
  const cells = w * h;
  if (cells <= 900) return 40000;
  if (cells <= 2600) return 210000;
  return 6000;
}

// Lottery-ticket budget for the phase-2 swap search on puzzles phase 1
// leaves unsolved: small, bounded, and it can only add points. Only the
// small/medium bands get it — on the big band its measured hit rate was
// zero and even its setup cost is real time.
function repairLimitFor(w, h) {
  return w * h <= 2600 ? 600 : 0;
}

function parseClue(line) {
  const t = line.trim();
  if (t === '' || t === '0') return [];
  return t.split(/\s+/).map(Number);
}

function parsePuzzle(text) {
  const lines = text.split('\n');
  const [w, h] = lines[0].trim().split(/\s+/).map(Number);
  const rowClues = [];
  for (let r = 0; r < h; r++) rowClues.push(parseClue(lines[1 + r] ?? '0'));
  const colClues = [];
  for (let c = 0; c < w; c++) colClues.push(parseClue(lines[1 + h + c] ?? '0'));
  return { w, h, rowClues, colClues };
}

const jobs = [];
for (const id of readdirSync(INPUT_DIR).sort()) {
  const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
  jobs.push({ id, ...parsePuzzle(text) });
}
// Smaller puzzles first; id order breaks ties so the sequence is fixed.
jobs.sort((a, b) => a.w * a.h - b.w * b.h || (a.id < b.id ? -1 : 1));

let pool = STEP_POOL;
for (const job of jobs) {
  const limit = Math.max(1000, Math.min(stepCapFor(job.w, job.h), pool));
  const { grid, steps } = solvePuzzle(job.w, job.h, job.rowClues, job.colClues, limit, repairLimitFor(job.w, job.h));
  pool -= steps;
  const rows = [];
  for (let r = 0; r < job.h; r++) {
    let row = '';
    for (let c = 0; c < job.w; c++) row += grid[r * job.w + c] === FILLED ? '#' : '.';
    rows.push(row);
  }
  mkdirSync(join(OUTPUT_DIR, job.id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, job.id, 'solution.txt'), rows.join('\n') + '\n');
}
