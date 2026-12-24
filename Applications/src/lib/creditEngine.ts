import { sb } from './supabase';
import { CreditAccount, CreditEntry } from './types';
import {
  digitsOnly,
  fetchAllPaginated,
  isCancelledRow,
  LoadProgress,
  normalizeMobile10,
  normalizePaymentType,
  normalizeReturnPaymentType,
} from './format';

function normName(name?: string | null): string {
  return String(name || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

export interface LoadCreditOptions {
  from?: string;
  to?: string;
  search?: string;
  onlyValidMobile?: boolean;
  onProgress?: (p: LoadProgress) => void;
}

/**
 * Exact canonical credit balance formula matching VAJRA credit-balance.js:
 * balance = billAmount + payments - receipts - advances - returns
 */
export async function loadCanonicalCreditAccounts(
  opts: LoadCreditOptions = {}
): Promise<CreditAccount[]> {
  const fromDate = opts.from || '';
  const toDate = opts.to || '';
  const search = String(opts.search || '').trim().toLowerCase();
  const emit = (label: string, percent: number, loaded = 0, total: number | null = null) =>
    opts.onProgress?.({
      label,
      percent,
      loaded,
      total,
      remaining: total !== null ? Math.max(0, total - loaded) : null,
    });

  emit('Loading Customers & Credit Bills...', 10);

  const customers = await fetchAllPaginated<Record<string, unknown>>(
    (from, to) => sb.from('customers').select('name, mobile, address', { count: 'exact' }).range(from, to),
    1000,
    30000
  ).catch(() => []);

  const salesRaw = await fetchAllPaginated<Record<string, unknown>>(
    (from, to) => {
      let q = sb
        .from('sales_details')
        .select(
          'id, series_code, sales_number, bill_date, customer_name, customer_mobile, invoice_amount, credit_bill_amount, payment_type, salesman, status, paid_amount, balance_amount',
          { count: 'exact' }
        )
        .in('payment_type', ['CREDIT', 'ADVANCE CREDIT', 'Credit', 'Advance Credit', 'credit', 'advance credit']);
      if (toDate) q = q.lte('bill_date', toDate);
      return q.order('id', { ascending: true }).range(from, to);
    },
    1000,
    30000,
    (p) => emit('Loading Credit Bills...', 12 + Math.round(p.percent * 0.28), p.loaded, p.total)
  );

  const cashRaw = await fetchAllPaginated<Record<string, unknown>>(
    (from, to) => {
      let q = sb
        .from('cash_transactions')
        .select(
          'id, voucher_no, txn_date, txn_type, party_name, customer_mobile, amount, remarks, approval_status, reference_id, reference_type',
          { count: 'exact' }
        )
        .eq('approval_status', 'approved');
      if (toDate) q = q.lte('txn_date', toDate);
      return q.order('id', { ascending: true }).range(from, to);
    },
    1000,
    30000,
    (p) => emit('Loading Approved Cash Receipts & Payments...', 40 + Math.round(p.percent * 0.35), p.loaded, p.total)
  );

  const returnsRaw = await fetchAllPaginated<Record<string, unknown>>(
    (from, to) => {
      let q = sb
        .from('sales_return_details')
        .select(
          'id, return_number, return_date, original_sales_id, customer_name, customer_mobile, total_return_amount, return_payment_type, settlement_mode, credit_adjustment_amount, approval_status, is_accepted',
          { count: 'exact' }
        );
      if (toDate) q = q.lte('return_date', toDate);
      return q.order('id', { ascending: true }).range(from, to);
    },
    1000,
    30000,
    (p) => emit('Loading Credit Returns...', 75 + Math.round(p.percent * 0.15), p.loaded, p.total)
  );

  emit('Calculating Account Balances...', 93);

  const validSales = salesRaw.filter((r) => !isCancelledRow(r));
  const salesIds = validSales.map((r) => Number(r.id)).filter(Boolean);

  // Linked sales_packing_details for bill amount precedence
  const packingBySalesId = new Map<number, Record<string, unknown>>();
  for (let i = 0; i < salesIds.length; i += 200) {
    const chunk = salesIds.slice(i, i + 200);
    const { data } = await sb
      .from('sales_packing_details')
      .select('sales_id, packing_amount, packing_number, series_code')
      .in('sales_id', chunk);
    (data || []).forEach((p) => {
      const sid = Number(p.sales_id);
      if (sid && !packingBySalesId.has(sid)) {
        packingBySalesId.set(sid, p);
      }
    });
  }

  // Build customer name <-> mobile directory
  const mobileToCustomer = new Map<string, { name: string; address: string }>();
  const nameToMobiles = new Map<string, Set<string>>();
  const registerAlias = (name?: unknown, mobile?: unknown, address?: unknown) => {
    const m = normalizeMobile10(String(mobile || ''));
    const n = normName(String(name || ''));
    if (m.length === 10) {
      const existing = mobileToCustomer.get(m);
      if (!existing) {
        mobileToCustomer.set(m, { name: n || m, address: String(address || '').trim() });
      } else {
        if (!existing.name && n) existing.name = n;
        if (!existing.address && address) existing.address = String(address).trim();
      }
      if (n) {
        if (!nameToMobiles.has(n)) nameToMobiles.set(n, new Set());
        nameToMobiles.get(n)!.add(m);
      }
    }
  };

  customers.forEach((c) => registerAlias(c.name, c.mobile, c.address));
  validSales.forEach((s) => registerAlias(s.customer_name, s.customer_mobile));

  // Sales & Cash lookup maps for resolving cash rows without customer_mobile
  const salesById = new Map<number, Record<string, unknown>>();
  validSales.forEach((s) => salesById.set(Number(s.id), s));

  const cashById = new Map<number, Record<string, unknown>>();
  cashRaw.forEach((c) => cashById.set(Number(c.id), c));

  // Lookup sales orders referenced by cash_transactions if needed
  const soRefIds = cashRaw
    .filter((c) => {
      const rt = String(c.reference_type || '').toLowerCase();
      return (rt.includes('sales_order') || rt === 'sales order') && Number(c.reference_id);
    })
    .map((c) => Number(c.reference_id));
  const soById = new Map<number, Record<string, unknown>>();
  for (let i = 0; i < soRefIds.length; i += 200) {
    const chunk = [...new Set(soRefIds.slice(i, i + 200))];
    if (!chunk.length) break;
    const { data } = await sb
      .from('sales_order_details')
      .select('id, customer_name, customer_mobile')
      .in('id', chunk);
    (data || []).forEach((so) => soById.set(Number(so.id), so));
  }

  const resolveKey = (
    mobile?: unknown,
    name?: unknown,
    refType?: unknown,
    refId?: unknown
  ): { key: string; mobile: string; name: string } | null => {
    let m = normalizeMobile10(String(mobile || ''));
    let n = normName(String(name || ''));

    if (m.length !== 10 && refId) {
      const rid = Number(refId);
      const rt = String(refType || '').toLowerCase();
      if (salesById.has(rid)) {
        const s = salesById.get(rid)!;
        m = normalizeMobile10(String(s.customer_mobile || ''));
        if (!n) n = normName(String(s.customer_name || ''));
      } else if (soById.has(rid)) {
        const so = soById.get(rid)!;
        m = normalizeMobile10(String(so.customer_mobile || ''));
        if (!n) n = normName(String(so.customer_name || ''));
      } else if (rt === 'customer_advance' && cashById.has(rid)) {
        const p = cashById.get(rid)!;
        m = normalizeMobile10(String(p.customer_mobile || ''));
        if (!n) n = normName(String(p.party_name || ''));
      }
    }

    if (m.length !== 10 && n) {
      const digitsInName = normalizeMobile10(n);
      if (digitsInName.length === 10) {
        m = digitsInName;
      } else {
        const matches = nameToMobiles.get(n);
        if (matches && matches.size === 1) {
          m = Array.from(matches)[0];
        }
      }
    }

    if (m.length === 10) {
      const known = mobileToCustomer.get(m);
      return {
        key: m,
        mobile: m,
        name: known?.name || n || m,
      };
    }
    if (n) {
      return { key: `NAME:${n}`, mobile: '', name: n };
    }
    return null;
  };

  const accountsMap = new Map<string, CreditAccount>();
  const getOrCreate = (key: string, mobile: string, name: string): CreditAccount => {
    let acc = accountsMap.get(key);
    if (!acc) {
      const known = mobile ? mobileToCustomer.get(mobile) : undefined;
      acc = {
        key,
        name: known?.name || name || mobile || 'CUSTOMER',
        mobile,
        address: known?.address || '',
        bills: 0,
        billAmount: 0,
        payments: 0,
        receipts: 0,
        advances: 0,
        returns: 0,
        openingBalance: 0,
        balance: 0,
        lastDate: '',
        entries: [],
      };
      accountsMap.set(key, acc);
    } else {
      if (!acc.name && name) acc.name = name;
      if (!acc.mobile && mobile) acc.mobile = mobile;
    }
    return acc;
  };

  // 1. Add CREDIT & ADVANCE CREDIT Bills
  validSales.forEach((row) => {
    const pt = normalizePaymentType(String(row.payment_type || ''));
    if (pt !== 'CREDIT' && pt !== 'ADVANCE CREDIT') return;

    const resolved = resolveKey(row.customer_mobile, row.customer_name);
    if (!resolved) return;

    const linkedPack = packingBySalesId.get(Number(row.id));
    const packAmt = Number(linkedPack?.packing_amount || 0);
    const salesman = String(row.salesman || '').trim().toUpperCase();
    const creditBillAmt = row.credit_bill_amount !== null && row.credit_bill_amount !== undefined
      ? Number(row.credit_bill_amount)
      : NaN;

    let amount = Number(row.invoice_amount || 0);
    if (packAmt > 0) {
      amount = packAmt;
    } else if (salesman === 'VAJRA' && Number.isFinite(creditBillAmt) && creditBillAmt >= 0) {
      amount = creditBillAmt;
    }

    const billDate = String(row.bill_date || '');
    const acc = getOrCreate(resolved.key, resolved.mobile, resolved.name);
    const ref = `${row.series_code || ''}-${row.sales_number || row.id}`;

    acc.entries.push({
      id: Number(row.id),
      date: billDate,
      type: 'bill',
      ref,
      label: pt === 'ADVANCE CREDIT' ? `Advance Credit Bill ${ref}` : `Credit Bill ${ref}`,
      debit: amount,
      credit: 0,
      amount,
    });
  });

  // Track known customer keys after bills + customers directory
  const knownKeys = new Set<string>([...mobileToCustomer.keys(), ...accountsMap.keys()]);

  // 2. Add Approved Cash Transactions (with overpayment double-count guard)
  cashRaw.forEach((row) => {
    const txnType = String(row.txn_type || '').trim().toLowerCase();
    const refTypeRaw = String(row.reference_type || '').trim().toLowerCase();
    const refTypeSpaced = refTypeRaw.replace(/[_-]+/g, ' ');
    const remarksLower = String(row.remarks || '').toLowerCase();
    const text = `${refTypeSpaced} ${remarksLower} ${String(row.voucher_no || '').toLowerCase()}`;
    const refId = Number(row.reference_id || 0);
    const amount = Number(row.amount || 0);
    if (!Number.isFinite(amount) || amount <= 0) return;

    // Double-count guard: skip child customer_advance row when parent customer_credit_auto is approved
    if (refTypeRaw === 'customer_advance' && refId && cashById.has(refId)) {
      const parent = cashById.get(refId)!;
      if (
        String(parent.txn_type || '').toLowerCase() === 'receipt' &&
        String(parent.reference_type || '').toLowerCase() === 'customer_credit_auto' &&
        String(parent.approval_status || '').toLowerCase() === 'approved'
      ) {
        return;
      }
    }

    const resolved = resolveKey(row.customer_mobile, row.party_name, row.reference_type, row.reference_id);
    if (!resolved) return;
    const isKnown = knownKeys.has(resolved.key);

    let kind: 'payment' | 'receipt' | 'advance' | null = null;
    if (txnType === 'payment') {
      if (
        refTypeSpaced === 'customer credit refund' ||
        refTypeSpaced === 'customer payment' ||
        text.includes('refund of customer negative credit balance') ||
        text.includes('customer credit refund') ||
        text.includes('refund return amount') ||
        isKnown
      ) {
        kind = 'payment';
      }
    } else if (txnType === 'receipt') {
      if (
        [
          'customer advance',
          'sales order',
          'sales order advance',
          'sales order advance receipt',
          'sales order conversion receipt',
        ].includes(refTypeSpaced) ||
        text.includes('sales order advance') ||
        text.includes('advance received') ||
        text.includes('advance paid') ||
        text.includes('advance credit receipt')
      ) {
        kind = 'advance';
      } else if (
        ['sales credit', 'sales pack credit', 'customer credit auto', 'customer credit refund'].includes(
          refTypeSpaced
        ) ||
        text.includes('credit collection') ||
        text.includes('auto alloc') ||
        (refTypeRaw === 'manual_receipt' && isKnown) ||
        isKnown
      ) {
        kind = 'receipt';
      }
    }

    if (!kind) return;

    const acc = getOrCreate(resolved.key, resolved.mobile, resolved.name);
    const txnDate = String(row.txn_date || '');
    const voucher = String(row.voucher_no || `#${row.id}`);
    const cleanRemark = String(row.remarks || '').replace(/AUTO_ALLOC\[\[[\s\S]*?\]\](\[ADV:[^\]]+\])?/g, '').trim();

    acc.entries.push({
      id: Number(row.id),
      date: txnDate,
      type: kind,
      ref: voucher,
      label:
        cleanRemark ||
        (kind === 'payment'
          ? `Payment / Refund (${voucher})`
          : kind === 'advance'
          ? `Advance Received (${voucher})`
          : `Credit Receipt (${voucher})`),
      debit: kind === 'payment' ? amount : 0,
      credit: kind === 'payment' ? 0 : amount,
      amount,
    });
  });

  // 3. Add Accepted Credit Sales Returns
  returnsRaw.forEach((row) => {
    if (isCancelledRow(row)) return;
    const accepted =
      row.is_accepted === true || String(row.approval_status || '').trim().toLowerCase() === 'approved';
    if (!accepted) return;
    if (normalizeReturnPaymentType(row) !== 'CREDIT') return;

    const amount = Number(row.credit_adjustment_amount || row.total_return_amount || 0);
    if (!Number.isFinite(amount) || amount <= 0) return;

    const resolved = resolveKey(row.customer_mobile, row.customer_name, 'sales', row.original_sales_id);
    if (!resolved) return;

    const acc = getOrCreate(resolved.key, resolved.mobile, resolved.name);
    const ref = `SR-${row.return_number || row.id}`;
    acc.entries.push({
      id: Number(row.id),
      date: String(row.return_date || ''),
      type: 'return',
      ref,
      label: `Credit Return (${ref})`,
      debit: 0,
      credit: amount,
      amount,
    });
  });

  // 4. Compute opening, period totals, and closing balance
  const result: CreditAccount[] = [];
  accountsMap.forEach((acc) => {
    if (opts.onlyValidMobile && digitsOnly(acc.mobile).length !== 10) return;

    acc.entries.sort((a, b) => a.date.localeCompare(b.date) || (a.id || 0) - (b.id || 0));

    let running = 0;
    let opening = 0;
    acc.bills = 0;
    acc.billAmount = 0;
    acc.payments = 0;
    acc.receipts = 0;
    acc.advances = 0;
    acc.returns = 0;
    acc.lastDate = '';

    acc.entries.forEach((e) => {
      const delta = e.debit - e.credit;
      running += delta;
      e.runningBalance = running;
      if (e.date && (!acc.lastDate || e.date > acc.lastDate)) {
        acc.lastDate = e.date;
      }

      if (fromDate && e.date < fromDate) {
        opening += delta;
      } else {
        if (e.type === 'bill') {
          acc.bills += 1;
          acc.billAmount += e.amount;
        } else if (e.type === 'payment') {
          acc.payments += e.amount;
        } else if (e.type === 'receipt') {
          acc.receipts += e.amount;
        } else if (e.type === 'advance') {
          acc.advances += e.amount;
        } else if (e.type === 'return') {
          acc.returns += e.amount;
        }
      }
    });

    acc.openingBalance = opening;
    acc.balance = running;

    if (search) {
      const hay = `${acc.name} ${acc.mobile} ${acc.address}`.toLowerCase();
      if (!hay.includes(search)) return;
    }

    result.push(acc);
  });

  result.sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
  return result;
}

export async function getSingleCustomerBalance(mobile: string, name?: string): Promise<number> {
  const m = normalizeMobile10(mobile);
  if (m.length !== 10 && !name) return 0;
  const accounts = await loadCanonicalCreditAccounts({ search: m || name });
  const match = accounts.find(
    (a) => (m.length === 10 && a.mobile === m) || (name && normName(a.name) === normName(name))
  );
  return match ? match.balance : 0;
}
