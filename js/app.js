import { CATEGORIES, BASES, compute } from './calc.js';
import { compareSheet } from './sheet-check.js';
import {
  loadSettings, saveSettings, loadShifts, saveShifts, uid,
  putPhoto, getPhoto, delPhoto, requestPersistence, DEFAULT_SETTINGS,
} from './store.js';

// ---------- state ----------
let settings = loadSettings();
let shifts = loadShifts();
let draft = null;          // shift being edited
const pending = new Map();  // photo key → Blob, added in the open form but not saved yet
const removed = new Set();  // photo keys to delete on save
const PHOTO_KIND = { receipt: 'Receipt', sheet: 'Checkout sheet', other: 'Photo' };
const shiftPhotos = (sh) => sh.photos || (sh.hasPhoto ? [{ key: sh.id, kind: 'receipt' }] : []);
const photoBlob = (key) => pending.get(key) || getPhoto(key);
let calMonth = null;       // 'YYYY-MM' for shifts calendar
let calDay = null;         // selected day filter
let insightRange = '90';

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
  const s = { n: list.length, net: 0, wages: 0, pay: 0, hours: 0, sales: 0, card: 0, cash: 0, tipOut: 0, guests: 0, vol: 0, qualified: 0, autoGrat: 0 };
  for (const sh of list) {
    const r = compute(sh);
    s.net += r.netTips; s.wages += r.wages; s.pay += r.totalPay; s.hours += r.hours;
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
  const [, route, id] = (location.hash || '#/home').split('/');
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.route === route));
  window.scrollTo(0, 0);
  switch (route) {
    case 'shifts': return renderShifts();
    case 'add': return renderEdit(null);
    case 'edit': return renderEdit(id);
    case 'shift': return renderDetail(id);
    case 'insights': return renderInsights();
    case 'settings': return renderSettings();
    default: return renderHome();
  }
}

// ---------- small components ----------
const header = (title, sub = '', right = '') =>
  `<header class="top"><div><h1>${title}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div>${right}</header>`;

function shiftRow(sh) {
  const r = compute(sh);
  const meta = [sh.section, sh.type, r.hours ? hrs(r.hours) : ''].filter(Boolean).join(' · ');
  return `<a class="row" href="#/shift/${sh.id}">
    <div class="date-chip"><span>${DOW[dow(sh.date)]}</span><b>${parseD(sh.date).getDate()}</b></div>
    <div class="grow"><div class="t">${fmtDate(sh.date)}</div><div class="m">${esc(meta)}</div></div>
    <div class="right"><div class="t money">${usd(r.netTips)}</div><div class="m">${r.hours ? usd(r.effHourly) + '/hr' : usd0(r.totalSales) + ' sales'}</div></div>
  </a>`;
}

function barChart(items, { height = 140, fmt = usd0, highlightLast = false } = {}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  const w = 100 / Math.max(1, items.length);
  return `<div class="bars" style="height:${height}px">${items.map((it, i) => `
    <div class="bar-col" style="width:${w}%">
      <div class="bar-val">${it.value ? fmt(it.value) : ''}</div>
      <div class="bar ${highlightLast && i === items.length - 1 ? 'hi' : ''} ${it.value ? '' : 'empty'}" style="height:${(it.value / max) * 100}%"></div>
      <div class="bar-lbl">${esc(it.label)}</div>
    </div>`).join('')}</div>`;
}

function stat(label, value, sub = '') {
  return `<div class="stat"><div class="sl">${label}</div><div class="sv">${value}</div>${sub ? `<div class="ss">${sub}</div>` : ''}</div>`;
}

// ---------- HOME ----------
function renderHome() {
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
  const hello = settings.name ? `Hey, ${esc(settings.name)}` : 'Tippage';
  const recent = sorted().slice(0, 4);
  const cap = 2500000;

  view.innerHTML = `
    ${header(hello, `Pay week ${fmtShort(ws)} – ${fmtShort(addDays(ws, 6))}`, `<a class="icon-btn" href="#/settings" aria-label="Settings">${ICON.gear}</a>`)}
    <section class="hero card">
      <div class="hero-l">This week</div>
      <div class="hero-v money">${usd(week.pay)}</div>
      <div class="hero-s">${usd(week.net)} tips${week.wages ? ` + ${usd(week.wages)} wages` : ''} · ${week.n} shift${week.n === 1 ? '' : 's'} · ${hrs(week.hours)}</div>
      ${lastWeek.n ? `<div class="pill ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲' : '▼'} ${usd0(Math.abs(delta))} vs last week</div>` : ''}
      ${goal ? `<div class="goal"><div class="goal-bar"><div style="width:${goalPct * 100}%"></div></div>
        <div class="goal-t"><span>${pct(goalPct, 0)} of ${usd0(goal)} goal</span><span>${goal > week.pay ? usd0(goal - week.pay) + ' to go' : 'Goal hit 🎉'}</span></div></div>` : ''}
    </section>

    <div class="grid3">
      ${stat('Per hour', week.hours ? usd(week.perHour) : '—', 'this week')}
      ${stat(MONTHS[parseD(t).getMonth()], usd0(month.pay), `${month.n} shifts`)}
      ${stat(t.slice(0, 4), usd0(year.pay), `${year.n} shifts`)}
    </div>

    <section class="card">
      <div class="card-h"><h2>Last 8 weeks</h2><span class="muted">take-home</span></div>
      ${barChart(weeks, { highlightLast: true })}
    </section>

    <section class="card">
      <div class="card-h"><h2>Recent shifts</h2><a href="#/shifts" class="link">See all</a></div>
      ${recent.length ? `<div class="list">${recent.map(shiftRow).join('')}</div>` :
        `<div class="empty-state"><p>No shifts yet. Tap <b>+</b> after your next checkout and copy the numbers off your receipt.</p><a class="btn" href="#/add">Log a shift</a></div>`}
    </section>

    ${year.n ? `<section class="card">
      <div class="card-h"><h2>No Tax on Tips</h2><span class="muted">${t.slice(0, 4)} est.</span></div>
      <div class="goal"><div class="goal-bar alt"><div style="width:${Math.min(100, year.qualified / cap * 100)}%"></div></div>
      <div class="goal-t"><span>${usd0(year.qualified)} qualified tips</span><span>${usd0(cap)} cap</span></div></div>
      <p class="fine">Net tips you kept, minus auto-gratuity (mandatory service charges don't qualify). This is an estimate, not tax advice. Your W-2 is what counts.</p>
    </section>` : ''}
  `;
}

// ---------- SHIFTS ----------
function renderShifts() {
  const t = today();
  calMonth = calMonth || t.slice(0, 7);
  const [y, m] = calMonth.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const daysIn = new Date(y, m, 0).getDate();
  const lead = (first.getDay() - settings.weekStart + 7) % 7;
  const byDay = {};
  for (const s of shifts) if (s.date.startsWith(calMonth)) (byDay[s.date] ||= []).push(s);
  const monthSum = summarize(shifts.filter((s) => s.date.startsWith(calMonth)));

  let cells = '';
  for (let i = 0; i < lead; i++) cells += '<div class="cal-c blank"></div>';
  for (let d = 1; d <= daysIn; d++) {
    const ds = `${calMonth}-${pad(d)}`;
    const list = byDay[ds];
    const net = list ? list.reduce((a, s) => a + compute(s).netTips, 0) : 0;
    cells += `<button class="cal-c ${list ? 'has' : ''} ${ds === t ? 'today' : ''} ${ds === calDay ? 'sel' : ''}" data-day="${ds}">
      <span>${d}</span>${list ? `<i>${usd0(net)}</i>` : ''}</button>`;
  }
  const dows = Array.from({ length: 7 }, (_, i) => `<div class="cal-h">${DOW[(i + settings.weekStart) % 7][0]}</div>`).join('');

  // list grouped by pay week
  const list = sorted().filter((s) => (calDay ? s.date === calDay : true));
  const groups = [];
  for (const s of list) {
    const w = weekStartOf(s.date);
    let g = groups[groups.length - 1];
    if (!g || g.w !== w) groups.push(g = { w, items: [] });
    g.items.push(s);
  }

  view.innerHTML = `
    ${header('Shifts', `${shifts.length} logged`, `<a class="icon-btn" href="#/add" aria-label="Add shift">${ICON.plus}</a>`)}
    <section class="card cal">
      <div class="cal-nav">
        <button class="icon-btn sm" data-cal="-1" aria-label="Previous month">‹</button>
        <div><b>${MONTHS[m - 1]} ${y}</b><div class="muted small">${usd0(monthSum.pay)} · ${monthSum.n} shifts · ${hrs(monthSum.hours)}</div></div>
        <button class="icon-btn sm" data-cal="1" aria-label="Next month">›</button>
      </div>
      <div class="cal-g">${dows}${cells}</div>
    </section>
    ${calDay ? `<div class="filter-chip">Showing ${fmtDate(calDay)} <button data-clear>Clear ✕</button></div>` : ''}
    ${groups.length ? groups.map((g) => {
      const s = summarize(g.items);
      return `<section class="card">
        <div class="card-h"><h2>Week of ${fmtShort(g.w)}</h2><span class="money">${usd(s.pay)}</span></div>
        <div class="muted small wk-meta">${usd(s.net)} tips · ${hrs(s.hours)} · ${s.hours ? usd(s.perHour) + '/hr' : ''}</div>
        <div class="list">${g.items.map(shiftRow).join('')}</div>
      </section>`;
    }).join('') : `<div class="empty-state"><p>${calDay ? 'No shift on this day.' : 'No shifts logged yet.'}</p><a class="btn" href="#/add${calDay ? '' : ''}" ${calDay ? `data-addday="${calDay}"` : ''}>Log a shift</a></div>`}
  `;

  view.onclick = (e) => {
    const c = e.target.closest('[data-cal]');
    if (c) { const d = new Date(y, m - 1 + Number(c.dataset.cal), 1); calMonth = ymd(d).slice(0, 7); calDay = null; return renderShifts(); }
    const day = e.target.closest('[data-day]');
    if (day) { calDay = calDay === day.dataset.day ? null : day.dataset.day; return renderShifts(); }
    if (e.target.closest('[data-clear]')) { calDay = null; return renderShifts(); }
    const ad = e.target.closest('[data-addday]');
    if (ad) { e.preventDefault(); pendingDate = ad.dataset.addday; go('#/add'); }
  };
}
let pendingDate = null;
let pendingTemplate = null;

// ---------- ADD / EDIT ----------
function newShift() {
  const last = sorted()[0];
  const date = pendingDate || today();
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
    notes: '', photos: [], sheetText: null, sheetManual: {},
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
  draft = existing ? structuredClone(existing) : newShift();
  draft.photos = shiftPhotos(draft).map((p) => ({ ...p }));
  draft.sheetManual ||= {};
  pending.clear(); removed.clear();
  drawEdit(existing, null);
}

function scanCard(scan) {
  if (scan?.busy) {
    return `<section class="card scan" id="scan"><h3>${scan.busy === 'sheet' ? 'Reading checkout sheet' : 'Scanning receipt'}</h3>
      <div class="goal-bar"><div id="scan-bar" style="width:0%"></div></div>
      <div class="muted small" id="scan-lbl" style="margin-top:8px">Starting…</div></section>`;
  }
  let body = '';
  if (scan?.error) body = `<div class="scan-res bad">${esc(scan.error)}</div>`;
  else if (scan?.sheet) body = `<div class="scan-res">Checkout sheet read. See the comparison under Tip-outs.</div>`;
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
      <label class="btn ghost scan-btn">${ICON.camera} Checkout sheet<input type="file" accept="image/*" id="sheet-in" hidden></label>
    </div>
    ${body || '<p class="fine center">Scan your Shift Review Summary (1–2 photos, flat, good light) and the numbers fill in. Then scan your handwritten checkout sheet to compare. Everything is read on your phone, and photos are saved with the shift.</p>'}
  </section>`;
}

function drawEdit(existing, scan) {
  view.innerHTML = `
    ${header(existing ? 'Edit shift' : 'Log shift', existing ? fmtDate(existing.date) : 'Copy straight off your receipt', `<button class="icon-btn" data-cancel aria-label="Cancel">${ICON.x}</button>`)}
    <form id="f" autocomplete="off">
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
        <div class="field"><span>Section</span>${chips('section', settings.sections, draft.section)}</div>
        <div class="field"><span>Shift</span>${chips('type', settings.shiftTypes, draft.type)}</div>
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

      <section class="card" id="sheet-card" ${draft.sheetText == null && !draft.photos.some((p) => p.kind === 'sheet') ? 'hidden' : ''}>
        <h3>Checkout sheet vs receipt</h3>
        <div id="sheet-rows"></div>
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
    else if (el.name === 'feePct') draft.feePct = parseFloat(el.value) || 0;
    else if (['guests', 'breakMin'].includes(el.name)) draft[el.name] = parseInt(el.value) || 0;
    else draft[el.name] = el.value;
    refreshCalc();
  });
  f.addEventListener('focusin', (e) => { if (e.target.inputMode === 'decimal') setTimeout(() => e.target.select(), 0); });
  f.addEventListener('submit', (e) => { e.preventDefault(); save(); });

  view.onclick = (e) => {
    const chip = e.target.closest('.chip');
    if (chip) {
      const box = chip.parentElement; const key = box.dataset.chips;
      const v = chip.dataset.v;
      draft[key] = draft[key] === v ? '' : v;
      box.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.v === draft[key]));
      return;
    }
    const reset = e.target.closest('[data-reset]');
    if (reset) { draft.tipOuts[Number(reset.dataset.reset)].override = null; renderTipOutRows(); refreshCalc(); return; }
    if (e.target.closest('[data-cancel]')) return history.length > 1 ? history.back() : go('#/home');
    if (e.target.closest('[data-delete]')) return deleteShift(draft.id);
    const rm = e.target.closest('[data-rmphoto]');
    if (rm) { removePhoto(rm.dataset.rmphoto); renderGallery($('#gallery'), draft.photos, true); refreshSheet(); return; }
    const vw = e.target.closest('[data-view]');
    if (vw) return openViewer(vw.dataset.view);
    const same = e.target.closest('[data-same]');
    if (same) { draft.sheetManual[same.dataset.same] = { same: true }; return refreshSheet(); }
    const diff = e.target.closest('[data-diff]');
    if (diff) {
      const k = diff.dataset.diff;
      const line = compareSheet(compute(draft), draft.sheetText, draft.sheetManual).find((l) => l.key === k);
      const v = prompt(`What does your sheet say for ${line.label}?`, line.written != null ? plain(line.written) : '');
      if (v != null && v.trim() !== '') draft.sheetManual[k] = { written: toCents(v) };
      return refreshSheet();
    }
    const undo = e.target.closest('[data-undo]');
    if (undo) { delete draft.sheetManual[undo.dataset.undo]; return refreshSheet(); }
  };
  $('.savebar [data-save]').onclick = save;
  $('#photo-in').onchange = async (e) => {
    for (const file of e.target.files) addPhoto(await shrinkImage(file), 'other');
    renderGallery($('#gallery'), draft.photos, true);
  };
  $('#scan-in').onchange = (e) => runScan(existing, [...e.target.files]);
  $('#sheet-in').onchange = (e) => runSheetScan(existing, e.target.files[0]);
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
    drawEdit(existing, { filled, checks: r.checks, derived: v.derived, verified: r.verified });
  } catch (err) {
    console.error(err);
    drawEdit(existing, { error: 'Scanning failed: ' + (err.message || err) + '. Check your connection the first time (the reader downloads once), or type the numbers in.' });
  }
}

async function runSheetScan(existing, file) {
  if (!file) return;
  $('#scan').outerHTML = scanCard({ busy: 'sheet' });
  try {
    const mod = await import('./scan.js');
    const blob = await shrinkImage(file);
    draft.sheetText = await mod.scanSheet(file, {
      onProgress: (f, label) => {
        const bar = $('#scan-bar'), lbl = $('#scan-lbl');
        if (bar) bar.style.width = Math.round(f * 100) + '%';
        if (lbl) lbl.textContent = label;
      },
    });
    draft.sheetManual = {};
    for (const p of draft.photos.filter((x) => x.kind === 'sheet')) removePhoto(p.key);
    addPhoto(blob, 'sheet');
    drawEdit(existing, { sheet: true });
    $('#sheet-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    console.error(err);
    drawEdit(existing, { error: 'Reading the sheet failed: ' + (err.message || err) });
  }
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

function sheetRowsHTML(sh, editable) {
  const lines = compareSheet(compute(sh), sh.sheetText, sh.sheetManual || {});
  const n = { match: 0, diff: 0, unknown: 0 };
  lines.forEach((l) => n[l.status]++);
  const summary = n.diff ? `<div class="chk bad">${n.diff} line${n.diff > 1 ? 's' : ''} different from the receipt</div>`
    : n.unknown ? `<div class="chk warn">${n.match} of ${lines.length} confirmed. Check the rest against your sheet photo</div>`
    : `<div class="chk ok">✓ Every line matches the receipt</div>`;
  const sheetPhoto = (sh.photos || []).find((p) => p.kind === 'sheet');
  return `${summary}
    ${sheetPhoto ? `<button type="button" class="link small" data-view="${sheetPhoto.key}">View sheet photo</button>` : ''}
    <div class="sheet-rows">${lines.map((l) => `
      <div class="sr ${l.status}">
        <span class="si">${l.status === 'match' ? '✓' : l.status === 'diff' ? '✗' : '?'}</span>
        <div class="grow"><div>${esc(l.label)}</div>
          <div class="m">${l.status === 'match' ? (l.by === 'scan' ? 'found on sheet' : 'you confirmed') :
            l.status === 'diff' ? `sheet says ${usd(l.written)}, off by ${usd(Math.abs(l.written - l.cents))}` : 'couldn’t read'}</div></div>
        <b>${usd(l.cents)}</b>
        ${editable ? (l.status === 'unknown'
          ? `<div class="sr-btns"><button type="button" data-same="${esc(l.key)}">Same</button><button type="button" data-diff="${esc(l.key)}">Different</button></div>`
          : l.by === 'you' ? `<div class="sr-btns"><button type="button" data-undo="${esc(l.key)}">Undo</button></div>` : '') : ''}
      </div>`).join('')}</div>`;
}

function refreshSheet() {
  const card = $('#sheet-card');
  if (!card) return;
  const show = draft.sheetText != null || draft.photos.some((p) => p.kind === 'sheet');
  card.hidden = !show;
  if (show) $('#sheet-rows').innerHTML = sheetRowsHTML(draft, true);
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
  r.tipOuts.forEach((t, i) => {
    set(`o-tobase-${i}`, usd(r[t.base] || 0));
    const inp = $(`[name="to.${i}"]`); if (inp) inp.placeholder = plain(t.auto);
  });
  refreshSheet();
}

async function save() {
  const f = $('#f');
  if (!draft.date) { f.date.focus(); return; }
  const isNew = !draft.id;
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
  toast(isNew ? 'Shift saved' : 'Saved');
  location.replace('#/shift/' + draft.id);
}

async function deleteShift(id) {
  if (!confirm('Delete this shift? This can’t be undone.')) return;
  const sh = shifts.find((s) => s.id === id);
  shifts = shifts.filter((s) => s.id !== id);
  saveShifts(shifts);
  for (const p of sh ? shiftPhotos(sh) : []) { try { await delPhoto(p.key); } catch {} }
  toast('Shift deleted');
  location.replace('#/shifts');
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
      <div class="hero-v money">${usd(r.netTips)}</div>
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
        ['Take-home (tips + wages)', usd(r.totalPay), 'strong'],
        ['Effective hourly', r.hours ? usd(r.effHourly) : '—'],
      ])}
    </section>
    ${sh.notes ? `<section class="card"><h3>Notes</h3><p class="notes">${esc(sh.notes)}</p></section>` : ''}
    ${sh.sheetText != null || shiftPhotos(sh).some((p) => p.kind === 'sheet') ? `<section class="card"><h3>Checkout sheet vs receipt</h3>${sheetRowsHTML({ ...sh, photos: shiftPhotos(sh) }, false)}</section>` : ''}
    ${shiftPhotos(sh).length ? `<section class="card"><h3>Photos</h3><div class="gallery" id="gallery"></div></section>` : ''}
    <div class="two">
      <button class="btn ghost" data-dup>Duplicate</button>
      <a class="btn ghost" href="#/edit/${sh.id}">Edit</a>
    </div>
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
      ${stat('Take-home', usd0(s.pay), `${s.n} shifts · ${hrs(s.hours)}`)}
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
        <h3>Lists</h3>
        <label class="field"><span>Sections <em>comma separated</em></span><input name="sections" value="${esc(st.sections.join(', '))}"></label>
        <label class="field"><span>Shift types</span><input name="shiftTypes" value="${esc(st.shiftTypes.join(', '))}"></label>
      </section>
    </form>

    <section class="card">
      <h3>Your data</h3>
      <p class="fine">Everything stays on this iPhone. Back up now and then (save to Files or iCloud Drive).</p>
      <div class="two">
        <button class="btn ghost sm" data-csv>Export CSV</button>
        <button class="btn ghost sm" data-backup>Back up (JSON)</button>
      </div>
      <label class="btn ghost sm wide">Restore from backup<input type="file" accept="application/json,.json" id="restore" hidden></label>
      <button class="btn danger sm wide" data-wipe>Erase all data</button>
    </section>
    <p class="fine center" id="storage">Tippage · ${shifts.length} shifts stored</p>
  `;
  storageLine();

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
    if (e.target.closest('[data-backup]')) exportJSON();
    if (e.target.closest('[data-wipe]')) {
      if (confirm('Erase ALL shifts and settings? Back up first!') && confirm('Really erase everything?')) {
        for (const s of shifts) for (const p of shiftPhotos(s)) { try { await delPhoto(p.key); } catch {} }
        localStorage.clear(); settings = loadSettings(); shifts = []; toast('Erased'); go('#/home');
      }
    }
  };
  $('#restore').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.shifts)) throw new Error('bad');
      if (!confirm(`Restore ${data.shifts.length} shifts? Shifts with matching IDs will be replaced.`)) return;
      const map = new Map(shifts.map((s) => [s.id, s]));
      for (const s of data.shifts) map.set(s.id, { ...s, hasPhoto: false, photos: [] });
      shifts = [...map.values()]; saveShifts(shifts);
      if (data.settings) { settings = { ...DEFAULT_SETTINGS, ...data.settings }; saveSettings(settings); }
      toast('Restored'); renderSettings();
    } catch { toast('That file isn’t a Tippage backup'); }
  };
}

async function storageLine() {
  const photos = shifts.flatMap(shiftPhotos);
  const known = photos.reduce((a, p) => a + (p.size || 300000), 0);
  let line = `Tippage · ${shifts.length} shifts · ${photos.length} photos (~${(known / 1e6).toFixed(1)} MB)`;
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
function exportJSON() {
  download(`tippage-backup-${today()}.json`, JSON.stringify({ app: 'tippage', version: 1, exported: new Date().toISOString(), settings, shifts }, null, 2), 'application/json');
}

// ---------- toast ----------
let toastT;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 1800);
}

// ---------- icons ----------
const ICON = {
  gear: '<svg viewBox="0 0 24 24"><path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>',
};

// ---------- boot ----------
render();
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
