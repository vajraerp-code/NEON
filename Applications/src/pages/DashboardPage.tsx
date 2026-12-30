import React, { useCallback, useEffect, useState } from 'react';
import {
  RefreshCw,
  ReceiptText,
  Wallet,
  UserPlus,
  Clock,
  Lock,
  ChevronDown,
  ChevronUp,
  Send,
  Trash2,
  AlertCircle,
  ArrowRight,
  RotateCcw,
} from 'lucide-react';
import { sb } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';
import { AppRoute } from '../lib/types';
import {
  formatINR,
  formatDateTime,
  isCancelledRow,
  isSalesOrderAdvanceCashTxn,
  normalizePaymentType,
  normalizeReturnPaymentType,
  todayISO,
} from '../lib/format';
import { isCRMClosed } from '../lib/crmMeta';
import { InstallBanner } from '../components/InstallBanner';

interface DashboardSummary {
  today_cash_sales: number;
  today_credit_sales: number;
  today_advance_credit_sales: number;
  today_receipt: number;
  today_sales_return: number;
  today_credit_return_adjustment: number;
  today_payment: number;
  pending_payments: number;
  pending_returns: number;
  today_balance: number;
}

interface ShiftRow {
  id: number;
  shift_no?: number;
  staff_name?: string;
  closing_amount?: number;
  system_expected_cash?: number;
  remaining_cash?: number;
  closing_time?: string;
  notes?: string;
}

interface WorkMsg {
  id: string;
  body: string;
  author_name?: string;
  parent_id?: string | null;
  created_at?: string;
}

interface Props {
  onNavigate: (r: AppRoute) => void;
  onPendingChange?: (count: number) => void;
}

export const DashboardPage: React.FC<Props> = ({ onNavigate, onPendingChange }) => {
  const { profile, hasAccess } = useAuth();
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<DashboardSummary>({
    today_cash_sales: 0,
    today_credit_sales: 0,
    today_advance_credit_sales: 0,
    today_receipt: 0,
    today_sales_return: 0,
    today_credit_return_adjustment: 0,
    today_payment: 0,
    pending_payments: 0,
    pending_returns: 0,
    today_balance: 0,
  });

  const [overdueCrm, setOverdueCrm] = useState(0);
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [showShiftSection, setShowShiftSection] = useState(false);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [closeAmount, setCloseAmount] = useState('');
  const [closeStaff, setCloseStaff] = useState(profile?.full_name || '');
  const [closeNotes, setCloseNotes] = useState('');
  const [savingClose, setSavingClose] = useState(false);

  const [showWorkboard, setShowWorkboard] = useState(false);
  const [workMsgs, setWorkMsgs] = useState<WorkMsg[]>([]);
  const [newWorkText, setNewWorkText] = useState('');
  const [postingWork, setPostingWork] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const today = todayISO();

      const retryQuery = async <T,>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> => {
        let lastErr: unknown = null;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            return await fn();
          } catch (err) {
            lastErr = err;
            if (attempt < maxAttempts) {
              await new Promise((r) => setTimeout(r, 450 * attempt));
            }
          }
        }
        throw lastErr;
      };

      const fetchTodayTable = async (table: string, dateCol: string): Promise<Record<string, unknown>[]> =>
        retryQuery(async () => {
          const all: Record<string, unknown>[] = [];
          const pageSize = 1000;
          for (let from = 0; ; from += pageSize) {
            const { data, error } = await sb
              .from(table)
              .select('*')
              .eq(dateCol, today)
              .range(from, from + pageSize - 1);
            if (error) throw error;
            const page = (data || []) as Record<string, unknown>[];
            all.push(...page);
            if (page.length < pageSize) break;
          }
          return all;
        });

      // Ensure Neon Data API JWT is hydrated (prevents anonymous RLS returning empty [] -> all zeros right after login)
      for (let attempt = 1; attempt <= 5; attempt++) {
        try {
          const { data: probe, error: probeErr } = await sb.from('bill_series').select('series_code').limit(1);
          if (!probeErr && Array.isArray(probe) && probe.length > 0) break;
        } catch {
          // retry below
        }
        try { await sb.auth.refreshSession(); } catch { /* ignore */ }
        await new Promise((r) => setTimeout(r, 350 * attempt));
      }

      const [rawSales, rawPack, cashRows, returnRows, crmRes] = await Promise.all([
        fetchTodayTable('sales_details', 'bill_date'),
        fetchTodayTable('sales_packing_details', 'packing_date'),
        fetchTodayTable('cash_transactions', 'txn_date'),
        fetchTodayTable('sales_return_details', 'return_date'),
        sb
          .from('crm_customers')
          .select('next_followup_date, notes')
          .lt('next_followup_date', today)
          .not('next_followup_date', 'is', null),
      ]);

      // Filter sales & pack rows that actually have line items (chunked + paginated + retry so zero bills are ever dropped!)
      const filterWithItems = async (rows: Record<string, unknown>[], itemTable: string, fk: string) => {
        const ids = rows.map((r) => r.id).filter(Boolean);
        if (!ids.length) return [];
        const set = new Set<string>();
        const chunkSize = 120;
        const pageSize = 1000;
        for (let i = 0; i < ids.length; i += chunkSize) {
          const chunk = ids.slice(i, i + chunkSize);
          await retryQuery(async () => {
            for (let from = 0; ; from += pageSize) {
              const { data, error } = await sb
                .from(itemTable)
                .select(fk)
                .in(fk, chunk)
                .range(from, from + pageSize - 1);
              if (error) throw error;
              const page = (data || []) as unknown as Record<string, unknown>[];
              page.forEach((r) => {
                const v = String(r[fk] || '');
                if (v) set.add(v);
              });
              if (page.length < pageSize) break;
            }
          });
        }
        return rows.filter((r) => set.has(String(r.id)));
      };

      const [salesRows, packRows] = await Promise.all([
        filterWithItems(rawSales, 'sales_item_details', 'sales_id'),
        filterWithItems(rawPack, 'sales_packing_item_details', 'packing_id'),
      ]);

      // Linked packing bills for today's sales
      const linkedPackingBySalesId = new Map<string, Record<string, unknown>>();
      const salesIdsList = salesRows.map((r) => r.id).filter(Boolean);
      if (salesIdsList.length) {
        const chunkSize = 120;
        for (let i = 0; i < salesIdsList.length; i += chunkSize) {
          const chunk = salesIdsList.slice(i, i + chunkSize);
          const linkedPacks = await retryQuery(async () => {
            const { data, error } = await sb
              .from('sales_packing_details')
              .select('*')
              .in('sales_id', chunk);
            if (error) throw error;
            return (data || []) as Record<string, unknown>[];
          });
          linkedPacks.forEach((p) => {
            const sid = String(p.sales_id || '');
            if (sid && !isCancelledRow(p) && !linkedPackingBySalesId.has(sid)) {
              linkedPackingBySalesId.set(sid, p);
            }
          });
        }
      }

      const moneyFrom = (row: Record<string, unknown>, keys: string[]) => {
        for (const k of keys) {
          const n = Number(row[k] || 0);
          if (Number.isFinite(n) && n) return n;
        }
        return 0;
      };

      const rawSalesIds = new Set(rawSales.map((r) => String(r.id)));
      const validSalesIds = new Set(salesRows.map((r) => String(r.id)));
      const autoSalesReceiptTypes = new Set([
        'sales_credit',
        'sales_pack_credit',
        'sales_order_conversion_receipt',
      ]);

      let today_cash_sales = 0;
      let today_credit_sales = 0;
      let today_advance_credit_sales = 0;

      salesRows.forEach((row) => {
        if (isCancelledRow(row)) return;
        const pt = normalizePaymentType(String(row.payment_type || 'CASH'));
        const linkedPack = linkedPackingBySalesId.get(String(row.id));
        const packAmt = Number(linkedPack?.packing_amount || 0);
        const amount = packAmt > 0 ? packAmt : moneyFrom(row, ['payable', 'invoice_amount', 'total_amount']);

        if (pt === 'ADVANCE CREDIT') today_advance_credit_sales += amount;
        else if (pt === 'CREDIT') today_credit_sales += amount;
        else today_cash_sales += amount;
      });

      packRows.forEach((row) => {
        if (isCancelledRow(row)) return;
        const linkedSid = String(row.sales_id || '');
        if (linkedSid && !rawSalesIds.has(linkedSid)) return;
        if (linkedSid && validSalesIds.has(linkedSid)) return;
        const pt = normalizePaymentType(String(row.payment_type || 'CASH'));
        const amount = moneyFrom(row, ['packing_amount', 'payable', 'invoice_amount', 'total_amount']);
        if (pt === 'ADVANCE CREDIT') today_advance_credit_sales += amount;
        else if (pt === 'CREDIT') today_credit_sales += amount;
        else today_cash_sales += amount;
      });

      let today_receipt = 0;
      let today_payment = 0;
      let pending_payments = 0;

      cashRows.forEach((row) => {
        const txnType = String(row.txn_type || '').trim().toLowerCase();
        const status = String(row.approval_status || '').trim().toLowerCase();
        const refType = String(row.reference_type || '').trim().toLowerCase();
        const refId = String(row.reference_id || '');
        const amount = Number(row.amount || 0) || 0;
        const isOrphan =
          txnType === 'receipt' && autoSalesReceiptTypes.has(refType) && refId && !validSalesIds.has(refId);

        const isCustomerAdvanceChild = txnType === 'receipt' && refType === 'customer_advance';

        if (txnType === 'receipt' && status === 'approved' && !isOrphan && !isCustomerAdvanceChild) today_receipt += amount;
        if (txnType === 'payment' && status === 'approved') today_payment += amount;
        if (status === 'pending' && !isOrphan && (txnType === 'payment' || isSalesOrderAdvanceCashTxn(row))) {
          pending_payments += 1;
        }
      });

      let today_sales_return = 0;
      let today_credit_return_adjustment = 0;
      let pending_returns = 0;

      returnRows.forEach((row) => {
        if (isCancelledRow(row)) return;
        const status = String(row.approval_status || '').trim().toLowerCase();
        const accepted = row.is_accepted === true || status === 'approved';
        if (accepted) {
          if (normalizeReturnPaymentType(row) === 'CREDIT') {
            const amt = Number(row.credit_adjustment_amount || 0) || moneyFrom(row, ['total_return_amount', 'payable']);
            today_credit_return_adjustment += amt;
          } else {
            const amt = Number(row.cash_refund_amount || 0) || moneyFrom(row, ['total_return_amount', 'payable']);
            today_sales_return += amt;
          }
        } else {
          pending_returns += 1;
        }
      });

      const computed: DashboardSummary = {
        today_cash_sales,
        today_credit_sales,
        today_advance_credit_sales,
        today_receipt,
        today_sales_return,
        today_credit_return_adjustment,
        today_payment,
        pending_payments,
        pending_returns,
        today_balance: today_cash_sales + today_receipt - today_sales_return - today_payment,
      };
      setSummary(computed);
      onPendingChange?.(pending_payments + pending_returns);

      const crmOverdueList = (crmRes.data || []).filter((r: { notes?: string }) => !isCRMClosed(r.notes));
      setOverdueCrm(crmOverdueList.length);

      // Load today's shifts
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0).toISOString();
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).toISOString();
      const { data: shiftData } = await sb
        .from('daily_cash_closing')
        .select('*')
        .gte('closing_time', start)
        .lte('closing_time', end)
        .order('shift_no', { ascending: true })
        .order('closing_time', { ascending: true });
      setShifts((shiftData || []) as ShiftRow[]);

      // Load team workboard
      const { data: workData } = await sb
        .from('dashboard_work_messages')
        .select('id, body, author_name, parent_id, created_at')
        .order('created_at', { ascending: false })
        .limit(40);
      setWorkMsgs((workData || []) as WorkMsg[]);
    } catch (err) {
      toast(`Dashboard load error: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [onPendingChange, toast]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  // Compute current shift expected cash
  const lastShift = shifts.length ? shifts[shifts.length - 1] : null;
  const currentShiftExpected = lastShift
    ? Number(lastShift.remaining_cash ?? Number(lastShift.system_expected_cash || 0) - Number(lastShift.closing_amount || 0)) +
      (summary.today_balance - Number(lastShift.system_expected_cash || 0))
    : summary.today_balance;

  const handleSaveCashClosing = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(closeAmount.replace(/,/g, '').trim());
    if (!Number.isFinite(amt) || amt < 0) {
      toast('Enter a valid cash amount.', 'error');
      return;
    }
    setSavingClose(true);
    try {
      const { data: uRes } = await sb.auth.getUser();
      const uid = uRes?.user?.id;
      if (!uid) throw new Error('Session expired. Please sign in again.');

      const shiftNo = lastShift ? Number(lastShift.shift_no || shifts.length) + 1 : 1;
      const remainingCash = currentShiftExpected - amt;

      const { error } = await sb.from('daily_cash_closing').insert([
        {
          user_id: uid,
          shift_no: shiftNo,
          staff_name: closeStaff.trim() || profile?.full_name || 'Staff',
          closing_amount: amt,
          system_expected_cash: currentShiftExpected,
          remaining_cash: remainingCash,
          notes: closeNotes.trim(),
        },
      ]);
      if (error) throw error;
      toast(`Shift ${shiftNo} closed! Remaining: ${formatINR(remainingCash)}`, 'success');
      setShowCloseModal(false);
      setCloseAmount('');
      setCloseNotes('');
      await loadDashboard();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save shift closing', 'error');
    } finally {
      setSavingClose(false);
    }
  };

  const handlePostWork = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newWorkText.trim();
    if (!clean || !profile) return;
    setPostingWork(true);
    try {
      const { error } = await sb.from('dashboard_work_messages').insert({
        body: clean,
        parent_id: null,
        author_id: profile.id,
        author_name: profile.full_name || profile.email,
      });
      if (error) throw error;
      setNewWorkText('');
      await loadDashboard();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to post note', 'error');
    } finally {
      setPostingWork(false);
    }
  };

  const handleDeleteWork = async (id: string) => {
    const { error } = await sb.from('dashboard_work_messages').delete().eq('id', id);
    if (error) toast(error.message, 'error');
    else loadDashboard();
  };

  const totalPending = summary.pending_payments + summary.pending_returns;
  const totalSalesToday =
    summary.today_cash_sales + summary.today_credit_sales + summary.today_advance_credit_sales;

  return (
    <div className="space-y-4 animate-in">
      <InstallBanner />

      {/* Welcome & Refresh Row */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-semibold text-slate-500">
            {new Date().toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}
          </p>
          <h2 className="text-lg font-extrabold text-slate-900">Hi, {profile?.full_name}</h2>
        </div>
        <button
          onClick={loadDashboard}
          disabled={loading}
          className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 text-xs font-bold flex items-center gap-1.5 shadow-xs active:scale-95 transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Hero Cash Balance Card */}
      <div className="rounded-3xl bg-gradient-to-br from-slate-950 via-slate-900 to-blue-950 text-white p-5 shadow-xl relative overflow-hidden">
        <div className="pointer-events-none absolute -right-12 -top-12 w-40 h-40 rounded-full bg-sky-500/20 blur-2xl" />
        <div className="pointer-events-none absolute -left-10 -bottom-10 w-32 h-32 rounded-full bg-emerald-500/15 blur-2xl" />

        <div className="relative z-10">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-sky-300">Today&apos;s Cash Balance</span>
            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white/10 text-slate-200">
              Total Sales: {formatINR(totalSalesToday, false)}
            </span>
          </div>

          <div className="text-3xl sm:text-4xl font-black tracking-tight mt-1.5">
            {formatINR(summary.today_balance)}
          </div>

          <div className="grid grid-cols-3 gap-2 mt-4 pt-4 border-t border-white/10">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">Cash Sales</div>
              <div className="text-sm font-extrabold text-emerald-300 mt-0.5">{formatINR(summary.today_cash_sales, false)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">Credit Sales</div>
              <div className="text-sm font-extrabold text-amber-300 mt-0.5">{formatINR(summary.today_credit_sales, false)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">Adv. Credit</div>
              <div className="text-sm font-extrabold text-sky-300 mt-0.5">{formatINR(summary.today_advance_credit_sales, false)}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Actionable Alerts (only shown when needed) */}
      {(totalPending > 0 || overdueCrm > 0) && (
        <div className="flex flex-wrap gap-2">
          {summary.pending_payments > 0 && hasAccess('paymentreceipt') && (
            <button
              onClick={() => onNavigate('cash')}
              className="flex-1 min-w-[160px] flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-bold active:scale-[0.98] transition"
            >
              <span className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-600" />
                {summary.pending_payments} Cash Approval{summary.pending_payments > 1 ? 's' : ''}
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-amber-600" />
            </button>
          )}
          {summary.pending_returns > 0 && hasAccess('sales') && (
            <button
              onClick={() => onNavigate('returns')}
              className="flex-1 min-w-[160px] flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-bold active:scale-[0.98] transition"
            >
              <span className="flex items-center gap-2">
                <RotateCcw className="w-4 h-4 text-rose-600" />
                {summary.pending_returns} Return{summary.pending_returns > 1 ? 's' : ''} to Accept
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-rose-600" />
            </button>
          )}
          {overdueCrm > 0 && hasAccess('crm') && (
            <button
              onClick={() => onNavigate('crm')}
              className="flex-1 min-w-[160px] flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold active:scale-[0.98] transition"
            >
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-emerald-600" />
                {overdueCrm} Overdue CRM
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-emerald-600" />
            </button>
          )}
        </div>
      )}

      {/* 4 Clean Primary Quick Actions */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {hasAccess('sales') && (
          <button
            onClick={() => onNavigate('billing')}
            className="flex items-center gap-3 p-3.5 rounded-2xl bg-white border border-slate-200/90 shadow-xs hover:border-blue-300 active:scale-[0.98] transition text-left"
          >
            <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
              <ReceiptText className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-extrabold text-slate-900 leading-tight">New Bill</div>
              <div className="text-[11px] text-slate-500">Sales / Quote / SO</div>
            </div>
          </button>
        )}
        {hasAccess('paymentreceipt') && (
          <button
            onClick={() => onNavigate('cash')}
            className="flex items-center gap-3 p-3.5 rounded-2xl bg-white border border-slate-200/90 shadow-xs hover:border-emerald-300 active:scale-[0.98] transition text-left"
          >
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <Wallet className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-extrabold text-slate-900 leading-tight">Cash</div>
              <div className="text-[11px] text-slate-500">Accept &amp; Entries</div>
            </div>
          </button>
        )}
        {hasAccess('sales') && (
          <button
            onClick={() => onNavigate('returns')}
            className="flex items-center gap-3 p-3.5 rounded-2xl bg-white border border-slate-200/90 shadow-xs hover:border-rose-300 active:scale-[0.98] transition text-left"
          >
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-rose-600 to-orange-500 text-white flex items-center justify-center shrink-0">
              <RotateCcw className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-extrabold text-slate-900 leading-tight">Sales Return</div>
              <div className="text-[11px] text-slate-500">Create &amp; Accept</div>
            </div>
          </button>
        )}
        {hasAccess('crm') && (
          <button
            onClick={() => onNavigate('crm')}
            className="flex items-center gap-3 p-3.5 rounded-2xl bg-white border border-slate-200/90 shadow-xs hover:border-amber-300 active:scale-[0.98] transition text-left"
          >
            <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0">
              <UserPlus className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-extrabold text-slate-900 leading-tight">CRM</div>
              <div className="text-[11px] text-slate-500">Leads &amp; Service</div>
            </div>
          </button>
        )}
      </div>

      {/* Today's Cash Flow Breakdown (2x2 clean grid) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="p-3.5 rounded-2xl bg-white border border-slate-200/80 shadow-xs">
          <div className="text-[11px] font-bold text-slate-500 uppercase">Receipts</div>
          <div className="text-lg font-black text-emerald-700 mt-1">{formatINR(summary.today_receipt)}</div>
          <div className="text-[10px] text-slate-400 mt-0.5">Approved today</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white border border-slate-200/80 shadow-xs">
          <div className="text-[11px] font-bold text-slate-500 uppercase">Payments</div>
          <div className="text-lg font-black text-rose-600 mt-1">{formatINR(summary.today_payment)}</div>
          <div className="text-[10px] text-slate-400 mt-0.5">Approved today</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white border border-slate-200/80 shadow-xs">
          <div className="text-[11px] font-bold text-slate-500 uppercase">Cash Returns</div>
          <div className="text-lg font-black text-orange-600 mt-1">{formatINR(summary.today_sales_return)}</div>
          <div className="text-[10px] text-slate-400 mt-0.5">Accepted refunds</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white border border-slate-200/80 shadow-xs">
          <div className="text-[11px] font-bold text-slate-500 uppercase">Credit Returns</div>
          <div className="text-lg font-black text-indigo-600 mt-1">{formatINR(summary.today_credit_return_adjustment)}</div>
          <div className="text-[10px] text-slate-400 mt-0.5">Ledger adjustment</div>
        </div>
      </div>

      {/* Collapsible Cash Shift Closing Control */}
      <div className="rounded-2xl bg-white border border-slate-200/90 shadow-xs overflow-hidden">
        <button
          onClick={() => setShowShiftSection((v) => !v)}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-slate-50 transition"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-violet-100 text-violet-700 flex items-center justify-center">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900">Counter Cash Shift Closing</div>
              <div className="text-[11px] text-slate-500">
                Expected: <strong className="text-slate-800">{formatINR(currentShiftExpected)}</strong> • {shifts.length} shift{shifts.length === 1 ? '' : 's'} today
              </div>
            </div>
          </div>
          {showShiftSection ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
        </button>

        {showShiftSection && (
          <div className="px-4 pb-4 pt-1 border-t border-slate-100 space-y-3">
            <div className="flex items-center justify-between gap-2 bg-slate-50 rounded-xl p-3">
              <div>
                <div className="text-[11px] font-bold text-slate-500">Current Shift Expected Cash</div>
                <div className="text-xl font-black text-slate-900">{formatINR(currentShiftExpected)}</div>
              </div>
              <button
                onClick={() => {
                  setCloseStaff(profile?.full_name || '');
                  setShowCloseModal(true);
                }}
                className="px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold shadow-xs"
              >
                Close Shift Cash
              </button>
            </div>

            {shifts.length > 0 && (
              <div className="space-y-2">
                {shifts.map((s) => (
                  <div key={s.id} className="p-3 rounded-xl border border-slate-100 bg-slate-50/70 text-xs flex items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-slate-900">
                        Shift {s.shift_no || 1} • {s.staff_name || 'Staff'}
                      </div>
                      <div className="text-[11px] text-slate-500">{formatDateTime(s.closing_time)}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-bold text-emerald-700">Closed: {formatINR(s.closing_amount)}</div>
                      <div className="text-[11px] text-slate-500">Rem: {formatINR(s.remaining_cash)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Team Workboard */}
      <div className="rounded-2xl bg-white border border-slate-200/90 shadow-xs overflow-hidden">
        <button
          onClick={() => setShowWorkboard((v) => !v)}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-slate-50 transition"
        >
          <div>
            <div className="text-sm font-bold text-slate-900">Team Workboard</div>
            <div className="text-[11px] text-slate-500">
              {workMsgs.filter((m) => !m.parent_id).length} active team note{workMsgs.filter((m) => !m.parent_id).length === 1 ? '' : 's'}
            </div>
          </div>
          {showWorkboard ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
        </button>

        {showWorkboard && (
          <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3">
            <form onSubmit={handlePostWork} className="flex gap-2">
              <input
                type="text"
                value={newWorkText}
                onChange={(e) => setNewWorkText(e.target.value)}
                placeholder="Post a task or note for the team..."
                maxLength={500}
                className="flex-1 h-10 px-3 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                disabled={postingWork || !newWorkText.trim()}
                className="px-3.5 h-10 rounded-xl bg-blue-600 text-white text-xs font-bold flex items-center gap-1 disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                Post
              </button>
            </form>

            <div className="space-y-2 max-h-60 overflow-y-auto">
              {workMsgs.filter((m) => !m.parent_id).length === 0 ? (
                <div className="text-xs text-slate-400 text-center py-4">No notes yet.</div>
              ) : (
                workMsgs
                  .filter((m) => !m.parent_id)
                  .map((m) => (
                    <div key={m.id} className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-medium text-slate-800">{m.body}</div>
                        <div className="text-[10px] text-slate-400 mt-1">
                          {m.author_name || 'Team'} • {formatDateTime(m.created_at)}
                        </div>
                      </div>
                      <button
                        onClick={() => handleDeleteWork(m.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-500 rounded-lg"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Close Shift Modal */}
      {showCloseModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleSaveCashClosing}
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 space-y-4 animate-in shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">Save Shift Cash Closing</h3>
              <button type="button" onClick={() => setShowCloseModal(false)} className="text-xs font-bold text-slate-500">
                Cancel
              </button>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 text-xs text-slate-600 flex justify-between">
              <span>Expected Shift Cash</span>
              <strong className="text-slate-900">{formatINR(currentShiftExpected)}</strong>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Closing Cash Counted (₹)</label>
              <input
                type="number"
                step="0.01"
                required
                value={closeAmount}
                onChange={(e) => setCloseAmount(e.target.value)}
                placeholder="0.00"
                className="w-full h-11 px-3 rounded-xl border border-slate-300 font-bold text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Staff Name</label>
              <input
                type="text"
                value={closeStaff}
                onChange={(e) => setCloseStaff(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Notes (Optional)</label>
              <input
                type="text"
                value={closeNotes}
                onChange={(e) => setCloseNotes(e.target.value)}
                placeholder="Timing / difference remarks"
                className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={savingClose}
              className="w-full h-12 rounded-xl bg-violet-600 hover:bg-violet-700 text-white font-extrabold text-sm disabled:opacity-60"
            >
              {savingClose ? 'Saving...' : 'Save Shift Closing'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
