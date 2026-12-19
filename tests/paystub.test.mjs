import assert from 'node:assert/strict';
import { parsePaystub, datesOf, numbersOf, compareStub, sameStub } from '../js/paystub-parse.js';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('dates in several formats', () => {
  assert.deepEqual(datesOf('Pay Date 12/19/2026 Period 2026-12-01 to Dec 14, 2026'), ['2026-12-19', '2026-12-01', '2026-12-14']);
  assert.deepEqual(datesOf('12-19-26'), ['2026-12-19']);
});

t('numbers ignore dates, handle commas and negatives', () => {
  assert.deepEqual(numbersOf('Federal 12/19/2026 (123.45) 1,234.56').map((x) => x.v), [-123.45, 1234.56]);
});

// Columnar layout: Description Rate Hours Current YTD-hours YTD
const columnar = `
Sample Restaurant LLC                     Earnings Statement
Pay Period: 12/01/2026 - 12/14/2026       Pay Date: 12/18/2026
Earnings        Rate     Hours    Current     YTD Hours    YTD
Regular         17.13    48.25    826.52      1,402.50     24,024.83
Overtime        25.695   2.00     51.39       12.00        308.34
Credit Card Tips                  1,412.70                 33,921.44
Service Charge                    186.40                   4,410.00
Cash Tips                         80.00                    1,920.00
Gross Pay                         2,557.01                 64,584.61
Taxes           Current    YTD
Federal Income Tax   210.11   5,100.20
Social Security      158.53   4,004.24
Medicare             37.08    936.48
Total Taxes          405.72   10,040.92
Net Pay                           2,071.29                 52,623.69
`;

t('columnar stub (rate × hours = amount)', () => {
  const { stub, warnings } = parsePaystub(columnar);
  assert.equal(stub.payDate, '2026-12-18');
  assert.equal(stub.start, '2026-12-01');
  assert.equal(stub.end, '2026-12-14');
  assert.equal(stub.regPay, 82652);
  assert.equal(stub.regHours, 48.25);
  assert.equal(stub.rate, 1713);
  assert.equal(stub.otPay, 5139);
  assert.equal(stub.otHours, 2);
  assert.equal(stub.cardTips, 141270);
  assert.equal(stub.grat, 18640);
  assert.equal(stub.cashTips, 8000);
  assert.equal(stub.gross, 255701);
  assert.equal(stub.taxes, 40572);
  assert.equal(stub.net, 207129);
  assert.equal(stub.grossChecks, true);
  assert.deepEqual(warnings, []);
});

// Summary-box layout with labels above values, separate date lines
const boxes = `
PAY STATEMENT
Period Beginning: 11/16/2026
Period Ending: 11/29/2026
Check Date: 12/04/2026
Gross Pay  Taxes  Deductions  Net Pay
Current  1,980.00  301.20  0.00  1,678.80
YTD  50,000.00  7,600.00  0.00  42,400.00
Hours and Earnings
Reg Hrs 40.00
Reg Pay 685.20
Tips Paid 1,294.80
Net Pay
$1,678.80
`;

t('summary boxes + separate period lines', () => {
  const { stub } = parsePaystub(boxes);
  assert.equal(stub.payDate, '2026-12-04');
  assert.equal(stub.start, '2026-11-16');
  assert.equal(stub.end, '2026-11-29');
  assert.equal(stub.gross, 198000);
  assert.equal(stub.taxes, 30120);
  assert.equal(stub.net, 167880);
  assert.equal(stub.regHours, 40);
  assert.equal(stub.regPay, 68520);
  assert.equal(stub.cardTips, 129480);
});

t('missing fields warn', () => {
  const { warnings } = parsePaystub('hello\nworld 12.00');
  assert.ok(warnings.some((w) => /net pay/.test(w)));
  assert.ok(warnings.some((w) => /pay date/.test(w)));
});

t('duplicates', () => {
  assert.ok(sameStub({ payDate: '2026-12-18', net: 100 }, { payDate: '2026-12-18', net: 100 }));
  assert.ok(!sameStub({ payDate: '2026-12-18', net: 100 }, { payDate: '2026-12-18', net: 101 }));
});

const shift = (date, hours, cardTips, tipOutTotal, cash = 0) => ({ date, hours, wage: 1713, cardTips, tipOutTotal, cash });

t('compare: everything matches', () => {
  const stub = { start: '2026-12-01', end: '2026-12-14', regHours: 11, otHours: 0, regPay: 18843, otPay: 0, cardTips: 60000, grat: 10000, cashTips: 0 };
  const r = compareStub(stub, [shift('2026-12-02', 5.5, 40000, 5000), shift('2026-12-05', 5.5, 40000, 5000), shift('2026-12-20', 5, 1, 0)]);
  assert.equal(r.n, 2);
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.rows.map((x) => x.key), ['hours', 'wages', 'tips']);
});

t('compare: tips short is flagged', () => {
  const stub = { start: '2026-12-01', end: '2026-12-14', regHours: 5.5, otHours: 0, regPay: 9422, otPay: 0, cardTips: 30000, grat: 0, cashTips: 0 };
  const r = compareStub(stub, [shift('2026-12-02', 5.5, 40000, 5000)]);
  assert.equal(r.status, 'off');
  const tips = r.rows.find((x) => x.key === 'tips');
  assert.equal(tips.diff, -5000);
});

t('compare: unlogged hours → partial; no shifts → none', () => {
  const stub = { start: '2026-12-01', end: '2026-12-14', regHours: 20, otHours: 0, regPay: 34260, otPay: 0, cardTips: 0, grat: 0, cashTips: 0 };
  assert.equal(compareStub(stub, [shift('2026-12-02', 5, 0, 0)]).status, 'partial');
  assert.equal(compareStub(stub, []).status, 'none');
});

t('compare: overtime past 40 in a week', () => {
  const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'].map((d) => shift(d, 9, 0, 0));
  const r = compareStub({ start: '2026-12-01', end: '2026-12-07', regHours: 40, otHours: 5, regPay: 68520, otPay: 12848, cardTips: 0, grat: 0, cashTips: 0 }, days, { weekStartOf: () => 'w' });
  assert.equal(r.rows.find((x) => x.key === 'wages').ok, true);
});

console.log(`\n${n} passed`);
