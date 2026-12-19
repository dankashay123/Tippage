// Pure money math for Tippage. All amounts are integer cents.

export const CATEGORIES = [
  { key: 'food',    label: 'Food',          group: 'food' },
  { key: 'draft',   label: 'Draft Beer',    group: 'barbev' },
  { key: 'liquor',  label: 'Liquor',        group: 'barbev' },
  { key: 'wine',    label: 'Wine (glass)',  group: 'barbev' },
  { key: 'bottles', label: 'Wine Bottles',  group: 'bev' },
  { key: 'na',      label: 'NA Beverage',   group: 'bev' },
  { key: 'other',   label: 'Other',         group: 'other' },
];

export const BASES = {
  total:  'Total sales',
  food:   'Food sales',
  barbev: 'Bar bev (draft, liquor, wine)',
  bev:    'All beverage',
};

// Defaults reverse-engineered from a real checkout sheet:
// Bar 6% of bar bev, Kitchen 3% of food, Support 2% of total, Host 0.6% of total.
export const DEFAULT_TIP_OUTS = [
  { name: 'Bar',           pct: 6,   base: 'barbev' },
  { name: 'Kitchen',       pct: 3,   base: 'food' },
  { name: 'Support Staff', pct: 2,   base: 'total' },
  { name: 'Host',          pct: 0.6, base: 'total' },
];

/** pct (e.g. 3 for 3%) of cents, rounded half-up to the cent. */
export function pctOf(cents, pct) {
  return Math.round((cents || 0) * (pct || 0) / 100 + 1e-7);
}

export function salesBases(sales = {}) {
  const v = (k) => sales[k] || 0;
  const food = v('food');
  const barbev = v('draft') + v('liquor') + v('wine');
  const bev = barbev + v('bottles') + v('na');
  const total = food + bev + v('other');
  return { food, barbev, bev, total };
}

export function shiftHours(start, end, breakMin = 0) {
  if (!start || !end) return 0;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  let mins = (eh * 60 + em) - (sh * 60 + sm);
  if (mins < 0) mins += 24 * 60; // past midnight
  mins -= breakMin || 0;
  return Math.max(0, mins) / 60;
}

export function compute(shift) {
  const bases = salesBases(shift.sales);
  const nonCash = shift.nonCashTips || 0;
  const autoGrat = shift.autoGrat || 0;
  const cash = shift.cashTips || 0;

  const grossCard = nonCash + autoGrat;
  const fee = pctOf(grossCard, shift.feePct);
  const cardTips = grossCard - fee; // "C/C Tips" on the checkout sheet

  const tipOuts = (shift.tipOuts || []).map((t) => ({
    ...t,
    auto: pctOf(bases[t.base] || 0, t.pct),
    amount: t.override != null ? t.override : pctOf(bases[t.base] || 0, t.pct),
  }));
  const tipOutTotal = tipOuts.reduce((s, t) => s + t.amount, 0);

  const netTips = cardTips + cash - tipOutTotal;
  const hours = shiftHours(shift.start, shift.end, shift.breakMin);
  const wages = Math.round(hours * (shift.wage || 0));
  // Buyout share (event pay split by hours) only shows up on the paycheck, so it may be pending.
  const buyout = shift.buyout ? shift.buyoutPay || 0 : 0;
  const buyoutPending = !!shift.buyout && shift.buyoutPay == null;
  const totalPay = netTips + wages + buyout;

  // Matches the receipt's "Non-cash tips (19%)": voluntary tips over net sales.
  const tipPct = bases.total ? (nonCash + cash) / bases.total : 0;
  // Auto-gratuity is a mandatory service charge, so it doesn't count toward
  // the federal "no tax on tips" deduction. This is a rough estimate.
  const qualifiedTips = Math.max(0, netTips - (autoGrat - pctOf(autoGrat, shift.feePct)));

  return {
    ...bases,
    totalSales: bases.total,
    nonCash, autoGrat, cash,
    grossCard, fee, cardTips,
    tipOuts, tipOutTotal,
    netTips, hours, wages, buyout, buyoutPending, totalPay,
    tipsPerHour: hours ? netTips / hours : 0,
    effHourly: hours ? totalPay / hours : 0,
    tipPct,
    tipOutPct: (cardTips + cash) ? tipOutTotal / (cardTips + cash) : 0,
    perGuest: shift.guests ? bases.total / shift.guests : 0,
    qualifiedTips,
  };
}
