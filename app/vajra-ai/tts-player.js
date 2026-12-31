// VAJRA AI — Ultra-Low-Latency Gapless Streaming PCM Voice Engine (v15)
// Works identically on iPhone Safari, Android Chrome, and Android Native APK!
// Starts speaking in ~550ms as first PCM chunks stream in, with 0ms cached replay + automatic WAV fallback.

import { stripForSpeech } from "./speech-ml.js";
import { getStaffGeminiApiKey } from "./config.js";

const isIOS = typeof navigator !== "undefined" && (
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
);

let audioCtx = null;
let activeSources = [];
let activeAbort = null;
let activePlayToken = 0;
let activeEndHandler = null;
const fallbackAudio = typeof Audio !== "undefined" ? new Audio() : null;
if (fallbackAudio) fallbackAudio.playsInline = true;

// Cache completed audio: cleanText -> { samples: Float32Array, sampleRate: number }
const pcmCache = new Map();

export function unlockAudio() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state === "suspended" || audioCtx.state === "interrupted") {
      audioCtx.resume().catch(() => {});
    }
    // 1-sample silent buffer inside user gesture keeps iOS Safari Web Audio unlocked after async fetches
    const silent = audioCtx.createBuffer(1, 1, 22050);
    const src = audioCtx.createBufferSource();
    src.buffer = silent;
    src.connect(audioCtx.destination);
    src.start(0);
  } catch {}
}

function getOrCreateAudioCtx() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!audioCtx) audioCtx = new AudioCtx();
  return audioCtx;
}

function base64ToUint8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function pcm16BytesToFloat32(bytes, skipWavHeader = false) {
  let offset = 0;
  if (
    skipWavHeader &&
    bytes.byteLength > 44 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
  ) {
    offset = 44;
  }
  const usableLen = (bytes.byteLength - offset) & ~1;
  const sampleCount = usableLen >> 1;
  const floats = new Float32Array(sampleCount);
  const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, usableLen);
  for (let i = 0; i < sampleCount; i++) {
    floats[i] = dv.getInt16(i * 2, true) / 32768;
  }
  return { floats, leftoverByte: (bytes.byteLength - offset) % 2 === 1 ? bytes[bytes.byteLength - 1] : null };
}

function concatFloat32(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function wrapPcmAsWav(pcmBytes, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const dataSize = pcmBytes.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, (sampleRate * channels * bitsPerSample) / 8, true);
  view.setUint16(32, (channels * bitsPerSample) / 8, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  new Uint8Array(buffer, 44).set(pcmBytes);
  return new Uint8Array(buffer);
}

export function stopAllSpeech() {
  activePlayToken++;
  if (activeAbort) {
    try { activeAbort.abort(); } catch {}
    activeAbort = null;
  }
  for (const src of activeSources) {
    try {
      src.onended = null;
      src.stop();
      src.disconnect();
    } catch {}
  }
  activeSources = [];
  if (fallbackAudio) {
    try {
      fallbackAudio.onended = null;
      fallbackAudio.onerror = null;
      fallbackAudio.pause();
      fallbackAudio.currentTime = 0;
    } catch {}
  }
  const nativeAndroid = typeof window !== "undefined"
    ? (window.VajraAndroid || (() => { try { return window.parent && window.parent !== window ? window.parent.VajraAndroid : null; } catch { return null; } })())
    : null;
  if (nativeAndroid && typeof nativeAndroid.stopSpeaking === "function") {
    try { nativeAndroid.stopSpeaking(); } catch {}
  }
  if (activeEndHandler) {
    const fn = activeEndHandler;
    activeEndHandler = null;
    try { fn(); } catch {}
  }
}

async function playCachedFloat32(entry, token, onFirstAudio, onEnd) {
  const ctx = getOrCreateAudioCtx();
  if (!ctx) throw new Error("No AudioContext");
  if (ctx.state !== "running") await ctx.resume();
  if (token !== activePlayToken) return;

  const buf = ctx.createBuffer(1, entry.samples.length, entry.sampleRate);
  buf.getChannelData(0).set(entry.samples);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  activeSources.push(src);
  src.onended = () => {
    if (token !== activePlayToken) return;
    activeSources = activeSources.filter((s) => s !== src);
    if (activeEndHandler) {
      const fn = activeEndHandler;
      activeEndHandler = null;
      fn();
    } else if (onEnd) {
      onEnd();
    }
  };
  onFirstAudio?.();
  src.start(0);
}

async function openTtsSseStream(cleanText, settings, signal) {
  // Secure zero-cold-start Supabase Edge Function streaming SSE proxy
  if (settings.geminiProxyUrl) {
    const res = await fetch(settings.geminiProxyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({ action: "tts-stream", text: cleanText })
    });
    if (!res.ok || !res.body) throw new Error(`Stream HTTP ${res.status}`);
    return res;
  }

  // Direct Google Gemini SSE streaming (zero cold-start, zero proxy hop!)
  const apiKey = settings.geminiApiKey || await getStaffGeminiApiKey();
  const models = [
    "gemini-3.8-flash-lite-tts",
    "gemini-3.8-flash-tts",
    "gemini-3.1-flash-tts-preview",
    "gemini-2.5-flash-preview-tts"
  ];
  let lastErr = null;
  for (const model of models) {
    const perAc = new AbortController();
    const timer = setTimeout(() => perAc.abort(), 9000);
    const onOuter = () => perAc.abort();
    signal.addEventListener("abort", onOuter, { once: true });
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          signal: perAc.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: cleanText }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Sulafat" } } }
            }
          })
        }
      );
      if (res.ok && res.body) {
        clearTimeout(timer);
        signal.removeEventListener("abort", onOuter);
        return res;
      }
      lastErr = new Error(`Direct SSE HTTP ${res.status}`);
    } catch (e) {
      if (signal.aborted) throw e;
      lastErr = e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onOuter);
    }
  }
  throw lastErr || new Error("Direct TTS stream failed");
}

async function fallbackPlayNonStreamWav(cleanText, settings, token, signal, onFirstAudio, onEnd) {
  let rawBuf = null;
  if (settings.geminiProxyUrl) {
    const res = await fetch(settings.geminiProxyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({ action: "tts", text: cleanText })
    });
    if (!res.ok) throw new Error(`Fallback TTS HTTP ${res.status}`);
    const data = await res.json();
    const part = (data?.candidates?.[0]?.content?.parts || []).find((p) => p?.inlineData?.data);
    if (!part) throw new Error("No TTS audio data returned");
    const bytes = base64ToUint8(part.inlineData.data);
    const mime = String(part.inlineData.mimeType || "").toLowerCase();
    const wav = mime.includes("wav")
      ? bytes
      : wrapPcmAsWav(bytes, Number(mime.match(/rate=(\d+)/)?.[1]) || 24000, 1, 16);
    rawBuf = wav.buffer;
  } else {
    const apiKey = settings.geminiApiKey || await getStaffGeminiApiKey();
    const models = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts", "gemini-3.1-flash-tts-preview", "gemini-2.5-flash-preview-tts"];
    for (const model of models) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: cleanText }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Sulafat" } } }
            }
          })
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      const part = (data?.candidates?.[0]?.content?.parts || []).find((p) => p?.inlineData?.data);
      if (!part) continue;
      const bytes = base64ToUint8(part.inlineData.data);
      const mime = String(part.inlineData.mimeType || "").toLowerCase();
      const wav = mime.includes("wav")
        ? bytes
        : wrapPcmAsWav(bytes, Number(mime.match(/rate=(\d+)/)?.[1]) || 24000, 1, 16);
      rawBuf = wav.buffer;
      break;
    }
  }

  if (!rawBuf || rawBuf.byteLength < 1000) throw new Error("Empty fallback WAV");
  if (token !== activePlayToken) return;

  // Prefer Web Audio on iOS, native <audio> on Android fallback
  const ctx = getOrCreateAudioCtx();
  if (isIOS && ctx) {
    if (ctx.state !== "running") await ctx.resume();
    const decoded = await new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(rawBuf.slice(0), resolve, reject);
      if (p && typeof p.then === "function") p.then(resolve, reject);
    });
    if (token !== activePlayToken) return;
    const src = ctx.createBufferSource();
    src.buffer = decoded;
    src.connect(ctx.destination);
    activeSources.push(src);
    src.onended = () => {
      if (token !== activePlayToken) return;
      activeSources = activeSources.filter((s) => s !== src);
      if (activeEndHandler) {
        const fn = activeEndHandler;
        activeEndHandler = null;
        fn();
      } else {
        onEnd?.();
      }
    };
    onFirstAudio?.();
    src.start(0);
    return;
  }

  if (fallbackAudio) {
    const blobUrl = URL.createObjectURL(new Blob([rawBuf], { type: "audio/wav" }));
    fallbackAudio.onended = () => {
      URL.revokeObjectURL(blobUrl);
      if (token !== activePlayToken) return;
      if (activeEndHandler) {
        const fn = activeEndHandler;
        activeEndHandler = null;
        fn();
      } else {
        onEnd?.();
      }
    };
    fallbackAudio.onerror = () => {
      URL.revokeObjectURL(blobUrl);
      if (token !== activePlayToken) return;
      onEnd?.();
    };
    fallbackAudio.src = blobUrl;
    onFirstAudio?.();
    await fallbackAudio.play();
  }
}

export async function speakStreamed(rawText, { settings, onFirstAudio, onEnd, onError } = {}) {
  const clean = stripForSpeech(rawText, settings?.defaultLanguage || "ml-en").slice(0, 800);
  if (!clean) {
    onEnd?.();
    return;
  }

  stopAllSpeech();
  unlockAudio();

  const token = ++activePlayToken;
  activeEndHandler = () => onEnd?.();

  // Instant 0ms replay from cache!
  const cached = pcmCache.get(clean);
  if (cached) {
    try {
      await playCachedFloat32(cached, token, onFirstAudio, onEnd);
      return;
    } catch (e) {
      console.warn("Cached playback error, falling back:", e);
    }
  }

  activeAbort = new AbortController();
  const signal = activeAbort.signal;

  try {
    const ctx = getOrCreateAudioCtx();
    if (!ctx) throw new Error("AudioContext unavailable");
    if (ctx.state !== "running") {
      await ctx.resume().catch(() => {});
    }

    const res = await openTtsSseStream(clean, settings || {}, signal);
    if (token !== activePlayToken) return;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    let sampleRate = 24000;
    let nextStartTime = 0;
    let firedFirstAudio = false;
    let isFirstChunk = true;
    let pendingByte = null;
    let streamFinished = false;
    let scheduledCount = 0;
    let endedCount = 0;
    const collectedFloats = [];

    const checkAllFinished = () => {
      if (token !== activePlayToken) return;
      if (streamFinished && endedCount >= scheduledCount) {
        if (activeEndHandler) {
          const fn = activeEndHandler;
          activeEndHandler = null;
          fn();
        }
      }
    };

    const schedulePcmPart = (b64, mime) => {
      if (token !== activePlayToken) return;
      const rateMatch = String(mime || "").match(/rate=(\d+)/i);
      if (rateMatch) sampleRate = Number(rateMatch[1]) || 24000;

      let rawBytes = base64ToUint8(b64);
      if (pendingByte !== null) {
        const merged = new Uint8Array(1 + rawBytes.byteLength);
        merged[0] = pendingByte;
        merged.set(rawBytes, 1);
        rawBytes = merged;
        pendingByte = null;
      }

      const { floats, leftoverByte } = pcm16BytesToFloat32(rawBytes, isFirstChunk);
      isFirstChunk = false;
      pendingByte = leftoverByte;
      if (!floats.length) return;

      collectedFloats.push(floats);

      const audioBuf = ctx.createBuffer(1, floats.length, sampleRate);
      audioBuf.getChannelData(0).set(floats);

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(ctx.destination);
      activeSources.push(src);
      scheduledCount++;

      src.onended = () => {
        activeSources = activeSources.filter((s) => s !== src);
        endedCount++;
        checkAllFinished();
      };

      const now = ctx.currentTime;
      if (!firedFirstAudio) {
        firedFirstAudio = true;
        // 45ms tiny lookahead absorbs network jitter while starting instantaneously!
        nextStartTime = now + 0.045;
        onFirstAudio?.();
      } else if (nextStartTime < now + 0.01) {
        nextStartTime = now + 0.02;
      }

      src.start(nextStartTime);
      nextStartTime += audioBuf.duration;
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (token !== activePlayToken) {
        try { reader.cancel(); } catch {}
        return;
      }
      sseBuf += decoder.decode(value, { stream: true });
      const lines = sseBuf.split("\n");
      sseBuf = lines.pop() || "";

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const parsed = JSON.parse(payload);
          const parts = parsed?.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            if (part?.inlineData?.data) {
              schedulePcmPart(part.inlineData.data, part.inlineData.mimeType);
            }
          }
        } catch {}
      }
    }

    // Flush any remaining trailing SSE line
    if (sseBuf.startsWith("data:")) {
      const payload = sseBuf.slice(5).trim();
      if (payload && payload !== "[DONE]") {
        try {
          const parsed = JSON.parse(payload);
          for (const part of (parsed?.candidates?.[0]?.content?.parts || [])) {
            if (part?.inlineData?.data) {
              schedulePcmPart(part.inlineData.data, part.inlineData.mimeType);
            }
          }
        } catch {}
      }
    }

    if (token !== activePlayToken) return;

    if (scheduledCount === 0) {
      throw new Error("Stream produced 0 audio chunks");
    }

    // Cache merged PCM for 0ms instant replay
    if (collectedFloats.length > 0) {
      if (pcmCache.size >= 15) {
        pcmCache.delete(pcmCache.keys().next().value);
      }
      pcmCache.set(clean, { samples: concatFloat32(collectedFloats), sampleRate });
    }

    streamFinished = true;
    checkAllFinished();
  } catch (streamErr) {
    if (token !== activePlayToken || (streamErr && streamErr.name === "AbortError")) return;
    console.warn("Streaming TTS fallback to WAV:", streamErr);
    try {
      await fallbackPlayNonStreamWav(clean, settings || {}, token, signal, onFirstAudio, onEnd);
    } catch (wavErr) {
      if (token !== activePlayToken || (wavErr && wavErr.name === "AbortError")) return;
      console.warn("Fallback WAV TTS error:", wavErr);
      activeEndHandler = null;
      onError?.(wavErr);
    }
  }
}
