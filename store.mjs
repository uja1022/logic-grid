import {mkdirSync, existsSync, readFileSync, writeFileSync, renameSync, openSync, closeSync, fsyncSync} from 'node:fs';
import {join} from 'node:path';

// Local JSON store for running on one machine (npm start). Hosted deployments use pg-store.mjs.
export function openStore(directory) {
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const file = join(directory, 'state.json');
  const db = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) :
    {schema: 1, users: {}, attempts: {}, sessions: {}, audit: [], settings: []};
  if (db.schema !== 1) throw new Error('Unsupported database schema');
  db.limits ??= {};
  const save = () => {
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(db), {mode: 0o600});
    const fd = openSync(tmp, 'r'); fsyncSync(fd); closeSync(fd); renameSync(tmp, file);
  };
  return {db, save};
}

// Async repository over the JSON store, matching pgRepository in pg-store.mjs. Each method checks and
// writes synchronously, so it is atomic inside this single process.
export function fileRepository({db, save}) {
  const key = (user, id) => `${user}:${id}`, own = (o, k) => Object.hasOwn(o, k) ? o[k] : null;
  // The stored attempt, but only if it is still this active attempt at the version the caller read.
  const live = a => { const x = own(db.attempts, key(a.user, a.puzzleId)); return x?.id === a.id && x.status === 'active' && x.version === a.version ? x : null; };
  return {
    user: async id => own(db.users, id),
    students: async () => Object.values(db.users).filter(u => u.role === 'student'),
    addUser: async u => { if (own(db.users, u.id)) return false; db.users[u.id] = u; save(); return true; },
    setClass: async (id, cls) => { const u = own(db.users, id); if (!u) return false; if (cls == null) delete u.class; else u.class = cls; save(); return true; },
    setPassword: async (id, hash) => { const u = own(db.users, id); if (!u) return false; u.passwordHash = hash;
      for (const [k, s] of Object.entries(db.sessions)) if (s.user === id) delete db.sessions[k]; save(); return true; },
    // Failed-login limits (same scheme as Shadow Sentinel). Only failures count; a key is blocked once
    // `limit` failures fall within ten minutes, and only a successful login for that same key clears it.
    loginFailed: async (key, now, limit) => {
      let l = own(db.limits, key);
      if (!l || now > l.reset) l = db.limits[key] = {count: 0, reset: now + 600000};
      l.count++; save(); return l.count <= limit;
    },
    loginBlocked: async (key, now, limit) => { const l = own(db.limits, key); return !!l && now <= l.reset && l.count >= limit; },
    loginClear: async key => { delete db.limits[key]; save(); },
    createSession: async (hash, user, expires, now) => {
      for (const [k, s] of Object.entries(db.sessions)) if (s.expires < now) delete db.sessions[k];
      db.sessions[hash] = {user, expires}; save();
    },
    sessionUser: async (hash, now) => { const s = own(db.sessions, hash); return s && s.expires >= now ? own(db.users, s.user) : null; },
    deleteSession: async hash => { delete db.sessions[hash]; save(); },
    attempt: async (user, id) => { const x = own(db.attempts, key(user, id)); return x && structuredClone(x); },
    attempts: async user => Object.values(db.attempts).filter(a => a.user === user).map(a => structuredClone(a)),
    allAttempts: async () => Object.values(db.attempts).map(a => structuredClone(a)),
    // Insert if absent: two Starts for the same student and puzzle converge on one attempt.
    start: async a => { const k = key(a.user, a.puzzleId); if (!own(db.attempts, k)) { db.attempts[k] = {...a, version: 1}; save(); } return structuredClone(db.attempts[k]); },
    // Compare-and-set on the version: two requests sent at once cannot both change the same state. Returns the new attempt, or null.
    update: async (a, fields) => { const x = live(a); if (!x) return null; Object.assign(x, fields, {version: x.version + 1}); save(); return structuredClone(x); },
    deleteAttempts: async (users, from, to) => {
      const ids = new Set(users); let n = 0;
      for (const [k, a] of Object.entries(db.attempts)) if (ids.has(a.user) && a.puzzleId >= from && a.puzzleId <= to) { delete db.attempts[k]; n++; }
      if (n) save(); return n;
    },
    settings: async () => db.settings.slice(),
    addSetting: async s => { const x = {...s, id: (db.settings.at(-1)?.id || 0) + 1}; db.settings.push(x); save(); return x; },
    audit: async entry => { db.audit.push(entry); save(); },
    auditLog: async (events, limit) => db.audit.filter(e => events.includes(e.event)).slice(-limit).reverse()
  };
}
