import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Trash2,
  Search,
  RotateCcw,
  Plus,
  Printer,
  ChevronDown,
  ChevronUp,
  Loader2,
} from 'lucide-react';
import { sb } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';
import { playKeySound } from '../lib/keySound';
import { SalesReturnRow, StockBalanceRow } from '../lib/types';
import {
  daysAgoISO,
  formatINR,
  formatShortDate,
  LoadProgress,
  normalizeReturnPaymentType,
  todayISO,
} from '../lib/format';
import { loadStockBalanceWithProgress } from '../lib/catalogCache';
import { LoadingProgressBar } from '../components/LoadingProgressBar';
import { BillPrintModal, PrintableDocument } from '../components/BillPrintModal';

interface ReturnItemRow {
  id?: number;
  item_code: string;
  item_name: string;
  sold_qty: number;
  return_qty: number;
  price: number;
  price_gst: number;
  hsn_code: string;
  gst_percent: number;
}

export const ReturnsPage: React.FC = () => {
  const { profile } = useAuth();
  const { toast } = useToast();

  const [tab, setTab] = useState<'list' | 'new'>('list');

  // List state
  const [fromDate, setFromDate] = useState(daysAgoISO(14));
  const [toDate, setToDate] = useState(todayISO());
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'accepted'>('all');
  const [searchText, setSearchText] = useState('');
  const [returns, setReturns] = useState<SalesReturnRow[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [expandedItems, setExpandedItems] = useState<Record<number, ReturnItemRow[]>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [printDoc, setPrintDoc] = useState<PrintableDocument | null>(null);

  // New Return state
  const [returnMode, setReturnMode] = useState<'WITH_BILL' | 'WITHOUT_BILL'>('WITH_BILL');
  const [seriesList, setSeriesList] = useState<string[]>(['A']);
  const [lookupSeries, setLookupSeries] = useState('A');
  const [lookupBillNo, setLookupBillNo] = useState('');
  const [lookupMobile, setLookupMobile] = useState('');
  const [matchedBills, setMatchedBills] = useState<Record<string, unknown>[]>([]);
  const [originalSaleId, setOriginalSaleId] = useState<number | null>(null);
  const [custName, setCustName] = useState('');
  const [custMobile, setCustMobile] = useState('');
  const [custGst, setCustGst] = useState('');
  const [returnDate, setReturnDate] = useState(todayISO());
  const [settlementMode, setSettlementMode] = useState<'CASH' | 'CREDIT'>('CASH');
  const [returnItems, setReturnItems] = useState<ReturnItemRow[]>([]);
  const [stockCatalog, setStockCatalog] = useState<StockBalanceRow[]>([]);
  const [loadingStockRet, setLoadingStockRet] = useState(false);
  const [stockRetProgress, setStockRetProgress] = useState<LoadProgress>({
    label: 'Loading Stock...',
    loaded: 0,
    total: null,
    remaining: null,
    percent: 5,
  });
  const [itemSearch, setItemSearch] = useState('');
  const [savingReturn, setSavingReturn] = useState(false);

  const loadReturns = useCallback(async () => {
    setLoadingList(true);
    try {
      const { data, error } = await sb
        .from('sales_return_details')
        .select('*')
        .gte('return_date', fromDate)
        .lte('return_date', toDate)
        .order('id', { ascending: false })
        .limit(300);
      if (error) throw error;
      setReturns((data || []) as SalesReturnRow[]);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load returns', 'error');
    } finally {
      setLoadingList(false);
    }
  }, [fromDate, toDate, toast]);

  useEffect(() => {
    loadReturns();
  }, [loadReturns]);

  useEffect(() => {
    sb.from('bill_series')
      .select('series_code')
      .order('series_code')
      .then(({ data }) => {
        const codes = (data || []).map((s: { series_code: string }) => s.series_code).filter(Boolean);
        if (codes.length) {
          setSeriesList(codes);
          setLookupSeries(codes[0]);
        }
      });
  }, []);

  useEffect(() => {
    if (tab === 'new' && returnMode === 'WITHOUT_BILL' && !stockCatalog.length) {
      setLoadingStockRet(true);
      loadStockBalanceWithProgress(false, (p) => setStockRetProgress(p))
        .then(setStockCatalog)
        .catch(() => {})
        .finally(() => setLoadingStockRet(false));
    }
  }, [tab, returnMode, stockCatalog.length]);

  const isAccepted = (r: SalesReturnRow) =>
    r.is_accepted === true || String(r.approval_status || '').toLowerCase() === 'approved';

  const filteredReturns = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return returns.filter((r) => {
      const acc = isAccepted(r);
      if (statusFilter === 'pending' && acc) return false;
      if (statusFilter === 'accepted' && !acc) return false;
      if (!q) return true;
      return `${r.customer_name || ''} ${r.customer_mobile || ''} SR-${r.return_number || r.id}`
        .toLowerCase()
        .includes(q);
    });
  }, [returns, statusFilter, searchText]);

  const toggleExpand = async (id: number) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    if (!expandedItems[id]) {
      const { data } = await sb.from('sales_return_item_details').select('*').eq('return_id', id);
      setExpandedItems((prev) => ({ ...prev, [id]: (data || []) as ReturnItemRow[] }));
    }
  };

  const handleAcceptReturn = async (row: SalesReturnRow) => {
    setBusyId(row.id);
    try {
      const nowIso = new Date().toISOString();
      const approver = profile?.full_name || 'System';
      // Update BOTH is_accepted AND approval_status so every report & customer_ledger stays 100% consistent!
      const { error } = await sb
        .from('sales_return_details')
        .update({
          is_accepted: true,
          accepted_at: nowIso,
          accepted_by: approver,
          approval_status: 'approved',
          approved_at: nowIso,
          approved_by: approver,
        })
        .eq('id', row.id)
        .or('is_accepted.is.null,is_accepted.eq.false');
      if (error) throw error;
      playKeySound('success');
      toast(`Return SR-${row.return_number || row.id} accepted!`, 'success');
      await loadReturns();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Accept failed', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeletePendingReturn = async (row: SalesReturnRow) => {
    if (isAccepted(row)) {
      toast('Accepted returns cannot be deleted.', 'error');
      return;
    }
    if (!window.confirm(`Delete pending return SR-${row.return_number || row.id} and reverse stock?`)) return;
    setBusyId(row.id);
    try {
      const { data: items } = await sb.from('sales_return_item_details').select('*').eq('return_id', row.id);
      for (const it of items || []) {
        const qty = Number(it.return_qty || 0);
        if (qty > 0) {
          const { error: decErr } = await sb.rpc('decrease_stock', {
            p_item_code: it.item_code,
            p_qty: qty,
            p_reference_id: row.id,
          });
          if (decErr) throw decErr;
        }
      }
      await sb.from('sales_return_item_details').delete().eq('return_id', row.id);
      const { error: delErr } = await sb
        .from('sales_return_details')
        .delete()
        .eq('id', row.id)
        .or('is_accepted.is.null,is_accepted.eq.false');
      if (delErr) throw delErr;
      toast('Pending return deleted & stock reversed.', 'success');
      await loadReturns();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Delete failed', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handlePrintReturn = async (row: SalesReturnRow) => {
    let items = expandedItems[row.id];
    if (!items) {
      const { data } = await sb.from('sales_return_item_details').select('*').eq('return_id', row.id);
      items = (data || []) as ReturnItemRow[];
    }
    setPrintDoc({
      title: 'SALES RETURN NOTE',
      docNumber: `SR-${row.return_number || row.id}`,
      date: row.return_date,
      customerName: row.customer_name || 'CUSTOMER',
      customerMobile: row.customer_mobile || undefined,
      customerGst: row.gst_number || undefined,
      paymentType: normalizeReturnPaymentType(row as unknown as Record<string, unknown>),
      totalAmount: Number(row.total_return_amount || 0),
      items: items.map((it) => ({
        item_code: it.item_code,
        item_name: it.item_name,
        hsn_code: it.hsn_code,
        quantity: it.return_qty,
        price: it.price,
        gst_percent: it.gst_percent,
        price_gst: it.price_gst,
      })),
    });
  };

  // Load bill for WITH_BILL return
  const loadSaleIntoReturn = async (sale: Record<string, unknown>) => {
    const { data: items, error } = await sb.from('sales_item_details').select('*').eq('sales_id', sale.id);
    if (error) {
      toast(error.message, 'error');
      return;
    }
    setOriginalSaleId(Number(sale.id));
    setCustName(String(sale.customer_name || ''));
    setCustMobile(String(sale.customer_mobile || ''));
    setCustGst(String(sale.gst_number || ''));
    const pt = String(sale.payment_type || 'CASH').toUpperCase();
    setSettlementMode(pt.includes('CREDIT') ? 'CREDIT' : 'CASH');
    setReturnItems(
      (items || []).map((it: Record<string, unknown>) => ({
        item_code: String(it.item_code || ''),
        item_name: String(it.item_name || ''),
        sold_qty: Number(it.quantity || 0),
        return_qty: 0,
        price: Number(it.sales_price || it.price || 0),
        price_gst: Number(it.sales_price_gst || 0),
        hsn_code: String(it.hsn_code || ''),
        gst_percent: Number(it.gst_percent || 0),
      }))
    );
    setMatchedBills([]);
    toast(`Loaded Bill ${sale.series_code}-${sale.sales_number}`, 'info');
  };

  const handleLookupBill = async () => {
    if (lookupBillNo.trim()) {
      const { data, error } = await sb
        .from('sales_details')
        .select('*')
        .eq('series_code', lookupSeries)
        .eq('sales_number', Number(lookupBillNo.trim()))
        .maybeSingle();
      if (error || !data) {
        toast('Bill not found.', 'error');
        return;
      }
      await loadSaleIntoReturn(data);
    } else if (lookupMobile.trim()) {
      const { data, error } = await sb
        .from('sales_details')
        .select('*')
        .ilike('customer_mobile', `%${lookupMobile.trim()}%`)
        .order('id', { ascending: false })
        .limit(12);
      if (error || !data?.length) {
        toast('No bills found for this mobile.', 'error');
        return;
      }
      setMatchedBills(data);
    }
  };

  const withoutBillMatches = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return [];
    return stockCatalog
      .filter((s) => `${s.item_code} ${s.item_name} ${s.barcode || ''}`.toLowerCase().includes(q))
      .slice(0, 10);
  }, [itemSearch, stockCatalog]);

  const addWithoutBillItem = (st: StockBalanceRow) => {
    const gst = Number(st.gst_percent || 0);
    const p3 = Number(st.price3 || st.price1 || 0);
    const p3Gst = Number(st.price3_gst || p3 * (1 + gst / 100));
    setReturnItems((prev) => [
      ...prev,
      {
        item_code: st.item_code,
        item_name: st.item_name,
        sold_qty: 9999,
        return_qty: 1,
        price: Number((p3Gst / (1 + gst / 100)).toFixed(4)),
        price_gst: Number(p3Gst.toFixed(2)),
        hsn_code: st.hsn_code || '',
        gst_percent: gst,
      },
    ]);
    setItemSearch('');
  };

  const returnTotal = useMemo(
    () => returnItems.reduce((sum, r) => sum + Number(r.return_qty || 0) * Number(r.price_gst || 0), 0),
    [returnItems]
  );

  const handleSaveReturn = async () => {
    const activeItems = returnItems.filter((r) => Number(r.return_qty || 0) > 0);
    if (!activeItems.length) {
      toast('Enter return quantity for at least one item.', 'error');
      return;
    }
    for (const r of activeItems) {
      if (returnMode === 'WITH_BILL' && r.return_qty > r.sold_qty) {
        toast(`Return qty exceeds sold qty for ${r.item_name}`, 'error');
        return;
      }
    }

    setSavingReturn(true);
    try {
      const totalRounded = Number(returnTotal.toFixed(2));
      const { data: head, error: headErr } = await sb
        .from('sales_return_details')
        .insert({
          original_sales_id: returnMode === 'WITH_BILL' ? originalSaleId : null,
          return_date: returnDate,
          customer_name: custName.trim().toUpperCase(),
          customer_mobile: custMobile.trim(),
          gst_number: custGst.trim().toUpperCase() || null,
          total_return_amount: totalRounded,
          return_payment_type: settlementMode,
          settlement_mode: settlementMode,
          cash_refund_amount: settlementMode === 'CASH' ? totalRounded : 0,
          credit_adjustment_amount: settlementMode === 'CREDIT' ? totalRounded : 0,
          is_accepted: false,
          approval_status: 'pending',
        })
        .select('*')
        .single();

      if (headErr || !head) throw new Error(headErr?.message || 'Failed to save return header.');

      for (const r of activeItems) {
        const gstMult = 1 + Number(r.gst_percent || 0) / 100;
        const basePrice = gstMult > 0 ? Number((r.price_gst / gstMult).toFixed(4)) : r.price_gst;
        const { error: itemErr } = await sb.from('sales_return_item_details').insert({
          return_id: head.id,
          item_code: r.item_code,
          item_name: r.item_name,
          sold_qty: returnMode === 'WITH_BILL' ? r.sold_qty : r.return_qty,
          return_qty: r.return_qty,
          price: basePrice,
          price_gst: r.price_gst,
          hsn_code: r.hsn_code || null,
          gst_percent: r.gst_percent,
        });
        if (itemErr) throw itemErr;

        // Immediately restore stock via increase_stock RPC (exact VAJRA behavior)
        const { error: incErr } = await sb.rpc('increase_stock', {
          p_item_code: r.item_code,
          p_qty: r.return_qty,
          p_reference_id: head.id,
        });
        if (incErr) throw incErr;
      }

      playKeySound('success');
      toast(`Return SR-${head.id} saved (Pending Acceptance)!`, 'success');
      setReturnItems([]);
      setOriginalSaleId(null);
      setCustName('');
      setCustMobile('');
      setCustGst('');
      setLookupBillNo('');
      setTab('list');
      await loadReturns();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Return save failed', 'error');
    } finally {
      setSavingReturn(false);
    }
  };

  const pendingCount = returns.filter((r) => !isAccepted(r)).length;

  return (
    <div className="space-y-4 animate-in">
      {/* Sub-tabs */}
      <div className="bg-slate-200/70 p-1 rounded-2xl grid grid-cols-2 gap-1">
        <button
          onClick={() => setTab('list')}
          className={`py-2.5 rounded-xl text-xs font-extrabold transition flex items-center justify-center gap-1.5 ${
            tab === 'list' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Returns &amp; Accept
          {pendingCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px]">{pendingCount}</span>
          )}
        </button>
        <button
          onClick={() => setTab('new')}
          className={`py-2.5 rounded-xl text-xs font-extrabold transition flex items-center justify-center gap-1.5 ${
            tab === 'new' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          <Plus className="w-3.5 h-3.5" />
          New Return
        </button>
      </div>

      {tab === 'list' ? (
        <div className="space-y-3">
          {/* Filters */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs space-y-2.5">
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
            <div className="flex gap-1.5">
              {(['all', 'pending', 'accepted'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize ${
                    statusFilter === st ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {st}
                </button>
              ))}
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Search customer..."
                  className="w-full h-8 pl-8 pr-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>
            </div>
          </div>

          {/* Return Cards */}
          {loadingList ? (
            <div className="py-12 text-center text-slate-400 text-sm">Loading returns...</div>
          ) : filteredReturns.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm bg-white rounded-2xl border border-slate-200">
              No returns found for this filter.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredReturns.map((r) => {
                const accepted = isAccepted(r);
                const mode = normalizeReturnPaymentType(r as unknown as Record<string, unknown>);
                const expanded = expandedId === r.id;
                return (
                  <div
                    key={r.id}
                    className={`bg-white rounded-2xl border p-3.5 shadow-xs space-y-2.5 ${
                      !accepted ? 'border-amber-300 ring-1 ring-amber-200/60' : 'border-slate-200/80'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-black text-slate-900">SR-{r.return_number || r.id}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                              mode === 'CREDIT' ? 'bg-indigo-100 text-indigo-700' : 'bg-emerald-100 text-emerald-700'
                            }`}
                          >
                            {mode}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                              accepted ? 'bg-emerald-600 text-white' : 'bg-amber-500 text-white'
                            }`}
                          >
                            {accepted ? 'ACCEPTED' : 'PENDING'}
                          </span>
                        </div>
                        <div className="text-sm font-bold text-slate-800 mt-1 truncate">
                          {r.customer_name || 'Walk-in Customer'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {formatShortDate(r.return_date)} {r.customer_mobile ? `• ${r.customer_mobile}` : ''}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-base font-black text-slate-900">{formatINR(r.total_return_amount)}</div>
                        {accepted && r.accepted_by && (
                          <div className="text-[10px] text-emerald-600 font-semibold">By {r.accepted_by}</div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                      <button
                        onClick={() => toggleExpand(r.id)}
                        className="text-xs font-bold text-slate-600 flex items-center gap-1"
                      >
                        Items {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => handlePrintReturn(r)}
                          className="p-2 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200"
                          title="Print / Share"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                        {!accepted && (
                          <>
                            <button
                              disabled={busyId === r.id}
                              onClick={() => handleDeletePendingReturn(r)}
                              className="p-2 rounded-xl bg-rose-50 text-rose-600 hover:bg-rose-100"
                              title="Delete"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              disabled={busyId === r.id}
                              onClick={() => handleAcceptReturn(r)}
                              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center gap-1 shadow-xs disabled:opacity-50"
                            >
                              {busyId === r.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                              Accept
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {expanded && (
                      <div className="pt-2 border-t border-slate-100 space-y-1.5">
                        {(expandedItems[r.id] || []).map((it, idx) => (
                          <div key={idx} className="flex justify-between text-xs bg-slate-50 px-2.5 py-1.5 rounded-lg">
                            <span className="truncate font-medium text-slate-700">
                              {it.item_name} <span className="text-slate-400">× {it.return_qty}</span>
                            </span>
                            <span className="font-bold text-slate-900 shrink-0">
                              {formatINR(it.return_qty * it.price_gst)}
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
        </div>
      ) : (
        /* NEW RETURN FORM */
        <div className="space-y-3.5">
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs space-y-3">
            <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl">
              {(['WITH_BILL', 'WITHOUT_BILL'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setReturnMode(m);
                    setReturnItems([]);
                    setOriginalSaleId(null);
                  }}
                  className={`py-2 rounded-lg text-xs font-extrabold ${
                    returnMode === m ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                  }`}
                >
                  {m === 'WITH_BILL' ? 'With Bill' : 'Without Bill'}
                </button>
              ))}
            </div>

            {returnMode === 'WITH_BILL' && (
              <div className="space-y-2">
                <div className="grid grid-cols-12 gap-2">
                  <select
                    value={lookupSeries}
                    onChange={(e) => setLookupSeries(e.target.value)}
                    className="col-span-3 h-10 px-2 rounded-xl border border-slate-200 text-xs font-bold"
                  >
                    {seriesList.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    value={lookupBillNo}
                    onChange={(e) => setLookupBillNo(e.target.value)}
                    placeholder="Bill No"
                    className="col-span-5 h-10 px-3 rounded-xl border border-slate-200 text-sm font-bold"
                  />
                  <button
                    type="button"
                    onClick={handleLookupBill}
                    className="col-span-4 h-10 rounded-xl bg-blue-600 text-white text-xs font-extrabold"
                  >
                    Find Bill
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    type="tel"
                    value={lookupMobile}
                    onChange={(e) => setLookupMobile(e.target.value)}
                    placeholder="Or search bills by customer mobile..."
                    className="flex-1 h-9 px-3 rounded-xl border border-slate-200 text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleLookupBill}
                    className="px-3 h-9 rounded-xl bg-slate-800 text-white text-xs font-bold"
                  >
                    Search
                  </button>
                </div>
                {matchedBills.length > 0 && (
                  <div className="border border-slate-200 rounded-xl overflow-hidden max-h-48 overflow-y-auto">
                    {matchedBills.map((b) => (
                      <button
                        key={String(b.id)}
                        type="button"
                        onClick={() => loadSaleIntoReturn(b)}
                        className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 border-b border-slate-100 flex justify-between"
                      >
                        <span className="font-bold">
                          {String(b.series_code)}-{String(b.sales_number)} • {String(b.customer_name || '')}
                        </span>
                        <span className="font-extrabold text-blue-700">{formatINR(Number(b.invoice_amount || 0))}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={custName}
                onChange={(e) => setCustName(e.target.value.toUpperCase())}
                placeholder="Customer Name"
                className="h-10 px-3 rounded-xl border border-slate-200 text-xs font-bold uppercase"
              />
              <input
                type="tel"
                value={custMobile}
                onChange={(e) => setCustMobile(e.target.value)}
                placeholder="Customer Mobile"
                className="h-10 px-3 rounded-xl border border-slate-200 text-xs font-bold"
              />
              <input
                type="date"
                value={returnDate}
                onChange={(e) => setReturnDate(e.target.value)}
                className="h-10 px-3 rounded-xl border border-slate-200 text-xs font-bold"
              />
              <select
                value={settlementMode}
                onChange={(e) => setSettlementMode(e.target.value as 'CASH' | 'CREDIT')}
                className="h-10 px-3 rounded-xl border border-slate-200 text-xs font-extrabold"
              >
                <option value="CASH">CASH REFUND</option>
                <option value="CREDIT">CREDIT ADJUSTMENT</option>
              </select>
            </div>
          </div>

          {returnMode === 'WITHOUT_BILL' && (
            <div className="space-y-2">
              {loadingStockRet && <LoadingProgressBar label="Loading Stock..." progress={stockRetProgress} compact />}
              <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-6 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={itemSearch}
                  onChange={(e) => setItemSearch(e.target.value)}
                  placeholder="Search item to return..."
                  className="w-full h-10 pl-9 pr-3 rounded-xl bg-slate-50 border border-slate-200 text-sm"
                />
                {withoutBillMatches.length > 0 && (
                  <div className="mt-2 border border-slate-200 rounded-xl max-h-52 overflow-y-auto">
                    {withoutBillMatches.map((st) => (
                      <button
                        key={st.item_code}
                        type="button"
                        onClick={() => addWithoutBillItem(st)}
                        className="w-full text-left px-3 py-2 hover:bg-blue-50 border-b border-slate-100 text-xs flex justify-between"
                      >
                        <span className="font-bold truncate">{st.item_name}</span>
                        <span className="font-extrabold text-blue-700 shrink-0">{formatINR(st.price3_gst || st.price1_gst)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {returnItems.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs space-y-2.5">
              {returnItems.map((it, idx) => (
                <div key={`${it.item_code}-${idx}`} className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 space-y-2">
                  <div className="flex justify-between gap-2">
                    <div className="text-xs font-bold text-slate-900">{it.item_name}</div>
                    {returnMode === 'WITH_BILL' && (
                      <span className="text-[11px] font-bold text-slate-500">Sold: {it.sold_qty}</span>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-2 items-center">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500">Return Qty</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        max={returnMode === 'WITH_BILL' ? it.sold_qty : undefined}
                        value={it.return_qty}
                        onChange={(e) => {
                          const v = Number(e.target.value) || 0;
                          setReturnItems((prev) => prev.map((r, i) => (i === idx ? { ...r, return_qty: v } : r)));
                        }}
                        className="w-full h-9 px-2 rounded-lg bg-white border border-slate-200 text-xs font-extrabold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500">Rate (₹)</label>
                      <input
                        type="number"
                        step="0.01"
                        readOnly={returnMode === 'WITH_BILL'}
                        value={it.price_gst}
                        onChange={(e) => {
                          const v = Number(e.target.value) || 0;
                          setReturnItems((prev) => prev.map((r, i) => (i === idx ? { ...r, price_gst: v } : r)));
                        }}
                        className="w-full h-9 px-2 rounded-lg bg-white border border-slate-200 text-xs font-extrabold read-only:bg-slate-100"
                      />
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] font-bold text-slate-500">Refund</div>
                      <div className="text-sm font-black text-slate-900">{formatINR(it.return_qty * it.price_gst)}</div>
                    </div>
                  </div>
                </div>
              ))}

              <div className="flex items-center justify-between pt-3 border-t border-slate-200">
                <div>
                  <div className="text-[11px] text-slate-500 font-bold">Total Return ({settlementMode})</div>
                  <div className="text-xl font-black text-slate-900">{formatINR(returnTotal)}</div>
                </div>
                <button
                  type="button"
                  disabled={savingReturn || returnTotal <= 0}
                  onClick={handleSaveReturn}
                  className="px-5 h-11 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-sm disabled:opacity-50"
                >
                  {savingReturn ? 'Saving...' : 'Save Return'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <BillPrintModal doc={printDoc} onClose={() => setPrintDoc(null)} />
    </div>
  );
};
