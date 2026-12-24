/**
 * Persistent AI Credit Balance & Date-wise Ledger for VAJRA AI Photo Studio.
 * Backed by Dual-Layer storage (localStorage + Native Android SharedPreferences)
 * so every recharge and every AI photo debit is safely retained across reboots & updates.
 *
 * Note: Google Gemini API keys do not expose an external endpoint to read Google Cloud
 * Prepay wallet balances directly, so we compute exact per-photo INR cost from Google's
 * live `usageMetadata` token counts returned on every AI call + allow 1-tap Recharge /
 * Balance Sync + direct link to official Google AI Studio Billing.
 */

const LEDGER_STORAGE_KEY = 'vajra_ai_billing_ledger_v1';

// Official Google AI Studio Billing link for NOUFAL N's My Billing Account 1
export const GOOGLE_AI_BILLING_URL =
  'https://aistudio.google.com/u/1/billing?billing=015C5B-DB883F-742491';

// Realistic average cost per 1:1 studio photo on gemini-2.5-flash-image (~$0.039 + 18% India GST ≈ ₹3.95)
export const AVG_PHOTO_COST_INR = 3.95;
const USD_TO_INR_WITH_GST = 86 * 1.18; // ~₹101.48 effective per $1 incl. 18% GST

export interface AILedgerEntry {
  id: string;
  dateIso: string;
  kind: 'recharge' | 'photo' | 'sync';
  label: string;
  detail?: string;
  creditInr: number;
  debitInr: number;
  balanceAfter: number;
}

interface NativePrefsBridge {
  getPref?: (key: string) => string | null | undefined;
  setPref?: (key: string, value: string) => void;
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

function readRawLedger(): string | null {
  try {
    const fromLocal = localStorage.getItem(LEDGER_STORAGE_KEY);
    if (fromLocal) return fromLocal;
  } catch {
    // ignore
  }
  try {
    const fromNative = getNativeBridge()?.getPref?.(LEDGER_STORAGE_KEY);
    if (typeof fromNative === 'string' && fromNative) {
      try {
        localStorage.setItem(LEDGER_STORAGE_KEY, fromNative);
      } catch {
        // ignore
      }
      return fromNative;
    }
  } catch {
    // ignore
  }
  return null;
}

function saveLedgerEntries(entries: AILedgerEntry[]): void {
  const json = JSON.stringify(entries.slice(0, 300));
  try {
    localStorage.setItem(LEDGER_STORAGE_KEY, json);
  } catch {
    // ignore
  }
  try {
    getNativeBridge()?.setPref?.(LEDGER_STORAGE_KEY, json);
  } catch {
    // ignore
  }
}

/**
 * Recompute running `balanceAfter` from oldest to newest and return newest-first list.
 */
function recomputeBalances(entriesNewestFirst: AILedgerEntry[]): AILedgerEntry[] {
  const chronological = [...entriesNewestFirst].reverse();
  let running = 0;
  const updated = chronological.map((e) => {
    running = Number((running + (Number(e.creditInr) || 0) - (Number(e.debitInr) || 0)).toFixed(2));
    return { ...e, balanceAfter: running };
  });
  return updated.reverse();
}

export function loadAILedger(): AILedgerEntry[] {
  const raw = readRawLedger();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as AILedgerEntry[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return recomputeBalances(parsed);
      }
    } catch {
      // fall through to seed
    }
  }

  // Seed with user's initial ₹1,000 Google Cloud Prepay credit added on 22 Dec 2026
  const initial: AILedgerEntry[] = [
    {
      id: 'seed-initial-1000',
      dateIso: '2026-12-22T17:48:00.000Z',
      kind: 'recharge',
      label: 'Prepay Credits Added (GPay)',
      detail: 'My Billing Account 1 • Tier 1 Activated',
      creditInr: 1000,
      debitInr: 0,
      balanceAfter: 1000,
    },
  ];
  saveLedgerEntries(initial);
  return initial;
}

export function estimatePhotoCostInr(
  model: string,
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number } | null
): number {
  const m = (model || '').toLowerCase();
  // gemini-3-pro-image-preview costs higher (~$0.134/image ≈ ₹13.60), flash-image is ~$0.039/image (≈ ₹3.95)
  const isPro = m.includes('pro-image');
  if (usageMetadata && Number(usageMetadata.candidatesTokenCount || 0) > 0) {
    const inTok = Number(usageMetadata.promptTokenCount || 0);
    const outTok = Number(usageMetadata.candidatesTokenCount || 0);
    const inputRatePerM = isPro ? 2.0 : 0.3;
    const outputRatePerM = isPro ? 120.0 : 30.0;
    const usd = (inTok / 1_000_000) * inputRatePerM + (outTok / 1_000_000) * outputRatePerM;
    const inr = Number((usd * USD_TO_INR_WITH_GST).toFixed(2));
    if (inr >= 0.5 && inr <= 50) return inr;
  }
  return isPro ? 13.6 : AVG_PHOTO_COST_INR;
}

export function recordAIPhotoDebit(params: {
  itemCode?: string;
  itemName?: string;
  model: string;
  costInr: number;
}): AILedgerEntry[] {
  const current = loadAILedger();
  const cost = Math.max(0.5, Number(params.costInr.toFixed(2)));
  const entry: AILedgerEntry = {
    id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    dateIso: new Date().toISOString(),
    kind: 'photo',
    label: params.itemCode ? `AI Photo • ${params.itemCode}` : 'AI Studio Photo',
    detail: [params.itemName ? params.itemName.slice(0, 32) : '', params.model].filter(Boolean).join(' • '),
    creditInr: 0,
    debitInr: cost,
    balanceAfter: 0,
  };
  const next = recomputeBalances([entry, ...current]);
  saveLedgerEntries(next);
  return next;
}

export function recordAIRecharge(params: {
  amountInr: number;
  isAuto?: boolean;
  note?: string;
  dateIso?: string;
}): AILedgerEntry[] {
  const amt = Number(Number(params.amountInr).toFixed(2));
  if (!Number.isFinite(amt) || amt <= 0) return loadAILedger();
  const current = loadAILedger();
  const entry: AILedgerEntry = {
    id: `rch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    dateIso: params.dateIso || new Date().toISOString(),
    kind: 'recharge',
    label: params.isAuto ? 'Auto-Recharge (Google Cloud)' : 'Manual Prepay Recharge',
    detail: params.note?.trim() || 'My Billing Account 1 • UPI/GPay',
    creditInr: amt,
    debitInr: 0,
    balanceAfter: 0,
  };
  const next = recomputeBalances([entry, ...current]);
  saveLedgerEntries(next);
  return next;
}

export function syncExactAIBalance(actualBalanceInr: number): AILedgerEntry[] {
  const target = Number(Number(actualBalanceInr).toFixed(2));
  if (!Number.isFinite(target) || target < 0) return loadAILedger();
  const current = loadAILedger();
  const curBal = current[0]?.balanceAfter ?? 0;
  const diff = Number((target - curBal).toFixed(2));
  if (Math.abs(diff) < 0.01) return current;
  const entry: AILedgerEntry = {
    id: `sync-${Date.now()}`,
    dateIso: new Date().toISOString(),
    kind: 'sync',
    label: 'Balance Synced with Google Cloud',
    detail: `Adjusted ${diff > 0 ? '+' : ''}₹${diff.toFixed(2)}`,
    creditInr: diff > 0 ? diff : 0,
    debitInr: diff < 0 ? Math.abs(diff) : 0,
    balanceAfter: target,
  };
  const next = recomputeBalances([entry, ...current]);
  saveLedgerEntries(next);
  return next;
}

export function summarizeAILedger(entries: AILedgerEntry[]) {
  const todayStr = new Date().toISOString().slice(0, 10);
  let totalRecharged = 0;
  let totalSpent = 0;
  let todaySpent = 0;
  let todayPhotos = 0;
  let totalPhotos = 0;

  for (const e of entries) {
    if (e.kind === 'recharge') totalRecharged += Number(e.creditInr || 0);
    if (e.kind === 'photo') {
      totalSpent += Number(e.debitInr || 0);
      totalPhotos += 1;
      if (e.dateIso.slice(0, 10) === todayStr) {
        todaySpent += Number(e.debitInr || 0);
        todayPhotos += 1;
      }
    }
  }

  const balance = entries[0]?.balanceAfter ?? 0;
  const estPhotosLeft = Math.max(0, Math.floor(balance / AVG_PHOTO_COST_INR));
  return {
    balance: Number(balance.toFixed(2)),
    totalRecharged: Number(totalRecharged.toFixed(2)),
    totalSpent: Number(totalSpent.toFixed(2)),
    todaySpent: Number(todaySpent.toFixed(2)),
    todayPhotos,
    totalPhotos,
    estPhotosLeft,
  };
}
