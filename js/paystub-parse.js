// Paystub text → amounts. Pure functions, no DOM, so they can be tested in Node.
// Input is plain text lines (from a PDF's text layer or from OCR). Payroll
// providers lay stubs out differently, so this works from labels, not positions.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n) => String(n).padStart(2, '0');

const DATE_RE = new RegExp(
  [
    String.raw`\b(\d{4})-(\d{1,2})-(\d{1,2})\b`, // 2026-12-19
    String.raw`\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b`, // 12/19/2026, 12-19-26
    String.raw`\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b`, // Dec 19, 2026
  ].join('|'),
  'gi'
);

/** All dates in a string as YYYY-MM-DD, in order. */
export function datesOf(s) {
  const out = [];
  for (const m of s.matchAll(DATE_RE)) {
    let y, mo, d;
    if (m[1]) [y, mo, d] = [+m[1], +m[2], +m[3]];
    else if (m[4]) [mo, d, y] = [+m[4], +m[5], +m[6]];
    else [mo, d, y] = [MONTHS.indexOf(m[7].slice(0, 3).toLowerCase()) + 1, +m[8], +m[9]];
    if (y < 100) y += 2000;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) continue;
    out.push(`${y}-${pad(mo)}-${pad(d)}`);
  }
  return out;
}

const stripDates = (s) => s.replace(DATE_RE, ' ');

/** Numbers on a line (dates removed). "(12.00)" and "-12.00" are negative. */
export function numbersOf(s) {
  const out = [];
  for (const m of stripDates(s).matchAll(/(-|\()?\$?\s?(\d{1,3}(?:,\d{3})+(?:\.\d{1,4})?|\d+(?:\.\d{1,4})?)\)?/g)) {
    const v = parseFloat(m[2].replace(/,/g, ''));
    out.push({ v: m[1] ? -v : v, dec: m[2].includes('.') });
  }
  return out;
}

const cents = (v) => Math.round(v * 100);

// Label → field. Checked against the text before the line's first number.
// Order matters: the first rule that matches a line wins.
const RULES = [
  ['skip', /\by\W?t\W?d\b|year.?to.?date|^\W*(rate|hours|current|description|earnings|deductions|taxes)\W*$|\bpsl\b|accrued|balance|available|\b[fs]wt\b|\bex:/],
  // individual deductions (current amount)
  ['d.ss', /soc\W*sec|social\s*sec|oasdi/],
  ['d.mc', /\bm\w?\s*care\b|medicare/],
  ['d.fed', /\bfed\w*\s*(inc\w*\s*)?(tax|w\W?h|with)|federal\s*income|\bfit\b/],
  ['d.li', /\bl\s*&\s*[it1l]\b|\blli\b|\bl\s*and\s*i\b|labor\s*(&|and)\s*ind/],
  ['d.pfml', /pfml|paid\s*family|\bfmli\b/],
  ['d.cares', /cares|\bltc\b|long.?term\s*care/],
  ['cashTips', /cash\s*tips?|declared|tips?\s*(reported|declared)|reported\s*tips|tips?\s*cash/],
  ['grat', /gratuit|serv\w*\s*(charge|chg|fee)|servfee|^\W*serv[^e\s]\w*$|auto.?grat|\bsvc\b/],
  ['cardTips', /\b[co0]c\W{0,2}t[il1]ps?\b|(credit|card|cc|charged?|non.?cash|paid|payroll|tip\s*share|pooled?)\s*tips?|^\W*tips?\b|tips?\s*(paid|owed|credit|payout)/],
  ['ot', /^\W*(overtime|o\/?t\b|ot\s*(pay|hours|earn))|double\s*time/],
  ['reg', /^\W*(regular|reg\b|hourly|base\s*pay|straight|wages?\b|salary)/],
  ['gross', /gross|total\s*earnings/],
  ['taxes', /total\s*(employee\s*)?(taxes|tax|withholdings?)|^\W*taxes\s*(total|withheld)?\W*$|^\W*employee\s*taxes/],
  ['net', /^\W*net\b|\b[mn]?et\s*(pay|check|amount|wages|deposit)|take.?home|total\s*deposit/],
  ['otherPay', /\both(er)?\.?\s*ear|other\s*earn|buy.?out|banquet|holiday|sick|vacation|pto|bonus|retro|commission|training|spread\s*of\s*hours|meal\s*premium/],
];

// Column headers in a summary row, e.g. "Gross Pay  Taxes  Deductions  Net Pay".
const HEAD_RE = /gross(?:\s*(?:pay|earnings|wages))?|(?:total\s*)?taxes|(?:total\s*)?deductions|net(?:\s*(?:pay|check|amount))?|(?:card\s*|cash\s*)?tips|hours|gratuity|service\s*charges?/g;

function headKey(h) {
  if (/gross/.test(h)) return 'gross';
  if (/tax/.test(h)) return 'taxes';
  if (/net/.test(h)) return 'net';
  if (/cash/.test(h)) return 'cashTips';
  if (/tips/.test(h)) return 'cardTips';
  if (/grat|service/.test(h)) return 'grat';
  return null; // deductions, hours: keep the column slot, ignore the value
}

function classify(label) {
  const l = label.toLowerCase();
  for (const [k, re] of RULES) if (re.test(l)) return k;
  return null;
}

/** Earning line: find rate × hours = amount among its numbers; else the first amount is "current". */
function earningOf(nums) {
  const vals = nums.map((n) => n.v);
  for (let c = 2; c < vals.length; c++) {
    for (let i = 0; i < c; i++) for (let j = i + 1; j < c; j++) {
      const a = vals[i], b = vals[j], amt = vals[c];
      if (amt <= 0 || a <= 0 || b <= 0) continue;
      if (Math.abs(a * b - amt) <= Math.max(0.02, amt * 0.002)) {
        // rate is usually the one with cents and in a plausible wage range
        const [rate, hours] = (a >= 2 && a <= 200 && (b > 200 || i < j)) ? [a, b] : [b, a];
        return { amount: amt, hours, rate };
      }
    }
  }
  const firstMoney = nums.find((n) => n.dec) || nums[0];
  return firstMoney ? { amount: firstMoney.v } : null;
}

/** Split label from values: label = text up to the first number (dates excluded). */
function splitLine(line) {
  const s = stripDates(line);
  const i = s.search(/[-($]?\$?\s?\d/);
  return { label: (i < 0 ? s : s.slice(0, i)).trim(), nums: numbersOf(line) };
}

const NUM_TOKEN = /^[-(*$%xX]*\d[\d,]*(\.\d+)?\)?%?$/;
/** Cut a row into [{label, nums}] runs: words followed by the numbers after them. */
function segmentsOf(line) {
  const toks = stripDates(line).split(/\s+/).filter(Boolean);
  const segs = [];
  let cur = null;
  for (const t of toks) {
    const isNum = NUM_TOKEN.test(t.replace(/(?<=\d)[%xX*]+(?=[\d.])/g, ''));
    if (!cur || (!isNum && cur.nums.length)) segs.push(cur = { words: [], nums: [], star: false });
    if (isNum) { cur.nums.push(...numbersOf(t.replace(/[*%xX]+/g, ''))); if (t.startsWith('*')) cur.star = true; }
    else cur.words.push(t);
  }
  // "**12.55  ***214.98" = the subtotal of the hourly lines
  return segs.map((x) => ({ label: x.words.join(' ').replace(/[*:|]+$/, '').trim(), nums: x.nums, star: x.star || /^\W*\*{3,}/.test(x.words.join('')) }));
}

/**
 * Parse one paystub's text lines.
 * Returns { stub, found:Set, warnings:[] } with cents for money and hours as numbers.
 */
export function parsePaystub(text) {
  const lines = (Array.isArray(text) ? text : String(text).split(/\r?\n/)).map((l) => l.replace(/\t/g, '  ').replace(/[ \u00a0]{3,}/g, '  ')
    .replace(/(\d)\s?[:;]\s?(\d{2})(?![\d/])/g, '$1.$2') // OCR "2:12" → 2.12
    .replace(/(\d)[.,]{2}(\d)/g, '$1.$2') // "15.,57"
    .trim()).filter(Boolean);
  const stub = {
    payDate: '', start: '', end: '',
    regHours: 0, regPay: 0, rate: 0, otHours: 0, otPay: 0,
    cardTips: 0, cashTips: 0, grat: 0, otherPay: 0,
    gross: 0, taxes: 0, net: 0,
    ded: {}, // ss, mc, fed, li, cares, pfml
  };
  const found = new Set();
  const warnings = [];
  const tipLines = []; // earnings without hours: [{k, v, maybeYtd}]
  let sub = null;      // hourly subtotal row
  const add = (k, v) => { stub[k] += v; found.add(k); };

  // --- dates ---
  const allDates = [];
  lines.forEach((line, i) => {
    const l = line.toLowerCase();
    const ds = datesOf(line);
    allDates.push(...ds);
    const next = () => datesOf(lines[i + 1] || '');
    if (!stub.payDate && /(pay|check|payment|deposit|advice|issue)\s*date|date\s*paid|pay\s*day/.test(l)) {
      // "Period: 12/1 - 12/14  Pay date: 12/19" — take the date after the label
      const after = datesOf(line.slice(l.search(/(pay|check|payment|deposit|advice|issue)\s*date|date\s*paid|pay\s*day/)));
      const d = after[0] || next()[0];
      if (d) stub.payDate = d;
    }
    if (/period|pay\s*cycle|from|through|thru|week\s*ending/.test(l)) {
      const seg = /period|cycle/.test(l) ? line.slice(l.search(/period|cycle/)) : line;
      const pd = datesOf(seg).filter((d) => d !== stub.payDate);
      if (pd.length >= 2 && !stub.start) { [stub.start, stub.end] = pd[0] < pd[1] ? [pd[0], pd[1]] : [pd[1], pd[0]]; }
      else if (/beg|start|from/.test(l) && (pd[0] || next()[0]) && !stub.start) stub.start = pd[0] || next()[0];
      else if (/end|through|thru|to\b/.test(l) && (pd[0] || next()[0]) && !stub.end) stub.end = pd[0] || next()[0];
    }
  });
  if (!stub.payDate && allDates.length) stub.payDate = [...allDates].sort().pop();
  if (stub.start && stub.end && stub.start >= stub.end) stub.start = '';
  if (stub.end && !stub.start) {
    // "PERIOD BEG:" with its date printed elsewhere: closest date within a month before the end
    const before = [...new Set(allDates)].filter((d) => d < stub.end && d !== stub.payDate && (Date.parse(stub.end) - Date.parse(d)) / 864e5 <= 31).sort();
    if (before.length) stub.start = before[before.length - 1];
  }
  if (!stub.start || !stub.end) {
    // Labels unreadable (blurry photo): latest date is payday, the two before it the period.
    const u = [...new Set(allDates)].sort().filter((d) => d <= stub.payDate);
    const i = u.indexOf(stub.payDate);
    if (i >= 2) {
      const [a, z] = [u[i - 2], u[i - 1]];
      const days = (Date.parse(z) - Date.parse(a)) / 864e5, lag = (Date.parse(stub.payDate) - Date.parse(z)) / 864e5;
      if (days >= 5 && days <= 31 && lag <= 21) { stub.start ||= a; stub.end ||= z; }
    }
  }

  // --- header row of labels with a row of numbers under it (summary boxes) ---
  const used = new Set();
  lines.forEach((line, i) => {
    if (numbersOf(line).length) return;
    const heads = line.toLowerCase().match(HEAD_RE) || [];
    const keys = heads.map(headKey);
    if (keys.filter(Boolean).length < 2) return;
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const { label, nums } = splitLine(lines[j]);
      if (/ytd|year/i.test(label)) continue;
      const money = nums.filter((n) => n.dec);
      if (money.length >= keys.length) {
        keys.forEach((k, n) => { if (k && !found.has(k)) add(k, Math.abs(cents(money[n].v))); });
        used.add(j);
        break;
      }
    }
  });

  // --- label lines ---
  // A printed row can hold two columns ("SERVER 17.13 12.60 215.84  MCARE 17.86 96.65"),
  // so each row is cut into label + numbers segments and every segment is read alone.
  lines.forEach((line, i) => {
    if (used.has(i)) return;
    const segs = segmentsOf(line);
    segs.forEach((seg, si) => {
      let { label, nums } = seg;
      if (seg.star && nums.length >= 2) { if (!sub) sub = nums; return; }
      if (!label) return;
      let k = classify(label);
      if (k === 'skip') return;
      if (k && k.startsWith('d.')) {
        const m = nums.find((n) => n.dec);
        if (m && stub.ded[k.slice(2)] == null) stub.ded[k.slice(2)] = Math.abs(cents(m.v));
        return;
      }
      if (!k) {
        // A job title with its own rate: "BARTEND 17.13  5.75  98.50"
        const dec = nums.filter((n) => n.dec); // real pay lines print cents: "17.13 5.75 98.50"
        const e = dec.length >= 3 ? earningOf(dec) : null;
        if (e && e.rate >= 2 && e.rate <= 100 && e.hours > 0 && e.hours <= 120) k = 'reg';
        else return;
      }
      if (!nums.length) {
        if (si < segs.length - 1) return;
        // value sits on the next line by itself ("Net Pay" / "$1,234.56")
        const nx = segmentsOf(lines[i + 1] || '');
        if (nx.length !== 1 || nx[0].label || !nx[0].nums.length) return;
        nums = nx[0].nums;
      }
      const isHoursOnly = /hours|hrs/i.test(label) && !/pay|earn|wage|amount/i.test(label);
      if (k === 'reg' || k === 'ot') {
        if (isHoursOnly) { if (!stub[k + 'Hours']) stub[k + 'Hours'] = nums[0].v; return; }
        const e = earningOf(nums);
        if (!e) return;
        add(k + 'Pay', cents(e.amount));
        if (e.hours) stub[k + 'Hours'] = Math.round((stub[k + 'Hours'] + e.hours) * 100) / 100;
        if (e.rate && k === 'reg' && !stub.rate) stub.rate = cents(e.rate);
        return;
      }
      if (['gross', 'net', 'taxes'].includes(k) && found.has(k)) return; // first one is "current"
      const money = nums.find((n) => n.dec) || nums[0];
      if (k === 'taxes' || k === 'net' || k === 'gross') { stub[k] = Math.abs(cents(money.v)); found.add(k); return; }
      // One number alone may be year-to-date only (nothing this period): decided below.
      const money2 = nums.filter((n) => n.dec);
      if (money2.length) tipLines.push({ k, v: cents(money2[0].v), maybeYtd: money2.length === 1 });
    });
  });
  for (const t of tipLines) add(t.k, t.v);
  if (sub) {
    // subtotal row: hours then wages (then YTD). Wages should be about hours × rate.
    const h = sub.find((n) => n.dec && n.v > 0 && n.v <= 120);
    const after = h ? sub.slice(sub.indexOf(h) + 1).filter((n) => n.dec) : sub.filter((n) => n.dec);
    const rate = stub.rate / 100;
    // Without hours × rate to confirm it, only trust the subtotal when no pay lines were read.
    const w = (rate && h && after.find((n) => Math.abs(n.v - h.v * rate) <= Math.max(1, n.v * 0.03))) || (!stub.regPay && !stub.otPay ? after[0] : null);
    sub = w ? { hours: h && (!rate || Math.abs(w.v - h.v * rate) <= Math.max(1, w.v * 0.03)) ? h.v : 0, wages: cents(w.v) } : null;
  }
  if (sub && Math.abs(stub.regPay + stub.otPay - sub.wages) > 1) {
    stub.regPay = sub.wages - stub.otPay;
    if (sub.hours) stub.regHours = Math.round((sub.hours - stub.otHours) * 100) / 100;
    found.add('regPay');
  }

  // Unlabeled totals row at the bottom ("1231.98   6665.80   247.95"): gross, YTD, deductions.
  const earnedNow = stub.regPay + stub.otPay + stub.cardTips + stub.grat + stub.otherPay;
  for (const line of lines) {
    if (/[a-z]/i.test(stripDates(line))) continue;
    const vals = numbersOf(line).filter((n) => n.dec).map((n) => cents(n.v));
    if (vals.length < 2) continue;
    let g = vals.find((v) => earnedNow && Math.abs(v - earnedNow) <= 1);
    // Lines misread? The row's first amount above net pay is still the gross.
    if (g == null && stub.net && !found.has('gross')) g = vals.find((v) => v > stub.net && v < stub.net * 3);
    if (g == null) continue;
    if (!found.has('gross')) { stub.gross = g; found.add('gross'); }
    const d = stub.net && vals.find((v) => Math.abs(stub.gross - v - stub.net) <= 1);
    if (d && !found.has('taxes')) { stub.taxes = d; found.add('taxes'); }
  }

  // Earnings must add up to gross: lines whose only number is year-to-date count as zero.
  const sumNow = () => stub.regPay + stub.otPay + stub.cardTips + stub.grat + stub.otherPay + stub.cashTips;
  const amb = tipLines.filter((t) => t.maybeYtd);
  if (stub.gross && amb.length && amb.length <= 8 && Math.abs(sumNow() - stub.gross) > 1) {
    let best = null;
    for (let mask = 1; mask < 1 << amb.length; mask++) {
      const drop = amb.filter((_, i) => mask & (1 << i));
      const total = sumNow() - drop.reduce((a, t) => a + t.v, 0);
      if (Math.abs(total - stub.gross) <= 1 && (!best || drop.length < best.length)) best = drop;
    }
    if (best) for (const t of best) stub[t.k] -= t.v;
  }

  // Deductions must add up to gross − net. Drop impossible readings; derive a single missing one.
  if (stub.gross && stub.net && Object.keys(stub.ded).length) {
    const total = stub.gross - stub.net;
    for (const [k, v] of Object.entries(stub.ded)) if (v > total) delete stub.ded[k];
    const sum = Object.values(stub.ded).reduce((a, b) => a + b, 0);
    if (Math.abs(sum - total) > 1) {
      const wa = ['li', 'cares', 'pfml'].some((k) => k in stub.ded);
      const expected = ['ss', 'mc', 'fed', ...(wa ? ['li', 'cares', 'pfml'] : [])];
      const missing = expected.filter((k) => !(k in stub.ded));
      if (missing.length === 1 && total - sum > 0) stub.ded[missing[0]] = total - sum;
      else stub.dedUnsure = true;
    }
  }

  // "Total hours" when regular hours weren't on the earning line
  if (!stub.regHours) {
    const th = lines.find((l) => /total\s*hours|hours\s*worked/i.test(l) && !/ytd/i.test(l));
    if (th) { const n = numbersOf(th)[0]; if (n) stub.regHours = Math.max(0, n.v - stub.otHours); }
  }

  // --- sanity checks ---
  const earned = stub.regPay + stub.otPay + stub.cardTips + stub.grat + stub.otherPay;
  if (!stub.gross && earned) { stub.gross = earned + stub.cashTips; found.add('gross~'); }
  if (!found.has('taxes') && stub.gross && found.has('net') && stub.gross > stub.net) stub.taxes = stub.gross - stub.net; // taxes + deductions
  if (!found.has('net')) warnings.push("Couldn't find net pay");
  if (!stub.payDate) warnings.push("Couldn't find the pay date");
  if (!stub.start || !stub.end) warnings.push("Couldn't find the pay period");
  if (stub.net && stub.gross && stub.net > stub.gross + 1) warnings.push('Net pay is more than gross: check the amounts');
  const g = stub.gross;
  stub.grossChecks = !!g && (Math.abs(earned - g) <= 2 || Math.abs(earned + stub.cashTips - g) <= 2);
  if (g && earned && !stub.grossChecks) warnings.push(`The lines add up to $${(earned / 100).toFixed(2)} but gross is $${(g / 100).toFixed(2)}. Check against the original`);
  return { stub, found, warnings };
}

/** Same stub twice? Same pay date and net (or gross when net is missing). */
export function sameStub(a, b) {
  return a.payDate && a.payDate === b.payDate && (a.net ? a.net === b.net : a.gross === b.gross);
}

/** Overtime-aware wages: hours past 40 in a week are paid at 1.5×. */
export function wagesWithOT(items, weekStartOf) {
  const weeks = {};
  for (const it of items) (weeks[weekStartOf(it.date)] ||= []).push(it);
  let total = 0, ot = 0;
  for (const list of Object.values(weeks)) {
    let h = 0;
    for (const it of list.sort((a, b) => (a.date < b.date ? -1 : 1))) {
      const reg = Math.max(0, Math.min(it.hours, 40 - h));
      const over = it.hours - reg;
      total += reg * it.wage + over * it.wage * 1.5;
      ot += over;
      h += it.hours;
    }
  }
  return { wages: Math.round(total), otHours: ot };
}

/**
 * Compare a paystub against the shifts logged in its pay period.
 * `shifts` are already computed: [{date, hours, wage(cents/hr), cardTips, tipOutTotal, cash}]
 * Returns { status, rows, n, missingHours }.
 */
export function compareStub(stub, shifts, { weekStartOf, tol = 100 } = {}) {
  if (!stub.start || !stub.end) return { status: 'noperiod', rows: [], n: 0 };
  const items = shifts.filter((s) => s.date >= stub.start && s.date <= stub.end);
  if (!items.length) return { status: 'none', rows: [], n: 0 };

  const hours = items.reduce((a, s) => a + s.hours, 0);
  const { wages } = wagesWithOT(items, weekStartOf || ((d) => d));
  const tipsKept = items.reduce((a, s) => a + s.cardTips - s.tipOutTotal, 0);
  const tipsBefore = items.reduce((a, s) => a + s.cardTips, 0);
  const cash = items.reduce((a, s) => a + s.cash, 0);
  const rows = [];
  const row = (key, label, mine, theirs, t, fmt = 'usd', note = '') => {
    const diff = theirs - mine;
    rows.push({ key, label, mine, theirs, diff, ok: Math.abs(diff) <= t, fmt, note });
  };

  const stubHours = stub.regHours + stub.otHours;
  if (stubHours) row('hours', 'Hours', hours, stubHours, 0.1 * items.length + 0.05, 'hrs');
  const stubWages = stub.regPay + stub.otPay;
  if (stubWages) row('wages', 'Hourly pay', wages, stubWages, tol);
  const stubTips = stub.cardTips + stub.grat;
  if (stubTips || tipsKept) {
    let note = '';
    if (Math.abs(stubTips - tipsKept) > tol && Math.abs(stubTips - tipsBefore) <= tol) note = 'Matches your card tips before tip-outs';
    row('tips', 'Card tips & gratuity', tipsKept, stubTips, tol, 'usd', note);
  }
  if (stub.cashTips || cash) row('cash', 'Cash tips declared', cash, stub.cashTips, tol, 'usd');

  const missingHours = stubHours && stubHours - hours > 1 ? stubHours - hours : 0;
  const off = rows.filter((r) => !r.ok);
  const status = missingHours ? 'partial' : off.length ? 'off' : 'ok';
  return { status, rows, n: items.length, missingHours, hours };
}
