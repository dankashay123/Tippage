// Local-only persistence. Shifts + settings in localStorage, photos in IndexedDB.
import { DEFAULT_TIP_OUTS } from './calc.js';

const K_SHIFTS = 'tippage.shifts.v1';
const K_SETTINGS = 'tippage.settings.v1';

export const DEFAULT_SETTINGS = {
  name: '',
  wage: 1713,          // cents per hour ($17.13)
  feePct: 3,           // card-tip processing withheld
  weekStart: 1,        // 0=Sun, 1=Mon (pay week Mon–Sun)
  weeklyGoal: 0,       // cents, net tips + wages
  defaultStart: '16:30',
  defaultEnd: '22:30',
  sections: ['North', 'South', 'Patio', 'Bar'],
  shiftTypes: ['Lunch', 'Dinner', 'Double'],
  tipOuts: DEFAULT_TIP_OUTS,
  filing: 'single',    // W-4 filing status, for the paycheck estimate
  extraFed: 0,         // cents of extra federal withholding per check (W-4 step 4c)
  waDeductions: true,  // Washington PFML, WA Cares, L&I
};

export function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(K_SETTINGS) || '{}') };
  } catch { return { ...DEFAULT_SETTINGS }; }
}
export function saveSettings(s) { localStorage.setItem(K_SETTINGS, JSON.stringify(s)); }

export function loadShifts() {
  try { return JSON.parse(localStorage.getItem(K_SHIFTS) || '[]'); } catch { return []; }
}
export function saveShifts(list) { localStorage.setItem(K_SHIFTS, JSON.stringify(list)); }

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// ---- photos (IndexedDB) ----
let dbp;
function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open('tippage', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('photos');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('photos', mode);
    const req = fn(t.objectStore('photos'));
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
  });
}
export const putPhoto = (id, blob) => tx('readwrite', (s) => s.put(blob, id));
export const getPhoto = (id) => tx('readonly', (s) => s.get(id));
export const delPhoto = (id) => tx('readwrite', (s) => s.delete(id));

export async function requestPersistence() {
  try { if (navigator.storage?.persist) await navigator.storage.persist(); } catch {}
}

const K_STUBS = 'tippage.stubs.v1';
export function loadStubs() {
  try { return JSON.parse(localStorage.getItem(K_STUBS) || '[]'); } catch { return []; }
}
export function saveStubs(list) { localStorage.setItem(K_STUBS, JSON.stringify(list)); }
