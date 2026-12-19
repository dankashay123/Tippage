// Paystub import: zip / PDF / image files → parsed stubs. All on the device.
import { parsePaystub } from './paystub-parse.js';

const V = new URL('../vendor/', import.meta.url).href;
let pdfjsP = null;
const pdfjs = () => (pdfjsP ||= import(V + 'pdfjs/pdf.min.mjs').then((m) => {
  m.GlobalWorkerOptions.workerSrc = V + 'pdfjs/pdf.worker.min.mjs';
  return m;
}));
let fflateP = null;
const fflate = () => (fflateP ||= import(V + 'fflate/fflate.js'));

const kindOf = (name, type = '') => {
  const n = name.toLowerCase();
  if (type === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (/zip/.test(type) || n.endsWith('.zip')) return 'zip';
  if (/^image\//.test(type) || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/.test(n)) return 'image';
  return null;
};
const MIME = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp' };

/** Expand zips (nested too) into a flat list of { name, blob, kind }. */
export async function expandFiles(files) {
  const out = [];
  const walk = async (name, blob, depth = 0) => {
    const kind = kindOf(name, blob.type);
    if (kind === 'zip' && depth < 3) {
      const { unzipSync } = await fflate();
      const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()), {
        filter: (f) => !/(^|\/)(__MACOSX|\.)/.test(f.name) && !f.name.endsWith('/'),
      });
      const names = Object.keys(entries).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const n of names) {
        const ext = n.split('.').pop().toLowerCase();
        await walk(n.split('/').pop(), new Blob([entries[n]], { type: MIME[ext] || (ext === 'zip' ? 'application/zip' : '') }), depth + 1);
      }
    } else if (kind === 'pdf' || kind === 'image') out.push({ name, blob, kind });
  };
  for (const f of files) await walk(f.name, f);
  return out;
}

/** Rebuild text lines from pdf.js items by their y position; wide gaps become double spaces. */
function linesFromItems(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const [, , , , x, y] = it.transform;
    const h = Math.abs(it.transform[3]) || 8;
    let r = rows.find((r) => Math.abs(r.y - y) < h * 0.45);
    if (!r) rows.push(r = { y, h, parts: [] });
    r.parts.push({ x, w: it.width, s: it.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    r.parts.sort((a, b) => a.x - b.x);
    let line = '', end = null;
    for (const p of r.parts) {
      if (end !== null) line += p.x - end > r.h * 0.9 ? '  ' : p.x - end > r.h * 0.12 ? ' ' : '';
      line += p.s;
      end = p.x + p.w;
    }
    return line.replace(/[ ]{3,}/g, '  ').trim();
  });
}

async function pdfPages(blob) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    pages.push(linesFromItems(tc.items));
  }
  doc.destroy();
  return pages;
}

/**
 * Read each file into one or more parsed stubs.
 * A PDF whose pages each carry their own pay date and net pay is split into one stub per page.
 * Returns [{ name, blob, kind, page?, stub, warnings, found, text }].
 */
export async function readPaystubs(files, { onProgress = () => {} } = {}) {
  onProgress({ phase: 'unzip', done: 0, total: files.length });
  const list = await expandFiles(files);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    onProgress({ phase: 'read', done: i, total: list.length, name: f.name });
    try {
      if (f.kind === 'pdf') {
        const pages = await pdfPages(f.blob);
        const textChars = pages.flat().join('').length;
        if (textChars < 40) {
          out.push({ ...f, stub: null, warnings: ['This PDF is a scan with no text. Upload it as a photo instead.'], text: '' });
          continue;
        }
        const per = pages.map((p) => parsePaystub(p));
        const own = per.filter((r) => r.found.has('net') && r.stub.payDate);
        const distinct = new Set(own.map((r) => r.stub.payDate + r.stub.net));
        if (own.length >= 2 && distinct.size === own.length) {
          per.forEach((r, p) => { if (r.found.has('net') && r.stub.payDate) out.push({ ...f, page: p + 1, ...r, text: pages[p].join('\n') }); });
        } else {
          const r = parsePaystub(pages.flat());
          out.push({ ...f, ...r, text: pages.flat().join('\n') });
        }
      } else {
        const { ocrImage } = await import('./scan.js');
        const text = await ocrImage(f.blob, { onProgress: (p) => onProgress({ phase: 'read', done: i + p, total: list.length, name: f.name }) });
        out.push({ ...f, ...parsePaystub(text), text });
      }
    } catch (e) {
      out.push({ ...f, stub: null, warnings: [`Couldn't read this file (${e.message || e})`], text: '' });
    }
  }
  // A start date that couldn't be read: use the period length the other stubs show.
  const lens = out.filter((r) => r.stub?.start && r.stub?.end).map((r) => Math.round((Date.parse(r.stub.end) - Date.parse(r.stub.start)) / 864e5));
  if (lens.length) {
    const count = {};
    for (const l of lens) count[l] = (count[l] || 0) + 1;
    const len = Number(Object.entries(count).sort((a, b) => b[1] - a[1])[0][0]);
    for (const r of out) if (r.stub?.end && !r.stub.start) {
      const d = new Date(Date.parse(r.stub.end) - len * 864e5);
      r.stub.start = d.toISOString().slice(0, 10);
      r.warnings = r.warnings.filter((w) => !/pay period/.test(w));
    }
  }
  onProgress({ phase: 'done', done: list.length, total: list.length });
  return out;
}
