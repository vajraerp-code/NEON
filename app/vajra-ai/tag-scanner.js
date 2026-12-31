// VAJRA AI — Dedicated Silent MAYFLOWERI Price-Tag Camera Scanner
// Cipher: M=1, A=2, Y=3, F=4, L=5, O=6, W=7, E=8, R=9, I=0
// Modes (Top 4 buttons): Light (35% default), Others (0%), Plants & Clock (15%), Gate (25%)
// Strictly SILENT (never speaks aloud!) — displays ONLY the final price below the camera.

import { getStaffGeminiApiKey, loadSettings } from "./config.js";

export const MAYFLOWERI_MAP = {
  M: "1",
  A: "2",
  Y: "3",
  F: "4",
  L: "5",
  O: "6",
  W: "7",
  E: "8",
  R: "9",
  I: "0"
};

export const TAG_CATEGORIES = [
  { id: "light", label: "Light", discount: 35 },
  { id: "others", label: "Others", discount: 0 },
  { id: "plants", label: "Plants & Clock", discount: 15 },
  { id: "gate", label: "Gate", discount: 25 }
];

export function decodeMayflowerCode(rawCode) {
  const cleaned = String(rawCode || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (!cleaned) return null;
  let digits = "";
  for (const ch of cleaned) {
    if (!(ch in MAYFLOWERI_MAP)) return null;
    digits += MAYFLOWERI_MAP[ch];
  }
  const value = Number(digits);
  if (!Number.isFinite(value) || value <= 0) return null;
  return { code: cleaned, baseAmount: value };
}

export function computeTagPrice(baseAmount, discountPercent) {
  const pct = Math.min(100, Math.max(0, Number(discountPercent) || 0));
  const finalRaw = baseAmount - (baseAmount * pct / 100);
  return Math.round((finalRaw + Number.EPSILON) * 100) / 100;
}

function formatRupee(val) {
  const rounded = Math.round((Number(val) + Number.EPSILON) * 100) / 100;
  const hasDecimals = Math.abs(rounded - Math.round(rounded)) >= 0.005;
  return "₹" + rounded.toLocaleString("en-IN", {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2
  });
}

async function callVisionForTagCode(imageBase64, mimeType) {
  const settings = loadSettings();
  const proxyUrl = settings.geminiProxyUrl || "";
  const apiKey = proxyUrl ? "" : (settings.geminiApiKey || await getStaffGeminiApiKey());
  // Fastest Vision-first chain: 3.1-flash-lite (~1.2s) -> 3.5-flash-lite (~2.1s) -> 2.5-flash zero-thinking (~2.6s)
  const modelChain = [
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash"
  ];

  const prompt = `Read ONLY the short shop price code made exclusively of letters from {M,A,Y,F,L,O,W,E,R,I} (handwritten or printed, upper or lower case). Ignore brand names, logos, numbers, dots, or other words. Distinguish F (2 bars) vs E (3 bars), I (vertical) vs L (bottom foot). Return JSON only: {"code":"LETTERS"} or {"code":""}.`;

  let lastErr = null;
  for (const model of modelChain) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10000);
    try {
      const modelPayload = {
        contents: [{
          role: "user",
          parts: [
            { inlineData: { mimeType: mimeType || "image/jpeg", data: imageBase64 } },
            { text: prompt }
          ]
        }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 32,
          responseMimeType: "application/json",
          ...(model.startsWith("gemini-3")
            ? { thinkingConfig: { thinkingLevel: "minimal" } }
            : { thinkingConfig: { thinkingBudget: 0 } })
        }
      };

      let res;
      if (proxyUrl) {
        res = await fetch(proxyUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ac.signal,
          body: JSON.stringify({ model, payload: modelPayload })
        });
      } else {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          signal: ac.signal,
          body: JSON.stringify(modelPayload)
        });
      }

      if (!res.ok) {
        if ([429, 500, 503, 504, 404].includes(res.status)) continue;
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      const rawText = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
      let parsed = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        const m = rawText.match(/"code"\s*:\s*"([A-Za-z]*)"/);
        if (m) parsed = { code: m[1] };
      }
      return String(parsed.code || "").trim();
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error("Could not read code");
}

export function createTagScanner({ onToast } = {}) {
  const overlay = document.getElementById("tagOverlay");
  const video = document.getElementById("tagVideo");
  const btnClose = document.getElementById("btnTagClose");
  const btnTorch = document.getElementById("btnTagTorch");
  const btnSnap = document.getElementById("btnTagSnap");
  const btnPhoto = document.getElementById("btnTagPhoto");
  const fileInput = document.getElementById("tagFileInput");
  const catBar = document.getElementById("tagCatBar");
  const priceDisplay = document.getElementById("tagPriceValue");
  const statusEl = document.getElementById("tagScanStatus");

  let stream = null;
  let torchOn = false;
  let isOpen = false;
  let isScanning = false;
  let activeCategory = TAG_CATEGORIES[0]; // Default: Light (35% discount)
  let lastDecoded = null;

  function renderPrice() {
    if (!priceDisplay) return;
    if (!lastDecoded) {
      priceDisplay.textContent = "—";
      priceDisplay.classList.add("empty");
      return;
    }
    const finalPrice = computeTagPrice(lastDecoded.baseAmount, activeCategory.discount);
    priceDisplay.textContent = formatRupee(finalPrice);
    priceDisplay.classList.remove("empty");
  }

  function selectCategory(catId) {
    const found = TAG_CATEGORIES.find((c) => c.id === catId) || TAG_CATEGORIES[0];
    activeCategory = found;
    catBar?.querySelectorAll(".tag-cat-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.cat === found.id);
    });
    renderPrice();
  }

  catBar?.addEventListener("click", (e) => {
    const btn = e.target.closest(".tag-cat-btn");
    if (!btn) return;
    selectCategory(btn.dataset.cat);
  });

  function stopStream() {
    torchOn = false;
    btnTorch?.classList.remove("active");
    if (stream) {
      try { stream.getTracks().forEach((t) => t.stop()); } catch {}
      stream = null;
    }
    if (video) video.srcObject = null;
  }

  function close() {
    isOpen = false;
    isScanning = false;
    stopStream();
    overlay?.classList.add("hidden");
  }

  async function open() {
    if (!overlay) return;
    isOpen = true;
    lastDecoded = null;
    selectCategory("light"); // Always start on Light (35%) default
    if (statusEl) statusEl.textContent = "കോഡ് ഫ്രെയിമിൽ കാണിച്ച് 'Scan' അമർത്തൂ";
    overlay.classList.remove("hidden");
    btnTorch?.classList.add("hidden");

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (statusEl) statusEl.textContent = "Photo ബട്ടൺ ഉപയോഗിച്ച് ഫോട്ടോ എടുക്കാം";
      return;
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      });
      if (!isOpen) { stopStream(); return; }
      video.srcObject = stream;
      await video.play();
      const track = stream.getVideoTracks()[0];
      const caps = typeof track?.getCapabilities === "function" ? track.getCapabilities() : {};
      if (caps && caps.torch) btnTorch?.classList.remove("hidden");
    } catch {
      if (statusEl) statusEl.textContent = "ക്യാമറ അനുമതി ലഭിച്ചില്ല — Photo ബട്ടൺ ഉപയോഗിക്കാം";
    }
  }

  async function toggleTorch() {
    const track = stream?.getVideoTracks()?.[0];
    if (!track || typeof track.applyConstraints !== "function") return;
    try {
      torchOn = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      btnTorch?.classList.toggle("active", torchOn);
    } catch {
      torchOn = false;
      onToast?.("Flash ലഭ്യമല്ല");
    }
  }

  // Crop tightly around the center viewfinder box so handwriting is huge & background text is excluded!
  function captureCroppedFromVideo() {
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    const cropW = Math.round(vw * 0.78);
    const cropH = Math.round(vh * 0.44);
    const sx = Math.round((vw - cropW) / 2);
    const sy = Math.round((vh - cropH) / 2);

    const maxOut = 512;
    const scale = Math.min(1, maxOut / Math.max(cropW, cropH));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(cropW * scale);
    canvas.height = Math.round(cropH * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
    return { base64: dataUrl.split(",")[1] || "", mimeType: "image/jpeg" };
  }

  async function processShot(base64, mimeType) {
    if (isScanning || !base64) return;
    isScanning = true;
    if (btnSnap) btnSnap.disabled = true;
    if (statusEl) statusEl.textContent = "കോഡ് വായിക്കുന്നു…";

    try {
      const codeStr = await callVisionForTagCode(base64, mimeType);
      const decoded = decodeMayflowerCode(codeStr);
      if (!decoded) {
        lastDecoded = null;
        renderPrice();
        if (statusEl) statusEl.textContent = "കോഡ് വ്യക്തമായില്ല — അടുത്ത് പിടിച്ച് വീണ്ടും Scan അമർത്തൂ";
      } else {
        lastDecoded = decoded;
        renderPrice();
        if (statusEl) statusEl.textContent = "അടുത്ത ടാഗ് സ്കാൻ ചെയ്യാൻ Scan അമർത്തൂ";
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = "വായിക്കാൻ കഴിഞ്ഞില്ല — വീണ്ടും ശ്രമിക്കൂ";
    } finally {
      isScanning = false;
      if (btnSnap) btnSnap.disabled = false;
    }
  }

  function handleSnap() {
    if (isScanning) return;
    if (!video || video.readyState < 2 || !video.videoWidth) {
      fileInput?.click();
      return;
    }
    const shot = captureCroppedFromVideo();
    processShot(shot.base64, shot.mimeType);
  }

  function handleFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 560;
        let w = img.naturalWidth, h = img.naturalHeight;
        if (w > maxDim || h > maxDim) {
          const r = Math.min(maxDim / w, maxDim / h);
          w = Math.round(w * r);
          h = Math.round(h * r);
        }
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h);
        const b64 = c.toDataURL("image/jpeg", 0.72).split(",")[1] || "";
        processShot(b64, "image/jpeg");
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  }

  btnClose?.addEventListener("click", close);
  btnTorch?.addEventListener("click", toggleTorch);
  btnSnap?.addEventListener("click", handleSnap);
  btnPhoto?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    fileInput.value = "";
    if (f) handleFile(f);
  });

  return { open, close };
}
