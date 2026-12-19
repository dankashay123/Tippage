// Compares the handwritten checkout sheet against what the receipt says it
// should contain. OCR can't reliably *read* handwriting, but it can often
// *confirm* a number we already expect. Anything it can't confirm is left for
// the user to mark as "same" or "different".

/** The lines of the paper checkout sheet, computed from a shift's numbers. */
export function expectedLines(r) {
  const lines = [
    { key: 'sales', label: 'Total Sales', cents: r.totalSales },
    { key: 'cc', label: 'C/C Tips', cents: r.cardTips },
    { key: 'grat', label: 'Auto Grat', cents: r.autoGrat },
  ];
  if (r.cash) lines.push({ key: 'cash', label: 'Cash Tips', cents: r.cash });
  for (const t of r.tipOuts) lines.push({ key: 'to:' + t.name, label: `Tip out to ${t.name}`, cents: t.amount });
  lines.push({ key: 'tipout', label: 'Total Tip out', cents: r.tipOutTotal });
  lines.push({ key: 'net', label: 'Net Tips', cents: r.netTips });
  return lines;
}

// Characters OCR commonly returns for handwritten digits.
const LOOKALIKE = { O: '0', o: '0', D: '0', Q: '0', S: '5', s: '5', l: '1', I: '1', i: '1', '|': '1', '!': '1', Z: '2', z: '2', B: '8', G: '6', b: '6', g: '9', q: '9', T: '7' };

/** Digit runs in OCR text; digits split by one space/dot/comma are joined ("482 44" → "48244"). */
export function numberTokens(text) {
  const tokens = new Set();
  for (const raw of text.split(/\s{2,}|\n/)) {
    // Map lookalikes only in words that contain a real digit, or short
    // all-lookalike words right after a number ("2100 SO" → "2100 50").
    const map = (w) => w.replace(/[A-Za-z|!]/g, (c) => LOOKALIKE[c] ?? c);
    const words = raw.split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (/\d/.test(w)) words[i] = map(w);
      else if (i > 0 && /\d$/.test(words[i - 1]) && w.length <= 3 && [...w].every((c) => c in LOOKALIKE)) words[i] = map(w);
    }
    const line = words.join(' ');
    for (const m of line.matchAll(/\d(?:[\d]|[ .,'](?=\d))*/g)) {
      const d = m[0].replace(/\D/g, '');
      if (d.length >= 2) tokens.add(d);
    }
  }
  return [...tokens];
}

/** Was this amount found in the OCR text? */
export function foundOnSheet(tokens, cents) {
  if (!cents) return false;
  const d = String(cents);
  return tokens.some((t) => t === d || (d.length >= 5 && t.includes(d)));
}

/**
 * Per-line status. manual: { [key]: { same: true } | { written: cents } }
 * Status is 'match' (read or confirmed), 'diff' (user says it's different) or 'unknown'.
 */
export function compareSheet(r, text, manual = {}) {
  const tokens = text ? numberTokens(text) : [];
  return expectedLines(r).map((l) => {
    const m = manual[l.key];
    if (m?.written != null && m.written !== l.cents) return { ...l, status: 'diff', written: m.written, by: 'you' };
    if (m?.same || m?.written === l.cents) return { ...l, status: 'match', by: 'you' };
    if (foundOnSheet(tokens, l.cents)) return { ...l, status: 'match', by: 'scan' };
    return { ...l, status: 'unknown' };
  });
}
