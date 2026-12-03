// Account administration. Uses the local data folder, or the hosted database when DATABASE_URL is set
// (for example after `vercel env pull`). Stop the local server first.
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {randomBytes, randomInt} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {openStore, fileRepository} from './store.mjs';
import {pgRepository, neonQuery, ensureSchema} from './pg-store.mjs';
import {hashPassword} from './core.mjs';

let repo;
if (process.env.DATABASE_URL || process.env.POSTGRES_URL) {
  const query = await neonQuery(); await ensureSchema(query); repo = pgRepository(query);
} else {
  const directory = process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), 'data');
  if (existsSync(join(directory, 'server.lock'))) throw new Error('Stop the game server before account administration.');
  repo = fileRepository(openStore(directory));
}
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(id);
const validClass = c => c === undefined || /^[\w .-]{1,40}$/.test(c) && c.trim() === c;
// Readable generated passwords: 14 characters without look-alikes (0/O, 1/l/I).
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const generated = () => Array.from({length: 14}, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
async function askPassword() {
  if (process.env.RS_PASSWORD) return process.env.RS_PASSWORD;
  const rl = createInterface({input: process.stdin, output: process.stdout});
  const p = await rl.question('Password, 12+ characters (visible on this terminal; leave empty to generate one): '); rl.close();
  return p || generated();
}
const checkPassword = p => { if (p.length < 12 || p.length > 256) throw new Error('Use a password of 12 to 256 characters.'); return p; };
// Minimal CSV: commas, optional double quotes, a header row.
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
const csvCell = v => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;

const [action, ...args] = process.argv.slice(2);
if (action === 'add') {
  const [id, name, role = 'student', klass] = args;
  if (!validId(id) || !name || !['student', 'teacher'].includes(role) || !validClass(klass)) throw new Error('Usage: npm run enroll -- add ID "Name" [student|teacher] [CLASS]');
  if (await repo.user(id)) throw new Error('This ID already exists.');
  const password = checkPassword(await askPassword());
  if (!await repo.addUser({id, name, role, passwordHash: hashPassword(password), ...klass && {class: klass}})) throw new Error('This ID already exists.');
  await repo.audit({at: Date.now(), event: 'enroll', user: id, role, class: klass ?? null});
  console.log(`Enrolled ${role} ${id}${klass ? ' in class ' + klass : ''}. Password: ${password}`);
} else if (action === 'import') {
  // CSV columns: id, name, class (optional), password (optional; generated when empty).
  const [file, out = file.replace(/\.csv$/i, '') + '-passwords.csv'] = args;
  if (!file || !existsSync(file)) throw new Error('Usage: npm run enroll -- import students.csv [passwords-out.csv]');
  const rows = parseCsv(readFileSync(file, 'utf8'));
  const head = rows[0].map(h => h.trim().toLowerCase()), col = n => head.findIndex(h => h.replace(/[^a-z]/g, '').startsWith(n));
  const [ci, cn, cc, cp] = [col('id') >= 0 ? col('id') : col('studentid'), col('name'), col('class'), col('password')];
  if (ci < 0 || cn < 0) throw new Error('The first row must name the columns: id, name, class, password.');
  const done = [['id', 'name', 'class', 'password']]; let skipped = 0;
  for (const r of rows.slice(1)) {
    const id = r[ci]?.trim(), name = r[cn]?.trim(), klass = cc >= 0 && r[cc]?.trim() || undefined;
    let password = cp >= 0 && r[cp]?.trim() || generated();
    if (!validId(id) || !name || !validClass(klass) || password.length < 12) { console.warn(`Skipped row: ${r.join(',')}`); skipped++; continue; }
    if (!await repo.addUser({id, name, role: 'student', passwordHash: hashPassword(password), ...klass && {class: klass}})) { console.warn(`Skipped ${id}: the ID already exists.`); skipped++; continue; }
    done.push([id, name, klass || '', password]);
  }
  await repo.audit({at: Date.now(), event: 'import', count: done.length - 1, skipped});
  writeFileSync(out, done.map(r => r.map(csvCell).join(',')).join('\n') + '\n', {mode: 0o600});
  console.log(`Enrolled ${done.length - 1} students (${skipped} skipped). Passwords written to ${out}; share them privately, then delete the file.`);
} else if (action === 'class') {
  const [id, klass] = args;
  if (!validId(id) || !validClass(klass)) throw new Error('Usage: npm run enroll -- class STUDENT_ID [CLASS]');
  if ((await repo.user(id))?.role !== 'student') throw new Error('No student has this ID.');
  await repo.setClass(id, klass ?? null);
  await repo.audit({at: Date.now(), event: 'class', user: id, class: klass ?? null});
  console.log(klass ? `${id} is now in class ${klass}.` : `${id} has no class.`);
} else if (action === 'password') {
  const [id] = args;
  if (!await repo.user(id)) throw new Error('Usage: npm run enroll -- password ID   (the ID must exist)');
  const password = checkPassword(await askPassword());
  await repo.setPassword(id, hashPassword(password));
  await repo.audit({at: Date.now(), event: 'password', user: id});
  console.log(`New password for ${id}: ${password} (their other sessions were signed out)`);
} else if (action === 'demo') {
  // A demonstration class with solved puzzles, for showing the teacher dashboard. Never on a live database.
  if (process.env.DATABASE_URL && !args.includes('--yes-hosted')) throw new Error('Refusing to add demo data to the hosted database (add --yes-hosted to force).');
  const names = ['Jordan Kells', 'Maya Chen', 'Dante Price', 'Laila Monroe', 'Elias Grant', 'Hana Voss', 'Malik Reed', 'Sofia Duran', 'Omar Haddad', 'Priya Nair',
    'Lucas Ferreira', 'Amara Okafor', 'Noah Bennett', 'Yuki Tanaka', 'Isla Murray', 'Ravi Patel', 'Zara Hussain', 'Ethan Cole', 'Mei Lin', 'Carlos Mendez'];
  const password = process.env.RS_PASSWORD || generated();
  const {score, tierOf, BANK_OFFSET} = await import('./core.mjs');
  const bank = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'private/puzzles.json'), 'utf8'));
  let s = 11; const R = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  if (await repo.addUser({id: 'TEACHER01', name: 'Prof. Demetrius G', role: 'teacher', passwordHash: hashPassword(password)})) console.log('Teacher TEACHER01');
  const now = Date.now();
  for (let i = 0; i < names.length; i++) {
    const id = `AS4TG-${1001 + i}`, klass = i % 2 ? 'Beta' : 'Alpha';
    if (!await repo.addUser({id, name: names[i], role: 'student', class: klass, passwordHash: hashPassword(password)})) continue;
    const played = i === 0 ? 0 : Math.floor(2 + R() * 40); let t = now - (3 + R() * 20) * 864e5;
    for (let n = 1; n <= played; n++) {
      const target = tierOf(n).seconds, skill = .55 + R() * .45, total = bank[n - 1].size * bank[n - 1].categories.length, wrong = R() < .35 ? Math.min(total, 2 * Math.floor(1 + R() * 2)) : 0, correct = total - wrong;
      const activeMs = target * (.45 + (1.1 - skill) * 1.2) * 1000; t += (2 + R() * 30) * 6e4;
      const a = {id: randomBytes(16).toString('hex'), user: id, puzzleId: n + BANK_OFFSET, status: 'active', startedAt: t, targetSeconds: target, marks: {},
        hints: R() < .2 ? 1 : 0, hintLog: [], notes: '', reviews: R() < .5 ? 1 : 0, activeMs, running: false, lastAt: t, onBreak: false, submitTries: 0, commits: total + Math.floor(R() * 10)};
      const created = await repo.start(a);
      await repo.update(created, {status: 'complete', finishedAt: t + activeMs, result: score({correct, placements: total, activeMs, targetSeconds: target})});
    }
    console.log(`Student ${id} (${names[i]}, class ${klass}): ${played} puzzles played`);
  }
  console.log(`Demo password for every demo account: ${password}`);
} else {
  console.log(`Add an account:   npm run enroll -- add ID "Name" [student|teacher] [CLASS]
Import students:  npm run enroll -- import students.csv   (columns: id, name, class, password)
Set a class:      npm run enroll -- class STUDENT_ID [CLASS]   (leave out CLASS to remove it)
New password:     npm run enroll -- password ID
Demo class:       npm run enroll -- demo   (local data only)`);
}
