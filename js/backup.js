// Full backup: one zip with the data (data.json) and every photo and paystub file.
const fflate = () => import(new URL('../vendor/fflate/fflate.js', import.meta.url).href);
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));

/**
 * data: { settings, shifts, stubs }; keys: file keys to include; getFile(key) → Blob.
 * Returns a zip Blob.
 */
export async function makeBackup(data, keys, getFile, onProgress = () => {}) {
  const { zipSync, strToU8 } = await fflate();
  const files = {};
  const manifest = {};
  let i = 0;
  for (const key of keys) {
    onProgress(++i, keys.length);
    let blob;
    try { blob = await getFile(key); } catch {}
    if (!blob) continue;
    const ext = EXT[blob.type] || 'bin';
    const path = `files/${encodeURIComponent(key).replace(/%/g, '_')}.${ext}`;
    files[path] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }]; // photos/PDFs are already compressed
    manifest[key] = { path, type: blob.type };
  }
  const json = { app: 'tippage', version: 2, exported: new Date().toISOString(), ...data, files: manifest };
  files['data.json'] = [strToU8(JSON.stringify(json, null, 1)), { level: 6 }];
  return new Blob([zipSync(files)], { type: 'application/zip' });
}

/** Read a backup (.zip, or an older .json). Returns { data, files: Map key → Blob }. */
export async function readBackup(file) {
  const isZip = /zip/.test(file.type) || /\.zip$/i.test(file.name);
  if (!isZip) return { data: JSON.parse(await file.text()), files: new Map() };
  const { unzipSync, strFromU8 } = await fflate();
  const z = unzipSync(new Uint8Array(await file.arrayBuffer()));
  if (!z['data.json']) throw new Error('not a Tippage backup');
  const data = JSON.parse(strFromU8(z['data.json']));
  const files = new Map();
  for (const [key, { path, type }] of Object.entries(data.files || {})) {
    if (z[path]) files.set(key, new Blob([z[path]], { type: type || MIME[path.split('.').pop()] || '' }));
  }
  return { data, files };
}
