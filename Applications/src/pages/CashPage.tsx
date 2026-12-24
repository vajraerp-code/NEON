import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  X,
  Plus,
  ArrowDownLeft,
  ArrowUpRight,
  Search,
  Clock,
  Users,
  Loader2,
  Wallet,
} from 'lucide-react';
import { sb } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';
import { playKeySound } from '../lib/keySound';
import { CashTransactionRow, CreditAccount } from '../lib/types';
import {
  daysAgoISO,
  formatINR,
  formatShortDate,
  isSalesOrderAdvanceCashTxn,
  normalizeMobile10,
  normalizeReturnPaymentType,
  todayISO,
} from '../lib/format';
import { loadCanonicalCreditAccounts } from '../lib/creditEngine';
import { CreditPage } from './CreditPage';

interface PartySuggestion {
  label: string;
  partyName: string;
  mobile: string;
  mode: 'manual' | 'customer_credit_auto' | 'customer_credit_refund';
  balance?: number;
}

export const CashPage: React.FC = () => {
  const { profile, canApproveCash } = useAuth();
  const { toast } = useToast();

  const [tab, setTab] = useState<'ledger' | 'new' | 'credit'>('ledger');
  const [fromDate, setFromDate] = useState(daysAgoISO(7));
  const [toDate, setToDate] = useState(todayISO());
  const [typeFilter, setTypeFilter] = useState<'all' | 'receipt' | 'payment'>('all');
  const [searchText, setSearchText] = useState('');

  const [rows, setRows] = useState<CashTransactionRow[]>([]);
  const [pendingRows, setPendingRows] = useState<CashTransactionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Reject modal
  const [rejectTarget, setRejectTarget] = useState<CashTransactionRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // New Entry state
  const [txnType, setTxnType] = useState<'receipt' | 'payment'>('receipt');
  const [txnDate, setTxnDate] = useState(todayISO());
  const [partyName, setPartyName] = useState('');
  const [partyMobile, setPartyMobile] = useState('');
  const [selectedMode, setSelectedMode] = useState<'manual' | 'customer_credit_auto' | 'customer_credit_refund'>('manual');
  const [amountInput, setAmountInput] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);

  // Suggestions
  const [parties, setParties] = useState<{ id: number; party_name: string }[]>([]);
  const [creditAccounts, setCreditAccounts] = useState<CreditAccount[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);

  const loadCash = useCallback(async () => {
    setLoading(true);
    try {
      const [rangeRes, pendingRes] = await Promise.all([
        sb
          .from('cash_transactions')
          .select('*')
          .gte('txn_date', fromDate)
          .lte('txn_date', toDate)
          .order('id', { ascending: false })
          .limit(400),
        sb
          .from('cash_transactions')
          .select('*')
          .eq('approval_status', 'pending')
          .order('id', { ascending: false })
          .limit(200),
      ]);
      if (rangeRes.error) throw rangeRes.error;
      setRows((rangeRes.data || []) as CashTransactionRow[]);
      setPendingRows((pendingRes.data || []) as CashTransactionRow[]);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load cash ledger', 'error');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, toast]);

  useEffect(() => {
    if (tab === 'ledger') loadCash();
  }, [tab, loadCash]);

  useEffect(() => {
    if (tab === 'new') {
      Promise.all([
        sb.from('parties').select('id, party_name').order('party_name').limit(500),
        loadCanonicalCreditAccounts({ onlyValidMobile: true }).catch(() => []),
      ]).then(([pRes, accs]) => {
        setParties((pRes.data || []) as { id: number; party_name: string }[]);
        setCreditAccounts(accs);
      });
    }
  }, [tab]);

  const suggestions = useMemo<PartySuggestion[]>(() => {
    const q = partyName.trim().toLowerCase();
    if (!q) return [];
    const list: PartySuggestion[] = [];

    creditAccounts.forEach((acc) => {
      if (!`${acc.name} ${acc.mobile}`.toLowerCase().includes(q)) return;
      if (txnType === 'receipt') {
        list.push({
          label: `${acc.name} (${acc.mobile})`,
          partyName: acc.name,
          mobile: acc.mobile,
          mode: 'customer_credit_auto',
          balance: acc.balance,
        });
      } else if (acc.balance < 0) {
        list.push({
          label: `${acc.name} (${acc.mobile}) — Refund`,
          partyName: acc.name,
          mobile: acc.mobile,
          mode: 'customer_credit_refund',
          balance: acc.balance,
        });
      }
    });

    parties.forEach((p) => {
      if (!p.party_name.toLowerCase().includes(q)) return;
      if (list.some((x) => x.partyName.toUpperCase() === p.party_name.toUpperCase())) return;
      list.push({
        label: p.party_name,
        partyName: p.party_name,
        mobile: '',
        mode: 'manual',
      });
    });

    return list.slice(0, 10);
  }, [partyName, creditAccounts, parties, txnType]);

  // Approve cash transaction (exact VAJRA paymentreceipt.html logic)
  const handleApprove = async (tx: CashTransactionRow) => {
    if (!canApproveCash) {
      toast('Only Owner, Admin or Manager can approve.', 'error');
      return;
    }
    if (tx.approval_status === 'approved' || tx.approval_status === 'rejected') return;

    setBusyId(tx.id);
    try {
      const approver = profile?.full_name || 'ADMIN';
      const nowIso = new Date().toISOString();
      const refType = String(tx.reference_type || '').trim().toLowerCase();
      const amt = Number(tx.amount || 0);

      if (tx.txn_type === 'payment' || refType === 'manual_receipt' || !refType) {
        const { error } = await sb
          .from('cash_transactions')
          .update({ approval_status: 'approved', approved_by: approver, approved_at: nowIso })
          .eq('id', tx.id);
        if (error) throw error;
      } else if (isSalesOrderAdvanceCashTxn(tx as unknown as Record<string, unknown>)) {
        const { error } = await sb
          .from('cash_transactions')
          .update({
            approval_status: 'approved',
            approved_by: approver,
            approved_at: nowIso,
            reference_type: 'sales_order_advance',
          })
          .eq('id', tx.id);
        if (error) throw error;
      } else if (refType === 'sales_credit' && tx.reference_id) {
        const { data: saleRow, error: sErr } = await sb
          .from('sales_details')
          .select('id, paid_amount, balance_amount')
          .eq('id', tx.reference_id)
          .single();
        if (sErr || !saleRow) throw new Error('Linked credit bill not found.');
        const currentBal = Number(saleRow.balance_amount || 0);
        if (amt > currentBal + 0.01) {
          throw new Error(`Amount exceeds bill balance (${formatINR(currentBal)}).`);
        }
        await sb
          .from('sales_details')
          .update({
            paid_amount: Number(saleRow.paid_amount || 0) + amt,
            balance_amount: Math.max(0, currentBal - amt),
          })
          .eq('id', saleRow.id);
        const { error } = await sb
          .from('cash_transactions')
          .update({ approval_status: 'approved', approved_by: approver, approved_at: nowIso })
          .eq('id', tx.id);
        if (error) throw error;
      } else if (refType === 'customer_credit_auto') {
        // FIFO oldest-bill allocation
        const mob = normalizeMobile10(tx.customer_mobile);
        let q = sb
          .from('sales_details')
          .select('id, series_code, sales_number, bill_date, paid_amount, balance_amount, payment_type')
          .in('payment_type', ['CREDIT', 'ADVANCE CREDIT'])
          .gt('balance_amount', 0)
          .order('bill_date', { ascending: true })
          .order('sales_number', { ascending: true });
        if (mob.length === 10) q = q.ilike('customer_mobile', `%${mob}%`);
        else q = q.eq('customer_name', tx.party_name);

        const { data: openBills } = await q;
        const billIds = (openBills || []).map((b: { id: number }) => b.id);
        const returnBySale = new Map<number, number>();
        if (billIds.length) {
          const { data: rets } = await sb
            .from('sales_return_details')
            .select('original_sales_id, credit_adjustment_amount, total_return_amount, return_payment_type, settlement_mode, is_accepted, approval_status')
            .in('original_sales_id', billIds);
          (rets || []).forEach((r: Record<string, unknown>) => {
            const acc = r.is_accepted === true || String(r.approval_status || '').toLowerCase() === 'approved';
            if (acc && normalizeReturnPaymentType(r) === 'CREDIT') {
              const sid = Number(r.original_sales_id);
              const val = Number(r.credit_adjustment_amount || r.total_return_amount || 0);
              returnBySale.set(sid, (returnBySale.get(sid) || 0) + val);
            }
          });
        }

        let remaining = amt;
        const allocParts: string[] = [];

        for (const bill of openBills || []) {
          if (remaining <= 0.005) break;
          const storedBal = Number(bill.balance_amount || 0);
          const effectiveBal = Math.max(0, storedBal - (returnBySale.get(bill.id) || 0));
          if (effectiveBal <= 0.005) continue;
          const applied = Math.min(effectiveBal, remaining);
          remaining = Number((remaining - applied).toFixed(2));
          allocParts.push(`${bill.series_code || ''}-${bill.sales_number}:${applied.toFixed(2)}`);

          await sb
            .from('sales_details')
            .update({
              paid_amount: Number(bill.paid_amount || 0) + applied,
              balance_amount: Math.max(0, Number((storedBal - applied).toFixed(2))),
            })
            .eq('id', bill.id);
        }

        const baseRemark = String(tx.remarks || '')
          .replace(/AUTO_ALLOC\[\[[\s\S]*?\]\](\[ADV:[^\]]+\])?/g, '')
          .trim();
        const allocTag = allocParts.length
          ? `AUTO_ALLOC[[${allocParts.join('|')}]]${remaining > 0.005 ? `[ADV:${remaining.toFixed(2)}]` : ''}`
          : '';
        const nextRemarks = [baseRemark, allocTag].filter(Boolean).join(' | ');

        const { error: updErr } = await sb
          .from('cash_transactions')
          .update({
            approval_status: 'approved',
            approved_by: approver,
            approved_at: nowIso,
            remarks: nextRemarks,
          })
          .eq('id', tx.id);
        if (updErr) throw updErr;

        // If overpayment remains, create customer_advance child row (matching paymentreceipt.html)
        if (remaining > 0.005) {
          await sb.from('cash_transactions').insert({
            voucher_no: `${tx.voucher_no || 'REC'}-ADV-${tx.id}`,
            txn_date: tx.txn_date,
            txn_type: 'receipt',
            party_id: tx.party_id || null,
            party_name: tx.party_name,
            customer_mobile: tx.customer_mobile || null,
            amount: remaining,
            reference_id: tx.id,
            reference_type: 'customer_advance',
            approval_status: 'approved',
            approved_by: approver,
            approved_at: nowIso,
            remarks: `Advance amount from voucher ${tx.voucher_no}`,
          });
        }
      } else {
        const { error } = await sb
          .from('cash_transactions')
          .update({ approval_status: 'approved', approved_by: approver, approved_at: nowIso })
          .eq('id', tx.id);
        if (error) throw error;
      }

      playKeySound('success');
      toast(`${tx.voucher_no} approved!`, 'success');
      await loadCash();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Approval failed', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    const clean = rejectReason.trim();
    if (!clean) {
      toast('Please enter a rejection reason.', 'error');
      return;
    }
    setBusyId(rejectTarget.id);
    try {
      const updatedRemarks = [rejectTarget.remarks, `REJECT_REASON: ${clean}`].filter(Boolean).join(' | ');
      const { error } = await sb
        .from('cash_transactions')
        .update({
          approval_status: 'rejected',
          approved_by: profile?.full_name || 'ADMIN',
          approved_at: new Date().toISOString(),
          remarks: updatedRemarks,
        })
        .eq('id', rejectTarget.id);
      if (error) throw error;
      toast(`${rejectTarget.voucher_no} rejected.`, 'info');
      setRejectTarget(null);
      setRejectReason('');
      await loadCash();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Reject failed', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanParty = partyName.trim().toUpperCase();
    const amt = Number(amountInput);
    if (!cleanParty || !Number.isFinite(amt) || amt <= 0) {
      toast('Enter valid party name and amount > 0.', 'error');
      return;
    }
    setSaving(true);
    try {
      // Ensure party exists in parties table
      let partyId: number | null = null;
      const { data: existingParty } = await sb
        .from('parties')
        .select('id')
        .ilike('party_name', cleanParty)
        .limit(1)
        .maybeSingle();

      if (existingParty?.id) {
        partyId = existingParty.id;
      } else {
        const { data: inserted } = await sb
          .from('parties')
          .insert({ party_name: cleanParty })
          .select('id')
          .single();
        partyId = inserted?.id || null;
      }

      let refType = txnType === 'receipt' ? 'manual_receipt' : 'manual_payment';
      let initialStatus: 'approved' | 'pending' = txnType === 'receipt' ? 'approved' : 'pending';

      if (txnType === 'receipt' && selectedMode === 'customer_credit_auto') {
        refType = 'customer_credit_auto';
        initialStatus = 'pending';
      } else if (txnType === 'payment' && selectedMode === 'customer_credit_refund') {
        refType = 'customer_credit_refund';
        initialStatus = 'pending';
      }

      const { data: rpcRow, error: rpcErr } = await sb.rpc('create_cash_transaction_safe', {
        p_txn_type: txnType,
        p_txn_date: txnDate,
        p_party_id: partyId,
        p_party_name: cleanParty,
        p_amount: amt,
        p_remarks: remarks.trim() || (refType === 'customer_credit_auto' ? 'Credit collection' : ''),
        p_approval_status: initialStatus,
        p_reference_type: refType,
      });

      if (rpcErr) throw rpcErr;
      const saved = Array.isArray(rpcRow) ? rpcRow[0] : rpcRow;

      // Update customer_mobile and reference_type cleanly
      if (saved?.id) {
        const cleanMob = normalizeMobile10(partyMobile);
        await sb
          .from('cash_transactions')
          .update({
            reference_type: refType,
            customer_mobile: cleanMob || null,
          })
          .eq('id', saved.id);
      }

      toast(
        `${txnType === 'receipt' ? 'Receipt' : 'Payment'} ${saved?.voucher_no || ''} saved (${initialStatus.toUpperCase()})!`,
        'success'
      );
      setPartyName('');
      setPartyMobile('');
      setSelectedMode('manual');
      setAmountInput('');
      setRemarks('');
      setTab('ledger');
      await loadCash();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const filteredRows = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return rows.filter((r) => {
      if (typeFilter !== 'all' && r.txn_type !== typeFilter) return false;
      if (!q) return true;
      return `${r.voucher_no} ${r.party_name} ${r.customer_mobile || ''} ${r.remarks || ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [rows, typeFilter, searchText]);

  const totals = useMemo(() => {
    let receipts = 0;
    let payments = 0;
    filteredRows.forEach((r) => {
      if (r.approval_status !== 'approved') return;
      if (r.txn_type === 'receipt') receipts += Number(r.amount || 0);
      else payments += Number(r.amount || 0);
    });
    return { receipts, payments, net: receipts - payments };
  }, [filteredRows]);

  return (
    <div className="space-y-4 animate-in">
      {/* 3 Clean Sub-tabs */}
      <div className="bg-slate-200/70 p-1 rounded-2xl grid grid-cols-3 gap-1">
        <button
          onClick={() => setTab('ledger')}
          className={`py-2.5 rounded-xl text-xs font-extrabold transition flex items-center justify-center gap-1.5 ${
            tab === 'ledger' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          <Wallet className="w-3.5 h-3.5" />
          Cash
          {pendingRows.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px]">{pendingRows.length}</span>
          )}
        </button>
        <button
          onClick={() => setTab('new')}
          className={`py-2.5 rounded-xl text-xs font-extrabold transition flex items-center justify-center gap-1.5 ${
            tab === 'new' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          <Plus className="w-3.5 h-3.5" />
          New Entry
        </button>
        <button
          onClick={() => setTab('credit')}
          className={`py-2.5 rounded-xl text-xs font-extrabold transition flex items-center justify-center gap-1.5 ${
            tab === 'credit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          Credit
        </button>
      </div>

      {tab === 'credit' ? (
        <CreditPage />
      ) : tab === 'new' ? (
        /* NEW CASH ENTRY FORM */
        <form onSubmit={handleSaveEntry} className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-xs space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setTxnType('receipt');
                setSelectedMode('manual');
              }}
              className={`py-3 rounded-2xl font-extrabold text-sm flex items-center justify-center gap-2 border transition ${
                txnType === 'receipt'
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-md shadow-emerald-600/20'
                  : 'bg-slate-50 text-slate-600 border-slate-200'
              }`}
            >
              <ArrowDownLeft className="w-4 h-4" />
              Receipt (In)
            </button>
            <button
              type="button"
              onClick={() => {
                setTxnType('payment');
                setSelectedMode('manual');
              }}
              className={`py-3 rounded-2xl font-extrabold text-sm flex items-center justify-center gap-2 border transition ${
                txnType === 'payment'
                  ? 'bg-rose-600 text-white border-rose-600 shadow-md shadow-rose-600/20'
                  : 'bg-slate-50 text-slate-600 border-slate-200'
              }`}
            >
              <ArrowUpRight className="w-4 h-4" />
              Payment (Out)
            </button>
          </div>

          <div className="relative">
            <label className="block text-xs font-bold text-slate-600 mb-1">Party / Customer Name</label>
            <input
              type="text"
              required
              value={partyName}
              onFocus={() => setShowSuggestions(true)}
              onChange={(e) => {
                setPartyName(e.target.value.toUpperCase());
                setSelectedMode('manual');
                setShowSuggestions(true);
              }}
              placeholder="Search customer or enter party name..."
              className="w-full h-11 px-3.5 rounded-xl border border-slate-300 font-bold text-sm uppercase"
            />
            {showSuggestions && suggestions.length > 0 && (
              <div className="absolute z-20 left-0 right-0 mt-1 bg-white rounded-2xl border border-slate-200 shadow-xl max-h-60 overflow-y-auto">
                {suggestions.map((s, idx) => (
                  <button
                    key={`${s.partyName}-${idx}`}
                    type="button"
                    onClick={() => {
                      setPartyName(s.partyName);
                      setPartyMobile(s.mobile);
                      setSelectedMode(s.mode);
                      setShowSuggestions(false);
                    }}
                    className="w-full text-left px-3.5 py-2.5 hover:bg-blue-50 border-b border-slate-100 last:border-0 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">{s.label}</div>
                      <div className="text-[10px] text-slate-500">
                        {s.mode === 'customer_credit_auto'
                          ? 'Auto-allocate to customer credit bills'
                          : s.mode === 'customer_credit_refund'
                          ? 'Refund customer credit balance'
                          : 'Party ledger'}
                      </div>
                    </div>
                    {s.balance !== undefined && (
                      <span
                        className={`text-xs font-black shrink-0 ${
                          s.balance > 0 ? 'text-rose-600' : 'text-emerald-600'
                        }`}
                      >
                        {formatINR(s.balance, false)}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedMode !== 'manual' && (
            <div className="px-3 py-2 rounded-xl bg-blue-50 border border-blue-200 text-xs font-semibold text-blue-800">
              {selectedMode === 'customer_credit_auto'
                ? 'Linked to Customer Credit Account (FIFO auto-allocation on approval)'
                : 'Linked to Customer Credit Refund (Requires approval)'}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Amount (₹)</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
                className="w-full h-11 px-3.5 rounded-xl border border-slate-300 font-black text-base"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">Date</label>
              <input
                type="date"
                value={txnDate}
                onChange={(e) => setTxnDate(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-300 font-bold text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Mobile (Optional)</label>
            <input
              type="tel"
              value={partyMobile}
              onChange={(e) => setPartyMobile(e.target.value)}
              placeholder="10-digit mobile"
              className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">Remarks</label>
            <input
              type="text"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Purpose / cash details..."
              className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full h-12 rounded-2xl bg-slate-950 hover:bg-slate-800 text-white font-extrabold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            Save {txnType === 'receipt' ? 'Receipt' : 'Payment'}
          </button>
        </form>
      ) : (
        /* CASH LEDGER & APPROVALS */
        <div className="space-y-4">
          {/* Pending Approvals Queue */}
          {pendingRows.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-3xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-amber-900">
                  <Clock className="w-4 h-4 text-amber-600" />
                  Pending Approvals ({pendingRows.length})
                </div>
                {!canApproveCash && (
                  <span className="text-[10px] font-bold text-amber-700">Manager/Admin approval needed</span>
                )}
              </div>

              <div className="space-y-2">
                {pendingRows.map((tx) => (
                  <div key={tx.id} className="bg-white rounded-2xl border border-amber-200/80 p-3 shadow-xs space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase ${
                              tx.txn_type === 'receipt'
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            {tx.txn_type}
                          </span>
                          <span className="text-xs font-bold text-slate-600">{tx.voucher_no}</span>
                        </div>
                        <div className="text-sm font-extrabold text-slate-900 mt-1 truncate">{tx.party_name}</div>
                        <div className="text-[11px] text-slate-500">
                          {formatShortDate(tx.txn_date)}
                          {tx.customer_mobile ? ` • ${tx.customer_mobile}` : ''}
                        </div>
                        {tx.remarks && (
                          <div className="text-[11px] text-slate-600 mt-0.5 line-clamp-2">
                            {tx.remarks.replace(/AUTO_ALLOC\[\[[\s\S]*?\]\](\[ADV:[^\]]+\])?/g, '').trim() || tx.reference_type}
                          </div>
                        )}
                      </div>
                      <div className="text-base font-black text-slate-900 shrink-0">{formatINR(tx.amount)}</div>
                    </div>

                    {canApproveCash && (
                      <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                        <button
                          disabled={busyId === tx.id}
                          onClick={() => {
                            setRejectTarget(tx);
                            setRejectReason('');
                          }}
                          className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-extrabold flex items-center gap-1"
                        >
                          <X className="w-3.5 h-3.5" />
                          Reject
                        </button>
                        <button
                          disabled={busyId === tx.id}
                          onClick={() => handleApprove(tx)}
                          className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center gap-1 shadow-xs disabled:opacity-50"
                        >
                          {busyId === tx.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                          Accept
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Summary Strip */}
          <div className="grid grid-cols-3 gap-2">
            <div className="bg-white rounded-2xl border border-slate-200/80 p-3 shadow-xs">
              <div className="text-[10px] font-bold uppercase text-slate-400">Receipts</div>
              <div className="text-sm font-black text-emerald-700 mt-0.5">{formatINR(totals.receipts, false)}</div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-3 shadow-xs">
              <div className="text-[10px] font-bold uppercase text-slate-400">Payments</div>
              <div className="text-sm font-black text-rose-600 mt-0.5">{formatINR(totals.payments, false)}</div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200/80 p-3 shadow-xs">
              <div className="text-[10px] font-bold uppercase text-slate-400">Net Flow</div>
              <div className="text-sm font-black text-slate-900 mt-0.5">{formatINR(totals.net, false)}</div>
            </div>
          </div>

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
              {(['all', 'receipt', 'payment'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setTypeFilter(t)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize ${
                    typeFilter === t ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {t}
                </button>
              ))}
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Search party / voucher..."
                  className="w-full h-8 pl-8 pr-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>
            </div>
          </div>

          {/* Transactions List */}
          {loading ? (
            <div className="py-12 text-center text-slate-400 text-sm">Loading transactions...</div>
          ) : filteredRows.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm bg-white rounded-2xl border border-slate-200">
              No cash transactions in this period.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredRows.map((tx) => (
                <div
                  key={tx.id}
                  className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                        tx.txn_type === 'receipt' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
                      }`}
                    >
                      {tx.txn_type === 'receipt' ? (
                        <ArrowDownLeft className="w-4.5 h-4.5" />
                      ) : (
                        <ArrowUpRight className="w-4.5 h-4.5" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900 truncate">{tx.party_name}</div>
                      <div className="text-[11px] text-slate-500 flex items-center gap-1.5 flex-wrap">
                        <span>{tx.voucher_no}</span>
                        <span>• {formatShortDate(tx.txn_date)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-sm font-black ${
                        tx.txn_type === 'receipt' ? 'text-emerald-700' : 'text-rose-600'
                      }`}
                    >
                      {tx.txn_type === 'receipt' ? '+' : '-'}
                      {formatINR(tx.amount)}
                    </div>
                    <span
                      className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase ${
                        tx.approval_status === 'approved'
                          ? 'bg-emerald-100 text-emerald-700'
                          : tx.approval_status === 'rejected'
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {tx.approval_status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleRejectConfirm}
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 space-y-4 animate-in"
          >
            <h3 className="text-base font-extrabold text-slate-900">Reject {rejectTarget.voucher_no}</h3>
            <input
              type="text"
              required
              autoFocus
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Enter reason for rejection..."
              className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="flex-1 h-11 rounded-xl bg-slate-100 text-slate-700 font-bold text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyId === rejectTarget.id}
                className="flex-1 h-11 rounded-xl bg-rose-600 text-white font-extrabold text-sm"
              >
                Confirm Reject
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
