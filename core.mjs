import {scryptSync, randomBytes, timingSafeEqual, createHash} from 'node:crypto';

export const hashToken = token => createHash('sha256').update(token).digest('hex');
export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}
export function checkPassword(password, encoded) {
  const [salt, value] = encoded.split(':');
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(value, 'hex');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

// ---------------------------------------------------------------- the game
// The game is titled "Peripheral Threshold: Logic Grid". Change it here (and in index.html) if it is renamed.
export const GAME = {name: 'Peripheral Threshold', sub: 'Logic Grid'};
export const PUZZLES = 100;
// Tiers (Foundation 1-35, Advanced 36-70, Elite 71-100). `seconds` is the
// active-time target used only for the 10% time score; it never ends or blocks a puzzle.
export const TIERS = [
  {id: 1, name: 'Foundation', letter: 'F', from: 1, to: 35, seconds: 240},
  {id: 2, name: 'Advanced', letter: 'A', from: 36, to: 70, seconds: 420},
  {id: 3, name: 'Elite', letter: 'E', from: 71, to: 100, seconds: 600}
];
export const tierOf = n => TIERS.find(t => n >= t.from && n <= t.to);
export const pad = n => String(n).padStart(3, '0');
// Short puzzle code: tier letter and the number inside the tier (F01 ... F35, A01 ... A35, E01 ... E30).
export const codeOf = n => { const t = tierOf(n); return `${t.letter}${String(n - t.from + 1).padStart(2, '0')}`; };
export const TARGET_LIMITS = {min: 60, max: 3600};
export const HINTS_PER_PUZZLE = 3;
export const NOTES_MAX = 2000;
// Failed sign-ins allowed in ten minutes: per student ID from one address, and per address in total.
export const LOGIN_LIMITS = {perId: 10, perAddress: 300};
// Time the server accepts between two heartbeats from the browser (it sends one every 5 s). Anything longer is time away.
export const TICK_CAP_MS = 12000;
// Most grid actions one attempt may record (stops a script from filling the database).
export const MAX_COMMITS = 2000;
// Attempts at this puzzle bank are stored under puzzle number + BANK_OFFSET, so attempts at the earlier bank (stored as 1-100)
// stay in the database but never show up or block anything. The next bank would use 200.
export const BANK_OFFSET = 100;

// What the browser may know about a puzzle: its text, categories, slots and clue wording, never the solution.
export const publicPuzzle = (p, targetSeconds) => ({id: p.id, code: codeOf(p.id), ref: p.ref, title: p.title, tier: p.tier, size: p.size, slots: p.slots,
  categories: p.categories, scenario: p.scenario, rules: p.rules, clues: p.clues.map(c => ({kind: c.kind, text: c.text})), targetSeconds: targetSeconds ?? p.targetSeconds});

// Puzzles covered by a reset or a time setting: the full game, a tier, or one puzzle.
export function puzzleRange(what, number) {
  if (what === 'game' || what === 'all') return [1, PUZZLES];
  if (what === 'tier') { const t = TIERS.find(x => x.id === number); return t ? [t.from, t.to] : null; }
  if (what === 'puzzle' && Number.isInteger(number) && number >= 1 && number <= PUZZLES) return [number, number];
  return null;
}
// The target a student gets for a puzzle when it starts: null means the tier default. A student's own setting beats
// their class's, which beats one for everyone; within a group the newest setting covering the puzzle wins.
export function secondsFor(settings, user, puzzleId, now) {
  const rank = {student: 0, class: 1, all: 2};
  const applies = s => s.startsAt <= now && (s.endsAt == null || s.endsAt > now) && puzzleId >= s.from && puzzleId <= s.to &&
    (s.who === 'all' || s.who === 'class' && user.class != null && s.whoId === user.class || s.who === 'student' && s.whoId === user.id);
  const best = settings.filter(applies).sort((a, b) => rank[a.who] - rank[b.who] || b.at - a.at || b.id - a.id)[0];
  return best ? best.seconds : null;
}

// ---------------------------------------------------------------- the grids
// One grid per category: rows are its items, columns the ordered slots. Marks are {"c:i:s": 'match' | 'eliminate'} and are a
// draft only: nothing is judged or scored until the student submits.
export const markKey = (c, i, s) => `${c}:${i}:${s}`;
export const validCell = (p, c, i, s) => [c, i, s].every(Number.isInteger) && c >= 0 && c < p.categories.length && i >= 0 && i < p.size && s >= 0 && s < p.size;
// Submission check (input validation only, it never says whether a placement is right): every item has exactly one match and,
// within a category, no two items share a slot. Returns null when the grids can be submitted, otherwise what is missing.
export function submissionProblem(p, marks) {
  for (let c = 0; c < p.categories.length; c++) {
    const cat = p.categories[c], used = new Map();
    for (let i = 0; i < p.size; i++) {
      const at = p.slots.map((_, s) => s).filter(s => marks[markKey(c, i, s)] === 'match');
      if (at.length !== 1) return `${cat.values[i]} (${cat.name}) needs exactly one match${at.length ? `; it has ${at.length}` : ''}.`;
      if (used.has(at[0])) return `${cat.values[used.get(at[0])]} and ${cat.values[i]} (${cat.name}) are both in ${p.slots[at[0]]}. Each ${cat.name.toLowerCase()} takes a different slot.`;
      used.set(at[0], i);
    }
  }
  return null;
}
// The placements a submission makes: {"c:i": slot}. Correct = placements that equal the solution.
export const placements = (p, marks) => Object.fromEntries(p.categories.flatMap((cat, c) => cat.values.map((_, i) =>
  [`${c}:${i}`, p.slots.findIndex((_, s) => marks[markKey(c, i, s)] === 'match')])));
export function judge(p, marks) {
  const at = placements(p, marks), keys = Object.keys(p.solution);
  const correct = keys.filter(k => at[k] === p.solution[k]).length;
  return {correct, placements: keys.length};
}

// ---------------------------------------------------------------- scoring
// accuracy = correct final placements / all required placements; time score = 100 within the target, then target / active
// time; score = 90% accuracy + 10% time score, rounded. Every complete submission is graded once, right or wrong.
export const letter = s => s >= 90 ? 'A' : s >= 80 ? 'B' : s >= 70 ? 'C' : s >= 60 ? 'D' : 'F';
export function score({correct, placements, activeMs, targetSeconds}) {
  const activeSeconds = Math.max(0, activeMs / 1000);
  const accuracy = placements ? Math.round(100 * correct / placements) : 0;
  const time = Math.round(Math.min(100, 100 * targetSeconds / Math.max(targetSeconds, activeSeconds)));
  const value = Math.round(.9 * accuracy + .1 * time);
  return {score: value, letter: letter(value), accuracy, timeScore: time, correct, incorrect: placements - correct, placements,
    activeSeconds: Math.round(activeSeconds), targetSeconds};
}
export const FINISHED = ['complete'];
export function summarize(attempts) {
  const done = attempts.filter(a => FINISHED.includes(a.status));
  const total = done.reduce((s, a) => s + a.result.score, 0);
  return {finished: done.length, totalScore: total, mean: done.length ? Math.round(total / done.length * 10) / 10 : null,
    activeSeconds: attempts.reduce((s, a) => s + Math.round((a.activeMs || 0) / 1000), 0)};
}

// ---------------------------------------------------------------- active time
// The server owns the clock. The browser sends a heartbeat every 5 s while the puzzle is on screen and focused; the server
// adds the time since the previous heartbeat (at most TICK_CAP_MS) only if the last heartbeat said the student was active.
export function accrue(a, now) {
  if (!a.running) return {activeMs: a.activeMs, lastAt: now};
  return {activeMs: a.activeMs + Math.min(TICK_CAP_MS, Math.max(0, now - a.lastAt)), lastAt: now};
}

// ---------------------------------------------------------------- clues
// Whether clue c holds for an assignment {"c:i": slot}; a clue with an unassigned item holds (not decided yet).
export function holds(c, A) {
  const v = c.vars.map(x => A[x]); if (v.some(x => x == null)) return true;
  const k = c.kind, val = c.value;
  switch (k) {
    case 'is': return v[0] === val;
    case 'not': return v[0] !== val;
    case 'either': return val.includes(v[0]);
    case 'before': return v[0] < v[1];
    case 'next': return v[1] === v[0] + 1;
    case 'adjacent': return Math.abs(v[0] - v[1]) === 1;
    case 'same': return v[0] === v[1];
    case 'gap': return Math.abs(v[0] - v[1]) === val;
    case 'between': return Math.min(v[0], v[2]) < v[1] && v[1] < Math.max(v[0], v[2]);
    case 'xor': return (v[0] === val[0]) !== (v[1] === val[1]);
    case 'iff': return (v[0] === val[0]) === (v[1] === val[1]);
    case 'if': return v[0] !== val[0] || v[1] === val[1];
    default: throw new Error('Unknown clue kind ' + k);
  }
}
// Number of solutions (stops at `cap`): backtracking over items, one slot per item, slots unique within a category.
export function countSolutions(p, cap = 2) {
  const V = p.categories.flatMap((cat, c) => cat.values.map((_, i) => `${c}:${i}`)), by = Object.fromEntries(V.map(x => [x, p.clues.filter(c => c.vars.includes(x))]));
  const A = {}, used = new Set(); let n = 0;
  (function go(k) {
    if (n >= cap) return; if (k === V.length) { n++; return; }
    const x = V[k], cat = x.split(':')[0];
    for (let s = 0; s < p.size; s++) {
      if (used.has(cat + '/' + s)) continue;
      A[x] = s; used.add(cat + '/' + s);
      if (by[x].every(c => holds(c, A))) go(k + 1);
      delete A[x]; used.delete(cat + '/' + s);
    }
  })(0);
  return n;
}
// The slots each item can still take using the clues alone (repeated support checks plus one-slot-per-item reasoning).
// Never asks for the solution: it is what a careful student could work out.
export function domains(p) {
  const V = p.categories.flatMap((cat, c) => cat.values.map((_, i) => `${c}:${i}`));
  const D = Object.fromEntries(V.map(x => [x, new Set(p.slots.map((_, s) => s))]));
  const supported = (c, x, s) => {
    const others = c.vars.filter(y => y !== x), A = {[x]: s};
    const walk = k => { if (k === others.length) return holds(c, A); const y = others[k];
      for (const t of D[y]) { if (y.split(':')[0] === x.split(':')[0] && t === s) continue; A[y] = t; if (walk(k + 1)) return true; } delete A[y]; return false; };
    return walk(0);
  };
  for (let again = true, guard = 0; again && guard < 200; guard++) {
    again = false;
    for (const c of p.clues) for (const x of c.vars) for (const s of [...D[x]]) if (!supported(c, x, s)) { D[x].delete(s); again = true; }
    for (let c = 0; c < p.categories.length; c++) {
      const items = p.categories[c].values.map((_, i) => `${c}:${i}`);
      for (const x of items) if (D[x].size === 1) { const s = [...D[x]][0]; for (const y of items) if (y !== x && D[y].delete(s)) again = true; }
      for (let s = 0; s < p.size; s++) { const can = items.filter(x => D[x].has(s)); if (can.length === 1 && D[can[0]].size > 1) { D[can[0]] = new Set([s]); again = true; } }
    }
  }
  return D;
}

// ---------------------------------------------------------------- AIA hints (staged, never the full answer)
// 1: a strategy for this puzzle's kind of evidence. 2: one clue to re-read, chosen where the draft still needs it.
// 3: the slots still possible for one item, worked out from the clues alone. The server picks the stage in order.
const nameOf = (p, x) => { const [c, i] = x.split(':').map(Number); return p.categories[c].values[i]; };
const STRATEGY = {
  is: 'Start with clues that place an item in a named slot, then use "not" clues to rule cells out.',
  not: 'Use the "not" clues to cross cells out first. A row with one cell left is settled.',
  either: 'An "either … or" clue leaves two slots. Cross out every other slot in that row first.',
  before: 'An "earlier than" clue rules out the last slot for the earlier item and the first slot for the later one.',
  next: 'An "immediately after" clue pairs two neighbouring slots: the later item can never be in Slot 1.',
  adjacent: 'Neighbouring slots can be in either order. List the pairs of slots that are possible and test each one.',
  same: '"Share the same slot" links two grids: whatever you learn about one item applies to the other.',
  gap: 'An exact gap fixes the distance between two items. Write down the slot pairs that are that far apart.',
  between: '"Strictly between" means the middle item can never be in the first or last slot.',
  xor: '"Exactly one statement is true": try each statement as the true one and see which leads to a contradiction.',
  iff: '"If and only if" means both statements are true together or false together. Settle one side and the other follows.',
  if: 'An "if … then" clue only acts when its first part is true. Find out whether the trigger can happen before using it.'
};
export function hintFor(p, level, marks) {
  const placed = placements(p, marks);
  if (level === 1) {
    const kinds = [...new Set(p.clues.map(c => c.kind))], lead = ['if', 'iff', 'xor', 'same', 'between', 'gap'].find(k => kinds.includes(k)) || p.mechanic || kinds[0];
    return {level, title: 'Analysis hint', text: STRATEGY[lead] || STRATEGY.not};
  }
  // an item the draft has not placed correctly yet (the hint never says which, only which clue to re-read)
  const needs = Object.keys(p.solution).filter(k => placed[k] !== p.solution[k]);
  if (level === 2) {
    const order = p.clues.map((c, k) => ({c, k})).sort((a, b) => (b.c.vars.filter(x => needs.includes(x)).length - a.c.vars.filter(x => needs.includes(x)).length) || a.k - b.k);
    const pick = order[0];
    return {level, title: 'Evidence hint', clue: pick.k + 1, text: `Re-read clue ${pick.k + 1}: "${pick.c.text}" Mark what it settles in your grids, then cross out what it rules out.`};
  }
  const D = domains(p), open = needs.map(x => ({x, free: [...D[x]]})).filter(o => o.free.length).sort((a, b) => (a.free.length < 2) - (b.free.length < 2) || a.free.length - b.free.length || a.x.localeCompare(b.x));
  const o = open[0];
  if (!o) return {level, title: 'Critical hint', text: 'Every item has a place in your draft. Check each clue against your grids once more, then submit.'};
  const slots = o.free.map(s => p.slots[s]);
  return {level, title: 'Critical hint', text: `Using only the clues, ${nameOf(p, o.x)} can be in ${slots.length === 1 ? slots[0] + ' and nowhere else' : slots.slice(0, -1).join(', ') + ' or ' + slots.at(-1)}. Check it against the other items.`};
}
