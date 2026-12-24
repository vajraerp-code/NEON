// VAJRA AI — Configuration (Strictly Read-Only Neon Data API)
export const DEFAULT_CONFIG = {
  shopName: "VAJRA LIGHTS",
  appTitle: "VAJRA AI",
  neonDataApiUrl: "https://ep-wandering-shape-b3m1t5am.apirest.c-4.ap-southeast-1.aws.neon.tech/neondb/rest/v1",
  geminiProxyUrl: "/api/ai-studio-edit",
  primaryModel: "gemini-3.5-flash-lite",
  audioModel: "gemini-3-flash-preview",
  fallbackModels: ["gemini-3-flash-preview", "gemini-3.1-flash-lite", "gemini-2.5-flash"],
  ttsModel: "gemini-3.8-flash-lite-tts",
  defaultLanguage: "ml-en", // "ml-en" | "ml" | "en"
  voiceMode: "ai-audio",    // "ai-audio" (Gemini direct audio) | "live-stt" (SpeechRecognizer)
  autoSpeak: true
};

const SETTINGS_KEY = "vajra_neon_ai_settings_v1";

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      neonDataApiUrl: (parsed.neonDataApiUrl || DEFAULT_CONFIG.neonDataApiUrl).trim(),
      geminiProxyUrl: DEFAULT_CONFIG.geminiProxyUrl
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
