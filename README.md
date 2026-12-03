# AS4TG Peripheral Threshold: Logic Grid

A browser logic-grid game for AS4TG: 100 puzzles in three tiers (Reasoning Edition), one graded submission
per puzzle, plus an instructor dashboard. A student reads the evidence clues, places every item into an ordered slot on one
grid per category (MATCH or ELIMINATE), and submits once every item has its match. Grading is 90% accuracy and 10% active solving time.

## Run it on one computer

Requires Node.js 22 or newer.

```sh
npm install                                          # one small package (the hosted-database driver)
npm run enroll -- add TEACHER01 "Teacher Name" teacher
npm run enroll -- add AS4TG-1001 "Student Name" student Alpha
npm start                                            # http://127.0.0.1:3000
```

Leave the password empty when asked and a strong one is generated and printed. To try the dashboard with realistic data,
`npm run enroll -- demo` adds a teacher (TEACHER01) and 20 students in classes Alpha and Beta with solved puzzles.
It prints the shared demo password. Use it on local data only.

Stop the server before running `npm run enroll` (the data folder is locked while the server runs). Local data is kept in `data/`.

### Accounts

| Task | Command |
|---|---|
| Add a student or teacher | `npm run enroll -- add ID "Name" [student\|teacher] [CLASS]` |
| Import a class list | `npm run enroll -- import students.csv` (columns `id,name,class,password`; empty passwords are generated and written to `students-passwords.csv`) |
| Move a student to a class | `npm run enroll -- class ID CLASS` |
| New password (forgotten password) | `npm run enroll -- password ID` |

## Host it (Vercel + Neon Postgres)

1. Create a Neon database (or Vercel Postgres) and set `DATABASE_URL` on the Vercel project.
2. `vercel deploy --prod` from this folder. Static files come from `public/`. Every `/api/*` request runs `api/index.mjs`, which creates the tables on first use.
3. Enroll accounts against the hosted database: `vercel env pull .env.local`, then `DATABASE_URL=... npm run enroll -- add ...` (or `import`).

`private/puzzles.json` holds the solutions. It's bundled into the server function only, never served.

## How the game works

| Tier | Puzzles | Grids | Clues | Time target |
|---|---|---|---|---|
| Foundation | 1-35 | one category, 3 or 4 slots | about 3: is, not, either, before, next, adjacent | 4 min |
| Advanced | 36-70 | two linked categories, 4 or 5 slots | about 7: adds same slot, exact gap, between, exactly-one | 7 min |
| Elite | 71-100 | three linked categories, 5 or 6 slots | up to 17: adds if-then and if-and-only-if | 10 min |

Every category uses each slot once; items from different categories may share a slot. Each puzzle has exactly one solution
(`npm test` checks this by search).

**Rules, enforced by the server:**
- Puzzles unlock in order. A puzzle opens when the one before it is submitted.
- MATCH and ELIMINATE are a **draft**: saved, never judged, and free to change. Multi-category puzzles show one grid per category
  (tabs above the grid, or the `[` `]` keys) and a Timeline tab that reads the draft slot by slot.
- **Submit** needs a complete grid: one match per item, one item per slot in every category. An incomplete grid is refused with
  what is missing (nothing about correctness). A complete grid is graded once, right or wrong; the puzzle is then read-only and the next one unlocks.
- **AIA hints:** 3 per puzzle, staged by the server: (1) a strategy for the puzzle's kind of clue, (2) a clue to re-read where the draft
  still needs it, (3) the slots still possible for one item, worked out from the clues alone. None gives the full answer. Hints don't change the grade; teachers see the counts.
- **Active time** is kept by the server. The browser sends a heartbeat every 5 s while the puzzle is on screen and focused; the server adds at most 12 s per heartbeat, and only if the last one said "active".
  Breaks (TAKE A BREAK / RESUME SOLVING), hidden or unfocused windows, and time away don't count; opening a puzzle again after a reload stops the clock until the next heartbeat.
  Reading clues, Evidence Review and AIA guidance count as solving time. There is no countdown and nothing is blocked when the target is passed.
- **Notes:** the Evidence Review screen has personal notes, saved per puzzle. Its clue cards page through six at a time.

**Scoring:**
- accuracy = correct final placements ÷ all required placements (eliminations are drafting aids and don't count)
- time score = 100 within the target, then target ÷ active time
- **score = 90% accuracy + 10% time score**, rounded. Grades: A 90 · B 80 · C 70 · D 60 · F.
- Example: accuracy 100 and time score 50 give 95 (an A).

**Earlier bank.** Attempts are stored under puzzle number + 100 (`BANK_OFFSET` in `core.mjs`), so attempts at the first puzzle bank
(stored as 1-100) stay in the database untouched but never show up or block anything. Everyone starts the new bank at puzzle 1.

**Teacher portal** (10 screens): Teacher Dashboard / Overview, My Classes, Student Roster, Individual Performance, Puzzle Tracking, Gradebook, Class Reports, Active Time Settings and Audited Reset Requests. The TEACHER PORTAL button in the header opens a menu to every screen.
- **Dashboard / Overview** show students, who is active now, completions, average grade, recent activity and (for a class) the grade distribution. Open a class in My Classes to see that class only.
- **Gradebook** lists one puzzle for a class (accuracy, time score, final score, letter grade) with CSV export. **Class Reports** show accuracy and active-time trends for a date range, hint and clue-review use, and a student table (CSV download).
- **Resets** clear one puzzle for one student so it can be played again. A reason is required; the reference ticket is kept in the notes and the removed result stays in the audit log.
- **Active Time Settings**: the fixed 90/10 weights and tier benchmarks are shown; a longer target time can be saved for everyone, a class or one student. It applies to puzzles started afterwards. A student's own setting beats their class's, which beats one for everyone.

**Screens and devices.** Every screen is a fixed 1920×1080 stage scaled to fit the window. Desktops, laptops and tablets are the target; phones held upright see a "turn your device sideways" prompt.

## Rebuilding the data

The puzzle bank is built from the Reasoning Edition source file (`puzzles.json`, not included in this repository):

```sh
python3 -I tools/build_assets.py path/to/puzzles.json      # → private/puzzles.json
```

It checks the numbering, tiers, shape of every solution, and that the stored solution satisfies every clue.
`npm test` also checks by search that every puzzle has exactly one solution.

## Screen art

Screens are built from a UI kit of panels, buttons, tabs, the header, the AIA emblem and three backgrounds
(`public/assets/k/*.webp` and `public/kit.css`; 3-slice buttons scale with their height, 9-slice panels with `--k`).
All labels and numbers are live HTML on top, so every button's click area and hover glow are the button itself.
Icons are inline SVG (`ICO` in `app.js`).

Fonts (all SIL Open Font License): Montserrat, Open Sans, Exo, Tinos and Fira Sans / Fira Sans Condensed.

## Tests

`npm test` runs the rules (scoring, hints, time-target precedence, puzzle data) and the server end to end against both the local store and Postgres (PGlite).
The server checks cover solution secrecy, unlock order, the one graded attempt, the server clock (heartbeats, breaks, reloads), staged hints, concurrent starts and commits,
teacher-only access, resets and the login rate limit.

## Files

| Path | What |
|---|---|
| `core.mjs` | Tiers, scoring, grid checks, hints, active-time rules, time-target rules |
| `server.mjs` | HTTP API and static files; `npm start` runs it locally |
| `store.mjs` / `pg-store.mjs` | Local JSON store / Postgres store (same interface) |
| `enroll.mjs` | Account administration |
| `api/index.mjs` | Vercel function |
| `public/` | The game (`app.js`) and dashboard (`teacher.js`), UI kit (`assets/k`, `kit.css`), fonts, puzzle illustrations |
| `private/puzzles.json` | Puzzles with solutions (server only) |
| `tools/` | Puzzle data build script |
| `test/` | `npm test` |
