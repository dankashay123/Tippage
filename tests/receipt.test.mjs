// Run: node tests/receipt.test.mjs
// Synthetic OCR output with the kinds of misreads seen on real thermal receipts.
import assert from 'node:assert/strict';
import { parseCandidates, mergeCandidates, resolve, checkReceipt } from '../js/receipt-parse.js';

const passA = `
Shift Review Summary
Sample Server
Fri, 12/18/2026
4:54 PM - 10:29 PH
Total gratuity and fees $97.80
Non-cash tips (19%) $399.76
Tips withheld (3%) $14.92
Cash tips (declared) -
Total tips & fees $482.44
Total guests served 40
Food Sales - 100% of Food $1,208.50
Draft Beer (4) $40.00
Food (57) $1,208.80
Liquor (33) $565.00
NA Beverage (13) 864.00
Wine (1) $17.00
Wine Bottles (3) $208.00
Total net sales $2,100.50`;

const passB = `
Total gratuity and fees $97.60
Non-cash tips $329.76
Food (57) $1,208.50
Wine Bottles (3) $206.00
Total $2424.43 $399.76 $2824.19
Total net sales $2,100.50`;

const { result: r, verified } = resolve(mergeCandidates([parseCandidates(passA), parseCandidates(passB)]));
assert.deepEqual(r.sales, { food: 120850, draft: 4000, liquor: 56500, wine: 1700, bottles: 20600, na: 6400 });
assert.equal(r.totalSales, 210050);
assert.equal(r.nonCashTips, 39976);
assert.equal(r.autoGrat, 9760);
assert.equal(r.withheld, 1492);
assert.equal(r.feePct, 3);
assert.equal(r.date, '2026-12-18');
assert.equal(r.start, '16:54'); assert.equal(r.end, '22:29');
assert.equal(r.guests, 40);
assert.ok(verified.sales && verified.tips);
assert.ok(checkReceipt(r).every((c) => c.ok));

// Single photo where one category is unreadable → derived from total
const { result: d } = resolve(parseCandidates(`Draft Beer (4) $40.00\nFood (57) $1,208.50\nLiquor (33) $565.00\nWine (1) $17.00\nWine Bottles (3) $206.00\nTotal net sales $2,100.50`));
assert.equal(d.sales.na, 6400); assert.equal(d.derived, 'na');

console.log('all receipt tests passed');
