import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, CheckCircle2, Search, Loader2 } from 'lucide-react';
import { sb } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';
import { StockBalanceRow } from '../lib/types';
import { fetchAllPaginated, formatShortDate, todayISO } from '../lib/format';

interface DamageRow {
  id: number;
  damage_date: string;
  item_code: string;
  item_name: string;
  quantity: number;
  supplier_name?: string;
  reason?: string;
  remark?: string;
  status: 'OPEN' | 'SOLVED';
  resolution_type?: string;
  resolution_note?: string;
}

export const DamagePage: React.FC = () => {
  const { profile } = useAuth();
  const { toast } = useToast();
  const [tab, setTab] = useState<'list' | 'new'>('list');
  const [rows, setRows] = useState<DamageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'OPEN' | 'SOLVED' | 'ALL'>('OPEN');

  const [catalog, setCatalog] = useState<StockBalanceRow[]>([]);
  const [itemQuery, setItemQuery] = useState('');
  const [selectedItem, setSelectedItem] = useState<StockBalanceRow | null>(null);
  const [qty, setQty] = useState('1');
  const [supplier, setSupplier] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await sb.from('damage_entries').select('*').order('id', { ascending: false }).limit(200);
    if (error) toast(error.message, 'error');
    else setRows((data || []) as DamageRow[]);
    setLoading(false);
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (tab === 'new' && !catalog.length) {
      fetchAllPaginated<StockBalanceRow>((from, to) =>
        sb.from('stock_balance_view').select('item_code, item_name, barcode').order('item_name').range(from, to)
      )
        .then(setCatalog)
        .catch(() => {});
    }
  }, [tab, catalog.length]);

  const matches = useMemo(() => {
    const q = itemQuery.trim().toLowerCase();
    if (!q) return [];
    return catalog.filter((c) => `${c.item_code} ${c.item_name}`.toLowerCase().includes(q)).slice(0, 8);
  }, [itemQuery, catalog]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem || Number(qty) <= 0) {
      toast('Select an item and valid quantity.', 'error');
      return;
    }
    setSaving(true);
    try {
      const { error } = await sb.from('damage_entries').insert({
        damage_date: todayISO(),
        item_code: selectedItem.item_code,
        item_name: selectedItem.item_name,
        quantity: Number(qty),
        supplier_name: supplier.trim().toUpperCase() || null,
        reason: reason.trim().toUpperCase() || null,
        status: 'OPEN',
      });
      if (error) throw error;
      toast('Damage entry logged (isolated from stock).', 'success');
      setSelectedItem(null);
      setItemQuery('');
      setQty('1');
      setSupplier('');
      setReason('');
      setTab('list');
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSolve = async (row: DamageRow) => {
    const resType = window.prompt('Resolution type (REPLACEMENT / CREDIT NOTE / SERVICE / OTHER):', 'REPLACEMENT');
    if (!resType) return;
    const note = window.prompt('Resolution note (optional):', '') || '';
    const { error } = await sb
      .from('damage_entries')
      .update({
        status: 'SOLVED',
        resolution_type: resType.trim().toUpperCase(),
        resolution_note: note.trim(),
        solved_at: new Date().toISOString(),
        solved_by: profile?.id || null,
      })
      .eq('id', row.id);
    if (error) toast(error.message, 'error');
    else {
      toast('Damage marked solved.', 'success');
      load();
    }
  };

  const filtered = rows.filter((r) => filter === 'ALL' || r.status === filter);

  return (
    <div className="space-y-4 animate-in">
      <div className="bg-slate-200/70 p-1 rounded-2xl grid grid-cols-2 gap-1">
        <button
          onClick={() => setTab('list')}
          className={`py-2 rounded-xl text-xs font-extrabold ${tab === 'list' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
        >
          Damage Log
        </button>
        <button
          onClick={() => setTab('new')}
          className={`py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1 ${
            tab === 'new' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          <Plus className="w-3.5 h-3.5" />
          Log Damage
        </button>
      </div>

      {tab === 'new' ? (
        <form onSubmit={handleSave} className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-xs space-y-3.5">
          <div className="relative">
            <label className="block text-xs font-bold text-slate-600 mb-1">Product *</label>
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-9" />
            <input
              type="text"
              value={selectedItem ? `${selectedItem.item_code} — ${selectedItem.item_name}` : itemQuery}
              onChange={(e) => {
                setSelectedItem(null);
                setItemQuery(e.target.value);
              }}
              placeholder="Search item..."
              className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 text-sm"
            />
            {!selectedItem && matches.length > 0 && (
              <div className="mt-1 border border-slate-200 rounded-xl max-h-48 overflow-y-auto bg-white shadow-lg">
                {matches.map((m) => (
                  <button
                    key={m.item_code}
                    type="button"
                    onClick={() => {
                      setSelectedItem(m);
                      setItemQuery('');
                    }}
                    className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 border-b border-slate-100"
                  >
                    <div className="font-bold text-slate-900">{m.item_name}</div>
                    <div className="text-slate-500">{m.item_code}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Quantity *</label>
              <input
                type="number"
                step="any"
                min="0.01"
                required
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-slate-300 font-bold text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Supplier</label>
              <input
                type="text"
                value={supplier}
                onChange={(e) => setSupplier(e.target.value.toUpperCase())}
                placeholder="Optional"
                className="w-full h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold uppercase"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Reason / Damage Note</label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Broken glass, dead driver, transit damage..."
              className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="w-full h-11 rounded-2xl bg-slate-950 text-white font-extrabold text-sm flex items-center justify-center gap-2"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            Save Damage Entry
          </button>
        </form>
      ) : (
        <div className="space-y-3">
          <div className="flex gap-1.5">
            {(['OPEN', 'SOLVED', 'ALL'] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                  filter === f ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          {loading ? (
            <div className="py-10 text-center text-xs text-slate-400">Loading...</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400 bg-white rounded-2xl border border-slate-200">
              No damage entries.
            </div>
          ) : (
            filtered.map((r) => (
              <div key={r.id} className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-slate-900">{r.item_name}</div>
                    <div className="text-[11px] text-slate-500">
                      {r.item_code} • Qty: <strong className="text-slate-900">{r.quantity}</strong> • {formatShortDate(r.damage_date)}
                    </div>
                    {r.reason && <div className="text-xs text-slate-600 mt-1">{r.reason}</div>}
                    {r.resolution_type && (
                      <div className="text-[11px] text-emerald-700 font-bold mt-1">
                        Solved: {r.resolution_type} {r.resolution_note ? `— ${r.resolution_note}` : ''}
                      </div>
                    )}
                  </div>
                  {r.status === 'OPEN' ? (
                    <button
                      onClick={() => handleSolve(r)}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 shrink-0"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Solve
                    </button>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-extrabold">
                      SOLVED
                    </span>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
