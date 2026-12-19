// Paycheck estimate: Washington payroll deductions + 2026 federal withholding
// (IRS Pub 15-T percentage method, 2020+ W-4, no adjustments). Pure functions.

// Annual table per filing status: `zero` is the amount the table withholds nothing on
// (standard deduction minus the W-4 line 1g amount), then 2026 brackets on what's above it.
export const FED_2026 = {
  single: { zero: 7500, brackets: [[12400, 0.10], [50400, 0.12], [105700, 0.22], [201775, 0.24], [256225, 0.32], [640600, 0.35], [Infinity, 0.37]] },
  married: { zero: 19300, brackets: [[24800, 0.10], [100800, 0.12], [211400, 0.22], [403550, 0.24], [512450, 0.32], [768700, 0.35], [Infinity, 0.37]] },
  hoh: { zero: 15550, brackets: [[17700, 0.10], [67450, 0.12], [105700, 0.22], [201750, 0.24], [256200, 0.32], [640600, 0.35], [Infinity, 0.37]] },
};

export const WA_RATES = {
  ss: 0.062,       // Social Security, all gross
  mc: 0.0145,      // Medicare, all gross
  cares: 0.0058,   // WA Cares, gross minus card tips
  pfml: 0.008075,  // WA Paid Family & Medical Leave, gross minus card tips
  liPerHour: 0.1364, // L&I, per hour worked ($)
};

const r2 = (x) => Math.round(x + 1e-7); // cents → whole cents, half up

/** Federal income tax withheld for one paycheck, in cents. */
export function fedWithholding(grossCents, { filing = 'single', periods = 52, extra = 0 } = {}) {
  const t = FED_2026[filing] || FED_2026.single;
  const taxable = Math.max(0, (grossCents / 100) * periods - t.zero);
  let tax = 0, lo = 0;
  for (const [hi, rate] of t.brackets) {
    if (taxable > lo) tax += (Math.min(taxable, hi) - lo) * rate;
    lo = hi;
  }
  return r2((tax / periods) * 100) + (extra || 0);
}

/**
 * Estimate one paycheck. Money in cents.
 * earn: { wages, hours, ccTips, servfee, other }  (other = buyouts, "OTH EAR")
 * opts: { filing, extraFed, periods, wa (bool), rates }
 */
export function estimatePaycheck(earn, opts = {}) {
  const rates = { ...WA_RATES, ...(opts.rates || {}) };
  const wages = earn.wages || 0, cc = earn.ccTips || 0, sf = earn.servfee || 0, other = earn.other || 0;
  const gross = wages + cc + sf + other;
  const nonTip = gross - cc;
  const wa = opts.wa !== false;
  const lines = [
    { key: 'ss', label: 'Social Security', rate: '6.2%', amount: r2(gross * rates.ss) },
    { key: 'mc', label: 'Medicare', rate: '1.45%', amount: r2(gross * rates.mc) },
    { key: 'fed', label: 'Federal income tax', rate: 'IRS tables', amount: fedWithholding(gross, { filing: opts.filing, periods: opts.periods || 52, extra: opts.extraFed }) },
  ];
  if (wa) lines.push(
    { key: 'li', label: 'L&I', rate: `$${rates.liPerHour.toFixed(4)}/hr`, amount: r2((earn.hours || 0) * rates.liPerHour * 100) },
    { key: 'cares', label: 'WA Cares', rate: '0.58%, not on card tips', amount: r2(nonTip * rates.cares) },
    { key: 'pfml', label: 'WA PFML', rate: '0.8075%, not on card tips', amount: r2(nonTip * rates.pfml) },
  );
  const totalDed = lines.reduce((a, l) => a + l.amount, 0);
  return { gross, nonTip, lines, totalDed, net: gross - totalDed };
}

/**
 * What logged shifts should put on the paystub.
 * facts: [{ hours, wage, date, cardTips, tipOutTotal, autoGrat, feePct, buyout, buyoutPending }]
 * Auto-grat (less the card fee) lands as SERVFEE; the rest of the card tips you keep as CC TIPS.
 */
export function earningsFromShifts(facts, { wagesWithOT, weekStartOf }) {
  const { wages } = wagesWithOT(facts, weekStartOf || ((d) => d));
  let hours = 0, kept = 0, servfee = 0, other = 0, pending = 0;
  for (const f of facts) {
    hours += f.hours;
    kept += f.cardTips - f.tipOutTotal;
    servfee += Math.round(f.autoGrat * (1 - (f.feePct || 0) / 100));
    other += f.buyout || 0;
    if (f.buyoutPending) pending++;
  }
  servfee = Math.min(servfee, Math.max(0, kept));
  return { wages, hours, ccTips: kept - servfee, servfee, other, pendingBuyouts: pending };
}
