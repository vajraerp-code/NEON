import { createClient } from '@neon/neon-js/supabase';

export const NEON_BASE_URL = 'https://ep-wandering-shape-b3m1t5am.c-4.ap-southeast-1.aws.neon.tech/neondb';
export const NEON_DATA_API_URL = 'https://ep-wandering-shape-b3m1t5am.apirest.c-4.ap-southeast-1.aws.neon.tech/neondb/rest/v1';
export const NEON_AUTH_URL = 'https://ep-wandering-shape-b3m1t5am.neonauth.c-4.ap-southeast-1.aws.neon.tech/neondb/auth';

export const CLOUDINARY_CLOUD_NAME = 'dhjrnv1ba';
export const CLOUDINARY_UPLOAD_PRESET = 'vajra_unsigned';
export const CLOUDINARY_FOLDER = 'vajra-products';

const REMEMBER_KEY = 'vajra_neon_remember_me';
const SAVED_NAME_KEY = 'vajra_neon_saved_full_name';
const CACHED_AUTH_KEY = 'vajra_neon_cached_auth_v1';
const SAVED_CREDS_KEY = 'vajra_neon_saved_creds_v1';
export const NEON_ACCESS_TOKEN_KEY = 'vajra_neon_access_token';

interface NativePrefsBridge {
  getPref?: (key: string) => string | null | undefined;
  setPref?: (key: string, value: string) => void;
  removePref?: (key: string) => void;
}

function getNativeBridge(): NativePrefsBridge | null {
  try {
    const w = window as unknown as { VajraAndroid?: NativePrefsBridge };
    if (w?.VajraAndroid && typeof w.VajraAndroid.getPref === 'function') {
      return w.VajraAndroid;
    }
  } catch {
    // ignore
  }
  return null;
}

function persistentGet(key: string): string | null {
  try {
    const fromLocal = localStorage.getItem(key);
    if (fromLocal !== null && fromLocal !== '') return fromLocal;
  } catch {
    // ignore
  }
  try {
    const native = getNativeBridge();
    if (native?.getPref) {
      const fromNative = native.getPref(key);
      if (typeof fromNative === 'string' && fromNative !== '') {
        try {
          localStorage.setItem(key, fromNative);
        } catch {
          // ignore
        }
        return fromNative;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

const IDB_AUTH_DB = 'vajra_neon_auth_backup_v1';
const IDB_AUTH_STORE = 'kv';

function openAuthIDB(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(IDB_AUTH_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_AUTH_STORE)) {
          db.createObjectStore(IDB_AUTH_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbSet(key: string, value: string): void {
  openAuthIDB().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(IDB_AUTH_STORE, 'readwrite');
      tx.objectStore(IDB_AUTH_STORE).put(value, key);
    } catch {
      // ignore
    }
  });
}

function idbRemove(key: string): void {
  openAuthIDB().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(IDB_AUTH_STORE, 'readwrite');
      tx.objectStore(IDB_AUTH_STORE).delete(key);
    } catch {
      // ignore
    }
  });
}

function idbGet(key: string): Promise<string | null> {
  return openAuthIDB().then(
    (db) =>
      new Promise((resolve) => {
        if (!db) {
          resolve(null);
          return;
        }
        try {
          const tx = db.transaction(IDB_AUTH_STORE, 'readonly');
          const req = tx.objectStore(IDB_AUTH_STORE).get(key);
          req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      })
  );
}

function persistentSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
  try {
    getNativeBridge()?.setPref?.(key, value);
  } catch {
    // ignore
  }
  idbSet(key, value);
}

function persistentRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
  try {
    getNativeBridge()?.removePref?.(key);
  } catch {
    // ignore
  }
  idbRemove(key);
}

export async function hydrateSavedCredsFromIDB(): Promise<SavedAutoLoginCreds | null> {
  const existing = getSavedAutoLoginCreds();
  if (existing) return existing;
  try {
    const rem = await idbGet(REMEMBER_KEY);
    if (rem === 'false') return null;
    const raw = await idbGet(SAVED_CREDS_KEY);
    if (!raw) return null;
    try {
      localStorage.setItem(SAVED_CREDS_KEY, raw);
      if (rem) localStorage.setItem(REMEMBER_KEY, rem);
    } catch {
      // ignore
    }
    const parsed = JSON.parse(decodeUTF8Base64(raw)) as SavedAutoLoginCreds;
    if (parsed?.email && parsed?.password) return parsed;
  } catch {
    // ignore
  }
  return null;
}

export function saveNeonAccessToken(token: string | null): void {
  if (token) {
    persistentSet(NEON_ACCESS_TOKEN_KEY, token);
  } else {
    persistentRemove(NEON_ACCESS_TOKEN_KEY);
  }
}

export function getRememberMe(): boolean {
  const val = persistentGet(REMEMBER_KEY);
  return val === null ? true : val === 'true';
}

export function setRememberMe(remember: boolean): void {
  persistentSet(REMEMBER_KEY, remember ? 'true' : 'false');
}

export function getCachedAuthState<T>(): T | null {
  try {
    const raw = persistentGet(CACHED_AUTH_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function setCachedAuthState(val: unknown | null): void {
  if (val === null) {
    persistentRemove(CACHED_AUTH_KEY);
  } else {
    try {
      persistentSet(CACHED_AUTH_KEY, JSON.stringify(val));
    } catch {
      // ignore
    }
  }
}

export function getSavedFullName(): string {
  return persistentGet(SAVED_NAME_KEY) || '';
}

export function setSavedFullName(name: string): void {
  if (name.trim()) {
    persistentSet(SAVED_NAME_KEY, name.trim().toUpperCase());
  } else {
    persistentRemove(SAVED_NAME_KEY);
  }
}

export interface SavedAutoLoginCreds {
  fullName: string;
  email: string;
  password: string;
}

function encodeUTF8Base64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function decodeUTF8Base64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function getSavedAutoLoginCreds(): SavedAutoLoginCreds | null {
  if (!getRememberMe()) return null;
  try {
    const raw = persistentGet(SAVED_CREDS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(decodeUTF8Base64(raw)) as SavedAutoLoginCreds;
    if (parsed?.email && parsed?.password) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function setSavedAutoLoginCreds(creds: SavedAutoLoginCreds | null): void {
  if (!creds) {
    persistentRemove(SAVED_CREDS_KEY);
    return;
  }
  try {
    const encoded = encodeUTF8Base64(JSON.stringify(creds));
    persistentSet(SAVED_CREDS_KEY, encoded);
  } catch {
    // ignore
  }
}

/**
 * Neon Data API + Neon Auth client (100% Neon — zero Supabase dependency).
 * Exported as `sb` so every existing module seamlessly queries Neon.
 */
export const sb = createClient(NEON_BASE_URL, {
  auth: {
    allowAnonymous: true,
  },
});
