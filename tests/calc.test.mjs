// Run: node tests/calc.test.mjs
import assert from 'node:assert/strict';
import { compute, DEFAULT_TIP_OUTS, shiftHours } from '../js/calc.js';

// A real Friday dinner shift, numbers copied from the POS receipt + checkout sheet.
const shift = {
  start: '16:54', end: '22:29',
  sales: { draft: 4000, food: 120850, liquor: 56500, na: 6400, wine: 1700, bottles: 20600 },
  nonCashTips: 39976, autoGrat: 9760, cashTips: 0, feePct: 3,
  tipOuts: DEFAULT_TIP_OUTS.map((t) => ({ ...t })),
  guests: 40, wage: 0,
};
const r = compute(shift);
const byName = Object.fromEntries(r.tipOuts.map((t) => [t.name, t.amount]));

assert.equal(r.totalSales, 210050, 'total net sales');
assert.equal(r.barbev, 62200, 'bar bev sales');
assert.equal(r.fee, 1492, 'tips withheld 3%');
assert.equal(r.cardTips, 48244, 'C/C tips');
assert.equal(byName['Bar'], 3732);
assert.equal(byName['Kitchen'], 3626);
assert.equal(byName['Support Staff'], 4201);
assert.equal(byName['Host'], 1260);
assert.equal(r.tipOutTotal, 12819, 'total tip out');
assert.equal(r.netTips, 35425, 'net tips');
assert.equal(Math.round(r.tipPct * 100), 19, 'tip % like receipt');
assert.equal(Math.round(r.perGuest), 5251, 'avg spend per guest');

assert.equal(shiftHours('22:00', '02:00', 30), 3.5, 'overnight with break');

// overrides win
const o = compute({ ...shift, tipOuts: [{ name: 'Bar', pct: 6, base: 'barbev', override: 500 }] });
assert.equal(o.tipOutTotal, 500);

console.log('all calc tests passed');
