// Turns OCR text from a POS "Shift Review Summary" receipt into shift fields.
// Pure functions, amounts in cents.
//
// OCR on thermal paper is noisy (6↔8, 3↔9, "$" read as "8"), so we collect
// *candidate* readings for every field across one or more OCR passes, then pick
// the combination that makes the receipt's own totals balance:
//   sum(sales categories)                         = Total net sales
//   non-cash + auto grat + cash − withheld        = Total tips & fees
//   withheld                                      = fee% × (non-cash + auto grat)
//   gross sales + auto grat + non-cash            = Total amount
//   total net sales + tax                         = gross sales

const AMT = /(\$?)\s*(\d{1,3}(?:[,.]\d{3})*|\d+)[.,](\d{2})(?!\d)/g;

function amountsOf(line) {
  const out = [];
  let m;
  AMT.lastIndex = 0;
  while ((m = AMT.exec(line))) {
    const digits = m[2].replace(/[,.]/g, '');
    out.push({ cents: Number(digits) * 100 + Number(m[3]), dollar: !!m[1], digits });
  }
  return out;
}

/** Last dollar amount on a line, in cents, or null. */
export function lastAmount(line) {
  const a = amountsOf(line);
  return a.length ? a[a.length - 1].cents : null;
}

/** The last amount on a line plus plausible OCR misreads of it. */
function candidatesOf(line) {
  const a = amountsOf(line);
  if (!a.length) return [];
  const last = a[a.length - 1];
  const c = [last.cents];
  // "$64.00" often comes back as "864.00": the $ became an 8.
  if (!last.dollar && last.digits.length > 1 && /^[86S5]/.test(last.digits)) {
    c.push(Number(last.digits.slice(1) || 0) * 100 + (last.cents % 100));
  }
  return c;
}

function to24(h, m, ap) {
  h = Number(h) % 12;
  if (/p/i.test(ap)) h += 12;
  return `${String(h).padStart(2, '0')}:${m}`;
}

export const SALES_KEYS = ['food', 'draft', 'liquor', 'wine', 'bottles', 'na'];

// "Sales & Taxes Summary" lines carry a quantity in parentheses: "Draft Beer (4)  $40.00".
const CATS = [
  ['bottles', /wine\s*bot/i],
  ['draft',   /draft\s*beer\s*[(|]/i],
  ['food',    /(^|\W)food\s*[(|]/i],
  ['liquor',  /li[qa]u[o0]r\s*[(|]/i],
  ['na',      /\bna\s*bev/i],
  ['wine',    /(^|\W)wine\s*[(|]/i],
];

const FIELDS = [
  ['autoGrat',    (l) => /gratuity|grat.{0,3}and.{0,3}fees/.test(l)],
  // "Non-cash tips", also garbled ("Nen-cash", "mon cash"): a short word fragment before "cash".
  ['nonCashTips', (l) => !/decl/.test(l) && (/n[o0e]n.?cash/.test(l) || /\b[a-z0-9]{2,4}[\s-]?cash\s*tips/.test(l))],
  ['withheld',    (l) => /with.?held/.test(l)],
  // Only a line that *starts* with "Cash tips" (or says "declared"). A garbled
  // "Non-cash tips" like "Nen-cash tips" must not count as cash.
  ['cashTips',    (l) => (/^\W*cash\s*tips/.test(l) || /decl/.test(l)) && !/n[o0e]n/.test(l)],
  ['totalTips',   (l) => /total\s*tips/.test(l)],
  ['totalSales',  (l) => /total\s*n[ea]t/.test(l)],
  ['grossSales',  (l) => /gr[o0]ss\s*sa/.test(l)],
  ['totalAmount', (l) => /total\s*am[o0]/.test(l)],
  ['tax',         (l) => /^\W*tax\b/.test(l)],
];

/** One OCR text → candidate readings for every field. */
export function parseCandidates(text) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const c = { sales: {}, fields: {}, date: [], times: [], guests: [] };
  const add = (bucket, k, vals) => { (bucket[k] ||= []).push(...vals); };

  for (const line of lines) {
    const low = line.toLowerCase();

    const d = line.match(/(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/);
    if (d) c.date.push(`${d[3]}-${d[1].padStart(2, '0')}-${d[2].padStart(2, '0')}`);
    const t = line.match(/(\d{1,2}):(\d{2})\s*([AP])\.?\s*[MH]?\.?\s*[-–—~]+\s*(\d{1,2}):(\d{2})\s*([AP])/i);
    if (t) c.times.push([to24(t[1], t[2], t[3]), to24(t[4], t[5], t[6])]);
    const g = line.match(/served\D{0,6}(\d{1,3})\b/i);
    if (g && Number(g[1]) > 0) c.guests.push(Number(g[1]));

    const cand = candidatesOf(line);
    if (!cand.length) continue;

    const f = FIELDS.find(([, test]) => test(low));
    if (f) { add(c.fields, f[0], cand); continue; }

    // The credit-tip audit total line: "Total $2424.43 $399.76 $2824.19" → middle is non-cash tips.
    const all = amountsOf(line);
    if (/^\W*total\b/i.test(line) && all.length === 3) {
      add(c.fields, 'nonCashTips', [all[1].cents]);
      add(c.fields, 'totalAmount', [all[2].cents]);
    }

    if (/sales|100%/.test(low)) {
      if (/food\s*sales/.test(low)) add(c.sales, 'food', cand);
      continue;
    }
    for (const [k, re] of CATS) if (re.test(line)) { add(c.sales, k, cand); break; }
  }
  return c;
}

/** Merge candidate sets from several photos / passes. */
export function mergeCandidates(list) {
  const out = { sales: {}, fields: {}, date: [], times: [], guests: [] };
  for (const c of list) {
    for (const k of ['date', 'times', 'guests']) out[k].push(...c[k]);
    for (const b of ['sales', 'fields']) for (const [k, v] of Object.entries(c[b])) (out[b][k] ||= []).push(...v);
  }
  return out;
}

/** Distinct values ordered by how often they were read (ties: first seen). */
function ranked(arr = []) {
  const m = new Map();
  arr.forEach((v, i) => { const k = JSON.stringify(v); const e = m.get(k) || { v, n: 0, i }; e.n++; m.set(k, e); });
  return [...m.values()].sort((a, b) => b.n - a.n || a.i - b.i).map((e) => e.v);
}

/** Search candidate combinations for ones that satisfy `ok`; best-voted first. */
function search(lists, ok, limit = 20000) {
  let tried = 0;
  const pick = new Array(lists.length);
  function rec(i) {
    if (++tried > limit) return null;
    if (i === lists.length) return ok(pick) ? pick.slice() : null;
    for (const v of lists[i]) { pick[i] = v; const r = rec(i + 1); if (r) return r; }
    return null;
  }
  return rec(0);
}

/** Candidates → final values + cross-checks. */
export function resolve(c, { defaultFeePct = 3 } = {}) {
  const out = { sales: {} };
  const verified = { sales: false, tips: false };

  out.date = ranked(c.date)[0];
  const tm = ranked(c.times)[0];
  if (tm) [out.start, out.end] = tm;
  out.guests = ranked(c.guests)[0];

  // ---- sales ----
  const totals = ranked(c.fields.totalSales);
  const present = SALES_KEYS.filter((k) => c.sales[k]?.length);
  const lists = present.map((k) => ranked(c.sales[k]));
  let solved = null;
  for (const total of totals) {
    const r = search(lists, (p) => p.reduce((a, b) => a + b, 0) === total);
    if (r) { solved = r; out.totalSales = total; break; }
  }
  if (solved) {
    present.forEach((k, i) => (out.sales[k] = solved[i]));
    verified.sales = true;
  } else {
    present.forEach((k, i) => (out.sales[k] = lists[i][0]));
    out.totalSales = totals[0];
    // exactly one category unreadable → derive it from the total
    const missing = SALES_KEYS.filter((k) => !present.includes(k));
    if (missing.length === 1 && out.totalSales != null) {
      for (const total of totals) {
        const r = search(lists, (p) => total - p.reduce((a, b) => a + b, 0) >= 0);
        const rest = r && total - r.reduce((a, b) => a + b, 0);
        if (r && rest >= 0 && rest < total) {
          present.forEach((k, i) => (out.sales[k] = r[i]));
          out.sales[missing[0]] = rest; out.totalSales = total; out.derived = missing[0];
          break;
        }
      }
    }
  }

  // ---- tips ----
  const F = c.fields;
  const nonCash = ranked(F.nonCashTips), grat = ranked(F.autoGrat).concat(F.autoGrat ? [] : [0]);
  // A "cash" reading equal to a non-cash reading is that line misread: drop it.
  const cashReads = ranked(F.cashTips).filter((x) => !(F.nonCashTips || []).includes(x));
  const cash = cashReads.concat([0]);
  const totalTips = ranked(F.totalTips);
  const withheld = ranked(F.withheld);
  const calcFee = (gross) => Math.round(gross * defaultFeePct / 100 + 1e-7);
  // Withholding that balances the tips: the computed default fee, or a printed
  // "Tips withheld" reading that is a plausible fee (0–10% of card tips).
  const balancingFee = ([n, g, ca, tt]) => {
    const gross = n + g;
    for (const w of [calcFee(gross), ...withheld]) if (w >= 0 && w <= gross * 0.1 && n + g + ca - w === tt) return w;
    return null;
  };
  // Check A: tips balance against "Total tips & fees".
  let tips = null;
  if (totalTips.length && nonCash.length) tips = search([nonCash, grat, cash, totalTips], (p) => balancingFee(p) != null);

  // Check B (independent lines): gross sales + auto grat + non-cash = Total amount.
  const totalAmt = ranked(F.totalAmount);
  const gross = ranked([...(F.grossSales || []), ...(out.totalSales != null ? (F.tax || []).map((t) => out.totalSales + t) : [])]);
  let viaAmount = null;
  if (!tips && totalAmt.length && gross.length && nonCash.length) {
    viaAmount = search([nonCash, ranked(F.autoGrat).concat([0]), gross, totalAmt], ([n, g, gs, ta]) => n + g + gs === ta);
  }

  if (tips) {
    const [n, g, ca, tt] = tips;
    Object.assign(out, { nonCashTips: n, autoGrat: g, cashTips: ca, totalTips: tt, withheld: balancingFee(tips) });
    verified.tips = true;
  } else if (viaAmount) {
    const [n, g] = viaAmount;
    // This check doesn't involve cash tips, so only keep a cash reading that's clearly its own number.
    const ca = cashReads.find((x) => x !== n) ?? 0;
    Object.assign(out, { nonCashTips: n, autoGrat: g, cashTips: ca });
    // A printed "Tips withheld" that's a plausible fee is kept; otherwise leave the fee alone.
    const w = withheld.find((x) => x >= 0 && x <= (n + g) * 0.1);
    if (w != null) out.withheld = w;
    verified.tips = true;
    verified.tipsVia = 'amount';
  } else {
    out.nonCashTips = nonCash[0]; out.autoGrat = ranked(F.autoGrat)[0]; out.cashTips = cashReads.find((x) => x !== nonCash[0]);
    out.totalTips = totalTips[0]; out.withheld = withheld[0];
  }
  if (out.withheld != null && (out.nonCashTips || out.autoGrat)) {
    out.feePct = Math.round((out.withheld / ((out.nonCashTips || 0) + (out.autoGrat || 0))) * 1000) / 10;
  }
  for (const k of Object.keys(out)) if (out[k] == null) delete out[k];
  return { result: out, verified };
}

/** Human-readable cross-checks for the UI. */
export function checkReceipt(p) {
  const checks = [];
  const sum = Object.values(p.sales).reduce((a, b) => a + b, 0);
  if (p.totalSales != null) checks.push({ key: 'sales', ok: sum === p.totalSales, label: 'Sales add up to total net sales', expected: p.totalSales, got: sum });
  if (p.totalTips != null && p.nonCashTips != null && p.withheld != null) {
    const got = (p.nonCashTips || 0) + (p.autoGrat || 0) + (p.cashTips || 0) - (p.withheld || 0);
    checks.push({ key: 'tips', ok: got === p.totalTips, label: 'Tips add up to total tips & fees', expected: p.totalTips, got });
  }
  return checks;
}

/** Convenience: single text → final values. */
export function parseReceipt(text, opts) {
  return resolve(parseCandidates(text), opts).result;
}
