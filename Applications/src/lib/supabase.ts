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
