import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Download } from 'lucide-react';
import { sb } from '../lib/supabase';
import { useToast } from '../components/Toast';
import { formatINR, isCancelledRow, monthEndISO, monthStartISO } from '../lib/format';

interface GSTStats {
  salesTaxable: number;
  salesGst: number;
  salesTotal: number;
  b2bTotal: number;
  b2cTotal: number;
  purchaseTaxable: number;
  purchaseGst: number;
  purchaseTotal: number;
  returnTaxable: number;
  returnGst: number;
  netLiability: number;
  slabs: { rate: number; salesTaxable: number; salesGst: number; purchaseGst: number }[];
}

export const GSTReportPage: React.FC = () => {
  const { toast } = useToast();
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<GSTStats>({
    salesTaxable: 0,
    salesGst: 0,
    salesTotal: 0,
    b2bTotal: 0,
    b2cTotal: 0,
    purchaseTaxable: 0,
    purchaseGst: 0,
    purchaseTotal: 0,
    returnTaxable: 0,
    returnGst: 0,
    netLiability: 0,
    slabs: [],
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const from = monthStartISO(month);
      const to = monthEndISO(month);

      const [salesRes, purRes, retRes] = await Promise.all([
        sb
          .from('sales_details')
          .select('id, gst_number, status')
          .gte('bill_date', from)
          .lte('bill_date', to),
        sb.from('purchase_details').select('id').gte('bill_date', from).lte('bill_date', to),
        sb
          .from('sales_return_details')
          .select('id, approval_status, is_accepted')
          .gte('return_date', from)
          .lte('return_date', to),
      ]);

      const validSales = (salesRes.data || []).filter((r: Record<string, unknown>) => !isCancelledRow(r));
      const b2bSet = new Set(
        validSales
          .filter((r: Record<string, unknown>) => String(r.gst_number || '').trim().length >= 15)
          .map((r: Record<string, unknown>) => Number(r.id))
      );
      const saleIds = validSales.map((r: Record<string, unknown>) => Number(r.id));
      const purIds = (purRes.data || []).map((r: Record<string, unknown>) => Number(r.id));
      const retIds = (retRes.data || [])
        .filter((r: Record<string, unknown>) => r.is_accepted === true || String(r.approval_status || '').toLowerCase() === 'approved')
        .map((r: Record<string, unknown>) => Number(r.id));

      const fetchChunked = async (table: string, fk: string, ids: number[]) => {
        const out: Record<string, unknown>[] = [];
        for (let i = 0; i < ids.length; i += 200) {
          const { data } = await sb.from(table).select('*').in(fk, ids.slice(i, i + 200));
          if (data) out.push(...(data as Record<string, unknown>[]));
        }
        return out;
      };

      const [saleItems, purItems, retItems] = await Promise.all([
        fetchChunked('sales_item_details', 'sales_id', saleIds),
        fetchChunked('purchase_item_details', 'purchase_id', purIds),
        fetchChunked('sales_return_item_details', 'return_id', retIds),
      ]);

      const slabMap = new Map<number, { rate: number; salesTaxable: number; salesGst: number; purchaseGst: number }>();
      const getSlab = (rate: number) => {
        const r = Math.round(rate);
        if (!slabMap.has(r)) slabMap.set(r, { rate: r, salesTaxable: 0, salesGst: 0, purchaseGst: 0 });
        return slabMap.get(r)!;
      };

      let salesTaxable = 0;
      let salesGst = 0;
      let salesTotal = 0;
      let b2bTotal = 0;
      let b2cTotal = 0;

      saleItems.forEach((it) => {
        const qty = Number(it.quantity || 0);
        const excl = Number(it.sales_price || it.price || 0);
        const incl = Number(it.sales_price_gst || 0);
        const taxable = qty * excl;
        const total = qty * incl;
        const gst = Math.max(0, total - taxable);
        salesTaxable += taxable;
        salesGst += gst;
        salesTotal += total;
        if (b2bSet.has(Number(it.sales_id))) b2bTotal += total;
        else b2cTotal += total;
        const sl = getSlab(Number(it.gst_percent || 0));
        sl.salesTaxable += taxable;
        sl.salesGst += gst;
      });

      let purchaseTaxable = 0;
      let purchaseGst = 0;
      let purchaseTotal = 0;

      purItems.forEach((it) => {
        const qty = Number(it.quantity || 0);
        const excl = Number(it.purchase_price || it.price || 0);
        const incl = Number(it.purchase_price_gst || 0);
        const taxable = qty * excl;
        const total = qty * incl;
        const gst = Math.max(0, total - taxable);
        purchaseTaxable += taxable;
        purchaseGst += gst;
        purchaseTotal += total;
        const sl = getSlab(Number(it.gst_percent || 0));
        sl.purchaseGst += gst;
      });

      let returnTaxable = 0;
      let returnGst = 0;

      retItems.forEach((it) => {
        const qty = Number(it.return_qty || 0);
        const excl = Number(it.price || 0);
        const incl = Number(it.price_gst || 0);
        const taxable = qty * excl;
        const total = qty * incl;
        const gst = Math.max(0, total - taxable);
        returnTaxable += taxable;
        returnGst += gst;
      });

      setStats({
        salesTaxable,
        salesGst,
        salesTotal,
        b2bTotal,
        b2cTotal,
        purchaseTaxable,
        purchaseGst,
        purchaseTotal,
        returnTaxable,
        returnGst,
        netLiability: salesGst - purchaseGst - returnGst,
        slabs: Array.from(slabMap.values()).sort((a, b) => a.rate - b.rate),
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to compute GST', 'error');
    } finally {
      setLoading(false);
    }
  }, [month, toast]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCSV = () => {
    const lines = [
      'Slab %,Sales Taxable,Sales GST,Purchase ITC GST',
      ...stats.slabs.map((s) => `${s.rate}%,${s.salesTaxable.toFixed(2)},${s.salesGst.toFixed(2)},${s.purchaseGst.toFixed(2)}`),
      '',
      `Sales GST,${stats.salesGst.toFixed(2)}`,
      `Purchase ITC GST,${stats.purchaseGst.toFixed(2)}`,
      `Sales Return GST,${stats.returnGst.toFixed(2)}`,
      `Net GST Liability,${stats.netLiability.toFixed(2)}`,
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vajra-gst-${month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4 animate-in">
      <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs flex items-center justify-between gap-2">
        <input
          type="month"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          className="h-10 px-3 rounded-xl border border-slate-200 font-bold text-sm"
        />
        <div className="flex items-center gap-2">
          <button onClick={exportCSV} className="px-3 h-10 rounded-xl bg-emerald-600 text-white text-xs font-bold flex items-center gap-1">
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
          <button onClick={load} disabled={loading} className="p-2.5 rounded-xl bg-slate-100 text-slate-700">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Net Liability Hero */}
      <div className="rounded-3xl bg-slate-950 text-white p-5 shadow-xl">
        <div className="text-xs font-bold uppercase tracking-wider text-sky-300">Net GST Liability ({month})</div>
        <div className="text-3xl font-black mt-1">{formatINR(stats.netLiability)}</div>
        <div className="text-[11px] text-slate-400 mt-1">Sales GST − Purchase ITC − Accepted Sales Return GST</div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="text-xs font-bold text-slate-500">Output Sales GST</div>
          <div className="text-lg font-black text-blue-700 mt-1">{formatINR(stats.salesGst)}</div>
          <div className="text-[11px] text-slate-500 mt-1">
            B2B: {formatINR(stats.b2bTotal, false)} • B2C: {formatINR(stats.b2cTotal, false)}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="text-xs font-bold text-slate-500">Input Purchase ITC</div>
          <div className="text-lg font-black text-emerald-700 mt-1">{formatINR(stats.purchaseGst)}</div>
          <div className="text-[11px] text-slate-500 mt-1">Taxable: {formatINR(stats.purchaseTaxable, false)}</div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="text-xs font-bold text-slate-500">Return GST Adj.</div>
          <div className="text-lg font-black text-amber-600 mt-1">{formatINR(stats.returnGst)}</div>
          <div className="text-[11px] text-slate-500 mt-1">Taxable: {formatINR(stats.returnTaxable, false)}</div>
        </div>
      </div>

      {/* Slab Breakdown */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs space-y-2.5">
        <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-600">GST Rate Slab Breakdown</h3>
        {stats.slabs.length === 0 ? (
          <div className="text-xs text-slate-400 py-6 text-center">No GST data for {month}.</div>
        ) : (
          <div className="space-y-2">
            {stats.slabs.map((s) => (
              <div key={s.rate} className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between text-xs">
                <div>
                  <div className="font-black text-slate-900">{s.rate}% GST</div>
                  <div className="text-[11px] text-slate-500">Sales Taxable: {formatINR(s.salesTaxable, false)}</div>
                </div>
                <div className="text-right">
                  <div className="font-bold text-blue-700">Out: {formatINR(s.salesGst)}</div>
                  <div className="font-bold text-emerald-700">In: {formatINR(s.purchaseGst)}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
