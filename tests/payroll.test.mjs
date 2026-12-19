import assert from 'node:assert/strict';
import { fedWithholding, estimatePaycheck, earningsFromShifts } from '../js/payroll.js';
import { wagesWithOT, parsePaystub } from '../js/paystub-parse.js';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('federal withholding, weekly single', () => {
  // $1,000/wk → 52,000 − 7,500 = 44,500: 10% of 12,400 + 12% of 32,100 = 5,092 / 52 = 97.92
  assert.equal(fedWithholding(100000), 9792);
  // into the 22% bracket: $1,300/wk → 60,100: 1,240 + 4,560 + 22% of 9,700 = 7,934 / 52 = 152.58
  assert.equal(fedWithholding(130000), 15258);
  assert.equal(fedWithholding(10000), 0); // $100/wk is under the zero amount
  assert.equal(fedWithholding(100000, { extra: 1000 }), 10792);
});

t('Washington paycheck: card tips skip WA Cares and PFML, L&I by the hour', () => {
  const e = estimatePaycheck({ wages: 30000, hours: 17.5, ccTips: 30000, servfee: 25000, other: 15000 });
  const by = Object.fromEntries(e.lines.map((l) => [l.key, l.amount]));
  assert.equal(e.gross, 100000);
  assert.equal(e.nonTip, 70000);
  assert.equal(by.ss, 6200);
  assert.equal(by.mc, 1450);
  assert.equal(by.fed, 9792);
  assert.equal(by.li, 239); // 17.5 × 13.64¢
  assert.equal(by.cares, 406);
  assert.equal(by.pfml, 565);
  assert.equal(e.net, 100000 - 6200 - 1450 - 9792 - 239 - 406 - 565);
});

t('shifts → paystub earnings', () => {
  const f = (date, hours, cardTips, tipOutTotal, autoGrat) => ({ date, hours, wage: 1713, cardTips, tipOutTotal, autoGrat, feePct: 3, buyout: 0 });
  const e = earningsFromShifts([f('2026-12-01', 6, 50000, 10000, 10000), f('2026-12-02', 5, 30000, 5000, 0)], { wagesWithOT });
  assert.equal(e.hours, 11);
  assert.equal(e.wages, 18843);
  assert.equal(e.servfee, 9700);
  assert.equal(e.ccTips, 65000 - 9700);
});

t('paystub deductions are parsed', () => {
  const { stub } = parsePaystub(`EARNINGS  HOURS  GROSS  YEAR-TO-DATE  DEDUCTIONS  CURRENT  YEAR-TO-DATE
SERVER 17.13   10.00   171.30            WA PFML   1.38   10.00
CC TIPS                300.00   900.00   WA CARES  0.99   5.00
                                         L&I       1.36   7.00
                                         SOC-SEC  29.22  100.00
                                         MCARE     6.83   30.00
                                         FED TAX  20.00   90.00
      471.30   2000.00        59.78`);
  assert.deepEqual(stub.ded, { pfml: 138, cares: 99, li: 136, ss: 2922, mc: 683, fed: 2000 });
  assert.equal(stub.cardTips, 30000);
});

console.log(`\n${n} passed`);
