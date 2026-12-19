// App lock: a 4-digit passcode (stored only as a salted SHA-256 hash) and optional
// Face ID through the platform authenticator (WebAuthn). Everything stays on the phone.
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

export async function hashPin(pin, salt) {
  return b64(await crypto.subtle.digest('SHA-256', enc.encode(salt + ':' + pin)));
}
export async function newLock(pin) {
  const salt = b64(rand(16));
  return { salt, hash: await hashPin(pin, salt), faceId: null };
}
export async function faceIdAvailable() {
  try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; }
}
export async function registerFaceId() {
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: rand(32), rp: { name: 'Tippage' },
    user: { id: rand(16), name: 'Tippage', displayName: 'Tippage' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
    timeout: 60000,
  } });
  return b64(cred.rawId);
}
export async function checkFaceId(id) {
  const r = await navigator.credentials.get({ publicKey: {
    challenge: rand(32), allowCredentials: [{ type: 'public-key', id: unb64(id) }], userVerification: 'required', timeout: 60000,
  } });
  return !!r;
}

/** Full-screen keypad. mode 'unlock' resolves when the PIN matches; 'set' resolves with a new PIN (entered twice). */
export function keypad({ mode, lock, title, onFaceId, onForgot, onCancel }) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'lock';
    let pin = '', first = null;
    const head = () => mode === 'set' ? (first ? 'Enter it again' : title || 'Choose a 4-digit passcode') : (title || 'Enter passcode');
    el.innerHTML = `<div class="lock-in">
      <img class="lock-logo" src="icons/logo.jpg" alt="">
      <h2 class="lock-t">${head()}</h2>
      <div class="dots">${'<i></i>'.repeat(4)}</div>
      <div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-n="${n}">${n}</button>`).join('')}
        <button type="button" class="aux" data-aux>${onFaceId ? 'Face ID' : onCancel ? 'Cancel' : ''}</button>
        <button type="button" data-n="0">0</button>
        <button type="button" class="aux" data-del aria-label="Delete">⌫</button></div>
      ${onForgot ? '<button type="button" class="lock-forgot" data-forgot>Forgot passcode?</button>' : ''}
    </div>`;
    const dots = () => el.querySelectorAll('.dots i').forEach((d, i) => d.classList.toggle('on', i < pin.length));
    const shake = () => { el.querySelector('.dots').classList.remove('shake'); void el.offsetWidth; el.querySelector('.dots').classList.add('shake'); };
    const close = (v) => { el.classList.add('out'); setTimeout(() => el.remove(), 250); resolve(v); };
    const full = async () => {
      if (mode === 'unlock') {
        if (await hashPin(pin, lock.salt) === lock.hash) return close(true);
        pin = ''; dots(); shake();
      } else if (!first) { first = pin; pin = ''; dots(); el.querySelector('.lock-t').textContent = head(); }
      else if (pin === first) close(pin);
      else { first = null; pin = ''; dots(); shake(); el.querySelector('.lock-t').textContent = 'Didn’t match. Choose a passcode'; }
    };
    el.onclick = async (e) => {
      const n = e.target.closest('[data-n]');
      if (n && pin.length < 4) { pin += n.dataset.n; dots(); if (pin.length === 4) setTimeout(full, 120); return; }
      if (e.target.closest('[data-del]')) { pin = pin.slice(0, -1); dots(); return; }
      if (e.target.closest('[data-aux]')) {
        if (onFaceId) { if (await onFaceId()) close(true); }
        else if (onCancel) { onCancel(); close(null); }
        return;
      }
      if (e.target.closest('[data-forgot]')) onForgot?.();
    };
    document.body.appendChild(el);
    if (onFaceId && mode === 'unlock') el.querySelector('[data-aux]').focus();
  });
}
