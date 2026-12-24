// VAJRA AI — Main Mobile Application Controller (Voice + Chat + Full 20,000+ Catalog + Native Android Bridge)

import { loadSettings, saveSettings } from "./config.js";
import {
  initCatalog,
  syncCatalogFromSupabase,
  clearMemoryCaches,
  localSearchProducts,
  onCatalogStatus,
  getCatalogMeta,
  round2
} from "./supabase-readonly.js";
import { VajraAIAgent } from "./ai-engine.js";
import { speakStreamed, stopAllSpeech, unlockAudio } from "./tts-player.js";
import { createCameraScanner } from "./camera-scanner.js";
import { createTagScanner } from "./tag-scanner.js";

const agent = new VajraAIAgent();
let settings = loadSettings();
let isBusy = false;
let isRecording = false;
let recTimerInterval = null;
let recStartTime = 0;

// Web fallback MediaRecorder state (when previewed outside Android APK)
let webMediaRecorder = null;
let webAudioChunks = [];
let webSpeechRec = null;

// Products tab state
let prodDept = "ALL";
let prodStockFilter = "all";
let prodRenderLimit = 60;
let lastProdMatches = [];
let currentSheetProduct = null;

// DOM elements
const chatMessages = document.getElementById("chatMessages");
const chatForm = document.getElementById("chatForm");
const chatInput = document.getElementById("chatInput");
const btnSendText = document.getElementById("btnSendText");
const btnMic = document.getElementById("btnMic");
const btnCamera = document.getElementById("btnCamera");
const composerDock = document.getElementById("composerDock");
const recordingBar = document.getElementById("recordingBar");
const btnRecCancel = document.getElementById("btnRecCancel");
const btnRecSend = document.getElementById("btnRecSend");
const recTimer = document.getElementById("recTimer");
const recLabel = document.getElementById("recLabel");
const aiStatusBar = document.getElementById("aiStatusBar");
const aiStatusText = document.getElementById("aiStatusText");

const syncPill = document.getElementById("syncPill");
const syncDot = document.getElementById("syncDot");
const syncText = document.getElementById("syncText");
const btnTagScanner = document.getElementById("btnTagScanner");
const btnAutoSpeak = document.getElementById("btnAutoSpeak");
const autoSpeakIcon = document.getElementById("autoSpeakIcon");
const btnNewChat = document.getElementById("btnNewChat");
const btnSettings = document.getElementById("btnSettings");

const prodSearchInput = document.getElementById("prodSearchInput");
const btnProdClear = document.getElementById("btnProdClear");
const prodCountLabel = document.getElementById("prodCountLabel");
const productList = document.getElementById("productList");

const productSheetBackdrop = document.getElementById("productSheetBackdrop");
const sheetProdName = document.getElementById("sheetProdName");
const sheetProdMeta = document.getElementById("sheetProdMeta");
const sheetProdBody = document.getElementById("sheetProdBody");
const btnCloseProductSheet = document.getElementById("btnCloseProductSheet");

const settingsBackdrop = document.getElementById("settingsBackdrop");
const btnCloseSettings = document.getElementById("btnCloseSettings");
const setAutoSpeak = document.getElementById("setAutoSpeak");
const setVoiceMode = document.getElementById("setVoiceMode");
const setLanguage = document.getElementById("setLanguage");
const setSyncInfo = document.getElementById("setSyncInfo");
const btnForceSync = document.getElementById("btnForceSync");
const toastEl = document.getElementById("toast");

// ============================================================
// HELPERS
// ============================================================
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const money = (v) =>
  "₹" + Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const num = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });

function nowTimeStr() {
  return new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
}

let toastTimeout = null;
function showToast(msg, ms = 2600) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toastEl.classList.add("hidden"), ms);
}

// Lightweight safe markdown -> HTML formatter
function renderMarkdown(md) {
  let html = esc(md || "");
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  const lines = html.split(/\r?\n/);
  const out = [];
  let inList = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) { out.push("</ul>"); inList = false; }
      continue;
    }
    const bullet = line.match(/^(?:[-*•]|\d+\.)\s+(.*)$/);
    if (bullet) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${bullet[1]}</li>`);
    } else {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<p>${line}</p>`);
    }
  }
  if (inList) out.push("</ul>");
  return out.join("") || "<p>Done.</p>";
}

// Speech formatting imported from shared ./speech-ml.js (100% pure Kerala Malayalam phonetics)

// ============================================================
// NATIVE ANDROID BRIDGE + iOS SAFARI / WEB UNIVERSAL SUPPORT
// ============================================================
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function getAndroidBridge() {
  try {
    if (window.VajraAndroid) return window.VajraAndroid;
    if (window.parent && window.parent !== window && window.parent.VajraAndroid) {
      return window.parent.VajraAndroid;
    }
  } catch {}
  return null;
}

const hasAndroid = () => getAndroidBridge() !== null;

function registerBridgeCallback(name, fn) {
  window[name] = fn;
  try {
    if (window.parent && window.parent !== window) {
      window.parent[name] = fn;
    }
  } catch {}
}

// Callbacks invoked by MainActivity.java (forwarded seamlessly into embedded iframe!)
registerBridgeCallback("__vajraOnAudioRecorded", (base64, mimeType) => {
  stopRecordingUI();
  if (!base64) {
    showToast("ശബ്ദം റെക്കോർഡ് ആയില്ല. വീണ്ടും ശ്രമിക്കൂ.");
    return;
  }
  submitVoiceAudio(base64, mimeType || "audio/mp4");
});

registerBridgeCallback("__vajraOnAudioError", (errMsg) => {
  stopRecordingUI();
  showToast(errMsg || "Microphone error. Please allow microphone permission.");
});

registerBridgeCallback("__vajraOnLiveSpeechPartial", (partialText) => {
  if (partialText) recLabel.textContent = partialText;
});

registerBridgeCallback("__vajraOnLiveSpeechResult", (finalText) => {
  stopRecordingUI();
  if (finalText && finalText.trim()) {
    submitTextMessage(finalText.trim(), true);
  } else {
    showToast("വ്യക്തമായി കേട്ടില്ല. വീണ്ടും സംസാരിക്കൂ.");
  }
});

registerBridgeCallback("__vajraOnLiveSpeechError", (errMsg) => {
  stopRecordingUI();
  showToast(errMsg || "Speech recognition error");
});

function pickBestAudioMime() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  const candidates = isIOS
    ? ["audio/mp4", "audio/aac", "audio/webm;codecs=opus", "audio/webm"]
    : ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/aac"];
  for (const m of candidates) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {}
  }
  return "";
}

function normalizeGeminiAudioMime(rawMime) {
  const base = String(rawMime || "").split(";")[0].trim().toLowerCase();
  if (base === "audio/mp4" || base === "audio/x-m4a" || base === "audio/m4a" || base === "video/mp4") return "audio/mp4";
  if (base === "audio/webm" || base === "video/webm") return "audio/webm";
  if (base === "audio/aac") return "audio/aac";
  if (base === "audio/ogg") return "audio/ogg";
  return isIOS ? "audio/mp4" : "audio/webm";
}

let activeSpeakBtn = null;

document.addEventListener("touchstart", () => unlockAudio(), { passive: true });
document.addEventListener("click", () => unlockAudio(), { passive: true });

function resetSpeakBtn() {
  if (activeSpeakBtn) {
    activeSpeakBtn.classList.remove("speaking");
    activeSpeakBtn.textContent = "🔊 കേൾക്കുക";
    activeSpeakBtn = null;
  }
}

function stopSpeaking() {
  stopAllSpeech();
  resetSpeakBtn();
}

function speakText(text, btnEl = null) {
  if (activeSpeakBtn && activeSpeakBtn === btnEl && btnEl.classList.contains("speaking")) {
    stopSpeaking();
    return;
  }
  stopSpeaking();
  unlockAudio();

  if (btnEl) {
    activeSpeakBtn = btnEl;
    btnEl.classList.add("speaking");
    btnEl.textContent = "⏳ ശബ്ദം…";
  }

  speakStreamed(text, {
    settings,
    onFirstAudio: () => {
      if (btnEl && activeSpeakBtn === btnEl) btnEl.textContent = "⏹ നിർത്തുക";
    },
    onEnd: () => resetSpeakBtn(),
    onError: () => {
      resetSpeakBtn();
      showToast("ശബ്ദം പ്ലേ ചെയ്യാൻ കഴിഞ്ഞില്ല — 🔊 അമർത്തി ഒരിക്കൽ കൂടി നോക്കൂ.");
    }
  });
}

window.__vajraOnTtsDone = () => resetSpeakBtn();

// ============================================================
// WELCOME HERO & CHAT RENDERING
// ============================================================
function renderWelcomeHero() {
  chatMessages.innerHTML = `
    <div class="hero-card">
      <div class="hero-badge">🛡️ Read-Only • Live Neon • Fast Malayalam AI</div>
      <h1>നമസ്കാരം! എന്തു വേണോ ചോദിക്കൂ</h1>
      <p class="hero-sub">
        വില, സ്റ്റോക്ക്, സെയിൽസ്, ക്രെഡിറ്റ്, പെൻഡിംഗ് അപ്രൂവൽ, ഷിഫ്റ്റ് ക്ലോസിംഗ്, ഡാമേജ്, സ്റ്റാഫ് റിപ്പോർട്ട്, GST, CRM — എന്തു ചോദിച്ചാലും മലയാളത്തിൽ പറയും!
      </p>
      <button id="heroMicBtn" class="hero-mic-cta" type="button">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
          <path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3zm5-3a1 1 0 1 1 2 0 7 7 0 0 1-6 6.93V21h2a1 1 0 1 1 0 2H9a1 1 0 1 1 0-2h2v-3.07A7 7 0 0 1 5 11a1 1 0 1 1 2 0 5 5 0 0 0 10 0z"/>
        </svg>
        <span>സംസാരിക്കാൻ അമർത്തുക</span>
      </button>
      <div class="quick-chips">
        <button class="q-chip" type="button" data-q="ഇന്നത്തെ ഡാഷ്ബോർഡ് സെയിൽസും ക്യാഷ് ബാലൻസും എത്രയായി?">📊 ഇന്നത്തെ സെയിൽസ്</button>
        <button class="q-chip" type="button" data-q="പെൻഡിംഗ് ക്യാഷ് അപ്രൂവൽ, പെൻഡിംഗ് റിട്ടേൺ, ഷിഫ്റ്റ് ക്ലോസിംഗ്, ഓപ്പൺ ഡാമേജ് വിവരങ്ങൾ പറയൂ">🛡️ സൂപ്പർവൈസർ ചെക്ക്</button>
        <button class="q-chip" type="button" data-q="മൊത്തം കസ്റ്റമർ ക്രെഡിറ്റ് ബാലൻസ് എത്രയാണ്?">💳 കസ്റ്റമർ ക്രെഡിറ്റ്</button>
        <button class="q-chip" type="button" data-q="ഇന്നത്തെ സ്റ്റാഫ് / സെയിൽസ്മാൻ ബില്ലിംഗ് റിപ്പോർട്ട് പറയൂ">👥 സ്റ്റാഫ് റിപ്പോർട്ട്</button>
        <button class="q-chip" type="button" data-q="ഈ മാസത്തെ GST റിപ്പോർട്ട് സമ്മറി എത്രയാണ്?">🧾 GST റിപ്പോർട്ട്</button>
        <button class="q-chip" type="button" data-q="ഓപ്പൺ CRM കംപ്ലെയിന്റുകളും ഓവർഡ്യൂ ഫോളോഅപ്പും എത്രയാണ്?">📞 CRM</button>
      </div>
    </div>
  `;

  document.getElementById("heroMicBtn")?.addEventListener("click", () => startVoiceCapture());
  chatMessages.querySelectorAll(".q-chip").forEach((chip) => {
    chip.addEventListener("click", () => submitTextMessage(chip.dataset.q));
  });
}

function scrollChatBottom() {
  requestAnimationFrame(() => {
    chatMessages.scrollTop = chatMessages.scrollHeight;
  });
}

function appendUserBubble(text, isVoice = false) {
  const row = document.createElement("div");
  row.className = "msg-row user";
  row.innerHTML = `
    <div class="bubble">
      ${isVoice ? `<div class="bubble-voice-tag">🎙️ Voice</div>` : ""}
      <p class="user-msg-text">${esc(text)}</p>
    </div>
  `;
  chatMessages.appendChild(row);
  scrollChatBottom();
  return row;
}

function appendAIBubble(replyText, cards, autoPlay = true) {
  const row = document.createElement("div");
  row.className = "msg-row ai";

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.innerHTML = `
    <div class="ai-md">${renderMarkdown(replyText)}</div>
    <div class="ai-bubble-foot">
      <div style="display:flex;gap:6px;align-items:center;">
        <button class="speak-btn" type="button">🔊 കേൾക്കുക</button>
        <button class="speak-btn copy-btn" type="button" title="Copy reply">📋</button>
      </div>
      <span class="msg-time">${nowTimeStr()}</span>
    </div>
  `;

  const spBtn = bubble.querySelector(".speak-btn");
  spBtn.addEventListener("click", () => speakText(replyText, spBtn));
  const cpBtn = bubble.querySelector(".copy-btn");
  cpBtn.addEventListener("click", () => {
    const plain = String(replyText || "").replace(/\*\*/g, "").trim();
    navigator.clipboard?.writeText(plain).then(() => showToast("കോപ്പി ചെയ്തു 📋")).catch(() => showToast("കോപ്പി ചെയ്യാൻ കഴിഞ്ഞില്ല"));
  });
  row.appendChild(bubble);

  chatMessages.appendChild(row);
  scrollChatBottom();

  if (autoPlay && settings.autoSpeak) {
    speakText(replyText, spBtn);
  }
  return spBtn;
}

// Synchronized instant result + streaming voice reveal (~550ms TTFA, 0.0s gap between text & voice!)
async function presentAIResult(replyText, cards) {
  if (!settings.autoSpeak) {
    appendAIBubble(replyText, cards, false);
    return;
  }

  aiStatusText.textContent = "പറയുന്നു…";
  let spBtn = null;
  let revealed = false;
  let audioStarted = false;

  await new Promise((resolve) => {
    const reveal = (playingNow) => {
      if (revealed) return;
      revealed = true;
      clearTimeout(safetyTimer);
      spBtn = appendAIBubble(replyText, cards, false);
      activeSpeakBtn = spBtn;
      spBtn.classList.add("speaking");
      spBtn.textContent = playingNow ? "⏹ നിർത്തുക" : "⏳ ശബ്ദം…";
      resolve();
    };

    const safetyTimer = setTimeout(() => reveal(false), 1300);

    speakStreamed(replyText, {
      settings,
      onFirstAudio: () => {
        audioStarted = true;
        if (!revealed) {
          reveal(true);
        } else if (spBtn && activeSpeakBtn === spBtn) {
          spBtn.textContent = "⏹ നിർത്തുക";
        }
      },
      onEnd: () => {
        if (!revealed) reveal(false);
        resetSpeakBtn();
      },
      onError: () => {
        if (!revealed) reveal(false);
        resetSpeakBtn();
        if (!audioStarted) showToast("ശബ്ദം പ്ലേ ചെയ്യാൻ കഴിഞ്ഞില്ല — 🔊 അമർത്തി ഒരിക്കൽ കൂടി നോക്കൂ.");
      }
    });
  });
}

function buildCardsStack(cards) {
  if (!cards) return null;
  const hasAny =
    (cards.products && cards.products.length) ||
    (cards.quotations && cards.quotations.length) ||
    (cards.sales && cards.sales.length);
  if (!hasAny) return null;

  const stack = document.createElement("div");
  stack.className = "cards-stack";

  for (const item of cards.products || []) {
    stack.appendChild(createProductCard(item));
  }
  for (const q of cards.quotations || []) {
    stack.appendChild(createQuotationCard(q));
  }
  for (const s of cards.sales || []) {
    stack.appendChild(createSalesCard(s));
  }
  return stack;
}

function createProductCard(item) {
  const card = document.createElement("article");
  card.className = "data-card";
  const inStock = Number(item.balance) > 0;
  card.innerHTML = `
    <div class="card-head">
      <div>
        <div class="card-title">${esc(item.item_name || item.item_code)}</div>
        <div class="card-sub">Code: <b>${esc(item.item_code)}</b> • ${esc(item.department)} • GST ${num(item.gst_percent)}%</div>
      </div>
      <span class="stock-badge ${inStock ? "ok" : "out"}">${inStock ? `Stock: ${num(item.balance)}` : "Out of Stock"}</span>
    </div>
    <div class="price-grid">
      <div class="price-box highlight">
        <div class="price-lbl">Price 1</div>
        <div class="price-val">${money(item.price1_gst)}</div>
        <div class="price-gst-sub">Excl: ${money(item.price1)}</div>
      </div>
      <div class="price-box">
        <div class="price-lbl">Price 2</div>
        <div class="price-val">${money(item.price2_gst)}</div>
        <div class="price-gst-sub">Excl: ${money(item.price2)}</div>
      </div>
      <div class="price-box">
        <div class="price-lbl">Price 3</div>
        <div class="price-val">${money(item.price3_gst)}</div>
        <div class="price-gst-sub">Excl: ${money(item.price3)}</div>
      </div>
    </div>
    <div class="cost-row">
      <span>Landing: <b>${money(item.landing)}</b> (Excl: ${money(item.landing_before_gst)})</span>
      <span>Purchase: <b>${money(item.purchase_price_gst)}</b> (Excl: ${money(item.purchase_price)})</span>
    </div>
    <div class="disc-bar">
      <div class="disc-btns">
        <span class="disc-lbl">Discount:</span>
        <button class="disc-pill" type="button" data-d="5">5%</button>
        <button class="disc-pill" type="button" data-d="10">10%</button>
        <button class="disc-pill" type="button" data-d="15">15%</button>
        <button class="disc-pill" type="button" data-d="20">20%</button>
        <button class="disc-pill" type="button" data-d="30">30%</button>
        <button class="disc-pill" type="button" data-d="50">50%</button>
        <button class="disc-pill" type="button" data-open="1">Full Details →</button>
      </div>
      <div class="disc-result hidden"></div>
    </div>
  `;

  const resultBox = card.querySelector(".disc-result");
  card.querySelectorAll(".disc-pill[data-d]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const d = Number(btn.dataset.d);
      const already = btn.classList.contains("active");
      card.querySelectorAll(".disc-pill[data-d]").forEach((b) => b.classList.remove("active"));
      if (already) {
        resultBox.classList.add("hidden");
        return;
      }
      btn.classList.add("active");
      const mult = 1 - d / 100;
      const d1 = round2(item.price1_gst * mult);
      const d2 = round2(item.price2_gst * mult);
      const d3 = round2(item.price3_gst * mult);
      const belowLanding = item.landing > 0 && d1 < item.landing;
      resultBox.innerHTML = `
        <div><strong>${d}% Discount (Incl. GST):</strong></div>
        <div>Price 1: <b>${money(d1)}</b> • Price 2: <b>${money(d2)}</b> • Price 3: <b>${money(d3)}</b></div>
        ${belowLanding ? `<div class="disc-warn">⚠️ ശ്രദ്ധിക്കുക: ഇത് Landing വില (${money(item.landing)}) നേക്കാൾ കുറവാണ്!</div>` : ""}
      `;
      resultBox.classList.remove("hidden");
    });
  });

  card.querySelector(".disc-pill[data-open]")?.addEventListener("click", () => openProductSheet(item));
  return card;
}

function createQuotationCard(q) {
  const card = document.createElement("article");
  card.className = "data-card";
  const qNo = `${q.series_code ? q.series_code + "-" : ""}${q.quotation_number ?? q.id}`;
  const itemsHtml = Array.isArray(q._items) && q._items.length
    ? `<div class="card-items-list">${q._items.slice(0, 12).map((it) => `
        <div class="card-item-row">
          <span>${esc(it.item_name || it.item_code)} × ${num(it.quantity)}</span>
          <b>${money((Number(it.sales_price_gst) || Number(it.price) || 0) * (Number(it.quantity) || 1))}</b>
        </div>`).join("")}${q._items.length > 12 ? `<div class="card-sub">+ ${q._items.length - 12} more items</div>` : ""}</div>`
    : `<button class="card-action-link" type="button">📋 ഐറ്റംസ് കാണിക്കൂ</button>`;

  card.innerHTML = `
    <div class="card-head">
      <div>
        <div class="card-title">Quotation #${esc(qNo)} — ${esc(q.customer_name || "Customer")}</div>
        <div class="card-sub">Date: ${esc(q.quotation_date || "—")} • Ph: ${esc(q.customer_mobile || "—")} • By: ${esc(q.salesman || q.created_by || "—")}</div>
      </div>
      <span class="stock-badge info">${esc(q.status || "OPEN")}</span>
    </div>
    <div class="cost-row" style="padding-top:10px;">
      <span>Total Amount: <b style="color:#86efac;font-size:15px;">${money(q.total_amount)}</b></span>
      <span>Converted: <b>${q.converted ? "Yes" : "No"}</b></span>
    </div>
    ${q.remark ? `<div class="note-box">📝 <strong>Note:</strong> ${esc(q.remark)}</div>` : ""}
    ${q.follow_up ? `<div class="note-box">🔔 <strong>Follow-up:</strong> ${esc(q.follow_up)}</div>` : ""}
    ${itemsHtml}
  `;

  card.querySelector(".card-action-link")?.addEventListener("click", () => {
    submitTextMessage(`Quotation number ${q.quotation_number} ലെ എല്ലാ ഐറ്റംസും കാണിക്കൂ`);
  });
  return card;
}

function createSalesCard(s) {
  const card = document.createElement("article");
  card.className = "data-card";
  const sNo = `${s.series_code ? s.series_code + "-" : ""}${s.sales_number ?? s.invoice_number ?? s.id}`;
  const hasBal = Number(s.balance_amount) > 0;
  const itemsHtml = Array.isArray(s._items) && s._items.length
    ? `<div class="card-items-list">${s._items.slice(0, 12).map((it) => `
        <div class="card-item-row">
          <span>${esc(it.item_name || it.item_code)} × ${num(it.quantity)}</span>
          <b>${money((Number(it.sales_price_gst) || Number(it.price) || 0) * (Number(it.quantity) || 1))}</b>
        </div>`).join("")}</div>`
    : `<button class="card-action-link" type="button">📋 ബിൽ ഐറ്റംസ് കാണിക്കൂ</button>`;

  card.innerHTML = `
    <div class="card-head">
      <div>
        <div class="card-title">Bill #${esc(sNo)} — ${esc((s.customer_name || "").trim() || "Walk-in Customer")}</div>
        <div class="card-sub">Date: ${esc(s.bill_date || "—")} • Ph: ${esc(s.customer_mobile || "—")} • ${esc(s.payment_type || "CASH")}</div>
      </div>
      <span class="stock-badge ${hasBal ? "out" : "ok"}">${hasBal ? `Bal: ${money(s.balance_amount)}` : "Paid"}</span>
    </div>
    <div class="cost-row" style="padding-top:10px;">
      <span>Bill Total: <b style="color:#7dd3fc;font-size:15px;">${money(s.invoice_amount)}</b></span>
      <span>Paid: <b>${money(s.paid_amount)}</b></span>
    </div>
    ${itemsHtml}
  `;

  card.querySelector(".card-action-link")?.addEventListener("click", () => {
    submitTextMessage(`Sales bill number ${s.sales_number} ലെ ഐറ്റംസ് കാണിക്കൂ`);
  });
  return card;
}

// ============================================================
// SEND TEXT OR VOICE MESSAGE TO AI
// ============================================================
function setBusy(busy, statusText = "") {
  isBusy = busy;
  btnSendText.disabled = busy;
  btnMic.disabled = busy;
  if (busy) {
    aiStatusBar.classList.remove("hidden");
    aiStatusText.textContent = statusText || "പരിശോധിക്കുന്നു…";
  } else {
    aiStatusBar.classList.add("hidden");
  }
}

async function submitTextMessage(text, fromVoice = false) {
  const clean = String(text || "").trim();
  if (!clean || isBusy) return;
  unlockAudio();
  stopSpeaking();
  chatInput.value = "";
  updateComposerButtons();
  appendUserBubble(clean, fromVoice);
  setBusy(true, "AI ആലോചിക്കുന്നു…");

  try {
    const res = await agent.sendMessage({
      text: clean,
      onStatus: (st) => { aiStatusText.textContent = st; }
    });
    await presentAIResult(res.text, res.cards);
  } catch (err) {
    console.error(err);
    appendAIBubble(`ക്ഷമിക്കണം, ഒരു പിശക് സംഭവിച്ചു:\n**${err.message || err}**\n\nഇന്റർനെറ്റ് കണക്ഷൻ പരിശോധിച്ച് വീണ്ടും ശ്രമിക്കുക.`, null);
  } finally {
    setBusy(false);
  }
}

async function submitVoiceAudio(audioBase64, mimeType) {
  if (isBusy) return;
  stopSpeaking();
  const userRow = appendUserBubble("🎙️ ശബ്ദം അയച്ചു…", true);
  setBusy(true, "നിങ്ങൾ പറഞ്ഞത് മനസ്സിലാക്കുന്നു…");

  try {
    const res = await agent.sendMessage({
      audioBase64,
      audioMimeType: mimeType,
      onStatus: (st) => { aiStatusText.textContent = st; }
    });
    if (res.heardTranscript) {
      const txtEl = userRow.querySelector(".user-msg-text");
      if (txtEl) txtEl.textContent = res.heardTranscript;
    }
    await presentAIResult(res.text, res.cards);
  } catch (err) {
    console.error(err);
    appendAIBubble(`ക്ഷമിക്കണം, ശബ്ദം പ്രോസസ്സ് ചെയ്യാൻ കഴിഞ്ഞില്ല:\n**${err.message || err}**`, null);
  } finally {
    setBusy(false);
  }
}

// ============================================================
// VOICE RECORDING FLOW (NATIVE ANDROID + WEB FALLBACK)
// ============================================================
function startRecordingUI(label = "കേൾക്കുന്നു… സംസാരിക്കൂ") {
  isRecording = true;
  recStartTime = Date.now();
  recLabel.textContent = label;
  recTimer.textContent = "0:00";
  composerDock.classList.add("hidden");
  recordingBar.classList.remove("hidden");
  clearInterval(recTimerInterval);
  recTimerInterval = setInterval(() => {
    const secs = Math.floor((Date.now() - recStartTime) / 1000);
    const m = Math.floor(secs / 60);
    const s = String(secs % 60).padStart(2, "0");
    recTimer.textContent = `${m}:${s}`;
    if (secs >= 45) stopAndSendVoice(); // auto-stop at 45s
  }, 300);
}

function stopRecordingUI() {
  isRecording = false;
  clearInterval(recTimerInterval);
  recordingBar.classList.add("hidden");
  composerDock.classList.remove("hidden");
}

async function startVoiceCapture() {
  if (isBusy || isRecording) return;
  unlockAudio();
  stopSpeaking();

  const useLiveStt = settings.voiceMode === "live-stt";

  // 1. NATIVE ANDROID APK PATH
  const androidBridge = getAndroidBridge();
  if (androidBridge) {
    if (useLiveStt && typeof androidBridge.startLiveSpeech === "function") {
      startRecordingUI("മലയാളത്തിൽ സംസാരിക്കൂ…");
      btnRecSend.classList.add("hidden");
      androidBridge.startLiveSpeech("ml-IN");
      return;
    }
    if (typeof androidBridge.startAudioRecording === "function") {
      btnRecSend.classList.remove("hidden");
      startRecordingUI("സംസാരിക്കൂ… കഴിഞ്ഞാൽ 'അയയ്ക്കൂ' അമർത്തൂ");
      androidBridge.startAudioRecording();
      return;
    }
  }

  // 2. iPHONE SAFARI / ANDROID CHROME / DESKTOP BROWSER PATH
  if (useLiveStt && ("webkitSpeechRecognition" in window || "SpeechRecognition" in window)) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    webSpeechRec = new SR();
    webSpeechRec.lang = "ml-IN";
    webSpeechRec.interimResults = true;
    webSpeechRec.onresult = (e) => {
      const transcript = Array.from(e.results).map((r) => r[0].transcript).join(" ");
      recLabel.textContent = transcript || "കേൾക്കുന്നു…";
      if (e.results[e.results.length - 1].isFinal) {
        stopRecordingUI();
        submitTextMessage(transcript, true);
      }
    };
    webSpeechRec.onerror = () => { stopRecordingUI(); showToast("Live Speech ലഭിച്ചില്ല. Smart AI Audio ഉപയോഗിക്കൂ."); };
    webSpeechRec.onend = () => { if (isRecording) stopRecordingUI(); };
    btnRecSend.classList.add("hidden");
    startRecordingUI("മലയാളത്തിൽ സംസാരിക്കൂ…");
    webSpeechRec.start();
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast("Microphone requires HTTPS.");
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    webAudioChunks = [];
    const mime = pickBestAudioMime();
    try {
      webMediaRecorder = mime
        ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 24000 })
        : new MediaRecorder(stream, { audioBitsPerSecond: 24000 });
    } catch {
      webMediaRecorder = mime
        ? new MediaRecorder(stream, { mimeType: mime })
        : new MediaRecorder(stream);
    }
    webMediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) webAudioChunks.push(e.data); };
    webMediaRecorder.start(250);
    btnRecSend.classList.remove("hidden");
    startRecordingUI("സംസാരിക്കൂ… കഴിഞ്ഞാൽ 'അയയ്ക്കൂ' അമർത്തൂ");
  } catch (err) {
    showToast("Microphone permission നൽകുക.");
  }
}

function cancelVoiceCapture() {
  if (!isRecording) return;
  const androidBridge = getAndroidBridge();
  if (androidBridge) {
    try { androidBridge.cancelAudioRecording(); } catch {}
    try { androidBridge.stopLiveSpeech(); } catch {}
  }
  if (webSpeechRec) {
    try { webSpeechRec.abort(); } catch {}
    webSpeechRec = null;
  }
  if (webMediaRecorder) {
    try {
      webMediaRecorder.onstop = null;
      webMediaRecorder.stream.getTracks().forEach((t) => t.stop());
      if (webMediaRecorder.state !== "inactive") webMediaRecorder.stop();
    } catch {}
    webMediaRecorder = null;
  }
  stopRecordingUI();
}

function stopAndSendVoice() {
  if (!isRecording) return;
  unlockAudio();
  const androidBridge = getAndroidBridge();
  if (androidBridge) {
    androidBridge.stopAudioRecording();
    return;
  }
  if (webMediaRecorder) {
    const mr = webMediaRecorder;
    webMediaRecorder = null;
    mr.onstop = () => {
      try { mr.stream.getTracks().forEach((t) => t.stop()); } catch {}
      const rawMime = webAudioChunks[0]?.type || mr.mimeType || (isIOS ? "audio/mp4" : "audio/webm");
      const cleanMime = normalizeGeminiAudioMime(rawMime);
      const blob = new Blob(webAudioChunks, { type: cleanMime });
      webAudioChunks = [];
      stopRecordingUI();
      if (blob.size < 250) {
        showToast("ശബ്ദം വളരെ കുറവാണ്. വീണ്ടും സംസാരിക്കൂ.");
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () => {
        const b64 = String(reader.result || "").split(",")[1] || "";
        if (b64) submitVoiceAudio(b64, cleanMime);
      };
      reader.readAsDataURL(blob);
    };
    try {
      if (mr.state !== "inactive") mr.stop();
    } catch {
      stopRecordingUI();
    }
  }
}

// ============================================================
// PRODUCTS CATALOG TAB (INSTANT 20,000+ BROWSER)
// ============================================================
function refreshProductList(resetLimit = true) {
  if (resetLimit) prodRenderLimit = 60;
  const q = prodSearchInput.value.trim();
  btnProdClear.classList.toggle("hidden", !q);

  const res = localSearchProducts(q, {
    department: prodDept,
    in_stock_only: prodStockFilter === "in",
    out_of_stock_only: prodStockFilter === "out",
    low_stock_only: prodStockFilter === "low",
    limit: 50000
  });

  lastProdMatches = res.items;
  prodCountLabel.textContent = `${num(res.totalMatches)} items`;
  renderProductChunk();
}

function renderProductChunk() {
  if (!lastProdMatches.length) {
    productList.innerHTML = `<div style="text-align:center;padding:42px 16px;color:var(--muted);">No matching products found.</div>`;
    return;
  }

  const slice = lastProdMatches.slice(0, prodRenderLimit);
  const frag = document.createDocumentFragment();
  for (const item of slice) {
    const inStock = item.balance > 0;
    const row = document.createElement("div");
    row.className = "prod-row";
    row.innerHTML = `
      <div class="prod-row-top">
        <div>
          <div class="prod-row-name">${esc(item.item_name || item.item_code)}</div>
          <div class="prod-row-meta">${esc(item.item_code)} • ${esc(item.department)} • GST ${num(item.gst_percent)}%</div>
        </div>
        <span class="stock-badge ${inStock ? "ok" : "out"}">${inStock ? num(item.balance) : "0"}</span>
      </div>
      <div class="prod-row-prices">
        <span>P1: <b>${money(item.price1_gst)}</b></span>
        <span>P2: <b>${money(item.price2_gst)}</b></span>
        <span>P3: <b>${money(item.price3_gst)}</b></span>
        <span>Land: <b>${money(item.landing)}</b></span>
      </div>
    `;
    row.addEventListener("click", () => openProductSheet(item));
    frag.appendChild(row);
  }

  productList.innerHTML = "";
  productList.appendChild(frag);

  if (lastProdMatches.length > prodRenderLimit) {
    const moreBtn = document.createElement("button");
    moreBtn.className = "load-more-btn";
    moreBtn.type = "button";
    moreBtn.textContent = `Load More (${num(lastProdMatches.length - prodRenderLimit)} remaining)`;
    moreBtn.addEventListener("click", () => {
      prodRenderLimit += 100;
      renderProductChunk();
    });
    productList.appendChild(moreBtn);
  }
}

// ============================================================
// PRODUCT DETAIL & LIVE DISCOUNT CALCULATOR SHEET
// ============================================================
function openProductSheet(item) {
  currentSheetProduct = item;
  sheetProdName.textContent = item.item_name || item.item_code;
  sheetProdMeta.textContent = `Code: ${item.item_code} • ${item.department} • HSN: ${item.hsn_code || "—"} • GST: ${num(item.gst_percent)}%`;

  const inStock = item.balance > 0;
  sheetProdBody.innerHTML = `
    <table class="detail-table">
      <tbody>
        <tr><th>Balance Stock</th><td style="color:${inStock ? "#86efac" : "#fca5a5"}">${inStock ? num(item.balance) + " available" : "Out of stock (" + num(item.balance) + ")"}</td></tr>
        <tr><th>Price 1 (Incl. GST)</th><td>${money(item.price1_gst)} <span style="color:var(--muted);font-weight:500;">(Excl: ${money(item.price1)})</span></td></tr>
        <tr><th>Price 2 (Incl. GST)</th><td>${money(item.price2_gst)} <span style="color:var(--muted);font-weight:500;">(Excl: ${money(item.price2)})</span></td></tr>
        <tr><th>Price 3 (Incl. GST)</th><td>${money(item.price3_gst)} <span style="color:var(--muted);font-weight:500;">(Excl: ${money(item.price3)})</span></td></tr>
        <tr><th>Landing Cost</th><td>${money(item.landing)} <span style="color:var(--muted);font-weight:500;">(Excl: ${money(item.landing_before_gst)})</span></td></tr>
        <tr><th>Purchase Price</th><td>${money(item.purchase_price_gst)} <span style="color:var(--muted);font-weight:500;">(Excl: ${money(item.purchase_price)})</span></td></tr>
        <tr><th>Barcode</th><td>${esc(item.barcode || "—")}</td></tr>
        <tr><th>Min / Max Qty</th><td>${num(item.minimum_qty)} / ${num(item.maximum_qty)}</td></tr>
      </tbody>
    </table>

    <button id="btnAskAiItem" class="action-btn primary" type="button">💬 ഈ ഐറ്റത്തെക്കുറിച്ച് AI-യോട് ചോദിക്കാം</button>
  `;

  document.getElementById("btnAskAiItem").addEventListener("click", () => {
    closeProductSheet();
    switchTab("chat");
    submitTextMessage(`${item.item_name} വില എത്ര?`);
  });

  productSheetBackdrop.classList.remove("hidden");
}

function closeProductSheet() {
  productSheetBackdrop.classList.add("hidden");
}

// ============================================================
// TABS & SETTINGS
// ============================================================
function switchTab(tab) {
  document.querySelectorAll(".nav-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  document.getElementById("viewChat").classList.toggle("active", tab === "chat");
  document.getElementById("viewProducts").classList.toggle("active", tab === "products");
  if (tab === "products") {
    refreshProductList(true);
  }
}

function syncSettingsUI() {
  setAutoSpeak.checked = Boolean(settings.autoSpeak);
  setVoiceMode.value = settings.voiceMode || "ai-audio";
  setLanguage.value = settings.defaultLanguage || "ml-en";
  autoSpeakIcon.textContent = settings.autoSpeak ? "🔊" : "🔇";
  btnAutoSpeak.classList.toggle("active", Boolean(settings.autoSpeak));

  const meta = getCatalogMeta();
  const when = meta.syncedAt ? new Date(meta.syncedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "Not synced yet";
  setSyncInfo.textContent = `${num(meta.count)} products loaded • Last synced: ${when}`;
}

function updateComposerButtons() {
  const hasText = chatInput.value.trim().length > 0;
  btnSendText.classList.toggle("hidden", !hasText);
}

// ============================================================
// EVENT WIRING & INITIALIZATION
// ============================================================
chatInput.addEventListener("input", updateComposerButtons);

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  submitTextMessage(chatInput.value);
});

async function submitScannedImage(imageBase64, mimeType, previewDataUrl, promptText) {
  if (isBusy) return;
  stopSpeaking();
  switchTab("chat");

  const row = document.createElement("div");
  row.className = "msg-row user";
  row.innerHTML = `
    <div class="bubble">
      <div class="bubble-voice-tag">📷 Camera Scan</div>
      ${previewDataUrl ? `<img src="${previewDataUrl}" alt="Scanned item" class="user-img-preview" />` : ""}
      <p class="user-msg-text">${esc(promptText || "കോഡ് / പ്രോഡക്റ്റ് പരിശോധിക്കുന്നു…")}</p>
    </div>
  `;
  chatMessages.appendChild(row);
  scrollChatBottom();

  setBusy(true, "ക്യാമറ ഫോട്ടോ പരിശോധിക്കുന്നു…");
  try {
    const res = await agent.sendMessage({
      text: promptText,
      imageBase64,
      imageMimeType: mimeType,
      onStatus: (st) => { aiStatusText.textContent = st; }
    });
    await presentAIResult(res.text, res.cards);
  } catch (err) {
    console.error(err);
    appendAIBubble(`ക്ഷമിക്കണം, ഫോട്ടോ പരിശോധിക്കാൻ കഴിഞ്ഞില്ല:\n**${err.message || err}**`, null);
  } finally {
    setBusy(false);
  }
}

const cameraScanner = createCameraScanner({
  onScanImage: (b64, mime, previewUrl, promptText) => {
    submitScannedImage(b64, mime, previewUrl, promptText);
  },
  onScanCode: (rawCode, promptText) => {
    showToast(`✅ കോഡ് സ്കാൻ ചെയ്തു: ${rawCode}`);
    switchTab("chat");
    submitTextMessage(`Code ${rawCode} — ${promptText}`, false);
  },
  onToast: showToast
});

const tagScanner = createTagScanner({ onToast: showToast });
btnTagScanner?.addEventListener("click", () => {
  stopSpeaking();
  tagScanner.open();
});

const btnPhotoStudio = document.getElementById("btnPhotoStudio");
btnPhotoStudio?.addEventListener("click", () => {
  stopSpeaking();
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "VAJRA_OPEN_STUDIO" }, "*");
    }
  } catch {}
});

btnCamera?.addEventListener("click", () => cameraScanner.open());

btnMic.addEventListener("click", () => startVoiceCapture());
btnRecCancel.addEventListener("click", () => cancelVoiceCapture());
btnRecSend.addEventListener("click", () => stopAndSendVoice());

btnAutoSpeak.addEventListener("click", () => {
  settings = saveSettings({ autoSpeak: !settings.autoSpeak });
  syncSettingsUI();
  showToast(settings.autoSpeak ? "🔊 Auto Voice Reply ON" : "🔇 Auto Voice Reply OFF");
});

btnNewChat.addEventListener("click", () => {
  stopSpeaking();
  agent.clearHistory();
  renderWelcomeHero();
  showToast("പുതിയ ചാറ്റ് തുടങ്ങി ✨");
});

btnSettings.addEventListener("click", () => {
  syncSettingsUI();
  settingsBackdrop.classList.remove("hidden");
});

btnCloseSettings.addEventListener("click", () => settingsBackdrop.classList.add("hidden"));
settingsBackdrop.addEventListener("click", (e) => {
  if (e.target === settingsBackdrop) settingsBackdrop.classList.add("hidden");
});

setAutoSpeak.addEventListener("change", () => {
  settings = saveSettings({ autoSpeak: setAutoSpeak.checked });
  syncSettingsUI();
});

setVoiceMode.addEventListener("change", () => {
  settings = saveSettings({ voiceMode: setVoiceMode.value });
  showToast("Voice engine updated");
});

setLanguage.addEventListener("change", () => {
  settings = saveSettings({ defaultLanguage: setLanguage.value });
  showToast("Language preference saved");
});

btnForceSync.addEventListener("click", async () => {
  btnForceSync.disabled = true;
  btnForceSync.textContent = "Syncing live stock…";
  try {
    clearMemoryCaches();
    const items = await syncCatalogFromSupabase();
    showToast(`✅ Synced ${num(items.length)} live products!`);
    syncSettingsUI();
    if (document.getElementById("viewProducts").classList.contains("active")) {
      refreshProductList(true);
    }
  } catch (e) {
    showToast("Sync failed: " + e.message);
  } finally {
    btnForceSync.disabled = false;
    btnForceSync.textContent = "Sync Live Stock Now";
  }
});

syncPill.addEventListener("click", () => {
  clearMemoryCaches();
  syncCatalogFromSupabase()
    .then((items) => showToast(`✅ Refreshed ${num(items.length)} live items`))
    .catch((e) => showToast("Sync error: " + e.message));
});

// Bottom nav
document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

// Products filters
let prodDebounce = null;
prodSearchInput.addEventListener("input", () => {
  clearTimeout(prodDebounce);
  prodDebounce = setTimeout(() => refreshProductList(true), 120);
});

btnProdClear.addEventListener("click", () => {
  prodSearchInput.value = "";
  refreshProductList(true);
  prodSearchInput.focus();
});

document.getElementById("deptFilters").addEventListener("click", (e) => {
  const pill = e.target.closest(".pill[data-dept]");
  if (!pill) return;
  prodDept = pill.dataset.dept;
  document.querySelectorAll("#deptFilters .pill").forEach((p) => p.classList.toggle("active", p === pill));
  refreshProductList(true);
});

document.getElementById("stockFilters").addEventListener("click", (e) => {
  const pill = e.target.closest(".pill[data-stock]");
  if (!pill) return;
  prodStockFilter = pill.dataset.stock;
  document.querySelectorAll("#stockFilters .pill").forEach((p) => p.classList.toggle("active", p === pill));
  refreshProductList(true);
});

btnCloseProductSheet.addEventListener("click", closeProductSheet);
productSheetBackdrop.addEventListener("click", (e) => {
  if (e.target === productSheetBackdrop) closeProductSheet();
});

// Catalog live sync status indicator
onCatalogStatus((st) => {
  if (st.state === "syncing") {
    syncDot.className = "dot syncing";
    syncText.textContent = st.count ? `Syncing… ${num(st.count)} items` : "Loading live stock…";
  } else if (st.state === "cached" || st.state === "ready") {
    syncDot.className = "dot";
    syncText.textContent = `${num(st.count)} Items Live`;
    if (document.getElementById("viewProducts").classList.contains("active")) {
      refreshProductList(false);
    }
  }
});

// Boot immediately with ZERO login!
syncSettingsUI();
renderWelcomeHero();
initCatalog().catch((err) => {
  console.error("Catalog sync error:", err);
  syncDot.className = "dot error";
  syncText.textContent = "Tap to retry sync";
});
