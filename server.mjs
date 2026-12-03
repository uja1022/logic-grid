import http from 'node:http';
import {readFileSync, existsSync, mkdirSync, openSync, writeFileSync, closeSync, unlinkSync, statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join, resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {openStore, fileRepository} from './store.mjs';
import {checkPassword, hashToken, publicPuzzle, puzzleRange, secondsFor, score, summarize, accrue, markKey, validCell, submissionProblem, judge,
  hintFor, GAME, TIERS, PUZZLES, TARGET_LIMITS, HINTS_PER_PUZZLE, NOTES_MAX, MAX_COMMITS, FINISHED, LOGIN_LIMITS, BANK_OFFSET} from './core.mjs';

const root = dirname(fileURLToPath(import.meta.url));
export const puzzles = JSON.parse(readFileSync(join(root, 'private/puzzles.json'), 'utf8'));
if (puzzles.length !== PUZZLES) throw new Error(`private/puzzles.json has ${puzzles.length} puzzles, expected ${PUZZLES}. Run tools/build_assets.py.`);

// Local single-process server over the JSON store (npm start). The data directory is locked so a
// second server or the enroll CLI cannot write to it at the same time.
export function createGameServer({dataDir = process.env.DATA_DIR || join(root, 'data'), clock = Date.now, secure = process.env.COOKIE_SECURE === 'true'} = {}) {
  mkdirSync(dataDir, {recursive: true, mode: 0o700});
  const lock = join(dataDir, 'server.lock');
  let lockfd;
  try { lockfd = openSync(lock, 'wx', 0o600); writeFileSync(lockfd, String(process.pid)); }
  catch { throw new Error('Data directory locked. Stop the other process; after a crash check no server runs, then delete server.lock.'); }
  let store;
  try { store = openStore(dataDir); } catch (e) { closeSync(lockfd); unlinkSync(lock); throw e; }
  const server = http.createServer(createGameHandler({repo: fileRepository(store), clock, secure}));
  let closed = false;
  server.on('close', () => { if (closed) return; closed = true; store.save(); closeSync(lockfd); unlinkSync(lock); });
  return server;
}

const STATIC = {'/': 'index.html', '/app.js': 'app.js', '/teacher.js': 'teacher.js', '/style.css': 'style.css', '/kit.css': 'kit.css', '/favicon.svg': 'favicon.svg'};
const TYPES = {webp: 'image/webp', png: 'image/png', woff2: 'font/woff2', bin: 'application/octet-stream'};
export const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

// Request handler shared by the local server and the Vercel function (api/index.mjs).
// Attempts at this bank are stored as puzzle number + BANK_OFFSET; this view of the repository speaks puzzle numbers 1-100 and
// hides attempts at earlier banks, so they neither show nor block.
export function bankRepo(repo, off = BANK_OFFSET) {
  const out = a => a && {...a, puzzleId: a.puzzleId - off}, inn = a => ({...a, puzzleId: a.puzzleId + off});
  const mine = a => a.puzzleId > off && a.puzzleId <= off + PUZZLES;
  return {...repo,
    attempt: async (u, id) => out(await repo.attempt(u, id + off)),
    attempts: async u => (await repo.attempts(u)).filter(mine).map(out),
    allAttempts: async () => (await repo.allAttempts()).filter(mine).map(out),
    start: async a => out(await repo.start(inn(a))),
    update: async (a, f) => out(await repo.update(inn(a), f)),
    deleteAttempts: (users, from, to) => repo.deleteAttempts(users, from + off, to + off)};
}

export function createGameHandler({repo: baseRepo, clock = Date.now, secure = false, clientIp = req => req.socket.remoteAddress || 'unknown'}) {
  const repo = bankRepo(baseRepo);
  const now = () => clock();
  const byId = new Map(puzzles.map(p => [p.id, p]));
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), {status}); };
  const audit = (user, event, details = {}) => repo.audit({at: now(), user, event, ...details});
  const grade = (p, a) => score({...judge(p, a.marks), activeMs: a.activeMs, targetSeconds: a.targetSeconds});
  // What the student's browser may see: its own marks, clock, hints and notes. Never whether a mark is right, and never the solution.
  function attemptView(a) {
    if (!a) return null;
    const base = {id: a.id, status: a.status, marks: a.marks, hints: a.hints, hintLog: a.hintLog, notes: a.notes, onBreak: a.onBreak, activeMs: a.activeMs,
      targetSeconds: a.targetSeconds, submitTries: a.submitTries, reviews: a.reviews, hintsLeft: HINTS_PER_PUZZLE - a.hints};
    return a.status === 'active' ? base : {...base, result: a.result, finishedAt: a.finishedAt};
  }
  const unlocked = (id, byPuzzle) => id === 1 || FINISHED.includes(byPuzzle.get(id - 1)?.status);
  // Applies `change(a, now)` (returns the fields to store) to the attempt, retrying if another request changed it first.
  // Time since the last heartbeat is added first, so every action also keeps the clock honest.
  async function mutate(user, id, attemptId, change) {
    for (let tries = 0; tries < 6; tries++) {
      const a = await repo.attempt(user, id); if (!a) fail('Start the puzzle first', 409);
      if (attemptId !== a.id) fail('This attempt was replaced. Return to Puzzle Select.', 409);
      if (a.status !== 'active') return {attempt: a, changed: false};
      const t = now(), fields = {...accrue(a, t), ...await change({...a, ...accrue(a, t)}, t)};
      const next = await repo.update(a, fields);
      if (next) return {attempt: next, changed: true};
    }
    fail('Too many changes at once. Try again.', 409);
  }

  function send(res, status, value) {
    res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(value));
  }
  async function body(req) {
    let chunks = [], length = 0;
    for await (const chunk of req) { length += chunk.length; if (length > 16384) fail('Request too large', 413); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { fail('Invalid JSON'); }
  }
  // Students a teacher control applies to: one student by ID, a class, or every student.
  async function targets(who, whoId) {
    if (!['student', 'class', 'all'].includes(who)) fail('Choose a student, a class or all students');
    const students = await repo.students();
    if (who === 'all') return students;
    if (typeof whoId !== 'string' || !whoId || whoId.length > 64) fail(who === 'class' ? 'Choose a class' : 'Enter a student ID');
    if (who === 'student') return [students.find(u => u.id === whoId) || fail('No student has this ID', 404)];
    const list = students.filter(u => u.class === whoId); return list.length ? list : fail('No students are in this class', 404);
  }
  const text = (v, max, name, min = 0) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s.length < min || s.length > max) fail(min ? `${name} needs ${min} to ${max} characters` : `${name} is limited to ${max} characters`);
    return s;
  };

  // Static files carry an ETag (size + modified time), so a revisit only re-checks them (304) instead of downloading again.
  function sendFile(req, res, file, type, cache) {
    const st = statSync(file), tag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const head = {'Content-Type': type, 'Cache-Control': cache, ETag: tag};
    if (req.headers['if-none-match'] === tag) { res.writeHead(304, head); res.end(); return; }
    res.writeHead(200, {...head, 'Content-Length': st.size});
    res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
  }
  async function serveStatic(req, res, path) {
    if (req.method !== 'GET' && req.method !== 'HEAD') fail('Method not allowed', 405);
    if (path.startsWith('/assets/')) {
      // Flat folder names and one dot for the extension, so no path traversal.
      const rel = path.slice(8), ext = rel.slice(rel.lastIndexOf('.') + 1);
      if (!/^[\w-]+(\/[\w-]+)*\.(webp|png|woff2|bin)$/.test(rel) || !existsSync(join(root, 'public', 'assets', rel))) fail('Not found', 404);
      sendFile(req, res, join(root, 'public', 'assets', rel), TYPES[ext], 'public, max-age=86400, stale-while-revalidate=604800'); return;
    }
    const file = STATIC[path]; if (!file) fail('Not found', 404);
    const mime = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html';
    sendFile(req, res, join(root, 'public', file), mime + '; charset=utf-8', 'no-cache');
  }

  return async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', CSP);
    try {
      const url = new URL(req.url, 'http://localhost'), path = url.pathname;
      if (!path.startsWith('/api/')) { await serveStatic(req, res, path); return; }
      if (!['GET', 'POST'].includes(req.method)) fail('Method not allowed', 405);
      if (req.method === 'POST') {
        const origin = req.headers.origin;
        if (!origin || new URL(origin).host !== req.headers.host) fail('Request origin rejected', 403);
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) fail('JSON required', 415);
      }
      if (path === '/api/login' && req.method === 'POST') {
        const ip = clientIp(req), b = await body(req);
        const id = typeof b.studentId === 'string' ? b.studentId.trim().slice(0, 64) : '';
        // Failed sign-ins are limited per ID from one address (a class shares one school address) and per address
        // overall. Only failures count, and a success clears only that ID's count, so one account cannot unlock guessing at others.
        const keys = [[`id:${ip}|${id.toLowerCase()}`, LOGIN_LIMITS.perId], [`ip:${ip}`, LOGIN_LIMITS.perAddress]];
        for (const [k, limit] of keys) if (await repo.loginBlocked(k, now(), limit)) fail('Too many failed sign-ins. Try again in ten minutes.', 429);
        const user = id && typeof b.password === 'string' && b.password.length <= 256 ? await repo.user(id) : null;
        if (!user || !checkPassword(b.password, user.passwordHash)) {
          for (const [k, limit] of keys) await repo.loginFailed(k, now(), limit);
          fail('Student ID or password is incorrect', 401);
        }
        await repo.loginClear(keys[0][0]);
        const token = randomBytes(32).toString('hex'), hours = b.remember ? 24 * 14 : 12;
        await repo.createSession(hashToken(token), user.id, now() + hours * 3600000, now());
        await audit(user.id, 'login');
        res.setHeader('Set-Cookie', `ss=${token}; HttpOnly; SameSite=Strict; Path=/${b.remember ? `; Max-Age=${hours * 3600}` : ''}${secure ? '; Secure' : ''}`);
        send(res, 200, {ok: true, role: user.role}); return;
      }
      const cookie = (req.headers.cookie || '').split(';').map(c => c.trim()).find(c => c.startsWith('ss='));
      const token = cookie?.slice(3) || ''; if (!token) fail('Please sign in', 401);
      const user = await repo.sessionUser(hashToken(token), now()); if (!user) fail('Please sign in', 401);
      if (path === '/api/logout' && req.method === 'POST') {
        await repo.deleteSession(hashToken(token));
        res.setHeader('Set-Cookie', `ss=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`);
        send(res, 200, {ok: true}); return;
      }
      if (path === '/api/me' && req.method === 'GET') {
        const me = {id: user.id, name: user.name, role: user.role, class: user.class ?? null};
        if (user.role !== 'student') { send(res, 200, {user: me}); return; }
        const settings = await repo.settings(), attempts = await repo.attempts(user.id);
        const byPuzzle = new Map(attempts.map(a => [a.puzzleId, a]));
        const list = puzzles.map(p => {
          const a = byPuzzle.get(p.id), r = a?.result;
          return {...publicPuzzle(p, a ? a.targetSeconds : secondsFor(settings, user, p.id, now())), clues: undefined, categories: undefined, slots: undefined, rules: undefined,
            status: a ? (a.status === 'complete' ? 'complete' : 'active') : unlocked(p.id, byPuzzle) ? 'available' : 'locked',
            score: r?.score ?? null, letter: r?.letter ?? null, accuracy: r?.accuracy ?? null, activeSeconds: r?.activeSeconds ?? null};
        });
        send(res, 200, {user: me, game: GAME, tiers: TIERS, puzzles: list, summary: summarize(attempts)}); return;
      }

      // ------------------------------------------------------------ teacher
      if ((path === '/api/report' || path.startsWith('/api/admin/')) && user.role !== 'teacher') fail('Instructor access required', 403);
      if (path === '/api/report' && req.method === 'GET') {
        const all = await repo.allAttempts(), settings = await repo.settings(), t = now();
        const view = a => {
          const r = a.result, live = a.status === 'active';
          const active = a.activeMs + (live && a.running ? Math.min(12000, Math.max(0, t - a.lastAt)) : 0);
          return {puzzleId: a.puzzleId, status: a.status, correct: r?.correct ?? null, incorrect: r?.incorrect ?? null, placements: r?.placements ?? null, hints: a.hints, targetSeconds: a.targetSeconds,
            score: r?.score ?? null, letter: r?.letter ?? null, accuracy: r?.accuracy ?? null, timeScore: r?.timeScore ?? null, reviews: a.reviews || 0,
            live: live && t - a.lastAt < 120000, activeSeconds: Math.round(active / 1000), startedAt: a.startedAt, finishedAt: a.finishedAt ?? null};
        };
        const byUser = new Map();
        for (const a of all) (byUser.get(a.user) || byUser.set(a.user, []).get(a.user)).push(view(a));
        const students = (await repo.students()).map(u => ({id: u.id, name: u.name, class: u.class ?? null, attempts: byUser.get(u.id) || []}));
        send(res, 200, {tiers: TIERS, now: t, game: GAME,
          puzzles: puzzles.map(p => ({...publicPuzzle(p, secondsFor(settings, {id: null}, p.id, t)), clues: undefined, categories: undefined, slots: undefined, scenario: undefined, rules: undefined,
            grid: `${p.size}×${p.size}${p.categories.length > 1 ? ' ×' + p.categories.length : ''}`})),
          classes: [...new Set(students.map(s => s.class).filter(Boolean))].sort(), students}); return;
      }
      if (path === '/api/admin/audit' && req.method === 'GET') {
        const kind = url.searchParams.get('kind');
        const events = kind === 'time' ? ['time'] : kind === 'reset' ? ['reset'] : ['reset', 'time'];
        send(res, 200, {entries: await repo.auditLog(events, 100)}); return;
      }
      if (path === '/api/admin/settings' && req.method === 'GET') { send(res, 200, {settings: await repo.settings()}); return; }
      if (path === '/api/admin/reset' && req.method === 'POST') {
        const b = await body(req), range = puzzleRange(b.what, b.number);
        if (!range) fail('Choose the full game, a tier or a puzzle to reset');
        const reason = text(b.reason, 100, 'Reason', 3), notes = text(b.notes, 500, 'Notes', 15);
        const students = await targets(b.who, b.whoId), ids = new Set(students.map(u => u.id));
        // The audit entry keeps what the reset removes, so earlier results stay on record.
        const prior = (await repo.allAttempts()).filter(a => ids.has(a.user) && a.puzzleId >= range[0] && a.puzzleId <= range[1])
          .slice(0, 500).map(a => ({user: a.user, puzzle: a.puzzleId, status: a.status, score: a.result?.score ?? null, startedAt: a.startedAt, activeSeconds: Math.round(a.activeMs / 1000)}));
        const deleted = await repo.deleteAttempts([...ids], ...range);
        await audit(user.id, 'reset', {who: b.who, whoId: b.who === 'all' ? null : b.whoId, from: range[0], to: range[1],
          students: students.length, deleted, reason, notes, prior});
        send(res, 200, {deleted, students: students.length}); return;
      }
      if (path === '/api/admin/time' && req.method === 'POST') {
        const b = await body(req), range = puzzleRange(b.what, b.number);
        if (!range) fail('Choose all puzzles, a tier or a puzzle');
        if (b.seconds !== null && !(Number.isInteger(b.seconds) && b.seconds >= TARGET_LIMITS.min && b.seconds <= TARGET_LIMITS.max))
          fail(`The time target must be ${TARGET_LIMITS.min} to ${TARGET_LIMITS.max} seconds`);
        const reason = text(b.reason, 100, 'Reason', 3), notes = text(b.notes ?? '', 500, 'Notes');
        await targets(b.who, b.whoId);
        const setting = await repo.addSetting({at: now(), by: user.id, who: b.who, whoId: b.who === 'all' ? null : b.whoId, from: range[0], to: range[1],
          seconds: b.seconds, startsAt: now(), endsAt: null, reason, notes});
        await audit(user.id, 'time', {setting: setting.id, who: setting.who, whoId: setting.whoId, from: setting.from, to: setting.to, seconds: setting.seconds, reason});
        send(res, 200, {setting}); return;
      }

      // ------------------------------------------------------------ student play
      const match = path.match(/^\/api\/puzzles\/(\d+)(?:\/(start|tick|break|commit|clear|hint|notes|review|submit))?$/);
      if (!match) fail('Not found', 404);
      if (user.role !== 'student') fail('Sign in with a student account to play', 403);
      const id = Number(match[1]), action = match[2], p = byId.get(id); if (!p) fail('Not found', 404);
      const settingsFor = async () => secondsFor(await repo.settings(), user, id, now()) ?? p.targetSeconds;
      if (!action && req.method === 'GET') {
        // Opening a puzzle (also after a reload) stops the clock until the browser's next heartbeat, so time away is never counted.
        const a0 = await repo.attempt(user.id, id);
        const a = a0 && a0.status === 'active' ? (await mutate(user.id, id, a0.id, () => ({running: false}))).attempt : a0;
        send(res, 200, {puzzle: publicPuzzle(p, a ? a.targetSeconds : await settingsFor()), attempt: attemptView(a)}); return;
      }
      if (req.method !== 'POST') fail('Method not allowed', 405);
      const b = await body(req);
      if (action === 'start') {
        let a = await repo.attempt(user.id, id);
        if (!a) {
          if (id > 1 && !FINISHED.includes((await repo.attempt(user.id, id - 1))?.status)) fail('Finish the previous puzzle first', 409);
          const t = now(), fresh = {id: randomBytes(16).toString('hex'), user: user.id, puzzleId: id, status: 'active', startedAt: t,
            targetSeconds: await settingsFor(), marks: {}, hints: 0, hintLog: [], notes: '', reviews: 0, activeMs: 0, running: false, lastAt: t, onBreak: false, submitTries: 0, commits: 0};
          a = await repo.start(fresh);
          if (a.id === fresh.id) await audit(user.id, 'start', {puzzle: id, attempt: a.id, targetSeconds: a.targetSeconds});
        }
        send(res, 200, {puzzle: publicPuzzle(p, a.targetSeconds), attempt: attemptView(a)}); return;
      }
      const reply = async (r, extra = {}) => send(res, 200, {...extra, attempt: attemptView(r.attempt)});
      if (action === 'tick') {   // the browser's 5-second heartbeat: running says whether the puzzle is on screen and focused
        const r = await mutate(user.id, id, b.attemptId, a => ({running: b.running === true && !a.onBreak, lastAt: now()}));
        return reply(r);
      }
      if (action === 'break') {
        const r = await mutate(user.id, id, b.attemptId, () => ({onBreak: b.on === true, running: false, lastAt: now()}));
        return reply(r);
      }
      if (action === 'commit' || action === 'clear') {   // a draft mark: saved, never judged
        const {cat, item, slot} = b;
        if (!validCell(p, cat, item, slot)) fail('Invalid cell');
        if (action === 'commit' && !['match', 'eliminate'].includes(b.mark)) fail('Invalid mark');
        const r = await mutate(user.id, id, b.attemptId, a => {
          if (a.onBreak) fail('Resume solving first', 409);
          if (a.commits >= MAX_COMMITS) fail('Too many changes in this puzzle', 429);
          const marks = {...a.marks}, k = markKey(cat, item, slot);
          if (action === 'clear') delete marks[k]; else marks[k] = b.mark;
          return {marks, commits: a.commits + 1};
        });
        return reply(r);
      }
      if (action === 'hint') {
        let hint = null;
        const r = await mutate(user.id, id, b.attemptId, a => {
          if (a.onBreak) fail('Resume solving first', 409);
          if (a.hints >= HINTS_PER_PUZZLE) fail('You have used all 3 hints for this puzzle', 409);
          hint = hintFor(p, a.hints + 1, a.marks);
          return {hints: a.hints + 1, hintLog: [...a.hintLog, hint]};
        });
        return reply(r, {hint});
      }
      if (action === 'notes') {
        if (typeof b.notes !== 'string' || b.notes.length > NOTES_MAX) fail(`Notes are limited to ${NOTES_MAX} characters`);
        const r = await mutate(user.id, id, b.attemptId, () => ({notes: b.notes}));
        return reply(r);
      }
      if (action === 'review') {   // the student opened Evidence Review
        const r = await mutate(user.id, id, b.attemptId, a => ({reviews: a.reviews + 1}));
        return reply(r);
      }
      // action === 'submit': a complete grid (one match per item, one item per slot in each category) is graded once, right or
      // wrong, and the next puzzle unlocks. An incomplete grid is refused with what is missing; nothing about correctness is said.
      let problem = null;
      const r = await mutate(user.id, id, b.attemptId, (a, t) => {
        if (a.onBreak) fail('Resume solving first', 409);
        problem = submissionProblem(p, a.marks);
        if (problem) return {submitTries: a.submitTries + 1};
        const done = {...a, status: 'complete', running: false, finishedAt: t};
        return {status: 'complete', running: false, finishedAt: t, result: grade(p, done)};
      });
      if (!problem && r.changed) await audit(user.id, 'finish', {puzzle: id, status: 'complete', score: r.attempt.result.score, accuracy: r.attempt.result.accuracy, activeSeconds: r.attempt.result.activeSeconds});
      return reply(r, {solved: r.attempt.status === 'complete', problem});
    } catch (e) {
      if (!res.headersSent) send(res, e.status || 500, {error: e.status ? e.message : 'The server could not save this action. Try again.'}); else res.end();
      if (!e.status) console.error(e);
    }
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.HOST || '127.0.0.1', port = Number(process.env.PORT || 3000);
  const server = createGameServer();
  server.listen(port, host, () => console.log(`Peripheral Threshold running at http://${host}:${port}`));
  const stop = () => server.close(() => process.exit(0)); process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
