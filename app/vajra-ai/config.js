// VAJRA AI — Configuration (Direct Google Gemini via Staff-Only Neon RPC — Zero Netlify/Render)
export const DEFAULT_CONFIG = {
  shopName: "VAJRA LIGHTS",
  appTitle: "VAJRA AI",
  neonDataApiUrl: "https://ep-wandering-shape-b3m1t5am.apirest.c-4.ap-southeast-1.aws.neon.tech/neondb/rest/v1",
  geminiProxyUrl: "",
  primaryModel: "gemini-3.5-flash-lite",
  audioModel: "gemini-3-flash-preview",
  fallbackModels: ["gemini-3-flash-preview", "gemini-3.1-flash-lite", "gemini-2.5-flash"],
  ttsModel: "gemini-3.8-flash-lite-tts",
  defaultLanguage: "ml-en", // "ml-en" | "ml" | "en"
  voiceMode: "ai-audio",    // "ai-audio" (Gemini direct audio) | "live-stt" (SpeechRecognizer)
  autoSpeak: true
};

const SETTINGS_KEY = "vajra_neon_ai_settings_v1";

let cachedGeminiKey = "";
let cachedGeminiKeyAt = 0;
const KEY_CACHE_TTL_MS = 10 * 60 * 1000;

export function clearStaffGeminiKeyCache() {
  cachedGeminiKey = "";
  cachedGeminiKeyAt = 0;
}

function getStoredNeonToken() {
  try {
    const stores = [window.localStorage, window.sessionStorage];
    for (const st of stores) {
      if (!st) continue;
      const t = st.getItem("vajra_neon_access_token");
      if (t && t.length > 20) return t;
    }
  } catch {}
  return "";
}

/**
 * Retrieves the shop's paid Gemini API key in-memory from Neon Postgres via
 * the staff-only `get_staff_gemini_config` RPC (requires valid approved staff JWT).
 */
export async function getStaffGeminiApiKey(forceRefresh = false) {
  if (!forceRefresh && cachedGeminiKey && (Date.now() - cachedGeminiKeyAt) < KEY_CACHE_TTL_MS) {
    return cachedGeminiKey;
  }
  const cfg = loadSettings();
  const base = (cfg.neonDataApiUrl || DEFAULT_CONFIG.neonDataApiUrl).replace(/\/+$/, "");
  const token = getStoredNeonToken();
  if (!token) {
    throw new Error("Please sign in to VAJRA ERP first to use VAJRA AI.");
  }
  const res = await fetch(`${base}/rpc/get_staff_gemini_config`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${token}`
    },
    body: "{}"
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`AI key authorization failed (${res.status}): ${txt.slice(0, 140)}`);
  }
  const data = await res.json();
  const row = Array.isArray(data) ? data[0] : data;
  const key = String(row?.api_key || "").trim();
  if (!key) throw new Error("Gemini API key is not configured on Neon.");
  cachedGeminiKey = key;
  cachedGeminiKeyAt = Date.now();
  return key;
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      neonDataApiUrl: (parsed.neonDataApiUrl || DEFAULT_CONFIG.neonDataApiUrl).trim(),
      geminiProxyUrl: ""
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveSettings(partial) {
  const current = loadSettings();
  const next = { ...current, ...partial };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch (e) {
    console.warn("Could not save settings:", e);
  }
  return next;
}
