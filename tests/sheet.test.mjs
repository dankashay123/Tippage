// Run: node tests/sheet.test.mjs
import assert from 'node:assert/strict';
import { compute, DEFAULT_TIP_OUTS } from '../js/calc.js';
import { numberTokens, compareSheet } from '../js/sheet-check.js';

const r = compute({
  sales: { draft: 4000, food: 120850, liquor: 56500, na: 6400, wine: 1700, bottles: 20600 },
  nonCashTips: 39976, autoGrat: 9760, cashTips: 0, feePct: 3,
  tipOuts: DEFAULT_TIP_OUTS.map((t) => ({ ...t })),
});

// Real OCR fragments from a handwritten sheet (garbled, as OCR really returns them).
const ocr = `a thc Cpt 2100 SO UC Tips $ 482 44 Auto Gral $ 9 1.0 0 Cash hpy $ X
fp at to Bae § 21.5%, lip out lo Niky 5. 50.200 cag JAIRO: 10 Spine Stalh 3. 42.0! _ :`;
const t = numberTokens(ocr);
assert.ok(t.includes('210050') && t.includes('48244') && t.includes('4201'), t.join(','));

const res = compareSheet(r, ocr, { 'to:Host': { same: true }, net: { written: 34425 } });
const by = Object.fromEntries(res.map((l) => [l.key, l]));
assert.equal(by.sales.status, 'match'); assert.equal(by.sales.by, 'scan');
assert.equal(by.cc.status, 'match');
assert.equal(by['to:Support Staff'].status, 'match');
assert.equal(by.grat.status, 'unknown', 'misread 97.60 must not count as found');
assert.equal(by['to:Host'].status, 'match'); assert.equal(by['to:Host'].by, 'you');
assert.equal(by.net.status, 'diff'); assert.equal(by.net.written, 34425);
assert.equal(res.length, 9);
console.log('all sheet tests passed');
