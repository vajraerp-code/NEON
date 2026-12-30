import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, Printer, ArrowRightCircle, ChevronDown, ChevronUp, Pencil, Share2, Loader2 } from 'lucide-react';
import { sb } from '../lib/supabase';
import { useToast } from '../components/Toast';
import { BillingConversionIntent, BillingEditIntent, DocMode } from '../lib/types';
import { daysAgoISO, formatINR, formatShortDate, isCancelledRow, normalizeMobile10, todayISO } from '../lib/format';
import { BillPrintModal, PrintableDocument } from '../components/BillPrintModal';
import { shareBillToWhatsApp } from '../lib/billImage';

interface Props {
  onConvert: (intent: BillingConversionIntent) => void;
  onEdit: (intent: BillingEditIntent) => void;
}

const DOC_META: Record<
  DocMode,
  { label: string; printTitle: string; table: string; itemTable: string; fk: string; dateCol: string; numCol: string; amtCol: string }
> = {
  sales: {
    label: 'Sales',
    printTitle: 'GST INVOICE',
    table: 'sales_details',
    itemTable: 'sales_item_details',
    fk: 'sales_id',
    dateCol: 'bill_date',
    numCol: 'sales_number',
    amtCol: 'invoice_amount',
  },
  sales_pack: {
    label: 'Sales+Pack',
    printTitle: 'PACKING BILL',
    table: 'sales_packing_details',
    itemTable: 'sales_packing_item_details',
    fk: 'packing_id',
    dateCol: 'packing_date',
    numCol: 'packing_number',
    amtCol: 'packing_amount',
  },
  quotation: {
    label: 'Quotation',
    printTitle: 'QUOTATION',
    table: 'quotation_details',
    itemTable: 'quotation_item_details',
    fk: 'quotation_id',
    dateCol: 'quotation_date',
    numCol: 'quotation_number',
    amtCol: 'total_amount',
  },
  sales_order: {
    label: 'Sales Order',
    printTitle: 'SALES ORDER',
    table: 'sales_order_details',
    itemTable: 'sales_order_item_details',
    fk: 'sales_order_id',
    dateCol: 'order_date',
    numCol: 'order_number',
    amtCol: 'total_amount',
  },
};

export const ReportsPage: React.FC<Props> = ({ onConvert, onEdit }) => {
  const { toast } = useToast();
  const [mode, setMode] = useState<DocMode>('sales');
  const [fromDate, setFromDate] = useState(daysAgoISO(7));
  const [toDate, setToDate] = useState(todayISO());
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [itemsCache, setItemsCache] = useState<Record<string, Record<string, unknown>[]>>({});
  const [printDoc, setPrintDoc] = useState<PrintableDocument | null>(null);
  const [sharingId, setSharingId] = useState<number | null>(null);

  const meta = DOC_META[mode];
  const trimmedSearch = search.trim();
  const isAllDatesSearch = trimmedSearch.length >= 2;

  const load = useCallback(async (searchQuery: string) => {
    setLoading(true);
    setExpandedId(null);
    try {
      const q = searchQuery.trim();
      let query = sb.from(meta.table).select('*');

      if (q.length >= 2) {
        // Search across ALL dates (just like computer report.html!) by mobile, customer name, salesman, or bill number
        const safe = q.replace(/[,%()]/g, '').trim();
        const digits = safe.replace(/\D/g, '');
        const orParts: string[] = [
          `customer_name.ilike.%${safe}%`,
          `customer_mobile.ilike.%${safe}%`,
          `salesman.ilike.%${safe}%`,
        ];
        if (digits.length >= 3 && digits !== safe) {
          orParts.push(`customer_mobile.ilike.%${digits}%`);
        }
        const numMatch = safe.match(/(\d+)$/);
        if (numMatch && Number(numMatch[1]) > 0 && numMatch[1].length <= 8) {
          orParts.push(`${meta.numCol}.eq.${Number(numMatch[1])}`);
        }
        query = query.or(orParts.join(',')).order('id', { ascending: false }).limit(500);
      } else {
        query = query
          .gte(meta.dateCol, fromDate)
          .lte(meta.dateCol, toDate)
          .order('id', { ascending: false })
          .limit(400);
      }

      const { data, error } = await query;
      if (error) throw error;
      setRows((data || []) as Record<string, unknown>[]);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load report', 'error');
    } finally {
      setLoading(false);
    }
  }, [meta.table, meta.dateCol, meta.numCol, fromDate, toDate, toast]);

  useEffect(() => {
    const delay = trimmedSearch.length >= 2 ? 260 : 0;
    const t = window.setTimeout(() => {
      load(trimmedSearch);
    }, delay);
    return () => window.clearTimeout(t);
  }, [load, trimmedSearch]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    const digits = q.replace(/\D/g, '');
    return rows.filter((r) => {
      const hay = `${r.series_code || ''}-${r[meta.numCol] || ''} ${r.customer_name || ''} ${r.customer_mobile || ''} ${r.salesman || ''}`.toLowerCase();
      if (hay.includes(q)) return true;
      if (digits.length >= 3 && String(r.customer_mobile || '').replace(/\D/g, '').includes(digits)) return true;
      return false;
    });
  }, [rows, search, meta.numCol]);

  const totalValue = useMemo(
    () =>
      filtered.reduce((sum, r) => {
        if (isCancelledRow(r)) return sum;
        return sum + Number(r[meta.amtCol] || 0);
      }, 0),
    [filtered, meta.amtCol]
  );

  const fetchItems = async (id: number) => {
    const cacheKey = `${mode}:${id}`;
    if (itemsCache[cacheKey]) return itemsCache[cacheKey];
    const { data } = await sb.from(meta.itemTable).select('*').eq(meta.fk, id).order('id', { ascending: true });
    const list = (data || []) as Record<string, unknown>[];
    setItemsCache((prev) => ({ ...prev, [cacheKey]: list }));
    return list;
  };

  const toggleExpand = async (id: number) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    await fetchItems(id);
  };

  const buildPrintableDoc = async (row: Record<string, unknown>): Promise<PrintableDocument> => {
    const id = Number(row.id);
    const items = await fetchItems(id);

    // Resolve address / payment fallback from linked sales_details (for sales_pack) or customers table
    let address = String(row.address || '').trim();
    let paymentType = row.payment_type ? String(row.payment_type) : undefined;
    let paidAmount =
      row.paid_amount !== undefined
        ? Number(row.paid_amount)
        : row.advance_amount !== undefined
        ? Number(row.advance_amount)
        : undefined;
    let balanceAmount = row.balance_amount !== undefined ? Number(row.balance_amount) : undefined;
    const customerMobile = String(row.customer_mobile || '').trim();

    if (mode === 'sales_pack' && row.sales_id) {
      const { data: linked } = await sb
        .from('sales_details')
        .select('address, payment_type, paid_amount, balance_amount')
        .eq('id', Number(row.sales_id))
        .maybeSingle();
      if (linked) {
        if (!address && linked.address) address = String(linked.address);
        if (!paymentType && linked.payment_type) paymentType = String(linked.payment_type);
        if (paidAmount === undefined && linked.paid_amount !== undefined) paidAmount = Number(linked.paid_amount);
        if (balanceAmount === undefined && linked.balance_amount !== undefined) balanceAmount = Number(linked.balance_amount);
      }
    }

    if (!address && customerMobile) {
      const cleanMob = normalizeMobile10(customerMobile) || customerMobile;
      const { data: cust } = await sb
        .from('customers')
        .select('address')
        .eq('mobile', cleanMob)
        .order('customer_id', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (cust?.address) address = String(cust.address);
    }

    return {
      title: meta.printTitle,
      docNumber: `${row.series_code || ''}-${row[meta.numCol] || id}`,
      date: String(row[meta.dateCol] || ''),
      customerName: String(row.customer_name || 'WALK-IN CUSTOMER'),
      customerMobile: customerMobile || undefined,
      customerGst: String(row.gst_number || '') || undefined,
      customerAddress: address || undefined,
      paymentType,
      paidAmount,
      balanceAmount,
      salesman: row.salesman ? String(row.salesman) : undefined,
      remark: row.remark ? String(row.remark) : undefined,
      totalAmount: Number(row[meta.amtCol] || 0),
      roundOff: row.round_off !== undefined ? Number(row.round_off) : undefined,
      isSalesPack: mode === 'sales_pack',
      items: items.map((it) => ({
        item_code: String(it.item_code || ''),
        item_name: String(it.item_name || ''),
        hsn_code: String(it.hsn_code || ''),
        quantity: Number(it.quantity || 0),
        price: Number(it.price || 0),
        discount_percent: Number(it.discount_percent || 0),
        gst_percent: Number(it.gst_percent || 0),
        price_gst: Number(it.sales_price_gst || it.price || 0),
      })),
    };
  };

  const handlePrint = async (row: Record<string, unknown>) => {
    try {
      const doc = await buildPrintableDoc(row);
      setPrintDoc(doc);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to open bill', 'error');
    }
  };

  const handleDirectWhatsApp = async (row: Record<string, unknown>) => {
    const id = Number(row.id);
    if (sharingId !== null) return;
    setSharingId(id);
    try {
      const doc = await buildPrintableDoc(row);
      const res = await shareBillToWhatsApp(doc);
      if (res.method === 'download_fallback') {
        toast('Bill image downloaded — attach it in WhatsApp!', 'info');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to share bill', 'error');
    } finally {
      setSharingId(null);
    }
  };

  return (
    <div className="space-y-4 animate-in">
      <div className="bg-slate-200/70 p-1 rounded-2xl grid grid-cols-4 gap-1">
        {(Object.keys(DOC_META) as DocMode[]).map((m) => (
          <button
            key={m}
            onClick={() => setMode(m)}
            className={`py-2 rounded-xl text-xs font-extrabold ${
              mode === m ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {DOC_META[m].label}
          </button>
        ))}
      </div>

      {/* Summary & Filters */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-100">
          <div className="flex items-center gap-1.5">
            <span className="font-bold text-slate-500">
              {filtered.length} document{filtered.length === 1 ? '' : 's'}
            </span>
            {isAllDatesSearch && (
              <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-[10px] font-extrabold">
                All Dates
              </span>
            )}
          </div>
          <span className="text-sm font-black text-slate-900">Total: {formatINR(totalValue)}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            disabled={isAllDatesSearch}
            className="h-9 px-2.5 rounded-xl border border-slate-200 text-xs font-bold disabled:opacity-45"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            disabled={isAllDatesSearch}
            className="h-9 px-2.5 rounded-xl border border-slate-200 text-xs font-bold disabled:opacity-45"
          />
        </div>
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Mobile no, customer name, bill no (searches all dates)..."
            className="w-full h-9 pl-9 pr-14 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 px-2 py-0.5 rounded-md bg-slate-200 text-slate-700 text-[10px] font-extrabold"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="py-12 text-center text-slate-400 text-sm">Loading {meta.label}...</div>
      ) : filtered.length === 0 ? (
        <div className="py-12 text-center text-slate-400 text-sm bg-white rounded-2xl border border-slate-200">
          No {meta.label.toLowerCase()} records found.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((row) => {
            const id = Number(row.id);
            const cancelled = isCancelledRow(row);
            const expanded = expandedId === id;
            const items = itemsCache[`${mode}:${id}`] || [];
            const canConvert = (mode === 'quotation' || mode === 'sales_order') && !row.converted && !cancelled;
            const canEdit = !cancelled;

            return (
              <div
                key={id}
                className={`bg-white rounded-2xl border p-3.5 shadow-xs space-y-2 ${
                  cancelled ? 'border-rose-200 opacity-65' : 'border-slate-200/80'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-black text-slate-900">
                        {String(row.series_code || '')}-{String(row[meta.numCol] || id)}
                      </span>
                      {row.payment_type ? (
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold">
                          {String(row.payment_type)}
                        </span>
                      ) : null}
                      {row.converted ? (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-extrabold">
                          CONVERTED
                        </span>
                      ) : null}
                      {cancelled && (
                        <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-extrabold">
                          CANCELLED
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-bold text-slate-800 mt-1 truncate">
                      {String(row.customer_name || 'Walk-in Customer')}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {formatShortDate(String(row[meta.dateCol] || ''))}
                      {row.customer_mobile ? ` • ${String(row.customer_mobile)}` : ''}
                      {row.salesman ? ` • ${String(row.salesman)}` : ''}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-base font-black text-slate-900">{formatINR(Number(row[meta.amtCol] || 0))}</div>
                    {mode === 'sales_order' && Number(row.advance_amount || 0) > 0 && (
                      <div className="text-[10px] font-bold text-emerald-700">
                        Adv: {formatINR(Number(row.advance_amount), false)}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-100 gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => toggleExpand(id)}
                    className="text-xs font-bold text-slate-600 flex items-center gap-1"
                  >
                    Items {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => onEdit({ mode, id })}
                        className="px-2.5 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-extrabold flex items-center gap-1 transition"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>
                    )}
                    {canConvert && (
                      <button
                        type="button"
                        onClick={() =>
                          onConvert({ kind: mode === 'quotation' ? 'quotation' : 'sales_order', id })
                        }
                        className="px-2.5 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-extrabold flex items-center gap-1"
                      >
                        <ArrowRightCircle className="w-3.5 h-3.5" />
                        To Bill
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={sharingId === id}
                      onClick={() => handleDirectWhatsApp(row)}
                      className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center gap-1 disabled:opacity-60 transition"
                    >
                      {sharingId === id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Share2 className="w-3.5 h-3.5" />
                      )}
                      WhatsApp
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePrint(row)}
                      className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    {items.map((it, idx) => (
                      <div key={idx} className="flex justify-between text-xs bg-slate-50 px-2.5 py-1.5 rounded-lg">
                        <span className="truncate text-slate-700 font-medium">
                          {String(it.item_name || '')} <span className="text-slate-400">× {String(it.quantity || 0)}</span>
                        </span>
                        <span className="font-bold text-slate-900 shrink-0">
                          {formatINR(Number(it.quantity || 0) * Number(it.sales_price_gst || it.price || 0))}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <BillPrintModal doc={printDoc} onClose={() => setPrintDoc(null)} />
    </div>
  );
};
