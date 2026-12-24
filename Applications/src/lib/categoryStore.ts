/**
 * Shared persistent custom Product Category store (localStorage + Native Android SharedPreferences).
 * Starts 100% empty — only stores categories created by the user, merged live with
 * unique `category` values from Supabase `stock_items` across both AI Photo Studio & Stock pages.
 */

const SAVED_CATEGORIES_KEY = 'vajra_product_categories_v1';

export function loadSavedCustomCategories(): string[] {
  try {
    let raw = localStorage.getItem(SAVED_CATEGORIES_KEY);
    if (!raw) {
      const w = window as unknown as { VajraAndroid?: { getPref?: (k: string) => string | null } };
      raw = w?.VajraAndroid?.getPref?.(SAVED_CATEGORIES_KEY) || null;
    }
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .map((s) => String(s || '').trim().toUpperCase())
          .filter(Boolean)
      )
    ).sort();
  } catch {
    return [];
  }
}

export function persistCustomCategoryList(list: string[]): string[] {
  const unique = Array.from(
    new Set(list.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean))
  ).sort();
  const json = JSON.stringify(unique);
  try {
    localStorage.setItem(SAVED_CATEGORIES_KEY, json);
  } catch {
    // ignore
  }
  try {
    const w = window as unknown as { VajraAndroid?: { setPref?: (k: string, v: string) => void } };
    w?.VajraAndroid?.setPref?.(SAVED_CATEGORIES_KEY, json);
  } catch {
    // ignore
  }
  return unique;
}

export function addSavedCustomCategory(cat: string): string[] {
  const clean = cat.trim().toUpperCase();
  const existing = loadSavedCustomCategories();
  if (!clean || existing.includes(clean)) return existing;
  return persistCustomCategoryList([...existing, clean]);
}
