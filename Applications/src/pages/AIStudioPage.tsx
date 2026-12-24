import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Upload,
  Sparkles,
  CheckCircle2,
  Search,
  RefreshCw,
  ArrowRight,
  SlidersHorizontal,
  Image as ImageIcon,
  Wand2,
  Loader2,
  X,
  ExternalLink,
  Zap,
  Wallet,
  Plus,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Trash2,
  Tag,
  Check,
} from 'lucide-react';
import {
  CLOUDINARY_CLOUD_NAME,
  CLOUDINARY_FOLDER,
  CLOUDINARY_UPLOAD_PRESET,
  sb,
} from '../lib/supabase';
import { useToast } from '../components/Toast';
import { StockItemFull } from '../lib/types';
import { formatDateTime, formatINR, LoadProgress, optimizeCloudinaryUrl } from '../lib/format';
import {
  loadStockFullWithProgress,
  updateCachedProductCategory,
  updateCachedProductImage,
} from '../lib/catalogCache';
import {
  addSavedCustomCategory,
  loadSavedCustomCategories,
} from '../lib/categoryStore';
import { LoadingProgressBar } from '../components/LoadingProgressBar';
import { playKeySound } from '../lib/keySound';
import {
  AILedgerEntry,
  AVG_PHOTO_COST_INR,
  estimatePhotoCostInr,
  GOOGLE_AI_BILLING_URL,
  loadAILedger,
  recordAIPhotoDebit,
  recordAIRecharge,
  summarizeAILedger,
  syncExactAIBalance,
} from '../lib/aiBillingLedger';

type StudioPreset = 'auto_smart' | 'pure_white' | 'luxury_interior' | 'studio_pedestal' | 'glow_showcase';

const PRESETS: { id: StudioPreset; label: string; desc: string; badge: string }[] = [
  { id: 'auto_smart', label: 'Auto Smart', desc: 'AI picks ideal backdrop', badge: 'Best' },
  { id: 'pure_white', label: 'Pure White', desc: 'Clean Amazon studio', badge: 'Catalog' },
  { id: 'luxury_interior', label: 'Showroom', desc: 'Modern designer room', badge: 'Interior' },
  { id: 'studio_pedestal', label: 'Marble Studio', desc: 'Minimal stone plinth', badge: 'Luxury' },
  { id: 'glow_showcase', label: 'Warm Glow', desc: 'Illuminated lighting', badge: 'Lights' },
];

// Netlify Function AI Studio proxy verified via Neon Auth JWKS
const AI_STUDIO_PROXY_URL = '/api/ai-studio-edit';

const PRESET_PROMPT_DIRECTIONS: Record<StudioPreset, string> = {
  auto_smart:
    'First carefully identify what EXACT type of product is in the photo (using both the visual image and the product name/category), then choose the single most natural, attractive, realistic commercial e-commerce presentation for THAT exact item: ' +
    '1) LIGHTING FIXTURES (chandeliers, hanging/pendant lights, fancy ceiling/wall/mirror/gate lights, lamps, spotlights): keep them genuinely illuminated with a realistic warm-white or soft architectural glow, properly mounted on a luxury minimalist ceiling or upscale neutral interior wall. ' +
    '2) SHOWPIECES & HOME DECOR (figurines, statues, vases, table/showcase decor, wall clocks): place cleanly on a minimalist matte wooden/stone console, designer showcase shelf, or neutral plaster wall under soft natural daylight — ZERO fake LED strips or artificial light beams under them. ' +
    '3) ARTIFICIAL PLANTS & PLANTERS: place in a bright, airy contemporary living-room corner, designer shelf, or minimalist console under fresh natural window daylight. ' +
    '4) SWITCHES & SOCKETS: mount flush and clean on a crisp modern matte designer wall with soft side lighting. ' +
    '5) TAPS, FAUCETS & SANITARYWARE (washbasins, closets, showers, bath fittings): display naturally installed on a clean luxury stone vanity or modern upscale bathroom interior. ' +
    '6) METAL BOXES, WIRES, CABLES, MCBs, PVC PIPES & PLUMBING FITTINGS: display the FULL product cleanly centered on a pristine bright commercial white/soft-grey studio sweep with sharp edges and a soft natural contact shadow so every technical detail is crystal clear. ' +
    '7) INTERLOCK TILES / PAVING BLOCKS: present realistically arranged on a neat, clean modern architectural outdoor courtyard/patio surface under crisp daylight.',
  pure_white:
    'Place the exact product cleanly centered on a pure seamless #FFFFFF white e-commerce studio sweep background with a soft natural contact shadow, crisp balanced daylight studio lighting, and 1:1 square catalog framing.',
  luxury_interior:
    'Place the exact product naturally installed or displayed in a high-end modern luxury architectural interior showroom matching its real-world use, with warm neutral tones, subtle soft bokeh background, and natural editorial lighting.',
  studio_pedestal:
    'Present the exact product on a clean minimalist matte light-stone travertine architectural pedestal against a soft warm-grey studio backdrop with gentle directional natural daylight.',
  glow_showcase:
    'ONLY if the product itself is an actual lighting fixture/lamp, present it illuminated with a realistic warm-white glow (3000K-3500K) in a contemporary interior. If it is NOT a light (e.g. showpiece, plant, switch, tap, cable), present it under soft warm natural room light without adding LEDs to the product.',
};

function buildStudioEditPrompt(
  item: StockItemFull | null | undefined,
  preset: StudioPreset,
  customPrompt: string,
  categoryOverride?: string
): string {
  const effectiveCategory = (categoryOverride || item?.category || '').trim();
  const itemMeta = [
    item?.item_name ? `Product Name: ${item.item_name}` : '',
    effectiveCategory ? `Product Category: ${effectiveCategory}` : '',
    item?.brand ? `Brand: ${item.brand}` : '',
    item?.department && item.department !== 'ALL' ? `Department: ${item.department}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  return [
    'Commercial e-commerce product photography retouch.',
    itemMeta ? `Context: ${itemMeta}.` : '',
    'CRITICAL RULES: Keep the EXACT physical product from the input photo 100% unchanged in shape, proportions, colour, finish, part count, and markings. Never redesign or hallucinate a different product.',
    'SMART LIGHTING RULE: If the product IS a real light/lamp/chandelier, illuminate it naturally and realistically. If the product is NOT a light (such as a showpiece, decorative statue, artificial plant, wall clock, metal box, switch, wire, cable, pipe, tap, sanitary item, or interlock), NEVER add fake glowing LEDs, light beams, or under-lighting to it — photograph it purely as a realistic solid object under clean natural daylight.',
    'Remove all unwanted background clutter: hands, fingers, shop shelves, price tags, stickers, boxes, messy wires, ugly floors, and flash glare. Produce a crisp square 1:1 website hero photo with zero added text or watermarks.',
    `SCENE & BACKDROP: ${PRESET_PROMPT_DIRECTIONS[preset]}`,
    customPrompt.trim() ? `EXTRA USER DIRECTION: ${customPrompt.trim()}` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

async function compressImageFile(file: File | Blob, maxSize = 1280, quality = 0.86): Promise<{ dataUrl: string; base64: string; mimeType: string; blob: Blob }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxSize || height > maxSize) {
        if (width >= height) {
          height = Math.round((height * maxSize) / width);
          width = maxSize;
        } else {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('Canvas unavailable'));
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const base64 = dataUrl.split(',')[1] || '';
      canvas.toBlob(
        (blob) => {
          if (!blob) return reject(new Error('Compression failed'));
          resolve({ dataUrl, base64, mimeType: 'image/jpeg', blob });
        },
        'image/jpeg',
        quality
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read image file'));
    };
    img.src = url;
  });
}

async function base64ToJpegBlob(base64: string, mimeType: string, maxSize = 1400, quality = 0.88): Promise<Blob> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const rawBlob = new Blob([bytes], { type: mimeType || 'image/png' });
  const compressed = await compressImageFile(rawBlob, maxSize, quality);
  return compressed.blob;
}

/**
 * Instant 100% Free On-Device Studio Photo Enhancer (fallback when Gemini Free Tier image quota = 0).
 * Produces a crisp 1:1 square catalog photo with balanced exposure, clarity, contrast, and preset studio framing.
 */
async function applyLocalStudioPolish(
  sourceBlob: Blob,
  preset: StudioPreset
): Promise<{ dataUrl: string; base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(sourceBlob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const size = 1200;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('Canvas unavailable'));

      // Preset-matched studio backdrop sweep
      if (preset === 'pure_white') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, size, size);
      } else if (preset === 'luxury_interior') {
        const g = ctx.createLinearGradient(0, 0, 0, size);
        g.addColorStop(0, '#f4f1ea');
        g.addColorStop(1, '#e4ddd2');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
      } else if (preset === 'studio_pedestal') {
        const g = ctx.createRadialGradient(size * 0.5, size * 0.42, size * 0.08, size * 0.5, size * 0.5, size * 0.72);
        g.addColorStop(0, '#faf9f6');
        g.addColorStop(1, '#e2e0da');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
      } else if (preset === 'glow_showcase') {
        const g = ctx.createRadialGradient(size * 0.5, size * 0.45, size * 0.06, size * 0.5, size * 0.5, size * 0.75);
        g.addColorStop(0, '#fff9eb');
        g.addColorStop(1, '#ede3cf');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
      } else {
        const g = ctx.createRadialGradient(size * 0.5, size * 0.45, size * 0.1, size * 0.5, size * 0.5, size * 0.75);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(1, '#f1f5f9');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
      }

      // Smart center-weighted square crop (keeps product prominent while removing outer edge clutter)
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      const minSide = Math.min(iw, ih);
      const sx = Math.round((iw - minSide) / 2);
      const sy = Math.round((ih - minSide) / 2);
      const pad = preset === 'pure_white' ? 48 : 36;
      const drawSize = size - pad * 2;

      // Soft studio card shadow & rounded framing
      ctx.save();
      ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
      ctx.shadowBlur = 28;
      ctx.shadowOffsetY = 10;
      const r = 24;
      ctx.beginPath();
      ctx.moveTo(pad + r, pad);
      ctx.lineTo(pad + drawSize - r, pad);
      ctx.quadraticCurveTo(pad + drawSize, pad, pad + drawSize, pad + r);
      ctx.lineTo(pad + drawSize, pad + drawSize - r);
      ctx.quadraticCurveTo(pad + drawSize, pad + drawSize, pad + drawSize - r, pad + drawSize);
      ctx.lineTo(pad + r, pad + drawSize);
      ctx.quadraticCurveTo(pad, pad + drawSize, pad, pad + drawSize - r);
      ctx.lineTo(pad, pad + r);
      ctx.quadraticCurveTo(pad, pad, pad + r, pad);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();

      // Clip & draw color/clarity-enhanced product photo
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pad + r, pad);
      ctx.lineTo(pad + drawSize - r, pad);
      ctx.quadraticCurveTo(pad + drawSize, pad, pad + drawSize, pad + r);
      ctx.lineTo(pad + drawSize, pad + drawSize - r);
      ctx.quadraticCurveTo(pad + drawSize, pad + drawSize, pad + drawSize - r, pad + drawSize);
      ctx.lineTo(pad + r, pad + drawSize);
      ctx.quadraticCurveTo(pad, pad + drawSize, pad, pad + drawSize - r);
      ctx.lineTo(pad, pad + r);
      ctx.quadraticCurveTo(pad, pad, pad + r, pad);
      ctx.closePath();
      ctx.clip();

      if (preset === 'glow_showcase') {
        ctx.filter = 'brightness(1.07) contrast(1.10) saturate(1.16) sepia(0.06)';
      } else if (preset === 'pure_white') {
        ctx.filter = 'brightness(1.08) contrast(1.09) saturate(1.08)';
      } else {
        ctx.filter = 'brightness(1.05) contrast(1.08) saturate(1.11)';
      }
      ctx.drawImage(img, sx, sy, minSide, minSide, pad, pad, drawSize, drawSize);
      ctx.filter = 'none';
      ctx.restore();

      const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      const base64 = dataUrl.split(',')[1] || '';
      resolve({ dataUrl, base64, mimeType: 'image/jpeg' });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not polish image'));
    };
    img.src = url;
  });
}

export const AIStudioPage: React.FC = () => {
  const { toast } = useToast();

  // Product catalog state
  const [products, setProducts] = useState<StockItemFull[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogProgress, setCatalogProgress] = useState<LoadProgress>({
    label: 'Loading Product Catalog...',
    loaded: 0,
    total: null,
    remaining: null,
    percent: 5,
  });
  const [showLiveList, setShowLiveList] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedItem, setSelectedItem] = useState<StockItemFull | null>(null);
  const [showPicker, setShowPicker] = useState(true);

  // Photo & AI Studio state
  const [originalDataUrl, setOriginalDataUrl] = useState<string>('');
  const [originalBase64, setOriginalBase64] = useState<string>('');
  const [originalBlob, setOriginalBlob] = useState<Blob | null>(null);
  const [aiDataUrl, setAiDataUrl] = useState<string>('');
  const [aiBase64, setAiBase64] = useState<string>('');
  const [aiMimeType, setAiMimeType] = useState<string>('image/png');
  const [aiModelUsed, setAiModelUsed] = useState<string>('');
  const [aiQuotaNotice, setAiQuotaNotice] = useState<string>('');

  const [preset, setPreset] = useState<StudioPreset>('auto_smart');
  const [customPrompt, setCustomPrompt] = useState('');
  const [autoEnhanceOnCapture, setAutoEnhanceOnCapture] = useState(true);
  const [useAiForUpload, setUseAiForUpload] = useState(true);
  const [comparePos, setComparePos] = useState(50);

  const [enhancing, setEnhancing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [lastPublishedUrl, setLastPublishedUrl] = useState('');
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<StockItemFull | null>(null);
  const [deletingPhotoCode, setDeletingPhotoCode] = useState<string | null>(null);

  // Smart Product Category state (type new OR pick from auto-saved dropdown!)
  const [categoryInput, setCategoryInput] = useState('');
  const [savedCustomCategories, setSavedCustomCategories] = useState<string[]>(() => loadSavedCustomCategories());
  const [showCatDrop, setShowCatDrop] = useState(false);
  const [savingCategory, setSavingCategory] = useState(false);

  // AI Credit Wallet & Date-wise Ledger state
  const [ledger, setLedger] = useState<AILedgerEntry[]>(() => loadAILedger());
  const [showLedger, setShowLedger] = useState(false);
  const [showRechargeForm, setShowRechargeForm] = useState(false);
  const [showSyncForm, setShowSyncForm] = useState(false);
  const [rechargeAmt, setRechargeAmt] = useState('1000');
  const [rechargeIsAuto, setRechargeIsAuto] = useState(false);
  const [rechargeDate, setRechargeDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [syncAmt, setSyncAmt] = useState('');
  const ledgerStats = useMemo(() => summarizeAILedger(ledger), [ledger]);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      setLoadingCatalog(true);
      setCatalogProgress({ label: 'Loading Product Catalog...', loaded: 0, total: null, remaining: null, percent: 5 });
      try {
        const merged = await loadStockFullWithProgress(forceRefresh, (p) => setCatalogProgress(p));
        const sorted = [...merged].sort(
          (a, b) => Number(b.balance || 0) - Number(a.balance || 0) || a.item_name.localeCompare(b.item_name)
        );
        setProducts(sorted);
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to load products', 'error');
      } finally {
        setLoadingCatalog(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    loadCatalog(false);
  }, [loadCatalog]);

  const counts = useMemo(() => {
    let missing = 0;
    let has = 0;
    products.forEach((p) => {
      if (p.product_image_url && p.product_image_url.trim()) has++;
      else missing++;
    });
    return { missing, has, total: products.length };
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);
    if (!tokens.length && !showLiveList) return [];
    return products.filter((p) => {
      const hasImg = Boolean(p.product_image_url && p.product_image_url.trim());
      if (!tokens.length && showLiveList && !hasImg) return false;
      if (!tokens.length) return true;
      const hay = `${p.item_code} ${p.item_name} ${p.barcode || ''} ${p.brand || ''} ${p.department || ''}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [products, showLiveList, query]);

  const clearPhotoState = () => {
    setOriginalDataUrl('');
    setOriginalBase64('');
    setOriginalBlob(null);
    setAiDataUrl('');
    setAiBase64('');
    setAiModelUsed('');
    setAiQuotaNotice('');
    setLastPublishedUrl('');
    setComparePos(50);
  };

  // Merge every saved category from Supabase stock_items + locally created categories into one live sorted dropdown!
  const allCategories = useMemo(() => {
    const set = new Set<string>(savedCustomCategories);
    for (let i = 0; i < products.length; i++) {
      const c = (products[i].category || '').trim().toUpperCase();
      if (c) set.add(c);
    }
    return Array.from(set).sort();
  }, [products, savedCustomCategories]);

  const filteredCategories = useMemo(() => {
    const q = categoryInput.trim().toUpperCase();
    if (!q) return allCategories;
    return allCategories.filter((c) => c.includes(q));
  }, [allCategories, categoryInput]);

  const rememberCategoryLocally = useCallback((cat: string) => {
    const next = addSavedCustomCategory(cat);
    setSavedCustomCategories(next);
  }, []);

  const selectProduct = (item: StockItemFull) => {
    setSelectedItem(item);
    setCategoryInput((item.category || '').trim().toUpperCase());
    setShowCatDrop(false);
    setShowPicker(false);
    clearPhotoState();
  };

  const handleSaveCategoryOnly = async () => {
    if (!selectedItem) return;
    const cleanCat = categoryInput.trim().toUpperCase();
    setSavingCategory(true);
    try {
      const { error: dbErr } = await sb
        .from('stock_items')
        .update({ category: cleanCat || null })
        .eq('item_code', selectedItem.item_code);
      if (dbErr) throw dbErr;

      if (cleanCat) rememberCategoryLocally(cleanCat);
      updateCachedProductCategory(selectedItem.item_code, cleanCat || null);
      setProducts((prev) =>
        prev.map((p) => (p.item_code === selectedItem.item_code ? { ...p, category: cleanCat || null } : p))
      );
      setSelectedItem((prev) => (prev ? { ...prev, category: cleanCat || null } : prev));
      setShowCatDrop(false);
      playKeySound('success');
      toast(cleanCat ? `Category saved: ${cleanCat}` : 'Category cleared.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save category', 'error');
    } finally {
      setSavingCategory(false);
    }
  };

  const runAIEnhance = useCallback(
    async (
      base64Override?: string,
      itemOverride?: StockItemFull | null,
      presetOverride?: StudioPreset,
      blobOverride?: Blob | null
    ) => {
      const imgB64 = base64Override || originalBase64;
      const srcBlob = blobOverride ?? originalBlob;
      const item = itemOverride ?? selectedItem;
      const activePreset = presetOverride || preset;
      if (!imgB64) {
        toast('Take or pick a product photo first.', 'error');
        return;
      }

      setEnhancing(true);
      setLastPublishedUrl('');
      setAiQuotaNotice('');
      try {
        const { data: sessionData } = await sb.auth.getSession();
        const accessToken = sessionData?.session?.access_token;
        if (!accessToken) throw new Error('Please sign in again to use AI Studio.');

        const fullPrompt = buildStudioEditPrompt(item, activePreset, customPrompt, categoryInput);
        const bodyJson = JSON.stringify({
          action: 'photo-studio',
          itemCode: item?.item_code || 'PRODUCT',
          prompt: fullPrompt,
          imageBase64: imgB64,
          mimeType: 'image/jpeg',
        });

        let payload: {
          imageBase64?: string;
          mimeType?: string;
          model?: string;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number } | null;
          error?: string;
        } = {};
        let lastErr = '';
        let isQuotaOrModelUnavailable = false;
        const maxAttempts = 2;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            const controller = new AbortController();
            const timer = window.setTimeout(() => controller.abort(), 65000);
            const res = await fetch(AI_STUDIO_PROXY_URL, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${accessToken}`,
              },
              body: bodyJson,
              signal: controller.signal,
            });
            window.clearTimeout(timer);

            const text = await res.text();
            try {
              payload = text ? JSON.parse(text) : {};
            } catch {
              payload = {};
            }

            if (res.ok && payload.imageBase64) {
              break;
            }

            const errText = String(payload?.error || `AI Studio error (${res.status})`);
            lastErr = errText;

            // Detect Gemini Free-Tier image quota = 0 OR retired preview 404 fallback on Render server
            if (
              res.status === 429 ||
              res.status === 404 ||
              /gemini\s*(404|429)|not found|quota|limit:\s*0|resource_exhausted/i.test(errText)
            ) {
              isQuotaOrModelUnavailable = true;
              break;
            }

            // Retry ONLY on cold-start 502/503/504
            const retryable = [502, 503, 504].includes(res.status);
            if (retryable && attempt < maxAttempts) {
              toast('Waking up AI server, retrying...', 'info');
              await new Promise((r) => setTimeout(r, 3000));
              continue;
            }
            break;
          } catch (fetchErr) {
            const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
            const isNetOrAbort =
              fetchErr instanceof TypeError ||
              /failed to fetch|network|abort|load failed/i.test(msg);
            lastErr = isNetOrAbort
              ? 'AI server is unreachable right now.'
              : msg;
            if (isNetOrAbort && attempt < maxAttempts) {
              await new Promise((r) => setTimeout(r, 2500));
              continue;
            }
            isQuotaOrModelUnavailable = isNetOrAbort;
            break;
          }
        }

        if (payload?.imageBase64) {
          const outMime = payload.mimeType || 'image/png';
          const usedModel = payload.model || 'gemini-2.5-flash-image';
          setAiBase64(payload.imageBase64);
          setAiMimeType(outMime);
          setAiDataUrl(`data:${outMime};base64,${payload.imageBase64}`);
          setAiModelUsed(usedModel);
          setUseAiForUpload(true);
          setComparePos(50);

          // Automatically log exact AI photo cost to the Credit Balance Ledger!
          const costInr = estimatePhotoCostInr(usedModel, payload.usageMetadata);
          const nextLedger = recordAIPhotoDebit({
            itemCode: item?.item_code,
            itemName: item?.item_name,
            model: usedModel,
            costInr,
          });
          setLedger(nextLedger);

          playKeySound('success');
          toast(`AI Studio photo ready! (-₹${costInr.toFixed(2)})`, 'success');
          return;
        }

        // Seamless Free Fallback: apply Instant On-Device Pro Studio Polish so user can publish immediately!
        if (isQuotaOrModelUnavailable && srcBlob) {
          const polished = await applyLocalStudioPolish(srcBlob, activePreset);
          setAiBase64(polished.base64);
          setAiMimeType(polished.mimeType);
          setAiDataUrl(polished.dataUrl);
          setAiModelUsed('Instant Studio Polish (Free)');
          setUseAiForUpload(true);
          setComparePos(50);
          setAiQuotaNotice(
            'Google Gemini Free Tier image generation quota is currently 0 (enable Pay-As-You-Go billing on your Gemini API key in Google AI Studio for AI background replacement). Instant 1:1 Studio Polish has been applied — ready to Upload & Publish!'
          );
          playKeySound('success');
          toast('Instant Studio Polish ready! Tap Upload & Publish.', 'info');
          return;
        }

        throw new Error(lastErr || 'AI Studio could not process this photo. You can still Upload Original directly.');
      } catch (err) {
        toast(err instanceof Error ? err.message : 'AI enhancement failed', 'error');
      } finally {
        setEnhancing(false);
      }
    },
    [originalBase64, originalBlob, selectedItem, preset, customPrompt, categoryInput, toast]
  );

  const handleFilePicked = async (file?: File | null) => {
    if (!file) return;
    try {
      const compressed = await compressImageFile(file, 1024, 0.84);
      setOriginalDataUrl(compressed.dataUrl);
      setOriginalBase64(compressed.base64);
      setOriginalBlob(compressed.blob);
      setAiDataUrl('');
      setAiBase64('');
      setAiModelUsed('');
      setAiQuotaNotice('');
      setLastPublishedUrl('');

      if (autoEnhanceOnCapture) {
        await runAIEnhance(compressed.base64, selectedItem, preset, compressed.blob);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not process image', 'error');
    }
  };

  const handleUploadAndPublish = async () => {
    if (!selectedItem) {
      toast('Select a product first.', 'error');
      return;
    }
    const willUseAi = useAiForUpload && !!aiBase64;
    if (!willUseAi && !originalBlob) {
      toast('Capture or choose an image first.', 'error');
      return;
    }

    setUploading(true);
    try {
      const uploadBlob = willUseAi
        ? await base64ToJpegBlob(aiBase64, aiMimeType, 1400, 0.88)
        : originalBlob!;

      const safeCode = (selectedItem.item_code || 'product').replace(/[^a-zA-Z0-9_-]/g, '_');
      const publicId = `${safeCode}_${Date.now()}`;

      const form = new FormData();
      form.append('file', new File([uploadBlob], `${publicId}.jpg`, { type: 'image/jpeg' }));
      form.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
      form.append('folder', CLOUDINARY_FOLDER);
      form.append('public_id', publicId);

      const cloudRes = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`, {
        method: 'POST',
        body: form,
      });
      const cloudJson = await cloudRes.json();
      if (!cloudRes.ok || !cloudJson?.secure_url) {
        throw new Error(cloudJson?.error?.message || 'Cloudinary upload failed');
      }

      const secureUrl: string = cloudJson.secure_url;
      const nowIso = new Date().toISOString();
      const cleanCat = categoryInput.trim().toUpperCase();

      const updatePayload: Record<string, unknown> = {
        product_image_url: secureUrl,
        product_image_alt: selectedItem.item_name || selectedItem.item_code,
        product_image_updated_at: nowIso,
      };
      if (cleanCat) {
        updatePayload.category = cleanCat;
      }

      const { error: dbErr } = await sb
        .from('stock_items')
        .update(updatePayload)
        .eq('item_code', selectedItem.item_code);

      if (dbErr) throw dbErr;

      if (cleanCat) rememberCategoryLocally(cleanCat);

      // Update local & shared cache immediately so UI feels instant
      updateCachedProductImage(
        selectedItem.item_code,
        secureUrl,
        nowIso,
        cleanCat ? cleanCat : selectedItem.category
      );
      setProducts((prev) =>
        prev.map((p) =>
          p.item_code === selectedItem.item_code
            ? {
                ...p,
                product_image_url: secureUrl,
                product_image_updated_at: nowIso,
                ...(cleanCat ? { category: cleanCat } : {}),
              }
            : p
        )
      );
      setSelectedItem((prev) =>
        prev
          ? { ...prev, product_image_url: secureUrl, ...(cleanCat ? { category: cleanCat } : {}) }
          : prev
      );
      setLastPublishedUrl(secureUrl);
      playKeySound('success');
      toast(
        cleanCat
          ? `Published ${selectedItem.item_code} under ${cleanCat}!`
          : `Published to Website for ${selectedItem.item_code}!`,
        'success'
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleRemovePhotoOnly = async (item: StockItemFull) => {
    setDeletingPhotoCode(item.item_code);
    try {
      const { error: dbErr } = await sb
        .from('stock_items')
        .update({
          product_image_url: null,
          product_image_alt: null,
          product_image_updated_at: null,
        })
        .eq('item_code', item.item_code);

      if (dbErr) throw dbErr;

      updateCachedProductImage(item.item_code, null, null);
      setProducts((prev) =>
        prev.map((p) =>
          p.item_code === item.item_code
            ? { ...p, product_image_url: null, product_image_alt: null, product_image_updated_at: null }
            : p
        )
      );
      setSelectedItem((prev) =>
        prev && prev.item_code === item.item_code
          ? { ...prev, product_image_url: null, product_image_alt: null, product_image_updated_at: null }
          : prev
      );
      if (selectedItem?.item_code === item.item_code) {
        setLastPublishedUrl('');
      }
      setConfirmDeleteItem(null);
      playKeySound('back');
      toast(`Photo deleted for ${item.item_code} (stock item kept safe!)`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete photo', 'error');
    } finally {
      setDeletingPhotoCode(null);
    }
  };

  const jumpToNextMissing = () => {
    const next = products.find(
      (p) => (!p.product_image_url || !p.product_image_url.trim()) && p.item_code !== selectedItem?.item_code
    );
    if (next) {
      selectProduct(next);
      toast(`Next item: ${next.item_name}`, 'info');
    } else {
      toast('All products already have photos!', 'success');
      setShowPicker(true);
    }
  };

  return (
    <div className="space-y-4 animate-in">
      {/* Studio Hero Strip */}
      <div className="rounded-3xl bg-gradient-to-r from-violet-950 via-indigo-950 to-slate-950 text-white p-4 shadow-lg flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-violet-500 to-sky-400 flex items-center justify-center shrink-0 shadow-md">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-black tracking-tight">AI Product Photo Studio</h2>
            <p className="text-[11px] text-indigo-200 truncate">
              Paid Tier 1 • Snap photo → AI studio backdrop → 1-tap publish
            </p>
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-xs font-black text-emerald-300">{counts.has} Live</div>
        </div>
      </div>

      {/* Live AI Credit Wallet & Date-wise Passbook Ledger */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        <button
          type="button"
          onClick={() => setShowLedger((v) => !v)}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                ledgerStats.balance <= 50
                  ? 'bg-rose-100 text-rose-600'
                  : ledgerStats.balance <= 200
                  ? 'bg-amber-100 text-amber-700'
                  : 'bg-emerald-100 text-emerald-700'
              }`}
            >
              <Wallet className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-black text-slate-900">
                  AI Balance: {formatINR(ledgerStats.balance)}
                </span>
                <span className="px-1.5 py-0.5 rounded-full bg-violet-100 text-violet-800 text-[10px] font-black">
                  ~{ledgerStats.estPhotosLeft} photos left
                </span>
              </div>
              <div className="text-[10px] text-slate-500 font-semibold">
                Today: {formatINR(ledgerStats.todaySpent)} ({ledgerStats.todayPhotos} photos) • ~₹{AVG_PHOTO_COST_INR.toFixed(2)}/photo
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-[10px] font-extrabold text-slate-700">
              Ledger
            </span>
            {showLedger ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
          </div>
        </button>

        {showLedger && (
          <div className="px-3.5 pb-3.5 pt-2.5 border-t border-slate-100 space-y-3 animate-in">
            {/* Low Balance Alert */}
            {ledgerStats.balance <= 150 && (
              <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 flex items-center gap-2 text-[11px] font-bold text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Low AI balance ({formatINR(ledgerStats.balance)}) — ~{ledgerStats.estPhotosLeft} photos remaining before next ₹1,000 recharge.
                </span>
              </div>
            )}

            {/* 4 Summary Tiles */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-100">
                <div className="text-[10px] font-bold text-emerald-700 uppercase">Remaining</div>
                <div className="text-sm font-black text-emerald-950">{formatINR(ledgerStats.balance)}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-violet-50 border border-violet-100">
                <div className="text-[10px] font-bold text-violet-700 uppercase">Usable Photos</div>
                <div className="text-sm font-black text-violet-950">~{ledgerStats.estPhotosLeft} imgs</div>
              </div>
              <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-100">
                <div className="text-[10px] font-bold text-blue-700 uppercase">Total Recharged</div>
                <div className="text-sm font-black text-blue-950">{formatINR(ledgerStats.totalRecharged)}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-100 border border-slate-200">
                <div className="text-[10px] font-bold text-slate-600 uppercase">Total Used</div>
                <div className="text-sm font-black text-slate-900">
                  {formatINR(ledgerStats.totalSpent)} <span className="text-[10px] font-bold text-slate-500">({ledgerStats.totalPhotos})</span>
                </div>
              </div>
            </div>

            {/* Action Bar: Add Recharge / Sync Balance / Official Google Cloud Billing */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  setShowRechargeForm((v) => !v);
                  setShowSyncForm(false);
                }}
                className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold flex items-center gap-1 transition"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Recharge
              </button>
              <button
                type="button"
                onClick={() => {
                  setSyncAmt(String(ledgerStats.balance));
                  setShowSyncForm((v) => !v);
                  setShowRechargeForm(false);
                }}
                className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-extrabold transition"
              >
                Sync Balance
              </button>
              <a
                href={GOOGLE_AI_BILLING_URL}
                target="_blank"
                rel="noreferrer"
                className="ml-auto px-2.5 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-extrabold flex items-center gap-1 transition"
              >
                Google Billing
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            {/* Add Recharge Form (Manual or Auto-Recharge entry) */}
            {showRechargeForm && (
              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-2">
                <div className="text-[11px] font-extrabold text-emerald-900">Log Recharge Entry</div>
                <div className="flex gap-1.5">
                  {['500', '1000', '2500'].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setRechargeAmt(amt)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-black ${
                        rechargeAmt === amt ? 'bg-emerald-600 text-white' : 'bg-white border border-emerald-200 text-emerald-800'
                      }`}
                    >
                      +₹{amt}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    value={rechargeAmt}
                    onChange={(e) => setRechargeAmt(e.target.value)}
                    placeholder="Amount ₹"
                    className="h-9 px-2.5 rounded-xl bg-white border border-emerald-200 text-xs font-extrabold"
                  />
                  <input
                    type="date"
                    value={rechargeDate}
                    onChange={(e) => setRechargeDate(e.target.value)}
                    className="h-9 px-2.5 rounded-xl bg-white border border-emerald-200 text-xs font-bold"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rechargeIsAuto}
                      onChange={(e) => setRechargeIsAuto(e.target.checked)}
                      className="accent-emerald-600"
                    />
                    Auto-Recharge (UPI AutoPay)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const val = Number(rechargeAmt);
                      if (!Number.isFinite(val) || val <= 0) {
                        toast('Enter valid recharge amount.', 'error');
                        return;
                      }
                      const dtIso = rechargeDate ? new Date(`${rechargeDate}T12:00:00`).toISOString() : new Date().toISOString();
                      const updated = recordAIRecharge({ amountInr: val, isAuto: rechargeIsAuto, dateIso: dtIso });
                      setLedger(updated);
                      setShowRechargeForm(false);
                      playKeySound('success');
                      toast(`Added ₹${val.toFixed(2)} recharge to AI Ledger!`, 'success');
                    }}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-black"
                  >
                    Save Entry
                  </button>
                </div>
              </div>
            )}

            {/* Sync Exact Google Cloud Balance Form */}
            {showSyncForm && (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-2">
                <input
                  type="number"
                  inputMode="decimal"
                  value={syncAmt}
                  onChange={(e) => setSyncAmt(e.target.value)}
                  placeholder="Exact Google Cloud Balance ₹"
                  className="flex-1 h-9 px-2.5 rounded-xl bg-white border border-slate-200 text-xs font-extrabold"
                />
                <button
                  type="button"
                  onClick={() => {
                    const val = Number(syncAmt);
                    if (!Number.isFinite(val) || val < 0) {
                      toast('Enter valid balance.', 'error');
                      return;
                    }
                    setLedger(syncExactAIBalance(val));
                    setShowSyncForm(false);
                    playKeySound('success');
                    toast(`Balance synced to ${formatINR(val)}`, 'success');
                  }}
                  className="px-3 h-9 rounded-xl bg-blue-600 text-white text-xs font-black shrink-0"
                >
                  Update
                </button>
              </div>
            )}

            {/* Date-wise Passbook / Ledger Entries */}
            <div className="space-y-1">
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                Date-wise AI Credit Ledger ({ledger.length})
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200/80 bg-slate-50/40">
                {ledger.map((row) => (
                  <div key={row.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                            row.kind === 'recharge'
                              ? 'bg-emerald-100 text-emerald-800'
                              : row.kind === 'photo'
                              ? 'bg-violet-100 text-violet-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {row.kind === 'recharge' ? '+ RECHARGE' : row.kind === 'photo' ? 'AI PHOTO' : 'SYNC'}
                        </span>
                        <span className="font-extrabold text-slate-900 truncate">{row.label}</span>
                      </div>
                      <div className="text-[10px] text-slate-500 truncate mt-0.5">
                        {formatDateTime(row.dateIso)}
                        {row.detail ? ` • ${row.detail}` : ''}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div
                        className={`text-xs font-black ${
                          row.creditInr > 0 ? 'text-emerald-700' : 'text-rose-600'
                        }`}
                      >
                        {row.creditInr > 0 ? `+${formatINR(row.creditInr)}` : `-${formatINR(row.debitInr)}`}
                      </div>
                      <div className="text-[10px] font-bold text-slate-500">
                        Bal: {formatINR(row.balanceAfter)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-[10px] text-slate-400 leading-snug">
                * Per-photo cost is auto-calculated from live Google Gemini tokens (~₹3.95/img incl. GST). Tap Google Billing anytime to check official Google Cloud wallet &amp; auto-recharge receipts.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Selected Product Header OR Picker */}
      {selectedItem && !showPicker ? (
        <div className="bg-white rounded-2xl border border-slate-200/90 p-3.5 shadow-xs flex items-center gap-3">
          <div className="w-12 h-12 rounded-xl bg-slate-100 border border-slate-200 overflow-hidden flex items-center justify-center shrink-0">
            {selectedItem.product_image_url ? (
              <img
                src={optimizeCloudinaryUrl(selectedItem.product_image_url, 120)}
                alt={selectedItem.item_name}
                className="w-full h-full object-cover"
              />
            ) : (
              <ImageIcon className="w-5 h-5 text-slate-300" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-extrabold text-violet-700">{selectedItem.item_code}</span>
              {selectedItem.category && (
                <span className="px-1.5 py-0.5 rounded-md bg-blue-100 text-blue-800 text-[9px] font-black uppercase">
                  {selectedItem.category}
                </span>
              )}
            </div>
            <div className="text-sm font-black text-slate-900 truncate">{selectedItem.item_name}</div>
            <div className="text-[11px] text-slate-500">
              Stock: <strong>{selectedItem.balance || 0}</strong>
              {selectedItem.brand ? ` • ${selectedItem.brand}` : ''}
              {selectedItem.product_image_url ? ' • Has Live Photo' : ' • No Photo Yet'}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {selectedItem.product_image_url && (
              <button
                type="button"
                disabled={deletingPhotoCode === selectedItem.item_code}
                onClick={() => setConfirmDeleteItem(selectedItem)}
                className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 transition shrink-0"
                title="Delete photo only (item stays safe)"
                aria-label="Delete product photo"
              >
                {deletingPhotoCode === selectedItem.item_code ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4" />
                )}
              </button>
            )}
            <button
              onClick={() => setShowPicker(true)}
              className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-extrabold shrink-0"
            >
              Change
            </button>
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-3xl border border-slate-200/90 p-4 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
              1. Pick Product to Shoot
            </div>
            <button
              onClick={() => loadCatalog(true)}
              disabled={loadingCatalog}
              className="p-1.5 rounded-lg bg-slate-100 text-slate-600"
              title="Refresh"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingCatalog ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search item name, code, brand, barcode..."
              className="w-full h-11 pl-9 pr-9 rounded-xl bg-slate-50 border border-slate-200 text-sm font-medium focus:bg-white focus:border-violet-500 focus:outline-none"
            />
            {query && (
              <button onClick={() => setQuery('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400">
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowLiveList((v) => !v)}
              className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition flex items-center gap-1.5 ${
                showLiveList
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Live ({counts.has})
            </button>
            {showLiveList && !query.trim() && (
              <span className="text-[11px] font-semibold text-slate-500">Showing live website photos</span>
            )}
          </div>

          {loadingCatalog ? (
            <LoadingProgressBar label="Loading Product Catalog..." progress={catalogProgress} compact />
          ) : (query.trim().length > 0 || showLiveList) ? (
            <div className="max-h-80 overflow-y-auto space-y-1.5 pr-0.5">
              {filteredProducts.length === 0 ? (
                <div className="py-6 text-center text-xs font-semibold text-slate-400">
                  No matching products found.
                </div>
              ) : (
                filteredProducts.slice(0, 60).map((it) => (
                  <div
                    key={it.item_code}
                    className="w-full p-2 rounded-2xl border border-slate-100 hover:border-violet-300 hover:bg-violet-50/40 flex items-center gap-2 transition"
                  >
                    <button
                      type="button"
                      onClick={() => selectProduct(it)}
                      className="flex-1 min-w-0 text-left flex items-center gap-3"
                    >
                      <div className="w-11 h-11 rounded-xl bg-slate-100 border border-slate-200 overflow-hidden flex items-center justify-center shrink-0">
                        {it.product_image_url ? (
                          <img
                            src={optimizeCloudinaryUrl(it.product_image_url, 100)}
                            alt={it.item_name}
                            className="w-full h-full object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <Camera className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-extrabold text-slate-900 truncate">{it.item_name}</div>
                        <div className="text-[11px] text-slate-500 flex items-center gap-1.5 flex-wrap">
                          <span>
                            {it.item_code} • Stock: <strong className={Number(it.balance || 0) > 0 ? 'text-emerald-700' : 'text-slate-400'}>{it.balance || 0}</strong>
                          </span>
                          {it.category && (
                            <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 text-[9px] font-black uppercase">
                              {it.category}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                    {it.product_image_url ? (
                      <button
                        type="button"
                        disabled={deletingPhotoCode === it.item_code}
                        onClick={() => setConfirmDeleteItem(it)}
                        className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 active:scale-95 text-rose-600 transition shrink-0"
                        title="Delete photo only (item stays safe)"
                        aria-label={`Delete photo for ${it.item_name}`}
                      >
                        {deletingPhotoCode === it.item_code ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Trash2 className="w-4 h-4" />
                        )}
                      </button>
                    ) : (
                      <ArrowRight className="w-4 h-4 text-slate-300 shrink-0 mr-1" />
                    )}
                  </div>
                ))
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* Main Capture + AI Studio Workspace (once product selected) */}
      {selectedItem && !showPicker && (
        <div className="space-y-4">
          {/* Hidden Native Mobile Camera & Gallery Inputs */}
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              handleFilePicked(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <input
            ref={galleryInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              handleFilePicked(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          {/* Capture Buttons, Category Selector & Auto-AI Toggle */}
          <div className="bg-white rounded-3xl border border-slate-200/90 p-4 shadow-xs space-y-3.5">
            {/* Smart Website Category Combobox (Type new OR pick from auto-saved Dropdown!) */}
            <div className="space-y-1.5 relative">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-blue-600" />
                  Product Category
                </label>
                {allCategories.length > 0 && (
                  <span className="text-[10px] font-bold text-slate-400">
                    {allCategories.length} saved
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1 min-w-0">
                  <input
                    type="text"
                    value={categoryInput}
                    onFocus={() => setShowCatDrop(true)}
                    onChange={(e) => {
                      setCategoryInput(e.target.value.toUpperCase());
                      setShowCatDrop(true);
                    }}
                    placeholder="Type category (e.g. LIGHTS, SHOWPIECE)..."
                    className="w-full h-11 pl-3 pr-8 rounded-xl bg-slate-50 border border-slate-200 text-xs font-extrabold uppercase text-slate-900 placeholder:normal-case placeholder:font-medium focus:bg-white focus:border-blue-600 focus:outline-none"
                  />
                  {categoryInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryInput('');
                        setShowCatDrop(true);
                      }}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700"
                      aria-label="Clear category"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setShowCatDrop((v) => !v)}
                  className={`h-11 w-[78px] rounded-xl font-extrabold text-xs flex items-center justify-center gap-1 shrink-0 active:scale-95 transition border ${
                    showCatDrop
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-300'
                  }`}
                  title="Show saved categories dropdown"
                  aria-label="Toggle categories dropdown"
                >
                  <span>{showCatDrop ? 'Hide' : 'List'}</span>
                  {showCatDrop ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  disabled={savingCategory}
                  onClick={handleSaveCategoryOnly}
                  className="h-11 w-[78px] rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-95 text-white text-xs font-black flex items-center justify-center gap-1 shrink-0 disabled:opacity-50 transition"
                  title="Save category to this item"
                >
                  {savingCategory ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  Save
                </button>
              </div>

              {/* Auto-Saved Category Dropdown */}
              {showCatDrop && (
                <div className="rounded-2xl bg-white border border-slate-200 shadow-xl max-h-52 overflow-y-auto divide-y divide-slate-100 z-20">
                  {categoryInput.trim() && !allCategories.includes(categoryInput.trim().toUpperCase()) && (
                    <button
                      type="button"
                      onClick={() => {
                        const clean = categoryInput.trim().toUpperCase();
                        setCategoryInput(clean);
                        rememberCategoryLocally(clean);
                        setShowCatDrop(false);
                        playKeySound('tap');
                      }}
                      className="w-full px-3 py-2.5 text-left bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-black flex items-center gap-2"
                    >
                      <Plus className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>Add new category: &ldquo;{categoryInput.trim().toUpperCase()}&rdquo;</span>
                    </button>
                  )}
                  {filteredCategories.length === 0 ? (
                    <div className="px-3 py-3 text-[11px] text-slate-400 font-semibold text-center">
                      {categoryInput.trim()
                        ? 'Tap above to create this new category — it will appear in the dropdown next time!'
                        : 'Type your first category above (e.g. LIGHTS, TABLE DECOR, SWITCHES) — it saves automatically for future dropdown selection!'}
                    </div>
                  ) : (
                    filteredCategories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          setCategoryInput(cat);
                          setShowCatDrop(false);
                          playKeySound('tap');
                        }}
                        className={`w-full px-3 py-2.5 text-left text-xs font-extrabold flex items-center justify-between transition ${
                          categoryInput.trim().toUpperCase() === cat
                            ? 'bg-blue-50 text-blue-700'
                            : 'hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <span className="truncate">{cat}</span>
                        {categoryInput.trim().toUpperCase() === cat && (
                          <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        )}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="h-14 rounded-2xl bg-gradient-to-r from-violet-600 to-blue-600 hover:brightness-110 active:scale-[0.98] text-white font-extrabold text-sm flex items-center justify-center gap-2 shadow-md shadow-violet-600/20 transition"
              >
                <Camera className="w-5 h-5" />
                Take Photo
              </button>
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="h-14 rounded-2xl bg-slate-100 hover:bg-slate-200 active:scale-[0.98] text-slate-900 font-extrabold text-sm flex items-center justify-center gap-2 border border-slate-200 transition"
              >
                <Upload className="w-5 h-5 text-slate-700" />
                Gallery
              </button>
            </div>

            {/* Auto-AI Toggle */}
            <label className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-violet-50/70 border border-violet-100 cursor-pointer">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-violet-600" />
                <div>
                  <div className="text-xs font-extrabold text-violet-950">Instant Auto-AI on Capture</div>
                  <div className="text-[10px] text-violet-700">Automatically cleans background right after taking photo</div>
                </div>
              </div>
              <input
                type="checkbox"
                checked={autoEnhanceOnCapture}
                onChange={(e) => setAutoEnhanceOnCapture(e.target.checked)}
                className="w-4 h-4 accent-violet-600"
              />
            </label>

            {/* AI Backdrop Preset Selector */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                AI Studio Backdrop Style
              </div>
              <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                {PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPreset(p.id)}
                    className={`px-3.5 py-2 rounded-2xl border text-left shrink-0 transition ${
                      preset === p.id
                        ? 'bg-slate-950 text-white border-slate-950 shadow-sm'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <div className="text-xs font-extrabold flex items-center gap-1.5">
                      {p.label}
                      <span
                        className={`text-[9px] px-1.5 py-0.5 rounded-full ${
                          preset === p.id ? 'bg-sky-400 text-slate-950' : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {p.badge}
                      </span>
                    </div>
                    <div className={`text-[10px] mt-0.5 ${preset === p.id ? 'text-slate-300' : 'text-slate-500'}`}>
                      {p.desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <input
              type="text"
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              placeholder="Optional tweak: e.g. 'Mount on warm dark wood wall' or 'Add soft golden glow'"
              className="w-full h-10 px-3 rounded-xl bg-slate-50 border border-slate-200 text-xs"
            />
          </div>

          {/* Preview / Interactive Before-After Stage */}
          {originalDataUrl && (
            <div className="bg-white rounded-3xl border border-slate-200/90 p-4 shadow-xs space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-extrabold text-slate-700 flex items-center gap-1.5">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-violet-600" />
                  {aiDataUrl ? 'Before / After Studio Preview' : 'Captured Photo Preview'}
                </div>
                {aiModelUsed && (
                  <span className="px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 text-[10px] font-bold">
                    ✨ {aiModelUsed}
                  </span>
                )}
              </div>

              {/* Image Stage */}
              <div className="relative aspect-square w-full max-w-md mx-auto rounded-2xl overflow-hidden bg-slate-100 border border-slate-200 select-none">
                {aiDataUrl ? (
                  <>
                    {/* After (AI Studio) full layer */}
                    <img src={aiDataUrl} alt="AI Studio Result" className="w-full h-full object-contain bg-white" />
                    {/* Before (Original) clipped layer */}
                    <div
                      className="absolute inset-0 overflow-hidden"
                      style={{ clipPath: `inset(0 ${100 - comparePos}% 0 0)` }}
                    >
                      <img src={originalDataUrl} alt="Original" className="w-full h-full object-contain bg-slate-900" />
                    </div>
                    {/* Divider line */}
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_10px_rgba(0,0,0,0.6)] pointer-events-none"
                      style={{ left: `${comparePos}%` }}
                    >
                      <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-8 h-8 rounded-full bg-white text-slate-900 shadow-lg flex items-center justify-center text-[10px] font-black">
                        ↔
                      </div>
                    </div>
                    {/* Labels */}
                    <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-black/65 text-white text-[10px] font-bold">
                      Original
                    </span>
                    <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-full bg-violet-600 text-white text-[10px] font-bold">
                      AI Studio ✨
                    </span>
                    {/* Interactive range overlay */}
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={comparePos}
                      onChange={(e) => setComparePos(Number(e.target.value))}
                      aria-label="Compare before and after"
                      className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
                    />
                  </>
                ) : (
                  <img src={originalDataUrl} alt="Captured product" className="w-full h-full object-contain bg-slate-900" />
                )}

                {enhancing && (
                  <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-xs flex flex-col items-center justify-center text-white p-6 text-center">
                    <div className="w-12 h-12 rounded-2xl bg-violet-500/30 border border-violet-400/50 flex items-center justify-center mb-3">
                      <Loader2 className="w-6 h-6 text-sky-300 animate-spin" />
                    </div>
                    <div className="text-sm font-black">Creating Studio Photo...</div>
                    <div className="text-xs text-slate-300 mt-1">
                      Removing shop clutter &amp; placing {selectedItem.item_name} in its ideal backdrop
                    </div>
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="space-y-2.5">
                {aiQuotaNotice && (
                  <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-900 leading-relaxed">
                    {aiQuotaNotice}
                  </div>
                )}

                <button
                  type="button"
                  disabled={enhancing}
                  onClick={() => runAIEnhance()}
                  className="w-full h-11 rounded-2xl bg-violet-100 hover:bg-violet-200 text-violet-900 font-extrabold text-xs flex items-center justify-center gap-2 disabled:opacity-50 transition"
                >
                  <Wand2 className="w-4 h-4" />
                  {enhancing ? 'Enhancing...' : aiDataUrl ? 'Re-Generate with Selected Style' : 'Enhance with Studio ✨'}
                </button>

                {aiDataUrl && (
                  <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setUseAiForUpload(true)}
                      className={`py-1.5 rounded-lg text-xs font-extrabold ${
                        useAiForUpload ? 'bg-white text-violet-700 shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      Upload AI Studio ✨
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseAiForUpload(false)}
                      className={`py-1.5 rounded-lg text-xs font-extrabold ${
                        !useAiForUpload ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      Upload Original
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  disabled={uploading || enhancing}
                  onClick={handleUploadAndPublish}
                  className="w-full h-13 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:brightness-105 active:scale-[0.99] text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 disabled:opacity-50 transition"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-4.5 h-4.5 animate-spin" />
                      Publishing to Website...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-5 h-5" />
                      Upload &amp; Publish to Website
                    </>
                  )}
                </button>
              </div>

              {lastPublishedUrl && (
                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-black text-emerald-900">Live on Website &amp; Billing!</div>
                    <a
                      href={lastPublishedUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-emerald-700 underline inline-flex items-center gap-1 mt-0.5"
                    >
                      View Cloudinary photo <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <button
                    type="button"
                    onClick={jumpToNextMissing}
                    className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center gap-1 shrink-0"
                  >
                    Next Item
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {/* Safe Delete Photo Confirmation Modal (Deletes ONLY the photo, NEVER the stock item!) */}
      {confirmDeleteItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !deletingPhotoCode && setConfirmDeleteItem(null)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white border border-slate-200 shadow-2xl p-5 space-y-4 animate-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              {confirmDeleteItem.product_image_url && (
                <img
                  src={optimizeCloudinaryUrl(confirmDeleteItem.product_image_url, 120)}
                  alt={confirmDeleteItem.item_name}
                  className="w-14 h-14 rounded-2xl object-cover border border-slate-200 shrink-0"
                />
              )}
              <div className="min-w-0">
                <h3 className="text-sm font-black text-slate-900">Delete Product Photo?</h3>
                <p className="text-xs font-bold text-slate-700 truncate mt-0.5">{confirmDeleteItem.item_name}</p>
                <p className="text-[11px] text-slate-500">{confirmDeleteItem.item_code}</p>
              </div>
            </div>
            <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-900">
              Only this photo will be removed from the website &amp; catalog. Your stock item, price, and quantity stay 100% safe!
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={Boolean(deletingPhotoCode)}
                onClick={() => setConfirmDeleteItem(null)}
                className="h-11 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xs transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingPhotoCode)}
                onClick={() => handleRemovePhotoOnly(confirmDeleteItem)}
                className="h-11 rounded-2xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs flex items-center justify-center gap-1.5 shadow-md shadow-rose-600/20 disabled:opacity-60 transition"
              >
                {deletingPhotoCode ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                {deletingPhotoCode ? 'Deleting...' : 'Delete Photo'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
