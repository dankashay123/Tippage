import { CATEGORIES, BASES, compute } from './calc.js';
import {
  loadSettings, saveSettings, loadShifts, saveShifts, uid,
  putPhoto, getPhoto, delPhoto, requestPersistence, DEFAULT_SETTINGS,
  loadStubs, saveStubs,
} from './store.js';
import { compareStub, sameStub, wagesWithOT } from './paystub-parse.js';
import { estimatePaycheck, earningsFromShifts, taxYear, RATES_YEAR } from './payroll.js';

// ---------- state ----------
let settings = loadSettings();
let shifts = loadShifts();
let stubs = loadStubs();     // paychecks
let shiftsTab = 'shifts';    // Shifts tab: 'shifts' | 'pay'
let draft = null;          // shift being edited
const pending = new Map();  // photo key → Blob, added in the open form but not saved yet
const removed = new Set();  // photo keys to delete on save
const PHOTO_KIND = { receipt: 'Receipt', sheet: 'Checkout sheet', other: 'Photo' };
const shiftPhotos = (sh) => sh.photos || (sh.hasPhoto ? [{ key: sh.id, kind: 'receipt' }] : []);
const photoBlob = (key) => pending.get(key) || getPhoto(key);
let calMonth = null;       // 'YYYY-MM' for shifts calendar
let calDay = null;         // selected day filter
let insightRange = '90';
let dirty = false;          // unsaved edits in the open shift form
let stashT;                 // pending draft autosave
let editingId = null;       // id of the shift open in the form (null = new)
let currentRoute = null;
const scrollMem = {};       // route → scrollY, restored on Home/Shifts/Insights
const K_DRAFT = 'tippage.draft.v1';
const isStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');

// ---------- formatting ----------
const usd = (c, dec = 2) => {
  const n = (c || 0) / 100;
  return (n < 0 ? '−$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
};
const usd0 = (c) => usd(c, 0);
const plain = (c) => ((c || 0) / 100).toFixed(2);
const pct = (x, d = 1) => (x * 100).toFixed(d) + '%';
const hrs = (h) => h ? (Math.floor(h) + 'h ' + String(Math.round((h % 1) * 60)).padStart(2, '0') + 'm') : '—';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toCents = (v) => { const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : Math.round(n * 100); };
const centsInput = (c) => (c ? (c / 100).toFixed(2) : '');

// ---------- dates ----------
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseD = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => ymd(new Date());
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return ymd(d); };
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dow = (s) => parseD(s).getDay();
const weekStartOf = (s) => addDays(s, -((dow(s) - settings.weekStart + 7) % 7));
const fmtDate = (s) => { const d = parseD(s); return `${DOW[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`; };
const nShifts = (n) => `${n} shift${n === 1 ? '' : 's'}`;
const relDate = (s) => { const t = today(); return s === t ? 'Today' : s === addDays(t, -1) ? 'Yesterday' : fmtDate(s); };
const fmtShort = (s) => { const d = parseD(s); return `${d.getMonth() + 1}/${d.getDate()}`; };
const fmtTime = (t) => {
  if (!t) return '';
  let [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${pad(m)} ${ap}`;
};

// ---------- aggregates ----------
const sorted = () => [...shifts].sort((a, b) => (b.date + b.start).localeCompare(a.date + a.start));
function summarize(list) {
  const s = { n: list.length, net: 0, wages: 0, buyout: 0, pay: 0, hours: 0, sales: 0, card: 0, cash: 0, tipOut: 0, guests: 0, vol: 0, qualified: 0, autoGrat: 0 };
  for (const sh of list) {
    const r = compute(sh);
    s.net += r.netTips; s.wages += r.wages; s.buyout += r.buyout; s.pay += r.totalPay; s.hours += r.hours;
    s.sales += r.totalSales; s.card += r.cardTips; s.cash += r.cash; s.tipOut += r.tipOutTotal;
    s.guests += sh.guests || 0; s.vol += r.nonCash + r.cash; s.qualified += r.qualifiedTips; s.autoGrat += r.autoGrat;
  }
  s.perHour = s.hours ? s.pay / s.hours : 0;
  s.tipsPerHour = s.hours ? s.net / s.hours : 0;
  s.tipPct = s.sales ? s.vol / s.sales : 0;
  s.avgNet = s.n ? s.net / s.n : 0;
  s.tipOutPct = (s.card + s.cash) ? s.tipOut / (s.card + s.cash) : 0;
  return s;
}
const inRange = (from, to) => shifts.filter((s) => s.date >= from && s.date <= to);

// ---------- router ----------
function go(hash) { location.hash = hash; }
window.addEventListener('hashchange', render);

function render() {
  const [, route = 'home', id] = (location.hash || '#/home').split('/');
  if (currentRoute) scrollMem[currentRoute] = window.scrollY;
  if (currentRoute === 'add' && route !== 'add' && dirty) stashDraft(); // leaving mid-entry: keep it
  currentRoute = route;
  const tabOf = { taxes: 'shifts', paycheck: 'shifts', paychecks: 'shifts', stub: 'shifts', stubedit: 'shifts', import: 'shifts', shift: 'shifts', edit: 'shifts' }[route] || route;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.route === tabOf));
  if (!settings.onboarded && !shifts.length && route === 'home') return renderWelcome();
  renderRoute(route, id);
  const keep = ['home', 'shifts', 'insights'].includes(route) ? scrollMem[route] || 0 : 0;
  window.scrollTo(0, keep);
  countUp();
}

function renderRoute(route, id) {
  switch (route) {
    case 'shifts': return renderShifts();
    case 'add': return renderEdit(null);
    case 'edit': return renderEdit(id);
    case 'shift': return renderDetail(id);
    case 'insights': return renderInsights();
    case 'settings': return renderSettings();
    case 'import': return renderImport();
    case 'paychecks': shiftsTab = 'pay'; return renderShifts();
    case 'paycheck': return renderPayEstimate(id);
    case 'taxes': return renderTaxes(id);
    case 'stub': return renderStub(id);
    case 'stubedit': return renderStubEdit(id);
    default: return renderHome();
  }
}

// ---------- small components ----------
const header = (title, sub = '', right = '', eyebrow = '') =>
  `<header class="top"><div>${eyebrow ? `<div class="eyebrow">${eyebrow}</div>` : ''}<h1>${title}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div>${right}</header>`;

/** Smooth area sparkline for a short series of values. */
function sparkline(values, labels, upto = values.length - 1) {
  // Line runs only through `upto` (today); later days are just axis labels.
  const w = 360, h = 56, slots = values.length, max = Math.max(1, ...values);
  const pts = values.slice(0, upto + 1).map((v, i) => [(i / (slots - 1)) * w, h - 6 - (v / max) * (h - 14)]);
  if (pts.length === 1) pts.push([pts[0][0] + 0.01, pts[0][1]]);
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], cx = (x0 + x1) / 2;
    d += ` C${cx},${y0} ${cx},${y1} ${x1},${y1}`;
  }
  const last = pts[pts.length - 1];
  const dots = pts.map(([x, y], i) => values[i] ? `<circle cx="${x}" cy="${y}" r="3.2" fill="#6bf7b9" stroke="#0a1611" stroke-width="2"/>` : '').join('');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3cf0a0" stop-opacity=".35"/><stop offset="1" stop-color="#3cf0a0" stop-opacity="0"/></linearGradient>
    <linearGradient id="sl" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#22c9ad"/><stop offset="1" stop-color="#6bf7b9"/></linearGradient></defs>
    <path d="${d} L${last[0]},${h} L0,${h} Z" fill="url(#sg)" stroke="none"/>
    <path d="${d}" fill="none" stroke="url(#sl)" stroke-width="2.4" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    ${dots}</svg>
    <div class="spark-l">${labels.map((l) => `<span>${l}</span>`).join('')}</div>`;
}

function shiftRow(sh) {
  const r = compute(sh);
  const meta = [sh.section, sh.type, r.hours ? hrs(r.hours) : ''].filter(Boolean).join(' · ');
  const bo = sh.buyout ? ` <span class="badge ${r.buyoutPending ? 'warn' : 'ok'}">${r.buyoutPending ? 'Buyout · awaiting paycheck' : 'Buyout ' + usd(r.buyout)}</span>` : '';
  return `<a class="row" href="#/shift/${sh.id}">
    <div class="date-chip"><span>${DOW[dow(sh.date)]}</span><b>${parseD(sh.date).getDate()}</b></div>
    <div class="grow"><div class="t">${relDate(sh.date)}</div><div class="m">${esc(meta)}${bo}</div></div>
    <div class="right"><div class="t money">${usd(r.netTips)}</div><div class="m">${r.hours ? usd(r.effHourly) + '/hr' : usd0(r.totalSales) + ' sales'}</div></div>
  </a>`;
}

function barChart(items, { height = 140, fmt = usd0, highlightLast = false } = {}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  const w = 100 / Math.max(1, items.length);
  return `<div class="bars" style="height:${height}px">${items.map((it, i) => `
    <div class="bar-col" style="width:${w}%">
      <div class="bar-val">${it.value ? fmt(it.value) : ''}</div>
      <div class="bar ${(highlightLast && i === items.length - 1) || it.hi ? 'hi' : ''} ${it.value ? '' : 'empty'}" style="height:${(it.value / max) * 100}%"></div>
      <div class="bar-lbl">${esc(it.label)}</div>
    </div>`).join('')}</div>`;
}

function stat(label, value, sub = '') {
  return `<div class="stat"><div class="sl">${label}</div><div class="sv">${value}</div>${sub ? `<div class="ss">${sub}</div>` : ''}</div>`;
}

// ---------- HOME ----------
function renderFirstRun() {
  const t = today();
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  view.innerHTML = `
    ${header(settings.name ? `${greet}, ${esc(settings.name)}` : greet, '', `<a class="icon-btn" href="#/settings" aria-label="Settings">${ICON.gear}</a>`, `<img class="logo-sm" src="icons/icon-64.png" alt=""> ${fmtDate(t)}`)}
    ${installCard()}
    <section class="card hero first">
      <h2 class="first-h">Let’s log your first shift</h2>
      <ol class="steps">
        <li><span>1</span><div><b>Scan your receipt</b><em>The Shift Review Summary. Numbers fill in for you.</em></div></li>
        <li><span>2</span><div><b>Check the gold fields</b><em>Tip-outs and net tips are worked out automatically.</em></div></li>
        <li><span>3</span><div><b>Save</b><em>Your week, month and hourly rate build from there.</em></div></li>
      </ol>
      <a class="btn wide" href="#/add">${ICON.camera} Log a shift</a>
    </section>
    <p class="fine center">Tip: add a photo of your checkout sheet too. It’s saved with the shift.</p>`;
}

function renderHome() {
  if (!shifts.length) return renderFirstRun();
  const t = today();
  const ws = weekStartOf(t);
  const week = summarize(inRange(ws, addDays(ws, 6)));
  const lastWs = addDays(ws, -7);
  const lastWeek = summarize(inRange(lastWs, addDays(lastWs, 6)));
  const monthStart = t.slice(0, 8) + '01';
  const month = summarize(inRange(monthStart, t));
  const year = summarize(inRange(t.slice(0, 4) + '-01-01', t.slice(0, 4) + '-12-31'));

  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const s = addDays(ws, -7 * i);
    weeks.push({ label: fmtShort(s), value: summarize(inRange(s, addDays(s, 6))).pay });
  }

  const goal = settings.weeklyGoal;
  const goalPct = goal ? Math.min(1, week.pay / goal) : 0;
  const delta = week.pay - lastWeek.pay;
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const hello = settings.name ? `${greet}, ${esc(settings.name)}` : greet;
  const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  const daily = days.map((d) => summarize(inRange(d, d)).pay);
  const recent = sorted().slice(0, 4);
  const cap = 2500000;

  view.innerHTML = `
    ${header(hello, '', `<a class="icon-btn" href="#/settings" aria-label="Settings">${ICON.gear}</a>`, `<img class="logo-sm" src="icons/icon-64.png" alt=""> ${fmtDate(t)}`)}
    ${installCard()}
    <section class="hero card">
      <div class="hero-l">This pay week · ${fmtShort(ws)} – ${fmtShort(addDays(ws, 6))}</div>
      <div class="hero-v money" data-count="${week.pay}">${usd(week.pay)}</div>
      <div class="hero-s">${usd(week.net)} tips${week.wages ? ` + ${usd(week.wages)} wages` : ''}${week.buyout ? ` + ${usd(week.buyout)} buyout` : ''} · ${nShifts(week.n)} · ${hrs(week.hours)}</div>
      ${sparkline(daily, days.map((d) => DOW[dow(d)][0]), Math.max(0, days.indexOf(t)))}
      ${lastWeek.n ? `<div class="pill ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲' : '▼'} ${usd0(Math.abs(delta))} vs last week</div>` : ''}
      ${goal ? `<div class="goal"><div class="goal-bar"><div style="width:${goalPct * 100}%"></div></div>
        <div class="goal-t"><span>${pct(goalPct, 0)} of ${usd0(goal)} goal</span><span>${goal > week.pay ? usd0(goal - week.pay) + ' to go' : 'Goal hit 🎉'}</span></div></div>` : ''}
    </section>

    ${ctaCard()}
    ${ratesCard()}
    ${backupCard()}
    ${nextPayCard()}
    ${paycheckCard()}
    ${buyoutCard()}
    <div class="grid3">
      ${stat('Per hour', week.hours ? usd(week.perHour) : '—', 'this week')}
      ${stat(MONTHS[parseD(t).getMonth()], usd0(month.pay), nShifts(month.n))}
      ${stat(t.slice(0, 4), usd0(year.pay), nShifts(year.n))}
    </div>

    <section class="card">
      <div class="card-h"><h2>Last 8 weeks</h2><span class="muted">take-home</span></div>
      ${barChart(weeks, { highlightLast: true })}
    </section>

    <section class="card">
      <div class="card-h"><h2>Recent shifts</h2><a href="#/shifts" class="link">See all</a></div>
      ${recent.length ? `<div class="list">${recent.map(shiftRow).join('')}</div>` :
        `<div class="empty-state"><img class="logo-empty" src="icons/logo.jpg" alt=""><p>No shifts yet. After your next checkout, tap <b>+</b> and scan your receipt.</p><a class="btn" href="#/add">${ICON.plus} Log a shift</a></div>`}
    </section>

    ${(() => {
      const ty = taxYear(stubs, { year: t.slice(0, 4), filing: settings.filing || 'single', today: t });
      if (ty.ytd.n) return `<a class="card" href="#/taxes" style="display:block">
        <div class="card-h"><h2>No Tax on Tips</h2><span class="muted">${t.slice(0, 4)} · from paystubs ›</span></div>
        <div class="goal"><div class="goal-bar alt"><div style="width:${Math.min(100, ty.ytd.tips / cap * 100)}%"></div></div>
        <div class="goal-t"><span>${usd0(ty.ytd.tips)} qualified tips</span><span>${usd0(cap)} cap</span></div></div>
        <p class="fine">Estimated ${ty.refund >= 0 ? 'refund' : 'to owe'}: <b>${usd0(Math.abs(ty.refund))}</b>${ty.tipsSaving > 0 ? `, the tips deduction saves you ${usd0(ty.tipsSaving)}` : ''}. Tap for your W-2 so far.</p></a>`;
      return year.n ? `<section class="card">
      <div class="card-h"><h2>No Tax on Tips</h2><span class="muted">${t.slice(0, 4)} est.</span></div>
      <div class="goal"><div class="goal-bar alt"><div style="width:${Math.min(100, year.qualified / cap * 100)}%"></div></div>
      <div class="goal-t"><span>${usd0(year.qualified)} qualified tips</span><span>${usd0(cap)} cap</span></div></div>
      <p class="fine">Net tips you kept, minus auto-gratuity (mandatory service charges don't qualify). Import your paystubs for exact numbers and a refund estimate.</p>
    </section>` : '';
    })()}
  `;
}

// ---------- SHIFTS ----------
function renderShifts() {
  if (shiftsTab === 'pay') return renderPaychecks();
  const t = today();
  calMonth = calMonth || t.slice(0, 7);
  const [y, m] = calMonth.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const daysIn = new Date(y, m, 0).getDate();
  const lead = (first.getDay() - settings.weekStart + 7) % 7;
  const byDay = {};
  for (const s of shifts) if (s.date.startsWith(calMonth)) (byDay[s.date] ||= []).push(s);
  const monthSum = summarize(shifts.filter((s) => s.date.startsWith(calMonth)));
  const dayNet = (l) => l.reduce((a, s) => a + compute(s).netTips, 0);
  const maxDay = Math.max(1, ...Object.values(byDay).map(dayNet));

  let cells = '';
  for (let i = 0; i < lead; i++) cells += '<div class="cal-c blank"></div>';
  for (let d = 1; d <= daysIn; d++) {
    const ds = `${calMonth}-${pad(d)}`;
    const list = byDay[ds];
    const net = list ? list.reduce((a, s) => a + compute(s).netTips, 0) : 0;
    cells += `<button style="--heat:${list ? (0.25 + 0.75 * dayNet(list) / maxDay).toFixed(2) : 0}" class="cal-c ${list ? 'has' : ''} ${ds === t ? 'today' : ''} ${ds === calDay ? 'sel' : ''}" data-day="${ds}">
      <span>${d}</span>${list ? `<i>${usd0(net)}</i>` : ''}</button>`;
  }
  const dows = Array.from({ length: 7 }, (_, i) => `<div class="cal-h">${DOW[(i + settings.weekStart) % 7][0]}</div>`).join('');

  const facets = shiftFacets();

  view.innerHTML = `
    ${header('Shifts', `${shifts.length} logged`, `<a class="icon-btn" href="#/add" aria-label="Add shift">${ICON.plus}</a>`)}
    ${segTabs('shifts')}
    <section class="card cal">
      <div class="cal-nav">
        <button class="icon-btn sm" data-cal="-1" aria-label="Previous month">‹</button>
        <div><b>${MONTHS[m - 1]} ${y}</b><div class="muted small">${usd0(monthSum.pay)} · ${nShifts(monthSum.n)} · ${hrs(monthSum.hours)}</div></div>
        <button class="icon-btn sm" data-cal="1" aria-label="Next month">›</button>
      </div>
      <div class="cal-g">${dows}${cells}</div>
    </section>
    ${shifts.length > 1 ? `<div class="search">
      <label class="search-in">${ICON.search}<input type="search" id="sq" placeholder="Search notes, months, sections…" value="${esc(shiftQ)}" autocomplete="off" enterkeyhint="search"></label>
      <div class="chips fchips" id="fchips">${facets.map((f) => `<button type="button" class="chip sm ${shiftF.has(f.k) ? 'on' : ''}" data-f="${esc(f.k)}">${esc(f.label)}</button>`).join('')}</div>
    </div>` : ''}
    <div id="shift-list">${shiftListHtml()}</div>
  `;
  const sq = $('#sq');
  if (sq) sq.oninput = () => { shiftQ = sq.value; $('#shift-list').innerHTML = shiftListHtml(); };

  view.onclick = (e) => {
    const tb = e.target.closest('[data-tab]');
    if (tb) { shiftsTab = tb.dataset.tab; scrollMem.shifts = 0; renderShifts(); return window.scrollTo(0, 0); }
    const c = e.target.closest('[data-cal]');
    if (c) { const d = new Date(y, m - 1 + Number(c.dataset.cal), 1); calMonth = ymd(d).slice(0, 7); calDay = null; return renderShifts(); }
    const day = e.target.closest('[data-day]');
    if (day) { calDay = calDay === day.dataset.day ? null : day.dataset.day; return renderShifts(); }
    if (e.target.closest('[data-clear]')) { calDay = null; return renderShifts(); }
    const f = e.target.closest('[data-f]');
    if (f) { shiftF.has(f.dataset.f) ? shiftF.delete(f.dataset.f) : shiftF.add(f.dataset.f); f.classList.toggle('on'); $('#shift-list').innerHTML = shiftListHtml(); return; }
    if (e.target.closest('[data-fclear]')) { shiftQ = ''; shiftF.clear(); calDay = null; return renderShifts(); }
    const ad = e.target.closest('[data-addday]');
    if (ad) { e.preventDefault(); pendingDate = ad.dataset.addday; go('#/add'); }
  };
}
let pendingDate = null;
let pendingTemplate = null;

// ---------- search & filters ----------
let shiftQ = '';
const shiftF = new Set();
function shiftFacets() {
  const out = [];
  if (shifts.some((s) => s.buyout)) out.push({ k: 'buyout', label: 'Buyouts', test: (s) => s.buyout });
  if (shifts.some((s) => s.buyout && s.buyoutPay == null)) out.push({ k: 'pending', label: 'Awaiting paycheck', test: (s) => s.buyout && s.buyoutPay == null });
  const count = (key) => { const m = new Map(); for (const s of shifts) if (s[key]) m.set(s[key], (m.get(s[key]) || 0) + 1); return [...m.keys()].sort((a, b) => m.get(b) - m.get(a)); };
  const secs = count('section'), types = count('type');
  if (secs.length > 1) for (const v of secs.slice(0, 6)) out.push({ k: 'sec:' + v, label: v, test: (s) => s.section === v, group: 'sec' });
  if (types.length > 1) for (const v of types) out.push({ k: 'type:' + v, label: v, test: (s) => s.type === v, group: 'type' });
  if (shifts.some((s) => shiftPhotos(s).length)) out.push({ k: 'photos', label: 'Has photos', test: (s) => shiftPhotos(s).length > 0 });
  if (shifts.some((s) => s.notes)) out.push({ k: 'notes', label: 'Has notes', test: (s) => !!s.notes });
  return out;
}
function searchText(s) {
  const d = parseD(s.date);
  return [s.date, MONTHS[d.getMonth()], MONTHS[d.getMonth()].slice(0, 3), String(d.getFullYear()), DOW[d.getDay()], s.section, s.type, s.notes,
    s.buyout ? 'buyout' : ''].filter(Boolean).join(' ').toLowerCase();
}
function filteredShifts() {
  const facets = shiftFacets().filter((f) => shiftF.has(f.k));
  // Chips in the same group (two sections) mean either one; different kinds must all match.
  const groups = new Map();
  for (const f of facets) { const g = f.group || f.k; (groups.get(g) || groups.set(g, []).get(g)).push(f.test); }
  const words = shiftQ.toLowerCase().split(/\s+/).filter(Boolean);
  return sorted().filter((s) => (calDay ? s.date === calDay : true)
    && [...groups.values()].every((tests) => tests.some((t) => t(s)))
    && (!words.length || ((txt) => words.every((w) => txt.includes(w)))(searchText(s))));
}
function shiftListHtml() {
  const list = filteredShifts();
  const filtering = !!(shiftQ.trim() || shiftF.size);
  const groups = [];
  for (const s of list) {
    const w = weekStartOf(s.date);
    let g = groups[groups.length - 1];
    if (!g || g.w !== w) groups.push(g = { w, items: [] });
    g.items.push(s);
  }
  const all = summarize(list);
  const bar = filtering || calDay ? `<div class="filter-chip">${calDay && !filtering ? `Showing ${fmtDate(calDay)}` : `${nShifts(all.n)} · ${usd(all.pay)} · ${all.hours ? usd(all.perHour) + '/hr' : hrs(all.hours)}`}
    <button data-${filtering ? 'fclear' : 'clear'}>Clear ✕</button></div>` : '';
  if (!groups.length) return bar + (filtering
    ? `<div class="empty-state"><p>No shifts match.</p></div>`
    : `<div class="empty-state"><p>${calDay ? 'No shift on this day.' : 'No shifts logged yet.'}</p><a class="btn" href="#/add" ${calDay ? `data-addday="${calDay}"` : ''}>Log a shift</a></div>`);
  return bar + groups.map((g) => {
    const s = summarize(g.items);
    return `<section class="card">
      <div class="card-h"><h2>Week of ${fmtShort(g.w)}</h2><span class="money">${usd(s.pay)}</span></div>
      <div class="muted small wk-meta">${usd(s.net)} tips · ${hrs(s.hours)} · ${s.hours ? usd(s.perHour) + '/hr' : ''}</div>
      <div class="list">${g.items.map(shiftRow).join('')}</div>
    </section>`;
  }).join('');
}

// ---------- ADD / EDIT ----------
function newShift() {
  const last = sorted()[0];
  // Logging after midnight almost always means last night's shift.
  const date = pendingDate || (new Date().getHours() < 5 ? addDays(today(), -1) : today());
  pendingDate = null;
  const sameDow = pendingTemplate || sorted().find((s) => dow(s.date) === dow(date));
  const tpl = pendingTemplate;
  pendingTemplate = null;
  return {
    id: null, date,
    start: sameDow?.start || settings.defaultStart,
    end: sameDow?.end || settings.defaultEnd,
    breakMin: 0,
    section: tpl?.section || last?.section || '',
    type: sameDow?.type || 'Dinner',
    sales: {}, guests: 0,
    nonCashTips: 0, autoGrat: 0, cashTips: 0,
    feePct: settings.feePct,
    tipOuts: (tpl?.tipOuts || settings.tipOuts).map((t) => ({ name: t.name, pct: t.pct, base: t.base })),
    wage: tpl?.wage ?? settings.wage,
    notes: '', photos: [], buyout: false, buyoutPay: null,
  };
}

function money(name, label, val, hint = '') {
  return `<label class="field"><span>${label}${hint ? `<em>${hint}</em>` : ''}</span>
    <div class="money-in"><b>$</b><input name="${name}" inputmode="decimal" placeholder="0.00" value="${centsInput(val)}" autocomplete="off"></div></label>`;
}
function chips(name, options, current) {
  return `<div class="chips" data-chips="${name}">${options.map((o) =>
    `<button type="button" class="chip ${o === current ? 'on' : ''}" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
}

function renderEdit(id) {
  const existing = id ? shifts.find((s) => s.id === id) : null;
  if (id && !existing) return go('#/shifts');
  let restored = false;
  if (existing) draft = structuredClone(existing);
  else {
    const stash = readDraft();
    if (stash) { draft = stash; restored = true; } else draft = newShift();
  }
  if (quickFiles && !existing) { draft = newShift(); restored = false; } // quick-log starts fresh
  draft.photos = shiftPhotos(draft).map((p) => ({ ...p })).filter((p) => existing || !p.unsaved);
  pending.clear(); removed.clear();
  dirty = restored; editingId = existing?.id || null;
  drawEdit(existing, null, restored);
  if (quickFiles && !existing) { const f = quickFiles; quickFiles = null; runScan(null, f); }
}
let quickFiles = null; // receipt photos picked from the Home quick-log card

function stashDraft() {
  if (!draft || draft.id) return; // only brand-new shifts are stashed
  try { localStorage.setItem(K_DRAFT, JSON.stringify({ at: Date.now(), draft: { ...draft, photos: draft.photos.filter((p) => !pending.has(p.key)) } })); } catch {}
}
function readDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(K_DRAFT) || 'null');
    if (d && !d.draft.id && Date.now() - d.at < 36 * 3600e3) return d.draft;
  } catch {}
  return null;
}
const clearDraft = () => { clearTimeout(stashT); localStorage.removeItem(K_DRAFT); };

function scanCard(scan) {
  if (scan?.busy) {
    return `<section class="card scan" id="scan"><h3>Scanning receipt</h3>
      <div class="goal-bar"><div id="scan-bar" style="width:0%"></div></div>
      <div class="muted small" id="scan-lbl" style="margin-top:8px">Starting…</div></section>`;
  }
  let body = '';
  if (scan?.error) body = `<div class="scan-res bad">${esc(scan.error)}</div>`;
  else if (scan) {
    const n = scan.filled.length;
    body = n ? `<div class="scan-res">Filled ${n} field${n === 1 ? '' : 's'} <span class="muted">(outlined in gold)</span>.
      ${scan.checks.map((c) => `<div class="chk ${c.ok ? 'ok' : 'bad'}">${c.ok ? '✓' : '!'} ${c.label}${c.ok ? '' : `: got ${usd(c.got)}, receipt says ${usd(c.expected)}. Check these`}</div>`).join('')}
      ${scan.derived ? `<div class="chk warn">! ${esc(CATEGORIES.find((c) => c.key === scan.derived)?.label)} couldn't be read, so it was worked out from the total</div>` : ''}
      ${scan.filled.includes('nonCashTips') && !scan.verified?.tips ? `<div class="chk bad">! Couldn’t double-check tips. Compare Non-cash tips and Auto grat with your receipt</div>` : ''}
      ${scan.verified?.tipsVia === 'amount' ? '<div class="chk ok">✓ Tips add up to the receipt’s total amount</div>' : ''}
      ${Object.keys(draft.sales).length && !scan.verified?.sales ? `<div class="chk bad">! Couldn’t double-check sales. Compare with your receipt</div>` : ''}
      ${!scan.filled.includes('nonCashTips') ? '<div class="chk warn">! Tips weren’t found. Add a photo of the “Tips &amp; Fees Earned” part</div>' : ''}
      ${!scan.checks.length ? '<div class="chk warn">! No totals found to double-check against. Compare with your receipt</div>' : ''}
      </div>` : `<div class="scan-res bad">Couldn't find any numbers. Try a flatter photo in good light that shows the whole receipt, or type them in.</div>`;
  }
  return `<section class="card scan" id="scan">
    <div class="two">
      <label class="btn scan-btn">${ICON.camera} Receipt<input type="file" accept="image/*" multiple id="scan-in" hidden></label>
      <label class="btn ghost scan-btn">${ICON.camera} Sheet photo<input type="file" accept="image/*" id="sheet-in" hidden></label>
    </div>
    ${body || '<p class="fine center">Scan your Shift Review Summary (1–2 photos, flat, good light) and the numbers fill in. Add a photo of your checkout sheet for your records. Everything stays on your phone.</p>'}
  </section>`;
}

function drawEdit(existing, scan, restored = false) {
  view.innerHTML = `
    ${header(existing ? 'Edit shift' : 'Log shift', existing ? fmtDate(existing.date) : 'Scan your receipt or type it in', `<button class="icon-btn" data-cancel aria-label="Cancel">${ICON.x}</button>`)}
    <form id="f" autocomplete="off">
      ${restored ? `<div class="banner">You have an unsaved shift, so it’s been restored. <button type="button" data-fresh>Start over</button></div>` : ''}
      ${scanCard(scan)}
      <section class="card">
        <h3>When & where</h3>
        <div class="two">
          <label class="field"><span>Date</span><input type="date" name="date" value="${draft.date}" required></label>
          <label class="field"><span>Break (min)</span><input name="breakMin" inputmode="numeric" placeholder="0" value="${draft.breakMin || ''}"></label>
        </div>
        <div class="two">
          <label class="field"><span>Clock in</span><input type="time" name="start" value="${draft.start}"></label>
          <label class="field"><span>Clock out</span><input type="time" name="end" value="${draft.end}"></label>
        </div>
        <div class="dup" id="dup" hidden></div>
        <div class="field"><span>Section</span>${chips('section', settings.sections, draft.section)}</div>
        <div class="field"><span>Shift</span>${chips('type', settings.shiftTypes, draft.type)}</div>
        <label class="switch-row"><div class="grow"><b>Buyout today?</b><span>Your share only shows up on the paycheck. This shift is flagged until you import that paystub.</span></div>
          <span class="tog"><input type="checkbox" name="buyout" ${draft.buyout ? 'checked' : ''}><span></span></span></label>
        <div id="bo-pay" ${draft.buyout ? '' : 'hidden'}>${money('buyoutPay', 'Buyout pay', draft.buyoutPay, draft.buyoutFrom && draft.buyoutFrom !== 'manual' ? 'from paystub' : 'leave blank until payday')}</div>
      </section>

      <section class="card">
        <h3>Sales <em>“Sales &amp; Taxes Summary”</em></h3>
        <div class="two">${CATEGORIES.map((c) => money('sales.' + c.key, c.label, draft.sales[c.key])).join('')}</div>
        <div class="calc-line"><span>Total net sales</span><b id="o-sales"></b></div>
        <div class="calc-line sub"><span>Bar bev (draft + liquor + wine)</span><b id="o-barbev"></b></div>
        <label class="field"><span>Guests served</span><input name="guests" inputmode="numeric" placeholder="0" value="${draft.guests || ''}"></label>
      </section>

      <section class="card">
        <h3>Tips <em>“Tips &amp; Fees Earned”</em></h3>
        <div class="two">
          ${money('nonCashTips', 'Non-cash tips', draft.nonCashTips)}
          ${money('autoGrat', 'Auto grat', draft.autoGrat, 'gratuity & fees')}
          ${money('cashTips', 'Cash tips', draft.cashTips)}
          <label class="field"><span>Card fee withheld</span><div class="money-in suffix"><input name="feePct" inputmode="decimal" value="${draft.feePct}"><b>%</b></div></label>
        </div>
        <div class="calc-line sub"><span>Tips withheld</span><b id="o-fee"></b></div>
        <div class="calc-line"><span>C/C Tips <em>(= Total tips &amp; fees)</em></span><b id="o-card"></b></div>
      </section>

      <section class="card">
        <h3>Tip-outs <em>tap an amount to override</em></h3>
        <div id="tipouts"></div>
        <div class="calc-line"><span>Total tip out</span><b id="o-tipout"></b></div>
      </section>

      <section class="card">
        <h3>Pay &amp; notes</h3>
        ${money('wage', 'Hourly wage', draft.wage, '/hr')}
        <div class="calc-line sub"><span id="o-hours-l">Hours</span><b id="o-wages"></b></div>
        <label class="field"><span>Notes</span><textarea name="notes" rows="2" placeholder="Big party on 64, slow patio…">${esc(draft.notes)}</textarea></label>
        <div class="field"><span>Photos <em>saved with this shift</em></span>
          <div class="gallery" id="gallery"></div>
          <label class="btn ghost sm">${ICON.camera} Add photo<input type="file" accept="image/*" multiple id="photo-in" hidden></label>
        </div>
      </section>
      ${existing ? `<button type="button" class="btn danger wide" data-delete>Delete shift</button>` : ''}
      <div class="spacer"></div>
    </form>
    <div class="savebar">
      <div><div class="muted small">Net tips</div><div class="money big" id="o-net"></div><div class="muted small" id="o-total"></div></div>
      <button class="btn" data-save>${existing ? 'Save' : 'Save shift'}</button>
    </div>
  `;

  renderTipOutRows();
  refreshCalc();
  renderGallery($('#gallery'), draft.photos, true);
  for (const name of scan?.filled || []) $(`[name="${name}"]`)?.closest('.field')?.classList.add('scanned');

  const f = $('#f');
  f.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.name) return;
    if (el.name.startsWith('sales.')) draft.sales[el.name.slice(6)] = toCents(el.value);
    else if (el.name.startsWith('to.')) {
      const i = Number(el.name.slice(3));
      draft.tipOuts[i].override = el.value === '' ? null : toCents(el.value);
      el.closest('.to-row').classList.toggle('ovr', draft.tipOuts[i].override != null);
    }
    else if (['nonCashTips', 'autoGrat', 'cashTips', 'wage'].includes(el.name)) draft[el.name] = toCents(el.value);
    else if (el.name === 'buyout') { draft.buyout = el.checked; $('#bo-pay').hidden = !el.checked; if (!el.checked) { draft.buyoutPay = null; draft.buyoutFrom = null; } }
    else if (el.name === 'buyoutPay') { draft.buyoutPay = el.value.trim() === '' ? null : toCents(el.value); draft.buyoutFrom = draft.buyoutPay == null ? null : 'manual'; }
    else if (el.name === 'feePct') draft.feePct = parseFloat(el.value) || 0;
    else if (['guests', 'breakMin'].includes(el.name)) draft[el.name] = parseInt(el.value) || 0;
    else draft[el.name] = el.value;
    markDirty();
    refreshCalc();
  });
  f.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName === 'TEXTAREA') return;
    e.preventDefault();
    const fields = [...f.querySelectorAll('input:not([type=file]):not([type=date]):not([type=time]), textarea')].filter((x) => x.offsetParent);
    const next = fields[fields.indexOf(e.target) + 1];
    next ? next.focus() : e.target.blur();
  });
  f.addEventListener('focusout', (e) => {
    const el = e.target;
    if (el.inputMode === 'decimal' && el.name !== 'feePct' && el.value !== '') el.value = (toCents(el.value) / 100).toFixed(2);
  });
  f.querySelectorAll('input[inputmode]').forEach((x) => x.setAttribute('enterkeyhint', 'next'));
  f.addEventListener('focusin', (e) => { if (e.target.inputMode === 'decimal') setTimeout(() => e.target.select(), 0); });
  f.addEventListener('submit', (e) => { e.preventDefault(); save(); });

  view.onclick = (e) => {
    const chip = e.target.closest('.chip');
    if (chip) {
      const box = chip.parentElement; const key = box.dataset.chips;
      const v = chip.dataset.v;
      draft[key] = draft[key] === v ? '' : v;
      markDirty();
      box.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.v === draft[key]));
      return;
    }
    const reset = e.target.closest('[data-reset]');
    if (reset) { draft.tipOuts[Number(reset.dataset.reset)].override = null; renderTipOutRows(); refreshCalc(); return; }
    if (e.target.closest('[data-cancel]')) return cancelEdit(existing);
    if (e.target.closest('[data-fresh]')) { clearDraft(); dirty = false; draft = newShift(); pending.clear(); return drawEdit(null, null); }
    if (e.target.closest('[data-delete]')) return deleteShift(draft.id);
    const rm = e.target.closest('[data-rmphoto]');
    if (rm) { removePhoto(rm.dataset.rmphoto); markDirty(); renderGallery($('#gallery'), draft.photos, true); return; }
    const vw = e.target.closest('[data-view]');
    if (vw) return openViewer(vw.dataset.view);
  };
  $('.savebar [data-save]').onclick = save;
  $('#photo-in').onchange = async (e) => {
    for (const file of e.target.files) addPhoto(await shrinkImage(file), 'other');
    markDirty();
    renderGallery($('#gallery'), draft.photos, true);
  };
  $('#scan-in').onchange = (e) => runScan(existing, [...e.target.files]);
  $('#sheet-in').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    for (const p of draft.photos.filter((x) => x.kind === 'sheet')) removePhoto(p.key);
    addPhoto(await shrinkImage(file), 'sheet');
    markDirty();
    renderGallery($('#gallery'), draft.photos, true);
    toast('Checkout sheet saved to this shift');
  };
}

async function runScan(existing, files) {
  if (!files.length) return;
  $('#scan').outerHTML = scanCard({ busy: true });
  let mod;
  try {
    mod = await import('./scan.js');
    const r = await mod.scanReceipts(files, {
      defaultFeePct: draft.feePct || settings.feePct,
      onProgress: (f, label) => {
        const bar = $('#scan-bar'), lbl = $('#scan-lbl');
        if (bar) bar.style.width = Math.round(f * 100) + '%';
        if (lbl) lbl.textContent = label;
      },
    });
    const v = r.result;
    const filled = [];
    const setF = (key, val, name = key) => { if (val != null) { draft[key] = val; filled.push(name); } };
    if (v.date) setF('date', v.date);
    if (v.start) { setF('start', v.start); setF('end', v.end); }
    setF('guests', v.guests);
    for (const [k, c] of Object.entries(v.sales || {})) { draft.sales[k] = c; filled.push('sales.' + k); }
    setF('nonCashTips', v.nonCashTips);
    setF('autoGrat', v.autoGrat);
    if (v.cashTips) setF('cashTips', v.cashTips);
    if (v.feePct != null && v.feePct > 0 && v.feePct <= 10) setF('feePct', v.feePct);
    // Keep the photos with the shift; a re-scan replaces the earlier receipt photos.
    for (const p of draft.photos.filter((x) => x.kind === 'receipt')) removePhoto(p.key);
    for (const file of files) addPhoto(await shrinkImage(file), 'receipt');
    dirty = true;
    drawEdit(existing, { filled, checks: r.checks, derived: v.derived, verified: r.verified });
  } catch (err) {
    console.error(err);
    drawEdit(existing, { error: 'Scanning failed: ' + (err.message || err) + '. Check your connection the first time (the reader downloads once), or type the numbers in.' });
  }
}

function markDirty() {
  dirty = true;
  if (!editingId) { clearTimeout(stashT); stashT = setTimeout(stashDraft, 400); }
}

function cancelEdit(existing) {
  const leave = () => {
    dirty = false; pending.clear(); removed.clear();
    if (!existing) clearDraft();
    existing ? location.replace('#/shift/' + existing.id) : (history.length > 1 ? history.back() : go('#/home'));
  };
  if (!dirty) return leave();
  sheet({
    title: existing ? 'Discard your changes?' : 'Discard this shift?',
    message: existing ? 'Your edits to this shift won’t be saved.' : 'Nothing you entered will be saved.',
    actions: [{ label: existing ? 'Discard changes' : 'Discard shift', style: 'danger', run: leave }, { label: 'Keep editing' }],
  });
}

function addPhoto(blob, kind) {
  const key = uid();
  pending.set(key, blob);
  draft.photos.push({ key, kind, size: blob.size });
}
function removePhoto(key) {
  if (pending.has(key)) pending.delete(key); else removed.add(key);
  draft.photos = draft.photos.filter((p) => p.key !== key);
}

function renderGallery(el, photos, editable) {
  if (!el) return;
  el.innerHTML = photos.map((p) => `<div class="ph" data-view="${p.key}">
    <img data-key="${p.key}" alt="${PHOTO_KIND[p.kind] || 'Photo'}"><span>${PHOTO_KIND[p.kind] || 'Photo'}</span>
    ${editable ? `<button type="button" data-rmphoto="${p.key}" aria-label="Remove photo">✕</button>` : ''}</div>`).join('');
  el.querySelectorAll('img[data-key]').forEach(async (img) => {
    try { const b = await photoBlob(img.dataset.key); if (b) img.src = URL.createObjectURL(b); } catch {}
  });
}

async function openViewer(key) {
  const b = await photoBlob(key);
  if (!b) return;
  const url = URL.createObjectURL(b);
  const v = document.createElement('div');
  v.className = 'viewer';
  v.innerHTML = `<button class="icon-btn" aria-label="Close">${ICON.x}</button><img src="${url}" alt="Photo">`;
  v.onclick = (e) => { if (e.target.tagName !== 'IMG') { v.remove(); URL.revokeObjectURL(url); } };
  document.body.appendChild(v);
}

function renderTipOutRows() {
  const r = compute(draft);
  $('#tipouts').innerHTML = r.tipOuts.map((t, i) => `
    <div class="to-row ${t.override != null ? 'ovr' : ''}">
      <div class="grow"><div class="t">${esc(t.name)}</div><div class="m">${t.pct}% of ${BASES[t.base]?.toLowerCase() || t.base} · <span id="o-tobase-${i}"></span></div></div>
      <div class="money-in sm"><b>$</b><input name="to.${i}" inputmode="decimal" value="${t.override != null ? centsInput(t.override) : ''}" placeholder="${plain(t.auto)}"></div>
      <button type="button" class="reset" data-reset="${i}" aria-label="Use automatic amount">↺</button>
    </div>`).join('') || '<p class="muted small">No tip-out rules. Add them in Settings.</p>';
}

function refreshCalc() {
  const r = compute(draft);
  const set = (id, v) => { const el = $('#' + id); if (el) el.textContent = v; };
  set('o-sales', usd(r.totalSales));
  set('o-barbev', usd(r.barbev));
  set('o-fee', '−' + usd(r.fee));
  set('o-card', usd(r.cardTips));
  set('o-tipout', usd(r.tipOutTotal));
  set('o-net', usd(r.netTips));
  set('o-hours-l', `Hours: ${hrs(r.hours)}`);
  set('o-wages', r.wages ? usd(r.wages) + ' wages' : '');
  set('o-total', r.hours ? `${usd(r.totalPay)} total · ${usd(r.effHourly)}/hr` : '');
  const dupEl = $('#dup');
  if (dupEl) {
    const other = shifts.find((x) => x.date === draft.date && x.id !== draft.id);
    dupEl.hidden = !other;
    if (other) dupEl.innerHTML = `You already logged ${relDate(other.date).toLowerCase() === 'today' ? 'a shift today' : 'a shift on ' + fmtDate(other.date)} (${usd(compute(other).netTips)}). That’s fine for a double; just make sure it isn’t a duplicate.`;
  }
  r.tipOuts.forEach((t, i) => {
    set(`o-tobase-${i}`, usd(r[t.base] || 0));
    const inp = $(`[name="to.${i}"]`); if (inp) inp.placeholder = plain(t.auto);
  });
}

async function save() {
  const f = $('#f');
  if (!draft.date) { f.date.focus(); return; }
  const isNew = !draft.id;
  clearDraft(); // cancel any pending autosave before the draft gets an id
  if (isNew) { draft.id = uid(); draft.created = Date.now(); }
  draft.updated = Date.now();
  try {
    for (const p of draft.photos) if (pending.has(p.key)) await putPhoto(p.key, pending.get(p.key));
    for (const k of removed) await delPhoto(k);
    pending.clear(); removed.clear();
  } catch (err) { toast('A photo could not be saved'); }
  delete draft.hasPhoto;
  shifts = isNew ? [...shifts, draft] : shifts.map((s) => (s.id === draft.id ? draft : s));
  saveShifts(shifts);
  requestPersistence();
  dirty = false; clearDraft();
  if (isNew && !settings.onboarded) { settings.onboarded = true; saveSettings(settings); }
  toast(isNew ? `Shift saved · ${usd(compute(draft).netTips)} net` : 'Changes saved');
  location.replace('#/shift/' + draft.id);
}

function deleteShift(id) {
  const sh = shifts.find((s) => s.id === id);
  if (!sh) return;
  shifts = shifts.filter((s) => s.id !== id);
  saveShifts(shifts);
  dirty = false;
  let undone = false;
  location.replace('#/shifts');
  toast(`Deleted ${relDate(sh.date)}`, {
    action: 'Undo', ms: 6000,
    run: () => { undone = true; shifts = [...shifts, sh]; saveShifts(shifts); render(); toast('Shift restored'); },
    done: async () => { if (!undone) for (const p of shiftPhotos(sh)) { try { await delPhoto(p.key); } catch {} } },
  });
}

function shrinkImage(file, max = 1600) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => res(b || file), 'image/jpeg', 0.8);
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => res(file);
    img.src = URL.createObjectURL(file);
  });
}

// ---------- DETAIL ----------
function checkoutText(sh, r) {
  const lines = [
    ['Total Sales for the shift', plain(r.totalSales)],
    ['C/C Tips', plain(r.cardTips)],
    ['Auto Grat', plain(r.autoGrat)],
    ['Cash Tips', r.cash ? plain(r.cash) : 'X'],
    ...r.tipOuts.map((t) => [`Tip out to ${t.name}`, plain(t.amount)]),
    ['Total Tip out', plain(r.tipOutTotal)],
    ['Net Tips', plain(r.netTips)],
  ];
  return lines;
}

function renderDetail(id) {
  const sh = shifts.find((s) => s.id === id);
  if (!sh) return go('#/shifts');
  const r = compute(sh);
  const sheet = checkoutText(sh, r);
  const salesRows = CATEGORIES.filter((c) => sh.sales[c.key]).map((c) => [c.label, usd(sh.sales[c.key])]);
  const kv = (rows) => rows.map(([k, v, cls = '']) => `<div class="kv ${cls}"><span>${k}</span><b>${v}</b></div>`).join('');

  view.innerHTML = `
    ${header(fmtDate(sh.date), [sh.start && sh.end ? `${fmtTime(sh.start)} – ${fmtTime(sh.end)}` : '', sh.section, sh.type].filter(Boolean).map(esc).join(' · '),
      `<a class="icon-btn" href="#/edit/${sh.id}" aria-label="Edit">${ICON.edit}</a>`)}
    <section class="hero card">
      <div class="hero-l">Net tips</div>
      <div class="hero-v money" data-count="${r.netTips}">${usd(r.netTips)}</div>
      <div class="hero-s">${r.hours ? `${hrs(r.hours)} · ${usd(r.tipsPerHour)}/hr in tips` : ''}${r.wages ? ` · ${usd(r.totalPay)} with wages` : ''}</div>
    </section>

    <div class="grid3">
      ${stat('Tip %', pct(r.tipPct), 'of net sales')}
      ${stat('Tip-out', pct(r.tipOutPct), 'of your tips')}
      ${stat('Per guest', sh.guests ? usd(r.perGuest) : '—', sh.guests ? `${sh.guests} guests` : '')}
    </div>

    <section class="card sheet">
      <div class="card-h"><h2>Checkout sheet</h2><button class="link" data-copy>Copy</button></div>
      ${kv(sheet.map(([k, v], i) => [k, v === 'X' ? 'X' : '$' + v, i === sheet.length - 1 ? 'total' : (k === 'Total Tip out' ? 'strong' : '')]))}
    </section>

    <section class="card">
      <h3>Sales</h3>
      ${kv([...salesRows, ['Total net sales', usd(r.totalSales), 'strong']])}
    </section>
    <section class="card">
      <h3>Tips</h3>
      ${kv([
        ['Non-cash tips', usd(r.nonCash)],
        ['Auto grat', usd(r.autoGrat)],
        [`Tips withheld (${sh.feePct}%)`, '−' + usd(r.fee)],
        ['Cash tips', usd(r.cash)],
        ...r.tipOuts.map((t) => [`${esc(t.name)} <em>${t.override != null ? 'manual' : t.pct + '%'}</em>`, '−' + usd(t.amount)]),
        ['Net tips', usd(r.netTips), 'strong'],
      ])}
    </section>
    <section class="card">
      <h3>Pay</h3>
      ${kv([
        ['Hours', hrs(r.hours) + (sh.breakMin ? ` (${sh.breakMin}m break)` : '')],
        ['Wage', sh.wage ? usd(sh.wage) + '/hr' : 'Not set'],
        ['Wages earned', usd(r.wages)],
        sh.buyout ? ['Buyout share', r.buyoutPending ? '<span class="badge warn">Awaiting paycheck</span>' : usd(r.buyout) + (sh.buyoutFrom && sh.buyoutFrom !== 'manual' ? ' <em>from paystub</em>' : '')] : null,
        [sh.buyout ? 'Take-home (tips + wages + buyout)' : 'Take-home (tips + wages)', usd(r.totalPay), 'strong'],
        ['Effective hourly', r.hours ? usd(r.effHourly) : '—'],
      ].filter(Boolean))}
      ${r.buyoutPending ? '<p class="chk warn">Buyout pay fills in when you import the paystub for this week (Shifts → Paychecks), or tap Edit to type it in.</p>' : ''}
    </section>
    ${sh.notes ? `<section class="card"><h3>Notes</h3><p class="notes">${esc(sh.notes)}</p></section>` : ''}
    ${shiftPhotos(sh).length ? `<section class="card"><h3>Photos</h3><div class="gallery" id="gallery"></div></section>` : ''}
    <div class="two">
      <button class="btn ghost" data-dup>Duplicate</button>
      <a class="btn ghost" href="#/edit/${sh.id}">Edit</a>
    </div>
    ${(() => {
      const list = sorted(); const i = list.findIndex((x) => x.id === sh.id);
      const newer = list[i - 1], older = list[i + 1];
      return newer || older ? `<nav class="pager">
        ${older ? `<a href="#/shift/${older.id}" class="pg"><span>‹ Older</span><b>${fmtDate(older.date)}</b></a>` : '<span></span>'}
        ${newer ? `<a href="#/shift/${newer.id}" class="pg r"><span>Newer ›</span><b>${fmtDate(newer.date)}</b></a>` : '<span></span>'}
      </nav>` : '';
    })()}
  `;
  pending.clear();
  renderGallery($('#gallery'), shiftPhotos(sh), false);

  view.onclick = async (e) => {
    const vw = e.target.closest('[data-view]');
    if (vw) return openViewer(vw.dataset.view);
    if (e.target.closest('[data-copy]')) {
      const txt = `${fmtDate(sh.date)}\n` + sheet.map(([k, v]) => `${k}: ${v === 'X' ? 'X' : '$' + v}`).join('\n');
      try { await navigator.clipboard.writeText(txt); toast('Copied'); } catch { toast('Copy not available'); }
    }
    if (e.target.closest('[data-dup]')) {
      pendingTemplate = sh;
      go('#/add');
    }
  };
}

// ---------- INSIGHTS ----------
function renderInsights() {
  const t = today();
  const ranges = { '30': 'Last 30d', '90': 'Last 90d', ytd: 'This year', all: 'All time' };
  let list = shifts;
  if (insightRange === 'ytd') list = inRange(t.slice(0, 4) + '-01-01', t);
  else if (insightRange !== 'all') list = inRange(addDays(t, -Number(insightRange) + 1), t);
  const s = summarize(list);

  const byDow = Array.from({ length: 7 }, (_, i) => (i + settings.weekStart) % 7).map((d) => {
    const l = list.filter((x) => dow(x.date) === d);
    const ss = summarize(l);
    return { label: DOW[d], value: Math.round(ss.avgNet), n: l.length, perHour: ss.tipsPerHour };
  });
  const best = [...byDow].filter((d) => d.n).sort((a, b) => b.value - a.value)[0];
  if (best) best.hi = true;

  const groupBy = (key) => {
    const m = {};
    for (const x of list) { const k = x[key] || '—'; (m[k] ||= []).push(x); }
    return Object.entries(m).map(([k, l]) => ({ k, ...summarize(l) })).sort((a, b) => b.tipsPerHour - a.tipsPerHour || b.avgNet - a.avgNet);
  };
  const tipOutBy = {};
  for (const x of list) for (const to of compute(x).tipOuts) tipOutBy[to.name] = (tipOutBy[to.name] || 0) + to.amount;
  const bestShift = [...list].sort((a, b) => compute(b).netTips - compute(a).netTips)[0];

  const table = (rows) => rows.length ? `<div class="tbl"><div class="tr th"><span></span><span>Shifts</span><span>Avg tips</span><span>Tips/hr</span></div>${rows.map((g) =>
    `<div class="tr"><span>${esc(g.k)}</span><span>${g.n}</span><span>${usd0(g.avgNet)}</span><span>${g.hours ? usd(g.tipsPerHour) : '—'}</span></div>`).join('')}</div>` : '<p class="muted small">No data</p>';

  view.innerHTML = `
    ${header('Insights', ranges[insightRange])}
    <div class="seg">${Object.entries(ranges).map(([k, v]) => `<button class="${k === insightRange ? 'on' : ''}" data-range="${k}">${v}</button>`).join('')}</div>
    ${!s.n ? `<div class="empty-state"><p>No shifts in this range yet.</p></div>` : `
    <div class="grid2">
      ${stat('Take-home', usd0(s.pay), `${nShifts(s.n)} · ${hrs(s.hours)}`)}
      ${stat('Effective hourly', s.hours ? usd(s.perHour) : '—', `${usd(s.tipsPerHour)} tips/hr`)}
      ${stat('Avg per shift', usd(s.avgNet), 'net tips')}
      ${stat('Tip %', pct(s.tipPct), 'of net sales')}
      ${stat('Sales', usd0(s.sales), s.guests ? `${usd(s.sales / s.guests)} per guest` : '')}
      ${stat('Tipped out', usd0(s.tipOut), `${pct(s.tipOutPct)} of tips`)}
    </div>
    <section class="card">
      <div class="card-h"><h2>Avg net tips by day</h2>${best ? `<span class="muted">Best: ${DOW_LONG[DOW.indexOf(best.label)]}</span>` : ''}</div>
      ${barChart(byDow)}
    </section>
    <section class="card"><h3>By section</h3>${table(groupBy('section'))}</section>
    <section class="card"><h3>By shift type</h3>${table(groupBy('type'))}</section>
    <section class="card"><h3>Where your tip-outs go</h3>
      ${Object.entries(tipOutBy).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><b>${usd(v)}</b></div>`).join('')}
      <div class="kv strong"><span>Total</span><b>${usd(s.tipOut)}</b></div>
    </section>
    ${bestShift ? `<section class="card"><h3>Best shift</h3><div class="list">${shiftRow(bestShift)}</div></section>` : ''}
    `}
    ${paycheckInsights(t)}
  `;
  view.onclick = (e) => {
    const b = e.target.closest('[data-range]');
    if (b) { insightRange = b.dataset.range; renderInsights(); }
  };
}

// ---------- SETTINGS ----------
function renderSettings() {
  const st = settings;
  view.innerHTML = `
    ${header('Settings')}
    <form id="sf" autocomplete="off">
      <section class="card">
        <h3>You</h3>
        <label class="field"><span>First name</span><input name="name" value="${esc(st.name)}" placeholder="Optional"></label>
        ${money('wage', 'Hourly wage', st.wage, 'before tips')}
        ${money('weeklyGoal', 'Weekly take-home goal', st.weeklyGoal)}
        <div class="two">
          <label class="field"><span>Pay week starts</span><select name="weekStart">${DOW_LONG.map((d, i) => `<option value="${i}" ${i === st.weekStart ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
          <label class="field"><span>Card fee withheld</span><div class="money-in suffix"><input name="feePct" inputmode="decimal" value="${st.feePct}"><b>%</b></div></label>
        </div>
        <div class="two">
          <label class="field"><span>Default clock in</span><input type="time" name="defaultStart" value="${st.defaultStart}"></label>
          <label class="field"><span>Default clock out</span><input type="time" name="defaultEnd" value="${st.defaultEnd}"></label>
        </div>
      </section>

      <section class="card">
        <h3>Tip-out rules <em>applied to new shifts</em></h3>
        <div id="rules">${st.tipOuts.map((t, i) => ruleRow(t, i)).join('')}</div>
        <div class="two"><button type="button" class="btn ghost sm" data-addrule>+ Add rule</button><button type="button" class="btn ghost sm" data-resetrules>Reset defaults</button></div>
      </section>

      <section class="card">
        <h3>Paycheck estimate <em>from your W-4</em></h3>
        <div class="two">
          <label class="field"><span>Filing status</span><select name="filing">${[['single', 'Single'], ['married', 'Married jointly'], ['hoh', 'Head of household']].map(([v, l]) => `<option value="${v}" ${v === (st.filing || 'single') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          ${money('extraFed', 'Extra federal tax', st.extraFed, 'per check')}
        </div>
        <label class="switch-row"><div class="grow"><b>Washington deductions</b><span>PFML, WA Cares and L&amp;I, as on your paystub</span></div>
          <span class="tog"><input type="checkbox" name="waDeductions" ${st.waDeductions !== false ? 'checked' : ''}><span></span></span></label>
      </section>

      <section class="card">
        <h3>Lists</h3>
        <label class="field"><span>Sections <em>comma separated</em></span><input name="sections" value="${esc(st.sections.join(', '))}"></label>
        <label class="field"><span>Shift types</span><input name="shiftTypes" value="${esc(st.shiftTypes.join(', '))}"></label>
      </section>
    </form>

    <section class="card">
      <h3>App lock</h3>
      <label class="switch-row" style="border-top:0;margin-top:0;padding-top:0"><div class="grow"><b>Passcode</b><span>Ask for a 4-digit passcode when Tippage opens</span></div>
        <span class="tog"><input type="checkbox" id="lock-on" ${st.lock ? 'checked' : ''}><span></span></span></label>
      <div id="lock-more" ${st.lock ? '' : 'hidden'}>
        <label class="switch-row" id="faceid-row" hidden><div class="grow"><b>Face ID</b><span>Unlock with Face ID; the passcode still works</span></div>
          <span class="tog"><input type="checkbox" id="faceid-on" ${st.lock?.faceId ? 'checked' : ''}><span></span></span></label>
        <label class="field" style="margin-top:12px"><span>Lock again after</span><select id="lock-after">${[[0, 'Every time you leave'], [1, '1 minute away'], [5, '5 minutes away'], [15, '15 minutes away']].map(([v, l]) => `<option value="${v}" ${(st.lockAfter ?? 5) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <button type="button" class="btn ghost sm wide" data-chpin>Change passcode</button>
      </div>
    </section>

    <section class="card">
      <h3>Your data</h3>
      <p class="fine">Everything stays on this iPhone. Back up now and then (save to Files or iCloud Drive).</p>
      <div class="two">
        <button class="btn ghost sm" data-csv>Export CSV</button>
        <button class="btn ghost sm" data-backup>Back up everything</button>
      </div>
      <p class="fine" id="backup-line">${backupAgeLine()}</p>
      <label class="btn ghost sm wide">Restore from backup<input type="file" accept=".zip,application/zip,application/json,.json" id="restore" hidden></label>
      <button class="btn danger sm wide" data-wipe>Erase all data</button>
    </section>
    <p class="fine center" id="storage">Tippage · ${shifts.length} shifts stored</p>
  `;
  storageLine();
  wireLockSettings();

  const sf = $('#sf');
  const commit = () => {
    const fd = new FormData(sf);
    settings = {
      ...settings,
      name: fd.get('name').trim(),
      wage: toCents(fd.get('wage')),
      weeklyGoal: toCents(fd.get('weeklyGoal')),
      weekStart: Number(fd.get('weekStart')),
      feePct: parseFloat(fd.get('feePct')) || 0,
      defaultStart: fd.get('defaultStart') || DEFAULT_SETTINGS.defaultStart,
      defaultEnd: fd.get('defaultEnd') || DEFAULT_SETTINGS.defaultEnd,
      sections: fd.get('sections').split(',').map((x) => x.trim()).filter(Boolean),
      shiftTypes: fd.get('shiftTypes').split(',').map((x) => x.trim()).filter(Boolean),
      filing: fd.get('filing') || 'single',
      extraFed: toCents(fd.get('extraFed')),
      waDeductions: fd.get('waDeductions') === 'on',
      tipOuts: [...sf.querySelectorAll('.rule')].map((r) => ({
        name: r.querySelector('[data-k=name]').value.trim() || 'Tip-out',
        pct: parseFloat(r.querySelector('[data-k=pct]').value) || 0,
        base: r.querySelector('[data-k=base]').value,
      })),
    };
    saveSettings(settings);
  };
  sf.addEventListener('change', () => { commit(); toast('Saved'); });

  view.onclick = async (e) => {
    if (e.target.closest('[data-addrule]')) { $('#rules').insertAdjacentHTML('beforeend', ruleRow({ name: '', pct: 1, base: 'total' }, Date.now())); commit(); }
    const rm = e.target.closest('[data-rmrule]');
    if (rm) { rm.closest('.rule').remove(); commit(); toast('Rule removed'); }
    if (e.target.closest('[data-resetrules]')) { settings.tipOuts = DEFAULT_SETTINGS.tipOuts; saveSettings(settings); renderSettings(); toast('Rules reset'); }
    if (e.target.closest('[data-csv]')) exportCSV();
    if (e.target.closest('[data-backup]')) backupNow();
    if (e.target.closest('[data-wipe]')) {
      if (confirm('Erase ALL shifts and settings? Back up first!') && confirm('Really erase everything?')) {
        for (const s of shifts) for (const p of shiftPhotos(s)) { try { await delPhoto(p.key); } catch {} }
        for (const st of stubs) if (st.fileKey) { try { await delPhoto(st.fileKey); } catch {} }
        localStorage.clear(); settings = loadSettings(); shifts = []; stubs = []; toast('Erased'); go('#/home');
      }
    }
  };
  $('#restore').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) restoreFrom(f); };
}

async function storageLine() {
  const photos = shifts.flatMap(shiftPhotos);
  const known = photos.reduce((a, p) => a + (p.size || 300000), 0);
  const files = stubs.filter((x) => x.fileKey);
  const stubBytes = [...new Map(files.map((x) => [x.fileKey, x.size || 150000])).values()].reduce((a, b) => a + b, 0);
  let line = `Tippage · ${nShifts(shifts.length)} · ${photos.length} photos (~${(known / 1e6).toFixed(1)} MB)${stubs.length ? ` · ${stubs.length} paystubs (~${(stubBytes / 1e6).toFixed(1)} MB)` : ''}`;
  try {
    const est = await navigator.storage?.estimate?.();
    if (est?.usage) line += ` · ${(est.usage / 1e6).toFixed(0)} MB used in total`;
  } catch {}
  const el = $('#storage'); if (el) el.textContent = line;
}

function ruleRow(t, i) {
  return `<div class="rule">
    <input data-k="name" value="${esc(t.name)}" placeholder="Role" aria-label="Role">
    <div class="money-in suffix xs"><input data-k="pct" inputmode="decimal" value="${t.pct}" aria-label="Percent"><b>%</b></div>
    <select data-k="base" aria-label="Of">${Object.entries(BASES).map(([k, v]) => `<option value="${k}" ${k === t.base ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <button type="button" class="reset" data-rmrule aria-label="Remove rule">✕</button>
  </div>`;
}

// ---------- export ----------
function download(name, text, type) {
  const blob = new Blob([text], { type });
  const file = new File([blob], name, { type });
  if (navigator.canShare?.({ files: [file] })) { navigator.share({ files: [file] }).catch(() => {}); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportCSV() {
  const roles = [...new Set(shifts.flatMap((s) => s.tipOuts.map((t) => t.name)))];
  const head = ['Date', 'Day', 'Clock in', 'Clock out', 'Hours', 'Section', 'Shift', ...CATEGORIES.map((c) => c.label + ' sales'), 'Total sales', 'Guests',
    'Non-cash tips', 'Auto grat', 'Fee withheld', 'C/C tips', 'Cash tips', ...roles.map((r) => 'Tip out ' + r), 'Total tip out', 'Net tips', 'Wage/hr', 'Wages', 'Take-home', 'Effective $/hr', 'Notes'];
  const rows = [...shifts].sort((a, b) => a.date.localeCompare(b.date)).map((s) => {
    const r = compute(s);
    const to = Object.fromEntries(r.tipOuts.map((t) => [t.name, t.amount]));
    return [s.date, DOW[dow(s.date)], s.start, s.end, r.hours.toFixed(2), s.section, s.type, ...CATEGORIES.map((c) => plain(s.sales[c.key])), plain(r.totalSales), s.guests || '',
      plain(r.nonCash), plain(r.autoGrat), plain(r.fee), plain(r.cardTips), plain(r.cash), ...roles.map((n) => plain(to[n])), plain(r.tipOutTotal), plain(r.netTips),
      plain(s.wage), plain(r.wages), plain(r.totalPay), (r.effHourly / 100).toFixed(2), s.notes || ''];
  });
  const csv = [head, ...rows].map((row) => row.map((v) => { const x = String(v ?? ''); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; }).join(',')).join('\n');
  download(`tippage-${today()}.csv`, csv, 'text/csv');
}

// ---------- toast ----------
let toastT, toastDone;
function toast(msg, { action, run, done, ms } = {}) {
  const el = $('#toast');
  if (toastDone) { toastDone(); toastDone = null; }
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action)}</button>` : ''}`;
  el.classList.toggle('err', /fail|could|n’t|isn’t|not /i.test(msg));
  el.classList.toggle('act', !!action);
  el.classList.add('show');
  toastDone = done || null;
  if (action) el.querySelector('button').onclick = () => { toastDone = null; clearTimeout(toastT); el.classList.remove('show'); run?.(); };
  clearTimeout(toastT);
  toastT = setTimeout(() => { el.classList.remove('show'); if (toastDone) { toastDone(); toastDone = null; } }, ms || 2000);
}

// ---------- action sheet ----------
function sheet({ title, message, actions }) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">
    <div class="sheet-grip"></div>
    ${title ? `<h4>${esc(title)}</h4>` : ''}${message ? `<p>${esc(message)}</p>` : ''}
    ${actions.map((a, i) => `<button type="button" class="btn ${a.style === 'danger' ? 'danger' : a.style === 'primary' ? '' : 'ghost'} wide" data-i="${i}">${esc(a.label)}</button>`).join('')}
  </div>`;
  const close = () => { wrap.classList.add('out'); setTimeout(() => wrap.remove(), 220); };
  wrap.onclick = (e) => {
    const b = e.target.closest('[data-i]');
    if (b) { close(); actions[Number(b.dataset.i)].run?.(); }
    else if (e.target === wrap) close();
  };
  document.body.appendChild(wrap);
}

// ---------- count-up ----------
function countUp() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.querySelectorAll('[data-count]').forEach((el) => {
    const target = Number(el.dataset.count); if (!target) return;
    const t0 = performance.now(), dur = 700;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = usd(Math.round(target * e));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

// ---------- welcome, install, CTA ----------
function renderWelcome() {
  document.querySelector('.tabbar').hidden = true;
  view.innerHTML = `
    <section class="welcome">
      <img class="logo-hero" src="icons/logo.jpg" alt="Tippage">
      <h1>Tippage</h1>
      <p class="tag">Your tips, tip-outs and take-home pay, worked out from your receipt in seconds.</p>
      <form id="wf" class="card" autocomplete="off">
        <label class="field"><span>What should we call you?</span><input name="name" placeholder="First name" value="${esc(settings.name)}" enterkeyhint="next"></label>
        <label class="field"><span>Hourly wage</span><div class="money-in"><b>$</b><input name="wage" inputmode="decimal" value="${centsInput(settings.wage)}" enterkeyhint="done"></div></label>
        <div class="field"><span>Tip-outs <em>change any time in Me</em></span>
          <div class="to-sum">${settings.tipOuts.map((t) => `<div><b>${esc(t.name)}</b><span>${t.pct}% of ${BASES[t.base].toLowerCase()}</span></div>`).join('')}</div>
        </div>
        <button class="btn wide">Get started</button>
      </form>
      <p class="fine center">Everything stays on this phone. No account needed.</p>
    </section>`;
  $('#wf').onsubmit = (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    settings = { ...settings, name: fd.get('name').trim(), wage: toCents(fd.get('wage')) || settings.wage, onboarded: true };
    saveSettings(settings);
    document.querySelector('.tabbar').hidden = false;
    scrollMem.home = 0; currentRoute = null;
    render();
  };
}

function installCard() {
  if (isStandalone() || localStorage.getItem('tippage.installHint') === 'no' || !/iPhone|iPad|iPod/.test(navigator.userAgent)) return '';
  return `<section class="card install">
    <img src="icons/icon-64.png" alt="">
    <div class="grow"><b>Put Tippage on your Home Screen</b>
      <p>Tap <span class="share">${ICON.share}</span> Share, then <b>Add to Home Screen</b>. You’ll get full-screen and offline use, and your data is safer.</p></div>
    <button class="x" data-nohint aria-label="Dismiss">${ICON.x}</button>
  </section>`;
}

function ctaCard() {
  const h = new Date().getHours();
  const day = h < 5 ? addDays(today(), -1) : today();
  if ((h < 15 && h >= 5) || shifts.some((s) => s.date === day)) return '';
  // A label, so one tap opens the camera; the photos then go straight into a new shift's scan.
  return `<label class="card cta quick-cta">
    <div class="cta-i">${ICON.camera}</div>
    <div class="grow"><b>Log ${h < 5 ? 'last night’s' : 'tonight’s'} shift</b><span>Tap to photograph your receipt. It fills in by itself</span></div>
    <span class="chev">›</span>
    <input type="file" accept="image/*" multiple data-quickscan hidden>
  </label>`;
}

// ---------- icons ----------
const ICON = {
  gear: '<svg viewBox="0 0 24 24"><path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8"/></svg>',
  wallet: '<svg viewBox="0 0 24 24"><path d="M20 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5"/><path d="M17 14h.01"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>',
};

// ---------- PAYCHECKS (paystubs) ----------
const STUB_MONEY = [
  ['regPay', 'Regular pay'], ['otPay', 'Overtime pay'], ['cardTips', 'Card tips'], ['grat', 'Gratuity / service charge'],
  ['cashTips', 'Cash tips (declared)'], ['otherPay', 'Other earnings (buyout)'], ['gross', 'Gross pay'], ['taxes', 'Taxes'], ['net', 'Net pay'],
];
const sortedStubs = () => [...stubs].sort((a, b) => (b.payDate || '').localeCompare(a.payDate || ''));
const shiftFacts = () => shifts.map((s) => {
  const r = compute(s);
  return { date: s.date, hours: r.hours, wage: s.wage || 0, cardTips: r.cardTips, tipOutTotal: r.tipOutTotal, cash: r.cash };
});
const stubCheck = (st, facts = shiftFacts()) => compareStub(st, facts, { weekStartOf });
const fmtRange = (a, b) => (a && b ? `${fmtShort(a)} – ${fmtShort(b)}` : 'Period unknown');
const STATUS = {
  ok: ['ok', '✓ Matches your shifts'],
  off: ['bad', 'Doesn’t match your shifts'],
  partial: ['warn', 'Some shifts not logged'],
};
const stubInput = '<input type="file" id="stub-in" accept=".pdf,.zip,application/pdf,application/zip,application/x-zip-compressed,image/*" multiple hidden>';
const segTabs = (on) => `<div class="seg"><button class="${on === 'shifts' ? 'on' : ''}" data-tab="shifts">Shifts</button><button class="${on === 'pay' ? 'on' : ''}" data-tab="pay">Paychecks</button></div>`;

function stubRow(st, facts) {
  const c = stubCheck(st, facts);
  const s = STATUS[c.status];
  const h = st.regHours + st.otHours;
  return `<a class="row" href="#/stub/${st.id}">
    <div class="date-chip"><span>${st.payDate ? MONTHS[parseD(st.payDate).getMonth()] : '—'}</span><b>${st.payDate ? parseD(st.payDate).getDate() : '?'}</b></div>
    <div class="grow"><div class="t">${fmtRange(st.start, st.end)}</div><div class="m">${[h ? hrs(h) : '', st.gross ? usd(st.gross) + ' gross' : ''].filter(Boolean).join(' · ')}</div></div>
    <div class="right"><div class="t money">${usd(st.net)}</div><div class="m">${s ? `<span class="badge ${s[0]}">${c.status === 'ok' ? '✓ Checked' : c.status === 'off' ? '! Check' : 'Partial'}</span>` : 'net'}</div></div>
  </a>`;
}

let payF = '', payQ = '';
function stubSearch(st) {
  return [st.payDate, st.start, st.end].filter(Boolean).flatMap((d) => { const x = parseD(d); return [d, MONTHS[x.getMonth()], MONTHS[x.getMonth()].slice(0, 3), String(x.getFullYear())]; })
    .concat((st.otherPay || 0) > 0 ? ['buyout'] : []).join(' ').toLowerCase();
}
function renderPaychecks() {
  const facts = shiftFacts();
  const list = sortedStubs();
  const yr = today().slice(0, 4);
  const thisYear = list.filter((s) => (s.payDate || '').startsWith(yr));
  const sum = (l, k) => l.reduce((a, s) => a + (s[k] || 0), 0);
  const pf = { off: (s) => stubCheck(s, facts).status === 'off', other: (s) => (s.otherPay || 0) > 0, ot: (s) => (s.otHours || 0) > 0 };
  const chipsP = [['off', 'To check'], ['other', 'With buyout'], ['ot', 'Overtime']].filter(([k]) => list.some(pf[k]));
  const shown = list.filter((s) => (!payF || !pf[payF] || pf[payF](s)) && (!payQ || stubSearch(s).includes(payQ.toLowerCase())));
  const byYear = [];
  for (const st of shown) {
    const y = (st.payDate || '????').slice(0, 4);
    let g = byYear[byYear.length - 1];
    if (!g || g.y !== y) byYear.push(g = { y, items: [] });
    g.items.push(st);
  }
  const flagged = list.filter((s) => stubCheck(s, facts).status === 'off').length;

  view.innerHTML = `
    ${header('Paychecks', stubs.length ? `${stubs.length} paystub${stubs.length === 1 ? '' : 's'}` : 'Your paystubs',
      `<label class="icon-btn" aria-label="Import paystubs">${ICON.plus}${stubInput}</label>`)}
    ${segTabs('pay')}
    ${(() => {
      const up = upcomingWeeks(4);
      return up.length ? `<section class="card">
        <div class="card-h"><h2>Coming up</h2><span class="muted">estimated</span></div>
        <div class="list">${up.map((w) => `<a class="row" href="#/paycheck/${w.ws}">
          <div class="date-chip"><span>${MONTHS[parseD(w.payDate).getMonth()]}</span><b>${parseD(w.payDate).getDate()}</b></div>
          <div class="grow"><div class="t">${fmtShort(w.ws)} – ${fmtShort(w.we)}${w.we >= today() ? ' <span class="badge warn">in progress</span>' : w.payDate < today() ? ' <span class="badge">add paystub</span>' : ''}</div><div class="m">${nShifts(w.list.length)} · ${hrs(w.earn.hours)} · ${usd(w.est.gross)} gross</div></div>
          <div class="right"><div class="t money">≈ ${usd(w.est.net)}</div><div class="m">net</div></div></a>`).join('')}</div>
      </section>` : '';
    })()}
    ${list.length ? `
      <section class="hero card">
        <div class="hero-l">${yr} take-home from paychecks</div>
        <div class="hero-v money" data-count="${sum(thisYear, 'net')}">${usd(sum(thisYear, 'net'))}</div>
        <div class="hero-s">${usd(sum(thisYear, 'gross'))} gross · ${usd(sum(thisYear, 'cardTips') + sum(thisYear, 'grat'))} tips paid · ${thisYear.length} paycheck${thisYear.length === 1 ? '' : 's'}</div>
        ${flagged ? `<div class="pill down">! ${flagged} paycheck${flagged === 1 ? '' : 's'} to check</div>` : ''}
      </section>
      <a class="card cta" href="#/taxes">
        <div class="cta-i">%</div>
        <div class="grow"><b>Taxes ${yr}</b><span>${(() => { const t = taxYear(stubs, { year: yr, filing: settings.filing || 'single', today: today() }); return t.ytd.n ? `W-2 so far · estimated ${t.refund >= 0 ? 'refund' : 'owe'} ${usd0(Math.abs(t.refund))}` : 'W-2 preview and refund estimate'; })()}</span></div>
        <span class="chev">›</span></a>
      ${list.length > 3 ? `<div class="search">
        <label class="search-in">${ICON.search}<input type="search" id="pq" placeholder="Search month or year…" value="${esc(payQ)}" autocomplete="off" enterkeyhint="search"></label>
        ${chipsP.length ? `<div class="chips fchips">${chipsP.map(([k, l]) => `<button type="button" class="chip sm ${payF === k ? 'on' : ''}" data-pf="${k}">${l}</button>`).join('')}</div>` : ''}
      </div>` : ''}
      ${payF || payQ ? `<div class="filter-chip">${shown.length} paycheck${shown.length === 1 ? '' : 's'} · ${usd(sum(shown, 'net'))} net <button data-pclear>Clear ✕</button></div>` : ''}
      ${!shown.length ? '<div class="empty-state"><p>No paychecks match.</p></div>' : ''}
      ${byYear.map((g) => `<section class="card">
        <div class="card-h"><h2>${g.y}</h2><span class="money">${usd(sum(g.items, 'net'))}</span></div>
        <div class="list">${g.items.map((s) => stubRow(s, facts)).join('')}</div>
      </section>`).join('')}
      <div class="two"><label class="btn ghost">Import more${stubInput.replace('id="stub-in"', 'id="stub-in2"')}</label><a class="btn ghost" href="#/stubedit/new">Add by hand</a></div>
    ` : `
      <section class="card first">
        <img class="logo-empty" src="icons/logo.jpg" alt="">
        <h2>Bring in your paystubs</h2>
        <p class="muted">Pick PDFs, screenshots, or one zip with all of them. Tippage reads the amounts on this phone, keeps the originals, and checks each paycheck against the shifts you logged.</p>
        <label class="btn wide">${ICON.plus} Import paystubs${stubInput}</label>
        <a class="btn ghost wide" href="#/stubedit/new">Add one by hand</a>
      </section>`}
  `;
  view.onclick = (e) => {
    const tb = e.target.closest('[data-tab]');
    if (tb) { shiftsTab = tb.dataset.tab; scrollMem.shifts = 0; renderShifts(); window.scrollTo(0, 0); return; }
    const c = e.target.closest('[data-pf]');
    if (c) { payF = payF === c.dataset.pf ? '' : c.dataset.pf; return renderPaychecks(); }
    if (e.target.closest('[data-pclear]')) { payF = ''; payQ = ''; renderPaychecks(); }
  };
  const pq = $('#pq');
  if (pq) {
    let tm;
    pq.oninput = () => { clearTimeout(tm); tm = setTimeout(() => { payQ = pq.value.trim(); const pos = pq.selectionStart; renderPaychecks(); const n = $('#pq'); n.focus(); n.setSelectionRange(pos, pos); }, 250); };
  }
  view.querySelectorAll('#stub-in, #stub-in2').forEach((inp) => { inp.onchange = (e) => startImport([...e.target.files]); });
}

// --- import ---
const STUB_KEYS = ['start', 'end', 'regHours', 'regPay', 'otHours', 'otPay', 'cardTips', 'cashTips', 'grat', 'otherPay', 'gross', 'taxes', 'net'];
const stubDiffers = (a, b) => STUB_KEYS.some((k) => (a[k] || 0) !== (b[k] || 0)) || JSON.stringify(a.ded || {}) !== JSON.stringify(b.ded || {});
let importState = null; // { busy, done, total, name, items }
async function startImport(files) {
  if (!files.length) return;
  importState = { busy: true, done: 0, total: files.length, name: '', items: [] };
  go('#/import');
  const { readPaystubs } = await import('./import.js');
  try {
    const out = await readPaystubs(files, {
      onProgress: (p) => {
        Object.assign(importState, { done: p.done, total: p.total, name: p.name || '', phase: p.phase });
        const el = $('#imp-prog');
        if (el) {
          el.querySelector('i').style.width = `${p.total ? Math.min(100, (p.done / p.total) * 100) : 0}%`;
          el.querySelector('span').textContent = p.phase === 'unzip' ? 'Opening files…' : `Reading ${Math.min(p.total, Math.floor(p.done) + 1)} of ${p.total}${p.name ? ' · ' + p.name : ''}`;
        }
      },
    });
    const seen = [];
    importState.items = out.map((r) => {
      const st = r.stub;
      const ok = st && (st.net || st.gross);
      const saved = ok && stubs.find((x) => sameStub(x, st));
      // Re-importing a paycheck that was read differently before: offer to update it.
      const upd = saved && stubDiffers(saved, st) ? saved.id : null;
      const dup = ok && !upd && (!!saved || seen.some((x) => sameStub(x, st)));
      if (ok) seen.push(st);
      return { key: uid(), name: r.name, page: r.page, blob: r.blob, kind: r.kind, stub: st, warnings: r.warnings || [], dup, upd, include: !!ok && !dup };
    }).sort((a, b) => (b.stub?.payDate || '').localeCompare(a.stub?.payDate || ''));
  } catch (e) {
    importState.items = [];
    toast('Couldn’t read those files');
  }
  importState.busy = false;
  if (location.hash === '#/import') renderImport();
}

function renderImport() {
  if (!importState) return go('#/shifts');
  if (importState.busy) {
    view.innerHTML = `${header('Importing', 'This stays on your phone')}
      <section class="card scan"><div class="progress" id="imp-prog"><span>Opening files…</span><div class="pbar"><i style="width:0%"></i></div></div>
      <p class="fine">PDFs read in a blink. Photos take a few seconds each.</p></section>`;
    return;
  }
  const items = importState.items;
  const nNew = items.filter((i) => i.include).length;
  const nDup = items.filter((i) => i.dup).length;
  const nUpd = items.filter((i) => i.upd && i.include).length;
  const nBad = items.filter((i) => !i.stub || !(i.stub.net || i.stub.gross)).length;
  const field = (i, k, label, type = 'money') => type === 'date'
    ? `<label class="field"><span>${label}</span><input type="date" data-i="${i}" data-k="${k}" value="${items[i].stub?.[k] || ''}"></label>`
    : type === 'hours'
      ? `<label class="field"><span>${label}</span><input inputmode="decimal" data-i="${i}" data-k="${k}" data-t="h" value="${items[i].stub?.[k] || ''}" placeholder="0"></label>`
      : `<label class="field"><span>${label}</span><div class="money-in"><b>$</b><input inputmode="decimal" data-i="${i}" data-k="${k}" data-t="c" value="${centsInput(items[i].stub?.[k])}" placeholder="0.00"></div></label>`;

  view.innerHTML = `
    ${header('Review', `${items.length} file${items.length === 1 ? '' : 's'} read`)}
    <section class="card">
      <div class="chk ok">${nNew - nUpd} new paycheck${nNew - nUpd === 1 ? '' : 's'} ready</div>
      ${nUpd ? `<div class="chk ok">${nUpd} saved paycheck${nUpd === 1 ? '' : 's'} will be corrected</div>` : ''}
      ${nDup ? `<div class="chk warn">${nDup} already in Tippage, skipped</div>` : ''}
      ${nBad ? `<div class="chk bad">${nBad} couldn’t be read. Fill it in or leave it out</div>` : ''}
      <p class="fine">Tap a paycheck to fix anything that looks wrong.</p>
    </section>
    ${items.map((it, i) => {
      const st = it.stub || {};
      return `<section class="card imp ${it.include ? '' : 'off'}">
        <div class="imp-h">
          <label class="tog"><input type="checkbox" data-inc="${i}" ${it.include ? 'checked' : ''}><span></span></label>
          <div class="grow"><div class="t">${st.payDate ? 'Paid ' + fmtDate(st.payDate) + ', ' + st.payDate.slice(0, 4) : 'Pay date unknown'}</div>
            <div class="m">${esc(it.name)}${it.page ? ` · page ${it.page}` : ''}</div></div>
          <div class="right"><div class="t money">${st.net ? usd(st.net) : '—'}</div><div class="m">${fmtRange(st.start, st.end)}</div></div>
        </div>
        ${it.dup ? '<div class="chk warn">Already imported</div>' : ''}
        ${it.upd ? '<div class="chk ok">Already saved, but read differently before. This updates it.</div>' : ''}
        ${it.warnings.map((w) => `<div class="chk ${it.stub ? 'warn' : 'bad'}">${esc(w)}</div>`).join('')}
        <details><summary>Details</summary>
          <div class="two">${field(i, 'payDate', 'Pay date', 'date')}<span></span></div>
          <div class="two">${field(i, 'start', 'Period start', 'date')}${field(i, 'end', 'Period end', 'date')}</div>
          <div class="two">${field(i, 'regHours', 'Regular hours', 'hours')}${field(i, 'regPay', 'Regular pay')}</div>
          <div class="two">${field(i, 'otHours', 'Overtime hours', 'hours')}${field(i, 'otPay', 'Overtime pay')}</div>
          <div class="two">${field(i, 'cardTips', 'Card tips')}${field(i, 'grat', 'Gratuity')}</div>
          <div class="two">${field(i, 'cashTips', 'Cash tips')}${field(i, 'otherPay', 'Other earnings (buyout)')}</div>
          <div class="two">${field(i, 'gross', 'Gross')}${field(i, 'taxes', 'Taxes')}</div>
          <div class="two">${field(i, 'net', 'Net pay')}<span></span></div>
        </details>
      </section>`;
    }).join('')}
    <div class="savebar">
      <button class="btn ghost" data-cancel>Cancel</button>
      <button class="btn" data-commit ${nNew ? '' : 'disabled'}>${nUpd ? 'Save' : 'Add'} ${nNew} paycheck${nNew === 1 ? '' : 's'}</button>
    </div>`;

  view.onchange = (e) => {
    const inc = e.target.closest('[data-inc]');
    if (inc) { items[inc.dataset.inc].include = inc.checked; return renderImportKeep(); }
    const f = e.target.closest('[data-k]');
    if (!f) return;
    const it = items[f.dataset.i];
    it.stub ||= { payDate: '', start: '', end: '', regHours: 0, regPay: 0, rate: 0, otHours: 0, otPay: 0, cardTips: 0, cashTips: 0, grat: 0, otherPay: 0, gross: 0, taxes: 0, net: 0 };
    it.stub[f.dataset.k] = f.dataset.t === 'c' ? toCents(f.value) : f.dataset.t === 'h' ? (parseFloat(f.value) || 0) : f.value;
    if (it.stub.net || it.stub.gross) { if (!it.dup && !it.touched) it.include = true; it.touched = true; }
    renderImportKeep();
  };
  view.onclick = async (e) => {
    if (e.target.closest('[data-cancel]')) { importState = null; shiftsTab = 'pay'; return location.replace('#/shifts'); }
    if (e.target.closest('[data-commit]')) commitImport();
  };
}
function renderImportKeep() {
  const y = window.scrollY;
  const open = [...view.querySelectorAll('details')].map((d) => d.open);
  renderImport();
  view.querySelectorAll('details').forEach((d, i) => { d.open = open[i]; });
  window.scrollTo(0, y);
}

async function commitImport() {
  const pick = importState.items.filter((i) => i.include && i.stub);
  const fileKeys = new Map(); // one stored copy per file, even if a PDF held several stubs
  let n = 0;
  const touched = [];
  for (const it of pick) {
    const { grossChecks: _g, ...fields } = it.stub;
    const saved = it.upd && stubs.find((x) => x.id === it.upd);
    if (saved) { Object.assign(saved, fields); touched.push(saved); n++; continue; }
    let fileKey = fileKeys.get(it.blob);
    if (!fileKey) {
      fileKey = 'stub:' + uid();
      try { await putPhoto(fileKey, it.blob); fileKeys.set(it.blob, fileKey); } catch { fileKey = null; }
    }
    const { grossChecks, ...st } = it.stub;
    touched.push(stubs[stubs.push({ ...st, id: uid(), fileKey, fileName: it.name, fileKind: it.kind, page: it.page || null, size: it.blob.size, added: new Date().toISOString() }) - 1]);
    n++;
  }
  saveStubs(stubs);
  const nb = applyBuyouts(touched);
  requestPersistence();
  importState = null;
  shiftsTab = 'pay';
  scrollMem.shifts = 0;
  location.replace('#/shifts');
  toast(`Added ${n} paycheck${n === 1 ? '' : 's'}${nb ? ` · buyout pay added to ${nShifts(nb)}` : ''}`);
}

/**
 * Put each paystub's buyout pay (Other earnings) on the buyout shifts in its pay period,
 * split by hours worked like the restaurant splits it. Amounts typed by hand are left alone.
 * Returns how many shifts changed.
 */
function applyBuyouts(list) {
  let changed = 0;
  for (const st of list) {
    if (!st.start || !st.end) continue;
    const mine = shifts.filter((s) => s.buyout && s.date >= st.start && s.date <= st.end && s.buyoutFrom !== 'manual');
    // ones this paystub filled before go back to pending, then get refilled
    for (const s of shifts) if (s.buyoutFrom === st.id && !mine.includes(s)) { s.buyoutPay = null; s.buyoutFrom = null; changed++; }
    if (!mine.length) continue;
    const manual = shifts.filter((s) => s.buyout && s.date >= st.start && s.date <= st.end && s.buyoutFrom === 'manual').reduce((a, s) => a + (s.buyoutPay || 0), 0);
    const pool = Math.max(0, (st.otherPay || 0) - manual);
    if (!pool) { for (const s of mine) if (s.buyoutFrom === st.id) { s.buyoutPay = null; s.buyoutFrom = null; changed++; } continue; }
    const hours = mine.map((s) => compute(s).hours || 1);
    const total = hours.reduce((a, b) => a + b, 0);
    let left = pool;
    mine.forEach((s, i) => {
      const share = i === mine.length - 1 ? left : Math.round((pool * hours[i]) / total);
      left -= share;
      if (s.buyoutPay !== share || s.buyoutFrom !== st.id) changed++;
      s.buyoutPay = share; s.buyoutFrom = st.id;
    });
  }
  if (changed) saveShifts(shifts);
  return changed;
}
function clearBuyouts(stubId) {
  let n = 0;
  for (const s of shifts) if (s.buyoutFrom === stubId) { s.buyoutPay = null; s.buyoutFrom = null; n++; }
  if (n) saveShifts(shifts);
}

// --- detail ---
function renderStub(id) {
  const st = stubs.find((s) => s.id === id);
  if (!st) { shiftsTab = 'pay'; return go('#/shifts'); }
  const c = stubCheck(st);
  const kv = (rows) => rows.map(([k, v, cls = '']) => `<div class="kv ${cls}"><span>${k}</span><b>${v}</b></div>`).join('');
  const s = STATUS[c.status];
  const fmtV = (r, v) => (r.fmt === 'hrs' ? hrs(v) : usd(v));
  const fmtD = (r) => (r.fmt === 'hrs' ? (r.diff > 0 ? '+' : r.diff < 0 ? '−' : '') + hrs(Math.abs(r.diff)).replace('—', '0h 00m') : (r.diff > 0 ? '+' : r.diff < 0 ? '−' : '') + usd(Math.abs(r.diff)));
  const inPeriod = st.start && st.end ? sorted().filter((x) => x.date >= st.start && x.date <= st.end) : [];
  const h = st.regHours + st.otHours;

  view.innerHTML = `
    ${header(st.payDate ? `Paid ${fmtDate(st.payDate)}` : 'Paycheck', `Pay period ${fmtRange(st.start, st.end)}${st.payDate ? ' · ' + st.payDate.slice(0, 4) : ''}`,
      `<a class="icon-btn" href="#/stubedit/${st.id}" aria-label="Edit">${ICON.edit}</a>`)}
    <section class="hero card">
      <div class="hero-l">Net pay</div>
      <div class="hero-v money" data-count="${st.net}">${usd(st.net)}</div>
      <div class="hero-s">${[st.gross ? usd(st.gross) + ' gross' : '', st.taxes ? usd(st.taxes) + ' taxes' : '', h ? hrs(h) : ''].filter(Boolean).join(' · ')}</div>
      ${s ? `<div class="pill ${c.status === 'ok' ? 'up' : 'down'}">${s[1]}</div>` : ''}
    </section>

    ${c.rows.length ? `<section class="card">
      <div class="card-h"><h2>Check against your shifts</h2><span class="muted">${nShifts(c.n)}</span></div>
      <div class="tbl cmp">
        <div class="tr th"><span></span><span>Shifts</span><span>Paystub</span><span>Diff</span></div>
        ${c.rows.map((r) => `<div class="tr"><span>${r.label}</span><span>${fmtV(r, r.mine)}</span><span>${fmtV(r, r.theirs)}</span><span class="${r.ok ? 'ok' : 'bad'}">${r.ok ? '✓' : fmtD(r)}</span></div>
          ${r.note ? `<div class="tnote">${esc(r.note)}</div>` : ''}`).join('')}
      </div>
      ${c.missingHours ? `<p class="chk warn">The paystub has ${hrs(c.missingHours)} more than you logged. Log any missing shifts to check this paycheck properly.</p>` : ''}
      ${c.status === 'off' ? `<p class="fine">${stubAdvice(c)}</p>` : ''}
      ${c.status === 'ok' ? '<p class="fine">Hours, pay and tips line up with your receipts (within $1).</p>' : ''}
    </section>` : `<section class="card"><h3>Check against your shifts</h3><p class="fine">${c.status === 'noperiod' ? 'Add the pay period (Edit) to compare this paycheck with your shifts.' : 'No shifts logged in this pay period, so there’s nothing to compare. It’s saved as a record.'}</p></section>`}

    ${deductionsCheck(st)}
    ${st.start && st.end && inPeriod.length && (parseD(st.end) - parseD(st.start)) / 864e5 <= 7 ? `<a class="btn ghost wide" href="#/paycheck/${weekStartOf(st.start)}">Estimate from your shifts vs. this paystub</a>` : ''}
    <section class="card">
      <h3>Earnings</h3>
      ${kv([
        st.regPay || st.regHours ? [`Regular${st.regHours ? ` <em>${hrs(st.regHours)}${st.rate ? ' @ ' + usd(st.rate) : ''}</em>` : ''}`, usd(st.regPay)] : null,
        st.otPay || st.otHours ? [`Overtime${st.otHours ? ` <em>${hrs(st.otHours)}</em>` : ''}`, usd(st.otPay)] : null,
        st.cardTips ? ['Card tips', usd(st.cardTips)] : null,
        st.grat ? ['Gratuity / service charge', usd(st.grat)] : null,
        st.cashTips ? ['Cash tips <em>declared</em>', usd(st.cashTips)] : null,
        st.otherPay ? ['Other earnings <em>buyout</em>', usd(st.otherPay)] : null,
        ['Gross pay', usd(st.gross), 'strong'],
        st.taxes ? ['Taxes', '−' + usd(st.taxes)] : null,
        ['Net pay', usd(st.net), 'total'],
      ].filter(Boolean))}
    </section>
    ${inPeriod.length ? `<section class="card"><h3>Shifts in this period</h3><div class="list">${inPeriod.map(shiftRow).join('')}</div></section>` : ''}
    ${st.fileKey ? `<button class="btn ghost wide" data-orig>View original${st.page ? ` (page ${st.page})` : ''}</button>` : ''}
    <button class="btn danger wide" data-del>Delete paycheck</button>
  `;
  view.onclick = (e) => {
    if (e.target.closest('[data-orig]')) openStubFile(st);
    if (e.target.closest('[data-del]')) deleteStub(st.id);
  };
}

function stubAdvice(c) {
  const tips = c.rows.find((r) => r.key === 'tips');
  const wages = c.rows.find((r) => r.key === 'wages');
  const hoursR = c.rows.find((r) => r.key === 'hours');
  const out = [];
  if (tips && !tips.ok) out.push(tips.diff < 0 ? `Tips on the paystub are ${usd(-tips.diff)} less than your receipts say you kept.` : `Tips on the paystub are ${usd(tips.diff)} more than your receipts. A shift may be missing, or a tip-out was smaller.`);
  if (hoursR && !hoursR.ok && !c.missingHours) out.push(hoursR.diff < 0 ? 'You logged more hours than you were paid for. Check your clock-in and clock-out times.' : 'You were paid for more hours than you logged.');
  else if (wages && !wages.ok) out.push(`Hourly pay differs by ${usd(Math.abs(wages.diff))}. Check your wage in Me, or overtime.`);
  out.push('Worth a look with your manager if it doesn’t add up.');
  return out.join(' ');
}

async function openStubFile(st) {
  let b;
  try { b = await getPhoto(st.fileKey); } catch {}
  if (!b) return toast('Original file not found');
  const v = document.createElement('div');
  v.className = 'viewer doc';
  v.innerHTML = `<button class="icon-btn" aria-label="Close">${ICON.x}</button><div class="pages"></div>`;
  v.onclick = (e) => { if (e.target.closest('.icon-btn') || e.target === v) { v.remove(); v.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src)); } };
  document.body.appendChild(v);
  const pages = v.querySelector('.pages');
  if (st.fileKind !== 'pdf') {
    pages.innerHTML = `<img src="${URL.createObjectURL(b)}" alt="Paystub">`;
    return;
  }
  pages.innerHTML = '<p class="muted center">Opening…</p>';
  try {
    const lib = await import('../vendor/pdfjs/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    const doc = await lib.getDocument({ data: new Uint8Array(await b.arrayBuffer()), isEvalSupported: false }).promise;
    pages.innerHTML = '';
    const nums = st.page ? [st.page] : Array.from({ length: doc.numPages }, (_, i) => i + 1);
    for (const n of nums) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 2 });
      const cv = document.createElement('canvas');
      cv.width = vp.width; cv.height = vp.height;
      await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
      pages.appendChild(cv);
    }
  } catch { pages.innerHTML = '<p class="muted center">Couldn’t open this PDF</p>'; }
}

function deleteStub(id) {
  const i = stubs.findIndex((s) => s.id === id);
  if (i < 0) return;
  const [st] = stubs.splice(i, 1);
  saveStubs(stubs);
  clearBuyouts(st.id);
  shiftsTab = 'pay';
  location.replace('#/shifts');
  toast('Paycheck deleted', {
    action: 'Undo', ms: 6000,
    run: () => { stubs.push(st); saveStubs(stubs); applyBuyouts([st]); render(); },
    done: async () => { if (st.fileKey && !stubs.some((s) => s.fileKey === st.fileKey)) { try { await delPhoto(st.fileKey); } catch {} } },
  });
}

// --- edit / add by hand ---
function renderStubEdit(id) {
  const existing = id !== 'new' ? stubs.find((s) => s.id === id) : null;
  if (id !== 'new' && !existing) return go('#/shifts');
  const st = existing || { payDate: today(), start: '', end: '', regHours: 0, regPay: 0, rate: settings.wage, otHours: 0, otPay: 0, cardTips: 0, cashTips: 0, grat: 0, otherPay: 0, gross: 0, taxes: 0, net: 0 };
  const date = (k, label) => `<label class="field"><span>${label}</span><input type="date" name="${k}" value="${st[k] || ''}"></label>`;
  const hoursF = (k, label) => `<label class="field"><span>${label}</span><input name="${k}" inputmode="decimal" value="${st[k] || ''}" placeholder="0"></label>`;
  view.innerHTML = `
    ${header(existing ? 'Edit paycheck' : 'Add paycheck', 'Amounts from the paystub')}
    <form id="stf" autocomplete="off">
      <section class="card"><h3>Dates</h3>
        ${date('payDate', 'Pay date')}
        <div class="two">${date('start', 'Period start')}${date('end', 'Period end')}</div>
      </section>
      <section class="card"><h3>Hours &amp; wages</h3>
        <div class="two">${hoursF('regHours', 'Regular hours')}${money('regPay', 'Regular pay', st.regPay)}</div>
        <div class="two">${hoursF('otHours', 'Overtime hours')}${money('otPay', 'Overtime pay', st.otPay)}</div>
      </section>
      <section class="card"><h3>Tips</h3>
        <div class="two">${money('cardTips', 'Card tips', st.cardTips)}${money('grat', 'Gratuity', st.grat)}</div>
        <div class="two">${money('cashTips', 'Cash tips', st.cashTips, 'declared')}${money('otherPay', 'Other earnings', st.otherPay, 'buyout')}</div>
      </section>
      <section class="card"><h3>Totals</h3>
        <div class="two">${money('gross', 'Gross pay', st.gross)}${money('taxes', 'Taxes', st.taxes)}</div>
        ${money('net', 'Net pay', st.net)}
      </section>
    </form>
    <div class="savebar">
      <button class="btn ghost" data-cancel>Cancel</button>
      <button class="btn" data-save>${existing ? 'Save' : 'Add paycheck'}</button>
    </div>`;
  view.onclick = (e) => {
    if (e.target.closest('[data-cancel]')) return history.back();
    if (!e.target.closest('[data-save]')) return;
    const fd = new FormData($('#stf'));
    const next = { ...st };
    for (const k of ['payDate', 'start', 'end']) next[k] = fd.get(k) || '';
    for (const k of ['regHours', 'otHours']) next[k] = parseFloat(fd.get(k)) || 0;
    for (const [k] of STUB_MONEY) next[k] = toCents(fd.get(k));
    if (!next.gross) next.gross = next.regPay + next.otPay + next.cardTips + next.grat + next.otherPay + next.cashTips;
    if (next.start && next.end && next.start > next.end) [next.start, next.end] = [next.end, next.start];
    if (!next.net && !next.gross) return toast('Add at least the net pay');
    if (existing) Object.assign(existing, next);
    else { next.id = uid(); stubs.push(next); }
    saveStubs(stubs);
    const nb = applyBuyouts([existing || next]);
    toast((existing ? 'Saved' : 'Paycheck added') + (nb ? ` · buyout pay updated on ${nShifts(nb)}` : ''));
    location.replace('#/stub/' + (existing ? existing.id : next.id));
  };
}

/** Home: buyout shifts still waiting for their paycheck. */
function buyoutCard() {
  const waiting = sorted().filter((s) => s.buyout && s.buyoutPay == null);
  if (!waiting.length) return '';
  const first = waiting[waiting.length - 1];
  return `<a class="card cta pc warn" href="#/paychecks">
    <div class="cta-i">$</div>
    <div class="grow"><b>${waiting.length === 1 ? `Buyout on ${fmtDate(first.date)}` : `${waiting.length} buyouts`} waiting for payday</b><span>Import the paystub when it comes and your share gets added</span></div>
    <span class="chev">›</span></a>`;
}

/** Home: latest paycheck that overlaps logged shifts. */
function paycheckCard() {
  const facts = shiftFacts();
  const cut = addDays(today(), -60);
  const st = sortedStubs().find((s) => s.payDate >= cut && ['ok', 'off', 'partial'].includes(stubCheck(s, facts).status));
  if (!st) return '';
  const c = stubCheck(st, facts);
  const [cls, label] = STATUS[c.status];
  const tips = c.rows.find((r) => r.key === 'tips');
  const sub = c.status === 'ok' ? `${usd(st.net)} net · hours, pay and tips line up`
    : c.status === 'partial' ? `${hrs(c.missingHours)} on the paystub you haven’t logged`
    : tips && !tips.ok ? `Tips ${tips.diff < 0 ? 'short' : 'over'} by ${usd(Math.abs(tips.diff))}` : 'Tap to see what’s different';
  return `<a class="card cta pc ${cls}" href="#/stub/${st.id}">
    <div class="cta-i">${c.status === 'ok' ? '✓' : '!'}</div>
    <div class="grow"><b>Paycheck ${st.payDate ? fmtShort(st.payDate) : ''}: ${label.replace('✓ ', '')}</b><span>${sub}</span></div>
    <span class="chev">›</span></a>`;
}


// ---------- PAYCHECK ESTIMATE ----------
const payOpts = () => ({ filing: settings.filing || 'single', extraFed: settings.extraFed || 0, wa: settings.waDeductions !== false });
/** Days from period end to payday, learned from the paystubs (default: Tuesday 9 days later). */
function payLag() {
  const st = sortedStubs().find((s) => s.payDate && s.end);
  return st ? Math.round((parseD(st.payDate) - parseD(st.end)) / 864e5) : 9;
}
const stubForWeek = (ws) => stubs.find((s) => s.start && s.end && s.start <= ws && s.end >= ws && s.end <= addDays(ws, 13));
function weekEstimate(ws) {
  const we = addDays(ws, 6);
  const list = shifts.filter((s) => s.date >= ws && s.date <= we);
  const facts = list.map((s) => {
    const r = compute(s);
    return { date: s.date, hours: r.hours, wage: s.wage || 0, cardTips: r.cardTips, tipOutTotal: r.tipOutTotal, autoGrat: r.autoGrat, feePct: s.feePct, buyout: r.buyout, buyoutPending: r.buyoutPending };
  });
  const earn = earningsFromShifts(facts, { wagesWithOT, weekStartOf });
  return { ws, we, list, earn, est: estimatePaycheck(earn, payOpts()), payDate: addDays(we, payLag()), stub: stubForWeek(ws) };
}
/** Weeks with shifts but no paystub yet, newest first (current week included). */
function upcomingWeeks(max = 4) {
  const cur = weekStartOf(today());
  const out = [];
  for (let i = 0; i < 6 && out.length < max; i++) {
    const ws = addDays(cur, -7 * i);
    const w = weekEstimate(ws);
    if (w.list.length && !w.stub) out.push(w);
  }
  return out;
}

function nextPayCard() {
  const weeks = upcomingWeeks(3);
  if (!weeks.length) return '';
  const ahead = weeks.filter((w) => w.payDate >= today());
  if (!ahead.length) return '';
  const w = ahead[ahead.length - 1]; // the next payday
  const soFar = w.we >= today();
  return `<a class="card cta pay-next" href="#/paycheck/${w.ws}">
    <div class="cta-i">${ICON.wallet}</div>
    <div class="grow"><b>${soFar ? 'This week’s paycheck so far' : 'Next paycheck'} ≈ ${usd(w.est.net)}</b>
      <span>${fmtShort(w.ws)} – ${fmtShort(w.we)} · paid ${fmtDate(w.payDate)}${w.earn.pendingBuyouts ? ' · + buyout' : ''}</span></div>
    <span class="chev">›</span></a>`;
}

function renderPayEstimate(ws) {
  if (!/^\d{4}-\d\d-\d\d$/.test(ws || '')) ws = weekStartOf(today());
  const w = weekEstimate(ws);
  const { earn, est } = w;
  const kv = (rows) => rows.filter(Boolean).map(([k, v, cls = '']) => `<div class="kv ${cls}"><span>${k}</span><b>${v}</b></div>`).join('');
  const soFar = w.we >= today();
  const st = w.stub;
  const actual = st ? { ss: st.ded?.ss, mc: st.ded?.mc, fed: st.ded?.fed, li: st.ded?.li, cares: st.ded?.cares, pfml: st.ded?.pfml } : null;
  const diffCell = (mine, theirs) => {
    if (theirs == null) return '<span class="muted">—</span>';
    const d = theirs - mine;
    return Math.abs(d) <= 2 ? '<span class="ok">✓</span>' : `<span class="bad">${d > 0 ? '+' : '−'}${usd(Math.abs(d))}</span>`;
  };
  view.innerHTML = `
    ${header(`Paycheck for ${fmtShort(w.ws)} – ${fmtShort(w.we)}`, `${st ? 'Paid' : 'Payday'} ${fmtDate(st?.payDate || w.payDate)}${st ? '' : ' (estimated)'}`)}
    <section class="hero card">
      <div class="hero-l">${st ? 'Estimated vs. actual' : soFar ? 'Estimated net so far' : 'Estimated net pay'}</div>
      <div class="hero-v money" data-count="${est.net}">${usd(est.net)}</div>
      <div class="hero-s">${usd(est.gross)} gross − ${usd(est.totalDed)} deductions · ${nShifts(w.list.length)} · ${hrs(earn.hours)}</div>
      ${st ? `<div class="pill ${Math.abs(st.net - est.net) <= 100 ? 'up' : 'down'}">Paystub: ${usd(st.net)}${Math.abs(st.net - est.net) <= 100 ? ' ✓' : ` (${st.net > est.net ? '+' : '−'}${usd(Math.abs(st.net - est.net))})`}</div>` : ''}
    </section>
    ${Number(w.payDate.slice(0, 4)) > RATES_YEAR ? `<p class="banner">Estimated with ${RATES_YEAR} tax rates. ${w.payDate.slice(0, 4)} rates may differ a little.</p>` : ''}
    ${earn.pendingBuyouts ? `<p class="banner">Buyout pay isn’t included yet. It’ll be on this paycheck as Other earnings, split by hours.</p>` : ''}
    ${!w.list.length ? '<section class="card"><p class="fine">No shifts logged this week.</p></section>' : ''}

    ${st ? `<section class="card">
      <div class="card-h"><h2>Estimate vs. paystub</h2><a class="link" href="#/stub/${st.id}">Open paystub</a></div>
      <div class="tbl cmp">
        <div class="tr th"><span></span><span>Estimate</span><span>Paystub</span><span>Diff</span></div>
        <div class="tr"><span>Gross</span><span>${usd(est.gross)}</span><span>${usd(st.gross)}</span>${diffCell(est.gross, st.gross)}</div>
        ${est.lines.map((l) => `<div class="tr"><span>${l.label}</span><span>${usd(l.amount)}</span><span>${actual[l.key] != null ? usd(actual[l.key]) : '—'}</span>${diffCell(l.amount, actual[l.key])}</div>`).join('')}
        <div class="tr"><span>Net pay</span><span>${usd(est.net)}</span><span>${usd(st.net)}</span>${diffCell(est.net, st.net)}</div>
      </div>
      <p class="fine">A different gross means the shifts you logged don’t match what payroll paid. Open the paystub to see which line.</p>
    </section>` : ''}

    <section class="card">
      <h3>Earnings <em>from your shifts</em></h3>
      ${kv([
        [`Hourly <em>${hrs(earn.hours)}</em>`, usd(earn.wages)],
        ['CC tips <em>card tips you kept</em>', usd(earn.ccTips)],
        earn.servfee ? ['Service fee <em>auto grat</em>', usd(earn.servfee)] : null,
        earn.other ? ['Other earnings <em>buyout</em>', usd(earn.other)] : null,
        ['Gross pay', usd(est.gross), 'strong'],
      ])}
    </section>
    <section class="card">
      <h3>Deductions</h3>
      ${kv([...est.lines.map((l) => [`${l.label} <em>${l.rate}</em>`, '−' + usd(l.amount)]), ['Net pay', usd(est.net), 'total']])}
      <p class="fine">Washington payroll rules and 2026 IRS withholding for ${({ single: 'Single', married: 'Married filing jointly', hoh: 'Head of household' })[settings.filing || 'single']}. Matches your past paystubs within a few cents. Cash tips aren’t on the paycheck. Change your W-4 details in Me.</p>
    </section>
    ${w.list.length ? `<section class="card"><h3>Shifts</h3><div class="list">${w.list.sort((a, b) => a.date.localeCompare(b.date)).map(shiftRow).join('')}</div></section>` : ''}
    <div class="two">
      <a class="btn ghost" href="#/paycheck/${addDays(ws, -7)}">‹ Week before</a>
      ${addDays(ws, 7) <= today() ? `<a class="btn ghost" href="#/paycheck/${addDays(ws, 7)}">Week after ›</a>` : '<span></span>'}
    </div>`;
  view.onclick = null;
}

/** Paystub detail: are the deductions what the rules say, given the stub's own earnings? */
function deductionsCheck(st) {
  if (!st.ded || Object.keys(st.ded).length < 3) return '';
  const est = estimatePaycheck({ wages: st.regPay + st.otPay, hours: st.regHours + st.otHours, ccTips: st.cardTips, servfee: st.grat, other: st.otherPay + st.cashTips }, payOpts());
  const rows = est.lines.filter((l) => st.ded[l.key] != null).map((l) => ({ ...l, actual: st.ded[l.key], ok: Math.abs(st.ded[l.key] - l.amount) <= 2 }));
  const off = rows.filter((r) => !r.ok);
  const newYear = Number((st.payDate || '').slice(0, 4)) > RATES_YEAR;
  return `<section class="card">
    ${newYear ? `<p class="banner">These are ${RATES_YEAR} rates. Paystubs from ${st.payDate.slice(0, 4)} may be off by a little until the new year’s rates are added.</p>` : ''}
    <div class="card-h"><h2>Deductions check</h2><span class="badge ${off.length ? 'bad' : 'ok'}">${off.length ? `${off.length} off` : '✓ All correct'}</span></div>
    <div class="tbl cmp">
      <div class="tr th"><span></span><span>Should be</span><span>Paystub</span><span>Diff</span></div>
      ${rows.map((r) => `<div class="tr"><span>${r.label}</span><span>${usd(r.amount)}</span><span>${usd(r.actual)}</span><span class="${r.ok ? 'ok' : 'bad'}">${r.ok ? '✓' : (r.actual > r.amount ? '+' : '−') + usd(Math.abs(r.actual - r.amount))}</span></div>`).join('')}
    </div>
    <p class="fine">${off.length ? 'Some deductions don’t match the usual rates. Rates change each January, and a W-4 change shows up in federal tax. Check your W-4 details in Me, or ask payroll.' : 'Each deduction matches Washington rates and IRS withholding for this gross pay.'}</p>
  </section>`;
}


// ---------- BACKUP ----------
const K_BACKUP = 'tippage.lastBackup';
const lastBackup = () => Number(localStorage.getItem(K_BACKUP) || 0);
function backupAgeLine() {
  const t = lastBackup();
  if (!t) return 'Never backed up. A backup is one zip with every shift, paycheck, photo and paystub. Save it to iCloud Drive.';
  const days = Math.floor((Date.now() - t) / 864e5);
  return `Last backup ${days === 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago'}. Saves every shift, paycheck, photo and paystub in one zip.`;
}
function allFileKeys() {
  return [...new Set([...shifts.flatMap(shiftPhotos).map((p) => p.key), ...stubs.map((s) => s.fileKey).filter(Boolean)])];
}
/** Build the zip, then ask to save it. Sharing has to start from a tap, hence the second step. */
async function backupNow() {
  const keys = allFileKeys();
  toast(`Preparing backup…`, { ms: 60000 });
  let blob;
  try {
    const { makeBackup } = await import('./backup.js');
    blob = await makeBackup({ settings, shifts, stubs }, keys, getPhoto, (i, n) => { const el = $('#toast span'); if (el) el.textContent = `Preparing backup… ${i} of ${n} files`; });
  } catch { return toast('Couldn’t build the backup'); }
  $('#toast').classList.remove('show');
  const name = `tippage-backup-${today()}.zip`;
  const file = new File([blob], name, { type: 'application/zip' });
  const done = () => { localStorage.setItem(K_BACKUP, String(Date.now())); const l = $('#backup-line'); if (l) l.textContent = backupAgeLine(); document.querySelector('.backup-card')?.remove(); };
  sheet({
    title: 'Backup ready',
    message: `${nShifts(shifts.length)}, ${stubs.length} paycheck${stubs.length === 1 ? '' : 's'} and ${keys.length} file${keys.length === 1 ? '' : 's'} · ${blob.size < 1e5 ? Math.max(1, Math.round(blob.size / 1e3)) + " KB" : (blob.size / 1e6).toFixed(1) + " MB"}. Choose “Save to Files”, then iCloud Drive.`,
    actions: [
      { label: 'Save backup', style: 'primary', run: () => {
        if (navigator.canShare?.({ files: [file] })) navigator.share({ files: [file] }).then(done).catch(() => {});
        else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); done(); }
      } },
      { label: 'Not now' },
    ],
  });
}
async function restoreFrom(file) {
  let b;
  try {
    const { readBackup } = await import('./backup.js');
    b = await readBackup(file);
    if (b.data.app !== 'tippage' && !Array.isArray(b.data.shifts)) throw new Error('bad');
  } catch { return toast('That file isn’t a Tippage backup'); }
  const d = b.data;
  const nS = (d.shifts || []).length, nP = (d.stubs || []).length;
  sheet({
    title: 'Restore this backup?',
    message: `From ${d.exported ? fmtDate(d.exported.slice(0, 10)) + ', ' + d.exported.slice(0, 4) : 'an older version'}: ${nShifts(nS)}, ${nP} paycheck${nP === 1 ? '' : 's'}, ${b.files.size} file${b.files.size === 1 ? '' : 's'}. Anything already here with the same ID is replaced; nothing else is deleted.`,
    actions: [
      { label: 'Restore', style: 'primary', run: async () => {
        for (const [k, blob] of b.files) { try { await putPhoto(k, blob); } catch {} }
        const keep = (s) => (b.files.size ? s : { ...s, photos: [], hasPhoto: false }); // old JSON backups had no photos
        const map = new Map(shifts.map((s) => [s.id, s]));
        for (const s of d.shifts || []) map.set(s.id, keep(s));
        shifts = [...map.values()]; saveShifts(shifts);
        const sm = new Map(stubs.map((x) => [x.id, x]));
        for (const x of d.stubs || []) sm.set(x.id, b.files.has(x.fileKey) ? x : { ...x, fileKey: sm.get(x.id)?.fileKey || null });
        stubs = [...sm.values()]; saveStubs(stubs);
        if (d.settings) { settings = { ...DEFAULT_SETTINGS, ...d.settings }; saveSettings(settings); }
        requestPersistence();
        toast(`Restored ${nShifts(nS)} and ${nP} paycheck${nP === 1 ? '' : 's'}`);
        render();
      } },
      { label: 'Cancel' },
    ],
  });
}
/** Home: nudge once there's something worth keeping and no backup in 30 days. */
function backupCard() {
  if (!shifts.length && !stubs.length) return '';
  const t = lastBackup();
  const oldest = Math.min(...shifts.map((s) => s.created || Date.now()), ...stubs.map((s) => Date.parse(s.added) || Date.now()));
  const due = t ? Date.now() - t > 30 * 864e5 : Date.now() - oldest > 7 * 864e5 || shifts.length + stubs.length >= 10;
  if (!due) return '';
  return `<section class="card backup-card banner-card">
    <div class="grow"><b>${t ? 'Time for a backup' : 'Back up your data'}</b><span>${t ? `Last one ${Math.floor((Date.now() - t) / 864e5)} days ago.` : 'Everything lives only on this phone.'} One zip to iCloud Drive keeps it safe.</span></div>
    <button class="btn sm" data-backupnow>Back up</button></section>`;
}


// ---------- TAXES ----------
function renderTaxes(yr) {
  const years = [...new Set(stubs.map((s) => (s.payDate || '').slice(0, 4)).filter(Boolean))].sort().reverse();
  const year = yr && /^\d{4}$/.test(yr) ? yr : years.includes(today().slice(0, 4)) ? today().slice(0, 4) : years[0] || today().slice(0, 4);
  const y = taxYear(stubs, { year, filing: settings.filing || 'single', today: today() });
  const kv = (rows) => rows.filter(Boolean).map(([k, v, cls = '']) => `<div class="kv ${cls}"><span>${k}</span><b>${v}</b></div>`).join('');
  const done = today().slice(0, 4) > year;
  const FIL = { single: 'Single', married: 'Married filing jointly', hoh: 'Head of household' }[settings.filing || 'single'];
  view.innerHTML = `
    ${header('Taxes', `${year} · from your paystubs`)}
    ${years.length > 1 ? `<div class="seg">${years.slice(0, 4).map((x) => `<button class="${x === year ? 'on' : ''}" data-year="${x}">${x}</button>`).join('')}</div>` : ''}
    ${!y.ytd.n ? `<section class="card first"><img class="logo-empty" src="icons/logo.jpg" alt=""><h2>No paystubs for ${year}</h2>
      <p class="muted">Import your paystubs and this page shows your W-2 so far, your No Tax on Tips deduction, and an estimated refund.</p>
      <a class="btn wide" href="#/paychecks">Go to Paychecks</a></section>` : `
    <section class="hero card">
      <div class="hero-l">${y.refund >= 0 ? 'Estimated refund' : 'Estimated to owe'}${done ? '' : ' for ' + year}</div>
      <div class="hero-v money" data-count="${Math.abs(y.refund)}">${usd(Math.abs(y.refund))}</div>
      <div class="hero-s">${usd(y.proj.fed)} withheld − ${usd(y.tax)} tax${y.proj.remaining ? ` · includes ${y.proj.remaining} more payday${y.proj.remaining === 1 ? '' : 's'} at your recent pace` : ''}</div>
      ${y.tipsSaving > 0 ? `<div class="pill up">No Tax on Tips saves you ${usd(y.tipsSaving)}</div>` : ''}
    </section>

    <section class="card">
      <div class="card-h"><h2>W-2 so far</h2><span class="muted">${y.ytd.n} paycheck${y.ytd.n === 1 ? '' : 's'}</span></div>
      ${kv([
        ['Box 1 · Wages, tips, other pay', usd(y.ytd.gross)],
        ['Box 2 · Federal income tax withheld', usd(y.ytd.fed)],
        ['Box 3 · Social Security wages', usd(y.ytd.gross)],
        ['Box 4 · Social Security withheld', usd(y.ytd.ss)],
        ['Box 5 · Medicare wages', usd(y.ytd.gross)],
        ['Box 6 · Medicare withheld', usd(y.ytd.mc)],
        ['Box 7 · Social Security tips', usd(y.ytd.tips)],
      ])}
      <p class="fine">Your real W-2 arrives by January 31. It may differ by small amounts. Washington has no state income tax.</p>
    </section>

    <section class="card">
      <h3>No Tax on Tips</h3>
      <div class="goal"><div class="goal-bar alt"><div style="width:${Math.min(100, (y.proj.tips / 2500000) * 100)}%"></div></div>
        <div class="goal-t"><span>${usd0(y.ytd.tips)} qualified so far${y.proj.remaining ? ` · ≈ ${usd0(y.proj.tips)} by Dec 31` : ''}</span><span>$25,000 cap</span></div></div>
      ${kv([
        ['CC tips <em>qualify</em>', usd(y.ytd.tips)],
        ['Service fee (auto grat) <em>doesn’t qualify</em>', usd(y.ytd.grat)],
        y.ytd.other ? ['Buyouts <em>don’t qualify</em>', usd(y.ytd.other)] : null,
      ])}
      <p class="fine">Tips customers chose to leave can be deducted, up to $25,000 a year (2025–2028). Mandatory charges like auto-gratuity and buyout fees don’t count. You claim it on your tax return. Paycheck withholding doesn’t account for it, so the savings come back in your refund.</p>
    </section>

    <section class="card">
      <h3>How the estimate works</h3>
      ${kv([
        [`Income${y.proj.remaining ? ' <em>projected</em>' : ''}`, usd(y.proj.gross)],
        [`Standard deduction <em>${FIL}</em>`, '−' + usd(y.std)],
        ['No Tax on Tips deduction', '−' + usd(y.tipsDed)],
        ['Taxable income', usd(y.taxable), 'strong'],
        ['Federal income tax', usd(y.tax)],
        [`Withheld${y.proj.remaining ? ' <em>projected</em>' : ''}`, usd(y.proj.fed)],
        [y.refund >= 0 ? 'Refund' : 'You’d owe', usd(Math.abs(y.refund)), 'total'],
      ])}
      <p class="fine">An estimate from your paystubs only, using 2026 IRS rules for ${FIL.toLowerCase()} (change in Me). Other income, credits or a spouse’s income change it. Not tax advice.</p>
    </section>`}
  `;
  view.onclick = (e) => { const b = e.target.closest('[data-year]'); if (b) location.replace('#/taxes/' + b.dataset.year); };
}


/** Home: once paystubs from a new year arrive, say the built-in rates are last year's. */
function ratesCard() {
  const yr = Math.max(0, ...stubs.map((s) => Number((s.payDate || '').slice(0, 4)) || 0), Number(today().slice(0, 4)) >= RATES_YEAR + 1 && today().slice(5) >= '01-15' ? Number(today().slice(0, 4)) : 0);
  if (yr <= RATES_YEAR || localStorage.getItem('tippage.ratesSeen') === String(yr)) return '';
  return `<section class="card banner-card rates-card">
    <div class="grow"><b>${yr} tax rates</b><span>Payroll rates change every January. Paycheck estimates and deduction checks use ${RATES_YEAR} rates, so they may be off by a little until updated.</span></div>
    <button class="btn ghost sm" data-ratesok="${yr}">Got it</button></section>`;
}


/** Insights: what actually landed in the bank, from paystubs in the selected range. */
function paycheckInsights(t) {
  let from = '0000';
  if (insightRange === 'ytd') from = t.slice(0, 4) + '-01-01';
  else if (insightRange !== 'all') from = addDays(t, -Number(insightRange) + 1);
  const list = sortedStubs().filter((s) => s.payDate && s.payDate >= from && s.payDate <= t);
  if (!list.length) return stubs.length ? '' : `<section class="card"><h3>Paychecks</h3><p class="fine">Import your paystubs (Shifts → Paychecks) to see after-tax pay per hour, your take-home trend and your tax rate here.</p></section>`;
  const sum = (k) => list.reduce((a, s) => a + (s[k] || 0), 0);
  const hours = list.reduce((a, s) => a + (s.regHours || 0) + (s.otHours || 0), 0);
  const net = sum('net'), gross = sum('gross');
  const trend = sortedStubs().filter((s) => s.payDate && s.payDate <= t).slice(0, 12).reverse()
    .map((s) => ({ label: fmtShort(s.payDate), value: s.net }));
  const ranked = [...list].sort((a, b) => b.net - a.net);
  const row = (s, tag) => `<a class="row" href="#/stub/${s.id}"><div class="date-chip"><span>${MONTHS[parseD(s.payDate).getMonth()]}</span><b>${parseD(s.payDate).getDate()}</b></div>
    <div class="grow"><div class="t">${tag}</div><div class="m">${fmtRange(s.start, s.end)} · ${hrs((s.regHours || 0) + (s.otHours || 0))}</div></div>
    <div class="right"><div class="t money">${usd(s.net)}</div><div class="m">${usd(s.gross)} gross</div></div></a>`;
  return `
    <h2 class="section-h">Paychecks</h2>
    <div class="grid2">
      ${stat('Take-home', usd0(net), `${list.length} paycheck${list.length === 1 ? '' : 's'}`)}
      ${stat('After-tax hourly', hours ? usd(net / hours) : '—', 'net pay ÷ hours paid')}
      ${stat('Avg paycheck', usd(net / list.length), `${usd0(gross / list.length)} gross`)}
      ${stat('Taken out', gross ? pct((gross - net) / gross) : '—', `${usd0(gross - net)} taxes & premiums`)}
    </div>
    <section class="card">
      <div class="card-h"><h2>Take-home trend</h2><span class="muted">last ${trend.length} paychecks</span></div>
      ${barChart(trend, { highlightLast: true })}
    </section>
    ${list.length >= 2 ? `<section class="card"><h3>Best &amp; slowest weeks</h3><div class="list">${row(ranked[0], 'Best paycheck')}${row(ranked[ranked.length - 1], 'Slowest paycheck')}</div></section>` : ''}`;
}


// ---------- APP LOCK ----------
let locked = false, hiddenAt = 0;
async function showLock() {
  if (!settings.lock || locked) return;
  locked = true;
  document.body.classList.add('locked');
  const L = await import('./lock.js');
  const face = settings.lock.faceId && await L.faceIdAvailable();
  const tryFace = async () => { try { return await L.checkFaceId(settings.lock.faceId); } catch { return false; } };
  await L.keypad({
    mode: 'unlock', lock: settings.lock,
    onFaceId: face ? tryFace : null,
    onForgot: () => sheet({
      title: 'Forgot your passcode?',
      message: 'Tippage keeps everything on this phone with no account, so the passcode can’t be recovered. You can erase Tippage and start over, then restore your latest backup.',
      actions: [{ label: 'Erase everything', style: 'danger', run: () => sheet({ title: 'Erase all shifts, paychecks and photos?', message: 'This can’t be undone.', actions: [{ label: 'Erase', style: 'danger', run: async () => { await eraseAll(); location.reload(); } }, { label: 'Cancel' }] }) }, { label: 'Cancel' }],
    }),
  });
  locked = false;
  document.body.classList.remove('locked');
}
async function eraseAll() {
  for (const k of allFileKeys()) { try { await delPhoto(k); } catch {} }
  localStorage.clear();
}
document.addEventListener('visibilitychange', () => {
  if (!settings.lock) return;
  if (document.hidden) { hiddenAt = Date.now(); if ((settings.lockAfter ?? 5) === 0) document.body.classList.add('locked'); }
  else if (hiddenAt && Date.now() - hiddenAt >= (settings.lockAfter ?? 5) * 60000) showLock();
  else document.body.classList.remove('locked');
});

function wireLockSettings() {
  const on = $('#lock-on'), more = $('#lock-more'), face = $('#faceid-on');
  import('./lock.js').then(async (L) => { if (await L.faceIdAvailable()) $('#faceid-row') && ($('#faceid-row').hidden = false); });
  const save = (lock) => { settings = { ...settings, lock }; saveSettings(settings); };
  on.onchange = async () => {
    const L = await import('./lock.js');
    if (on.checked) {
      const pin = await L.keypad({ mode: 'set', onCancel: () => {} });
      if (!pin) { on.checked = false; return; }
      save(await L.newLock(pin));
      more.hidden = false; toast('Passcode on');
    } else {
      const ok = await L.keypad({ mode: 'unlock', lock: settings.lock, title: 'Enter passcode to turn it off', onCancel: () => {} });
      if (!ok) { on.checked = true; return; }
      save(null); more.hidden = true; toast('Passcode off');
    }
  };
  face.onchange = async () => {
    const L = await import('./lock.js');
    if (face.checked) {
      try { save({ ...settings.lock, faceId: await L.registerFaceId() }); toast('Face ID on'); }
      catch { face.checked = false; toast('Face ID couldn’t be set up'); }
    } else { save({ ...settings.lock, faceId: null }); toast('Face ID off'); }
  };
  $('#lock-after').onchange = (e) => { settings = { ...settings, lockAfter: Number(e.target.value) }; saveSettings(settings); toast('Saved'); };
  view.querySelector('[data-chpin]').onclick = async () => {
    const L = await import('./lock.js');
    const ok = await L.keypad({ mode: 'unlock', lock: settings.lock, title: 'Enter current passcode', onCancel: () => {} });
    if (!ok) return;
    const pin = await L.keypad({ mode: 'set', title: 'Choose a new passcode', onCancel: () => {} });
    if (pin) { const n = await L.newLock(pin); save({ ...n, faceId: settings.lock.faceId }); toast('Passcode changed'); }
  };
}

// ---------- boot ----------
document.addEventListener('change', (e) => {
  if (e.target.matches('[data-quickscan]') && e.target.files.length) { quickFiles = [...e.target.files]; go('#/add'); }
});
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-backupnow]')) backupNow();
  const ro = e.target.closest('[data-ratesok]');
  if (ro) { localStorage.setItem('tippage.ratesSeen', ro.dataset.ratesok); ro.closest('.card').remove(); }
  if (e.target.closest('[data-nohint]')) {
    localStorage.setItem('tippage.installHint', 'no');
    e.target.closest('.install')?.remove();
  }
});
if (settings.lock) document.body.classList.add('locked');
render();
showLock();
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // When a new version installs, reload, but never while a shift form is open.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    if (/^#\/(add|edit)/.test(location.hash)) toast('Update ready. It applies next time you open Tippage');
    else location.reload();
  });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
