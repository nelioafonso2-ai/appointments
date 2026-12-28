/* Encrypted on-device storage. Everything is AES-GCM encrypted with a key made from the passcode. */
(function () {
  'use strict';
  const DB = 'medtracker', STORE = 'vault', KEY = 'main', ITER = 600000;
  const enc = new TextEncoder(), dec = new TextDecoder();
  // Built in chunks: spreading a large vault into one call would overflow the stack.
  const b64 = buf => {
    const u = new Uint8Array(buf); let s = '';
    for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
    return btoa(s);
  };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

  function db() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function idb(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => { d.close(); res(req && req.result); };
      tx.onerror = tx.onabort = () => { d.close(); rej(tx.error); };
    });
  }
  const getRaw = () => idb('readonly', s => s.get(KEY));

  // Writes happen strictly one after another, so an older save can never land on top of a newer one.
  let queue = Promise.resolve();
  function putRaw(make) {
    const p = queue.then(async () => { const v = await make(); await idb('readwrite', s => s.put(v, KEY)); });
    queue = p.catch(() => {});
    return p;
  }

  async function deriveKey(pin, salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  let key = null, salt = null;

  async function seal(k, s, plain) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, plain);
    return { v: 1, salt: b64(s), iv: b64(iv), ct: b64(ct), saved: new Date().toISOString() };
  }

  // Fills in anything missing, e.g. in a vault made by an earlier version.
  function withDefaults(d) {
    return { records: [], queue: [], seenIds: [], lastSync: null, refreshToken: null, signInExpired: false, lastExport: null, bannerSnoozed: null, ...d };
  }

  const Store = {
    async exists() { return !!(await getRaw()); },
    async create(pin) {
      salt = crypto.getRandomValues(new Uint8Array(16));
      key = await deriveKey(pin, salt);
      const data = withDefaults({});
      await Store.save(data);
      return data;
    },
    async unlock(pin) {
      await queue;
      const raw = await getRaw();
      const s = unb64(raw.salt);
      const k = await deriveKey(pin, s);
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(raw.iv) }, k, unb64(raw.ct)); // throws on wrong PIN
      key = k; salt = s;
      return withDefaults(JSON.parse(dec.decode(pt)));
    },
    async save(data) {
      if (!key) throw new Error('locked');
      const k = key, s = salt, plain = enc.encode(JSON.stringify(data)); // snapshot now, write in turn
      return putRaw(() => seal(k, s, plain));
    },
    lock() { key = null; },
    // The backup is encrypted with the same passcode. The Hotmail sign-in is left out of it.
    async exportBackup(data) {
      if (!key) throw new Error('locked');
      const copy = { ...data, refreshToken: null, signInExpired: false, lastExport: new Date().toISOString() };
      return JSON.stringify(await seal(key, salt, enc.encode(JSON.stringify(copy))));
    },
    async importBackup(text) {
      let o = null;
      try { o = JSON.parse(text); } catch (e) { /* handled below */ }
      if (!o || o.v !== 1 || ![o.salt, o.iv, o.ct].every(x => typeof x === 'string' && x)) throw new Error('this is not an Appointments backup file');
      try { unb64(o.salt); unb64(o.iv); unb64(o.ct); } catch (e) { throw new Error('the backup file is damaged'); }
      key = null;
      await putRaw(async () => ({ v: 1, salt: o.salt, iv: o.iv, ct: o.ct, saved: o.saved }));
    },
    async persist() { try { return navigator.storage && navigator.storage.persist && await navigator.storage.persist(); } catch (e) { return false; } }
  };
  window.Store = Store;
})();
