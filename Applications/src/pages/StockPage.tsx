import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  Package,
  RefreshCw,
  X,
  Image as ImageIcon,
  Tag,
  Check,
  ChevronDown,
  ChevronUp,
  Plus,
  Loader2,
  Camera,
} from 'lucide-react';
import { sb } from '../lib/supabase';
import { useToast } from '../components/Toast';
import { StockItemFull } from '../lib/types';
import { formatDateTime, formatINR, LoadProgress, optimizeCloudinaryUrl } from '../lib/format';
import { loadStockFullWithProgress, updateCachedProductCategory } from '../lib/catalogCache';
import { addSavedCustomCategory, loadSavedCustomCategories } from '../lib/categoryStore';
import { LoadingProgressBar } from '../components/LoadingProgressBar';
import { playKeySound } from '../lib/keySound';

interface MovementRow {
  reference_id?: number;
  txn_type?: string;
  final_effect?: number;
  last_updated?: string;
}

export const StockPage: React.FC = () => {
  const { toast } = useToast();
  const [items, setItems] = useState<StockItemFull[]>([]);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<LoadProgress>({
    label: 'Loading Stock...',
    loaded: 0,
    total: null,
    remaining: null,
    percent: 5,
  });
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'photo' | 'in' | 'low' | 'zero'>('all');
  const [dept, setDept] = useState<'ALL' | 'ELECTRICAL' | 'PLUMBING' | 'INTERLOCK'>('ALL');

  const [selected, setSelected] = useState<StockItemFull | null>(null);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [loadingMov, setLoadingMov] = useState(false);

  // Category editor inside Stock Item Drawer (preserves existing photo 100%!)
  const [categoryInput, setCategoryInput] = useState('');
  const [savedCustomCategories, setSavedCustomCategories] = useState<string[]>(() => loadSavedCustomCategories());
  const [showCatDrop, setShowCatDrop] = useState(false);
  const [savingCategory, setSavingCategory] = useState(false);

  const load = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setProgress({ label: 'Loading Stock...', loaded: 0, total: null, remaining: null, percent: 5 });
      try {
        const merged = await loadStockFullWithProgress(forceRefresh, (p) => setProgress(p));
        setItems(merged);
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to load stock', 'error');
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    load(false);
  }, [load]);

  const photoCount = useMemo(
    () => items.filter((it) => Boolean(it.product_image_url && it.product_image_url.trim())).length,
    [items]
  );

  const allCategories = useMemo(() => {
    const set = new Set<string>(savedCustomCategories);
    for (let i = 0; i < items.length; i++) {
      const c = (items[i].category || '').trim().toUpperCase();
      if (c) set.add(c);
    }
    return Array.from(set).sort();
  }, [items, savedCustomCategories]);

  const filteredCategories = useMemo(() => {
    const q = categoryInput.trim().toUpperCase();
    if (!q) return allCategories;
    return allCategories.filter((c) => c.includes(q));
  }, [allCategories, categoryInput]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);
    return items.filter((it) => {
      const bal = Number(it.balance || 0);
      const minQ = Number(it.minimum_qty || 0);
      if (dept !== 'ALL' && String(it.department || 'ALL').toUpperCase() !== dept) return false;
      if (stockFilter === 'photo' && !(it.product_image_url && it.product_image_url.trim())) return false;
      if (stockFilter === 'in' && bal <= 0) return false;
      if (stockFilter === 'zero' && bal > 0) return false;
      if (stockFilter === 'low' && !(bal > 0 && minQ > 0 && bal <= minQ)) return false;
      if (!tokens.length) return true;
      const hay = `${it.item_code} ${it.item_name} ${it.barcode || ''} ${it.hsn_code || ''} ${it.brand || ''} ${it.category || ''}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [items, search, stockFilter, dept]);

  const openItemDrawer = async (it: StockItemFull) => {
    setSelected(it);
    setCategoryInput((it.category || '').trim().toUpperCase());
    setShowCatDrop(false);
    setMovements([]);
    setLoadingMov(true);
    const { data } = await sb
      .from('stock_transaction_final')
      .select('*')
      .eq('item_code', it.item_code)
      .order('last_updated', { ascending: false })
      .limit(40);
    setMovements((data || []) as MovementRow[]);
    setLoadingMov(false);
  };

  const handleSaveCategory = async () => {
    if (!selected) return;
    const cleanCat = categoryInput.trim().toUpperCase();
    setSavingCategory(true);
    try {
      // Updates ONLY `category` — keeps product_image_url, price, and stock 100% untouched!
      const { error: dbErr } = await sb
        .from('stock_items')
        .update({ category: cleanCat || null })
        .eq('item_code', selected.item_code);
      if (dbErr) throw dbErr;

      if (cleanCat) {
        setSavedCustomCategories(addSavedCustomCategory(cleanCat));
      }
      updateCachedProductCategory(selected.item_code, cleanCat || null);
      setItems((prev) =>
        prev.map((p) => (p.item_code === selected.item_code ? { ...p, category: cleanCat || null } : p))
      );
      setSelected((prev) => (prev ? { ...prev, category: cleanCat || null } : prev));
      setShowCatDrop(false);
      playKeySound('success');
      toast(cleanCat ? `Category saved: ${cleanCat}` : 'Category cleared.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update category', 'error');
    } finally {
      setSavingCategory(false);
    }
  };

  return (
    <div className="space-y-4 animate-in">
      <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs space-y-2.5">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search item name, code, category, brand..."
              className="w-full h-10 pl-9 pr-3 rounded-xl bg-slate-50 border border-slate-200 text-sm"
            />
          </div>
          <button
            onClick={() => load(true)}
            disabled={loading}
            className="px-3 h-10 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200"
            title="Refresh live stock"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { id: 'all', label: `All (${items.length})` },
              { id: 'photo', label: `With Photo (${photoCount})` },
              { id: 'in', label: 'In Stock' },
              { id: 'low', label: 'Low Stock' },
              { id: 'zero', label: 'Zero / Neg' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              onClick={() => setStockFilter(f.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1 ${
                stockFilter === f.id
                  ? f.id === 'photo'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {f.id === 'photo' && <Camera className="w-3 h-3" />}
              {f.label}
            </button>
          ))}
          <select
            value={dept}
            onChange={(e) => setDept(e.target.value as typeof dept)}
            className="ml-auto px-2.5 py-1.5 rounded-xl bg-slate-100 text-xs font-bold text-slate-700"
          >
            <option value="ALL">All Dept</option>
            <option value="ELECTRICAL">Electrical</option>
            <option value="PLUMBING">Plumbing</option>
            <option value="INTERLOCK">Interlock</option>
          </select>
        </div>
      </div>

      {loading ? (
        <LoadingProgressBar label="Loading Stock..." progress={progress} />
      ) : (
        <div className="space-y-2">
          {filtered.slice(0, 120).map((it) => {
            const bal = Number(it.balance || 0);
            return (
              <button
                key={it.item_code}
                onClick={() => openItemDrawer(it)}
                className="w-full text-left bg-white rounded-2xl border border-slate-200/80 p-3 shadow-xs hover:border-blue-300 flex items-center gap-3 transition"
              >
                <div className="w-12 h-12 rounded-xl bg-slate-100 border border-slate-200 overflow-hidden flex items-center justify-center shrink-0">
                  {it.product_image_url ? (
                    <img
                      src={optimizeCloudinaryUrl(it.product_image_url, 120)}
                      alt={it.item_name}
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <ImageIcon className="w-5 h-5 text-slate-300" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">{it.item_name}</div>
                  <div className="text-[11px] text-slate-500 flex items-center gap-1.5 flex-wrap mt-0.5">
                    <span>{it.item_code}</span>
                    {it.category ? (
                      <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 text-[9px] font-black uppercase">
                        {it.category}
                      </span>
                    ) : it.product_image_url ? (
                      <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">
                        + Set Category
                      </span>
                    ) : null}
                    {it.hsn_code && <span>HSN {it.hsn_code}</span>}
                    <span>P1: {formatINR(it.price1_gst || it.price1, false)}</span>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className={`text-base font-black ${bal > 0 ? 'text-emerald-700' : 'text-rose-600'}`}>{bal}</div>
                  <div className="text-[10px] font-bold text-slate-400">Stock</div>
                </div>
              </button>
            );
          })}
          {filtered.length > 120 && (
            <div className="text-center text-xs text-slate-400 py-3">
              Showing first 120 of {filtered.length} items — refine your search above.
            </div>
          )}
        </div>
      )}

      {/* Item Category Editor & Movement Drawer */}
      {selected && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelected(null)}
        >
          <div
            className="bg-white w-full sm:max-w-lg max-h-[88vh] rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                {selected.product_image_url && (
                  <img
                    src={optimizeCloudinaryUrl(selected.product_image_url, 120)}
                    alt={selected.item_name}
                    className="w-12 h-12 rounded-xl object-cover border border-slate-200 shrink-0"
                  />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-bold text-blue-600">{selected.item_code}</span>
                    {selected.category && (
                      <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 text-[9px] font-black uppercase">
                        {selected.category}
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm font-black text-slate-900">{selected.item_name}</h3>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Balance: <strong className="text-slate-900">{selected.balance || 0}</strong> • P1:{' '}
                    {formatINR(selected.price1_gst || selected.price1)} • P3: {formatINR(selected.price3_gst || selected.price3)}
                  </div>
                </div>
              </div>
              <button onClick={() => setSelected(null)} className="p-2 rounded-xl hover:bg-slate-200 text-slate-600 shrink-0">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* Inline Website Category Editor (Photo stays 100% safe!) */}
              <div className="p-3.5 rounded-2xl bg-blue-50/60 border border-blue-200/80 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-extrabold uppercase tracking-wider text-blue-900 flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5 text-blue-600" />
                    Product Category (Website)
                  </label>
                  {allCategories.length > 0 && (
                    <span className="text-[10px] font-bold text-blue-600">{allCategories.length} saved</span>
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
                      placeholder="Type new or pick category..."
                      className="w-full h-11 pl-3 pr-8 rounded-xl bg-white border border-blue-200 text-xs font-extrabold uppercase text-slate-900 placeholder:normal-case placeholder:font-medium focus:border-blue-600 focus:outline-none"
                    />
                    {categoryInput && (
                      <button
                        type="button"
                        onClick={() => {
                          setCategoryInput('');
                          setShowCatDrop(true);
                        }}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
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
                        : 'bg-white hover:bg-slate-100 text-slate-800 border-blue-200'
                    }`}
                    aria-label="Toggle categories dropdown"
                  >
                    <span>{showCatDrop ? 'Hide' : 'List'}</span>
                    {showCatDrop ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    disabled={savingCategory}
                    onClick={handleSaveCategory}
                    className="h-11 w-[78px] rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-95 text-white text-xs font-black flex items-center justify-center gap-1 shrink-0 disabled:opacity-50 transition"
                  >
                    {savingCategory ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    Save
                  </button>
                </div>

                {showCatDrop && (
                  <div className="rounded-xl bg-white border border-slate-200 shadow-lg max-h-44 overflow-y-auto divide-y divide-slate-100">
                    {categoryInput.trim() && !allCategories.includes(categoryInput.trim().toUpperCase()) && (
                      <button
                        type="button"
                        onClick={() => {
                          const clean = categoryInput.trim().toUpperCase();
                          setCategoryInput(clean);
                          setSavedCustomCategories(addSavedCustomCategory(clean));
                          setShowCatDrop(false);
                          playKeySound('tap');
                        }}
                        className="w-full px-3 py-2 text-left bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-black flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>Add new: &ldquo;{categoryInput.trim().toUpperCase()}&rdquo;</span>
                      </button>
                    )}
                    {filteredCategories.length === 0 ? (
                      <div className="px-3 py-2.5 text-[11px] text-slate-400 font-semibold text-center">
                        Type any category name above and tap Save — it will appear in this dropdown next time!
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
                          className={`w-full px-3 py-2 text-left text-xs font-extrabold flex items-center justify-between ${
                            categoryInput.trim().toUpperCase() === cat
                              ? 'bg-blue-50 text-blue-700'
                              : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <span className="truncate">{cat}</span>
                          {categoryInput.trim().toUpperCase() === cat && <Check className="w-3.5 h-3.5 text-blue-600" />}
                        </button>
                      ))
                    )}
                  </div>
                )}
                <div className="text-[10px] font-semibold text-blue-700/80">
                  Photo, price &amp; stock remain untouched — only Category is updated.
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <Package className="w-3.5 h-3.5" />
                  Recent Stock Movements
                </div>
                {loadingMov ? (
                  <div className="py-6 text-center text-xs text-slate-400">Loading ledger...</div>
                ) : movements.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">No ledger movements found.</div>
                ) : (
                  movements.map((m, i) => {
                    const eff = Number(m.final_effect || 0);
                    return (
                      <div
                        key={i}
                        className="px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between text-xs"
                      >
                        <div>
                          <div className="font-bold text-slate-800">{m.txn_type || 'TXN'}</div>
                          <div className="text-[10px] text-slate-500">
                            Ref #{m.reference_id || '—'} • {formatDateTime(m.last_updated)}
                          </div>
                        </div>
                        <span className={`font-black ${eff >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                          {eff >= 0 ? `+${eff}` : eff}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
