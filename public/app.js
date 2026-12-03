'use strict';
/* AS4TG Peripheral Threshold: Logic Grid, student game.
   Every screen is a fixed 1920x1080 "stage" positioned in design pixels and scaled to fit the window (fit()).
   Panels, buttons and backgrounds are the UI kit in assets/k (styled by kit.css);
   every label and number is live HTML on top, laid out in design pixels.
   The server owns every rule: it starts attempts, keeps the active-time clock (this file only sends heartbeats), judges each
   committed claim without telling the browser the verdict, and grades the submission. The solution never reaches the browser. */

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const pad2 = n => String(n).padStart(2, '0'), pad3 = n => String(n).padStart(3, '0');

/* ------------------------------------------------------------------ server */
let me = null, data = null;          // signed-in user; /api/me payload (puzzles, tiers, summary)
let page = 0, afterLogin = null, timer = null, active = null;
async function api(path, body) {
  const r = await fetch('/api/' + path, body === undefined ? {credentials: 'same-origin'} :
    {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  let v = {}; try { v = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(v.error || 'The server could not be reached. Check your connection and try again.'), {status: r.status});
  return v;
}
async function refresh() { data = await api('me'); me = data.user; return data; }
// Network or session failures land here: a lost session goes back to the login screen.
function failed(e) { if (e.status === 401) { me = null; data = null; login(); modal('Signed out', 'Please sign in again.'); } else modal('Something went wrong', e.message); }
const puzzle = n => data.puzzles[n - 1];

/* ------------------------------------------------------------------ stage helpers */
const S = (x, y, w, h) => `left:${x}px;top:${y}px` + (w == null ? '' : `;width:${w}px`) + (h == null ? '' : `;height:${h}px`);
const box = (cls, x, y, w, h, inner = '', attrs = '') => `<div class="${cls}" style="${S(x, y, w, h)}" ${attrs}>${inner}</div>`;
/* 9-slice frames. FH = horizontal slices only (buttons / bars): [sprite, natural w, natural h, slice px] */
const FH = {
  blue: ['briefing-blue-button', 488, 115, 62], gold: ['briefing-gold-button', 790, 162, 100],
  login: ['login-button-empty', 547, 101, 60], tab: ['gold-button-empty', 267, 64, 34],
  title: ['briefing-title', 976, 143, 85], banner: ['game-mission-banner', 1413, 162, 100],
  input: ['login-input-v2', 1370, 162, 60], bar: ['fail-subtitle-frame', 1392, 260, 120]
};
/* FQ = four-sided slices */
const FQ = {panel: ['blue-panel', 36], timer: ['timer-frame', 70], diff: ['differences-panel', 72], lpanel: ['login-panel', 62], pol: ['login-policies-frame', 46],
  brief: ['briefing-frame', 150], sel: ['mission-select-frame', 150], objs: ['briefing-objectives-frame', 90], resf: ['differences-blue-frame', 110], pv: ['briefing-preview-frame', 60]};
function fit() { const s = Math.min(innerWidth / 1920, innerHeight / 1080); document.documentElement.style.setProperty('--s', s); }
addEventListener('resize', fit);
/* Screens appear whole. html() inserts the screen invisible, waits until every picture it uses is downloaded and
   decoded, then shows it (a loading bar appears if that takes more than a moment). After the first screen, the
   remaining sprites download in the background at low priority, so later screens open instantly. */
const pics = new Map(), done = new Set();
function pic(src, low) {
  if (!pics.has(src)) pics.set(src, new Promise(res => {
    const i = new Image(); if (low) i.fetchPriority = 'low';
    i.onload = () => (i.decode ? i.decode() : Promise.resolve()).catch(() => {}).then(res); i.onerror = res; i.src = src;
  }).then(() => { done.add(src); }));
  return pics.get(src);
}
// kit art is drawn by CSS (kit.css), so it is found by class name: class="kb btn_gold" → assets/k/btn_gold.webp
const picsIn = s => [...new Set([...s.matchAll(/(?:src="|url\()([^")]+)/g), ...s.matchAll(/class="k[bp] (\w+)/g)]
  .map(m => m[0].startsWith('class') ? `assets/k/${m[1]}.webp` : m[1]).filter(u => u && !/^(blob|data):/.test(u)))];
// the UI kit (assets/k), downloaded in the background after the first screen so later screens open instantly
const KIT = ["aia", "bg_day", "bg_student", "bg_teacher", "btn_cyan", "btn_gold", "btn_navy", "btn_navy_gold", "btn_navy_on", "btn_teal", "btn_teal2", "card_gold", "header", "panel_card", "panel_main", "ribbon", "tab_off", "tab_on", "tag_obj"].map(n => `assets/k/${n}.webp`);
const WARM = KIT.filter(u => !u.includes('bg_teacher')), TWARM = KIT.filter(u => !u.includes('bg_student') && !u.includes('bg_day'));
let screenNo = 0, warmed = false, fontsDone = false;
// The lettering (Fira Sans) is part of the look, so screens also wait for it once, instead of flashing a fallback font.
const FONTS = (document.fonts ? Promise.all([...['500', '600', '700', '800', 'italic 600'].map(w => `${w} 20px Montserrat`), '600 20px "Open Sans"', '700 20px "Open Sans"', '800 20px "Open Sans"', '800 20px Exo', '700 20px Exo', '400 20px Tinos', '700 20px Tinos', 'italic 400 20px Tinos',
  ...['400', '500', '600', '700'].map(w => `${w} 20px "Fira Sans Condensed"`)].map(f => document.fonts.load(f))) : Promise.resolve())
  .catch(() => {}).then(() => { fontsDone = true; });
function warm(list) {   // three at a time, so the background downloads never crowd out what the student is doing
  const q = list.filter(u => !pics.has(u)), next = () => q.length && pic(q.shift(), true).then(next);
  for (let k = 0; k < 3; k++) next();
}
function html(s) {
  clearInterval(timer); timer = null;
  document.body.classList.add('in-stage');
  const app = $('#app'), id = ++screenNo, need = picsIn(s).filter(u => !done.has(u));
  app.innerHTML = s; fit();
  requestAnimationFrame(() => window.scrollTo(0, 0));
  const show = () => {
    if (id !== screenNo) return;
    fitLabels(app); scrollCues(app);
    app.classList.remove('loading');
    if (!warmed) { warmed = true; setTimeout(() => warm(me?.role === 'teacher' ? TWARM : WARM), 300); }
  };
  if (!need.length && fontsDone) return show();
  app.classList.add('loading'); app.style.setProperty('--load', 0);
  let n = 0;
  need.forEach(u => pic(u).then(() => app.style.setProperty('--load', ++n / need.length)));
  Promise.all([...need.map(u => pic(u)), FONTS]).then(show);
  setTimeout(show, 15000);   // never hold a screen back for good on a broken connection
}
// A list that scrolls fades out at the bottom while there is more below it.
function scrollCues(root) {
  root.querySelectorAll('.pclues').forEach(ol => { const set = () => ol.classList.toggle('more', ol.scrollTop + ol.clientHeight < ol.scrollHeight - 4); set(); ol.addEventListener('scroll', set, {passive: true}); });
}
// Grid labels: column heads may wrap (long words hyphenate), then every head in the grid gets the size the tightest one needs,
// and the same for row labels; measured with the real font before the screen is shown.
function fitLabels(root) {
  for (const sel of ['.pg .gh', '.pg .gr']) {
    const els = [...root.querySelectorAll(sel)]; if (!els.length) continue;
    const fits = el => { const sp = el.firstElementChild; return sp.offsetWidth <= el.clientWidth - 10 && sp.offsetHeight <= el.clientHeight - 8; };
    const f0 = parseFloat(els[0].style.fontSize) || 30, set = f => els.forEach(el => { el.style.fontSize = f + 'px'; });
    // first try every label on one line, shrinking up to ~30%; only if that fails, allow the soft-hyphen breaks
    els.forEach(el => el.classList.add('nw'));
    let f = f0; while (f > Math.max(16, f0 * .7) && !els.every(fits)) set(--f);
    if (els.every(fits)) continue;
    els.forEach(el => el.classList.remove('nw')); set(f = f0);
    while (f > 14 && !els.every(fits)) set(--f);
  }
}
function modal(title, text, actions) {
  const st = $('.stage'); if (!st) { alert(text); return; }
  $('.modal')?.remove();
  const m = document.createElement('div'); m.className = 'modal';
  const list = actions || [['OK', () => {}]];
  const w = list.length > 1 ? 300 : 340, gap = 24, total = list.length * w + (list.length - 1) * gap;
  m.innerHTML = `<div class="mbox"><i class="kp panel_main" style="position:absolute;inset:0;--k:.3"></i><h3>${esc(title)}</h3><p>${text}</p>${list.map(([label], i) =>
    KB('mB' + i, i === 0 ? 'btn_gold' : 'btn_navy', 0, 0, w, 86, esc(label).toUpperCase(), {size: 32})).join('')}</div>`;
  st.appendChild(m);
  list.forEach(([, fn], i) => {
    const b = m.querySelector('#mB' + i);
    Object.assign(b.style, {left: `calc(50% - ${total / 2}px + ${i * (w + gap)}px)`, top: 'auto', bottom: '36px'});
    b.onclick = () => { close(); fn(); };
  });
  const close = () => { m.remove(); removeEventListener('keydown', key); };
  const key = e => { if (e.key === 'Escape') close(); };
  addEventListener('keydown', key); m.querySelector('#mB0').focus();
}
const confirmBox = (title, text, yes, label = 'Continue') => modal(title, text, [[label, yes], ['Cancel', () => {}]]);
/* policy content */

/* ------------------------------------------------------------------ shared pieces */
const GAME = {name: 'PERIPHERAL THRESHOLD', sub: 'LOGIC GRID'};
const TIER_ORDER = ['Foundation', 'Advanced', 'Elite'];
const clockText = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`; };
const hms = sec => { const s = Math.max(0, Math.floor(sec)); return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor(s % 3600 / 60))}:${pad2(s % 60)}`; };
const tierOf = n => data.tiers.find(t => n >= t.from && n <= t.to);
const codeOf = n => { const t = tierOf(n); return `${t.letter}${pad2(n - t.from + 1)}`; };

/* header (brand, title, portal) and the four-tab navigation */
const TABS = [['dash', 'Dashboard'], ['select', 'Puzzles'], ['progress', 'My Progress'], ['help', 'How to Play']];
function nav(active, extra = '') {
  const tabs = TABS.map(([k, l], i) => `<button class="pt-tab${k === active ? ' on' : ''}" id="nav_${k}" style="${S(60 + i * 330, 142, 310, 62)}"><span>${l}</span></button>`).join('');
  return tabs + extra + `<button class="pt-tab pt-out" id="nav_out" style="${S(1700, 142, 190, 62)}"><span>Sign Out</span></button>`;
}
function bindNav() {
  const go = {dash: dashboard, select: () => selectScreen(), progress: progress, help: howTo};
  TABS.forEach(([k]) => { const b = $('#nav_' + k); if (b) b.onclick = () => leave(go[k]); });
  const out = $('#nav_out'); if (out) out.onclick = () => leave(logout);
  const pt = $('#nav_portal'); if (pt) pt.onclick = portalMenu;
}
const nDone = list => list.filter(p => p.status === 'complete').length;
const tierList = t => data.puzzles.filter(p => p.id >= t.from && p.id <= t.to);
const tierOpen = t => tierList(t).some(p => p.status !== 'locked');
const nextPuzzle = () => data.puzzles.find(p => p.status === 'active') || data.puzzles.find(p => p.status === 'available');

/* ------------------------------------------------------------------ live text
   T() puts text at design pixels (it never takes clicks; buttons are KB, see the UI kit above). */
// wrapping text sits in one inner span, so inline <b>/<span> runs flow as text instead of becoming flex items
const T = (x, y, w, h, text, cls = '', st = '') => `<div class="t ${cls}" style="${S(x, y, w, h)}${st ? ';' + st : ''}">${/(^|\s)w(\s|$)/.test(cls) ? `<span>${text}</span>` : text}</div>`;
const BAR = (x, y, w, h, pct, st = '') => `<div class="bar" style="${S(x, y, w, h)}${st ? ';' + st : ''}"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>`;
/* ------------------------------------------------------------------ UI kit (see .kb / .kp in style.css)
   KB a button that draws its own art and label: its box is the visible button, so hover and clicks line up by construction.
   KR the same art as a plain plate (ribbons, chips, input frames). KP a 9-slice panel. Coordinates are design pixels. */
const K = n => `assets/k/${n}.webp`;
const scene = (bg, inner, cls = '') => `<div class="vp"><div class="stage mp kit ${cls}" style="background-image:url(${K(bg)})">${inner}</div></div>`;
const KB = (id, kind, x, y, w, h, label, o = {}) => `<button type="${o.type || 'button'}" class="kb ${kind}${o.cls ? ' ' + o.cls : ''}" id="${id}" style="${S(x, y, w, h)};--h:${h};font-size:${o.size || Math.round(h * .42)}px${o.st ? ';' + o.st : ''}"` +
  `${o.label ? ` aria-label="${esc(o.label)}"` : ''}${o.disabled ? ' disabled' : ''}${o.attrs ? ' ' + o.attrs : ''}>${o.icon || ''}<span>${label}</span>${o.after || ''}</button>`;
const KR = (kind, x, y, w, h, label = '', o = {}) => `<div class="kb ${kind}${o.cls ? ' ' + o.cls : ''}" style="${S(x, y, w, h)};--h:${h};font-size:${o.size || Math.round(h * .45)}px${o.st ? ';' + o.st : ''}">${o.icon || ''}${label === '' ? '' : `<span>${label}</span>`}</div>`;
const KP = (kind, x, y, w, h, o = {}) => `<div class="kp ${kind}${o.cls ? ' ' + o.cls : ''}" style="${S(x, y, w, h)}${o.k ? `;--k:${o.k}` : ''}"></div>`;
const HR = (x, y, w) => `<i class="khr" style="${S(x, y, w)}"></i>`, VR = (x, y, h) => `<i class="kvr" style="${S(x, y, null, h)}"></i>`;
// line icons (white unless the context colours them); s = size in px
const SV = (s, body, vb = 24, cls = 'ic') => `<svg class="${cls}" viewBox="0 0 ${vb} ${vb}" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICO = {
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h4.5v-6h4v6h4.5V10"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1"/>',
  bars: '<path d="M5 20V13M10 20V8M15 20v-9M20 20V5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1.1 1-1.1 1.9"/><path d="M12 16.8h.01"/>',
  clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9.5 2.5h5"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2" fill="currentColor" stroke="none"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/><circle cx="12" cy="15.2" r="1.6" fill="#071a38" stroke="none"/>',
  check: '<circle cx="12" cy="12" r="9.5" fill="#22c6e8" stroke="none"/><path d="M7.5 12.3l3 3 6-6.3" stroke="#fff" stroke-width="2.6"/>',
  play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>',
  chevL: '<path d="M15 5l-7 7 7 7"/>', chevR: '<path d="M9 5l7 7-7 7"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.5-4 3-6 6.5-6s6 2 6.5 6"/><path d="M16 4.8a3.3 3.3 0 0 1 0 6.4M18 14.3c2 .8 3.3 2.7 3.5 5.7"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.6-4.6 3.8-7 8-7s7.4 2.4 8 7"/>',
  puzzle: '<path d="M10 3.5a2 2 0 0 1 4 0V6h4v4h-1.5a2 2 0 0 0 0 4H18v4h-4v-1.5a2 2 0 0 0-4 0V18H6v-4h1.5a2 2 0 0 0 0-4H6V6h4z"/>',
  book: '<path d="M3 5.5c3-1.3 6-1.3 9 .5 3-1.8 6-1.8 9-.5V19c-3-1.3-6-1.3-9 .5-3-1.8-6-1.8-9-.5z"/><path d="M12 6v13.5"/>',
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.6 1.6M9.5 2.5h5M12 2.5V6"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.6M12 18.6v2.6M4.2 7.5l2.2 1.3M17.6 15.2l2.2 1.3M4.2 16.5l2.2-1.3M17.6 8.8l2.2-1.3"/><circle cx="12" cy="12" r="7"/>',
  reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
  pulse: '<path d="M2.5 12.5h4.5l2.2-5.5 3.6 11 2.6-7.5 1.4 2h4.7"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M4.5 19.5h15"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/>',
  shield: '<path d="M12 2.8 4.5 5.8v6c0 4.6 3.2 8 7.5 9.4 4.3-1.4 7.5-4.8 7.5-9.4v-6z"/><path d="M8.6 12.2l2.4 2.4 4.6-4.8"/>',
  layers: '<path d="M12 3 2.5 8 12 13l9.5-5z"/><path d="M2.5 12.5 12 17.5l9.5-5M2.5 16.5 12 21.5l9.5-5"/>',
  clip: '<rect x="5" y="4.5" width="14" height="17" rx="2"/><path d="M9 4.5V3h6v1.5M8.5 10h7M8.5 14h7M8.5 18h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  alert: '<path d="M12 3 1.8 20.5h20.4z"/><path d="M12 9.5v5M12 17.6h.01"/>',
  okc: '<circle cx="12" cy="12" r="9"/><path d="M7.8 12.3l2.8 2.8 5.6-5.8"/>',
  xc: '<circle cx="12" cy="12" r="9"/><path d="M8.8 8.8l6.4 6.4M15.2 8.8l-6.4 6.4"/>',
  bulb: '<path d="M9 17.5h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.8.6 1.1 1.4 1.1 2.2v1.5h5V16c0-.8.3-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>',
  noc: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  save: '<path d="M5 3.5h11l3.5 3.5v13.5h-14.5z"/><path d="M8 3.5v5h7v-5M8 20.5v-6h8v6"/>',
  out: '<path d="M14 4.5H5v15h9M10 12h10.5M17 8l4 4-4 4"/>',
};
const ico = (n, s) => SV(s, ICO[n]);
/* header and the four student tabs: one layout for every student screen (as on the Student Dashboard) */
function KH(portal = 'STUDENT PORTAL', portalBtn = true, pid = 'nav_portal') {
  return KR('header', 22, 12, 1876, 104) +
    T(64, 18, 380, 92, 'AS4TG', 'c', 'font-size:78px;font-weight:800;letter-spacing:.01em;text-shadow:0 3px 4px rgba(0,0,0,.55)') +
    VR(470, 30, 70) + VR(1450, 30, 70) +
    T(500, 14, 920, 62, GAME.name, 'c', 'font-size:54px;font-weight:800;letter-spacing:.03em;text-shadow:0 2px 4px rgba(0,0,0,.6)') +
    `<i class="hdr-l" style="${S(612, 89, 170, 4)}"></i><i class="hdr-l" style="${S(1138, 89, 170, 4)}"></i>` +
    T(760, 70, 400, 40, GAME.sub, 'c', 'font-size:34px;font-weight:600;letter-spacing:.32em;text-indent:.32em;color:#e9f4ff') +
    (portalBtn ? KB(pid, 'btn_navy_gold', 1484, 28, 384, 72, portal, {size: 33, label: `${portal}: sign out`, attrs: 'aria-haspopup="menu"'})
               : T(1484, 28, 384, 72, portal, 'c', 'font-size:36px;font-weight:800'));
}
const TAB_X = [[48, 320], [385, 285], [688, 319], [1026, 303]], TAB_ICO = ['home', 'grid', 'bars', 'help'];
function knav(active, chip = true) {
  return KH() + TABS.map(([k, l], i) => KB('nav_' + k, k === active ? 'btn_navy_on' : 'btn_navy', TAB_X[i][0], 150, TAB_X[i][1], 66, l,
      {size: 36, cls: 'tab os' + (k === active ? ' on' : ''), attrs: k === active ? 'aria-current="page"' : ''})).join('') +
    (chip ? KR('btn_navy', 1407, 150, 472, 66, '', {}) +
      T(1448, 152, 210, 62, 'Elapsed Time:', 'os', 'font-size:32px;font-weight:600') + T(1660, 152, 190, 62, hms(data.summary.activeSeconds), 'r', 'font-size:40px;font-weight:800') : '');
}
// a page title ribbon (screen title bars)
const KT = (text, x, y, w, h = 80, size = 44) => KR('ribbon', x, y, w, h, text, {size, cls: 'ttl'});
// a text input drawn in the kit's input frame
const KF = (id, x, y, w, h, attrs) => `<div class="kfield" style="${S(x, y, w, h)}">${KR('btn_navy', 0, 0, w, h)}<input class="fi" id="${id}" ${attrs}></div>`;
// The four tabs and the STUDENT PORTAL badge, on each screen: [Dashboard, Puzzles, My Progress, How to Play, portal]
function portalMenu() {
  if ($('.pmenu')) return $('.pmenu').remove();
  const b = $('#nav_portal'), r = b.getBoundingClientRect(), st = $('.stage'), s = st.getBoundingClientRect(), k = s.width / 1920;
  const m = document.createElement('div'); m.className = 'pmenu'; m.setAttribute('role', 'menu');
  Object.assign(m.style, {left: Math.round((r.right - s.left) / k - 330) + 'px', top: Math.round((r.bottom - s.top) / k + 6) + 'px'});
  m.innerHTML = `<small>${esc(me?.name || '')}${me?.id ? ' &middot; ' + esc(me.id) : ''}</small><button id="pmOut" role="menuitem">Sign Out</button>`;
  st.appendChild(m); $('#pmOut').focus();
  $('#pmOut').onclick = () => { m.remove(); leave(logout); };
  const off = e => { if (!document.contains(m) || (!m.contains(e.target) && !b.contains(e.target))) { m.remove(); removeEventListener('pointerdown', off, true); } };
  setTimeout(() => addEventListener('pointerdown', off, true), 0);
}

/* ------------------------------------------------------------------ routing */
async function enter(next) {
  afterLogin = next;
  try { await refresh(); route(); } catch (e) { if (e.status === 401) login(); else failed(e); }
}
function route() {
  if (me.role === 'teacher') return teacher('dash');
  const next = afterLogin; afterLogin = null;
  const live = data.puzzles.find(p => p.status === 'active');
  if (live) return openPuzzle(live.id);   // an unfinished puzzle: back to it (its time is kept, time away is not counted)
  if (next === 'progress') return progress();
  dashboard();
}
// Leaving a puzzle stops its clock first (and saves notes), then goes to the next screen with fresh numbers.
async function leave(fn) {
  try { await stopPuzzle(); if (me) await refresh(); } catch (e) { return failed(e); }
  fn();
}
async function logout() { try { await api('logout', {}); } catch {} me = null; data = null; login(); }

/* ------------------------------------------------------------------ login */
function login() {
  html(scene('bg_student', KH('STUDENT PORTAL', false) +
    KP('panel_main', 432, 364, 1056, 646) + KT('STUDENT LOGIN', 558, 320, 804, 84, 42) +
    T(582, 446, 500, 48, 'STUDENT ID', 'os', 'font-size:42px;font-weight:700') +
    T(582, 600, 500, 48, 'PASSWORD', 'os', 'font-size:42px;font-weight:700') +
    `<form id="loginForm" autocomplete="on">
      ${KF('sid', 580, 505, 760, 72, 'aria-label="Student ID" autocomplete="username" maxlength="64"')}
      ${KF('password', 580, 659, 760, 72, 'type="password" aria-label="Password" autocomplete="current-password" maxlength="256"')}
      <div class="t c err w" id="err" role="alert" style="${S(500, 738, 920, 48)}"></div>
      ${KB('loginBtn', 'btn_navy_gold', 664, 792, 592, 96, 'SIGN IN', {type: 'submit', size: 56})}
    </form>` +
    `<button class="lnk os" id="forgot" style="${S(810, 910, 300, 60)}">Help Signing In</button>`));
  $('#loginForm').onsubmit = async e => {
    e.preventDefault();
    const id = $('#sid').value.trim(), pw = $('#password').value, er = $('#err');
    if (!id || !pw) { er.textContent = 'Enter your Student ID and password.'; return; }
    $('#loginBtn').disabled = true; er.textContent = '';
    try { await api('login', {studentId: id, password: pw, remember: false}); await refresh(); route(); }
    catch (x) { er.textContent = x.message; $('#loginBtn').disabled = false; }
  };
  $('#forgot').onclick = () => modal('Help Signing In', 'Ask your teacher. They can give you a new password, and your progress is kept.');
  $('#sid').focus();
}

/* ------------------------------------------------------------------ student dashboard */
const DASH_TIERS = [[580, 630, 1762, 1760], [725, 773, 1745, 1740], [878, 928, 1745, 1740]];   // label y, bar y, bar right edge, text right edge
function dashboard() {
  const all = data.puzzles, n = nDone(all), next = nextPuzzle(), finished = n === all.length;
  const tiers = data.tiers.map((t, i) => {
    const list = tierList(t), d = nDone(list), open = tierOpen(t), [ly, by, br, tr] = DASH_TIERS[i], py = [555, 702, 852][i];
    return KP('panel_main', 1034, py, 830, [128, 128, 132][i]) + T(1078, ly - 6, 400, 42, t.name.toUpperCase(), '', 'font-size:35px') +
      T(1300, ly - 6, tr - 1300 - (open ? 0 : 76), 42, `${d}/${list.length}<span style="display:inline-block;width:26px"></span>${open ? `(${Math.round(100 * d / list.length)}%)` : 'LOCKED'}`, 'r', 'font-size:35px') +
      (open ? '' : `<span class="t" style="${S(1768, ly - 10, 60, 62)}">${ico('lock', 60)}</span>`) + BAR(1079, by, br - 1079 - (open ? 0 : 58), i ? 24 : 23, 100 * d / list.length);
  }).join('');
  html(scene('bg_student', knav('dash') +
    KT('STUDENT DASHBOARD', 36, 256, 860, 78, 44).replace('class="kb ribbon ttl"', 'class="kb ribbon ttl" data-left') +
    KP('panel_main', 88, 368, 705, 378) + T(136, 398, 600, 50, 'CURRENT PUZZLE', '', 'font-size:40px') +
    T(150, 452, 620, 96, finished ? 'ALL DONE' : 'PUZZLE ' + next.id, 'c', 'font-size:80px;font-weight:800;letter-spacing:.02em') + HR(136, 560, 610) +
    (finished ? '' : KB('cont', 'btn_cyan', 147, 600, 596, 98, next.status === 'active' ? 'RESUME' : 'CONTINUE', {size: 56, label: next.status === 'active' ? 'Resume puzzle ' + next.id : 'Continue to puzzle ' + next.id})) +
    KP('panel_main', 88, 784, 705, 240) + T(132, 800, 400, 50, 'GRADING', '', 'font-size:40px') +
    KP('panel_card', 126, 862, 630, 124, {k: .3}) + HR(140, 923, 600) +
    T(158, 866, 400, 56, 'Accuracy:', '', 'font-size:38px;font-weight:600') + T(560, 866, 168, 56, '90%', 'r', 'font-size:40px') +
    T(158, 926, 400, 56, 'Active Time:', '', 'font-size:38px;font-weight:600') + T(560, 926, 168, 56, '10%', 'r', 'font-size:40px') +
    KP('panel_main', 1034, 368, 830, 155) + T(1076, 389, 500, 46, 'OVERALL PROGRESS', '', 'font-size:35px') +
    T(1420, 389, 404, 46, `${n}/${all.length}&nbsp;<span style="font-size:31px">COMPLETE</span>`, 'r', 'font-size:39px') + BAR(1082, 450, 733, 38, 100 * n / all.length, 'border-radius:12px 4px 4px 12px') +
    tiers));
  bindNav();
  const c = $('#cont'); if (c) c.onclick = () => openPuzzle(next.id);
}

/* ------------------------------------------------------------------ puzzle selection */
let selTier = 0, selPage = 0;
const PER_PAGE = 20;
const SEL_COLS = [[128, 332], [481, 315], [814, 312], [1144, 314], [1476, 317]], SEL_ROWS = [[468, 140], [626, 116], [758, 114], [886, 116]];
// the three tier tabs as painted: [bottom-left x, top-left x, top-right x, bottom-right x, top y]; bottom y is 430
const SEL_TABS = [[150, 188, 680, 715, 358], [705, 738, 1213, 1250, 365], [1250, 1278, 1735, 1775, 365]];
function selectScreen(focus) {
  if (focus) { selTier = data.tiers.findIndex(t => focus >= t.from && focus <= t.to); selPage = Math.floor((focus - data.tiers[selTier].from) / PER_PAGE); }
  else if (selPage === 0 && selTier === 0) { const n = nextPuzzle(); if (n) { selTier = data.tiers.indexOf(tierOf(n.id)); selPage = Math.floor((n.id - data.tiers[selTier].from) / PER_PAGE); } }
  const t = data.tiers[selTier], list = tierList(t), pages = Math.ceil(list.length / PER_PAGE), shown = list.slice(selPage * PER_PAGE, selPage * PER_PAGE + PER_PAGE);
  const tabs = data.tiers.map((x, i) => { const [a, , , d, top] = SEL_TABS[i], on = i === selTier;
    return KB('tier' + i, on ? 'tab_on' : 'tab_off', a, top, d - a, 430 - top, `${x.name} (${x.from} – ${x.to})`, {size: 35, cls: 'os seltab' + (on ? ' on' : ''), attrs: `data-t="${i}"${on ? ' aria-current="true"' : ''}`, label: `${x.name} puzzles`}); }).join('');
  const tiles = Array.from({length: PER_PAGE}, (_, k) => shown[k]).map((p, k) => {
    const [x, w] = SEL_COLS[k % 5], [y, h] = SEL_ROWS[Math.floor(k / 5)], st = p?.status, tall = h > 130, cx = x + Math.round(w / 2);
    if (!p) return KP('panel_card', x, y, w, h, {cls: 'ghost'});
    const name = T(x, y + (tall ? 8 : 6), w, tall ? 38 : 36, `Puzzle ${p.id}`, 'c os', 'font-size:33px');
    const tile = (kind, label, inner) => `<button class="kp ${kind} tilebtn" id="tile${p.id}" data-p="${p.id}" aria-label="${esc(label)}" style="${S(x, y, w, h)};--k:.3">${inner}</button>`;
    if (st === 'complete') return tile('card_gold', `Puzzle ${p.id}, completed: view results`, '') + T(x, y + (tall ? 4 : 2), w, 36, `Puzzle ${p.id}`, 'c os', 'font-size:32px') +
      `<span class="t" style="${S(x + 75, y + (tall ? 44 : 37), 42, 42)}">${ico('check', 40)}</span>` + T(x + 124, y + (tall ? 46 : 39), 200, 36, 'COMPLETED', 'os', 'font-size:25px') +
      KR('btn_navy_gold', x + Math.round((w - 246) / 2), y + (tall ? 90 : 76), 246, tall ? 40 : 34, 'VIEW RESULTS', {size: tall ? 24 : 21, cls: 'os'});
    if (st === 'locked') return KP('panel_card', x, y, w, h) + name + `<span class="t" style="color:#c9d3e2;${S(cx - 92, y + (tall ? 57 : 50), 44, 48)}">${ico('lock', 44)}</span>` +
      T(cx - 42, y + (tall ? 60 : 53), 160, 42, 'LOCKED', 'os', 'font-size:27px;font-weight:600;color:#c3cfe2');
    return tile('panel_card hot', `Puzzle ${p.id}, ${st === 'active' ? 'in progress' : 'available'}`, '') + name + `<span class="t" style="${S(cx - 88, y + (tall ? 58 : 50), 42, 44)}">${ico('play', 42)}</span>` +
      T(cx - 32, y + (tall ? 60 : 52), 200, 40, st === 'active' ? 'IN PROGRESS' : 'AVAILABLE', 'os', 'font-size:26px');
  }).join('');
  const pager = pages > 1 ? KR('btn_navy', 1606, 266, 250, 52, `PAGE ${selPage + 1} / ${pages}`, {size: 21}) +
    KB('pgPrev', 'btn_navy', 1560, 266, 52, 52, ico('chevL', 30), {label: 'Previous page', disabled: selPage === 0, st: 'padding:0'}) +
    KB('pgNext', 'btn_navy', 1850, 266, 52, 52, ico('chevR', 30), {label: 'Next page', disabled: selPage >= pages - 1, st: 'padding:0'}) : '';
  html(scene('bg_student', knav('select') +
    KT('PUZZLE SELECTION', 560, 250, 800, 82, 54).replace('class="kb ribbon ttl"', 'class="kb ribbon ttl exo"') +
    KP('panel_main', 44, 422, 1832, 626) + tabs + tiles + pager));
  bindNav();
  document.querySelectorAll('.seltab').forEach(b => b.onclick = () => { selTier = Number(b.dataset.t); selPage = 0; selectScreen(); });
  document.querySelectorAll('.tilebtn').forEach(b => b.onclick = () => openPuzzle(Number(b.dataset.p)));
  const pv = $('#pgPrev'), nx = $('#pgNext'); if (pv) pv.onclick = () => { selPage--; selectScreen(); }; if (nx) nx.onclick = () => { selPage++; selectScreen(); };
}

/* ------------------------------------------------------------------ one puzzle: state, clock, server calls */
// cur holds the puzzle being played. The server owns the clock: the browser sends a heartbeat every 5 s saying whether
// the puzzle is on screen and focused, and shows activeMs from the last answer plus the time since it arrived.
let cur = null, ticking = null, heartbeat = null, queue = Promise.resolve();
const activeNow = () => cur.att.activeMs + (cur.running ? performance.now() - cur.syncAt : 0);
const canRun = () => !!cur && cur.att.status === 'active' && !cur.att.onBreak && cur.view !== 'return' && document.visibilityState === 'visible' && document.hasFocus();
const call = (what, body = {}) => { const n = cur.n; return api(`puzzles/${n}/${what}`, {attemptId: cur.att.id, ...body}); };
// Calls run one at a time, in order, so marks and notes reach the server in the sequence the student made them.
const enqueue = fn => (queue = queue.then(fn, fn));
function adopt(att, running) { cur.att = att; cur.running = running && att.status === 'active'; cur.syncAt = performance.now(); }
async function beat(force) {
  if (!cur || cur.att.status !== 'active') return;
  const run = canRun();
  if (!force && run === cur.running && !run) return;      // paused and still paused: nothing to say
  const frozen = activeNow(); cur.att.activeMs = frozen; cur.syncAt = performance.now(); cur.running = run && cur.running;
  try { const r = await enqueue(() => call('tick', {running: run})); adopt(r.attempt, run); } catch (e) { /* the next heartbeat tries again */ }
}
function startClock() {
  stopClock();
  ticking = setInterval(() => { document.querySelectorAll('.pt-clock').forEach(el => { el.textContent = clockText(activeNow()); }); }, 250);
  heartbeat = setInterval(() => beat(true), 5000);
}
function stopClock() { clearInterval(ticking); clearInterval(heartbeat); ticking = heartbeat = null; }
async function stopPuzzle() {
  if (!cur) return;
  stopClock(); await flushNotes();
  if (cur.att.status === 'active') { cur.att.activeMs = activeNow(); cur.running = false; try { await enqueue(() => call('tick', {running: false})); } catch {} }
  cur = null;
}
addEventListener('blur', () => { if (cur) { cur.running && (cur.att.activeMs = activeNow(), cur.syncAt = performance.now()); cur.running = false; beat(true); } });
addEventListener('focus', () => { if (cur && !cur.att.onBreak && cur.view !== 'return' && cur.att.status === 'active') { cur.syncAt = performance.now(); beat(true).then(() => { if (canRun()) { cur.running = true; cur.syncAt = performance.now(); } }); } });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && cur) { if (cur.running) cur.att.activeMs = activeNow(); cur.running = false; beat(true); } });
addEventListener('pagehide', () => {
  if (cur && cur.att.status === 'active') navigator.sendBeacon(`/api/puzzles/${cur.n}/tick`, new Blob([JSON.stringify({attemptId: cur.att.id, running: false})], {type: 'application/json'}));
});

async function openPuzzle(n) {
  try {
    await stopPuzzle();
    const v = await api(`puzzles/${n}`);
    if (!v.attempt) return briefing(v.puzzle);
    cur = {n, p: v.puzzle, att: v.attempt, sel: null, tab: 0, view: 'play', running: false, syncAt: performance.now()};
    if (v.attempt.status === 'complete') return resultScreen();
    startClock();
    if (v.attempt.onBreak) return breakScreen();
    if (v.attempt.activeMs > 0) return returnScreen();
    playScreen(); beat(true).then(() => { if (canRun()) { cur.running = true; cur.syncAt = performance.now(); } });
  } catch (e) { failed(e); }
}
async function begin(p) {
  try {
    const v = await api(`puzzles/${p.id}/start`, {});
    cur = {n: p.id, p: v.puzzle, att: v.attempt, sel: null, tab: 0, view: 'play', running: false, syncAt: performance.now()};
    startClock(); playScreen(); beat(true);
  } catch (e) { failed(e); }
}
const resume = () => { cur.view = 'play'; playScreen(); beat(true).then(() => { if (canRun()) { cur.running = true; cur.syncAt = performance.now(); } }); };

/* ------------------------------------------------------------------ puzzle briefing */
function briefing(p) {
  const mins = Math.round(p.targetSeconds / 60);
  const pol = (x, w, text) => KP('panel_card', x, 730, w, 110, {k: .3}) + T(x, 730, w, 110, text, 'c w', 'font-size:40px;font-weight:800;line-height:1.05');
  html(scene('bg_student', knav('select', false) +
    HR(310, 272, 190) + HR(1420, 272, 200) + KT('PUZZLE BRIEFING', 512, 238, 896, 72, 44) +
    KP('panel_main', 238, 340, 1440, 696) +
    KP('panel_card', 1546, 322, 334, 122, {k: .3}) + T(1546, 330, 334, 40, 'ELAPSED TIME', 'c', 'font-size:28px;font-weight:700') +
    T(1546, 372, 334, 62, '00:00:00', 'c', 'font-size:58px;font-weight:800') +
    KR('btn_navy_gold', 682, 358, 556, 76, `Puzzle${pad3(p.id)}`, {size: 54, cls: 'exo'}) +
    HR(565, 466, 150) + HR(1205, 466, 150) + T(700, 446, 520, 42, 'MISSION OVERVIEW', 'c', 'font-size:31px;font-weight:600;letter-spacing:.2em;text-indent:.2em') +
    T(380, 494, 1160, 104, esc(p.scenario) + (p.categories.length > 1 ? ` <span style="color:#9fe6ff">(${p.categories.length} linked grids: ${p.categories.map(c => esc(c.name)).join(', ')})</span>` : ''), 'c w os', `font-size:${p.scenario.length > 80 || p.categories.length > 1 ? 32 : 37}px;font-weight:600;line-height:1.2`) +
    KR('btn_navy_gold', 352, 612, 1216, 90) + KR('tag_obj', 366, 624, 390, 66, 'OBJECTIVE', {size: 40, st: 'color:#1b1400;padding-right:40px'}) +
    T(796, 618, 740, 74, 'Match one per row and column.', 'os', 'font-size:44px;font-weight:600') +
    pol(300, 418, 'ONE GRADED<br>ATTEMPT') + VR(757, 752, 64) + pol(793, 345, 'ELAPSED<br>TIME ONLY') + VR(1175, 752, 64) + pol(1214, 406, 'NO TIME LIMIT') +
    T(500, 846, 920, 50, `Target ${mins} minutes is only a scoring benchmark.`, 'c os', 'font-size:34px;font-weight:700') +
    HR(330, 966, 250) + HR(1340, 966, 250) + KB('startSolve', 'btn_gold', 618, 922, 684, 90, 'START SOLVING', {size: 56, label: `Start solving puzzle ${p.id}`})));
  bindNav(); $('#startSolve').onclick = () => begin(p);
}

/* ------------------------------------------------------------------ the grid screen */
// The two solving layouts: layout 05 until the first mark, layout 06 after it. g = the grid box (x, y, w, h, row-label width,
// header height); g2 = the same box when the puzzle has several categories and a row of grid tabs sits above it.
const PLAY = {
  play: {g: [205, 308, 783, 447, 185, 77], g2: [205, 326, 783, 429, 185, 60], tabs: [205, 274, 783, 40], cls: 'ser', clue: [1080, 380, 616, 180], clueFont: 33},
  active: {g: [75, 395, 715, 550, 172, 118], g2: [75, 444, 715, 506, 172, 70], tabs: [75, 386, 715, 46], cls: 'os', clue: [862, 460, 576, 214], clueFont: 34}
};
const layoutOf = () => (Object.keys(cur.att.marks).length || cur.marked) ? 'active' : 'play';
const cats = () => cur.p.categories, many = () => cats().length > 1;
const matchedIn = c => cur.p.categories[c].values.filter((_, i) => cur.p.slots.some((_, s) => cur.att.marks[`${c}:${i}:${s}`] === 'match')).length;
// a soft hyphen in long one-word labels, at a consonant pair near the middle (Trans-mitter), so a narrow column can wrap it
function shy(w) {
  const t = String(w); if (t.length < 9 || /\s/.test(t)) return esc(t);
  const V = /[aeiouy]/i, m = t.length / 2; let best = -1;
  for (let i = 3; i <= t.length - 3; i++) if (!V.test(t[i - 1]) && !V.test(t[i]) && t[i - 1] !== t[i] && (best < 0 || Math.abs(i - m) < Math.abs(best - m))) best = i;
  if (best < 0) best = Math.round(m);
  return esc(t.slice(0, best)) + '&shy;' + esc(t.slice(best));
}
// One tab per category grid, plus the Timeline (the draft read slot by slot), when the puzzle has more than one category.
function gridTabs(k) {
  if (!many()) return '';
  const [x, y, w, h] = PLAY[k].tabs, list = [...cats().map((c, i) => [i, `${c.name}&ensp;<small>${matchedIn(i)}/${cur.p.size}</small>`]), ['time', 'Timeline']];
  const gap = 10, tw = Math.floor((w - gap * (list.length - 1)) / list.length);
  return list.map(([t, l], n) => KB('gt' + t, cur.tab === t ? 'btn_navy_on' : 'btn_navy', x + n * (tw + gap), y, tw, h, l,
    {size: k === 'play' ? 24 : 23, cls: 'tab gtab' + (k === 'play' ? ' ser' : ''), attrs: `data-t="${t}"${cur.tab === t ? ' aria-current="true"' : ''}`, label: t === 'time' ? 'Timeline' : cats()[t].name + ' grid'})).join('');
}
function gridHtml(k) {
  const p = cur.p, n = p.size, marks = cur.att.marks, [gx, gy, gw, gh, lw, hh] = many() ? PLAY[k].g2 : PLAY[k].g, R = v => Math.round(v);
  if (cur.tab === 'time') {   // Slot × category: the item the draft puts in each slot (read-only)
    const cw = (gw - lw) / cats().length, rh = (gh - hh) / n;
    const head = `<div class="gh" style="${S(0, 0, lw + 2, hh + 2)};font-size:30px"><span>Slot</span></div>` + cats().map((c, j) => `<div class="gh" style="${S(R(lw + j * cw), 0, R(cw) + 2, hh + 2)};font-size:30px"><span>${esc(c.name)}</span></div>`).join('');
    const rows = p.slots.map((sl, s) => `<div class="gr" style="${S(0, R(hh + s * rh), lw + 2, R(rh) + 2)};font-size:30px"><span>${esc(sl)}</span></div>` +
      cats().map((c, j) => { const at = c.values.filter((_, i) => marks[`${j}:${i}:${s}`] === 'match');
        return `<div class="gt${at.length > 1 ? ' clash' : ''}" style="${S(R(lw + j * cw), R(hh + s * rh), R(cw) + 2, R(rh) + 2)};font-size:${Math.min(30, R(rh * .42))}px"><span>${at.length ? at.map(esc).join(' / ') : '&mdash;'}</span></div>`; }).join('')).join('');
    return `<div class="pg pg-${k} pg-time" style="${S(gx, gy, gw + 2, gh + 2)}">${head}${rows}</div>`;
  }
  const c = cur.tab, cat = cats()[c], cw = (gw - lw) / n, rh = (gh - hh) / n;
  const hf = Math.min(k === 'play' ? 36 : 38, Math.floor(cw * .3));
  const lf = Math.max(22, Math.min(k === 'play' ? 44 : 42, Math.floor(rh * .42)));
  const head = `<div class="gh corner" style="${S(0, 0, lw + 2, hh + 2)};font-size:${Math.min(28, hf)}px"><span>${esc(cat.name)}</span></div>` +
    p.slots.map((sl, s) => `<div class="gh" style="${S(R(lw + s * cw), 0, R(cw) + 2, hh + 2)};font-size:${hf}px"><span>${esc(sl)}</span></div>`).join('');
  const rows = cat.values.map((r, i) => `<div class="gr" style="${S(0, R(hh + i * rh), lw + 2, R(rh) + 2)};font-size:${lf}px"><span>${shy(r)}</span></div>` +
    p.slots.map((sl, s) => { const m = marks[`${c}:${i}:${s}`], on = cur.sel && cur.sel[0] === c && cur.sel[1] === i && cur.sel[2] === s;
      return `<button class="gc${m ? ' ' + m : ''}${on ? ' sel' : ''}" data-c="${c}" data-i="${i}" data-s="${s}" style="${S(R(lw + s * cw), R(hh + i * rh), R(cw) + 2, R(rh) + 2)};font-size:${Math.min(56, R(rh * .55))}px" aria-label="${esc(r)} in ${esc(sl)}${m ? ', ' + m : ''}">${m === 'match' ? '&#10003;' : m === 'eliminate' ? '&#10007;' : ''}</button>`; }).join('')).join('');
  return `<div class="pg pg-${k}" style="${S(gx, gy, gw + 2, gh + 2)}">${head}${rows}</div>`;
}
// The clues, numbered (hints refer to them by number). Long lists scroll inside the panel; if-then and exactly-one clues are marked.
function clueHtml(k) {
  const L = PLAY[k], list = cur.p.clues, [x, y, w, h] = L.clue, n = list.length;
  const f = n <= 3 ? L.clueFont : n <= 5 ? L.clueFont - 5 : n <= 8 ? (k === 'play' ? 23 : 25) : (k === 'play' ? 21 : 22);
  const items = list.map((c, i) => `<li class="${['if', 'iff', 'xor'].includes(c.kind) ? 'cond' : ''}"><b>${i + 1}.</b><span>${esc(c.text)}</span></li>`).join('');
  return `<ol class="pclues ${k} scroll" tabindex="0" aria-label="Evidence clues" style="${S(x, y, w, h)};font-size:${f}px">${items}</ol>`;
}
// The same check the server makes before grading: one match per item, one item per slot in each category. Never says what is right.
function submissionProblem() {
  const p = cur.p, m = cur.att.marks;
  for (let c = 0; c < p.categories.length; c++) {
    const cat = p.categories[c], used = new Map();
    for (let i = 0; i < p.size; i++) {
      const at = p.slots.map((_, s) => s).filter(s => m[`${c}:${i}:${s}`] === 'match');
      if (at.length !== 1) return {c, text: `${esc(cat.values[i])} (${esc(cat.name)}) needs exactly one match${at.length ? `; it has ${at.length}` : ''}.`};
      if (used.has(at[0])) return {c, text: `${esc(cat.values[used.get(at[0])])} and ${esc(cat.values[i])} (${esc(cat.name)}) are both in ${esc(p.slots[at[0]])}. Each one needs its own slot.`};
      used.set(at[0], i);
    }
  }
  return null;
}
// the compact tab row of layout 05 (serif, under a shorter header)
const TAB05 = [[290, 240], [648, 242], [1010, 264], [1384, 244]];
const nav05 = () => KH() + TABS.map(([k, l], i) => KB('nav_' + k, k === 'select' ? 'btn_navy_on' : 'btn_navy', TAB05[i][0], 116, TAB05[i][1], 50, l, {size: 30, cls: 'tab ser'})).join('');
function playScreen() {
  cur.view = 'play';
  const p = cur.p, t = tierOf(p.id), att = cur.att, k = layoutOf(), N = data.puzzles.length, hl = att.hintsLeft;
  let inner;
  if (k === 'play') {
    const chipX = [430, 625, 824, 1023];
    const chips = [1, 2, 3, 4].map(d => p.id + d > N ? '' : KR('btn_navy', chipX[d - 1], 972, 136, 52, '', {}) +
      `<span class="t" style="color:#c9d3e2;${S(chipX[d - 1] + 40, 984, 26, 28)}">${ico('lock', 26)}</span>` + T(chipX[d - 1] + 72, 974, 60, 50, String(p.id + d), 'ser', 'font-size:32px;font-weight:400;color:#d6dbe6') +
      (d < 4 && p.id + d + 1 <= N ? T(chipX[d - 1] + 150, 974, 40, 50, '&rsaquo;', 'c ser', 'font-size:40px;color:#c9d3e2') : '')).join('');
    inner = nav05() + KP('panel_main', 165, 194, 1590, 710, {k: .3}) +
      T(228, 212, 1150, 58, `PUZZLE ${pad3(p.id)} &mdash; ${esc(p.title).toUpperCase()}`, 'ser', `font-size:${Math.min(50, Math.floor(1150 / ((p.title.length + 13) * .72)))}px;letter-spacing:.03em;color:#f3eef2;text-shadow:0 2px 3px rgba(0,0,0,.7)`) +
      KR('btn_navy_gold', 1386, 220, 312, 46, t.name.toUpperCase(), {size: 28, cls: 'ser', st: 'letter-spacing:.2em;font-weight:400'}) +
      gridTabs(k) + gridHtml(k) +
      KP('panel_card', 1046, 310, 670, 312, {k: .3}) + T(1084, 320, 360, 48, `EVIDENCE CLUES<span style="font-size:22px;color:#f0d68a">&nbsp;&middot;&nbsp;${p.clues.length}</span>`, 'ser', 'font-size:33px;letter-spacing:.03em') + HR(1084, 372, 600) +
      clueHtml(k) + HR(1090, 563, 592) + T(1046, 568, 670, 44, many() ? 'In every grid: one match per row and column.' : 'One match per row and column.', 'c ser it', `font-size:${many() ? 26 : 30}px;font-weight:400;color:#f0d68a`) +
      KB('bReview', 'btn_navy', 1432, 326, 130, 38, 'REVIEW', {size: 17, cls: 'ser'}) + KB('bHint', 'btn_navy', 1572, 326, 130, 38, `AIA HINT &middot; ${hl}`, {size: 17, cls: 'ser', disabled: hl <= 0}) +
      KP('panel_card', 1046, 652, 372, 196, {k: .3}) + T(1046, 662, 372, 40, 'ACTIVE SOLVING TIME', 'c ser', 'font-size:26px;font-weight:400;letter-spacing:.06em') +
      T(1108, 698, 254, 92, clockText(activeNow()), 'c ser pt-clock', 'font-size:82px;color:#63e9f6;text-shadow:0 0 14px rgba(60,220,255,.6)') +
      HR(1070, 796, 324) + T(1046, 798, 372, 40, 'COUNTS UP &middot; NO TIME LIMIT', 'c ser', 'font-size:22px;font-weight:400;letter-spacing:.04em') +
      KB('bBreak', 'btn_navy', 1450, 660, 267, 62, 'TAKE A BREAK', {size: 26, cls: 'ser', st: 'font-weight:400;letter-spacing:.06em'}) +
      KR('btn_navy_gold', 1452, 758, 265, 82, '90% ACCURACY /<br>10% ACTIVE TIME', {size: 24, cls: 'ser', st: 'font-weight:400;line-height:1.3;letter-spacing:.04em'}) +
      KB('bMatch', 'btn_navy', 205, 792, 151, 60, 'MATCH', {size: 23, cls: 'ser'}) + KB('bElim', 'btn_navy', 372, 792, 166, 60, 'ELIMINATE', {size: 23, cls: 'ser'}) +
      KB('bClear', 'btn_navy', 553, 792, 188, 60, 'CLEAR MARK', {size: 23, cls: 'ser'}) + KB('bSubmit', 'btn_gold', 757, 792, 259, 60, 'SUBMIT ANSWER', {size: 24, cls: 'ser'}) +
      KP('panel_main', 34, 938, 1852, 124, {k: .22}) + KR('btn_navy_gold', 72, 970, 302, 58, `PUZZLE ${p.id} / ${N}`, {size: 32, cls: 'ser', st: 'font-weight:400;letter-spacing:.03em'}) +
      chips + VR(1218, 968, 60) + T(1240, 970, 620, 50, 'One graded attempt. Review before submitting.', 'c ser it', 'font-size:29px;font-weight:400;color:#f0d68a');
  } else {
    inner = knav('select', false) +
      KT(`PUZZLE ${pad3(p.id)}: ACTIVE SOLVING`, 44, 250, 950, 80, 46).replace('class="kb ribbon ttl"', 'class="kb ribbon ttl exo" data-left') +
      KP('panel_main', 50, 366, 762, 612) + gridTabs(k) + gridHtml(k) +
      KP('panel_main', 830, 368, 620, 322) + T(830, 386, 620, 52, `MISSION CLUES <span style="font-size:26px;color:#9fe6ff">&middot; ${p.clues.length}</span>`, 'c', 'font-size:38px') + HR(856, 448, 570) + clueHtml(k) +
      KP('panel_main', 1484, 280, 412, 330) + T(1484, 296, 412, 52, 'ACTIVE SOLVING', 'c', 'font-size:38px') +
      KR('btn_navy', 1510, 364, 362, 98) + T(1530, 378, 130, 72, 'TIME', '', 'font-size:44px;font-weight:800') +
      T(1660, 372, 204, 86, clockText(activeNow()), 'c os pt-clock', 'font-size:64px;font-weight:800') +
      T(1484, 466, 412, 40, '(count-up)', 'c os', 'font-size:28px;font-weight:600') + KR('btn_navy', 1530, 530, 322, 52, 'NO TIME LIMIT', {size: 28}) +
      KB('bBreak', 'btn_navy_gold', 1497, 638, 388, 88, 'TAKE A BREAK', {size: 38}) +
      KP('panel_main', 1492, 760, 398, 206) + T(1492, 770, 398, 52, 'GRADING', 'c', 'font-size:38px') + HR(1516, 830, 350) +
      T(1492, 840, 398, 56, '90% accuracy', 'c os', 'font-size:40px;font-weight:700') + T(1492, 894, 398, 56, '10% active time', 'c os', 'font-size:40px;font-weight:700') +
      KB('bMatch', 'btn_navy', 836, 738, 282, 80, 'MATCH', {size: 38}) + KB('bElim', 'btn_navy', 1142, 738, 318, 80, 'ELIMINATE', {size: 38}) +
      KB('bClear', 'btn_navy', 836, 854, 282, 90, 'CLEAR MARK', {size: 34, st: 'padding:0 20px'}) + KB('bSubmit', 'btn_gold', 1137, 854, 326, 90, 'SUBMIT ANSWER', {size: 33, st: 'padding:0 22px'}) +
      KB('bReview', 'btn_navy', 836, 962, 282, 68, 'EVIDENCE REVIEW', {size: 26}) + KB('bHint', 'btn_navy', 1142, 962, 318, 68, `AIA HINT &middot; ${hl} LEFT`, {size: 26, disabled: hl <= 0});
  }
  html(scene(k === 'play' ? 'bg_day' : 'bg_student', inner, k === 'play' ? 'ser' : ''));
  bindNav();
  document.querySelectorAll('.gc').forEach(c => c.onclick = () => selectCell(+c.dataset.c, +c.dataset.i, +c.dataset.s));
  document.querySelectorAll('.gtab').forEach(b => b.onclick = () => showTab(b.dataset.t === 'time' ? 'time' : +b.dataset.t));
  $('#bMatch').onclick = () => mark('match'); $('#bElim').onclick = () => mark('eliminate'); $('#bClear').onclick = () => mark(null);
  $('#bSubmit').onclick = trySubmit; $('#bBreak').onclick = takeBreak; $('#bHint').onclick = askHint; $('#bReview').onclick = () => reviewScreen();
  setButtons();
}
function setButtons() { const on = !!cur.sel && cur.tab !== 'time'; ['#bMatch', '#bElim', '#bClear'].forEach(s => { const b = $(s); if (b) b.disabled = !on; }); }
function showTab(t, keep) { cur.tab = t; if (!keep) cur.sel = null; playScreen(); if (keep && cur.sel) selectCell(...cur.sel); }
function selectCell(c, i, s) {
  cur.sel = [c, i, s];
  document.querySelectorAll('.gc').forEach(b => b.classList.toggle('sel', +b.dataset.c === c && +b.dataset.i === i && +b.dataset.s === s));
  setButtons(); const b = $(`.gc[data-c="${c}"][data-i="${i}"][data-s="${s}"]`); if (b) b.focus({preventScroll: true});
}
function mark(kind) {
  if (!cur?.sel || cur.view !== 'play' || cur.tab === 'time') return;
  const [c, i, s] = cur.sel, k = `${c}:${i}:${s}`, marks = cur.att.marks;
  if (kind ? marks[k] === kind : !marks[k]) return;
  if (kind) marks[k] = kind; else delete marks[k];
  if ((kind && !cur.marked && $('.pg-play')) || (many() && kind !== 'eliminate')) { cur.marked = cur.marked || !!kind; playScreen(); selectCell(c, i, s); }   // layout 05 → 06; tab counts
  else {
    cur.marked = cur.marked || !!kind;
    const b = $(`.gc[data-c="${c}"][data-i="${i}"][data-s="${s}"]`);
    if (b) { b.className = 'gc' + (kind ? ' ' + kind : '') + ' sel'; b.innerHTML = kind === 'match' ? '&#10003;' : kind === 'eliminate' ? '&#10007;' : ''; }
  }
  enqueue(() => kind ? call('commit', {cat: c, item: i, slot: s, mark: kind}) : call('clear', {cat: c, item: i, slot: s})).then(r => { cur.att.hints = r.attempt.hints; }, async e => {
    if (e.status === 401) return failed(e);
    try { const v = await api(`puzzles/${cur.n}`); cur.att.marks = v.attempt.marks; playScreen(); modal('Not saved', esc(e.message)); } catch (x) { failed(x); }
  });
}
// Submit: an incomplete grid is caught here with what is missing (the server checks again); a complete one goes to Final Submission.
function trySubmit() {
  const pr = submissionProblem();
  if (!pr) return submitScreen();
  modal('Not ready to submit', pr.text + ' Nothing has been graded.', many() ? [['Show me', () => showTab(pr.c)], ['Close', () => {}]] : undefined);
}
addEventListener('keydown', e => {
  if (!cur || cur.view !== 'play' || !$('.pg') || document.querySelector('.modal') || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if (many() && (e.key === '[' || e.key === ']')) { const tabs = [...cats().map((_, i) => i), 'time'], at = tabs.indexOf(cur.tab); showTab(tabs[(at + (e.key === ']' ? 1 : tabs.length - 1)) % tabs.length]); return; }
  if (cur.tab === 'time') return;
  const n = cur.p.size, s = cur.sel || [cur.tab, 0, 0], arrows = {ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1]};
  if (arrows[e.key]) { e.preventDefault(); selectCell(cur.tab, Math.max(0, Math.min(n - 1, s[1] + arrows[e.key][0])), Math.max(0, Math.min(n - 1, s[2] + arrows[e.key][1]))); }
  else if (cur.sel && (e.key === 'm' || e.key === 'M')) mark('match');
  else if (cur.sel && (e.key === 'e' || e.key === 'E' || e.key === 'x' || e.key === 'X')) mark('eliminate');
  else if (cur.sel && (e.key === 'Delete' || e.key === 'Backspace')) mark(null);
});

/* ------------------------------------------------------------------ break, welcome back, AIA, evidence review */
async function takeBreak() {
  if (cur.att.status !== 'active') return;
  cur.att.activeMs = activeNow(); cur.running = false; cur.syncAt = performance.now(); cur.att.onBreak = true;
  try { const r = await enqueue(() => call('break', {on: true})); adopt(r.attempt, false); breakScreen(); } catch (e) { cur.att.onBreak = false; failed(e); }
}
function breakScreen() {
  cur.view = 'break';
  html(scene('bg_student', knav('select', false) +
    HR(360, 286, 320) + HR(1240, 286, 330) + KP('panel_main', 226, 322, 1468, 678) + KT('BREAK PAUSED', 688, 252, 544, 70, 36) +
    T(400, 378, 1120, 104, 'SOLVING PAUSED', 'c', 'font-size:96px;font-weight:800;letter-spacing:.01em') + HR(430, 492, 1060) +
    KR('btn_navy', 512, 538, 894, 126) + T(540, 558, 450, 86, 'ELAPSED TIME', 'c', 'font-size:50px;font-weight:700') + VR(1010, 560, 82) +
    T(1050, 552, 320, 96, clockText(cur.att.activeMs), 'c pt-clock', 'font-size:90px;font-weight:800') +
    T(400, 690, 1120, 72, 'Time during your break is not counted.', 'c', 'font-size:50px;font-weight:600') +
    KB('bResume', 'btn_teal2', 516, 806, 884, 140, 'RESUME SOLVING', {size: 66})));
  bindNav(); $('#bResume').onclick = async () => {
    try { const r = await enqueue(() => call('break', {on: false})); adopt(r.attempt, false); resume(); } catch (e) { failed(e); }
  };
}
function returnScreen() {
  cur.view = 'return';
  html(scene('bg_student', knav('select', false) +
    HR(285, 272, 260) + HR(1378, 272, 260) + KT('RETURN TO PUZZLE', 568, 230, 784, 82, 46) +
    KP('panel_main', 310, 356, 1298, 676) +
    T(400, 388, 1120, 116, 'WELCOME BACK', 'c', 'font-size:100px;font-weight:800') + HR(480, 505, 960) +
    KR('btn_navy', 566, 548, 784, 126) + T(596, 568, 340, 86, 'ACTIVE TIME', 'c', 'font-size:44px;font-weight:700') + VR(945, 575, 72) +
    T(980, 556, 340, 108, clockText(cur.att.activeMs), 'c', 'font-size:94px;font-weight:800') +
    T(400, 686, 1120, 66, 'Your time away was not counted.', 'c', 'font-size:46px;font-weight:600') +
    KB('bCont', 'btn_teal2', 508, 780, 890, 130, 'CONTINUE SOLVING', {size: 62}) +
    HR(575, 968, 170) + HR(1170, 968, 170) + KR('btn_navy', 776, 942, 362, 56, 'NO TIME LIMIT', {size: 33})));
  bindNav(); $('#bCont').onclick = resume;
}
async function askHint() {
  if (cur.att.hintsLeft <= 0) return;
  try {
    cur.att.activeMs = activeNow(); cur.syncAt = performance.now();
    const r = await enqueue(() => call('hint')); adopt(r.attempt, cur.running); aiaScreen(r.hint);
  } catch (e) { failed(e); }
}
function aiaScreen(hint) {
  cur.view = 'aia';
  const att = cur.att, len = hint.text.length, f = len < 60 ? 66 : len < 110 ? 54 : len < 170 ? 44 : 36;
  html(scene('bg_student', knav('select', false) +
    KP('panel_main', 42, 420, 1836, 596) + KT(`AIA GUIDANCE &middot; HINT ${hint.level} OF 3`, 425, 378, 1070, 92, 50) +
    `<img class="kimg" src="${K('aia')}" alt="" style="${S(180, 506, 320, 336)}">` + VR(556, 528, 280) + VR(1310, 528, 280) +
    T(630, 500, 650, 320, esc(hint.text), 'w', `font-size:${f}px;font-weight:800;line-height:1.12`) +
    KP('panel_card', 1368, 512, 444, 148) + T(1368, 524, 444, 40, 'ACTIVE SOLVING TIME', 'c', 'font-size:29px;font-weight:700') +
    T(1368, 562, 444, 90, `<span class="pt-clock">${clockText(activeNow())}</span>`, 'c', 'font-size:80px;font-weight:800') +
    KP('panel_card', 1368, 688, 444, 148) + T(1368, 700, 444, 44, 'HINTS USED', 'c', 'font-size:33px;font-weight:700') +
    T(1368, 738, 444, 90, String(att.hints), 'c', 'font-size:80px;font-weight:800;line-height:1') +
    KB('bBack', 'btn_teal2', 562, 874, 796, 116, 'RETURN TO PUZZLE', {size: 54})));
  bindNav(); $('#bBack').onclick = () => { cur.view = 'play'; playScreen(); };
}
let notesTimer = null, notesDirty = false;
async function flushNotes() {
  clearTimeout(notesTimer); notesTimer = null;
  if (!cur || !notesDirty) return; notesDirty = false;
  try { await enqueue(() => call('notes', {notes: cur.att.notes})); } catch (e) { notesDirty = true; }
}
// the six painted clue cards: text box inside each [x, y, w, h]
const CARDS = [[110, 562, 262, 124], [444, 560, 254, 126], [770, 560, 244, 126], [110, 772, 262, 128], [444, 770, 254, 130], [770, 770, 244, 130]];
const CARD_F = [[68, 518, 314, 174], [403, 518, 305, 174], [730, 518, 292, 174], [68, 730, 314, 176], [403, 730, 305, 176], [730, 730, 292, 176]];
async function reviewScreen(page) {
  if (page == null) { cur.rpage = 0; enqueue(() => call('review')).catch(() => {}); } else cur.rpage = page;
  cur.view = 'review';
  const all = cur.p.clues, pages = Math.ceil(all.length / 6), at = cur.rpage * 6, list = all.slice(at, at + 6);
  const n = Math.max(0, ...list.map(c => c.text.length)), f = n > 84 ? 20 : n > 60 ? 22 : n > 30 ? 24 : 29;   // one size per page, set by the longest card
  const cards = list.map((c, k) => { const [x, y, w, h] = CARDS[k];
    return T(x, y, w, h, esc(c.text), 'w os', `font-size:${f}px;font-weight:600;line-height:1.15`); }).join('');
  const frames = CARD_F.map(([x, y, w, h], k) => KP('panel_card', x, y, w, h, k < list.length ? {cls: ['if', 'iff', 'xor'].includes(list[k].kind) ? 'condk' : ''} : {cls: 'ghost'}) +
    (k < list.length ? KR('btn_navy_gold', x - 6, y - 12, 78, 56, String(at + k + 1), {size: 34}) : '')).join('');
  const pager = pages > 1 ? KB('rvPrev', 'btn_navy', 660, 430, 46, 44, ico('chevL', 26), {label: 'Previous clues', disabled: !cur.rpage, st: 'padding:0'}) +
    T(712, 430, 220, 44, `CLUES ${at + 1}–${at + list.length} OF ${all.length}`, 'c', 'font-size:21px') +
    KB('rvNext', 'btn_navy', 938, 430, 46, 44, ico('chevR', 26), {label: 'More clues', disabled: cur.rpage >= pages - 1, st: 'padding:0'}) : '';
  html(scene('bg_student', knav('select', false) +
    KT('EVIDENCE REVIEW', 48, 230, 850, 80, 56).replace('class="kb ribbon ttl"', 'class="kb ribbon ttl" data-left') +
    KP('panel_card', 1160, 226, 394, 100) + T(1160, 232, 394, 38, 'ACTIVE SOLVING TIME', 'c', 'font-size:27px;font-weight:700') +
    T(1160, 264, 394, 60, `<span class="pt-clock">${clockText(activeNow())}</span>`, 'c', 'font-size:60px;font-weight:800') +
    KB('bBrk', 'btn_navy_gold', 1578, 230, 296, 76, 'TAKE A BREAK', {size: 33}) +
    HR(330, 361, 200) + HR(1394, 361, 200) + KR('btn_navy', 548, 336, 826, 50, 'CLUE REVIEW COUNTS AS SOLVING TIME.', {size: 28, st: 'letter-spacing:.07em'}) +
    KP('panel_main', 34, 414, 1000, 522) + T(82, 426, 500, 52, 'CLUE CARDS', '', 'font-size:40px') + pager + frames + cards +
    KP('panel_main', 1070, 416, 816, 520) + T(1128, 428, 600, 52, 'PERSONAL NOTES', '', 'font-size:40px') + KP('panel_card', 1098, 506, 770, 394) +
    `<textarea id="notes" class="notes" maxlength="2000" placeholder="Type your notes here…" aria-label="Personal notes" style="${S(1116, 520, 734, 366)}">${esc(cur.att.notes)}</textarea>` +
    KB('bBackGrid', 'btn_navy_gold', 36, 972, 430, 80, 'BACK TO GRID', {size: 38, icon: ico('chevL', 36)})));
  bindNav();
  $('#notes').oninput = e => { cur.att.notes = e.target.value; notesDirty = true; clearTimeout(notesTimer); notesTimer = setTimeout(flushNotes, 900); };
  $('#bBackGrid').onclick = async () => { await flushNotes(); cur.view = 'play'; playScreen(); };
  $('#bBrk').onclick = async () => { await flushNotes(); takeBreak(); };
  const rp = $('#rvPrev'), rn = $('#rvNext'); if (rp) rp.onclick = () => reviewScreen(cur.rpage - 1); if (rn) rn.onclick = () => reviewScreen(cur.rpage + 1);
}

/* ------------------------------------------------------------------ final submission and result */
function submitScreen() {
  cur.view = 'submit';
  html(scene('bg_student', knav('select', false) +
    KP('panel_main', 58, 392, 1806, 640) + KT('FINAL SUBMISSION', 104, 300, 780, 70, 42).replace('class="kb ribbon ttl"', 'class="kb ribbon ttl" data-left') +
    KP('panel_main', 1452, 294, 374, 140, {k: .26}) + T(1452, 302, 374, 36, 'ACTIVE SOLVING TIME', 'c', 'font-size:26px;font-weight:700') +
    KR('btn_navy', 1470, 342, 338, 78) + T(1470, 342, 338, 78, `<span class="pt-clock">${clockText(activeNow())}</span>`, 'c', 'font-size:66px;font-weight:800') +
    KP('panel_card', 108, 456, 630, 278) + T(108, 464, 630, 52, 'ASSIGNMENT SUMMARY', 'c', 'font-size:36px') + HR(122, 528, 602) +
    T(132, 540, 582, 180, 'Complete the Peripheral Threshold Logic Grid by applying the given clues to determine the correct arrangements.', 'c w', 'font-size:33px;font-weight:600;line-height:1.2') +
    KP('panel_card', 108, 790, 630, 198) + KR('btn_navy_gold', 200, 764, 464, 60, 'GRADING WEIGHTS', {size: 34}) +
    T(150, 846, 240, 70, '90%', 'c', 'font-size:66px;font-weight:800') + T(150, 912, 240, 46, 'ACCURACY', 'c', 'font-size:34px') + VR(425, 856, 104) +
    T(460, 846, 250, 70, '10%', 'c', 'font-size:66px;font-weight:800') + T(460, 912, 250, 46, 'ACTIVE TIME', 'c', 'font-size:34px') +
    KP('panel_card', 776, 458, 1044, 124) + T(776, 468, 1044, 104, 'READY TO SUBMIT?', 'c', 'font-size:74px;font-weight:800') +
    KR('btn_navy_gold', 904, 616, 792, 78, 'ONE GRADED ATTEMPT', {size: 46, st: 'color:#ffd23c;letter-spacing:.03em'}) +
    T(790, 700, 1020, 86, 'This is your only graded submission for this assignment.<br>Be sure to review your answers before you submit.', 'c w', 'font-size:32px;font-weight:600;line-height:1.2') +
    KB('bConfirm', 'btn_gold', 822, 834, 474, 134, 'CONFIRM<br>SUBMISSION', {size: 46, label: 'Confirm submission', st: 'line-height:1.05'}) +
    KB('bKeep', 'btn_navy', 1348, 834, 452, 134, 'KEEP<br>REVIEWING', {size: 46, label: 'Keep reviewing', st: 'line-height:1.05'})));
  bindNav();
  $('#bKeep').onclick = () => { cur.view = 'play'; playScreen(); };
  $('#bConfirm').onclick = async () => {
    $('#bConfirm').disabled = true;
    try {
      cur.att.activeMs = activeNow(); cur.syncAt = performance.now();
      const r = await enqueue(() => call('submit'));
      if (r.solved) { adopt(r.attempt, false); stopClock(); return resultScreen(); }
      adopt(r.attempt, cur.running); cur.view = 'play'; playScreen();
      modal('Not ready to submit', esc(r.problem || 'Every item needs exactly one match.') + ' Nothing has been graded.');
    } catch (e) { failed(e); }
  };
}
// chamfered cyan box in the kit style (for plain screens)
async function resultScreen() {
  const r = cur.att.result, p = cur.p, id = p.id, last = id >= data.puzzles.length;
  stopClock();
  const rows = [['Score', `${r.score} / 100`], ['Accuracy', `${r.accuracy}%`], ['Active Time', `${clockText(r.activeSeconds * 1000)} <small>(target ${clockText(r.targetSeconds * 1000)})</small>`], ['Time Score', `${r.timeScore}%`],
    ['Correct Placements', `${r.correct} of ${r.placements}`], ['Hints Used', `${cur.att.hints}`]];
  html(scene('bg_student', knav('progress', false) +
    HR(285, 272, 260) + HR(1378, 272, 260) + KT(`PUZZLE ${pad3(id)} COMPLETE`, 548, 230, 824, 82, 44) +
    KP('panel_main', 300, 340, 1320, 700) +
    T(340, 370, 1240, 60, `${esc(codeOf(id))}: ${esc(p.title)} &middot; ${esc(tierOf(id).name)}`, 'c', 'font-size:40px;font-weight:800') + HR(500, 446, 920) +
    KP('panel_card', 400, 478, 780, 380) + rows.map(([k, v], i) => T(436, 494 + i * 58, 400, 56, k, '', 'font-size:30px;font-weight:700;color:#cfe6ff') +
      T(800, 494 + i * 58, 350, 56, v, 'r', `font-size:32px;font-weight:800${i === 0 ? ';color:#ffd23c' : ''}`) + (i ? `<i class="tline" style="${S(430, 494 + i * 58, 720, 2)}"></i>` : '')).join('') +
    KP('card_gold', 1230, 478, 290, 380) + T(1230, 498, 290, 50, 'GRADE', 'c', 'font-size:34px;font-weight:800') +
    T(1230, 552, 290, 230, r.letter, 'c', 'font-size:190px;font-weight:800;color:#ffd23c;text-shadow:0 0 22px rgba(255,180,40,.6)') +
    T(1230, 784, 290, 50, 'READ-ONLY', 'c', 'font-size:24px;font-weight:700;color:#cfe8d8;letter-spacing:.08em') +
    KB('bSel', 'btn_navy', 372, 900, 380, 100, 'PUZZLE SELECT', {size: 32}) + KB('bNext', 'btn_gold', 770, 892, 380, 116, last ? 'ALL PUZZLES' : 'NEXT PUZZLE', {size: 38}) +
    KB('bProg', 'btn_navy', 1168, 900, 380, 100, 'MY PROGRESS', {size: 32})));
  bindNav();
  await refresh().catch(() => {});
  $('#bSel').onclick = () => leave(() => selectScreen(id));
  $('#bProg').onclick = () => leave(progress);
  $('#bNext').onclick = () => leave(() => (last || data.puzzles[id].status === 'locked') ? selectScreen(id) : openPuzzle(id + 1));
}

/* ------------------------------------------------------------------ my progress */
let progTier = null, progPage = 0;
const PROG_ROWS = [711, 766, 821, 876, 931], PROG_COLS = [[68, 507], [507, 729], [729, 980], [980, 1318]];
// tier tiles: fraction text box, chip position, bar track
const PROG_TILES = [[610, 813, 599, 350], [1040, 1198, 1023, 356], [1470, 1640, 1453, 368]];
function progress() {
  const all = data.puzzles, n = nDone(all), done = all.filter(p => p.status === 'complete');
  const rows = progTier == null ? done : done.filter(p => tierOf(p.id).name === progTier);
  const pages = Math.max(1, Math.ceil(rows.length / 5)); progPage = Math.min(progPage, pages - 1);
  const shown = rows.slice(progPage * 5, progPage * 5 + 5);
  const TF = [[570, 405], [995, 408], [1424, 422]];
  const tiles = data.tiers.map((t, i) => {
    const list = tierList(t), d = nDone(list), open = tierOpen(t), [fx, cx, bx, bw] = PROG_TILES[i];
    return KP('panel_card', TF[i][0], 322, TF[i][1], 196) + T(TF[i][0], 332, TF[i][1], 50, t.name.toUpperCase(), 'c', 'font-size:36px;letter-spacing:.04em') +
      T(fx, 398, 175, 52, `${d}/${list.length}`, '', 'font-size:56px;font-weight:700') +
      (open ? KR('btn_navy', cx - 3, 394, 146, 60, `${Math.round(100 * d / list.length)}%`, {size: 40})
            : KR('btn_navy', cx, 394, 186, 60, 'LOCKED', {size: 30, icon: ico('lock', 34), st: 'font-weight:700'})) +
      BAR(bx, 465, bw, 26, 100 * d / list.length);
  }).join('');
  const cell = (k, y, text, cls = 'c', st = '') => { const [a, b] = PROG_COLS[k]; return T(a + 10, y + 4, b - a - 20, 47, text, cls + ' os', 'font-size:31px;font-weight:600' + (st ? ';' + st : '')); };
  const body = shown.length ? shown.map((p, r) => { const y = PROG_ROWS[r];
    return `<button class="prow" id="row${p.id}" data-p="${p.id}" aria-label="View result of puzzle ${p.id}" style="${S(70, y + 1, 1206, 53)}"></button>` +
      cell(0, y, `${esc(codeOf(p.id))}: ${esc(p.title)}`, '', 'padding-left:16px;overflow:hidden;text-overflow:ellipsis') + cell(1, y, p.letter) + cell(2, y, `${p.accuracy}%`) + cell(3, y, hms(p.activeSeconds)); }).join('')
    : T(80, 716, 1190, 50, 'No completed puzzles yet. Finish a puzzle and its result appears here.', 'c os', 'font-size:28px;font-weight:600;color:#c9d8ec');
  const pager = pages > 1 ? KR('btn_navy', 1040, 600, 220, 46, `PAGE ${progPage + 1} / ${pages}`, {size: 21}) +
    KB('ppPrev', 'btn_navy', 984, 600, 48, 46, ico('chevL', 28), {label: 'Previous page', disabled: progPage === 0, st: 'padding:0'}) +
    KB('ppNext', 'btn_navy', 1268, 600, 48, 46, ico('chevR', 28), {label: 'Next page', disabled: progPage >= pages - 1, st: 'padding:0'}) : '';
  const tierLabel = TIER_ORDER.includes(progTier) ? progTier : 'Foundation';
  const lines = [656, 711, 766, 821, 876, 931].map(y => `<i class="tline" style="${S(70, y, 1206, 2)}"></i>`).join('') + PROG_COLS.slice(1).map(([a]) => `<i class="tline v" style="${S(a, 658, 2, 330)}"></i>`).join('');
  html(scene('bg_student', knav('progress', false) +
    KT('MY PROGRESS', 44, 226, 712, 66, 44).replace('class="kb ribbon ttl"', 'class="kb ribbon ttl" data-left') +
    KR('btn_navy', 1376, 226, 486, 64, `TOTAL ACTIVE TIME:&nbsp;<b style="font-weight:800">${hms(data.summary.activeSeconds)}</b>`, {size: 30, st: 'font-weight:700'}) +
    KP('panel_main', 46, 300, 1826, 248) + T(100, 322, 420, 52, 'COMPLETED', 'c', 'font-size:40px;letter-spacing:.03em') +
    T(100, 372, 420, 88, `${n}/${all.length}`, 'c', 'font-size:94px;font-weight:700') + BAR(89, 475, 440, 30, 100 * n / all.length) + tiles +
    KP('panel_main', 46, 578, 1252, 452) + T(106, 590, 880, 56, 'COMPLETED PUZZLES&nbsp;<span style="font-size:30px">(READ-ONLY)</span>', '', 'font-size:38px') +
    KP('panel_card', 66, 654, 1214, 338, {k: .16}) + lines +
    T(104, 662, 400, 46, 'Puzzle', 'os', 'font-size:34px') + T(507, 662, 222, 46, 'Grade', 'c os', 'font-size:34px') + T(729, 662, 251, 46, 'Accuracy', 'c os', 'font-size:34px') + T(980, 662, 298, 46, 'Active Time', 'c os', 'font-size:34px') +
    body + pager +
    KP('panel_main', 1352, 590, 518, 190) + KR('btn_navy', 1388, 612, 456, 124) +
    T(1400, 616, 200, 72, '90%', 'c', 'font-size:66px;font-weight:800') + T(1400, 680, 200, 36, 'ACCURACY', 'c', 'font-size:27px') +
    T(1586, 622, 60, 100, '/', 'c', 'font-size:84px;font-weight:300') + T(1636, 616, 200, 72, '10%', 'c', 'font-size:66px;font-weight:800') + T(1626, 680, 220, 36, 'ACTIVE TIME', 'c', 'font-size:27px') +
    KR('tag_obj', 1500, 728, 216, 40, 'GRADING', {size: 26, st: 'color:#1b1400;padding-right:18px'}) +
    KB('vTier', progTier ? 'btn_teal2' : 'btn_navy_gold', 1357, 818, 508, 97, `VIEW RESULTS<br><small>(${tierLabel.toUpperCase()})</small>`, {size: 38, label: `View results: ${tierLabel}`, st: 'line-height:1.05'}) +
    KB('vAll', progTier ? 'btn_navy_gold' : 'btn_teal2', 1357, 938, 508, 97, 'VIEW RESULTS<br><small>(ALL COMPLETED)</small>', {size: 38, label: 'View results: all completed', st: 'line-height:1.05'})));
  bindNav();
  $('#vTier').onclick = () => { progTier = progTier == null ? 'Foundation' : TIER_ORDER[(TIER_ORDER.indexOf(progTier) + 1) % TIER_ORDER.length]; progPage = 0; progress(); };
  $('#vAll').onclick = () => { progTier = null; progPage = 0; progress(); };
  const pv = $('#ppPrev'), nx = $('#ppNext'); if (pv) pv.onclick = () => { progPage--; progress(); }; if (nx) nx.onclick = () => { progPage++; progress(); };
  document.querySelectorAll('.prow').forEach(b => b.onclick = () => openPuzzle(Number(b.dataset.p)));
}

/* ------------------------------------------------------------------ how to play */
function howTo() {
  const items = [
    ['PLACE EVERY ITEM IN A SLOT', 'Slots run in order, first to last. In each grid, every item takes exactly one slot and every slot holds one item. Items from different grids may share a slot.'],
    ['DRAFT FREELY', 'Select a cell, then MATCH (&check;) or ELIMINATE (&#10007;). Marks are your draft: change them as often as you like. Nothing is graded until you submit.'],
    ['LINKED GRIDS', 'Advanced and Elite puzzles have one grid per category: switch with the tabs above the grid (or the [ and ] keys). The Timeline shows your draft slot by slot.'],
    ['ONE GRADED SUBMISSION', 'Submit when every item has one match. It is graded once, even with wrong placements, and the next puzzle unlocks. Accuracy = correct placements out of all.'],
    ['ACTIVE TIME', 'The timer counts up with no limit and is 10% of the grade (target 4, 7 or 10 minutes by tier). It pauses on a break, in another window or when you leave the puzzle.'],
    ['AIA HINTS', 'Each puzzle has 3 hints, in three steps: a strategy for its kind of clue, a clue to re-read, then the slots still possible for one item. None gives the full answer.']];
  html(scene('bg_student', knav('help') + HR(285, 272, 260) + HR(1378, 272, 260) + KT('HOW TO PLAY', 568, 230, 784, 82, 46) +
    KP('panel_main', 330, 352, 1260, 680) +
    items.map(([h, t], i) => { const x = 372 + (i % 2) * 596, y = 388 + Math.floor(i / 2) * 210;
      return KP('panel_card', x, y, 580, 192) + T(x + 28, y + 16, 524, 44, h, 'cy', 'font-size:25px;font-weight:800') +
        T(x + 28, y + 62, 524, 116, t, 'w top', 'font-size:22px;font-weight:600;line-height:1.33;color:#e6eef8'); }).join('')));
  bindNav();
}

/* ------------------------------------------------------------------ start */
document.addEventListener('DOMContentLoaded', () => { fit(); enter(null); });
