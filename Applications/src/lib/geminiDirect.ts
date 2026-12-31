import { sb } from './supabase';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const KEY_TTL_MS = 10 * 60 * 1000;

let cachedApiKey = '';
let cachedAt = 0;

export function clearCachedGeminiKey(): void {
  cachedApiKey = '';
  cachedAt = 0;
}

/**
 * Fetches the shop's paid Google Gemini API key from Neon Postgres via the
 * staff-only `get_staff_gemini_config()` RPC (requires authenticated + approved VAJRA staff).
 * Zero secrets stored in GitHub/client code; zero Netlify or Render proxy needed.
 */
export async function getStaffGeminiApiKey(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedApiKey && Date.now() - cachedAt < KEY_TTL_MS) {
    return cachedApiKey;
  }

  const { data: sessionData } = await sb.auth.getSession();
  if (!sessionData?.session?.access_token) {
    throw new Error('Please sign in again to use AI Studio.');
  }

  const { data, error } = await sb.rpc('get_staff_gemini_config');
  if (error) {
    throw new Error(error.message || 'Could not authorize AI Studio access.');
  }
  const row = Array.isArray(data) ? data[0] : data;
  const key = String(row?.api_key || '').trim();
  if (!key) {
    throw new Error('AI Studio key is not configured on Neon.');
  }
  cachedApiKey = key;
  cachedAt = Date.now();
  return key;
}

export interface StudioPhotoDirectResult {
  imageBase64: string;
  mimeType: string;
  model: string;
  usageMetadata: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  } | null;
}

export class GeminiDirectError extends Error {
  status: number;
  isQuotaOrUnavailable: boolean;

  constructor(message: string, status = 500, isQuotaOrUnavailable = false) {
    super(message);
    this.status = status;
    this.isQuotaOrUnavailable = isQuotaOrUnavailable;
  }
}

/**
 * Calls Google Gemini Image Editing API directly from Mobile Web App (GitHub Pages)
 * or Android APK (Capacitor) using the staff-only Neon RPC key.
 */
export async function generateStudioPhotoDirect(params: {
  prompt: string;
  imageBase64: string;
  mimeType: string;
}): Promise<StudioPhotoDirectResult> {
  const apiKey = await getStaffGeminiApiKey();
  const modelsToTry = ['gemini-2.5-flash-image', 'gemini-3.1-flash-image-preview'];

  let lastErr = 'AI Studio could not generate an edited image.';
  let lastStatus = 502;
  let sawQuota = false;

  for (const model of modelsToTry) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 65000);
    try {
      const res = await fetch(`${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { text: params.prompt },
                {
                  inlineData: {
                    mimeType: params.mimeType || 'image/jpeg',
                    data: params.imageBase64,
                  },
                },
              ],
            },
          ],
          generationConfig: {
            responseModalities: ['IMAGE', 'TEXT'],
          },
        }),
      });
      window.clearTimeout(timer);

      const rawText = await res.text();
      let json: {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              inlineData?: { data?: string; mimeType?: string };
              text?: string;
            }>;
          };
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
        error?: { message?: string; status?: string };
      } = {};
      try {
        json = rawText ? JSON.parse(rawText) : {};
      } catch {
        json = {};
      }

      if (res.ok) {
        const candidates = json.candidates || [];
        for (const candidate of candidates) {
          for (const part of candidate.content?.parts || []) {
            if (part?.inlineData?.data) {
              return {
                imageBase64: part.inlineData.data,
                mimeType: part.inlineData.mimeType || 'image/png',
                model,
                usageMetadata: json.usageMetadata || null,
              };
            }
          }
        }
        lastErr = `Model ${model} returned no image output.`;
        continue;
      }

      lastStatus = res.status;
      const apiMsg = json?.error?.message || `Gemini HTTP ${res.status}`;
      lastErr = apiMsg;
      if (res.status === 401 || res.status === 403) {
        clearCachedGeminiKey();
      }
      if (res.status === 429 || /quota|limit:\s*0|resource_exhausted|billing/i.test(apiMsg)) {
        sawQuota = true;
      }
      // Try next fallback image model on 404/429/500/503
      if ([404, 429, 500, 502, 503, 504].includes(res.status)) {
        continue;
      }
      break;
    } catch (err) {
      window.clearTimeout(timer);
      const msg = err instanceof Error ? err.message : String(err);
      lastErr = /abort/i.test(msg) ? 'AI Studio timed out. Please try again.' : msg;
      lastStatus = 504;
    }
  }

  throw new GeminiDirectError(lastErr, lastStatus, sawQuota);
}
