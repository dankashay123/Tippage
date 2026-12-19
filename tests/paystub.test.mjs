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

// Job-title earnings, deductions on the same rows, unlabeled totals row (synthetic values)
const titled = `
SAMPLE GRILL LLC          DBA SAMPLE GRILL #1234          PERIOD BEG: 11/02/26     DD 00101010
ANYTOWN WA 98000          100 Main Street                 PERIOD END: 11/08/26
                                                          CHECK DATE: 11/17/26     NET PAY      811.41
NAME: JORDAN Q. PUBLIC     EMP#: 0001    SSN#: XXX-XX-0000
EARNINGS      HOURS      GROSS      YEAR-TO-DATE    DEDUCTIONS     CURRENT    YEAR-TO-DATE
BARTEND 17.13    4.50     77.09                     SOC-SEC         60.11      300.00
SERVER 17.13    10.25    175.58                     MCARE           14.06       70.00
                                                    FED TAX         79.95      500.00
************    **14.75  ***252.67   **1800.00      LLI              2.00       12.00
OTH EAR                   150.00      400.00        WA CARES         4.49       20.00
SERVFEE                   305.40      900.00        WA PFML          6.21       28.00
CC TIPS                   261.36     2500.00
Y-T-D HOURS    100.25
Y-T-D SALES  15000.00
PSL-ACCRUED      0.37
PSL-BALANCE     20.00
FWT:S EX:00
                          969.43     5600.00                       158.02
`;

t('job-title earnings with deductions on the same rows', () => {
  const { stub, warnings } = parsePaystub(titled);
  assert.equal(stub.payDate, '2026-11-17');
  assert.equal(stub.start, '2026-11-02');
  assert.equal(stub.end, '2026-11-08');
  assert.equal(stub.regHours, 14.75);
  assert.equal(stub.regPay, 25267);
  assert.equal(stub.rate, 1713);
  assert.equal(stub.otherPay, 15000);
  assert.equal(stub.grat, 30540);
  assert.equal(stub.cardTips, 26136);
  assert.equal(stub.cashTips, 0);
  assert.equal(stub.gross, 96943);
  assert.equal(stub.taxes, 15802);
  assert.equal(stub.net, 81141);
  assert.equal(stub.grossChecks, true);
  assert.deepEqual(warnings, []);
});

t('same layout through blurry OCR (labels mangled)', () => {
  const ocr = `SAMPLE GRL LUC          DBA SAMPLE GRILL #1Z34
sacome 11/02/26
ANYTOWN WA 98000     100 Main Strwat     avon: 11/08/26     DD 00101010
owcenare 11/17/26     MET PAY        811.41
EARNINGS     | HOURS |         GROSS    YEAR-TO-DATE | [DEDUCTIONS |       CURRENT    YEAR-TO-DATE
BARTEND 17.13           4.50%              77.09                       20C«5EC                     6O.11             3OO.00
SERVER 17.13        10.25          175.58                 MNCARE                 14.06          70.00
FED TAX                 79.95            500.00
'RRVVERRINE        **14.75        ee252. 67        **1800.00    LEX                    2.00           12.00
OTH EAR                                  150.00             400.00     WA CARES                     4.49              20.00
SERVIEX                                 305.40            900.00     WA PIML                     6.21              28.00
oC TIPS                                 261.36           2500.00
Y«T«D NOURS            100.25
PEL-ACCRUED          0.37
969.43       5600.00                          158.0%`;
  const { stub } = parsePaystub(ocr);
  assert.equal(stub.payDate, '2026-11-17');
  assert.equal(stub.start, '2026-11-02');
  assert.equal(stub.end, '2026-11-08');
  assert.equal(stub.regPay, 25267);
  assert.equal(stub.otherPay, 15000);
  assert.equal(stub.grat, 30540);
  assert.equal(stub.cardTips, 26136);
  assert.equal(stub.net, 81141);
});

t('OCR quirks: YTD-only lines, start date on another line, 2:12, check number, CC: TIPS', () => {
  const ocr = `PERIOD BEG:
ANYTOWN WA 98000      100 Main Street      PERIODEND: 11/29/26      DD   0 0 2 0 1 4 8 4
11/23/26
CHECK DATE: 12/08/26     NET PAY         469.38
BARTEND 17.13          5.00             85.65                     WA PFML                   1.20             16.24
SERVER 17.13           6.00            102.78                     WA CARES                   0.86             11.66
L&T                      1:50            11.74
Kokko kK kkk kk        *%11.00         *%%188.43        *%1474.72     SOC-SEC                  37.18           274.08
SERVFEE                                             536.20     MCARE                    8.70            64.10
CC: TIPS                               411.25           2409.82     FED TAX                   80.86            398.02
                    599.68     4000.00                     130.30`;
  const { stub, warnings } = parsePaystub(ocr);
  assert.equal(stub.start, '2026-11-23');
  assert.equal(stub.end, '2026-11-29');
  assert.equal(stub.payDate, '2026-12-08');
  assert.equal(stub.regHours, 11);
  assert.equal(stub.regPay, 18843);
  assert.equal(stub.grat, 0); // 536.20 was year-to-date only
  assert.equal(stub.cardTips, 41125);
  assert.equal(stub.gross, 59968);
  assert.equal(stub.net, 46938);
  assert.deepEqual(stub.ded, { pfml: 120, cares: 86, li: 150, ss: 3718, mc: 870, fed: 8086 });
  assert.deepEqual(warnings, []);
});

t('an unreadable deduction is derived from gross − net', () => {
  const { stub } = parsePaystub(`CHECK DATE: 12/08/26  NET PAY 469.38
PERIOD BEG: 11/23/26  PERIOD END: 11/29/26
SERVER 17.13  11.00  188.43   WA PFML 1.20 16.24
CC TIPS   411.25  2409.82     WA CARES 0.86 11.66
                              L&I 1.50 11.74
                              SOC-SEC 37I8 274.08
                              MCARE 8.70 64.10
                              FED TAX 80.86 398.02
      599.68   4000.00        130.30`);
  assert.equal(stub.ded.ss, 3718);
  assert.ok(!stub.dedUnsure);
});

console.log(`\n${n} passed`);
