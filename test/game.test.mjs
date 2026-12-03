import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import http from 'node:http';
import {createGameServer, createGameHandler} from '../server.mjs';
import {openStore} from '../store.mjs';
import {pgRepository, ensureSchema} from '../pg-store.mjs';
import {hashPassword, score, submissionProblem, judge, holds, countSolutions, domains, hintFor, secondsFor, puzzleRange, codeOf, publicPuzzle, TIERS, PUZZLES, TICK_CAP_MS} from '../core.mjs';

const puzzles = JSON.parse(readFileSync(new URL('../private/puzzles.json', import.meta.url)));
const password = 'test-password-for-fixture-only';
const pglite = await import('@electric-sql/pglite').catch(() => null);
// the right matches for puzzle p as marks {"c:i:s": 'match'}; `swap` exchanges the first two items of category 0 (two wrong placements)
const rightMarks = (p, swap = false) => { const sol = {...p.solution};
  if (swap) [sol['0:0'], sol['0:1']] = [sol['0:1'], sol['0:0']];
  return Object.fromEntries(Object.entries(sol).map(([k, s]) => [`${k}:${s}`, 'match'])); };
const cells = marks => Object.keys(marks).map(k => { const [cat, item, slot] = k.split(':').map(Number); return {cat, item, slot}; });

async function fixture(kind = 'file', seed = []) {
  const accounts = [['s1', 'student', 'Alpha'], ['s2', 'student', 'Beta'], ['s3', 'student', 'Alpha'], ['t1', 'teacher']]
    .map(([id, role, cls]) => ({id, name: id, role, passwordHash: hashPassword(password), ...cls && {class: cls}}));
  let dir, pg, repo, time = 1800000000000, server, base;
  if (kind === 'file') { dir = mkdtempSync(join(tmpdir(), 'pt-test-')); const store = openStore(dir); for (const u of accounts) store.db.users[u.id] = u;
    for (const a of seed) store.db.attempts[`${a.user}:${a.puzzleId}`] = {...a, version: 1}; store.save(); }
  else { pg = new pglite.PGlite(); const query = async (text, params) => (await pg.query(text, params)).rows; await ensureSchema(query);
    repo = pgRepository(query); for (const u of accounts) await repo.addUser(u); for (const a of seed) await repo.start(a); }
  server = kind === 'file' ? createGameServer({dataDir: dir, clock: () => time}) : http.createServer(createGameHandler({repo, clock: () => time}));
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, body, cookie = '', origin = base) => {
    const r = await fetch(base + '/api/' + path, {method: body === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json', Origin: origin, Cookie: cookie}, body: body === undefined ? undefined : JSON.stringify(body)});
    return {status: r.status, value: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0]};
  };
  const login = async id => { const r = await request('login', {studentId: id, password}); assert.equal(r.status, 200); return r.cookie; };
  // Helpers for playing puzzle n as a student.
  const start = async (c, n) => (await request(`puzzles/${n}/start`, {}, c)).value.attempt;
  const act = (c, n, what, a, body = {}) => request(`puzzles/${n}/${what}`, {attemptId: a.id, ...body}, c);
  const matchAll = async (c, n, a, swap = false) => { let v; for (const x of cells(rightMarks(puzzles[n - 1], swap))) v = await act(c, n, 'commit', a, {...x, mark: 'match'}); return v; };
  const solve = async (c, n, {tickMs = 0} = {}) => {
    const a = await start(c, n); if (tickMs) { await act(c, n, 'tick', a, {running: true}); time += tickMs; }
    await matchAll(c, n, a); const r = await act(c, n, 'submit', a); return {a, r};
  };
  return {request, login, start, act, matchAll, solve, advance: ms => time += ms, close: async () => { await new Promise(r => server.close(r)); if (dir) rmSync(dir, {recursive: true, force: true}); else await pg.close(); }};
}

test('100 puzzles in three tiers, each with exactly one solution', () => {
  assert.equal(puzzles.length, PUZZLES);
  assert.deepEqual(TIERS.map(t => [t.name, t.from, t.to]), [['Foundation', 1, 35], ['Advanced', 36, 70], ['Elite', 71, 100]]);
  const cats = {Foundation: 1, Advanced: 2, Elite: 3};
  for (const p of puzzles) {
    assert.equal(p.tier, TIERS.find(t => p.id >= t.from && p.id <= t.to).name);
    assert.equal(p.categories.length, cats[p.tier], `${p.id}: categories`);
    assert.ok(p.clues.every(c => holds(c, p.solution)), `${p.id}: the solution breaks a clue`);
    assert.equal(countSolutions(p), 1, `puzzle ${p.id} is not uniquely solvable`);   // search over every assignment
  }
  assert.equal(new Set(puzzles.map(p => p.title)).size, 100);
  assert.equal(codeOf(1), 'F01'); assert.equal(codeOf(36), 'A01'); assert.equal(codeOf(100), 'E30');
  assert.ok(!JSON.stringify(publicPuzzle(puzzles[90])).match(/solution|"vars"|"value"/));
});

test('scoring: 90% accuracy of final placements + 10% time against the target', () => {
  assert.equal(score({correct: 3, placements: 3, activeMs: 100000, targetSeconds: 240}).score, 100);
  // Example: accuracy 100 and time score 50 give 95 (an A).
  const half = score({correct: 5, placements: 5, activeMs: 480000, targetSeconds: 240});
  assert.equal(half.timeScore, 50); assert.equal(half.score, 95); assert.equal(half.letter, 'A');
  assert.equal(score({correct: 4, placements: 5, activeMs: 0, targetSeconds: 240}).score, 82);   // 90*0.8 + 10
  assert.equal(score({correct: 6, placements: 10, activeMs: 0, targetSeconds: 240}).letter, 'D');   // 54 + 10 = 64
  assert.equal(score({correct: 0, placements: 4, activeMs: 9e9, targetSeconds: 240}).letter, 'F');
});

test('submission check: one match per item, one item per slot in every category; correctness is judged only by judge()', () => {
  for (const p of [puzzles[0], puzzles[40], puzzles[90]]) {
    const total = p.size * p.categories.length;
    assert.match(submissionProblem(p, {}), /needs exactly one match/);
    const right = rightMarks(p);
    assert.equal(submissionProblem(p, right), null);
    assert.deepEqual(judge(p, right), {correct: total, placements: total});
    assert.equal(submissionProblem(p, {...right, '0:0:0': 'eliminate', '0:0:1': 'eliminate'}) === null, p.solution['0:0'] > 1);   // eliminations are drafting aids
    const swapped = rightMarks(p, true);
    assert.equal(submissionProblem(p, swapped), null);   // complete and valid, just wrong: it can be submitted
    assert.deepEqual(judge(p, swapped), {correct: total - 2, placements: total});
    const twice = {...right, [`0:1:${p.solution['0:0']}`]: 'match'}; delete twice[`0:1:${p.solution['0:1']}`];
    assert.match(submissionProblem(p, twice), /both in/);
  }
});

test('AIA hints: staged, and never more than the clues allow', () => {
  for (const p of puzzles) {
    const [h1, h2, h3] = [1, 2, 3].map(l => hintFor(p, l, {}));
    assert.deepEqual([h1.level, h2.level, h3.level], [1, 2, 3]);
    assert.ok(h2.text.includes(p.clues[h2.clue - 1].text));
    // The slots hint 3 offers are worked out from the clues alone, so the true slot is always among them.
    const D = domains(p); for (const [k, s] of Object.entries(p.solution)) assert.ok(D[k].has(s), `${p.id} ${k}`);
    assert.ok(!/Slot \d.*Slot \d.*Slot \d.*Slot \d.*Slot \d.*Slot \d/.test(h3.text) || p.size === 6);
  }
  // With the whole draft right, the last hint says so instead of naming an item.
  assert.match(hintFor(puzzles[70], 3, rightMarks(puzzles[70])).text, /Every item has a place/);
});

test('time targets: student over class over everyone, then the newest', () => {
  const s = (id, who, whoId, from, to, seconds, at = id) => ({id, at, who, whoId, from, to, seconds, startsAt: 0, endsAt: null});
  const user = {id: 's1', class: 'Alpha'};
  const list = [s(1, 'all', null, 1, 100, 500), s(2, 'class', 'Alpha', 1, 35, 700), s(3, 'all', null, 5, 5, 200), s(4, 'student', 's1', 1, 100, 999)];
  assert.equal(secondsFor(list.slice(0, 1), user, 5, 1), 500);
  assert.equal(secondsFor(list.slice(0, 3), user, 5, 1), 700);
  assert.equal(secondsFor(list.slice(0, 3), {id: 's2', class: 'Beta'}, 5, 1), 200);
  assert.equal(secondsFor(list, user, 5, 1), 999);
  assert.deepEqual(puzzleRange('tier', 2), [36, 70]); assert.equal(puzzleRange('tier', 9), null);
});

for (const kind of ['file', 'postgres']) {
  const skip = kind === 'postgres' && !pglite && 'run npm install to test Postgres storage';

  test(`${kind}: the browser never sees a solution, or whether a mark is right`, {skip}, async () => {
    const f = await fixture(kind); try {
      const c = await f.login('s1'), p = puzzles[0];
      const bad = v => /solution|claims/i.test(JSON.stringify(v));
      assert.ok(!bad((await f.request('me', undefined, c)).value));
      const a = await f.start(c, 1);
      assert.ok(!bad(await f.request('puzzles/1', undefined, c)));
      const right = p.solution['0:0'], wrong = (right + 1) % p.size;
      const v1 = (await f.act(c, 1, 'commit', a, {cat: 0, item: 0, slot: wrong, mark: 'match'})).value, v2 = (await f.act(c, 1, 'commit', a, {cat: 0, item: 0, slot: right, mark: 'match'})).value;
      assert.ok(!bad(v1) && !bad(v2));
      assert.deepEqual(Object.keys(v1.attempt.marks), [`0:0:${wrong}`]);
      assert.equal(v1.attempt.status, 'active');
    } finally { await f.close(); }
  });

  test(`${kind}: puzzles unlock in order; a complete grid is graded once and locked`, {skip}, async () => {
    const f = await fixture(kind); try {
      const c = await f.login('s1');
      assert.equal((await f.request('puzzles/2/start', {}, c)).status, 409);
      const {a, r} = await f.solve(c, 1);
      assert.equal(r.value.solved, true); assert.equal(r.value.attempt.status, 'complete');
      assert.equal(r.value.attempt.result.accuracy, 100); assert.equal(r.value.attempt.result.letter, 'A');
      // Starting again returns the same finished attempt; further changes do nothing.
      assert.equal((await f.start(c, 1)).id, a.id);
      await f.act(c, 1, 'commit', a, {cat: 0, item: 0, slot: 0, mark: 'eliminate'});
      assert.equal((await f.act(c, 1, 'submit', a)).value.attempt.result.score, r.value.attempt.result.score);
      const after = (await f.request('puzzles/1', undefined, c)).value.attempt;
      assert.equal(after.status, 'complete'); assert.equal(after.result.score, r.value.attempt.result.score); assert.deepEqual(after.marks, r.value.attempt.marks);
      const me = (await f.request('me', undefined, c)).value;
      assert.deepEqual(me.puzzles.slice(0, 3).map(p => p.status), ['complete', 'available', 'locked']);
      assert.equal(me.summary.finished, 1);
    } finally { await f.close(); }
  });

  test(`${kind}: an incomplete grid is refused with what is missing; a wrong complete grid is graded and unlocks the next`, {skip}, async () => {
    const f = await fixture(kind); try {
      const c = await f.login('s1'), p = puzzles[0], a = await f.start(c, 1);
      const early = (await f.act(c, 1, 'submit', a)).value;
      assert.equal(early.solved, false); assert.equal(early.attempt.status, 'active'); assert.equal(early.attempt.submitTries, 1);
      assert.match(early.problem, /needs exactly one match/); assert.ok(!/correct|wrong/i.test(early.problem));
      // drafting is free: wrong marks made and cleared before submitting cost nothing
      for (let k = 0; k < 3; k++) { await f.act(c, 1, 'commit', a, {cat: 0, item: 0, slot: (p.solution['0:0'] + 1) % 3, mark: 'match'}); await f.act(c, 1, 'clear', a, {cat: 0, item: 0, slot: (p.solution['0:0'] + 1) % 3}); }
      await f.matchAll(c, 1, a, true);   // complete, with two items swapped
      const done = (await f.act(c, 1, 'submit', a)).value;
      assert.equal(done.solved, true); assert.equal(done.problem, null);
      assert.equal(done.attempt.result.correct, 1); assert.equal(done.attempt.result.incorrect, 2); assert.equal(done.attempt.result.accuracy, 33);
      assert.equal((await f.request('me', undefined, c)).value.puzzles[1].status, 'available');
    } finally { await f.close(); }
  });

  test(`${kind}: the clock is the server's: heartbeats count, time away and breaks do not`, {skip}, async () => {
    const f = await fixture(kind); try {
      const c = await f.login('s1'), a = await f.start(c, 1);
      const tick = async running => (await f.act(c, 1, 'tick', a, {running})).value.attempt;
      assert.equal((await tick(true)).activeMs, 0);
      f.advance(5000); assert.equal((await tick(true)).activeMs, 5000);
      f.advance(5000); assert.equal((await tick(false)).activeMs, 10000);        // counted up to the moment focus was lost
      f.advance(600000); assert.equal((await tick(true)).activeMs, 10000);       // time away is not counted
      f.advance(5000); assert.equal((await tick(true)).activeMs, 15000);
      // A client that stops sending heartbeats can be charged at most one heartbeat gap.
      f.advance(3600000); assert.equal((await tick(true)).activeMs, 15000 + TICK_CAP_MS);
      // A break stops the clock until RESUME; commits are refused during the break.
      f.advance(5000); await f.act(c, 1, 'break', a, {on: true});
      const paused = (await f.request('puzzles/1', undefined, c)).value.attempt;
      f.advance(900000); assert.equal((await tick(true)).activeMs, paused.activeMs); assert.equal((await f.act(c, 1, 'commit', a, {cat: 0, item: 0, slot: 0, mark: 'match'})).status, 409);
      assert.equal((await f.act(c, 1, 'break', a, {on: false})).value.attempt.onBreak, false);
      f.advance(5000); const live = await tick(true); f.advance(5000);
      assert.equal((await tick(true)).activeMs, live.activeMs + 5000);
      // Opening the puzzle again (a reload) stops the clock until the next heartbeat.
      f.advance(5000); await f.request('puzzles/1', undefined, c); f.advance(300000);
      const reloaded = (await f.request('puzzles/1', undefined, c)).value.attempt, before = reloaded.activeMs;
      assert.equal((await tick(true)).activeMs, before);
    } finally { await f.close(); }
  });

  test(`${kind}: the time score uses the server's active time and the target`, {skip}, async () => {
    const f = await fixture(kind); try {
      const c = await f.login('s1'), a = await f.start(c, 1);
      await f.act(c, 1, 'tick', a, {running: true}); f.advance(10000); await f.act(c, 1, 'tick', a, {running: true});
      f.advance(10000); await f.act(c, 1, 'tick', a, {running: true});
      await f.matchAll(c, 1, a);
      const r = (await f.act(c, 1, 'submit', a)).value.attempt.result;
      assert.equal(r.activeSeconds, 20); assert.equal(r.targetSeconds, 240); assert.equal(r.timeScore, 100); assert.equal(r.score, 100);
    } finally { await f.close(); }
  });

  test(`${kind}: three staged hints per puzzle, recorded; notes are saved`, {skip}, async () => {
    const f = await fixture(kind); try {
      const c = await f.login('s1'), a = await f.start(c, 1);
      const levels = [];
      for (let k = 0; k < 3; k++) { const v = (await f.act(c, 1, 'hint', a)).value; levels.push(v.hint.level); assert.equal(v.attempt.hintsLeft, 2 - k); }
      assert.deepEqual(levels, [1, 2, 3]);
      assert.equal((await f.act(c, 1, 'hint', a)).status, 409);
      assert.equal((await f.act(c, 1, 'notes', a, {notes: 'Iris is not Beta'})).value.attempt.notes, 'Iris is not Beta');
      assert.equal((await f.act(c, 1, 'notes', a, {notes: 'x'.repeat(2001)})).status, 400);
      const back = (await f.request('puzzles/1', undefined, c)).value.attempt;
      assert.equal(back.hints, 3); assert.equal(back.hintLog.length, 3); assert.equal(back.notes, 'Iris is not Beta');
    } finally { await f.close(); }
  });

  test(`${kind}: concurrent starts converge on one attempt; simultaneous marks are all recorded`, {skip}, async () => {
    const f = await fixture(kind); try {
      const c = await f.login('s1');
      const starts = await Promise.all([1, 2, 3, 4].map(() => f.request('puzzles/1/start', {}, c)));
      assert.equal(new Set(starts.map(s => s.value.attempt.id)).size, 1);
      const a = starts[0].value.attempt, p = puzzles[0];
      const rs = await Promise.all(cells(rightMarks(p)).map(x => f.act(c, 1, 'commit', a, {...x, mark: 'match'})));
      assert.ok(rs.every(r => r.status === 200));
      assert.equal(Object.keys((await f.request('puzzles/1', undefined, c)).value.attempt.marks).length, 3);
      assert.equal((await f.act(c, 1, 'submit', a)).value.attempt.result.placements, 3);
    } finally { await f.close(); }
  });

  test(`${kind}: invalid input and a replaced attempt are refused`, {skip}, async () => {
    const f = await fixture(kind); try {
      const c = await f.login('s1'), a = await f.start(c, 1);
      assert.equal((await f.request('puzzles/1/commit', {attemptId: 'nope', cat: 0, item: 0, slot: 0, mark: 'match'}, c)).status, 409);
      assert.equal((await f.act(c, 1, 'commit', a, {cat: 0, item: 9, slot: 0, mark: 'match'})).status, 400);
      assert.equal((await f.act(c, 1, 'commit', a, {cat: 1, item: 0, slot: 0, mark: 'match'})).status, 400);   // puzzle 1 has one category
      assert.equal((await f.act(c, 1, 'commit', a, {cat: 0, item: 0, slot: 0, mark: 'x'})).status, 400);
      assert.equal((await f.request('puzzles/101', undefined, c)).status, 404);
    } finally { await f.close(); }
  });

  test(`${kind}: teachers only; time targets apply to puzzles started afterwards`, {skip}, async () => {
    const f = await fixture(kind); try {
      const s1 = await f.login('s1'), s2 = await f.login('s2'), t = await f.login('t1');
      assert.equal((await f.request('report', undefined, s1)).status, 403);
      assert.equal((await f.request('admin/time', {who: 'all', what: 'game', seconds: 300, reason: 'x'}, s1)).status, 403);
      assert.equal((await f.request('puzzles/1/start', {}, t)).status, 403);
      const running = await f.start(s2, 1);
      assert.equal((await f.request('admin/time', {who: 'class', whoId: 'Alpha', what: 'tier', number: 1, seconds: 600, reason: 'Accommodation'}, t)).status, 200);
      assert.equal((await f.request('admin/time', {who: 'all', what: 'game', seconds: 5, reason: 'x'}, t)).status, 400);
      assert.equal((await f.start(s1, 1)).targetSeconds, 600);
      assert.equal((await f.request('puzzles/1', undefined, s2)).value.attempt.targetSeconds, running.targetSeconds);
      assert.equal((await f.request('me', undefined, s2)).value.puzzles[1].targetSeconds, TIERS[0].seconds);
      const rep = (await f.request('report', undefined, t)).value;
      assert.equal(rep.students.length, 3); assert.deepEqual(rep.classes, ['Alpha', 'Beta']);
      assert.ok(!JSON.stringify(rep).includes('"solution"'));
      // what the teacher screens read: live flag, clue reviews and the two score parts
      const row = rep.students.find(x => x.id === 's1').attempts[0];
      assert.equal(row.live, true); assert.equal(row.reviews, 0); assert.equal(row.timeScore, null); assert.equal(row.status, 'active');
    } finally { await f.close(); }
  });

  test(`${kind}: a reset needs notes, clears the attempt and keeps the old result in the audit log`, {skip}, async () => {
    const f = await fixture(kind); try {
      const s1 = await f.login('s1'), t = await f.login('t1');
      await f.solve(s1, 1);
      const done = (await f.request('report', undefined, t)).value.students.find(x => x.id === 's1').attempts[0];
      assert.equal(done.status, 'complete'); assert.equal(done.live, false); assert.equal(typeof done.timeScore, 'number'); assert.equal(done.accuracy, 100);
      const body = {who: 'student', whoId: 's1', what: 'puzzle', number: 1, reason: 'Internet Disconnect'};
      assert.equal((await f.request('admin/reset', {...body, notes: 'short'}, t)).status, 400);
      const r = await f.request('admin/reset', {...body, notes: 'Router failed in the lab, verified by IT.'}, t);
      assert.deepEqual(r.value, {deleted: 1, students: 1});
      assert.equal((await f.request('puzzles/1', undefined, s1)).value.attempt, null);
      const log = (await f.request('admin/audit', undefined, t)).value.entries;
      assert.equal(log[0].event, 'reset'); assert.equal(log[0].prior[0].puzzle, 1); assert.equal(log[0].prior[0].status, 'complete');
      assert.equal((await f.request('admin/reset', {...body, who: 'class', whoId: 'Nope', notes: 'Router failed in the lab, verified.'}, t)).status, 404);
    } finally { await f.close(); }
  });

  test(`${kind}: attempts at the earlier puzzle bank stay stored but never show or block`, {skip}, async () => {
    const old = n => ({id: 'old-' + n, user: 's1', puzzleId: n, status: 'complete', startedAt: 1, finishedAt: 2, targetSeconds: 240, marks: {'0:0': 'match'}, hints: 0, hintLog: [],
      notes: '', reviews: 0, activeMs: 0, running: false, lastAt: 1, onBreak: false, submitTries: 0, commits: 0, result: {score: 50, letter: 'F', accuracy: 50, timeScore: 100, activeSeconds: 0}});
    const f = await fixture(kind, [old(1), old(2)]); try {
      const c = await f.login('s1'), t = await f.login('t1'), me = (await f.request('me', undefined, c)).value;
      assert.deepEqual(me.puzzles.slice(0, 2).map(x => x.status), ['available', 'locked']); assert.equal(me.summary.finished, 0);
      const a = await f.start(c, 1); assert.ok(!a.id.startsWith('old-')); assert.deepEqual(a.marks, {});
      assert.equal((await f.request('puzzles/2/start', {}, c)).status, 409);
      const rep = (await f.request('report', undefined, t)).value;
      assert.deepEqual(rep.students.find(x => x.id === 's1').attempts.map(x => x.puzzleId), [1]);
    } finally { await f.close(); }
  });

  test(`${kind}: failed logins are limited per ID and per address; cross-site posts are refused`, {skip}, async () => {
    const f = await fixture(kind); try {
      assert.equal((await f.request('login', {studentId: 's1', password: 'wrong'})).status, 401);
      assert.equal((await f.request('login', {studentId: 's1', password}, '', 'https://evil.example')).status, 403);
      for (let i = 0; i < 9; i++) assert.equal((await f.request('login', {studentId: 's1', password: 'wrong'})).status, 401);
      assert.equal((await f.request('login', {studentId: 's1', password})).status, 429);
      assert.equal((await f.request('login', {studentId: 's2', password})).status, 200);
      assert.equal((await f.request('login', {studentId: 's1', password})).status, 429);
      assert.equal((await f.request('login', {studentId: 'S1', password: 'wrong'})).status, 429);
      f.advance(600001);
      assert.equal((await f.request('login', {studentId: 's1', password})).status, 200);
    } finally { await f.close(); }
  });
}
