const STORAGE_KEY = 'vajra_kb_sound_volume';
const THEME_STORAGE_KEY = 'vajra_kb_sound_theme';

export type KeySoundTheme = 'water' | 'bubble' | 'click';

let audioCtx: AudioContext | null = null;
let cachedVolume: number | null = null;
let cachedTheme: KeySoundTheme | null = null;
let lastKeySoundMs = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    try {
      audioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function getKeySoundVolume(): number {
  if (cachedVolume !== null) return cachedVolume;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      cachedVolume = 0.7;
      return cachedVolume;
    }
    const n = Number(raw);
    cachedVolume = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.7;
    return cachedVolume;
  } catch {
    cachedVolume = 0.7;
    return cachedVolume;
  }
}

export function setKeySoundVolume(vol: number) {
  const clamped = Math.min(1, Math.max(0, vol));
  cachedVolume = clamped;
  try {
    localStorage.setItem(STORAGE_KEY, String(clamped));
  } catch {
    // ignore storage errors
  }
}

export function getKeySoundTheme(): KeySoundTheme {
  if (cachedTheme !== null) return cachedTheme;
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'water' || raw === 'bubble' || raw === 'click') {
      cachedTheme = raw;
      return cachedTheme;
    }
  } catch {
    // ignore
  }
  cachedTheme = 'water';
  return cachedTheme;
}

export function setKeySoundTheme(theme: KeySoundTheme) {
  cachedTheme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore
  }
}

/**
 * Pure Minnaert-resonance Water Droplet synthesizer ("bloop!"):
 * A smooth, clean sine wave sweeping UPWARD as a tiny water cavity collapses,
 * with a soft rounded attack (zero metallic harshness!) and silky liquid decay.
 */
function triggerWaterDrop(
  ctx: AudioContext,
  startTime: number,
  startFreq: number,
  endFreq: number,
  peakGain: number,
  sweepSec: number,
  decaySec: number
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(startFreq, startTime);
  osc.frequency.exponentialRampToValueAtTime(endFreq, startTime + sweepSec);

  const peak = Math.max(0.001, peakGain);
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(peak, startTime + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + decaySec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startTime);
  osc.stop(startTime + decaySec + 0.008);
}

/**
 * Zero-latency Web Audio Water-Droplet Sound Synthesizer for the Built-in POS Keyboard & Numpad.
 * Completely offline, in-memory cached volume & theme (0 localStorage I/O per tap), and burst-throttled
 * so rapid multi-thumb typing NEVER lags or drops keys on older Android phones.
 */
export function playKeySound(
  kind: 'key' | 'back' | 'enter' | 'tap' | 'success' = 'key',
  volumeOverride?: number,
  themeOverride?: KeySoundTheme
) {
  const vol = volumeOverride !== undefined ? volumeOverride : getKeySoundVolume();
  if (vol <= 0.01) return;

  // Throttle overlapping ultra-fast key clicks (<28ms apart) so AudioContext never stutters rapid bursts
  if (kind === 'key' || kind === 'back') {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - lastKeySoundMs < 28) return;
    lastKeySoundMs = nowMs;
  }

  const ctx = getAudioContext();
  if (!ctx) return;

  const theme = themeOverride || getKeySoundTheme();

  try {
    const now = ctx.currentTime;

    if (theme === 'click') {
      // Optional crisp tactile soft-click theme
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      if (kind === 'success') {
        triggerWaterDrop(ctx, now, 780, 1240, Math.min(0.4, vol * 0.4), 0.045, 0.09);
        triggerWaterDrop(ctx, now + 0.06, 980, 1580, Math.min(0.42, vol * 0.42), 0.05, 0.11);
        return;
      }
      osc.type = kind === 'back' || kind === 'tap' ? 'sine' : 'triangle';
      const f0 = kind === 'enter' ? 880 : kind === 'back' ? 600 : 1180;
      const f1 = kind === 'enter' ? 1320 : kind === 'back' ? 320 : 620;
      const dur = kind === 'enter' ? 0.055 : 0.024;
      osc.frequency.setValueAtTime(f0, now);
      osc.frequency.exponentialRampToValueAtTime(f1, now + dur * 0.7);
      const peak = Math.min(0.32, vol * 0.32);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak, now + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.005);
      return;
    }

    if (theme === 'bubble') {
      // Optional soft round pop-bubble theme
      const jitter = 0.93 + Math.random() * 0.14;
      const peak = Math.min(0.42, vol * 0.42);
      if (kind === 'success') {
        triggerWaterDrop(ctx, now, 340, 880, peak * 0.9, 0.04, 0.075);
        triggerWaterDrop(ctx, now + 0.055, 480, 1180, peak, 0.042, 0.085);
        triggerWaterDrop(ctx, now + 0.11, 640, 1520, peak, 0.045, 0.11);
      } else if (kind === 'enter') {
        triggerWaterDrop(ctx, now, 380, 960, peak * 0.9, 0.038, 0.07);
        triggerWaterDrop(ctx, now + 0.048, 540, 1340, peak, 0.042, 0.095);
      } else if (kind === 'back') {
        triggerWaterDrop(ctx, now, 280, 580, peak * 0.85, 0.036, 0.062);
      } else {
        triggerWaterDrop(ctx, now, 340 * jitter, 920 * jitter, peak * 0.88, 0.035, 0.062);
      }
      return;
    }

    // DEFAULT 'water': Classic silky Water Droplet falling into water ("bloop / plip!")
    const peak = Math.min(0.44, vol * 0.44);

    if (kind === 'success') {
      // Refreshing 3-droplet water ripple for Save / Approve / Accept
      triggerWaterDrop(ctx, now, 480, 1280, peak * 0.88, 0.048, 0.085);
      triggerWaterDrop(ctx, now + 0.062, 620, 1620, peak * 0.94, 0.05, 0.095);
      triggerWaterDrop(ctx, now + 0.125, 780, 2050, peak, 0.052, 0.13);
      return;
    }

    if (kind === 'enter') {
      // Pleasant double water droplet ("bloop-BLIP!") for ENTER / GO
      triggerWaterDrop(ctx, now, 490, 1320, peak * 0.88, 0.046, 0.08);
      triggerWaterDrop(ctx, now + 0.054, 700, 1840, peak, 0.05, 0.115);
      return;
    }

    if (kind === 'back') {
      // Soft deeper water drop ("blup") for Backspace / Clear
      triggerWaterDrop(ctx, now, 330, 820, peak * 0.86, 0.042, 0.072);
      return;
    }

    if (kind === 'tap') {
      // Gentle crisp water droplet ("blip!") for app buttons
      triggerWaterDrop(ctx, now, 580, 1520, peak * 0.82, 0.042, 0.075);
      return;
    }

    // Default 'key': Silky water droplet with subtle natural raindrop pitch variation + delicate micro-ripple
    const jitter = 0.92 + Math.random() * 0.16;
    triggerWaterDrop(ctx, now, 460 * jitter, 1360 * jitter, peak * 0.92, 0.046, 0.078);
    // Very faint second tiny ripple for authentic liquid water depth
    triggerWaterDrop(ctx, now + 0.024, 780 * jitter, 1620 * jitter, peak * 0.2, 0.032, 0.055);
  } catch {
    // ignore audio glitches
  }
}
