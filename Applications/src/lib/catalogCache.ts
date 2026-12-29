import { sb } from './supabase';
import { CustomerRow, StockBalanceRow, StockItemFull } from './types';
import { fetchAllPaginated, LoadProgress } from './format';

let cachedStockBalance: StockBalanceRow[] | null = null;
let cachedStockFull: StockItemFull[] | null = null;
let cachedCustomers: CustomerRow[] | null = null;
let cachedSeries: string[] | null = null;

export function getCachedStockBalance(): StockBalanceRow[] | null {
  return cachedStockBalance;
}

export function getCachedStockFull(): StockItemFull[] | null {
  return cachedStockFull;
}

export function clearCatalogCache(): void {
  cachedStockBalance = null;
  cachedStockFull = null;
  cachedCustomers = null;
}

export async function loadStockBalanceWithProgress(
  forceRefresh = false,
  onProgress?: (p: LoadProgress) => void
): Promise<StockBalanceRow[]> {
  if (!forceRefresh && cachedStockBalance && cachedStockBalance.length > 0) {
    onProgress?.({
      label: 'Stock ready',
      loaded: cachedStockBalance.length,
      total: cachedStockBalance.length,
      remaining: 0,
      percent: 100,
    });
    return cachedStockBalance;
  }

  const rows = await fetchAllPaginated<StockBalanceRow>(
    (from, to) =>
      sb
        .from('stock_balance_view')
        .select('*', { count: 'exact' })
        .order('item_name', { ascending: true })
        .range(from, to),
    1000,
    30000,
    (p) => onProgress?.({ ...p, label: 'Loading Stock...' })
  );

  cachedStockBalance = rows;
  return rows;
}

export async function loadStockFullWithProgress(
  forceRefresh = false,
  onProgress?: (p: LoadProgress) => void
): Promise<StockItemFull[]> {
  if (!forceRefresh && cachedStockFull && cachedStockFull.length > 0) {
    onProgress?.({
      label: 'Stock & Photos ready',
      loaded: cachedStockFull.length,
      total: cachedStockFull.length,
      remaining: 0,
      percent: 100,
    });
    return cachedStockFull;
  }

  const balRows = await loadStockBalanceWithProgress(forceRefresh, (p) =>
    onProgress?.({
      ...p,
      label: 'Loading Stock Balance...',
      percent: Math.round(p.percent * 0.65),
    })
  );

  const imgRows = await fetchAllPaginated<{
    id?: number;
    item_code: string;
    product_image_url?: string | null;
    product_image_alt?: string | null;
    product_image_updated_at?: string | null;
    brand?: string | null;
    category?: string | null;
  }>(
    (from, to) =>
      sb
        .from('stock_items')
        .select('id, item_code, product_image_url, product_image_alt, product_image_updated_at, brand, category', {
          count: 'exact',
        })
        .range(from, to),
    1000,
    30000,
    (p) =>
      onProgress?.({
        ...p,
        label: 'Loading Product Details & Images...',
        percent: 65 + Math.round(p.percent * 0.35),
      })
  ).catch(() => []);

  const imgMap = new Map(imgRows.map((r) => [r.item_code, r]));
  const merged: StockItemFull[] = balRows.map((b) => {
    const extra = imgMap.get(b.item_code);
    return {
      ...b,
      id: extra?.id,
      product_image_url: extra?.product_image_url || null,
      product_image_alt: extra?.product_image_alt || null,
      product_image_updated_at: extra?.product_image_updated_at || null,
      brand: extra?.brand || null,
      category: extra?.category || null,
    };
  });

  cachedStockFull = merged;
  onProgress?.({
    label: 'Stock Loaded',
    loaded: merged.length,
    total: merged.length,
    remaining: 0,
    percent: 100,
  });
  return merged;
}

export async function loadCustomersCached(forceRefresh = false): Promise<CustomerRow[]> {
  if (!forceRefresh && cachedCustomers) return cachedCustomers;
  const rows = await fetchAllPaginated<CustomerRow>((from, to) =>
    sb.from('customers').select('customer_id, name, mobile, address, gst_number, state_code').range(from, to)
  ).catch(() => []);
  cachedCustomers = rows;
  return rows;
}

export async function loadSeriesCached(): Promise<string[]> {
  if (cachedSeries) return cachedSeries;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await sb.from('bill_series').select('series_code').order('series_code', { ascending: true });
    if (!error) {
      const list = (data || []).map((s: { series_code: string }) => String(s.series_code || '').trim().toUpperCase()).filter(Boolean);
      if (list.length) {
        cachedSeries = list;
        return cachedSeries;
      }
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 600));
  }
  // Never cache a transient cold-start fallback; default safely to W (never A).
  return ['W'];
}

export function updateCachedProductImage(
  itemCode: string,
  url: string | null,
  updatedAt: string | null,
  category?: string | null
): void {
  if (cachedStockFull) {
    cachedStockFull = cachedStockFull.map((p) =>
      p.item_code === itemCode
        ? {
            ...p,
            product_image_url: url,
            product_image_updated_at: updatedAt,
            ...(category !== undefined ? { category } : {}),
          }
        : p
    );
  }
}

export function updateCachedProductCategory(itemCode: string, category: string | null): void {
  if (cachedStockFull) {
    cachedStockFull = cachedStockFull.map((p) =>
      p.item_code === itemCode ? { ...p, category } : p
    );
  }
}
