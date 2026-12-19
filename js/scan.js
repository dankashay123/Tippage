// On-device receipt scanning: image cleanup + Tesseract OCR. Nothing leaves the phone.
import { parseCandidates, mergeCandidates, resolve, checkReceipt } from './receipt-parse.js';

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
let workerP = null;

function loadScript(src) {
  return new Promise((res, rej) => {
    if (window.Tesseract) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load OCR engine'));
    document.head.appendChild(s);
  });
}

async function getWorker(onProgress) {
  if (!workerP) {
    workerP = (async () => {
      await loadScript(BASE + 'tesseract.min.js');
      const w = await window.Tesseract.createWorker('eng', 1, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE,
        langPath: BASE + 'lang',
        logger: (m) => progressCb && progressCb(m),
      });
      await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      return w;
    })().catch((e) => { workerP = null; throw e; });
  }
  progressCb = onProgress;
  return workerP;
}
let progressCb = null;

/** Grayscale + Bradley adaptive threshold: removes shadows and uneven light. */
export async function cleanImage(blob, { side = 3200, T = 0.14 } = {}) {
  const bmp = await createImageBitmap(blob);
  // Up- or down-scale so receipt text lands near the size Tesseract likes.
  const s = side / Math.max(bmp.width, bmp.height);
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const gray = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;

  // integral image
  const W = w + 1;
  const integ = new Float64Array(W * (h + 1));
  for (let y = 1; y <= h; y++) {
    let row = 0;
    for (let x = 1; x <= w; x++) {
      row += gray[(y - 1) * w + (x - 1)];
      integ[y * W + x] = integ[(y - 1) * W + x] + row;
    }
  }
  const r = Math.max(8, Math.round(Math.max(w, h) / 40));
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const area = (x1 - x0) * (y1 - y0);
      const sum = integ[y1 * W + x1] - integ[y0 * W + x1] - integ[y1 * W + x0] + integ[y0 * W + x0];
      const v = gray[y * w + x] * area < sum * (1 - T) ? 0 : 255;
      const k = (y * w + x) * 4;
      d[k] = d[k + 1] = d[k + 2] = v;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// Different scales make Tesseract misread different digits; extra passes give
// the resolver more candidates. We stop as soon as the receipt's totals balance.
const PASSES = [{ side: 3200, T: 0.14 }, { side: 2400, T: 0.14 }, { side: 3800, T: 0.12 }];

/**
 * Read one or more photos of the same receipt.
 * onProgress(fraction 0..1, label)
 */
export async function scanReceipts(files, { onProgress = () => {}, defaultFeePct = 3 } = {}) {
  const n = files.length;
  const steps = n * PASSES.length;
  let step = 0;
  onProgress(0, 'Loading reader…');
  const worker = await getWorker((m) => {
    if (m.status === 'recognizing text') onProgress(Math.min(0.99, (step + m.progress) / steps), label);
    else if (/load|initializ/.test(m.status)) onProgress(0, 'Loading reader (first time only)…');
  });
  let label = 'Reading receipt…';
  const cands = [];
  const texts = [];
  let res;
  for (let pass = 0; pass < PASSES.length; pass++) {
    for (let i = 0; i < n; i++, step++) {
      label = pass === 0 ? (n > 1 ? `Reading photo ${i + 1} of ${n}…` : 'Reading receipt…') : 'Double-checking numbers…';
      const canvas = await cleanImage(files[i], PASSES[pass]);
      const { data } = await worker.recognize(canvas);
      texts.push(data.text);
      cands.push(parseCandidates(data.text));
    }
    res = resolve(mergeCandidates(cands), { defaultFeePct });
    // Keep re-reading until every section we found has been double-checked.
    const hasSales = Object.keys(res.result.sales).length > 0, hasTips = res.result.nonCashTips != null;
    if ((!hasSales || res.verified.sales) && (!hasTips || res.verified.tips) && (hasSales || hasTips)) break;
  }
  onProgress(1, 'Done');
  return { ...res, checks: checkReceipt(res.result), text: texts.join('\n\n') };
}


/** Plain OCR text of one image (used for paystubs). */
export async function ocrImage(blob, { onProgress = () => {} } = {}) {
  const w = await getWorker((m) => m.status === 'recognizing text' && onProgress(m.progress));
  const img = (await isDigital(blob)) ? await upscale(blob) : await cleanImage(blob, { side: 2600, T: 0.14 });
  const { data } = await w.recognize(img);
  return data.text;
}

/** Screenshots/exports are mostly flat white: they read best enlarged, not thresholded. */
async function isDigital(blob) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, 300 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(bmp, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  let white = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] > 245 && d[i + 1] > 245 && d[i + 2] > 245) white++;
  return white / (d.length / 4) > 0.6;
}

async function upscale(blob) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(4, Math.max(1, 2400 / bmp.width));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); // transparent PNGs → white page
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}
