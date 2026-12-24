import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, ChevronDown, ChevronUp, ShoppingBag, MessageSquare } from 'lucide-react';
import { sb } from '../lib/supabase';
import { useToast } from '../components/Toast';
import { daysAgoISO, formatINR, formatShortDate, todayISO } from '../lib/format';

type PurchaseTab = 'purchases' | 'orders' | 'returns';

export const PurchasePage: React.FC = () => {
  const { toast } = useToast();
  const [tab, setTab] = useState<PurchaseTab>('purchases');
  const [fromDate, setFromDate] = useState(daysAgoISO(30));
  const [toDate, setToDate] = useState(todayISO());
  const [search, setSearch] = useState('');
  const [onlyPendingPO, setOnlyPendingPO] = useState(false);

  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [itemsMap, setItemsMap] = useState<Record<string, Record<string, unknown>[]>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setExpandedId(null);
    try {
      if (tab === 'purchases') {
        const { data, error } = await sb
          .from('purchase_details')
          .select('*')
          .gte('bill_date', fromDate)
          .lte('bill_date', toDate)
          .order('id', { ascending: false })
          .limit(300);
        if (error) throw error;
        setRows((data || []) as Record<string, unknown>[]);
      } else if (tab === 'orders') {
        const { data, error } = await sb
          .from('purchase_order_details')
          .select('*')
          .gte('order_date', fromDate)
          .lte('order_date', toDate)
          .order('id', { ascending: false })
          .limit(300);
        if (error) throw error;
        setRows((data || []) as Record<string, unknown>[]);
      } else {
        const { data, error } = await sb
          .from('purchase_return_details')
          .select('*')
          .gte('return_date', fromDate)
          .lte('return_date', toDate)
          .order('id', { ascending: false })
          .limit(300);
        if (error) throw error;
        setRows((data || []) as Record<string, unknown>[]);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load purchases', 'error');
    } finally {
      setLoading(false);
    }
  }, [tab, fromDate, toDate, toast]);

  useEffect(() => {
    load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (tab === 'orders' && onlyPendingPO) {
        const st = String(r.status || 'PENDING').toUpperCase();
        if (st === 'COMPLETED' || st === 'CANCELLED' || r.is_cancelled) return false;
      }
      if (!q) return true;
      const hay = `${r.purchase_number || ''} ${r.po_number || ''} ${r.purchase_return_number || ''} ${r.supplier_name || ''} ${r.invoice_number || ''}`;
      return hay.toLowerCase().includes(q);
    });
  }, [rows, search, tab, onlyPendingPO]);

  const totalAmount = useMemo(() => {
    if (tab === 'orders') return 0;
    return filtered.reduce((sum, r) => sum + Number(r.payable || r.invoice_amount || r.total_amount || 0), 0);
  }, [filtered, tab]);

  const toggleExpand = async (id: number) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    const key = `${tab}:${id}`;
    if (!itemsMap[key]) {
      const itemTable =
        tab === 'purchases'
          ? 'purchase_item_details'
          : tab === 'orders'
          ? 'purchase_order_item_details'
          : 'purchase_return_item_details';
      const fk =
        tab === 'purchases'
          ? 'purchase_id'
          : tab === 'orders'
          ? 'purchase_order_id'
          : 'purchase_return_id';
      const { data } = await sb.from(itemTable).select('*').eq(fk, id);
      setItemsMap((prev) => ({ ...prev, [key]: (data || []) as Record<string, unknown>[] }));
    }
  };

  const updateSupplierResponse = async (id: number, current: string) => {
    const next = window.prompt('Update supplier response / ETA note:', current || '');
    if (next === null) return;
    const { error } = await sb
      .from('purchase_order_details')
      .update({ supplier_response: next.trim() })
      .eq('id', id);
    if (error) toast(error.message, 'error');
    else {
      toast('Supplier response updated.', 'success');
      load();
    }
  };

  return (
    <div className="space-y-4 animate-in">
      <div className="bg-slate-200/70 p-1 rounded-2xl grid grid-cols-3 gap-1">
        {(
          [
            { id: 'purchases', label: 'Purchases' },
            { id: 'orders', label: 'Purchase Orders' },
            { id: 'returns', label: 'P. Returns' },
          ] as { id: PurchaseTab; label: string }[]
        ).map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`py-2 rounded-xl text-xs font-extrabold ${
              tab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-100">
          <span className="font-bold text-slate-500 flex items-center gap-1.5">
            <ShoppingBag className="w-3.5 h-3.5 text-blue-600" />
            {filtered.length} record{filtered.length === 1 ? '' : 's'}
          </span>
          {tab !== 'orders' ? (
            <span className="text-sm font-black text-slate-900">Total: {formatINR(totalAmount)}</span>
          ) : (
            <button
              onClick={() => setOnlyPendingPO((v) => !v)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                onlyPendingPO ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'
              }`}
            >
              {onlyPendingPO ? 'Pending Only ✓' : 'Show Pending Only'}
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="h-9 px-2.5 rounded-xl border border-slate-200 text-xs font-bold"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="h-9 px-2.5 rounded-xl border border-slate-200 text-xs font-bold"
          />
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search supplier, invoice or PO number..."
            className="w-full h-9 pl-9 pr-3 rounded-xl bg-slate-50 border border-slate-200 text-xs"
          />
        </div>
      </div>

      {loading ? (
        <div className="py-12 text-center text-slate-400 text-sm">Loading...</div>
      ) : filtered.length === 0 ? (
        <div className="py-12 text-center text-slate-400 text-sm bg-white rounded-2xl border border-slate-200">
          No records found for this date range.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((row) => {
            const id = Number(row.id);
            const expanded = expandedId === id;
            const items = itemsMap[`${tab}:${id}`] || [];
            const docNo = String(row.purchase_number || row.po_number || row.purchase_return_number || `#${id}`);
            const dateStr = String(row.bill_date || row.order_date || row.return_date || '');
            const amt = Number(row.payable || row.invoice_amount || row.total_amount || 0);

            return (
              <div key={id} className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-black text-slate-900">{docNo}</span>
                      {row.status ? (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                            String(row.status).toUpperCase() === 'COMPLETED'
                              ? 'bg-emerald-100 text-emerald-700'
                              : String(row.status).toUpperCase() === 'CANCELLED'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {String(row.status)}
                        </span>
                      ) : null}
                    </div>
                    <div className="text-sm font-bold text-slate-800 mt-1 truncate">
                      {String(row.supplier_name || 'Supplier')}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {formatShortDate(dateStr)}
                      {row.invoice_number ? ` • Inv: ${String(row.invoice_number)}` : ''}
                    </div>
                    {tab === 'orders' && row.supplier_response ? (
                      <div className="text-[11px] text-blue-700 font-semibold mt-1">
                        Supplier Note: {String(row.supplier_response)}
                      </div>
                    ) : null}
                  </div>
                  {tab !== 'orders' && (
                    <div className="text-base font-black text-slate-900 shrink-0">{formatINR(amt)}</div>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <button
                    onClick={() => toggleExpand(id)}
                    className="text-xs font-bold text-slate-600 flex items-center gap-1"
                  >
                    Items {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                  {tab === 'orders' && (
                    <button
                      onClick={() => updateSupplierResponse(id, String(row.supplier_response || ''))}
                      className="px-3 py-1.5 rounded-xl bg-blue-50 text-blue-700 text-xs font-bold flex items-center gap-1"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Supplier Note
                    </button>
                  )}
                </div>

                {expanded && (
                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    {items.length === 0 ? (
                      <div className="text-xs text-slate-400">No line items (credit note / header only).</div>
                    ) : (
                      items.map((it, idx) => (
                        <div key={idx} className="flex justify-between text-xs bg-slate-50 px-2.5 py-1.5 rounded-lg">
                          <span className="truncate font-medium text-slate-700">
                            {String(it.item_name || '')}
                            <span className="text-slate-400">
                              {' '}
                              × {String(it.quantity || 0)}
                              {tab === 'orders' ? ` (Rec: ${String(it.received_qty || 0)})` : ''}
                            </span>
                          </span>
                          <span className="font-bold text-slate-900 shrink-0">
                            {formatINR(Number(it.total_gst || it.purchase_price_gst || it.price || 0))}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
