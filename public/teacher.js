'use strict';
/* AS4TG Peripheral Threshold: Logic Grid, teacher portal.
   Loaded after app.js and shares its globals (api, me, html, stage, S, box, modal, confirmBox, esc, pad2, pad3, failed, logout, $).
   Ten screens on the same fixed 1920x1080 stage as the game: Teacher Dashboard / Teacher Overview, My Classes, Student Roster, Individual Performance,
   Puzzle Tracking, Gradebook, Class Reports, Active Time Settings and Audited Reset Requests.
   Every number is computed from the server's /api/report; resets and time targets are server actions written to the audit log. */

/* ------------------------------------------------------------------ frames and controls */
// Chamfered cyan outline with gold corner brackets, drawn as SVG so it fits any size.
const opt = (list, val) => list.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}"${String(v) === String(val) ? ' selected' : ''}>${esc(l)}</option>`; }).join('');
const sel = (id, x, y, w, h, list, val, cls = '') => `<div class="tx-in ${cls}" style="${S(x, y, w, h)}"><select id="${id}" aria-label="${esc(id)}">${opt(list, val)}</select></div>`;
// Line chart with an area fill; points with a null value are skipped. pts: [{x: label, y: number|null}]

/* ------------------------------------------------------------------ data (from the server's /api/report) */
// rep: {tiers, puzzles, classes, students:[{id, name, class, attempts:[{puzzleId, status, correct, incorrect, hints, reviews, accuracy, timeScore, score, letter, activeSeconds, live, startedAt, finishedAt}]}]}
let rep = null, audits = [], N = 100, tview = 'dash', sessionTimer = 0;
const sessionStart = Date.now();
const tsel = {cls: '', student: null, puzzle: 1, ppage: 0, pdir: 1, q: '', cq: '', gpuz: 1, range: 'all', who: null};
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const grade = s => s >= 90 ? 'A' : s >= 80 ? 'B' : s >= 70 ? 'C' : s >= 60 ? 'D' : 'F';
const ms = s => { s = Math.round(s || 0); return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`; };
const pct = v => v == null ? '—' : Math.round(v) + '%';
const pct1 = v => v == null ? '—' : (Math.round(v * 10) / 10).toFixed(1) + '%';
const tierBy = n => rep.tiers.find(t => n >= t.from && n <= t.to);
const pzId = n => { const t = tierBy(n); return `PZ-${t.name[0]}${pad3(n - t.from + 1)}`; };
const className = c => c ? (/^class\b/i.test(c) ? c : 'Class ' + c) : 'All Classes';
const fdt = ts => ts ? new Date(ts).toLocaleString('en-CA', {year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false}).replace(',', '') : '—';
const when = ts => { const d = new Date(ts), today = new Date().toDateString() === d.toDateString(), t = d.toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});
  return (today ? 'Today, ' : d.toLocaleDateString('en-US', {month: 'short', day: 'numeric'}) + ', ') + t; };
const inClass = s => !tsel.cls || s.class === tsel.cls;
const matches = q => s => !q || (s.id + ' ' + (s.name || '')).toLowerCase().includes(q.toLowerCase());

// One row per student with every figure the screens need.
function roster(list = rep.students.filter(inClass)) {
  return list.map(s => {
    const at = s.attempts, done = at.filter(a => a.status === 'complete'), act = at.filter(a => a.status === 'active'), have = new Set(done.map(a => a.puzzleId));
    let cur = null;
    if (act.length) cur = Math.max(...act.map(a => a.puzzleId)); else if (at.length && have.size < N) { cur = 1; while (have.has(cur)) cur++; }
    const stamps = at.map(a => a.finishedAt || a.startedAt).filter(Boolean);
    return {id: s.id, name: s.name || '', class: s.class, at, done, act, cur, have,
      avg: mean(done.map(a => a.score)), acc: mean(done.map(a => a.accuracy)), sec: at.reduce((t, a) => t + (a.activeSeconds || 0), 0),
      hints: at.reduce((t, a) => t + (a.hints || 0), 0), reviews: at.reduce((t, a) => t + (a.reviews || 0), 0), wrong: at.reduce((t, a) => t + (a.incorrect || 0), 0),
      live: at.some(a => a.live), last: stamps.length ? Math.max(...stamps) : 0,
      status: done.length >= N ? 'COMPLETED' : at.length ? 'IN PROGRESS' : 'NOT STARTED'};
  });
}
function totals(R) {
  const done = R.reduce((t, r) => t + r.done.length, 0), prog = R.reduce((t, r) => t + r.act.length, 0), all = R.length * N, scores = R.flatMap(r => r.done.map(a => a.score));
  return {students: R.length, active: R.filter(r => r.live).length, done, prog, none: Math.max(0, all - done - prog), all, avg: mean(scores),
    dist: ['A', 'B', 'C', 'D', 'F'].map(g => scores.filter(s => grade(s) === g).length), activeSec: R.reduce((t, r) => t + r.sec, 0)};
}
// Latest events: a graded puzzle, or one in progress; plus teacher resets.
function events(R, n) {
  const ev = R.flatMap(r => r.at.map(a => a.status === 'complete' ? {t: a.finishedAt, id: r.id, n: a.puzzleId, kind: 'done', a} : {t: a.startedAt, id: r.id, n: a.puzzleId, kind: 'start', a}));
  const ids = new Set(R.map(r => r.id));
  for (const e of audits) if (e.event === 'reset' && ids.has(e.whoId)) ev.push({t: e.at, id: e.whoId, n: e.from, kind: 'reset'});
  return ev.sort((a, b) => b.t - a.t).slice(0, n);
}
function download(name, rows) {
  const csv = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], {type: 'text/csv'})); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ------------------------------------------------------------------ shell: header, navigation, routing */
const NAV = [['dash', 'Overview', 'home'], ['classes', 'My Classes', 'users'], ['students', 'Students', 'person'], ['puzzles', 'Puzzle Progress', 'flag'], ['grades', 'Gradebook', 'doc'],
  ['reports', 'Reports', 'bars'], ['time', 'Time Settings', 'timer'], ['resets', 'Reset Requests', 'reset']];
const ROUTE = {dash: () => tsel.cls ? vOverview() : vDash(), classes: vClasses, students: vRoster, profile: vProfile, puzzles: vPuzzles, grades: vGrades, reports: vReports, time: vTime, resets: vResets};

function menu() {
  if ($('.tx-menu')) return $('.tx-menu').remove();
  const el = document.createElement('div'); el.className = 'tx-menu';
  const items = [...NAV.map(([k, l, ic]) => [k, l, TICO[ic] || 'home']), ['help', 'Help / Guide', 'help'], ['out', 'Log Out', 'out']];
  el.innerHTML = `<div class="box" role="menu"><i class="kp panel_main" style="position:absolute;inset:0;--k:.26"></i><h3>Teacher Portal</h3>` +
    items.map(([k, l, ic]) => `<button data-v="${k}" role="menuitem">${ico(ic, 30)}<span>${l}</span></button>`).join('') + '</div>';
  el.onclick = e => {
    const v = e.target.closest('button')?.dataset.v; if (e.target === el) return el.remove();
    if (!v) return; el.remove();
    if (v === 'out') logout(); else if (v === 'help') tHelp(); else teacher(v);
  };
  document.querySelector('.stage').appendChild(el); el.querySelector('button').focus();
}
const TICO = {home: 'home', users: 'users', person: 'person', flag: 'puzzle', doc: 'book', bars: 'bars', timer: 'timer', reset: 'reset'};
function tHelp() {
  modal('Teacher Guide', 'Overview shows the whole school or, once you open a class in My Classes, that class. Students lists the roster and opens each student\'s profile. ' +
    '<b>Reset Requests</b> clears one student\'s attempt at one puzzle so it can be played again; the reason is required and the old result stays in the audit log. ' +
    '<b>Time Settings</b> sets a longer target time for a student, a class or everyone; it applies to puzzles started afterwards. Accounts are created with the enroll tool (see README).');
}
async function teacher(view) {
  tview = view || tview || 'dash';
  try {
    [rep, audits] = await Promise.all([api('report'), api('admin/audit').then(v => v.entries)]);
  } catch (e) { return failed(e); }
  N = rep.puzzles.length;
  if (tsel.cls && !rep.classes.includes(tsel.cls)) tsel.cls = '';
  if (!rep.students.some(s => s.id === tsel.student)) tsel.student = rep.students[0]?.id ?? null;
  (ROUTE[tview] || vDash)();
}
async function post(path, body, done) {
  try { const v = await api(path, body); await teacher(tview); done && done(v); } catch (e) { failed(e); }
}
const classPick = (id, x, y, w, h) => sel(id, x, y, w, h, [['', 'All Classes'], ...rep.classes.map(c => [c, className(c).toUpperCase()])], tsel.cls);
const bindClass = id => { const s = $('#' + id); if (s) s.onchange = () => { tsel.cls = s.value; tsel.ppage = 0; teacher(tview === 'dash' ? 'dash' : tview); }; };

/* ------------------------------------------------------------------ screen shell
   tshell() draws the screen and binds the header (TEACHER PORTAL opens the menu) and each nav button. */
// the seven-tab teacher navigation (Time Settings, Reset Requests, Reports, Gradebook)
const TABS7 = [['dash', 'Overview', 'home', 232], ['students', 'Students', 'users', 236], ['puzzles', 'Puzzles', 'puzzle', 214], ['grades', 'Gradebook', 'bars', 250],
  ['reports', 'Reports', 'clip', 226], ['time', 'Time Settings', 'timer', 286], ['resets', 'Reset Requests', 'reset', 300]];
function topnav(active, y = 126, h = 54) {
  let x = 52;
  return TABS7.map(([k, l, ic, w]) => { const b = KB('n_' + k, k === active ? 'btn_navy_on' : 'btn_navy', x, y, w, h, l, {size: 26, icon: ico(ic, 28), cls: 'tab tx'}); x += w + 12; return b; }).join('');
}
// the side navigation of the Teacher Dashboard / Overview: [view, label, icon]
function sidenav(items, active, x, y, w, h, pitch, size = 31) {
  return items.map(([k, l, ic], i) => KB('n_' + k, k === active ? 'btn_navy_on' : 'btn_navy', x, y + i * pitch, w, h, l, {size, icon: ico(ic, size + 12), cls: 'tab tx side'})).join('');
}
function tshell(k, inner, o = {}) {
  html(scene(o.bg || 'bg_teacher', KH('TEACHER PORTAL', true, 'tMenu') + (o.top ? topnav(o.top) : '') + inner, 'dim tx-k'));
  document.querySelectorAll('button[id^="n_"]').forEach(b => { b.onclick = () => teacher(b.id.slice(2).replace(/2$/, '')); });
  $('#tMenu').onclick = menu;
  clearInterval(sessionTimer);
}
const tico2 = (n, x, y, s, st = '') => `<span class="t" style="${S(x, y, s, s)}${st ? ';' + st : ''}">${ico(n, s)}</span>`;
const tline = (x, y, w) => `<i class="tline" style="${S(x, y, w, 2)}"></i>`, tvline = (x, y, h) => `<i class="tline v" style="${S(x, y, 2, h)}"></i>`;
const TT = (x, y, w, h, text, cls = '', st = '') => T(x, y, w, h, text, 'tx ' + cls, st);
const rchip = (x, y, w, h, text, kind) => `<div class="rchip ${kind}" style="${S(x, y, w, h)}">${text}</div>`;
// a table body drawn over painted rows: rows = [[cell...]], cols = [[x, w, align]], ys = row tops, h = row height
const trows = (rows, cols, ys, h, st = '') => rows.slice(0, ys.length).map((r, i) => r.map((c, j) => { const [x, w, al] = cols[j];
  return c == null ? '' : typeof c === 'object' ? c.html.replace('%Y', ys[i]) : TT(x, ys[i], w, h, c, al || '', 'overflow:hidden;text-overflow:ellipsis;' + st); }).join('')).join('');

/* ------------------------------------------------------------------ Teacher Dashboard (all classes) */
function vDash() {
  const R = roster(), t = totals(R), ev = events(R, 5), P1 = v => pct1(t.all ? 100 * v / t.all : 0);
  const rows = ev.map(e => [esc(e.id), e.kind === 'done' ? `Completed Puzzle ${pad2(e.n)}` : e.kind === 'reset' ? `Reset, Puzzle ${pad2(e.n)}` : `Puzzle ${pad2(e.n)} Attempt`,
    {html: e.kind === 'done' ? rchip(1532, '%Y', 120, 30, `${e.a.letter} &middot; ${e.a.score}`, e.a.score >= 70 ? 'ok' : 'bad') : e.kind === 'reset' ? rchip(1532, '%Y', 120, 30, 'Reset', 'bad') : rchip(1532, '%Y', 120, 30, 'In progress', 'info')},
    e.a ? hms(e.a.activeSeconds) : '—']);
  const avg = t.avg ?? 0, C = 2 * Math.PI * 104;
  const tile = (x, w, icon, label, v) => KP('panel_main', x, 205, w, 132, {k: .24}) + tico2(icon, x + 30, 236, 76, 'color:#5fe8ff') + TT(x + 128, 220, w - 136, 40, label, '', `font-size:${label.length > 14 ? 28 : 32}px;font-weight:600`) +
    TT(x + 140, 252, w - 150, 70, v, '', 'font-size:64px;font-weight:700');
  const side = [['dash', 'Overview', 'grid'], ['students', 'Students', 'users'], ['puzzles', 'Puzzles', 'puzzle'], ['grades', 'Gradebook', 'book'], ['reports', 'Reports', 'bars'],
    ['time', 'Time', 'timer'], ['time2', 'Settings', 'gear'], ['resets', 'Reset Requests', 'reset']];
  tshell('tdash',
    KT('TEACHER DASHBOARD', 44, 128, 696, 58, 34).replace('class="kb ribbon ttl"', 'class="kb ribbon ttl" data-left') +
    KP('panel_main', 36, 202, 316, 798, {k: .26}) + sidenav(side, 'dash', 54, 232, 282, 70, 83) +
    tile(370, 358, 'users', 'Students', t.students) + tile(750, 354, 'pulse', 'Active', t.active) + tile(1126, 372, 'puzzle', 'Completed Puzzles', t.done.toLocaleString()) + tile(1522, 362, 'bars', 'Class Average', pct(t.avg)) +
    KP('panel_main', 370, 364, 690, 358, {k: .26}) + TT(406, 370, 620, 52, 'Class Progress Summary', '', 'font-size:38px;font-weight:600') +
    `<svg style="${S(398, 452, 258, 258)}" viewBox="0 0 258 258"><circle cx="129" cy="129" r="104" fill="none" stroke="#0b4a63" stroke-width="22"/><circle cx="129" cy="129" r="104" fill="none" stroke="#3ff3ff" stroke-width="22" stroke-dasharray="${C * avg / 100} ${C}" transform="rotate(-90 129 129)" filter="drop-shadow(0 0 6px #2ce6ff)"/></svg>` +
    TT(398, 530, 258, 66, pct(t.avg), 'c', 'font-size:60px;font-weight:700') + TT(398, 592, 258, 56, 'Class<br>Average', 'c w', 'font-size:26px;font-weight:500;line-height:1') +
    KP('panel_card', 666, 452, 378, 236, {k: .16}) + [510, 568, 626].map(y => tline(680, y, 350)).join('') +
    ['Total Puzzles', 'Completed', 'In Progress', 'Not Started'].map((l, i) => TT(684, [461, 516, 575, 631][i], 220, 44, l, '', 'font-size:28px;font-weight:500')).join('') +
    [t.all.toLocaleString(), `${t.done.toLocaleString()} (${P1(t.done)})`, `${t.prog} (${P1(t.prog)})`, `${t.none.toLocaleString()} (${P1(t.none)})`].map((v, i) => TT(800, [461, 516, 575, 631][i], 230, 44, v, 'r', 'font-size:28px;font-weight:500')).join('') +
    KP('panel_main', 1082, 364, 804, 358, {k: .26}) + TT(1118, 370, 700, 52, 'Recent Activity', '', 'font-size:38px;font-weight:600') +
    TT(1118, 428, 150, 36, 'Student ID', '', 'font-size:24px') + TT(1272, 428, 250, 36, 'Activity', '', 'font-size:24px') + TT(1530, 428, 120, 36, 'Result', 'c', 'font-size:24px') + TT(1683, 428, 180, 36, 'Active Time (Total)', 'c', 'font-size:24px') +
    tline(1106, 466, 756) + [512, 554, 596, 638, 680].map(y => tline(1106, y, 756)).join('') +
    (rows.length ? trows(rows, [[1118, 150], [1272, 256], [0, 0], [1700, 160, 'c']], [470, 513, 556, 598, 640], 40, 'font-size:24px;font-weight:500') : TT(1120, 480, 740, 40, 'No activity yet.', 'c dim', 'font-size:26px')) +
    KP('panel_main', 370, 750, 650, 246, {k: .26}) + TT(406, 754, 600, 52, 'Grading Configuration', '', 'font-size:38px;font-weight:600') +
    tico2('target', 418, 830, 52) + TT(494, 826, 240, 58, 'Accuracy', '', 'font-size:34px;font-weight:500') + tvline(745, 826, 60) + TT(770, 826, 180, 58, '90%', 'r', 'font-size:42px;font-weight:700') +
    tline(400, 896, 600) + tico2('clock', 418, 912, 52) + TT(494, 908, 240, 58, 'Active Time', '', 'font-size:34px;font-weight:500') + tvline(745, 908, 60) + TT(770, 908, 180, 58, '10%', 'r', 'font-size:42px;font-weight:700') +
    KP('panel_main', 1040, 750, 846, 246, {k: .26}) + TT(1076, 754, 600, 52, 'Policies &amp; Status', '', 'font-size:38px;font-weight:600') +
    [['Grading:', '90% accuracy / 10% active time'], ['Attempt Policy:', 'One graded attempt per puzzle'], ['Resets:', 'Only authorized resets, fully audited (logged)']].map(([b, t2], i) =>
      tico2('okc', 1100, 822 + i * 54, 40, 'color:#43e08a') + TT(1172, 818 + i * 54, 690, 48, `<b style="font-weight:700">${b}</b>&nbsp;${t2}`, '', 'font-size:30px;font-weight:500') + (i < 2 ? tline(1080, 868 + i * 54, 780) : '')).join(''));
}

/* ------------------------------------------------------------------ Teacher Overview (one class) */
function vOverview() {
  const R = roster(), t = totals(R), ev = events(R, 3), max = Math.max(1, ...t.dist), share = t.all ? 100 * t.done / t.all : 0;
  const rows = ev.map(e => [esc(e.id), e.kind === 'done' ? `Puzzle${pad3(e.n)} completed` : e.kind === 'reset' ? `Reset granted (Puzzle${pad3(e.n)})` : `Puzzle${pad3(e.n)} started`, when(e.t)]);
  const bars = t.dist.map((v, i) => { const h = Math.max(3, Math.round(84 * v / max)), x = 467 + i * 124;
    return `<div class="gbar" style="${S(x, 739 - h, 78, h)}" title="${v}"></div>`; }).join('');
  const side = [['dash', 'Overview', 'home'], ['classes', 'My Classes', 'users'], ['students', 'Students', 'person'], ['puzzles', 'Puzzle Progress', 'puzzle'], ['grades', 'Gradebook', 'book'],
    ['reports', 'Reports', 'bars'], ['time', 'Time Settings', 'gear'], ['resets', 'Reset Requests', 'reset']];
  const tile = (x, w, label, v) => KP('panel_main', x, 294, w, 120, {k: .22}) + TT(x, 304, w, 40, label, 'c', 'font-size:30px;font-weight:600') + TT(x, 332, w, 82, v, 'c ser', 'font-size:68px;font-weight:700');
  const qa = (id, x, y, w, label, ic) => KB(id, 'btn_navy_gold', x, y, w, 64, label, {size: 26, icon: ico(ic, 34), cls: 'tx'});
  tshell('tover',
    KP('panel_main', 22, 148, 306, 900, {k: .26}) + sidenav(side, 'dash', 34, 200, 282, 68, 78, 29) +
    TT(360, 140, 760, 74, 'TEACHER OVERVIEW', 'ser', 'font-size:62px;font-weight:700;letter-spacing:.02em') +
    `<div class="kb btn_navy tsel" style="${S(370, 218, 340, 52)};--h:${[370, 218, 340, 52][3]}">${classPick('ovCls', 0, 0, 340, 52).replace('class="tx-in ', 'class="tx-in pl ')}</div>` +
    KB('ovSwitch', 'btn_navy_gold', 752, 218, 242, 52, 'SWITCH CLASS', {size: 25, cls: 'tx'}) + tvline(1030, 218, 52) +
    TT(1060, 222, 600, 46, `Showing ${esc(className(tsel.cls))} only`, '', 'font-size:29px;font-weight:500') +
    tile(358, 366, 'STUDENTS', t.students) + tile(744, 366, 'ACTIVE NOW', t.active) + tile(1130, 376, 'PUZZLES COMPLETED', t.done.toLocaleString()) + tile(1524, 376, 'AVERAGE GRADE', pct(t.avg)) +
    KP('panel_main', 358, 438, 750, 350, {k: .24}) + TT(386, 442, 600, 50, 'CLASS PROGRESS', '', 'font-size:34px;font-weight:600') +
    TT(390, 500, 520, 44, 'Total possible student-puzzle completions:', '', 'font-size:26px;font-weight:500') +
    TT(830, 490, 260, 54, `${t.done.toLocaleString()} / ${t.all.toLocaleString()}`, 'r', 'font-size:36px;font-weight:600') +
    BAR(390, 549, 615, 26, share) + TT(1020, 540, 80, 44, `&asymp; ${Math.round(share)}%`, '', 'font-size:26px;font-weight:500') +
    tline(380, 594, 706) + TT(390, 598, 420, 40, 'GRADE DISTRIBUTION', '', 'font-size:28px;font-weight:600') +
    tvline(425, 642, 100) + tline(425, 741, 654) + bars + ['A', 'B', 'C', 'D', 'F'].map((g, i) => TT(467 + i * 124, 744, 78, 36, g, 'c', 'font-size:28px;font-weight:600')).join('') +
    KP('panel_main', 1132, 438, 768, 350, {k: .24}) + TT(1160, 442, 600, 50, 'RECENT ACTIVITY', '', 'font-size:34px;font-weight:600') +
    KP('panel_card', 1150, 506, 732, 202, {k: .14}) + TT(1175, 508, 160, 40, 'STUDENT ID', '', 'font-size:25px;font-weight:600') + TT(1356, 508, 200, 40, 'EVENT', '', 'font-size:25px;font-weight:600') +
    TT(1680, 508, 160, 40, 'TIME', '', 'font-size:25px;font-weight:600') + [550, 602, 653].map(y => tline(1154, y, 724)).join('') + tvline(1332, 552, 152) + tvline(1655, 552, 152) +
    (rows.length ? trows(rows, [[1176, 150], [1356, 296], [1680, 196]], [553, 604, 655], 44, 'font-size:24px;font-weight:500') : TT(1160, 600, 700, 44, 'No activity yet.', 'c dim', 'font-size:26px')) +
    KP('panel_main', 358, 812, 854, 238, {k: .24}) + TT(386, 814, 600, 50, 'QUICK ACTIONS', '', 'font-size:34px;font-weight:600') +
    qa('qStu', 378, 882, 392, 'VIEW STUDENTS', 'users') + qa('qGra', 788, 882, 404, 'OPEN GRADEBOOK', 'book') + qa('qRep', 378, 966, 392, 'VIEW REPORTS', 'bars') + qa('qRes', 788, 966, 404, 'REVIEW RESET REQUESTS', 'reset') +
    KP('panel_main', 1240, 812, 660, 238, {k: .24}) + TT(1270, 814, 600, 50, 'SETTINGS', '', 'font-size:34px;font-weight:600') +
    ['90% ACCURACY / 10% ACTIVE TIME', 'Elapsed solving time — no countdown', 'One graded attempt per puzzle', 'Teacher-only audited resets'].map((x, i) =>
      `<i class="tdot" style="${S(1276, 880 + i * 42, 12, 12)}"></i>` + TT(1310, 866 + i * 42, 560, 40, x, '', 'font-size:26px;font-weight:500') + tline(1268, 906 + i * 42, 600)).join(''),
    {bg: 'bg_teacher'});
  bindClass('ovCls');
  $('#ovSwitch').onclick = () => teacher('classes');
  $('#qStu').onclick = () => teacher('students'); $('#qGra').onclick = () => teacher('grades'); $('#qRep').onclick = () => teacher('reports'); $('#qRes').onclick = () => teacher('resets');
}

/* ------------------------------------------------------------------ My Classes */
const CLS_CARDS = [91, 689, 1263], CLS_W = [567, 541, 561];
const CLS_TABS = [['dash', 84, 255], ['students', 358, 200], ['puzzles', 581, 269], ['grades', 870, 217], ['reports', 1107, 177], ['time', 1306, 251], ['resets', 1579, 260]];
function vClasses() {
  const keys = rep.classes.length ? rep.classes : [''], q = tsel.cq.toLowerCase();
  const list = keys.filter(c => !q || className(c).toLowerCase().includes(q)), pages = Math.max(1, Math.ceil(list.length / 3));
  tsel.cpage = Math.max(0, Math.min(pages - 1, tsel.cpage || 0));
  const count = c => rep.students.filter(s => !c || s.class === c).length;
  const cards = [0, 1, 2].map(i => { const c = list[tsel.cpage * 3 + i], x = CLS_CARDS[i], w = CLS_W[i];
    if (c === undefined) return KP('panel_main', x, 412, w, 336, {cls: 'ghost'}) + TT(x, 520, w, 60, i === 0 && !list.length ? 'No class matches.' : '', 'c dim', 'font-size:30px');
    const on = tsel.cls === c && c !== '';
    return KP('panel_main', x, 412, w, 336, {cls: on ? 'hot' : ''}) + `<button class="cardsel" id="cc${i}" data-c="${esc(c)}" aria-label="Select ${esc(className(c))}" style="${S(x + 8, 420, w - 16, 132)}"></button>` +
      T(x, 432, w, 66, esc(className(c).toUpperCase()), 'c mo', 'font-size:54px;font-weight:800') +
      T(x, 500, w, 44, `${count(c)} student${count(c) === 1 ? '' : 's'}`, 'c mo', 'font-size:34px;font-weight:500') +
      KB('co' + i, 'btn_navy_gold', x + Math.round(w / 2) - 186, 562, 372, 70, 'OPEN CLASS', {size: 36, label: `Open ${className(c)}`, attrs: `data-c="${esc(c)}"`}) +
      HR(x + 48, 658, w - 96) + tvline(x + Math.round(176 * w / 541), 680, 34) + tvline(x + Math.round(370 * w / 541), 680, 34) +
      [['students', 40, 130, 'Students'], ['grades', 212, 152, 'Gradebook'], ['reports', 400, 112, 'Reports']].map(([v, dx, lw, l]) =>
        `<button class="lnk tlnk" id="cl${i}${v}" data-c="${esc(c)}" data-v="${v}" style="${S(Math.round(x + dx * w / 541), 672, lw, 46)}">${l}</button>`).join('');
  }).join('');
  const pager = pages > 1 ? KB('cpPrev', 'btn_navy', 1290, 1012, 46, 46, ico('chevL', 28), {label: 'Previous classes', disabled: !tsel.cpage, st: 'padding:0'}) + TT(1336, 1012, 90, 46, `${tsel.cpage + 1} / ${pages}`, 'c', 'font-size:24px') +
    KB('cpNext', 'btn_navy', 1426, 1012, 46, 46, ico('chevR', 28), {label: 'More classes', disabled: tsel.cpage >= pages - 1, st: 'padding:0'}) : '';
  const CL = {dash: 'Dashboard', students: 'Students', puzzles: 'Puzzle Progress', grades: 'Gradebook', reports: 'Reports', time: 'Time Settings', resets: 'Reset Requests'};
  tshell('tcls',
    HR(430, 196, 190) + HR(1300, 196, 190) + T(560, 136, 800, 96, 'MY CLASSES', 'c mo', 'font-size:88px;font-weight:800') +
    T(460, 230, 1000, 50, 'Select a class to view its students and results.', 'c mo', 'font-size:36px;font-weight:500') +
    KR('btn_navy', 156, 312, 778, 66) + tico2('search', 180, 326, 40) +
    `<input class="fi tfi" id="clQ" placeholder="Search classes" value="${esc(tsel.cq)}" autocomplete="off" aria-label="Search classes" style="${S(232, 320, 690, 52)}">` +
    KR('btn_navy', 1262, 312, 504, 66) + T(1298, 318, 400, 54, 'Current term', 'mo', 'font-size:32px;font-weight:500') + tico2('chevR', 1712, 326, 38, 'transform:rotate(90deg);color:#5fe8ff') + cards +
    KP('panel_main', 44, 782, 1830, 224) + `<i class="tbarl" style="${S(98, 806, 6, 52)}"></i>` +
    T(124, 798, 1300, 60, `SELECTED CLASS: ${esc(className(tsel.cls).toUpperCase())}`, 'mo', 'font-size:44px;font-weight:800') +
    KB('clSwitch', 'btn_navy_gold', 1502, 804, 330, 58, 'SWITCH CLASS', {size: 32}) + HR(96, 878, 1736) +
    CLS_TABS.map(([k, x, w]) => KB('c_' + k, k === 'dash' ? 'btn_navy_on' : 'btn_navy', x, 904, w, 60, CL[k], {size: 30, cls: 'tab'})).join('') +
    T(560, 1012, 800, 46, `${list.length} class${list.length === 1 ? '' : 'es'} &middot; names and counts come from enrolment`, 'c os', 'font-size:24px;font-weight:600') + pager);
  $('#clQ').oninput = e => { tsel.cq = e.target.value; tsel.cpage = 0; const pos = e.target.selectionStart; vClasses(); const i = $('#clQ'); i.focus(); i.setSelectionRange(pos, pos); };
  document.querySelectorAll('button[id^="co"]').forEach(b => b.onclick = () => { tsel.cls = b.dataset.c; teacher('dash'); });
  document.querySelectorAll('.tlnk').forEach(a => a.onclick = () => { tsel.cls = a.dataset.c; teacher(a.dataset.v); });
  document.querySelectorAll('.cardsel').forEach(c => c.onclick = () => { tsel.cls = c.dataset.c; vClasses(); });
  CLS_TABS.forEach(([k]) => $('#c_' + k).onclick = () => teacher(k));
  $('#clSwitch').onclick = () => { tsel.cls = ''; tsel.cq = ''; vClasses(); $('#clQ').focus(); };
  const pv = $('#cpPrev'), nx = $('#cpNext'); if (pv) pv.onclick = () => { tsel.cpage--; vClasses(); }; if (nx) nx.onclick = () => { tsel.cpage++; vClasses(); };
}

/* ------------------------------------------------------------------ Student Roster */
const ROS_COLS = [160, 414, 678, 975, 1213, 1484, 1760], ROS_ROWS = [501, 569, 633];
const spill = st => `<span class="spill ${st === 'COMPLETED' ? 'ok' : st === 'IN PROGRESS' ? 'info' : 'mute'}">${st}</span>`;
function vRoster() {
  const all = roster(), t = totals(all), full = rep.students.filter(inClass).length;
  const draw = () => {
    const list = all.filter(matches(tsel.q)), pages = Math.max(1, Math.ceil(list.length / 3));
    tsel.rpage = Math.max(0, Math.min(pages - 1, tsel.rpage || 0));
    const shown = list.slice(tsel.rpage * 3, tsel.rpage * 3 + 3);
    const cell = (j, y, html, st = '') => T(ROS_COLS[j], y, ROS_COLS[j + 1] - ROS_COLS[j], 64, html, 'c fs', 'font-size:29px;font-weight:600' + st);
    $('#rbody').innerHTML = shown.length ? shown.map((r, i) => { const y = ROS_ROWS[i] + 2;
      return cell(0, y, esc(r.id), ';font-weight:700') + cell(1, y, `${r.done.length} / ${N}`) + cell(2, y, r.cur ? 'Puzzle ' + r.cur : '&mdash;', ';font-weight:500') +
        cell(3, y, pct(r.avg)) + cell(4, y, spill(r.status)) + cell(5, y, '<u>VIEW PROFILE</u>&ensp;&rsaquo;', ';font-size:24px;font-weight:700') +
        `<button class="prow" id="rr${i}" data-id="${esc(r.id)}" aria-label="View profile of ${esc(r.id)}" style="${S(ROS_COLS[0] + 2, ROS_ROWS[i], ROS_COLS[6] - ROS_COLS[0] - 4, 64)}"></button>`; }).join('')
      : TT(160, 540, 1600, 60, 'No students match.', 'c dim', 'font-size:30px');
    const a = list.length ? tsel.rpage * 3 + 1 : 0, z = Math.min(list.length, tsel.rpage * 3 + 3);
    $('#rn').innerHTML = `Showing ${a}&ndash;${z} of ${list.length}`;
    $('#rpPrev').disabled = !tsel.rpage; $('#rpNext').disabled = tsel.rpage >= pages - 1;
    document.querySelectorAll('#rbody .prow').forEach(b => b.onclick = () => { tsel.student = b.dataset.id; tsel.prpage = null; teacher('profile'); });
  };
  const chev = d => `<svg viewBox="0 0 30 40"><path d="${d}" fill="none" stroke="#9ff2ff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const yel = t2 => `<b style="color:#ffd23c;font-weight:700">${t2}</b>`;
  tshell('tros',
    KT('STUDENT ROSTER', 150, 136, 670, 74, 42).replace('class="kb ribbon ttl"', 'class="kb ribbon ttl" data-left') +
    KP('panel_main', 128, 220, 1664, 512) + tico2('users', 182, 248, 72, 'color:#5fe8ff') +
    TT(272, 234, 960, 54, 'TEACHER-ONLY: STUDENT ROSTER', 'mo', 'font-size:42px;font-weight:800') + TT(272, 284, 960, 38, 'Manage class rosters and monitor student progress on the Logic Grid.', '', 'font-size:27px;font-weight:500') +
    KR('btn_navy_gold', 1434, 254, 326, 50, 'ROLE: TEACHER (ADMIN)', {size: 25, cls: 'tx'}) + HR(160, 336, 1600) +
    TT(172, 366, 270, 44, 'Search Student (ID)', '', 'font-size:30px;font-weight:600') + KR('btn_navy', 440, 364, 534, 48) + tico2('search', 458, 374, 28) +
    `<input class="fi tfi sm" id="rq" placeholder="Search by student ID (e.g., AS4TG-1001)" value="${esc(tsel.q)}" autocomplete="off" aria-label="Search by student ID" style="${S(496, 364, 470, 48)}">` +
    tvline(1020, 370, 36) + TT(1060, 366, 90, 44, 'Class', '', 'font-size:30px;font-weight:600') +
    `<div class="kb btn_navy tsel" style="${S(1150, 362, 306, 48)};--h:${[1150, 362, 306, 48][3]}">${classPick('rCls', 0, 0, 306, 48).replace('class="tx-in ', 'class="tx-in pl tx ')}</div>` +
    `<div class="t tx r" id="rn" style="${S(1468, 362, 216, 48)};font-size:26px;font-weight:500"></div>` +
    KB('rpPrev', 'btn_navy', 1694, 364, 42, 44, ico('chevL', 26), {label: 'Previous students', st: 'padding:0'}) + KB('rpNext', 'btn_navy', 1740, 364, 42, 44, ico('chevR', 26), {label: 'More students', st: 'padding:0'}) +
    KP('panel_card', 160, 448, 1600, 252, {k: .16}) + tline(164, 500, 1592) + tline(164, 567, 1592) + tline(164, 632, 1592) + ROS_COLS.slice(1, 6).map(x => tvline(x, 452, 244)).join('') +
    ['Student ID', 'Completed', 'Current Puzzle', 'Average', 'Status'].map((h, j) => TT(ROS_COLS[j], 452, ROS_COLS[j + 1] - ROS_COLS[j], 46, h, 'c', 'font-size:31px;font-weight:600')).join('') +
    `<div id="rbody" style="${S(0, 0, 1920, 1080)};pointer-events:none"></div>` +
    KP('panel_main', 36, 770, 576, 270, {k: .24}) + tico2('bars', 84, 790, 44, 'color:#5fe8ff') + TT(148, 784, 440, 50, 'CLASS OVERVIEW', 'mo', 'font-size:32px;font-weight:700') +
    KP('panel_card', 66, 842, 520, 190, {k: .14}) + [890, 936, 984].map(y => tline(70, y, 512)).join('') +
    ['Total Students', 'Completed (All Puzzles)', 'In Progress', 'Class Average'].map((l, i) => TT(88, [846, 894, 940, 988][i], 380, 38, l, '', 'font-size:28px;font-weight:500')).join('') +
    [full, all.filter(r => r.status === 'COMPLETED').length, all.filter(r => r.status === 'IN PROGRESS').length, pct(t.avg)].map((v, i) => TT(450, [846, 894, 940, 988][i], 118, 38, v, 'r', 'font-size:28px;font-weight:600')).join('') +
    KP('panel_main', 634, 770, 572, 270, {k: .24}) + tico2('clock', 690, 786, 44, 'color:#5fe8ff') + TT(754, 782, 440, 50, 'ACTIVE TIME (COUNT-UP)', 'mo', 'font-size:32px;font-weight:700') +
    TT(734, 826, 460, 66, 'Total active student time on Logic Grid<br>(for selected class)', 'w', 'font-size:26px;font-weight:500;line-height:1.15') +
    KR('btn_navy', 692, 902, 458, 106) + T(692, 904, 458, 76, hms(t.activeSec), 'c mo', 'font-size:62px;font-weight:800;letter-spacing:.02em') +
    TT(692, 972, 458, 30, 'HH&emsp;:&emsp;MM&emsp;:&emsp;SS', 'c', 'font-size:22px;font-weight:600') +
    KP('panel_main', 1228, 770, 656, 270, {k: .24}) + tico2('shield', 1284, 784, 46, 'color:#5fe8ff') + TT(1348, 780, 520, 50, 'ASSESSMENT &amp; RESET POLICY', 'mo', 'font-size:31px;font-weight:700') +
    [[852, 40, `${yel('One graded attempt')} policy per puzzle.`], [896, 76, `Resets are ${yel('authorized only')} (teacher-admin) and are ${yel('audited')} (logged with time and action).`], [970, 40, 'Resets cannot be performed by students.']].map(([y, h, x]) =>
      `<i class="tsq" style="${S(1278, y + 14, 12, 12)}"></i>` + TT(1308, y, 556, h, x, 'w top', 'font-size:27px;font-weight:500;line-height:1.2')).join(''));
  draw(); bindClass('rCls');
  $('#rq').oninput = e => { tsel.q = e.target.value; tsel.rpage = 0; draw(); };
  $('#rpPrev').onclick = () => { tsel.rpage--; draw(); }; $('#rpNext').onclick = () => { tsel.rpage++; draw(); };
}

/* ------------------------------------------------------------------ Individual Performance */
const PROF_TIERS = [[1000, 250], [1265, 245], [1525, 218]];
const PROF_COLS = [[82, 58], [140, 130], [270, 142], [412, 133], [545, 152], [697, 100], [797, 108]];
function vProfile() {
  const r = roster(rep.students.filter(s => s.id === tsel.student))[0];
  if (!r) return vRoster();
  const at = [...r.at].sort((a, b) => a.puzzleId - b.puzzleId), done = [...r.done].sort((a, b) => a.puzzleId - b.puzzleId);
  const pages = Math.max(1, Math.ceil(at.length / 12)); tsel.prpage = Math.max(0, Math.min(pages - 1, tsel.prpage ?? 0));
  const shown = at.slice(tsel.prpage * 12, tsel.prpage * 12 + 12);
  const tiers = rep.tiers.map((t, i) => {
    const [x, w] = PROF_TIERS[i], d = done.filter(a => a.puzzleId >= t.from && a.puzzleId <= t.to).length, n = t.to - t.from + 1;
    const open = t.from === 1 || r.have.has(t.from - 1) || r.at.some(a => a.puzzleId >= t.from && a.puzzleId <= t.to);
    const cur = open && (r.cur ? r.cur >= t.from && r.cur <= t.to : t.from === 1), k = cur ? 'tcur' : open ? 'topen' : 'tlock';
    return (k === 'tcur' ? KR('btn_navy_gold', x, 192, w, 126) : KR('btn_navy', x, 192, w, 126, '', {cls: k === 'tlock' ? 'dimk' : ''})) +
      (open ? '' : tico2('lock', x + 28, 206, 36, 'color:#c9d3e2') + KR('btn_navy', x + 14, 276, w - 28, 34, 'Locked', {size: 24, cls: 'tx'})) +
      TT(x + (open ? 46 : 72), 204, w - 90, 34, t.name, '', 'font-size:27px;font-weight:600') +
      TT(x + (open ? 46 : 72), 232, w - 90, 40, `${d} / ${n}`, '', 'font-size:28px;font-weight:600') +
      (open ? BAR(x + 42, 280, w - 136, 22, 100 * d / n) + TT(x + w - 92, 268, 64, 40, `${Math.round(100 * d / n)}%`, 'c', 'font-size:24px;font-weight:600') : '');
  }).join('');
  const rows = shown.map((a, i) => [pad2(tsel.prpage * 12 + i + 1), pzId(a.puzzleId), tierBy(a.puzzleId).name, a.status === 'complete' ? pct(a.accuracy) : '—', hms(a.activeSeconds), a.score ?? '—', a.letter ?? '—']);
  const ys = Array.from({length: 12}, (_, i) => Math.round(594 + i * 35.8));
  // accuracy trend over the last 12 completed puzzles, in the same style
  const pts = done.slice(-12), cx = i => 1075 + (pts.length > 1 ? i * 703 / Math.max(11, pts.length - 1) : 0), lo0 = Math.min(70, Math.floor(Math.min(100, ...pts.map(a => a.accuracy)) / 10) * 10), lo = lo0 < 40 ? Math.floor(lo0 / 20) * 20 : lo0, cy = v => 563 + (100 - Math.max(lo, Math.min(100, v))) / (100 - lo) * 155;
  const step = 100 - lo > 60 ? 20 : 10, ticks = Array.from({length: (100 - lo) / step + 1}, (_, k) => 100 - k * step);   // round values: 0-100 by 20, or by 10 above 40
  const line = pts.map((a, i) => `${cx(i).toFixed(1)},${cy(a.accuracy).toFixed(1)}`).join(' ');
  const chart = `<svg style="${S(0, 0, 1920, 1080)}" viewBox="0 0 1920 1080" class="tchart"><defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#15c6dc" stop-opacity=".55"/><stop offset="1" stop-color="#0a6b86" stop-opacity=".2"/></linearGradient></defs>` +
    ticks.map(v => `<text x="1040" y="${cy(v) + 7}" text-anchor="end">${v}%</text><line x1="1062" x2="1800" y1="${cy(v)}" y2="${cy(v)}" stroke="rgba(80,170,230,.18)"/>`).join('') +
    `<line x1="1062" x2="1062" y1="556" y2="${cy(lo)}" stroke="#4cc3ef" stroke-width="2"/><line x1="1062" x2="1806" y1="${cy(lo)}" y2="${cy(lo)}" stroke="#4cc3ef" stroke-width="2"/>` +
    (pts.length > 1 ? `<polygon points="${cx(0)},${cy(lo)} ${line} ${cx(pts.length - 1)},${cy(lo)}" fill="url(#ag)"/><polyline points="${line}" fill="none" stroke="#7ff6ff" stroke-width="4" stroke-linejoin="round" filter="drop-shadow(0 0 5px #39e6ff)"/>` : '') +
    pts.map((a, i) => `<circle cx="${cx(i)}" cy="${cy(a.accuracy)}" r="6" fill="#eaffff" stroke="#39e6ff" stroke-width="2"/><text x="${cx(i)}" y="${cy(lo) + 26}" text-anchor="middle">${a.puzzleId}</text>`).join('') +
    `<text x="1420" y="${cy(lo) + 52}" text-anchor="middle">Puzzle (completion order)</text><text x="1000" y="660" transform="rotate(-90 1000 660)" text-anchor="middle" class="ax">Accuracy</text>` +
    (pts.length ? '' : `<text x="1430" y="660" text-anchor="middle" class="ax">No completed puzzles yet.</text>`) + '</svg>';
  const chev = d => `<svg viewBox="0 0 30 40"><path d="${d}" fill="none" stroke="#9ff2ff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const idf = Math.min(62, Math.floor(240 / (r.id.length * .56)));
  const stat = (x, w, ic, label) => KP('panel_main', x, 352, w, 116, {k: .22}) + tico2(ic, x + 50, 380, 56, 'color:#5fe8ff') + TT(x + 120, label.includes('<br>') ? 356 : 364, w - 126, label.includes('<br>') ? 56 : 34, label, 'w', 'font-size:24px;font-weight:600;line-height:1');
  const ref = [['100%', '100% (Full Time)', 100, 'A'], ['90%', '100% (Full Time)', 91, 'A'], ['80%', '100% (Full Time)', 82, 'B']], RC = [[952, 120], [1072, 163], [1235, 90], [1325, 83]];
  tshell('tprof',
    KB('pBack', 'btn_navy_gold', 166, 120, 206, 46, '&lsaquo; ROSTER', {size: 28, label: 'Back to student roster'}) +
    KR('ribbon', 380, 118, 540, 50, 'INDIVIDUAL PERFORMANCE', {size: 30, cls: 'ttl'}) +
    KP('panel_main', 160, 184, 1600, 148, {k: .24}) + TT(204, 202, 220, 30, 'Student ID', '', 'font-size:26px;font-weight:500') + tvline(452, 206, 110) +
    TT(480, 200, 320, 32, 'Overall Progress', '', 'font-size:26px;font-weight:500') +
    TT(192, 226, 244, 74, esc(r.id), '', `font-size:${idf}px;font-weight:700`) + (r.name ? TT(192, 290, 244, 28, esc(r.name), 'dim', 'font-size:22px;font-weight:500') : '') +
    TT(474, 224, 420, 52, `<b style="font-size:40px">${r.done.length} / ${N}</b>&nbsp; Completed`, '', 'font-size:34px;font-weight:600') +
    BAR(480, 283, 415, 24, 100 * r.done.length / N) + TT(902, 268, 80, 48, `${Math.round(100 * r.done.length / N)}%`, '', 'font-size:28px;font-weight:600') + tiers +
    stat(148, 318, 'target', 'Accuracy') + stat(488, 314, 'timer', 'Total Active Time') + stat(826, 308, 'xc', 'Incorrect<br>Placements') + stat(1158, 304, 'bulb', 'Hints Used') + stat(1486, 290, 'book', 'Clue Reviews') +
    [[268, 394, pct(r.acc)], [594, 396, hms(r.sec)], [940, 410, r.wrong], [1278, 398, r.hints], [1606, 392, r.reviews]].map(([x, y, v]) => TT(x, y, 260, 56, v, '', 'font-size:50px;font-weight:700')).join('') +
    KP('panel_main', 66, 496, 850, 532, {k: .24}) + TT(100, 504, 500, 40, 'PUZZLE RECORD&nbsp;<span style="font-weight:500">(READ-ONLY)</span>', '', 'font-size:30px;font-weight:700') +
    TT(540, 500, 310, 40, `${at.length} Attempts (${r.done.length} / ${N} Completed)`, 'r', 'font-size:22px;font-weight:500') +
    (pages > 1 ? KB('prPrev', 'btn_navy', 852, 502, 28, 36, ico('chevL', 20), {label: 'Earlier attempts', disabled: !tsel.prpage, st: 'padding:0'}) + KB('prNext', 'btn_navy', 882, 502, 28, 36, ico('chevR', 20), {label: 'Later attempts', disabled: tsel.prpage >= pages - 1, st: 'padding:0'}) : '') +
    KP('panel_card', 78, 552, 826, 470, {k: .12}) + tline(82, 592, 818) + ys.slice(1).map(y => `<i class="tline faint" style="${S(82, y - 1, 818, 1)}"></i>`).join('') +
    ['#', 'Puzzle ID', 'Tier', 'Accuracy', 'Active Time', 'Score', 'Grade'].map((h, j) => TT(PROF_COLS[j][0], 556, PROF_COLS[j][1], 36, h, 'c', 'font-size:23px;font-weight:600')).join('') +
    (rows.length ? trows(rows, PROF_COLS.map(([x, w]) => [x, w, 'c']), ys, 36, 'font-size:23px;font-weight:400') : TT(84, 640, 820, 50, 'No attempts yet.', 'c dim', 'font-size:26px')) +
    KP('panel_main', 940, 496, 908, 282, {k: .22}) + TT(972, 502, 400, 40, 'ACCURACY TREND', '', 'font-size:30px;font-weight:700') + TT(1440, 504, 380, 36, 'Per Attempt (Completed Puzzles)', 'r', 'font-size:23px;font-weight:500') + chart +
    KP('panel_main', 940, 798, 480, 232, {k: .22}) + TT(968, 800, 440, 40, 'SAMPLE NUMERIC GRADES&nbsp;<span style="font-weight:500">(REFERENCE)</span>', '', 'font-size:25px;font-weight:700') +
    KP('panel_card', 952, 842, 456, 180, {k: .12}) + tline(956, 896, 448) + tline(956, 936, 448) + tline(956, 976, 448) + RC.slice(1).map(([x]) => tvline(x, 846, 172)).join('') +
    ['Accuracy', 'Active Time<br>(Completion)', 'Score', 'Grade'].map((h, j) => TT(RC[j][0], 846, RC[j][1], 50, h, 'c w', 'font-size:21px;font-weight:600;line-height:1')).join('') +
    ref.map((r2, i) => r2.map((v, j) => TT(RC[j][0], 900 + i * 40, RC[j][1], 34, v, 'c', 'font-size:22px;font-weight:600')).join('')).join('') +
    KP('panel_main', 1436, 798, 420, 232, {k: .22}) + tico2('info', 1466, 806, 34) + TT(1510, 802, 320, 40, 'POLICY &amp; NOTES', '', 'font-size:27px;font-weight:700') + tline(1460, 846, 372) +
    [[856, 'One graded attempt per puzzle.'], [884, 'No score editing.'], [912, 'Resets are authorized only and audited (recorded with user, time, and reason).'], [962, 'Active time is a count-up of total on-task time (e.g., 00:48:12), not a countdown.']].map(([y, x]) =>
      `<i class="tdot" style="${S(1462, y + 10, 9, 9)}"></i>` + TT(1480, y, 360, x.length > 40 ? 46 : 26, x, 'w top', 'font-size:20px;font-weight:500;line-height:1.15')).join(''));
  $('#pBack').onclick = () => teacher('students');
  const pv = $('#prPrev'), nx = $('#prNext'); if (pv) pv.onclick = () => { tsel.prpage--; vProfile(); }; if (nx) nx.onclick = () => { tsel.prpage++; vProfile(); };
}

/* ------------------------------------------------------------------ Puzzle Tracking */
const PT_COLS = [135, 296, 533, 798, 1055, 1340], PT_TABS = [[130, 433], [566, 416], [986, 360]];
function vPuzzles() {
  const R = roster(), cs = R.length, per = 10, pages = Math.ceil(N / per);
  const stat = n => {
    const at = R.map(r => r.at.find(a => a.puzzleId === n)).filter(Boolean), dn = at.filter(a => a.status === 'complete');
    return {n, tier: tierBy(n).name, comp: dn.length, prog: at.length - dn.length, none: cs - at.length, acc: mean(dn.map(a => a.accuracy)), med: median(dn.map(a => a.activeSeconds))};
  };
  const nums = Array.from({length: N}, (_, i) => i + 1); if (tsel.pdir < 0) nums.reverse();
  tsel.ppage = Math.max(0, Math.min(pages - 1, tsel.ppage));
  const slice = nums.slice(tsel.ppage * per, tsel.ppage * per + per), s1 = stat(tsel.puzzle), curTier = tierBy(slice[0] ?? 1).name;
  const tabs = rep.tiers.map((t, i) => { const [x, w] = PT_TABS[i], on = t.name === curTier;
    return KB('ptab' + i, on ? 'btn_navy_on' : 'btn_navy', x, 262, w, 64, `${t.name} (${t.from} – ${t.to})`, {size: 31, cls: 'tab tx ptab', label: `${t.name} puzzles`, attrs: `data-t="${t.from}"`}); }).join('');
  const ys = Array.from({length: 10}, (_, i) => Math.round(552 + i * 38.7));
  const rows = slice.map((n, i) => { const x = stat(n), y = ys[i];
    return (n === tsel.puzzle ? `<div class="psel" style="${S(137, y, 1201, 38)}"></div>` : '') +
      [pad3(n), x.tier, `${x.comp} / ${cs} (${cs ? pct1(100 * x.comp / cs) : '0.0%'})`, x.acc == null ? '—' : pct1(x.acc), x.med == null ? '—' : ms(x.med)]
        .map((v, j) => TT(PT_COLS[j], y, PT_COLS[j + 1] - PT_COLS[j], 38, v, 'c fs', 'font-size:23px;font-weight:400')).join('') +
      `<button class="prow" id="pr${n}" data-n="${n}" aria-label="Puzzle ${n}" style="${S(137, y, 1201, 38)}"></button>`; }).join('') +
    ys.slice(1).map(y => `<i class="rline" style="${S(137, y - 1, 1201, 1)}"></i>`).join('');
  // at most 7 slots between Prev and Next: 1 2 3 4 5 … 10 · 1 … 4 5 6 … 10 · 1 … 6 7 8 9 10
  const c = tsel.ppage, span = (a, b) => Array.from({length: b - a + 1}, (_, i) => a + i);
  const near = pages <= 7 ? span(0, pages - 1) : c <= 3 ? [...span(0, 4), pages - 1] : c >= pages - 4 ? [0, ...span(pages - 5, pages - 1)] : [0, c - 1, c, c + 1, pages - 1];
  let px = 1225 - (near.length + near.filter((p, i) => i && p > near[i - 1] + 1).length) * 52, pg = '', prev = -1;
  for (const p of near) { if (prev >= 0 && p > prev + 1) { pg += TT(px, 954, 52, 44, '&hellip;', 'c', 'font-size:26px'); px += 52; }
    pg += p === tsel.ppage ? KR('btn_navy_on', px + 4, 954, 42, 44, String(p + 1), {size: 24, st: 'padding:0'}) : `<button class="pnum" id="pg${p}" data-p="${p}" aria-label="Page ${p + 1}" style="${S(px, 954, 50, 44)}">${p + 1}</button>`; px += 52; prev = p; }
  const bul = (x, y, w, items, f = 24) => items.map(([dy, h, t2]) => `<i class="tsq" style="${S(x, y + dy + Math.round(f * .45), 10, 10)}"></i>` + TT(x + 22, y + dy, w, h, t2, 'w top', `font-size:${f}px;font-weight:500;line-height:1.15`)).join('');
  tshell('tpuz',
    KP('panel_main', 100, 146, 1720, 80, {k: .2}) + T(136, 154, 700, 62, 'PUZZLE TRACKING', 'mo', 'font-size:44px;font-weight:800') +
    KR('btn_navy', 1398, 160, 392, 52, 'READ-ONLY ANALYTICS', {size: 27, icon: ico('bars', 32), cls: 'tx'}) +
    KP('panel_main', 108, 250, 1254, 758, {k: .24}) + tabs +
    KP('panel_card', 134, 350, 1206, 124, {k: .18}) + tvline(645, 366, 96) +
    TT(162, 378, 470, 40, `Puzzle ${pad3(tsel.puzzle)} – Aggregate (${esc(tsel.cls ? className(tsel.cls) : 'All Classes')})`, '', 'font-size:30px;font-weight:600') +
    TT(162, 420, 470, 34, `Overall progress for Puzzle ${pad3(tsel.puzzle)} across assigned students.`, '', 'font-size:19px;font-weight:400') +
    [[680, 150, 'Assigned', 'users', '#5fe8ff'], [846, 152, 'In progress', 'reset', '#5fe8ff'], [1013, 152, 'Completed', 'okc', '#43e08a'], [1180, 150, 'Not started', 'timer', '#dfe8f5']].map(([x, w, l, ic, c]) =>
      KR('btn_navy', x, 364, w, 96) + TT(x, 368, w, 32, l, 'c', 'font-size:22px;font-weight:500') + tico2(ic, x + 18, 410, 40, `color:${c}`)).join('') +
    [[760, cs], [930, s1.prog], [1088, s1.comp], [1268, s1.none]].map(([x, v]) => TT(x - 8, 404, 70, 50, v, 'c', 'font-size:44px;font-weight:700')).join('') +
    KP('panel_card', 134, 500, 1206, 442, {k: .14}) + tline(138, 550, 1198) + PT_COLS.slice(1, 5).map(x => `<i class="tline faint" style="${S(x, 504, 1, 434)}"></i>`).join('') +
    `<button class="pnum" id="psort" aria-label="Sort puzzles" style="${S(140, 506, 150, 42)};justify-content:flex-start;padding-left:24px">Puzzle&ensp;${tsel.pdir > 0 ? '&#9650;' : '&#9660;'}</button>` +
    ['Difficulty', 'Completed', 'Mean accuracy', 'Median active time'].map((h, j) => TT(PT_COLS[j + 1], 506, PT_COLS[j + 2] - PT_COLS[j + 1], 42, h, 'c', 'font-size:26px;font-weight:600')).join('') + rows +
    TT(140, 954, 340, 44, `Showing ${tsel.ppage * per + 1} – ${Math.min(N, tsel.ppage * per + per)} of ${N} puzzles`, '', 'font-size:25px;font-weight:400') +
    KB('pgPrev', 'btn_navy', 723, 954, 92, 40, '&lsaquo; Prev', {size: 22, cls: 'tx', disabled: !tsel.ppage}) + pg + KB('pgNext', 'btn_navy', 1233, 954, 92, 40, 'Next &rsaquo;', {size: 22, cls: 'tx', disabled: tsel.ppage >= pages - 1}) +
    KP('panel_main', 1376, 262, 436, 236, {k: .22}) + tico2('layers', 1408, 274, 40, 'color:#5fe8ff') + TT(1460, 270, 340, 46, 'PUZZLE SET OVERVIEW', '', 'font-size:28px;font-weight:700') + tline(1398, 320, 392) +
    [['Total puzzles:', N], ...rep.tiers.map(t => [t.name + ':', `${t.from} – ${t.to}`])].map(([k2, v], i) => TT(1416, 326 + i * 39, 220, 38, k2, '', 'font-size:26px;font-weight:500') +
      TT(1600, 326 + i * 39, 172, 38, v, 'r', 'font-size:26px;font-weight:600') + (i < 3 ? `<i class="tline faint" style="${S(1404, 364 + i * 39, 384, 1)}"></i>` : '')).join('') +
    KP('panel_main', 1376, 524, 436, 256, {k: .22}) + tico2('clock', 1408, 534, 40, 'color:#5fe8ff') + TT(1462, 530, 340, 46, 'ATTEMPT &amp; RESET POLICY', '', 'font-size:26px;font-weight:700') + tline(1398, 580, 392) +
    bul(1408, 590, 368, [[0, 30, 'One graded attempt policy.'], [36, 84, 'Resets are authorized only by teaching staff and are audited (system recorded).'], [120, 56, 'Reset actions are reviewed and traceable for integrity and fairness.']], 23) +
    KP('panel_main', 1376, 806, 436, 176, {k: .22}) + tico2('info', 1408, 818, 40, 'color:#5fe8ff') + TT(1462, 814, 340, 46, 'ACTIVE TIME&nbsp;<span style="font-weight:500">(INFO)</span>', '', 'font-size:26px;font-weight:700') + tline(1398, 864, 392) +
    bul(1408, 874, 380, [[0, 50, 'Active time is a count-up of time spent on the puzzle (e.g., 04:21 = 4 minutes 21 seconds).'], [58, 28, 'Not a countdown.']], 20));
  document.querySelectorAll('.ptab').forEach(b => b.onclick = () => { const f = +b.dataset.t; tsel.pdir = 1; tsel.ppage = Math.floor((f - 1) / per); tsel.puzzle = f; vPuzzles(); });
  document.querySelectorAll('.prow[data-n]').forEach(b => b.onclick = () => { tsel.puzzle = +b.dataset.n; vPuzzles(); });
  document.querySelectorAll('.pnum[data-p]').forEach(b => b.onclick = () => { tsel.ppage = +b.dataset.p; vPuzzles(); });
  $('#pgPrev').onclick = () => { tsel.ppage--; vPuzzles(); }; $('#pgNext').onclick = () => { tsel.ppage++; vPuzzles(); };
  $('#psort').onclick = () => { tsel.pdir *= -1; tsel.ppage = 0; vPuzzles(); };
}

/* ------------------------------------------------------------------ Gradebook */
const GB_COLS = [80, 370, 657, 943, 1213, 1497, 1835], GB_ROWS = [673, 740, 805];
const pager2 = (id, x, y, page, pages) => pages > 1 ? KB(id + 'Prev', 'btn_navy', x, y, 40, 44, ico('chevL', 24), {label: 'Previous page', disabled: !page, st: 'padding:0'}) + TT(x + 40, y, 80, 44, `${page + 1} / ${pages}`, 'c', 'font-size:24px') +
  KB(id + 'Next', 'btn_navy', x + 120, y, 40, 44, ico('chevR', 24), {label: 'Next page', disabled: page >= pages - 1, st: 'padding:0'}) : '';
// the three policy cards along the bottom of Gradebook / Class Reports style screens
const pcard = (x, w, ic, t1, t2) => KP('panel_main', x, 924, w, 116, {k: .2}) + tico2(ic, x + 40, 948, 60, 'color:#e9f6ff') + TT(x + 130, 936, w - 150, 42, t1, '', 'font-size:30px;font-weight:700') +
  TT(x + 130, 978, w - 150, 54, t2, 'w top', 'font-size:21px;font-weight:500;line-height:1.2');
function vGrades() {
  const R = roster(), n = tsel.gpuz = Math.max(1, Math.min(N, tsel.gpuz)), pages = Math.max(1, Math.ceil(R.length / 3));
  tsel.gpage = Math.max(0, Math.min(pages - 1, tsel.gpage || 0));
  const fin = R.filter(r => r.at.find(x => x.puzzleId === n)?.status === 'complete').length;
  const rows = R.slice(tsel.gpage * 3, tsel.gpage * 3 + 3).map((r, i) => { const a = r.at.find(x => x.puzzleId === n), f = a?.status === 'complete', y = GB_ROWS[i] + 2;
    const c = (j, v, st = '') => TT(GB_COLS[j], y, GB_COLS[j + 1] - GB_COLS[j], 64, v, 'c fs', 'font-size:32px;font-weight:600' + st);
    return c(0, esc(r.id)) + c(1, f ? pct(a.accuracy) : '—') + c(2, f ? a.timeScore : '—') + c(3, f ? a.score : '—') + c(4, f ? a.letter : '—') +
      c(5, f ? '<span class="fpill">&#10003;&ensp;FINALIZED</span>' : spill(a ? 'IN PROGRESS' : 'NOT STARTED'), ';font-size:26px'); }).join('');
  const cls = `<div class="kb btn_navy tsel" style="${S(238, 444, 370, 48)};--h:${[238, 444, 370, 48][3]}">${classPick('gCls', 0, 0, 370, 48).replace('class="tx-in ', 'class="tx-in pl tx big ')}</div>`;
  const puz = `<div class="kb btn_navy tsel" style="${S(842, 444, 444, 48)};--h:${[842, 444, 444, 48][3]}">${sel('gPuz', 0, 0, 444, 48, rep.puzzles.map(p => [p.id, `Logic Grid ${pad2(p.id)} – ${p.title}`]), n).replace('class="tx-in ', 'class="tx-in pl tx big ')}</div>`;
  tshell('tgrade',
    KT('GRADEBOOK', 42, 220, 640, 72, 50).replace('class="kb ribbon ttl"', 'class="kb ribbon ttl" data-left') +
    KP('panel_main', 72, 318, 1774, 86, {k: .2}) + TT(96, 328, 800, 64, '90% ACCURACY + 10% ACTIVE TIME', 'c mo', 'font-size:40px;font-weight:800') + tvline(898, 334, 52) +
    TT(960, 322, 860, 38, 'Final Score = (Accuracy &times; 90%) + (Time Score &times; 10%)', '', 'font-size:27px;font-weight:700') +
    TT(960, 358, 860, 32, 'Accuracy: % correct across the puzzle.&ensp;Time Score: active time performance (0–100).', '', 'font-size:22px;font-weight:500') +
    KP('panel_main', 78, 424, 1758, 92, {k: .2}) + TT(130, 446, 100, 48, 'Class', '', 'font-size:31px;font-weight:600') + cls + tvline(664, 440, 56) +
    TT(722, 446, 110, 48, 'Puzzle', '', 'font-size:31px;font-weight:600') + puz + tvline(1390, 440, 56) +
    KB('gCsv', 'btn_navy', 1490, 438, 306, 60, 'Export CSV', {size: 31, icon: ico('download', 36), cls: 'tx'}) +
    KP('panel_main', 58, 536, 1800, 360, {k: .24}) + tico2('clip', 112, 550, 48) + TT(186, 552, 130, 46, 'Results:', '', 'font-size:34px;font-weight:600') +
    TT(312, 552, 300, 46, `${fin} / ${R.length} FINALIZED`, '', 'font-size:34px;font-weight:700') + tvline(600, 550, 48) +
    TT(626, 554, 560, 40, `Attempt Status: Graded (Final) &middot; students ${R.length ? tsel.gpage * 3 + 1 : 0}–${Math.min(R.length, tsel.gpage * 3 + 3)} of ${R.length}`, '', 'font-size:24px;font-weight:400') +
    pager2('gp', 1660, 552, tsel.gpage, pages) +
    KP('panel_card', 80, 614, 1756, 262, {k: .14}) + [672, 739, 804].map(y => tline(84, y, 1748)).join('') + GB_COLS.slice(1, 6).map(x => tvline(x, 618, 254)).join('') +
    ['Student ID', 'Accuracy', 'Time Score', 'Final Score', 'Letter Grade', 'Result Status'].map((h, j) => TT(GB_COLS[j], 620, GB_COLS[j + 1] - GB_COLS[j], 48, h, 'c', 'font-size:30px;font-weight:600')).join('') +
    (rows || TT(80, 690, 1755, 60, 'No students in this class.', 'c dim', 'font-size:30px')) +
    pcard(38, 604, 'layers', 'One Graded Attempt Policy', 'Each student has one graded attempt per puzzle.') +
    pcard(664, 590, 'shield', 'Authorized Resets Only', 'Resets are not self-service and must be authorized and audited.') +
    pcard(1278, 608, 'clock', 'Active Time (Count-Up)', 'Time is a count-up of active engagement only. There is no countdown and no deadline.'), {top: 'grades'});
  bindClass('gCls');
  $('#gPuz').onchange = e => { tsel.gpuz = +e.target.value; vGrades(); };
  const pv = $('#gpPrev'), nx = $('#gpNext'); if (pv) pv.onclick = () => { tsel.gpage--; vGrades(); }; if (nx) nx.onclick = () => { tsel.gpage++; vGrades(); };
  $('#gCsv').onclick = () => download(`gradebook-logic-grid-${pad2(n)}.csv`, [['Student ID', 'Name', 'Class', 'Puzzle', 'Accuracy', 'Time Score', 'Final Score', 'Letter Grade', 'Result Status'],
    ...R.map(r => { const a = r.at.find(x => x.puzzleId === n), f = a?.status === 'complete'; return [r.id, r.name, r.class || '', n, f ? a.accuracy : '', f ? a.timeScore : '', f ? a.score : '', f ? a.letter : '', f ? 'Finalized' : a ? 'In progress' : 'Not started']; })]);
}

/* ------------------------------------------------------------------ Class Reports */
const RANGES = [['all', 'All time'], ['7', 'Last 7 days'], ['14', 'Last 14 days'], ['30', 'Last 30 days']];
// A line chart in the Class Reports style, drawn at stage pixels: plot box x0..x1, y0..y1; labels left of x0.
function lchart(o) {
  const {x0, x1, y0, y1, min, max, steps, pts} = o, X = i => x0 + 20 + (pts.length > 1 ? i * (x1 - x0 - 40) / (pts.length - 1) : (x1 - x0 - 40) / 2), Y = v => y1 - (Math.max(min, Math.min(max, v)) - min) / (max - min || 1) * (y1 - y0);
  let g = '';
  for (let k = 0; k <= steps; k++) { const v = min + (max - min) * k / steps, y = Y(v); g += `<line x1="${x0}" x2="${x1}" y1="${y}" y2="${y}" stroke="rgba(80,170,230,.2)"/><text x="${x0 - 8}" y="${y + 7}" text-anchor="end">${o.fmtY(v)}</text>`; }
  const live = pts.map((p, i) => p.y == null ? null : [X(i), Y(p.y), p.y]).filter(Boolean), line = live.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  return g + `<line x1="${x0}" x2="${x0}" y1="${y0 - 6}" y2="${y1}" stroke="#4cc3ef" stroke-width="2"/><line x1="${x0}" x2="${x1}" y1="${y1}" y2="${y1}" stroke="#4cc3ef" stroke-width="2"/>` +
    (live.length > 1 ? `<polygon points="${live[0][0]},${y1} ${line} ${live[live.length - 1][0]},${y1}" fill="url(#ag)"/><polyline points="${line}" fill="none" stroke="#5ff0ff" stroke-width="4" stroke-linejoin="round" filter="drop-shadow(0 0 5px #39e6ff)"/>` : '') +
    live.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="6" fill="#eaffff" stroke="#39e6ff" stroke-width="2"/><text x="${p[0]}" y="${p[1] - 13}" text-anchor="middle" class="vl">${o.fmtV(p[2])}</text>`).join('') +
    pts.map((p, i) => `<text x="${X(i)}" y="${y1 + 26}" text-anchor="middle">${p.x}</text>`).join('') +
    (live.length ? '' : `<text x="${(x0 + x1) / 2}" y="${(y0 + y1) / 2}" text-anchor="middle" class="ax">No completed puzzles in this range.</text>`);
}
const REP_COLS = [[148, 157, ''], [305, 183, 'c'], [488, 169, 'c'], [657, 175, 'c'], [832, 185, 'c'], [1017, 126, 'c'], [1143, 172, 'c']];
function vReports() {
  const R = roster(), now = Date.now(), days = tsel.range === 'all' ? null : +tsel.range;
  const inRange = a => !days || (a.finishedAt || a.startedAt) >= now - days * 864e5;
  const RR = R.map(r => ({...r, at: r.at.filter(inRange)})).map(r => ({...r, done: r.at.filter(a => a.status === 'complete')}));
  const all = RR.flatMap(r => r.at), done = all.filter(a => a.status === 'complete');
  const t0 = days ? now - days * 864e5 : Math.min(now, ...done.map(a => a.finishedAt)), span = Math.max(864e5, now - t0), K = 8;
  const buckets = Array.from({length: K}, (_, i) => ({from: t0 + span * i / K, to: t0 + span * (i + 1) / K}));
  const at = (fn, i) => { const b = buckets[i], xs = done.filter(a => a.finishedAt >= b.from && (a.finishedAt < b.to || i === K - 1)); return xs.length ? fn(xs) : null; };
  const lab = i => new Date(buckets[i].from + (buckets[i].to - buckets[i].from) / 2).toLocaleDateString('en-US', {month: 'short', day: 'numeric'});
  const accPts = buckets.map((_, i) => ({x: lab(i), y: at(xs => mean(xs.map(a => a.accuracy)), i)})), timePts = buckets.map((_, i) => ({x: lab(i), y: at(xs => mean(xs.map(a => a.activeSeconds)) / 60, i)}));
  const av = accPts.map(p => p.y).filter(v => v != null), lo = av.length ? Math.max(0, Math.min(60, Math.floor((Math.min(...av) - 5) / 10) * 10)) : 60;
  const tv = timePts.map(p => p.y).filter(v => v != null), thi = tv.length ? Math.max(3, Math.ceil(Math.max(...tv) / 3) * 3 + 3) : 24, tst = 5;
  const total = R.length * N, nDone = done.length, nProg = all.filter(a => a.status === 'active').length, share = total ? 100 * nDone / total : 0;
  const hinted = done.filter(a => a.hints > 0).length, reviewed = done.filter(a => a.reviews > 0).length, hSum = all.reduce((t, a) => t + a.hints, 0), rSum = all.reduce((t, a) => t + a.reviews, 0);
  const pages = Math.max(1, Math.ceil(RR.length / 5)); tsel.xpage = Math.max(0, Math.min(pages - 1, tsel.xpage || 0));
  const avgMin = r => r.done.length ? (mean(r.done.map(a => a.activeSeconds)) / 60).toFixed(1) + ' min' : '—';
  const rows = RR.slice(tsel.xpage * 5, tsel.xpage * 5 + 5).map(r => [esc(r.name || r.id), `${r.done.length} / ${N}`, pct(100 * r.done.length / N), pct(mean(r.done.map(a => a.accuracy))), avgMin(r),
    r.done.length ? (r.at.reduce((t, a) => t + a.hints, 0) / r.done.length).toFixed(1) : '—', r.done.length ? (r.at.reduce((t, a) => t + a.reviews, 0) / r.done.length).toFixed(1) : '—']);
  const C = 2 * Math.PI * 58;
  const charts = `<svg class="tchart" style="${S(0, 0, 1920, 1080)}" viewBox="0 0 1920 1080"><defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#15c6dc" stop-opacity=".55"/><stop offset="1" stop-color="#0a6b86" stop-opacity=".15"/></linearGradient></defs>` +
    lchart({x0: 218, x1: 690, y0: 402, y1: 590, min: lo, max: 100, steps: Math.round((100 - lo) / 10), pts: accPts, fmtY: v => Math.round(v) + '%', fmtV: v => Math.round(v) + '%'}) +
    lchart({x0: 822, x1: 1302, y0: 402, y1: 590, min: 0, max: thi, steps: tst, pts: timePts, fmtY: v => (Math.round(v * 10) / 10) + ' min', fmtV: v => v.toFixed(1) + 'm'}) +
    `<circle cx="1439" cy="389" r="58" fill="none" stroke="#0b4a63" stroke-width="16"/><circle cx="1439" cy="389" r="58" fill="none" stroke="#3ff3ff" stroke-width="16" stroke-dasharray="${C * share / 100} ${C}" transform="rotate(-90 1439 389)" filter="drop-shadow(0 0 5px #2ce6ff)"/></svg>`;
  const val = (y, v) => TT(1640, y, 132, 40, v, 'r', 'font-size:28px;font-weight:600');
  const kv = (x, y, w, l) => TT(x, y, w, 40, l, '', 'font-size:24px;font-weight:500');
  const hd = (x, y, t1) => TT(x, y, 380, 42, t1, 'mo', 'font-size:29px;font-weight:700');
  tshell('trep', topnav('reports', 120, 46) +
    KP('panel_main', 130, 170, 1660, 62, {k: .18}) + T(160, 172, 560, 58, 'CLASS REPORTS', 'mo', 'font-size:40px;font-weight:800') + tvline(746, 182, 40) +
    TT(760, 178, 496, 46, 'INSTRUCTIONAL ANALYTICS', 'c', 'font-size:28px;font-weight:600;letter-spacing:.04em') + tvline(1258, 182, 40) +
    TT(1270, 178, 500, 46, 'TIME DOES NOT END PUZZLES', 'c', 'font-size:28px;font-weight:600;letter-spacing:.04em') +
    TT(160, 256, 100, 44, 'Class', '', 'font-size:28px;font-weight:600') + `<div class="kb btn_navy tsel" style="${S(256, 254, 362, 44)};--h:${[256, 254, 362, 44][3]}">${classPick('xCls', 0, 0, 362, 44).replace('class="tx-in ', 'class="tx-in pl tx ')}</div>` +
    TT(730, 256, 180, 44, 'Date Range', '', 'font-size:28px;font-weight:600') + tico2('cal', 888, 262, 30) +
    `<div class="kb btn_navy tsel" style="${S(924, 254, 310, 44)};--h:${[924, 254, 310, 44][3]}">${sel('xRange', 0, 0, 310, 44, RANGES, tsel.range).replace('class="tx-in ', 'class="tx-in pl tx ')}</div>` +
    KP('panel_main', 136, 320, 584, 318, {k: .22}) + hd(170, 326, 'ACCURACY TREND') + TT(170, 358, 500, 30, 'Average Puzzle Accuracy (Class)', '', 'font-size:22px;font-weight:500') +
    KP('panel_main', 740, 320, 586, 318, {k: .22}) + hd(772, 326, 'ACTIVE-TIME TREND') + TT(772, 358, 520, 30, 'Average Active Time per Puzzle (Count-Up)', '', 'font-size:22px;font-weight:500') +
    KP('panel_main', 1350, 258, 444, 212, {k: .22}) + hd(1380, 264, 'COMPLETION SUMMARY') + kv(1536, 322, 150, 'Completed') + kv(1536, 366, 150, 'In Progress') + kv(1536, 410, 150, 'Not Started') +
    [362, 406].map(y => `<i class="tline faint" style="${S(1530, y, 240, 1)}"></i>`).join('') + charts +
    TT(1366, 362, 146, 54, `${Math.round(share)}%`, 'c', 'font-size:40px;font-weight:700') +
    TT(1600, 322, 172, 40, `${nDone.toLocaleString()}&nbsp;<span style="font-size:19px;font-weight:500;opacity:.85">of ${total.toLocaleString()}</span>`, 'r', 'font-size:26px;font-weight:600') + TT(1640, 366, 132, 40, nProg, 'r', 'font-size:26px;font-weight:600') +
    TT(1640, 410, 132, 40, Math.max(0, total - nDone - nProg).toLocaleString(), 'r', 'font-size:26px;font-weight:600') +
    KP('panel_main', 1350, 486, 444, 182, {k: .22}) + hd(1380, 490, 'HINT USAGE') + tico2('info', 1738, 496, 30) + tline(1360, 532, 424) +
    kv(1384, 536, 260, 'Puzzles with &ge;1 Hint') + kv(1384, 578, 260, 'Average Hints per Puzzle') + kv(1384, 618, 260, 'Total Hints Used') + [576, 616].map(y => `<i class="tline faint" style="${S(1376, y, 396, 1)}"></i>`).join('') +
    val(536, pct(done.length ? 100 * hinted / done.length : 0)) + val(578, (done.length ? hSum / done.length : 0).toFixed(1)) + val(618, hSum) +
    KP('panel_main', 1350, 686, 444, 186, {k: .22}) + hd(1380, 690, 'CLUE-REVIEW METRICS') + tico2('info', 1738, 696, 30) + tline(1360, 732, 424) +
    kv(1384, 738, 260, 'Puzzles with &ge;1 Review') + kv(1384, 780, 280, 'Average Reviews per Puzzle') + kv(1384, 822, 260, 'Total Clue Reviews') + [778, 820].map(y => `<i class="tline faint" style="${S(1376, y, 396, 1)}"></i>`).join('') +
    val(738, pct(done.length ? 100 * reviewed / done.length : 0)) + val(780, (done.length ? rSum / done.length : 0).toFixed(1)) + val(822, rSum) +
    KP('panel_main', 136, 656, 1190, 286, {k: .22}) + TT(170, 660, 900, 42, `STUDENT SUMMARY&nbsp;<span style="font-size:22px;font-weight:600">(${esc(className(tsel.cls)).toUpperCase()})</span>`, 'mo', 'font-size:27px;font-weight:700') + pager2('xp', 1150, 658, tsel.xpage, pages) +
    KP('panel_card', 150, 704, 1164, 232, {k: .12}) + tline(154, 748, 1156) + [784, 820, 856, 892].map(y => `<i class="tline faint" style="${S(154, y, 1156, 1)}"></i>`).join('') +
    ['Student', 'Puzzles Completed', 'Completion Rate', 'Average Accuracy', 'Avg. Active Time<br>(per Puzzle)', 'Avg. Hints', 'Avg. Clue Reviews'].map((h, j) => { const [x, w, al] = REP_COLS[j];
      return TT(x + (al ? 0 : 18), 708, w, 40, h, (al || '') + ' w', 'font-size:19px;font-weight:600;line-height:1'); }).join('') +
    (rows.length ? trows(rows, REP_COLS.map(([x, w, al]) => [x + (al ? 0 : 18), w, al]), [750, 786, 822, 858, 893], 36, 'font-size:21px;font-weight:400;font-family:"Fira Sans",sans-serif') : TT(150, 790, 1160, 50, 'No students.', 'c dim', 'font-size:26px')) +
    KP('panel_main', 62, 968, 1324, 68, {k: .16}) + tico2('okc', 88, 984, 36) + TT(138, 980, 250, 44, 'ASSESSMENT POLICY', '', 'font-size:23px;font-weight:700') +
    tvline(392, 980, 42) + TT(406, 980, 240, 44, 'One graded attempt policy.', 'c', 'font-size:19px;font-weight:500') +
    tvline(652, 980, 42) + TT(664, 974, 330, 56, 'Resets are authorized and audited (recorded in Reset Requests).', 'c w', 'font-size:19px;font-weight:500;line-height:1.1') +
    tvline(995, 980, 42) + TT(1008, 974, 368, 56, 'Active time is a count-up (no countdown) and there is no deadline.', 'c w', 'font-size:19px;font-weight:500;line-height:1.1') +
    KB('xDl', 'btn_teal2', 1420, 950, 430, 82, 'DOWNLOAD REPORT', {size: 31, icon: ico('download', 38)}));
  bindClass('xCls');
  $('#xRange').onchange = e => { tsel.range = e.target.value; vReports(); };
  const pv = $('#xpPrev'), nx = $('#xpNext'); if (pv) pv.onclick = () => { tsel.xpage--; vReports(); }; if (nx) nx.onclick = () => { tsel.xpage++; vReports(); };
  const range = days ? `${new Date(t0).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'})} – ${new Date(now).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'})}` : 'All time';
  $('#xDl').onclick = () => download('class-report.csv', [['Student ID', 'Name', 'Class', 'Puzzles Completed', 'Completion Rate %', 'Average Accuracy %', 'Avg Active Time (min)', 'Avg Hints', 'Avg Clue Reviews', 'Range'],
    ...RR.map(r => [r.id, r.name, r.class || '', r.done.length, Math.round(100 * r.done.length / N), r.done.length ? Math.round(mean(r.done.map(a => a.accuracy))) : '', r.done.length ? (mean(r.done.map(a => a.activeSeconds)) / 60).toFixed(1) : '',
      r.done.length ? (r.at.reduce((t, a) => t + a.hints, 0) / r.done.length).toFixed(1) : '', r.done.length ? (r.at.reduce((t, a) => t + a.reviews, 0) / r.done.length).toFixed(1) : '', range])]);
}

/* ------------------------------------------------------------------ Active Time Settings */
const TARGETS = Array.from({length: 60}, (_, i) => (i + 1) * 60);
function vTime() {
  const changes = audits.filter(e => e.event === 'time'), last = changes[0], who = tsel.who ?? 'all';
  const people = [['all', 'Everyone'], ...rep.classes.map(c => ['c:' + c, className(c)]), ...rep.students.map(s => [s.id, s.id + (s.name ? ' – ' + s.name : '')])];
  const lastText = last ? `Last change: ${esc(last.who === 'all' ? 'everyone' : last.who === 'class' ? 'class ' + last.whoId : last.whoId)} &rarr; ${last.seconds == null ? 'standard targets' : ms(last.seconds)} (${esc(last.reason || '')}), ${fdt(last.at)}.` : 'No accommodations have been saved yet.';
  const f = (id, x, y, w, h, inner) => `<div class="kb btn_navy tsel sm" style="${S(x, y, w, h)};--h:${[x, y, w, h][3]}">${inner.replace('class="tx-in ', 'class="tx-in pl tx ')}</div>`;
  const hd = (x, y, ic, t1) => tico2(ic, x, y + 4, 38, 'color:#e9f6ff') + TT(x + 58, y, 700, 46, t1, 'mo', `font-size:${t1.length > 24 ? 25 : 28}px;font-weight:700`);
  const fl = (y, l) => TT(612, y, 170, 40, l, '', 'font-size:23px;font-weight:600');
  const notes = [['okc', 'Scoring targets only — no countdown or expiry.'], ['okc', 'Elapsed timing is active, pauses during breaks and time away.'], ['okc', 'Count-up active time (elapsed) — no countdown and no deadline.'],
    ['okc', 'Existing grades are preserved.'], ['okc', 'One graded attempt policy per puzzle.'], ['okc', 'Only authorized, audited resets.'], ['noc', 'No time-limit switch.'], ['noc', 'No auto-fail switch.']];
  tshell('ttime', topnav('time', 104, 56) +
    KP('panel_main', 78, 184, 1768, 66, {k: .18}) + T(108, 188, 540, 58, 'ACTIVE TIME SETTINGS', 'mo', 'font-size:38px;font-weight:800') + tvline(668, 196, 42) +
    TT(710, 194, 1100, 44, 'Configure active time scoring targets and student-specific accommodations.', '', 'font-size:26px;font-weight:500') +
    KP('panel_main', 82, 268, 466, 286, {k: .22}) + hd(120, 274, 'bars', 'GRADING WEIGHTS') + KP('panel_card', 102, 336, 428, 112, {k: .12}) + tline(106, 392, 420) + tvline(412, 340, 104) +
    TT(122, 342, 290, 46, 'Accuracy (Puzzle Logic)', '', 'font-size:25px;font-weight:600') + TT(412, 342, 116, 46, '90%', 'c', 'font-size:30px;font-weight:700') +
    TT(122, 396, 290, 46, 'Active Time (Elapsed)', '', 'font-size:25px;font-weight:600') + TT(412, 396, 116, 46, '10%', 'c', 'font-size:30px;font-weight:700') +
    KR('btn_navy', 102, 466, 428, 68, '', {}) + TT(110, 468, 412, 64, '<b style="font-weight:700">Read-Only:</b>&nbsp;Grading weights are fixed for AS4TG Logic Grid.', 'c w', 'font-size:21px;font-weight:500;line-height:1.15') +
    KP('panel_main', 82, 576, 466, 220, {k: .22}) + hd(120, 582, 'clip', 'PROGRAM POLICIES') + KP('panel_card', 102, 632, 428, 148, {k: .12}) +
    [[640, 'One graded attempt policy per puzzle.'], [674, 'Existing grades are preserved.'], [708, 'Resets are only by authorized request and are audited.']].map(([y, x]) =>
      `<i class="tdot" style="${S(120, y + 14, 8, 8)}"></i>` + TT(140, y, 376, x.length > 40 ? 58 : 32, x, 'w top', 'font-size:22px;font-weight:500;line-height:1.2')).join('') +
    KP('panel_main', 570, 266, 784, 206, {k: .22}) + hd(600, 270, 'target', 'TARGET BENCHMARKS (ACTIVE TIME)') +
    KP('panel_card', 592, 316, 740, 144, {k: .12}) + tline(596, 350, 732) + tvline(896, 320, 136) + [386, 422].map(y => `<i class="tline faint" style="${S(596, y, 732, 1)}"></i>`).join('') +
    TT(600, 314, 296, 36, 'Performance Level', 'c', 'font-size:22px;font-weight:600') + TT(896, 314, 436, 36, 'Target Benchmark (Elapsed Active Time)', 'c', 'font-size:22px;font-weight:600') +
    rep.tiers.map((t, i) => TT(700, [350, 385, 420][i], 190, 36, t.name, '', 'font-size:24px;font-weight:600') + TT(1000, [347, 382, 418][i], 230, 36, ms(t.seconds), 'c fs', 'font-size:24px;font-weight:600')).join('') +
    KP('panel_main', 570, 486, 784, 312, {k: .22}) + hd(600, 490, 'person', 'STUDENT-SPECIFIC ACCOMMODATION') + KP('panel_card', 592, 538, 740, 250, {k: .12}) +
    fl(542, 'Student') + fl(588, 'Accommodation') + fl(630, 'Extended Target') + fl(672, 'Reason') + TT(990, 630, 300, 44, '(higher target before attempt)', '', 'font-size:21px;font-weight:500') +
    f('aWho', 786, 538, 522, 46, sel('aWho', 0, 0, 522, 46, people, who)) +
    f('aKind', 786, 586, 522, 44, sel('aKind', 0, 0, 522, 44, [['ext', 'Extended Target (Active Time)'], ['std', 'Standard Target (remove accommodation)']], 'ext')) +
    f('aSec', 786, 628, 180, 44, sel('aSec', 0, 0, 180, 44, TARGETS.map(s2 => [s2, ms(s2)]), tsel.sec ?? 720)) +
    KR('btn_navy', 786, 672, 534, 56, '', {}) +
    `<textarea id="aWhy" class="tarea" maxlength="100" placeholder="Approved extended time target" style="${S(798, 674, 510, 52)}">${esc(tsel.why || '')}</textarea>` +
    KB('aSave', 'btn_navy', 730, 740, 462, 54, 'SAVE FOR FUTURE ATTEMPTS', {size: 24, icon: ico('save', 32), cls: 'tx'}) +
    KP('panel_main', 1376, 268, 466, 530, {k: .22}) + hd(1404, 276, 'gear', 'KEY SETTINGS &amp; NOTES') + KP('panel_card', 1396, 322, 428, 446, {k: .12}) +
    notes.map(([ic, x], i) => { const y = [326, 390, 452, 514, 562, 612, 668, 718][i];
      return tico2(ic, 1412, y + 10, 30, `color:${ic === 'okc' ? '#5fe8ff' : '#c9d3e2'}`) + TT(1466, y, 346, x.length > 34 ? 56 : 44, x, 'w', 'font-size:21px;font-weight:500;line-height:1.15') + (i < 7 ? `<i class="tline faint" style="${S(1402, [384, 446, 508, 556, 606, 656, 712][i], 416, 1)}"></i>` : ''); }).join('') +
    KP('panel_main', 78, 826, 1766, 210, {k: .22}) + TT(150, 870, 1620, 100, 'Changes apply only to future attempts. Existing grades are preserved.', 'c mo', 'font-size:42px;font-weight:800') +
    TT(250, 966, 1420, 44, lastText, 'c', 'font-size:24px;font-weight:500;color:#cfe4fb'));
  $('#aWho').onchange = e => { tsel.who = e.target.value; };
  $('#aSec').onchange = e => { tsel.sec = +e.target.value; };
  $('#aKind').onchange = e => { $('#aSec').disabled = e.target.value === 'std'; };
  $('#aWhy').oninput = e => { tsel.why = e.target.value; };
  $('#aSave').onclick = () => {
    const w = $('#aWho').value, std = $('#aKind').value === 'std', sec = +$('#aSec').value, reason = $('#aWhy').value.trim() || (std ? 'Standard target restored' : 'Approved extended time target');
    const target = w === 'all' ? {who: 'all'} : w.startsWith('c:') ? {who: 'class', whoId: w.slice(2)} : {who: 'student', whoId: w};
    const label = w === 'all' ? 'everyone' : w.startsWith('c:') ? className(w.slice(2)) : w;
    post('admin/time', {...target, what: 'game', seconds: std ? null : sec, reason}, () => { tsel.why = ''; modal('Saved for future attempts', `${esc(label)}: ${std ? 'standard targets restored' : 'target ' + ms(sec) + ' for every puzzle'}. Puzzles already started and existing grades are not changed.`); });
  };
}

/* ------------------------------------------------------------------ Audited Reset Requests */
const REASONS = ['Verified technical problem.', 'System disconnection (logged).', 'Loading error.', 'Accidental exit.', 'Power outage.', 'Other (see ticket).'];
function vResets() {
  const stu = rep.students.some(s => s.id === tsel.student) ? tsel.student : rep.students[0]?.id, n = tsel.puzzle || 1, why = tsel.why2 || REASONS[0];
  const log = audits.filter(e => e.event === 'reset'), pages = Math.max(1, Math.ceil(log.length / 3));
  tsel.apage = Math.max(0, Math.min(pages - 1, tsel.apage || 0));
  const rows = log.slice(tsel.apage * 3, tsel.apage * 3 + 3).map(e => [esc(e.user || ''), esc(e.who === 'all' ? 'All students' : e.whoId || ''), e.from === e.to ? 'Puzzle' + pad3(e.from) : `Puzzles ${e.from}–${e.to}`, esc(e.reason || ''), fdt(e.at)]);
  const f = (x, y, w, h, inner) => `<div class="tsel sm2" style="${S(x, y, w, h)}">${inner.replace('class="tx-in ', 'class="tx-in pl tx ')}</div>`;
  tshell('tres', topnav('resets', 108, 50) +
    KP('panel_main', 140, 184, 1636, 64, {k: .18}) + T(170, 188, 800, 56, 'AUDITED RESET REQUEST', 'mo', 'font-size:40px;font-weight:700') +
    KP('panel_main', 156, 264, 858, 274, {k: .22}) + TT(190, 268, 800, 46, 'RESET REQUEST DETAILS (TEACHER ONLY)', 'mo', 'font-size:27px;font-weight:700') +
    KP('panel_card', 172, 318, 828, 206, {k: .12}) + tvline(402, 322, 198) + [370, 421, 471].map(y => tline(176, y, 820)).join('') +
    ['Student', 'Puzzle', 'Reason', 'Reference Ticket'].map((l, i) => TT(198, [324, 374, 426, 476][i], 200, 44, l, '', 'font-size:24px;font-weight:600')).join('') +
    f(412, 322, 580, 44, sel('rStu', 0, 0, 580, 44, rep.students.map(s2 => [s2.id, s2.id + (s2.name ? ' – ' + s2.name : '')]), stu)) +
    f(412, 371, 580, 44, sel('rPuz', 0, 0, 580, 44, rep.puzzles.map(p => [p.id, `Puzzle${pad3(p.id)} – ${p.title}`]), n)) +
    f(412, 424, 580, 44, sel('rWhy', 0, 0, 580, 44, REASONS, why)) +
    `<input id="rTkt" class="fi tfi rt" maxlength="40" placeholder="e.g., TKT-2025-01482" value="${esc(tsel.ticket || '')}" autocomplete="off" aria-label="Reference ticket" style="${S(412, 475, 580, 44)}">` +
    KP('panel_main', 1036, 264, 736, 274, {k: .22}) + KR('btn_navy_gold', 1054, 286, 702, 64, 'One graded attempt.&ensp;Reset requires authorization.', {size: 23, icon: ico('alert', 40), st: 'color:#fff'}) +
    [[368, 'Teacher-only reset for a specific student and puzzle.'], [404, 'Original attempt retained in audit history.'], [438, 'No bulk reset and no unrestricted retake control.'], [474, 'One graded attempt policy. Only authorized, audited resets.']].map(([y, x]) =>
      `<i class="tsq" style="${S(1076, y + 14, 11, 11)}"></i>` + TT(1106, y, 650, 36, x, '', 'font-size:23px;font-weight:500')).join('') +
    KB('rReview', 'btn_navy', 505, 558, 435, 64, 'REVIEW REQUEST', {size: 30}) + KB('rGo', 'btn_teal2', 982, 558, 430, 64, 'AUTHORIZE RESET', {size: 30}) +
    KP('panel_main', 148, 646, 1624, 56, {k: .14}) + tico2('info', 634, 654, 42, 'color:#5fe8ff') + TT(706, 650, 900, 48, 'Original attempt retained in audit history.', '', 'font-size:31px;font-weight:700') +
    KP('panel_main', 148, 724, 1624, 260, {k: .22}) + TT(178, 730, 700, 44, 'AUDIT LOG (RESET REQUESTS)', 'mo', 'font-size:27px;font-weight:700') +
    KP('panel_card', 166, 782, 1588, 182, {k: .12}) + tline(170, 826, 1580) +
    [['Teacher', 190], ['Student', 432], ['Puzzle', 680], ['Reason', 914], ['Timestamp', 1470]].map(([h, x]) => TT(x, 786, 240, 40, h, '', 'font-size:25px;font-weight:600')).join('') +
    (rows.length ? trows(rows, [[183, 230], [427, 236], [673, 222], [905, 540], [1463, 280]], [828, 871, 914], 40, 'font-size:24px;font-weight:400;font-family:"Fira Sans",sans-serif') : TT(176, 860, 1570, 50, 'No resets yet.', 'c dim', 'font-size:26px')) +
    [395, 645, 878, 1435].map(x => `<i class="tline faint" style="${S(x, 786, 1, 174)}"></i>`).join('') + [871, 916].map(y => `<i class="tline faint" style="${S(170, y, 1580, 1)}"></i>`).join('') +
    pager2('ap', 1580, 728, tsel.apage, pages) +
    KP('panel_main', 40, 1012, 1836, 52, {k: .14}) + TT(86, 1014, 260, 44, 'Active Time (Session):', '', 'font-size:27px;font-weight:500') +
    TT(338, 1014, 160, 44, `<span id="sess">${hms((Date.now() - sessionStart) / 1000)}</span>`, '', 'font-size:27px;font-weight:500'));
  sessionTimer = setInterval(() => { const e = $('#sess'); if (e) e.textContent = hms((Date.now() - sessionStart) / 1000); }, 1000);
  const pv = $('#apPrev'), nx = $('#apNext'); if (pv) pv.onclick = () => { tsel.apage--; vResets(); }; if (nx) nx.onclick = () => { tsel.apage++; vResets(); };
  const form = () => ({id: $('#rStu').value, n: +$('#rPuz').value, reason: $('#rWhy').value, ticket: $('#rTkt').value.trim()});
  const keep = () => { const f = form(); tsel.student = f.id; tsel.puzzle = f.n; tsel.why2 = f.reason; tsel.ticket = f.ticket; };
  ['rStu', 'rPuz', 'rWhy'].forEach(id => $('#' + id).onchange = keep); $('#rTkt').oninput = keep;
  const attemptOf = f => rep.students.find(s => s.id === f.id)?.attempts.find(a => a.puzzleId === f.n);
  $('#rReview').onclick = () => {
    const f = form(), a = attemptOf(f);
    modal('Review request', `<b>Student:</b> ${esc(f.id)}<br><b>Puzzle:</b> ${pad3(f.n)}<br><b>Reason:</b> ${esc(f.reason)}<br><b>Reference ticket:</b> ${esc(f.ticket || 'none')}<br><br>` +
      (a ? `Current attempt: ${a.status === 'complete' ? `graded ${a.score} (${a.letter}), accuracy ${pct(a.accuracy)}, active time ${hms(a.activeSeconds)}` : 'in progress'}. It is removed from the student's record and kept in the audit log.` : 'This student has no attempt at this puzzle, so there is nothing to reset.'));
  };
  $('#rGo').onclick = () => {
    const f = form();
    if (!attemptOf(f)) return modal('Nothing to reset', `${esc(f.id)} has no attempt at Puzzle ${pad3(f.n)}.`);
    confirmBox('Authorize reset?', `${esc(f.id)} will be able to play Puzzle ${pad3(f.n)} again. The current result is removed from their grades and the original attempt stays in the audit log.`,
      () => post('admin/reset', {who: 'student', whoId: f.id, what: 'puzzle', number: f.n, reason: f.reason.replace(/\.$/, ''), notes: `Ticket ${f.ticket || 'none'}. ${f.reason}`}, () => { tsel.ticket = ''; modal('Reset authorized', `${esc(f.id)} can replay Puzzle ${pad3(f.n)}.`); }), 'Authorize');
  };
}
