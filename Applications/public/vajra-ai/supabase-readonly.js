// VAJRA AI — Strictly READ-ONLY Supabase Engine & Local IndexedDB Product Cache (v14)
// SAFETY GUARANTEE: This module ONLY issues HTTP GET requests. It NEVER modifies, inserts, updates, or deletes any data.
// 100% Aligned with active D:\LOGIN pages: dashboard, newsoq, sales_return, purchase, purchase_order_pending, paymentreceipt, credit, stockledger, crm, gstreport.

import { loadSettings } from "./config.js";

const IDB_NAME = "VajraAIReadOnlyCache";
const IDB_STORE = "catalog";
const IDB_KEY = "stock_balance_view_v1";

let memoryCatalog = null;
let lastSyncTime = null;
let syncPromise = null;
let catalogListeners = [];

// 2-minute in-memory cache for canonical credit ledger (avoids re-fetching 21,000 customers on repeated questions)
let creditCache = null; // { accounts: Map, fetchedAt: number, to: string }
let creditLoadPromise = null;

export function onCatalogStatus(fn) {
  catalogListeners.push(fn);
}

function emitCatalogStatus(status) {
  for (const fn of catalogListeners) {
    try { fn(status); } catch {}
  }
}

export function clearMemoryCaches() {
  creditCache = null;
}

// ============================================================
// STRICTLY READ-ONLY HTTP GET HELPER (NO POST/PATCH/PUT/DELETE)
// Uses logged-in VAJRA ERP Neon Auth JWT when available so Supervisor
// & Owner RLS tables (damage, shift closing, workboard, PO, returns) work seamlessly!
// ============================================================
function getActiveAuthToken() {
  try {
    const stores = [window.localStorage, window.sessionStorage];
    for (const st of stores) {
      if (!st) continue;
      const direct = st.getItem("vajra_neon_access_token");
      if (direct && direct.length > 20) return direct;
    }
  } catch {}
  return "";
}

async function sbGet(pathAndQuery, extraHeaders = {}) {
  const cfg = loadSettings();
  const base = (cfg.neonDataApiUrl || "").replace(/\/+$/, "");
  const url = `${base}/${pathAndQuery}`;
  const bearer = getActiveAuthToken();
  const headers = {
    Accept: "application/json",
    ...extraHeaders
  };
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  const res = await fetch(url, {
    method: "GET",
    headers
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Neon read error (${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  const contentRange = res.headers.get("content-range") || "";
  return { data, contentRange };
}

// Fast parallel pagination using Content-Range exact count
async function sbFetchAllParallel(pathAndQuery, maxRows = 30000, concurrency = 6) {
  const pageSize = 1000;
  const first = await sbGet(pathAndQuery, { Range: `0-${pageSize - 1}`, Prefer: "count=exact" });
  const rows = Array.isArray(first.data) ? [...first.data] : [];
  const m = first.contentRange.match(/\/(\d+)$/);
  const total = m ? Math.min(Number(m[1]), maxRows) : rows.length;
  if (rows.length < pageSize || total <= pageSize) return rows;

  const offsets = [];
  for (let off = pageSize; off < total; off += pageSize) offsets.push(off);
  for (let i = 0; i < offsets.length; i += concurrency) {
    const batch = offsets.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map((off) => sbGet(pathAndQuery, { Range: `${off}-${off + pageSize - 1}` }).then((r) => r.data || []))
    );
    for (const chunk of results) rows.push(...chunk);
  }
  return rows;
}

async function sbFetchByIdChunks(table, select, idField, ids, chunkSize = 350) {
  const cleanIds = [...new Set((ids || []).filter((id) => id !== null && id !== undefined && id !== ""))];
  if (!cleanIds.length) return [];
  const chunks = [];
  for (let i = 0; i < cleanIds.length; i += chunkSize) {
    chunks.push(cleanIds.slice(i, i + chunkSize));
  }
  const all = [];
  for (let i = 0; i < chunks.length; i += 4) {
    const batch = chunks.slice(i, i + 4);
    const res = await Promise.all(
      batch.map((ch) =>
        sbGet(`${table}?select=${select}&${idField}=in.(${ch.join(",")})&limit=5000`)
          .then((r) => r.data || [])
          .catch(() => [])
      )
    );
    for (const arr of res) all.push(...arr);
  }
  return all;
}

function sanitizeIlike(value) {
  return String(value || "")
    .replace(/[%*(),"']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getTodayIST() {
  const now = new Date();
  const ist = new Date(now.getTime() + (5.5 * 60 * 60 * 1000) + (now.getTimezoneOffset() * 60 * 1000));
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, "0");
  const d = String(ist.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// ============================================================
// INDEXEDDB CACHE FOR INSTANT 20,000+ PRODUCT LOADING
// ============================================================
function openDb() {
  return new Promise((resolve) => {
    if (typeof window === "undefined" || !window.indexedDB) return resolve(null);
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function readCachedCatalog() {
  try {
    const db = await openDb();
    if (!db) return null;
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function writeCachedCatalog(items, syncedAt) {
  try {
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put({ items, syncedAt }, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {}
}

// Normalize a product row with exact Vajra billing formulas
export function enrichProduct(raw) {
  const gst = Number(raw.gst_percent) || 0;
  const mult = 1 + gst / 100;
  const p1 = Number(raw.price1) || 0;
  const p2 = Number(raw.price2) || 0;
  const p3 = Number(raw.price3) || 0;
  const p1Gst = raw.price1_gst != null && Number(raw.price1_gst) > 0 ? Number(raw.price1_gst) : round2(p1 * mult);
  const p2Gst = raw.price2_gst != null && Number(raw.price2_gst) > 0 ? Number(raw.price2_gst) : round2(p2 * mult);
  const p3Gst = raw.price3_gst != null && Number(raw.price3_gst) > 0 ? Number(raw.price3_gst) : round2(p3 * mult);
  const landingIncl = Number(raw.landing) || 0;
  const landingBeforeGst = gst > 0 ? round2(landingIncl / mult) : round2(landingIncl);
  const purch = Number(raw.purchase_price) || 0;
  const purchGst = raw.purchase_price_gst != null && Number(raw.purchase_price_gst) > 0
    ? Number(raw.purchase_price_gst)
    : round2(purch * mult);
  const code = String(raw.item_code || "").trim();
  const name = String(raw.item_name || "").trim();
  const barcode = String(raw.barcode || "").trim();
  const dept = String(raw.department || "ALL").trim().toUpperCase();

  return {
    item_code: code,
    item_name: name,
    barcode,
    department: dept,
    hsn_code: String(raw.hsn_code || "").trim(),
    gst_percent: gst,
    price1: round2(p1),
    price1_gst: round2(p1Gst),
    price2: round2(p2),
    price2_gst: round2(p2Gst),
    price3: round2(p3),
    price3_gst: round2(p3Gst),
    landing: round2(landingIncl),
    landing_before_gst: landingBeforeGst,
    purchase_price: round2(purch),
    purchase_price_gst: round2(purchGst),
    balance: Number(raw.balance) || 0,
    minimum_qty: Number(raw.minimum_qty) || 0,
    maximum_qty: Number(raw.maximum_qty) || 0,
    _search: normalizeSearch(`${name} ${code} ${barcode} ${dept} ${raw.hsn_code || ""}`),
    _codeNorm: normalizeSearch(code),
    _nameNorm: normalizeSearch(name),
    _barNorm: normalizeSearch(barcode)
  };
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function normalizeSearch(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SYNONYMS = {
  "bulb": ["bulb", "led", "lamp"],
  "bulbs": ["bulb", "led"],
  "tube": ["tube", "batten", "t5", "t8"],
  "tubelight": ["batten", "tube", "led"],
  "wire": ["wire", "cable", "sqmm", "coil"],
  "cable": ["cable", "wire", "sqmm"],
  "switch": ["switch", "1way", "2way", "modular"],
  "socket": ["socket", "6a", "16a"],
  "plug": ["plug", "top"],
  "fan": ["fan", "ceiling", "exhaust", "pedestal", "wall"],
  "pipe": ["pipe", "pvc", "cpvc", "upvc", "conduit"],
  "tap": ["tap", "cock", "bib", "faucet", "mixer"],
  "bell": ["bell", "ding", "dong", "buzzer"],
  "mcb": ["mcb", "breaker", "db", "rccb", "elcb"],
  "holder": ["holder", "batten", "angle", "pendant"],
  "plate": ["plate", "frame", "cover", "modular"],
  "box": ["box", "metal", "junction", "surface", "concealed"],
  "light": ["light", "led", "panel", "spot", "flood", "strip", "profile", "downlight"],
  "watt": ["w"],
  "watts": ["w"],
  "meter": ["mtr", "m"],
  "mm": ["mm", "sqmm"],
  "inch": ["inch", "\""]
};

export async function initCatalog(forceRefresh = false) {
  if (forceRefresh) creditCache = null;
  if (!forceRefresh && !memoryCatalog) {
    const cached = await readCachedCatalog();
    if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
      memoryCatalog = cached.items;
      lastSyncTime = cached.syncedAt;
      emitCatalogStatus({ state: "cached", count: memoryCatalog.length, syncedAt: lastSyncTime });
      if (!lastSyncTime || Date.now() - lastSyncTime > 5 * 60 * 1000) {
        syncCatalogFromSupabase().catch(() => {});
      }
      return memoryCatalog;
    }
  }
  return syncCatalogFromSupabase();
}

export async function syncCatalogFromSupabase() {
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    emitCatalogStatus({ state: "syncing", count: memoryCatalog?.length || 0, syncedAt: lastSyncTime });
    const fields = "item_code,item_name,barcode,price1,price1_gst,price2,price2_gst,price3,price3_gst,landing,purchase_price,purchase_price_gst,balance,gst_percent,hsn_code,department,minimum_qty,maximum_qty";
    const rawRows = await sbFetchAllParallel(`stock_balance_view?select=${fields}&order=item_code.asc`, 50000, 5);
    const unique = new Map();
    for (const row of rawRows) {
      const item = enrichProduct(row);
      if (item.item_code) unique.set(item.item_code, item);
    }
    memoryCatalog = [...unique.values()];
    lastSyncTime = Date.now();
    await writeCachedCatalog(memoryCatalog, lastSyncTime);
    emitCatalogStatus({ state: "ready", count: memoryCatalog.length, syncedAt: lastSyncTime });
    return memoryCatalog;
  })().finally(() => {
    syncPromise = null;
  });
  return syncPromise;
}

export function getLoadedCatalog() {
  return memoryCatalog || [];
}

export function getCatalogMeta() {
  return {
    count: memoryCatalog ? memoryCatalog.length : 0,
    syncedAt: lastSyncTime,
    isSyncing: Boolean(syncPromise)
  };
}

// ============================================================
// STRICT EXACT-MATCH PRODUCT SEARCH (NO UNRELATED ITEMS!)
// ============================================================
function tokenMatchesItem(term, hay, item) {
  const numUnit = term.match(/^(\d+(?:\.\d+)?)([a-z]*)$/);
  if (numUnit) {
    const [, digits, unit] = numUnit;
    const escapedDigits = digits.replace(/\./g, "\\.");
    if (unit) {
      const reWithUnit = new RegExp(`(?:^|[^0-9])${escapedDigits}\\s*${unit}(?:$|[^a-z0-9])`);
      if (reWithUnit.test(hay)) return true;
      if (["w", "mm", "mtr", "a"].includes(unit)) {
        const reNumOnly = new RegExp(`(?:^|[^0-9])${escapedDigits}(?:$|[^0-9])`);
        if (reNumOnly.test(hay) && hay.includes(unit)) return true;
      }
      return false;
    }
    const reNum = new RegExp(`(?:^|[^0-9])${escapedDigits}(?:$|[^0-9])`);
    return reNum.test(hay);
  }

  if (hay.includes(term)) return true;
  if (item._compact && item._compact.includes(term)) return true;
  const syns = SYNONYMS[term];
  if (syns && syns.some((s) => hay.includes(s))) return true;
  return false;
}

export function localSearchProducts(query, options = {}) {
  const items = memoryCatalog || [];
  const dept = String(options.department || "").trim().toUpperCase();
  const inStockOnly = Boolean(options.in_stock_only);
  const outOfStockOnly = Boolean(options.out_of_stock_only);
  const lowStockOnly = Boolean(options.low_stock_only);
  const limit = Math.min(Math.max(Number(options.limit) || 15, 1), 60);

  let pool = items;
  if (dept && dept !== "ALL") pool = pool.filter((i) => i.department === dept);
  if (inStockOnly) pool = pool.filter((i) => i.balance > 0);
  else if (outOfStockOnly) pool = pool.filter((i) => i.balance <= 0);
  else if (lowStockOnly) {
    pool = pool.filter((i) => i.minimum_qty > 0 ? i.balance <= i.minimum_qty : (i.balance > 0 && i.balance <= 5));
  }

  const normalized = normalizeSearch(query);
  if (!normalized) {
    const sorted = [...pool];
    if (options.sort_by === "balance_desc") sorted.sort((a, b) => b.balance - a.balance);
    else if (options.sort_by === "balance_asc") sorted.sort((a, b) => a.balance - b.balance);
    else if (options.sort_by === "price_desc") sorted.sort((a, b) => b.price1_gst - a.price1_gst);
    else if (options.sort_by === "price_asc") sorted.sort((a, b) => a.price1_gst - b.price1_gst);
    return { totalMatches: sorted.length, items: sorted.slice(0, limit) };
  }

  const STOP_WORDS = new Set([
    "price", "price1", "price2", "price3", "rate", "cost", "mrp", "stock",
    "balance", "gst", "landing", "purchase", "discount", "details", "detail",
    "info", "item", "items", "product", "products", "check", "show", "give",
    "available", "availability", "how", "much", "what", "is", "the", "of", "for",
    "code", "name", "number"
  ]);

  const compactQuery = normalized
    .replace(/(\d+(?:\.\d+)?)\s*(?:watt|watts|w)\b/g, "$1w")
    .replace(/(\d+(?:\.\d+)?)\s*(?:amp|amps|a)\b/g, "$1a")
    .replace(/(\d+(?:\.\d+)?)\s*(?:mm)\b/g, "$1mm")
    .replace(/(\d+(?:\.\d+)?)\s*(?:mtr|meter|meters)\b/g, "$1mtr");

  const filteredTerms = compactQuery.split(" ").filter((t) => t && !STOP_WORDS.has(t));
  const rawTerms = filteredTerms.length > 0 ? filteredTerms : compactQuery.split(" ").filter(Boolean);
  const cleanCompact = rawTerms.join(" ");
  const gluedQuery = rawTerms.join("");
  const scored = [];

  for (const item of pool) {
    const hay = `${item._nameNorm} ${item._codeNorm} ${item._barNorm}`;
    if (!item._compact) item._compact = hay.replace(/\s+/g, "");

    const gluedExact = gluedQuery.length >= 4 && item._compact.includes(gluedQuery);
    if (!gluedExact) {
      let allMatched = true;
      for (const term of rawTerms) {
        if (!tokenMatchesItem(term, hay, item)) {
          allMatched = false;
          break;
        }
      }
      if (!allMatched) continue;
    }

    let score = 100;
    if (item._codeNorm === cleanCompact || item._codeNorm === gluedQuery) score += 2500;
    if (item._barNorm && (item._barNorm === cleanCompact || item._barNorm === gluedQuery)) score += 2300;
    if (item._nameNorm === cleanCompact) score += 2200;
    if (item._nameNorm.startsWith(cleanCompact)) score += 900;
    if (item._nameNorm.includes(cleanCompact)) score += 600;
    if (gluedExact) score += 500;

    for (const term of rawTerms) {
      if (item._codeNorm.includes(term)) score += 50;
      if (item._nameNorm.includes(term)) score += 45;
    }

    if (item.balance > 0) score += 10;
    score -= Math.min(item._nameNorm.length * 0.15, 35);
    scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score || a.item.item_name.localeCompare(b.item.item_name));

  let results = scored.map((s) => s.item);
  if (options.sort_by === "price_asc") results.sort((a, b) => a.price1_gst - b.price1_gst);
  else if (options.sort_by === "price_desc") results.sort((a, b) => b.price1_gst - a.price1_gst);
  else if (options.sort_by === "balance_desc") results.sort((a, b) => b.balance - a.balance);

  return { totalMatches: results.length, items: results.slice(0, limit) };
}

function stripInternal(item) {
  return {
    item_code: item.item_code,
    item_name: item.item_name,
    barcode: item.barcode,
    department: item.department,
    hsn_code: item.hsn_code,
    gst_percent: item.gst_percent,
    price1: item.price1,
    price1_gst: item.price1_gst,
    price2: item.price2,
    price2_gst: item.price2_gst,
    price3: item.price3,
    price3_gst: item.price3_gst,
    landing_incl_gst: item.landing,
    landing_before_gst: item.landing_before_gst,
    purchase_price: item.purchase_price,
    purchase_price_gst: item.purchase_price_gst,
    balance_stock: item.balance,
    minimum_qty: item.minimum_qty,
    maximum_qty: item.maximum_qty
  };
}

// ============================================================
// CANONICAL CUSTOMER CREDIT ENGINE (100% PORT OF D:\LOGIN\credit-balance.js)
// ============================================================
const cleanVal = (v) => String(v || "").trim();
const digitsOnly10 = (v) => cleanVal(v).replace(/\D/g, "").slice(-10);
const normName = (v) => cleanVal(v).toLowerCase().replace(/\s+/g, " ");
const normKey = (v) => cleanVal(v).toLowerCase().replace(/[-_\s]+/g, " ");
const numVal = (v) => Number(v || 0) || 0;
const isCancelledRow = (row) => {
  const cf = String(row?.is_cancelled ?? row?.cancelled ?? row?.is_canceled ?? "").trim().toLowerCase();
  const st = String(row?.status ?? row?.bill_status ?? row?.packing_status ?? "").trim().toLowerCase();
  return cf === "true" || cf === "1" || cf === "yes" || st === "cancelled" || st === "canceled" || Boolean(row?.cancelled_at);
};

function canonicalBalance(account) {
  return round2(account.billAmount + account.payments - account.receipts - account.advances - account.returns);
}

async function loadCanonicalCreditAccounts({ from = "", to = "", force = false } = {}) {
  const cacheValid =
    !force &&
    !from &&
    !to &&
    creditCache &&
    Date.now() - creditCache.fetchedAt < 2 * 60 * 1000;
  if (cacheValid) return creditCache.accounts;

  if (!from && !to && !force && creditLoadPromise) return creditLoadPromise;

  const runner = (async () => {
    const inPeriod = (date) => {
      const value = String(date || "").slice(0, 10);
      return (!from || !value || value >= from) && (!to || !value || value <= to);
    };
    const accountKey = (name, mobile) => `${digitsOnly10(mobile)}|${normName(name)}`;
    const billAmount = (row) => {
      const preserved = Number(row.credit_bill_amount);
      return cleanVal(row.salesman).toUpperCase() === "VAJRA" && Number.isFinite(preserved) && preserved >= 0
        ? preserved
        : numVal(row.invoice_amount);
    };
    const returnAmount = (row) => numVal(row.credit_adjustment_amount || row.total_return_amount);
    const acceptedReturn = (row) => row.is_accepted === true || normKey(row.approval_status) === "approved";
    const returnType = (row) => normKey(row.return_payment_type || row.settlement_mode || "");
    const classifyCash = (row) => {
      const type = normKey(row.txn_type), ref = normKey(row.reference_type);
      const text = normKey(`${row.remarks || ""} ${row.reference_type || ""}`);
      const refund = type === "payment" && (
        ref === "customer credit refund" || ref === "customer payment" ||
        text.includes("refund of customer negative credit balance") ||
        text.includes("customer credit refund") || text.includes("refund return amount")
      );
      const receipt = type === "receipt" && (
        ["sales credit", "sales pack credit", "customer credit auto", "customer credit refund"].includes(ref) ||
        text.includes("credit collection") || text.includes("auto alloc")
      );
      const advance = type === "receipt" && (
        ["customer advance", "sales order", "sales order advance", "sales order advance receipt", "sales order conversion receipt"].includes(ref) ||
        text.includes("sales order advance") || text.includes("advance received") ||
        text.includes("advance paid") || text.includes("advance credit receipt")
      );
      return refund ? "payment" : receipt ? "receipt" : advance ? "advance" : "";
    };

    const salesPath = `sales_details?select=id,bill_date,series_code,sales_number,customer_name,customer_mobile,invoice_amount,credit_bill_amount,payment_type,salesman&payment_type=in.(CREDIT,"ADVANCE CREDIT")${to ? `&bill_date=lte.${encodeURIComponent(to)}` : ""}`;
    const retPath = `sales_return_details?select=id,return_date,customer_name,customer_mobile,approval_status,is_accepted,return_payment_type,settlement_mode,credit_adjustment_amount,total_return_amount${to ? `&return_date=lte.${encodeURIComponent(to)}` : ""}`;

    // Fetch ALL 4 tables in parallel!
    const [customerRows, sales, cashRows, returns] = await Promise.all([
      sbFetchAllParallel("customers?select=name,mobile", 30000, 6).catch(() => []),
      sbFetchAllParallel(salesPath, 20000, 4),
      sbFetchAllParallel("cash_transactions?select=id,reference_id,customer_mobile,txn_date,voucher_no,txn_type,party_name,amount,remarks,reference_type,approval_status", 20000, 4),
      sbFetchAllParallel(retPath, 10000, 4)
    ]);

    const accounts = new Map();
    const customerMobileAliases = new Map();
    const customerMobilesByName = new Map();
    const customerNamesByMobile = new Map();
    const customerMobileNumbers = new Set();

    const mobilesByName = new Map();
    const namesByMobile = new Map();
    for (const row of customerRows) {
      const customerName = cleanVal(row.name), name = normName(customerName), mobile = digitsOnly10(row.mobile);
      if (!mobile) continue;
      customerMobileNumbers.add(mobile);
      if (!name) continue;
      if (!mobilesByName.has(name)) mobilesByName.set(name, new Set());
      mobilesByName.get(name).add(mobile);
      if (!namesByMobile.has(mobile)) namesByMobile.set(mobile, new Map());
      namesByMobile.get(mobile).set(name, customerName);
    }
    mobilesByName.forEach((mobiles, name) => {
      if (mobiles.size === 1) customerMobilesByName.set(name, [...mobiles][0]);
    });
    namesByMobile.forEach((names, mobile) => {
      if (names.size === 1) customerNamesByMobile.set(mobile, [...names.values()][0]);
    });

    const findAccount = (name, mobile) => {
      const mobileDigits = digitsOnly10(mobile), nameValue = normName(name);
      if (mobileDigits) {
        for (const account of accounts.values()) if (account.mobile === mobileDigits) return account;
        return null;
      }
      if (!nameValue) return null;
      const matches = [...accounts.values()].filter((account) => normName(account.name) === nameValue);
      return matches.length === 1 ? matches[0] : null;
    };

    const getAccount = (name, mobile) => {
      const providedName = cleanVal(name), nameDigits = digitsOnly10(providedName);
      const nameIsMobile = /^[+0-9() .-]+$/.test(providedName) && nameDigits.length === 10;
      const originalName = nameIsMobile ? "" : providedName;
      const accountName = normName(originalName);
      const mobileDigits = digitsOnly10(mobile) || (nameIsMobile ? nameDigits : "") || customerMobilesByName.get(accountName) || "";
      const resolvedName = originalName || customerNamesByMobile.get(mobileDigits) || "";
      if (accountName && mobileDigits) {
        if (!customerMobileAliases.has(accountName)) customerMobileAliases.set(accountName, new Set());
        customerMobileAliases.get(accountName).add(mobileDigits);
      }
      const existing = findAccount(resolvedName, mobileDigits);
      if (existing) {
        const existingName = cleanVal(existing.name), existingNameDigits = digitsOnly10(existingName);
        const existingNameIsMobile = /^[+0-9() .-]+$/.test(existingName) && existingNameDigits.length === 10;
        if ((!existingName || existingName === "-" || existingNameIsMobile) && resolvedName) existing.name = resolvedName;
        return existing;
      }
      const account = {
        key: accountKey(resolvedName, mobileDigits),
        name: resolvedName || "-",
        mobile: mobileDigits || "-",
        bills: 0,
        billAmount: 0,
        payments: 0,
        receipts: 0,
        advances: 0,
        returns: 0,
        entries: []
      };
      accounts.set(account.key, account);
      return account;
    };

    const addEntry = (account, type, date, document, amount, remark) => {
      const value = numVal(amount), entryDate = String(date || "").slice(0, 10);
      account.entries.push({ type, date: entryDate, doc: document || "", amount: round2(value), remark: remark || "" });
      if (!inPeriod(entryDate)) return;
      if (type === "bill") { account.bills++; account.billAmount += value; }
      else if (type === "payment") account.payments += value;
      else if (type === "receipt") account.receipts += value;
      else if (type === "advance") account.advances += value;
      else if (type === "return") account.returns += value;
    };

    const salesIds = sales.map((r) => r.id).filter(Boolean);
    const salesRefIds = [...new Set(
      cashRows
        .filter((r) => r.reference_id && ["sales_credit", "sales_pack_credit", "sales_order_conversion_receipt"].includes(normKey(r.reference_type).replace(/[-\s]+/g, "_")))
        .map((r) => r.reference_id)
    )];
    const orderRefIds = [...new Set(
      cashRows
        .filter((r) => r.reference_id && ["sales_order", "sales_order_advance", "sales_order_advance_receipt"].includes(normKey(r.reference_type).replace(/[-\s]+/g, "_")))
        .map((r) => r.reference_id)
    )];

    // Fetch packing bills & contact refs in parallel!
    const [packingRows, salesContactRows, orderContactRows] = await Promise.all([
      sbFetchByIdChunks("sales_packing_details", "id,sales_id,packing_amount,packing_number,series_code", "sales_id", salesIds),
      sbFetchByIdChunks("sales_details", "id,customer_name,customer_mobile", "id", salesRefIds),
      sbFetchByIdChunks("sales_order_details", "id,customer_name,customer_mobile", "id", orderRefIds)
    ]);

    const packing = new Map();
    for (const row of packingRows) packing.set(String(row.sales_id), row);
    const salesContacts = new Map(salesContactRows.map((r) => [String(r.id), r]));
    const orderContacts = new Map(orderContactRows.map((r) => [String(r.id), r]));

    for (const row of sales) {
      const account = getAccount(row.customer_name, row.customer_mobile);
      const pack = packing.get(String(row.id));
      const amount = pack && numVal(pack.packing_amount) > 0 ? numVal(pack.packing_amount) : billAmount(row);
      const doc = pack
        ? `${pack.series_code || row.series_code || ""}-${pack.packing_number || row.sales_number || ""}`
        : `${row.series_code || ""}-${row.sales_number || ""}`;
      addEntry(account, "bill", row.bill_date, doc, amount, pack ? "Sales + Packing credit bill" : "Credit bill");
    }

    const cashById = new Map(cashRows.map((r) => [String(r.id), r]));
    for (const row of cashRows) {
      const date = String(row.txn_date || "").slice(0, 10);
      if (to && date && date > to) continue;
      if (normKey(row.approval_status) !== "approved") continue;
      const referenceType = normKey(row.reference_type).replace(/[-\s]+/g, "_");
      const parent = cashById.get(String(row.reference_id || ""));
      if (
        referenceType === "customer_advance" &&
        parent &&
        normKey(parent.approval_status) === "approved" &&
        normKey(parent.txn_type) === "receipt" &&
        normKey(parent.reference_type).replace(/[-\s]+/g, "_") === "customer_credit_auto"
      ) continue;

      const linkedContact =
        referenceType === "sales_order_advance" || referenceType === "sales_order" || referenceType === "sales_order_advance_receipt"
          ? orderContacts.get(String(row.reference_id)) || salesContacts.get(String(row.reference_id))
          : salesContacts.get(String(row.reference_id)) || orderContacts.get(String(row.reference_id));

      const party = cleanVal(row.party_name), partyDigits = digitsOnly10(party);
      const knownMobiles = customerMobileAliases.get(normName(party));
      const aliasMobile = !partyDigits && (knownMobiles && knownMobiles.size === 1 ? [...knownMobiles][0] : customerMobilesByName.get(normName(party)) || "");
      const accountMobile = digitsOnly10(row.customer_mobile) || digitsOnly10(linkedContact?.customer_mobile) || digitsOnly10(parent?.customer_mobile) || partyDigits || aliasMobile;
      const knownAccount = accountMobile ? findAccount("", accountMobile) : findAccount(party, "");
      const knownCustomer = Boolean(accountMobile && customerMobileNumbers.has(accountMobile));
      const savedCustomerPayment = normKey(row.txn_type) === "payment" && (knownCustomer || Boolean(knownAccount));
      const manualCreditReceipt = normKey(row.txn_type) === "receipt" && referenceType === "manual_receipt" && (knownCustomer || Boolean(knownAccount));
      const type = classifyCash(row) || (savedCustomerPayment ? "payment" : manualCreditReceipt ? "receipt" : "");
      if (!type) continue;

      const nameIsNumeric = /^[0-9+\-\s]+$/.test(party);
      const accountNameValue = linkedContact?.customer_name || (nameIsNumeric ? "" : party);
      const target = knownAccount || getAccount(accountNameValue, accountMobile);
      addEntry(target, type, row.txn_date, row.voucher_no, numVal(row.amount), row.remarks);
    }

    for (const row of returns) {
      if (!acceptedReturn(row) || returnType(row) !== "credit") continue;
      const account = getAccount(row.customer_name, row.customer_mobile);
      addEntry(account, "return", row.return_date, `SR-${row.id}`, returnAmount(row), "Accepted credit return");
    }

    accounts.forEach((account) => {
      const savedName = customerNamesByMobile.get(digitsOnly10(account.mobile));
      const currentName = cleanVal(account.name), currentNameDigits = digitsOnly10(currentName);
      const nameIsMobile = /^[+0-9() .-]+$/.test(currentName) && currentNameDigits.length === 10;
      if (savedName && (!currentName || currentName === "-" || nameIsMobile)) account.name = savedName;
    });

    if (!from && !to) {
      creditCache = { accounts, fetchedAt: Date.now() };
    }
    return accounts;
  })();

  if (!from && !to && !force) {
    creditLoadPromise = runner.finally(() => { creditLoadPromise = null; });
    return creditLoadPromise;
  }
  return runner;
}

// Parse [[CRM_META_V1]] JSON from crm_customers.notes (matching dashboard.html & crm.html)
function parseCrmMeta(notes) {
  const marker = "[[CRM_META_V1]]";
  const text = String(notes || "");
  const idx = text.indexOf(marker);
  if (idx === -1) return { cleanNotes: text.trim(), meta: null };
  const cleanNotes = text.slice(0, idx).trim();
  try {
    return { cleanNotes, meta: JSON.parse(text.slice(idx + marker.length).trim()) };
  } catch {
    return { cleanNotes, meta: null };
  }
}

// ============================================================
// READ-ONLY TOOL EXECUTORS FOR GEMINI AI
// ============================================================
export async function executeReadOnlyTool(name, args = {}) {
  switch (name) {
    case "search_products": {
      if (!memoryCatalog || memoryCatalog.length === 0) {
        const q = sanitizeIlike(args.query);
        const terms = q.split(" ").filter(Boolean).slice(0, 4);
        const filters = [];
        if (terms.length > 0) {
          const first = terms[0];
          filters.push(`or=(item_name.ilike.*${encodeURIComponent(first)}*,item_code.ilike.*${encodeURIComponent(first)}*,barcode.ilike.*${encodeURIComponent(first)}*)`);
        }
        if (args.department && args.department !== "ALL") {
          filters.push(`department=eq.${encodeURIComponent(String(args.department).toUpperCase())}`);
        }
        const limit = Math.min(Number(args.limit) || 15, 30);
        const qs = `stock_balance_view?select=*&${filters.join("&")}&limit=${limit}`;
        const { data } = await sbGet(qs);
        const enriched = (data || []).map(enrichProduct);
        return { total_matches: enriched.length, products: enriched.map(stripInternal) };
      }

      const res = localSearchProducts(args.query || "", {
        department: args.department,
        in_stock_only: args.in_stock_only,
        out_of_stock_only: args.out_of_stock_only,
        low_stock_only: args.low_stock_only,
        sort_by: args.sort_by,
        limit: Math.min(Number(args.limit) || 10, 20)
      });
      return {
        total_matches: res.totalMatches,
        catalog_total_products: memoryCatalog.length,
        products: res.items.map(stripInternal)
      };
    }

    case "get_product_details": {
      const code = sanitizeIlike(args.item_code || "");
      if (!code) return { error: "item_code is required" };
      const [balRes, itemRes, poRes] = await Promise.all([
        sbGet(`stock_balance_view?item_code=ilike.*${encodeURIComponent(code)}*&limit=3`).catch(() => ({ data: [] })),
        sbGet(`stock_items?item_code=ilike.*${encodeURIComponent(code)}*&limit=3`).catch(() => ({ data: [] })),
        sbGet(`purchase_order_pending_view?item_code=ilike.*${encodeURIComponent(code)}*&limit=3`).catch(() => ({ data: [] }))
      ]);
      const bal = balRes.data?.[0];
      const si = itemRes.data?.[0];
      const po = poRes.data?.[0];
      if (!bal && !si) return { found: false, message: `No item found for code ${code}` };
      const enriched = enrichProduct(bal || si);
      return {
        found: true,
        product: {
          ...stripInternal(enriched),
          brand: si?.brand || null,
          category: si?.category || null,
          model_no: si?.model_no || null,
          price1_percent: si?.price1_percent ?? null,
          price2_percent: si?.price2_percent ?? null,
          price3_percent: si?.price3_percent ?? null,
          discount_percent: si?.discount_percent ?? null,
          pending_purchase_order_qty: po ? Number(po.total_pending) : 0
        }
      };
    }

    case "get_inventory_summary": {
      if (!memoryCatalog || memoryCatalog.length === 0) await initCatalog();
      const dept = String(args.department || "").trim().toUpperCase();
      const pool = dept && dept !== "ALL"
        ? memoryCatalog.filter((i) => i.department === dept)
        : memoryCatalog;
      let inStock = 0, outOfStock = 0, lowStock = 0, totalStockValueLanding = 0;
      const byDept = {};
      for (const item of pool) {
        byDept[item.department] = (byDept[item.department] || 0) + 1;
        if (item.balance > 0) {
          inStock++;
          totalStockValueLanding += item.balance * item.landing;
        } else {
          outOfStock++;
        }
        if (item.minimum_qty > 0 && item.balance <= item.minimum_qty) lowStock++;
      }
      return {
        department_filter: dept || "ALL",
        total_products: pool.length,
        in_stock_count: inStock,
        out_of_stock_count: outOfStock,
        below_minimum_qty_count: lowStock,
        estimated_stock_value_at_landing: round2(totalStockValueLanding),
        by_department: byDept
      };
    }

    // ============================================================
    // NEW: EXACT CANONICAL CUSTOMER CREDIT BALANCE (credit.html)
    // ============================================================
    case "get_customer_credit_balance": {
      const from = args.date_from || "";
      const to = args.date_to || "";
      const accounts = await loadCanonicalCreditAccounts({ from, to });
      const all = [...accounts.values()].map((a) => ({
        name: a.name,
        mobile: a.mobile,
        bills: a.bills,
        bill_amount: round2(a.billAmount),
        payments: round2(a.payments),
        receipts: round2(a.receipts),
        advances: round2(a.advances),
        returns: round2(a.returns),
        balance: canonicalBalance(a),
        recent_entries: [...a.entries]
          .sort((x, y) => y.date.localeCompare(x.date))
          .slice(0, 6)
      }));

      const q = cleanVal(args.customer_query || args.mobile || "");
      const qLower = q.toLowerCase();
      const qDigits = q.replace(/\D/g, "");

      if (q) {
        const matches = all.filter((a) => {
          const nameMatch = qLower && a.name.toLowerCase().includes(qLower);
          const mobileMatch = qDigits.length >= 3 && a.mobile.includes(qDigits);
          return nameMatch || mobileMatch;
        }).sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));

        if (!matches.length) {
          // Check customers table to confirm if customer exists with 0 credit balance
          const enc = encodeURIComponent(sanitizeIlike(q));
          const { data: custs } = await sbGet(
            `customers?select=name,mobile&or=(name.ilike.*${enc}*,mobile.ilike.*${enc}*)&limit=5`
          ).catch(() => ({ data: [] }));
          if (custs && custs.length) {
            return {
              found: true,
              query: q,
              message: "Customer exists in directory with zero credit balance (₹0).",
              matches: custs.map((c) => ({ name: c.name, mobile: c.mobile, balance: 0, bills: 0 }))
            };
          }
          return { found: false, query: q, message: `No customer found matching "${q}".` };
        }

        const totalMatchedBal = round2(matches.reduce((s, m) => s + m.balance, 0));
        return {
          found: true,
          query: q,
          match_count: matches.length,
          combined_balance: totalMatchedBal,
          note: "Positive balance = customer owes VAJRA LIGHTS; Negative balance = customer advance/credit held.",
          matches: matches.slice(0, 10)
        };
      }

      // Shop-wide credit summary + top debtors
      let totalOwed = 0, totalHeld = 0, owedCount = 0, heldCount = 0;
      for (const a of all) {
        if (a.balance >= 0.005) { totalOwed += a.balance; owedCount++; }
        else if (a.balance <= -0.005) { totalHeld += Math.abs(a.balance); heldCount++; }
      }
      const limit = Math.min(Number(args.limit) || 10, 25);
      const topDebtors = all
        .filter((a) => a.balance >= 0.005)
        .sort((a, b) => b.balance - a.balance)
        .slice(0, limit)
        .map(({ recent_entries, ...rest }) => rest);

      return {
        date_from: from || "beginning",
        date_to: to || "latest",
        customers_with_pending_credit: owedCount,
        total_credit_owed_to_shop: round2(totalOwed),
        customers_with_advance_held: heldCount,
        total_advance_held: round2(totalHeld),
        net_credit_balance: round2(totalOwed - totalHeld),
        top_debtors: topDebtors
      };
    }

    // ============================================================
    // NEW: EXACT DASHBOARD SUMMARY (dashboard.html)
    // ============================================================
    case "get_dashboard_summary": {
      const targetDate = args.date || getTodayIST();
      const [rawSalesRes, rawPackRes, cashRes, retRes, purchRes, quotRes, crmRes] = await Promise.all([
        sbGet(`sales_details?select=id,sales_number,customer_name,invoice_amount,payable,payment_type,status,cancelled_at&bill_date=eq.${encodeURIComponent(targetDate)}&limit=1000`).catch(() => ({ data: [] })),
        sbGet(`sales_packing_details?select=id,sales_id,packing_amount,status&packing_date=eq.${encodeURIComponent(targetDate)}&limit=1000`).catch(() => ({ data: [] })),
        sbGet(`cash_transactions?select=id,txn_type,amount,approval_status,reference_type,reference_id,voucher_no,remarks&txn_date=eq.${encodeURIComponent(targetDate)}&limit=1000`).catch(() => ({ data: [] })),
        sbGet(`sales_return_details?select=id,total_return_amount,approval_status,is_accepted,return_payment_type,settlement_mode,cash_refund_amount,credit_adjustment_amount&return_date=eq.${encodeURIComponent(targetDate)}&limit=500`).catch(() => ({ data: [] })),
        sbGet(`purchase_details?select=id,invoice_amount,payable&bill_date=eq.${encodeURIComponent(targetDate)}&limit=500`).catch(() => ({ data: [] })),
        sbGet(`quotation_details?select=id,total_amount,status&quotation_date=eq.${encodeURIComponent(targetDate)}&limit=500`).catch(() => ({ data: [] })),
        sbGet(`crm_customers?select=id,next_followup_date,notes&limit=300`).catch(() => ({ data: [] }))
      ]);

      const rawSales = rawSalesRes.data || [];
      const rawPacks = rawPackRes.data || [];
      const cashRows = cashRes.data || [];
      const retRows = retRes.data || [];
      const purchRows = purchRes.data || [];
      const quotRows = quotRes.data || [];
      const crmRows = crmRes.data || [];

      // Verify sales & packing rows with items + linked packing bills (matching dashboard.html!)
      const rawSalesIds = rawSales.map((r) => r.id).filter(Boolean);
      const rawPackIds = rawPacks.map((r) => r.id).filter(Boolean);
      const [salesItemRefs, packItemRefs, linkedPacks] = await Promise.all([
        sbFetchByIdChunks("sales_item_details", "sales_id", "sales_id", rawSalesIds),
        sbFetchByIdChunks("sales_packing_item_details", "packing_id", "packing_id", rawPackIds),
        sbFetchByIdChunks("sales_packing_details", "id,sales_id,packing_amount,status", "sales_id", rawSalesIds)
      ]);

      const validSalesIdSet = new Set(salesItemRefs.map((r) => String(r.sales_id)));
      const validPackIdSet = new Set(packItemRefs.map((r) => String(r.packing_id)));
      const salesRows = rawSales.filter((r) => validSalesIdSet.has(String(r.id)));
      const packRows = rawPacks.filter((r) => validPackIdSet.has(String(r.id)));

      const linkedPackBySalesId = new Map();
      for (const p of linkedPacks) {
        const sid = String(p.sales_id || "");
        if (sid && !isCancelledRow(p) && !linkedPackBySalesId.has(sid)) linkedPackBySalesId.set(sid, p);
      }

      const rawSalesIdSet = new Set(rawSalesIds.map(String));
      const finalSalesIdSet = new Set(salesRows.map((r) => String(r.id)));
      const normPType = (v) => String(v || "CASH").trim().toUpperCase().replace(/[\s_\-]+/g, " ");

      let cashSales = 0, creditSales = 0, advCreditSales = 0, billCount = 0;
      for (const row of salesRows) {
        if (isCancelledRow(row)) continue;
        billCount++;
        const pt = normPType(row.payment_type);
        const lp = linkedPackBySalesId.get(String(row.id));
        const amt = Number(lp?.packing_amount || 0) > 0
          ? Number(lp.packing_amount)
          : (Number(row.payable || 0) || Number(row.invoice_amount || 0));
        if (pt === "ADVANCE CREDIT") advCreditSales += amt;
        else if (pt === "CREDIT") creditSales += amt;
        else cashSales += amt;
      }
      for (const row of packRows) {
        if (isCancelledRow(row)) continue;
        const lsid = String(row.sales_id || "");
        if (lsid && !rawSalesIdSet.has(lsid)) continue;
        if (lsid && finalSalesIdSet.has(lsid)) continue;
        billCount++;
        cashSales += Number(row.packing_amount || 0);
      }

      const autoSalesTypes = new Set(["sales_credit", "sales_pack_credit", "sales_order_conversion_receipt"]);
      let receipts = 0, payments = 0, pendingPayments = 0;
      for (const row of cashRows) {
        const t = String(row.txn_type || "").trim().toLowerCase();
        const st = String(row.approval_status || "").trim().toLowerCase();
        const rt = String(row.reference_type || "").trim().toLowerCase();
        const rid = String(row.reference_id || "");
        const amt = numVal(row.amount);
        const isOrphan = t === "receipt" && autoSalesTypes.has(rt) && rid && !finalSalesIdSet.has(rid);
        if (t === "receipt" && st === "approved" && !isOrphan) receipts += amt;
        if (t === "payment" && st === "approved") payments += amt;
        const txt = `${row.voucher_no || ""} ${row.reference_type || ""} ${row.remarks || ""}`.toLowerCase().replace(/[\s\-_]+/g, "");
        const isSOAdv = txt.includes("salesorderadvance") || txt.includes("advanceforsalesorder");
        if (st === "pending" && !isOrphan && (t === "payment" || isSOAdv)) pendingPayments++;
      }

      let cashReturns = 0, creditReturnAdj = 0, pendingReturns = 0;
      for (const row of retRows) {
        if (isCancelledRow(row)) continue;
        const st = String(row.approval_status || "").trim().toLowerCase();
        const accepted = row.is_accepted === true || st === "approved";
        if (accepted) {
          const rt = String(row.return_payment_type || row.settlement_mode || "CASH").toUpperCase();
          if (rt.includes("CREDIT")) creditReturnAdj += numVal(row.credit_adjustment_amount || row.total_return_amount);
          else cashReturns += numVal(row.cash_refund_amount || row.total_return_amount);
        } else {
          pendingReturns++;
        }
      }

      const today = getTodayIST();
      let crmOverdue = 0, crmOpenComplaints = 0;
      for (const c of crmRows) {
        const { meta } = parseCrmMeta(c.notes);
        const cStatus = String(meta?.complaint_status || "").toUpperCase();
        const isClosed = cStatus === "SOLVED" || cStatus === "CLOSED";
        if (meta?.entry_type === "COMPLAINT" && !isClosed) crmOpenComplaints++;
        if (c.next_followup_date && c.next_followup_date < today && !isClosed) crmOverdue++;
      }

      const totalSales = round2(cashSales + creditSales + advCreditSales);
      const netCashBalance = round2(cashSales + receipts - payments - cashReturns);
      const purchTotal = round2(purchRows.reduce((s, p) => s + numVal(p.payable || p.invoice_amount), 0));
      const quotTotal = round2(quotRows.reduce((s, q) => s + numVal(q.total_amount), 0));

      return {
        date: targetDate,
        bill_count: billCount,
        total_sales: totalSales,
        cash_sales: round2(cashSales),
        credit_sales: round2(creditSales),
        advance_credit_sales: round2(advCreditSales),
        approved_receipts: round2(receipts),
        approved_payments: round2(payments),
        cash_sales_returns: round2(cashReturns),
        credit_return_adjustments: round2(creditReturnAdj),
        net_cash_balance: netCashBalance,
        pending_payments_count: pendingPayments,
        pending_returns_count: pendingReturns,
        quotations_count: quotRows.length,
        quotations_total: quotTotal,
        purchases_count: purchRows.length,
        purchases_total: purchTotal,
        crm_overdue_followups: crmOverdue,
        crm_open_complaints: crmOpenComplaints
      };
    }

    // ============================================================
    // NEW: EXACT GST REPORT SUMMARY (gstreport.html)
    // ============================================================
    case "get_gst_report_summary": {
      const today = getTodayIST();
      const dateFrom = args.date_from || `${today.slice(0, 7)}-01`;
      const dateTo = args.date_to || today;

      const [salesHeads, purchHeads, retHeads] = await Promise.all([
        sbFetchAllParallel(`sales_details?select=id,bill_date,gst_number,status&bill_date=gte.${encodeURIComponent(dateFrom)}&bill_date=lte.${encodeURIComponent(dateTo)}&or=(status.is.null,status.neq.CANCELLED)`),
        sbFetchAllParallel(`purchase_details?select=id,bill_date,gst_number&bill_date=gte.${encodeURIComponent(dateFrom)}&bill_date=lte.${encodeURIComponent(dateTo)}`),
        sbFetchAllParallel(`sales_return_details?select=id,return_date,gst_number,approval_status,is_accepted&return_date=gte.${encodeURIComponent(dateFrom)}&return_date=lte.${encodeURIComponent(dateTo)}`)
      ]);

      const [salesItems, purchItems, retItems] = await Promise.all([
        sbFetchByIdChunks("sales_item_details", "sales_id,quantity,sales_price,sales_price_gst,gst_percent", "sales_id", salesHeads.map((h) => h.id)),
        sbFetchByIdChunks("purchase_item_details", "purchase_id,quantity,purchase_price,purchase_price_gst,gst_percent", "purchase_id", purchHeads.map((h) => h.id)),
        sbFetchByIdChunks("sales_return_item_details", "return_id,return_qty,price,price_gst,gst_percent", "return_id", retHeads.map((h) => h.id))
      ]);

      const salesMap = new Map(salesHeads.map((h) => [h.id, h]));
      const summarize = (items, qtyKey, exclKey, inclKey, headMap = null) => {
        let taxable = 0, gst = 0, total = 0, b2bTotal = 0, b2cTotal = 0;
        const slabs = {};
        for (const it of items) {
          const q = numVal(it[qtyKey]);
          const ex = numVal(it[exclKey]);
          const inc = numVal(it[inclKey]);
          const pct = Math.round(numVal(it.gst_percent) || (ex > 0 && inc > ex ? ((inc - ex) / ex) * 100 : 0));
          const t = round2(q * ex);
          const tot = round2(q * inc);
          const g = round2(tot - t);
          taxable += t;
          gst += g;
          total += tot;
          if (headMap) {
            const h = headMap.get(it.sales_id);
            if (cleanVal(h?.gst_number)) b2bTotal += tot;
            else b2cTotal += tot;
          }
          const k = `${pct}%`;
          if (!slabs[k]) slabs[k] = { taxable: 0, gst: 0, total: 0 };
          slabs[k].taxable = round2(slabs[k].taxable + t);
          slabs[k].gst = round2(slabs[k].gst + g);
          slabs[k].total = round2(slabs[k].total + tot);
        }
        return { taxable: round2(taxable), gst: round2(gst), total: round2(total), b2b_total: round2(b2bTotal), b2c_total: round2(b2cTotal), by_slab: slabs };
      };

      const sSum = summarize(salesItems, "quantity", "sales_price", "sales_price_gst", salesMap);
      const pSum = summarize(purchItems, "quantity", "purchase_price", "purchase_price_gst");
      const rSum = summarize(retItems, "return_qty", "price", "price_gst");

      const netOutputGst = round2(sSum.gst - rSum.gst);
      const netGstPayable = round2(netOutputGst - pSum.gst);

      return {
        date_from: dateFrom,
        date_to: dateTo,
        sales_bills: salesHeads.length,
        sales_taxable: sSum.taxable,
        sales_gst: sSum.gst,
        sales_cgst: round2(sSum.gst / 2),
        sales_sgst: round2(sSum.gst / 2),
        sales_total: sSum.total,
        sales_b2b_total: sSum.b2b_total,
        sales_b2c_total: sSum.b2c_total,
        sales_by_slab: sSum.by_slab,
        sales_returns_count: retHeads.length,
        sales_return_gst: rSum.gst,
        net_output_gst: netOutputGst,
        purchase_bills: purchHeads.length,
        purchase_taxable: pSum.taxable,
        purchase_input_gst: pSum.gst,
        purchase_total: pSum.total,
        purchase_by_slab: pSum.by_slab,
        net_gst_payable_or_credit: netGstPayable
      };
    }

    // ============================================================
    // NEW: STOCK LEDGER MOVEMENTS (stockledger.html via stock_transaction_final)
    // ============================================================
    case "get_stock_ledger": {
      if (!memoryCatalog || memoryCatalog.length === 0) await initCatalog();
      const q = cleanVal(args.item_code_or_query || args.item_code || "");
      if (!q) return { error: "item_code_or_query is required" };
      const qNorm = normalizeSearch(q);
      let item = (memoryCatalog || []).find((i) => i._codeNorm === qNorm || i.item_code.toLowerCase() === q.toLowerCase());
      if (!item) {
        const sr = localSearchProducts(q, { limit: 3 });
        item = sr.items[0] || null;
      }
      const code = item ? item.item_code : q;
      const limit = Math.min(Number(args.limit) || 20, 50);
      const { data } = await sbGet(
        `stock_transaction_final?select=reference_id,item_code,final_effect,last_updated,txn_type&item_code=eq.${encodeURIComponent(code)}&order=last_updated.desc&limit=${limit}`
      );
      let totalIn = 0, totalOut = 0;
      for (const r of data || []) {
        const eff = numVal(r.final_effect);
        if (eff > 0) totalIn += eff;
        else totalOut += Math.abs(eff);
      }
      return {
        item_code: code,
        item_name: item?.item_name || code,
        current_balance_stock: item?.balance ?? null,
        recent_entries_count: (data || []).length,
        recent_in_qty: round2(totalIn),
        recent_out_qty: round2(totalOut),
        movements: data || []
      };
    }

    // ============================================================
    // NEW: CRM COMPLAINTS & FOLLOW-UPS (crm.html)
    // ============================================================
    case "search_crm_records": {
      const filters = [];
      if (args.customer_query) {
        const enc = encodeURIComponent(sanitizeIlike(args.customer_query));
        filters.push(`or=(name.ilike.*${enc}*,mobile.ilike.*${enc}*,notes.ilike.*${enc}*)`);
      }
      if (args.priority) filters.push(`priority=ilike.*${encodeURIComponent(sanitizeIlike(args.priority))}*`);
      if (args.salesman) filters.push(`salesman=ilike.*${encodeURIComponent(sanitizeIlike(args.salesman))}*`);

      const { data } = await sbGet(
        `crm_customers?select=id,name,mobile,salesman,priority,next_followup_date,interests,notes,address,created_at${filters.length ? "&" + filters.join("&") : ""}&order=id.desc&limit=150`
      );
      const today = getTodayIST();
      let rows = (data || []).map((r) => {
        const { cleanNotes, meta } = parseCrmMeta(r.notes);
        const entryType = String(meta?.entry_type || "LEAD").toUpperCase();
        const complaintStatus = String(meta?.complaint_status || "").toUpperCase();
        const isClosed = complaintStatus === "SOLVED" || complaintStatus === "CLOSED";
        const isOverdue = Boolean(r.next_followup_date && r.next_followup_date < today && !isClosed);
        return {
          id: r.id,
          name: r.name,
          mobile: r.mobile,
          salesman: r.salesman,
          priority: r.priority,
          entry_type: entryType,
          complaint_status: complaintStatus || null,
          complaint_title: meta?.complaint_title || null,
          next_followup_date: r.next_followup_date,
          is_overdue: isOverdue,
          notes: cleanNotes.slice(0, 180)
        };
      });

      if (args.complaints_only) rows = rows.filter((r) => r.entry_type === "COMPLAINT");
      if (args.open_only) rows = rows.filter((r) => r.complaint_status !== "SOLVED" && r.complaint_status !== "CLOSED");
      if (args.overdue_only) rows = rows.filter((r) => r.is_overdue);

      const limit = Math.min(Number(args.limit) || 15, 30);
      return {
        total_matching: rows.length,
        open_complaints_count: rows.filter((r) => r.entry_type === "COMPLAINT" && r.complaint_status !== "SOLVED" && r.complaint_status !== "CLOSED").length,
        overdue_followups_count: rows.filter((r) => r.is_overdue).length,
        records: rows.slice(0, limit)
      };
    }

    // ============================================================
    // FULL SUPERVISORY & OWNER ERP REPORTS (USES LOGGED-IN JWT!)
    // ============================================================
    case "get_supervisor_overview": {
      const today = String(args.date || getTodayIST());
      const [pendingCashRes, pendingRetRes, shiftsRes, damageRes, workRes, poRes, packRes] = await Promise.all([
        sbGet(`cash_transactions?select=id,voucher_no,txn_date,txn_type,party_name,amount,remarks,approval_status&approval_status=eq.pending&order=id.desc&limit=25`).catch(() => ({ data: [] })),
        sbGet(`sales_return_details?select=id,return_number,return_date,customer_name,total_return_amount,return_payment_type,settlement_mode,approval_status,is_accepted&order=id.desc&limit=40`).catch(() => ({ data: [] })),
        sbGet(`daily_cash_closing?select=id,shift_no,staff_name,closing_amount,system_expected_cash,remaining_cash,closing_time,notes&order=id.desc&limit=10`).catch(() => ({ data: [] })),
        sbGet(`damage_entries?select=id,damage_date,item_code,item_name,quantity,supplier_name,reason,status,resolution_type&order=id.desc&limit=25`).catch(() => ({ data: [] })),
        sbGet(`dashboard_work_messages?select=id,body,author_name,created_at&order=created_at.desc&limit=12`).catch(() => ({ data: [] })),
        sbGet(`purchase_order_details?select=id,po_number,order_date,supplier_name,status,total_amount&order=id.desc&limit=20`).catch(() => ({ data: [] })),
        sbGet(`sales_packing_details?select=id,packing_number,packing_date,customer_name,packing_amount,payment_type&packing_date=eq.${encodeURIComponent(today)}&order=id.desc&limit=25`).catch(() => ({ data: [] }))
      ]);

      const pendingCash = pendingCashRes.data || [];
      const pendingCashTotal = round2(pendingCash.reduce((s, r) => s + (Number(r.amount) || 0), 0));
      const pendingReturns = (pendingRetRes.data || []).filter((r) => {
        const st = String(r.approval_status || "").toLowerCase();
        return r.is_accepted !== true && st !== "approved" && st !== "cancelled";
      });
      const pendingReturnsTotal = round2(pendingReturns.reduce((s, r) => s + (Number(r.total_return_amount) || 0), 0));
      const openDamages = (damageRes.data || []).filter((d) => String(d.status || "OPEN").toUpperCase() === "OPEN");
      const todayShifts = (shiftsRes.data || []).filter((sh) => String(sh.closing_time || "").slice(0, 10) === today);
      const pendingPOs = (poRes.data || []).filter((p) => {
        const st = String(p.status || "PENDING").toUpperCase();
        return st !== "COMPLETED" && st !== "CANCELLED";
      });

      return {
        date: today,
        pending_cash_approvals_count: pendingCash.length,
        pending_cash_approvals_total: pendingCashTotal,
        pending_cash_items: pendingCash.slice(0, 10),
        pending_sales_returns_count: pendingReturns.length,
        pending_sales_returns_total: pendingReturnsTotal,
        pending_sales_returns: pendingReturns.slice(0, 10),
        today_shift_closings_count: todayShifts.length,
        today_shift_closings: todayShifts,
        recent_shift_closings: (shiftsRes.data || []).slice(0, 5),
        open_damages_count: openDamages.length,
        open_damages: openDamages.slice(0, 10),
        pending_purchase_orders_count: pendingPOs.length,
        pending_purchase_orders: pendingPOs.slice(0, 8),
        today_packing_bills_count: (packRes.data || []).length,
        today_packing_bills_total: round2((packRes.data || []).reduce((s, r) => s + (Number(r.packing_amount) || 0), 0)),
        latest_workboard_messages: (workRes.data || []).slice(0, 8)
      };
    }

    case "get_team_workboard": {
      const limit = Math.min(Number(args.limit) || 15, 30);
      const { data } = await sbGet(`dashboard_work_messages?select=id,body,author_name,parent_id,created_at&order=created_at.desc&limit=${limit}`).catch(() => ({ data: [] }));
      return {
        count: (data || []).length,
        messages: data || []
      };
    }

    case "get_staff_and_salesman_report": {
      const dateFrom = String(args.date_from || getTodayIST());
      const dateTo = String(args.date_to || dateFrom);
      const staffFilter = String(args.salesman || "").trim().toLowerCase();
      const [salesRes, quoteRes, staffRes] = await Promise.all([
        sbGet(`sales_details?select=id,bill_date,salesman,created_by,payable,invoice_amount,total_amount,payment_type&bill_date=gte.${encodeURIComponent(dateFrom)}&bill_date=lte.${encodeURIComponent(dateTo)}&limit=1000`).catch(() => ({ data: [] })),
        sbGet(`quotation_details?select=id,quotation_date,salesman,created_by,total_amount,status&quotation_date=gte.${encodeURIComponent(dateFrom)}&quotation_date=lte.${encodeURIComponent(dateTo)}&limit=500`).catch(() => ({ data: [] })),
        sbGet(`user_profiles?select=full_name,role,approved&order=full_name.asc&limit=50`).catch(() => ({ data: [] }))
      ]);

      const byStaff = new Map();
      const touch = (name) => {
        const key = String(name || "UNASSIGNED").trim().toUpperCase() || "UNASSIGNED";
        if (!byStaff.has(key)) byStaff.set(key, { staff: key, bills: 0, sales_total: 0, cash_sales: 0, credit_sales: 0, quotations: 0, quotation_total: 0 });
        return byStaff.get(key);
      };

      for (const s of (salesRes.data || [])) {
        const name = s.salesman || s.created_by || "UNASSIGNED";
        if (staffFilter && !String(name).toLowerCase().includes(staffFilter)) continue;
        const rec = touch(name);
        const amt = Number(s.payable || s.invoice_amount || s.total_amount || 0) || 0;
        rec.bills++;
        rec.sales_total = round2(rec.sales_total + amt);
        if (String(s.payment_type || "").toUpperCase().includes("CREDIT")) rec.credit_sales = round2(rec.credit_sales + amt);
        else rec.cash_sales = round2(rec.cash_sales + amt);
      }

      for (const q of (quoteRes.data || [])) {
        const name = q.salesman || q.created_by || "UNASSIGNED";
        if (staffFilter && !String(name).toLowerCase().includes(staffFilter)) continue;
        const rec = touch(name);
        rec.quotations++;
        rec.quotation_total = round2(rec.quotation_total + (Number(q.total_amount) || 0));
      }

      return {
        date_from: dateFrom,
        date_to: dateTo,
        performance: [...byStaff.values()].sort((a, b) => b.sales_total - a.sales_total),
        registered_staff: staffRes.data || []
      };
    }

    case "check_restricted_reports": {
      const type = String(args.report_type || "").toLowerCase();
      const tableMap = {
        damage: { table: "damage_entries", label: "Damage Report (damage_entries)" },
        purchase_return: { table: "purchase_return_details", label: "Purchase Return Report (purchase_return_details)" },
        purchase_order_full: { table: "purchase_order_details", label: "Purchase Order Details (purchase_order_details)" },
        cash_closing: { table: "daily_cash_closing", label: "Daily Cash Closing (daily_cash_closing)" }
      };
      const entry = tableMap[type] || tableMap.damage;
      const limit = Math.min(Number(args.limit) || 20, 40);
      const { data } = await sbGet(`${entry.table}?select=*&order=id.desc&limit=${limit}`).catch(() => ({ data: [] }));
      if (Array.isArray(data) && data.length > 0) {
        return { rls_protected: false, report: entry.label, count: data.length, rows: data };
      }
      return {
        rls_protected: false,
        report: entry.label,
        count: 0,
        rows: [],
        message: `No records found in ${entry.label}.`
      };
    }

    case "search_quotations": {
      const filters = [];
      if (args.quotation_number != null && args.quotation_number !== "") filters.push(`quotation_number=eq.${Number(args.quotation_number)}`);
      if (args.customer_name) filters.push(`customer_name=ilike.*${encodeURIComponent(sanitizeIlike(args.customer_name))}*`);
      if (args.customer_mobile) filters.push(`customer_mobile=ilike.*${encodeURIComponent(sanitizeIlike(args.customer_mobile))}*`);
      if (args.status) filters.push(`status=ilike.*${encodeURIComponent(sanitizeIlike(args.status))}*`);
      if (args.salesman) filters.push(`salesman=ilike.*${encodeURIComponent(sanitizeIlike(args.salesman))}*`);
      if (args.remark_query) filters.push(`remark=ilike.*${encodeURIComponent(sanitizeIlike(args.remark_query))}*`);
      if (args.date_from) filters.push(`quotation_date=gte.${encodeURIComponent(args.date_from)}`);
      if (args.date_to) filters.push(`quotation_date=lte.${encodeURIComponent(args.date_to)}`);

      const limit = Math.min(Number(args.limit) || 10, 30);
      const qStr = `quotation_details?select=id,series_code,quotation_number,quotation_date,customer_name,customer_mobile,total_amount,status,converted,salesman,created_by,remark,follow_up${filters.length ? "&" + filters.join("&") : ""}&order=id.desc&limit=${limit}`;
      const { data } = await sbGet(qStr);
      const totalSum = (data || []).reduce((acc, q) => acc + (Number(q.total_amount) || 0), 0);
      return {
        count: (data || []).length,
        sum_of_returned_quotations: round2(totalSum),
        quotations: data || []
      };
    }

    case "get_quotation_items": {
      let quotation = null;
      if (args.quotation_id) {
        const { data } = await sbGet(`quotation_details?id=eq.${Number(args.quotation_id)}&limit=1`);
        quotation = data?.[0] || null;
      } else if (args.quotation_number) {
        const { data } = await sbGet(`quotation_details?quotation_number=eq.${Number(args.quotation_number)}&order=id.desc&limit=1`);
        quotation = data?.[0] || null;
      }
      if (!quotation) return { found: false, message: "Quotation not found" };
      const { data: items } = await sbGet(
        `quotation_item_details?quotation_id=eq.${quotation.id}&select=item_code,item_name,quantity,price,sales_price,sales_price_gst,gst_percent,discount_percent,hsn_code&order=id.asc&limit=200`
      );
      return { found: true, quotation, item_count: (items || []).length, items: items || [] };
    }

    case "search_sales": {
      const filters = [];
      if (args.sales_number != null && args.sales_number !== "") filters.push(`sales_number=eq.${Number(args.sales_number)}`);
      if (args.invoice_number) filters.push(`invoice_number=ilike.*${encodeURIComponent(sanitizeIlike(args.invoice_number))}*`);
      if (args.customer_name) filters.push(`customer_name=ilike.*${encodeURIComponent(sanitizeIlike(args.customer_name))}*`);
      if (args.customer_mobile) filters.push(`customer_mobile=ilike.*${encodeURIComponent(sanitizeIlike(args.customer_mobile))}*`);
      if (args.payment_type) filters.push(`payment_type=ilike.*${encodeURIComponent(sanitizeIlike(args.payment_type))}*`);
      if (args.salesman) filters.push(`salesman=ilike.*${encodeURIComponent(sanitizeIlike(args.salesman))}*`);
      if (args.only_credit_balance) filters.push(`balance_amount=gt.0`);
      if (args.date_from) filters.push(`bill_date=gte.${encodeURIComponent(args.date_from)}`);
      if (args.date_to) filters.push(`bill_date=lte.${encodeURIComponent(args.date_to)}`);

      const limit = Math.min(Number(args.limit) || 12, 30);
      const qStr = `sales_details?select=id,series_code,sales_number,invoice_number,bill_date,customer_name,customer_mobile,invoice_amount,paid_amount,balance_amount,payment_type,status,salesman,created_by,department${filters.length ? "&" + filters.join("&") : ""}&order=id.desc&limit=${limit}`;
      const { data } = await sbGet(qStr);
      const sumAmount = (data || []).reduce((acc, s) => acc + (Number(s.invoice_amount) || 0), 0);
      const sumBalance = (data || []).reduce((acc, s) => acc + (Number(s.balance_amount) || 0), 0);
      return { count: (data || []).length, sum_amount: round2(sumAmount), sum_balance: round2(sumBalance), sales: data || [] };
    }

    case "get_sales_items": {
      let sale = null;
      if (args.sales_id) {
        const { data } = await sbGet(`sales_details?id=eq.${Number(args.sales_id)}&limit=1`);
        sale = data?.[0] || null;
      } else if (args.sales_number) {
        const { data } = await sbGet(`sales_details?sales_number=eq.${Number(args.sales_number)}&order=id.desc&limit=1`);
        sale = data?.[0] || null;
      }
      if (!sale) return { found: false, message: "Sales bill not found" };
      const { data: items } = await sbGet(
        `sales_item_details?sales_id=eq.${sale.id}&select=item_code,item_name,quantity,price,discount_percent,sales_price,sales_price_gst,gst_percent,hsn_code&order=id.asc&limit=200`
      );
      return { found: true, sale, item_count: (items || []).length, items: items || [] };
    }

    case "get_sales_summary": {
      const filters = ["or=(status.is.null,status.neq.CANCELLED)"];
      if (args.date_from) filters.push(`bill_date=gte.${encodeURIComponent(args.date_from)}`);
      if (args.date_to) filters.push(`bill_date=lte.${encodeURIComponent(args.date_to)}`);
      if (args.payment_type) filters.push(`payment_type=ilike.*${encodeURIComponent(sanitizeIlike(args.payment_type))}*`);
      if (args.salesman) filters.push(`salesman=ilike.*${encodeURIComponent(sanitizeIlike(args.salesman))}*`);

      const rows = await sbFetchAllParallel(
        `sales_details?select=id,invoice_amount,payable,paid_amount,balance_amount,payment_type,bill_date,salesman,status&${filters.join("&")}&order=id.desc`,
        8000,
        4
      );
      // Include linked packing amounts just like dashboard.html!
      const sIds = rows.map((r) => r.id).filter(Boolean);
      const packRows = sIds.length ? await sbFetchByIdChunks("sales_packing_details", "sales_id,packing_amount,status", "sales_id", sIds) : [];
      const packMap = new Map();
      for (const p of packRows) {
        if (!isCancelledRow(p) && !packMap.has(String(p.sales_id))) packMap.set(String(p.sales_id), Number(p.packing_amount || 0));
      }

      let totalAmount = 0, totalPaid = 0, totalBalance = 0;
      const byPayment = {};
      for (const r of rows) {
        if (isCancelledRow(r)) continue;
        const packAmt = packMap.get(String(r.id)) || 0;
        const amt = packAmt > 0 ? packAmt : (Number(r.payable != null ? r.payable : r.invoice_amount) || 0);
        const paid = Number(r.paid_amount) || 0;
        const bal = Number(r.balance_amount) || 0;
        const ptype = String(r.payment_type || "CASH").toUpperCase();
        totalAmount += amt;
        totalPaid += paid;
        totalBalance += bal;
        if (!byPayment[ptype]) byPayment[ptype] = { count: 0, amount: 0, balance: 0 };
        byPayment[ptype].count++;
        byPayment[ptype].amount = round2(byPayment[ptype].amount + amt);
        byPayment[ptype].balance = round2(byPayment[ptype].balance + bal);
      }

      return {
        date_from: args.date_from || "all",
        date_to: args.date_to || "all",
        bill_count: rows.length,
        total_sales_amount: round2(totalAmount),
        total_paid_amount: round2(totalPaid),
        total_pending_balance: round2(totalBalance),
        breakdown_by_payment_type: byPayment
      };
    }

    case "search_item_sales_history": {
      const q = sanitizeIlike(args.item_query || "");
      const enc = encodeURIComponent(q);
      const filters = [];
      if (q) filters.push(`or=(item_name.ilike.*${enc}*,item_code.ilike.*${enc}*)`);
      const limit = Math.min(Number(args.limit) || 15, 40);
      const { data } = await sbGet(
        `sales_item_details?select=sales_id,item_code,item_name,quantity,price,discount_percent,sales_price,sales_price_gst,gst_percent,created_at${filters.length ? "&" + filters.join("&") : ""}&order=id.desc&limit=${limit}`
      );
      const totalQty = (data || []).reduce((a, x) => a + (Number(x.quantity) || 0), 0);
      return { count: (data || []).length, total_qty_in_returned: round2(totalQty), sales_items: data || [] };
    }

    case "search_sales_orders": {
      const filters = [];
      if (args.order_number != null && args.order_number !== "") filters.push(`order_number=eq.${Number(args.order_number)}`);
      if (args.customer_name) filters.push(`customer_name=ilike.*${encodeURIComponent(sanitizeIlike(args.customer_name))}*`);
      if (args.status) filters.push(`status=ilike.*${encodeURIComponent(sanitizeIlike(args.status))}*`);
      const limit = Math.min(Number(args.limit) || 10, 25);
      const { data } = await sbGet(`sales_order_details?select=id,series_code,order_number,order_date,customer_name,customer_mobile,total_amount,advance_amount,balance_amount,converted,status,salesman${filters.length ? "&" + filters.join("&") : ""}&order=id.desc&limit=${limit}`);
      return { count: (data || []).length, sales_orders: data || [] };
    }

    case "search_sales_returns": {
      const filters = [];
      if (args.customer_name) filters.push(`customer_name=ilike.*${encodeURIComponent(sanitizeIlike(args.customer_name))}*`);
      if (args.date_from) filters.push(`return_date=gte.${encodeURIComponent(args.date_from)}`);
      if (args.date_to) filters.push(`return_date=lte.${encodeURIComponent(args.date_to)}`);
      const limit = Math.min(Number(args.limit) || 15, 40);
      const { data } = await sbGet(`sales_return_details?select=id,return_number,return_date,customer_name,customer_mobile,total_return_amount,approval_status,is_accepted,return_payment_type,settlement_mode,cash_refund_amount,credit_adjustment_amount${filters.length ? "&" + filters.join("&") : ""}&order=id.desc&limit=${limit}`);
      const rows = data || [];
      const total = rows.reduce((acc, r) => acc + numVal(r.total_return_amount), 0);
      const pendingCount = rows.filter((r) => r.is_accepted !== true && normKey(r.approval_status) !== "approved").length;
      return { count: rows.length, pending_count: pendingCount, total_return_amount: round2(total), sales_returns: rows };
    }

    case "search_purchases": {
      const filters = [];
      if (args.supplier_name) filters.push(`supplier_name=ilike.*${encodeURIComponent(sanitizeIlike(args.supplier_name))}*`);
      if (args.purchase_number) filters.push(`purchase_number=ilike.*${encodeURIComponent(sanitizeIlike(args.purchase_number))}*`);
      if (args.invoice_number) filters.push(`invoice_number=ilike.*${encodeURIComponent(sanitizeIlike(args.invoice_number))}*`);
      if (args.date_from) filters.push(`bill_date=gte.${encodeURIComponent(args.date_from)}`);
      if (args.date_to) filters.push(`bill_date=lte.${encodeURIComponent(args.date_to)}`);
      const limit = Math.min(Number(args.limit) || 15, 40);
      const { data } = await sbGet(`purchase_details?select=id,purchase_number,bill_date,supplier_name,invoice_number,invoice_date,invoice_amount,payable,special_discount${filters.length ? "&" + filters.join("&") : ""}&order=id.desc&limit=${limit}`);
      const total = (data || []).reduce((acc, p) => acc + numVal(p.payable || p.invoice_amount), 0);
      return { count: (data || []).length, total_purchase_amount: round2(total), purchases: data || [] };
    }

    case "search_purchase_items": {
      const filters = [];
      if (args.purchase_id) filters.push(`purchase_id=eq.${Number(args.purchase_id)}`);
      if (args.item_query) {
        const q = encodeURIComponent(sanitizeIlike(args.item_query));
        filters.push(`or=(item_name.ilike.*${q}*,item_code.ilike.*${q}*)`);
      }
      const limit = Math.min(Number(args.limit) || 15, 40);
      const { data } = await sbGet(`purchase_item_details?select=purchase_id,item_code,item_name,quantity,price,discount_percent,purchase_price,purchase_price_gst,landing,gst_percent,created_at${filters.length ? "&" + filters.join("&") : ""}&order=id.desc&limit=${limit}`);
      return { count: (data || []).length, purchase_items: data || [] };
    }

    case "search_pending_purchase_orders": {
      const filters = [];
      if (args.item_query) {
        const q = encodeURIComponent(sanitizeIlike(args.item_query));
        filters.push(`or=(item_name.ilike.*${q}*,item_code.ilike.*${q}*)`);
      }
      const limit = Math.min(Number(args.limit) || 15, 40);
      const { data } = await sbGet(`purchase_order_pending_view?select=item_code,item_name,total_pending${filters.length ? "&" + filters.join("&") : ""}&order=total_pending.desc&limit=${limit}`);
      return { count: (data || []).length, pending_orders: data || [] };
    }

    case "search_customers": {
      const q = sanitizeIlike(args.query || args.mobile || "");
      const limit = Math.min(Number(args.limit) || 10, 25);
      const enc = encodeURIComponent(q);
      const custFilter = q ? `&or=(name.ilike.*${enc}*,mobile.ilike.*${enc}*)` : "";
      const [custRes, crmRes] = await Promise.all([
        sbGet(`customers?select=customer_id,name,mobile,address,gst_number,customer_remark${custFilter}&order=customer_id.desc&limit=${limit}`),
        sbGet(`crm_customers?select=id,name,mobile,salesman,priority,next_followup_date,notes,address${custFilter}&order=id.desc&limit=10`).catch(() => ({ data: [] }))
      ]);
      return { customers: custRes.data || [], crm_customers: crmRes.data || [] };
    }

    case "search_suppliers": {
      const q = sanitizeIlike(args.query || "");
      const limit = Math.min(Number(args.limit) || 12, 30);
      const enc = encodeURIComponent(q);
      const filter = q ? `&or=(name.ilike.*${enc}*,mobile.ilike.*${enc}*)` : "";
      const { data } = await sbGet(`suppliers?select=supplier_id,name,mobile,address,gst_number${filter}&order=name.asc&limit=${limit}`);
      return { count: (data || []).length, suppliers: data || [] };
    }

    case "search_cash_transactions": {
      const filters = [];
      if (args.party_name) filters.push(`party_name=ilike.*${encodeURIComponent(sanitizeIlike(args.party_name))}*`);
      if (args.txn_type) filters.push(`txn_type=ilike.*${encodeURIComponent(sanitizeIlike(args.txn_type))}*`);
      if (args.approval_status) filters.push(`approval_status=ilike.*${encodeURIComponent(sanitizeIlike(args.approval_status))}*`);
      if (args.date_from) filters.push(`txn_date=gte.${encodeURIComponent(args.date_from)}`);
      if (args.date_to) filters.push(`txn_date=lte.${encodeURIComponent(args.date_to)}`);
      const limit = Math.min(Number(args.limit) || 20, 50);
      const { data } = await sbGet(
        `cash_transactions?select=id,voucher_no,txn_date,txn_type,party_name,customer_mobile,amount,approval_status,reference_type,remarks${filters.length ? "&" + filters.join("&") : ""}&order=id.desc&limit=${limit}`
      );
      const rows = data || [];
      const receiptsSum = rows.filter((c) => normKey(c.txn_type) === "receipt").reduce((a, c) => a + numVal(c.amount), 0);
      const paymentsSum = rows.filter((c) => normKey(c.txn_type) === "payment").reduce((a, c) => a + numVal(c.amount), 0);
      return {
        count: rows.length,
        receipts_total: round2(receiptsSum),
        payments_total: round2(paymentsSum),
        transactions: rows
      };
    }

    case "search_hsn_codes": {
      const q = sanitizeIlike(args.query || "");
      const enc = encodeURIComponent(q);
      const filter = q ? `&or=(hsn_code.ilike.*${enc}*,description.ilike.*${enc}*)` : "";
      const { data } = await sbGet(`hsn_codes?select=hsn_code,description,gst_percent,cgst_percent,sgst_percent,igst_percent${filter}&limit=20`);
      return { count: (data || []).length, hsn_codes: data || [] };
    }

    case "calculate_item_price": {
      if (!memoryCatalog || memoryCatalog.length === 0) await initCatalog();
      const query = String(args.item_code_or_query || args.item_code || args.item_query || "").trim();
      if (!query) return { error: "item_code_or_query is required" };

      const qNorm = normalizeSearch(query);
      let item = (memoryCatalog || []).find((i) => i._codeNorm === qNorm || i.item_code.toLowerCase() === query.toLowerCase());
      if (!item) {
        const sr = localSearchProducts(query, { limit: 5 });
        if (!sr.items.length) return { found: false, message: `No exact item found for "${query}"` };
        item = sr.items[0];
      }

      const tier = String(args.price_tier || "price1").toLowerCase().replace(/\s+/g, "");
      const gst = Number(item.gst_percent) || 0;
      const mult = 1 + gst / 100;

      let baseExcl = item.price1;
      let baseIncl = item.price1_gst;
      if (tier === "price2" || tier === "2") { baseExcl = item.price2; baseIncl = item.price2_gst; }
      else if (tier === "price3" || tier === "3") { baseExcl = item.price3; baseIncl = item.price3_gst; }
      else if (tier === "landing" || tier === "l") { baseIncl = item.landing; baseExcl = item.landing_before_gst; }
      else if (tier === "purchase") { baseExcl = item.purchase_price; baseIncl = item.purchase_price_gst; }

      const qty = Math.max(0, Number(args.quantity ?? 1) || 1);
      const disc = Math.min(100, Math.max(0, Number(args.discount_percent || 0)));
      const extraDisc = Math.min(100, Math.max(0, Number(args.extra_discount_percent || 0)));

      if (args.target_selling_price != null && Number(args.target_selling_price) > 0) {
        const target = Number(args.target_selling_price);
        const targetExcl = gst > 0 ? round2(target / mult) : round2(target);
        const effDisc = baseIncl > 0 ? round2(((baseIncl - target) / baseIncl) * 100) : 0;
        const profitUnit = round2(target - item.landing);
        return {
          found: true,
          item_code: item.item_code,
          item_name: item.item_name,
          price_tier: tier,
          original_unit_price_incl_gst: round2(baseIncl),
          target_unit_price_incl_gst: round2(target),
          target_unit_price_before_gst: targetExcl,
          effective_discount_percent: effDisc,
          quantity: qty,
          total_amount: round2(target * qty),
          rounded_bill_total: Math.round(target * qty),
          landing_incl_gst: item.landing,
          profit_per_unit: profitUnit,
          total_profit: round2(profitUnit * qty),
          below_landing: item.landing > 0 && target < item.landing
        };
      }

      let pGstAfter = baseIncl - (baseIncl * disc / 100);
      if (extraDisc > 0) pGstAfter = pGstAfter - (pGstAfter * extraDisc / 100);
      const unitWithGst = round2(pGstAfter);
      const unitBeforeGst = gst > 0 ? round2(pGstAfter / mult) : unitWithGst;
      const gstPerUnit = round2(unitWithGst - unitBeforeGst);
      const discountAmtUnit = round2(baseIncl - pGstAfter);
      const totalWithGst = round2(pGstAfter * qty);
      const totalBeforeGst = gst > 0 ? round2(totalWithGst / mult) : totalWithGst;
      const profitUnit = round2(pGstAfter - item.landing);

      return {
        found: true,
        item_code: item.item_code,
        item_name: item.item_name,
        price_tier: tier,
        gst_percent: gst,
        original_price_incl_gst: round2(baseIncl),
        original_price_before_gst: round2(baseExcl),
        discount_percent: disc,
        extra_discount_percent: extraDisc,
        discount_amount_per_unit: discountAmtUnit,
        unit_price_incl_gst: unitWithGst,
        unit_price_before_gst: unitBeforeGst,
        gst_amount_per_unit: gstPerUnit,
        quantity: qty,
        total_with_gst: totalWithGst,
        total_before_gst: totalBeforeGst,
        rounded_bill_total: Math.round(totalWithGst),
        landing_incl_gst: item.landing,
        profit_per_unit: profitUnit,
        total_profit: round2(profitUnit * qty),
        below_landing: item.landing > 0 && pGstAfter < item.landing
      };
    }

    case "calculate_bill_estimate": {
      if (!memoryCatalog || memoryCatalog.length === 0) await initCatalog();
      const lines = Array.isArray(args.items) ? args.items : [];
      if (!lines.length) return { error: "items array is required" };
      const billDiscount = Math.min(100, Math.max(0, Number(args.overall_discount_percent || 0)));

      const computed = [];
      let grandTotal = 0, grandBeforeGst = 0, grandLanding = 0;

      for (const line of lines.slice(0, 20)) {
        const q = String(line.item_code_or_query || line.item_query || "").trim();
        const qNorm = normalizeSearch(q);
        let item = (memoryCatalog || []).find((i) => i._codeNorm === qNorm || i.item_code.toLowerCase() === q.toLowerCase());
        if (!item) {
          const sr = localSearchProducts(q, { limit: 3 });
          item = sr.items[0] || null;
        }
        if (!item) { computed.push({ query: q, found: false }); continue; }
        const tier = String(line.price_tier || "price1").toLowerCase();
        const baseIncl = tier === "price2" ? item.price2_gst : tier === "price3" ? item.price3_gst : item.price1_gst;
        const disc = Math.min(100, Math.max(0, Number(line.discount_percent ?? billDiscount) || 0));
        const qty = Math.max(0, Number(line.quantity ?? 1) || 1);
        const gst = Number(item.gst_percent) || 0;
        const unitAfter = baseIncl - (baseIncl * disc / 100);
        const lineTotal = round2(unitAfter * qty);
        const lineBeforeGst = gst > 0 ? round2(lineTotal / (1 + gst / 100)) : lineTotal;
        grandTotal += lineTotal;
        grandBeforeGst += lineBeforeGst;
        grandLanding += item.landing * qty;
        computed.push({
          found: true,
          item_code: item.item_code,
          item_name: item.item_name,
          quantity: qty,
          unit_price_incl_gst: round2(unitAfter),
          discount_percent: disc,
          line_total: lineTotal
        });
      }

      const exactTotal = round2(grandTotal);
      const roundedPayable = Math.round(exactTotal);
      return {
        lines: computed,
        total_before_gst: round2(grandBeforeGst),
        total_gst: round2(exactTotal - grandBeforeGst),
        exact_grand_total: exactTotal,
        round_off: round2(roundedPayable - exactTotal),
        payable_total: roundedPayable,
        estimated_profit: round2(exactTotal - grandLanding)
      };
    }

    case "calculate_price": {
      const base = Number(args.base_price) || 0;
      const disc = Math.min(100, Math.max(0, Number(args.discount_percent || 0)));
      const gst = Number(args.gst_percent) || 0;
      const qty = Math.max(0, Number(args.quantity ?? 1) || 1);
      const isGstIncluded = args.base_includes_gst !== false;

      const afterDiscountRaw = base - (base * disc / 100);
      const discountAmount = round2(base - afterDiscountRaw);
      let priceWithoutGst, priceWithGst;
      if (isGstIncluded) {
        priceWithGst = round2(afterDiscountRaw);
        priceWithoutGst = gst > 0 ? round2(afterDiscountRaw / (1 + gst / 100)) : priceWithGst;
      } else {
        priceWithoutGst = round2(afterDiscountRaw);
        priceWithGst = round2(afterDiscountRaw * (1 + gst / 100));
      }

      const totalWithGst = round2(afterDiscountRaw * (isGstIncluded ? 1 : (1 + gst / 100)) * qty);
      const totalBeforeGst = gst > 0 ? round2(totalWithGst / (1 + gst / 100)) : totalWithGst;

      return {
        base_price: round2(base),
        base_includes_gst: isGstIncluded,
        discount_percent: disc,
        discount_amount_per_unit: discountAmount,
        gst_percent: gst,
        unit_before_gst: priceWithoutGst,
        unit_with_gst: priceWithGst,
        quantity: qty,
        total_before_gst: totalBeforeGst,
        total_with_gst: totalWithGst,
        rounded_bill_total: Math.round(totalWithGst)
      };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}
