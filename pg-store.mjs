// Postgres repository for serverless hosting (Vercel + Neon), matching fileRepository in store.mjs.
// Every mutation is one conditional statement, so Start/Click/Finish stay atomic across concurrent
// function instances. `query(text, params)` must resolve to an array of rows.
export const schema = [
  `CREATE TABLE IF NOT EXISTS users (id text PRIMARY KEY, name text NOT NULL,
    role text NOT NULL CHECK (role IN ('student','teacher')), password_hash text NOT NULL, class_id text)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires bigint NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_expires ON sessions (expires)`,
  `CREATE TABLE IF NOT EXISTS attempts (user_id text NOT NULL REFERENCES users(id), puzzle_id integer NOT NULL,
    id text NOT NULL UNIQUE, status text NOT NULL CHECK (status IN ('active','complete')), version integer NOT NULL,
    started_at bigint NOT NULL, finished_at bigint, data jsonb NOT NULL, result jsonb, PRIMARY KEY (user_id, puzzle_id))`,
  `CREATE TABLE IF NOT EXISTS audit (seq bigserial PRIMARY KEY, at bigint NOT NULL, user_id text,
    event text NOT NULL, details jsonb NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS audit_event ON audit (event, seq)`,
  `CREATE TABLE IF NOT EXISTS login_limits (key text PRIMARY KEY, count integer NOT NULL, reset_at bigint NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS time_settings (id bigserial PRIMARY KEY, at bigint NOT NULL, by_user text NOT NULL,
    who text NOT NULL CHECK (who IN ('student','class','all')), who_id text, puzzle_from integer NOT NULL,
    puzzle_to integer NOT NULL, seconds integer, starts_at bigint NOT NULL, ends_at bigint,
    reason text NOT NULL, notes text NOT NULL)`
];
export async function ensureSchema(query) { for (const s of schema) await query(s); }
export async function neonQuery(url = process.env.DATABASE_URL || process.env.POSTGRES_URL) {
  if (!url) throw new Error('Set DATABASE_URL to the Postgres connection string.');
  const {neon} = await import('@neondatabase/serverless');
  const sql = neon(url); return (text, params = []) => sql.query(text, params);
}
// Drivers return bigint as strings and absent values as null; the file store uses numbers and omits them.
const opt = v => v === null ? undefined : v;
const user = r => r && {id: r.id, name: r.name, role: r.role, passwordHash: r.password_hash, class: opt(r.class_id)};
// The changing fields live in one jsonb document; identity, status and timestamps are columns.
const attempt = r => r && {...r.data, id: r.id, user: r.user_id, puzzleId: r.puzzle_id, status: r.status, version: r.version, startedAt: Number(r.started_at),
  finishedAt: r.finished_at == null ? undefined : Number(r.finished_at), result: opt(r.result)};
const split = ({id, user, puzzleId, status, version, startedAt, finishedAt, result, ...data}) => data;
const setting = r => ({id: Number(r.id), at: Number(r.at), by: r.by_user, who: r.who, whoId: r.who_id, from: r.puzzle_from, to: r.puzzle_to,
  seconds: r.seconds, startsAt: Number(r.starts_at), endsAt: r.ends_at == null ? null : Number(r.ends_at), reason: r.reason, notes: r.notes});
export function pgRepository(query) {
  const one = async (text, params) => (await query(text, params))[0] || null;
  const find = async (u, id) => attempt(await one('SELECT * FROM attempts WHERE user_id=$1 AND puzzle_id=$2', [u, id]));
  return {
    user: async id => user(await one('SELECT * FROM users WHERE id=$1', [id])),
    students: async () => (await query(`SELECT * FROM users WHERE role='student' ORDER BY id`)).map(user),
    addUser: async u => (await query('INSERT INTO users (id,name,role,password_hash,class_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id',
      [u.id, u.name, u.role, u.passwordHash, u.class ?? null])).length > 0,
    setClass: async (id, cls) => (await query('UPDATE users SET class_id=$2 WHERE id=$1 RETURNING id', [id, cls])).length > 0,
    setPassword: async (id, hash) => {
      const ok = (await query('UPDATE users SET password_hash=$2 WHERE id=$1 RETURNING id', [id, hash])).length > 0;
      if (ok) await query('DELETE FROM sessions WHERE user_id=$1', [id]); return ok;
    },
    // Failed-login limits (same scheme as Shadow Sentinel): see store.mjs.
    loginFailed: async (key, now, limit) => (await one(`INSERT INTO login_limits AS l (key,count,reset_at) VALUES ($1,1,$2::bigint+600000)
      ON CONFLICT (key) DO UPDATE SET count=CASE WHEN $2::bigint>l.reset_at THEN 1 ELSE l.count+1 END,
      reset_at=CASE WHEN $2::bigint>l.reset_at THEN $2::bigint+600000 ELSE l.reset_at END RETURNING count`, [key, now])).count <= limit,
    loginBlocked: async (key, now, limit) => !!(await one('SELECT 1 FROM login_limits WHERE key=$1 AND reset_at>=$2 AND count>=$3', [key, now, limit])),
    loginClear: async key => { await query('DELETE FROM login_limits WHERE key=$1', [key]); },
    createSession: async (hash, u, expires, now) => {
      await query('DELETE FROM sessions WHERE expires<$1', [now]);
      await query('INSERT INTO sessions (token_hash,user_id,expires) VALUES ($1,$2,$3)', [hash, u, expires]);
    },
    sessionUser: async (hash, now) => user(await one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires>=$2', [hash, now])),
    deleteSession: async hash => { await query('DELETE FROM sessions WHERE token_hash=$1', [hash]); },
    attempt: find,
    attempts: async u => (await query('SELECT * FROM attempts WHERE user_id=$1', [u])).map(attempt),
    allAttempts: async () => (await query('SELECT * FROM attempts')).map(attempt),
    // The (user_id, puzzle_id) key makes concurrent Starts converge on one attempt.
    start: async a => attempt(await one(`INSERT INTO attempts (user_id,puzzle_id,id,status,version,started_at,data)
      VALUES ($1,$2,$3,$4,1,$5,$6::jsonb) ON CONFLICT (user_id,puzzle_id) DO NOTHING RETURNING *`,
      [a.user, a.puzzleId, a.id, a.status, a.startedAt, JSON.stringify(split(a))])) || find(a.user, a.puzzleId),
    // Compare-and-set on the version: only the request that read the current state can change it.
    update: async (a, f) => { const n = {...a, ...f}; return attempt(await one(`UPDATE attempts SET data=$5::jsonb,status=$6,finished_at=$7,result=$8::jsonb,version=version+1
      WHERE user_id=$1 AND puzzle_id=$2 AND id=$3 AND version=$4 AND status='active' RETURNING *`,
      [a.user, a.puzzleId, a.id, a.version, JSON.stringify(split(n)), n.status, n.finishedAt ?? null, n.result ? JSON.stringify(n.result) : null])); },
    // A reset deletes the attempts, so the puzzles can be played again; the audit log keeps the old results.
    deleteAttempts: async (users, from, to) => users.length ? (await query(`DELETE FROM attempts WHERE user_id=ANY($1::text[])
      AND puzzle_id BETWEEN $2 AND $3 RETURNING id`, [users, from, to])).length : 0,
    settings: async () => (await query('SELECT * FROM time_settings ORDER BY id')).map(setting),
    addSetting: async s => setting(await one(`INSERT INTO time_settings (at,by_user,who,who_id,puzzle_from,puzzle_to,
      seconds,starts_at,ends_at,reason,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [s.at, s.by, s.who, s.whoId, s.from, s.to, s.seconds, s.startsAt, s.endsAt, s.reason, s.notes])),
    audit: async ({at, user = null, event, ...details}) => {
      await query('INSERT INTO audit (at,user_id,event,details) VALUES ($1,$2,$3,$4::jsonb)', [at, user, event, JSON.stringify(details)]);
    },
    auditLog: async (events, limit) => (await query('SELECT * FROM audit WHERE event=ANY($1::text[]) ORDER BY seq DESC LIMIT $2', [events, limit]))
      .map(r => ({at: Number(r.at), user: r.user_id, event: r.event, ...r.details}))
  };
}
