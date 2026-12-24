export function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function daysAgoISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function monthStartISO(yearMonth?: string): string {
  if (yearMonth && /^\d{4}-\d{2}$/.test(yearMonth)) {
    return `${yearMonth}-01`;
  }
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

export function monthEndISO(yearMonth?: string): string {
  const now = new Date();
  let y = now.getFullYear();
  let m = now.getMonth() + 1;
  if (yearMonth && /^\d{4}-\d{2}$/.test(yearMonth)) {
    [y, m] = yearMonth.split('-').map(Number);
  }
  const last = new Date(y, m, 0).getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

export function formatINR(value: number | string | null | undefined, showDecimals = true): string {
  const n = Number(value || 0);
  const safe = Number.isFinite(n) ? n : 0;
  return `₹ ${safe.toLocaleString('en-IN', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  })}`;
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso.includes('T') ? iso : `${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function digitsOnly(val?: string | null): string {
  return String(val || '').replace(/\D/g, '');
}

export function normalizeMobile10(val?: string | null): string {
  const d = digitsOnly(val);
  if (d.length >= 10) return d.slice(-10);
  return d;
}

export function formatWhatsAppPhone(raw?: string | null): string {
  let num = digitsOnly(raw).replace(/^0+/, '');
  if (num.length === 10) num = '91' + num;
  return num;
}

export function openWhatsApp(phone: string | null | undefined, message: string): void {
  const cleaned = formatWhatsAppPhone(phone);
  const encoded = encodeURIComponent(message);
  const url = cleaned ? `https://wa.me/${cleaned}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function optimizeCloudinaryUrl(url?: string | null, width = 480): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (raw.includes('res.cloudinary.com') && raw.includes('/upload/')) {
    return raw.replace('/upload/', `/upload/f_auto,q_auto,w_${width},c_pad,b_white/`);
  }
  return raw;
}

export function isCancelledRow(row: Record<string, unknown> | null | undefined): boolean {
  if (!row) return false;
  const cancelFlag = String(row.is_cancelled ?? row.cancelled ?? row.is_canceled ?? '').trim().toLowerCase();
  const statusText = String(row.status ?? row.bill_status ?? row.packing_status ?? '').trim().toLowerCase();
  return (
    cancelFlag === 'true' ||
    cancelFlag === '1' ||
    cancelFlag === 'yes' ||
    statusText === 'cancelled' ||
    statusText === 'canceled'
  );
}

export function normalizePaymentType(value?: string | null): string {
  return String(value || 'CASH')
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, ' ');
}

export function normalizeReturnPaymentType(row: Record<string, unknown>): 'CASH' | 'CREDIT' {
  const raw = row?.return_payment_type ?? row?.settlement_mode ?? row?.payment_type ?? 'CASH';
  const normalized = String(raw || 'CASH').trim().toUpperCase().replace(/[\s_-]+/g, ' ');
  return normalized.includes('CREDIT') ? 'CREDIT' : 'CASH';
}

export function isSalesOrderAdvanceCashTxn(row: Record<string, unknown>): boolean {
  const text = `${row?.voucher_no || ''} ${row?.reference_type || ''} ${row?.remarks || ''}`
    .toLowerCase()
    .replace(/[\s\-_]+/g, '');
  return text.includes('salesorderadvance') || text.includes('advanceforsalesorder');
}

export interface LoadProgress {
  label?: string;
  loaded: number;
  total: number | null;
  remaining: number | null;
  percent: number;
}

export async function fetchAllPaginated<T>(
  queryFactory: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; count?: number | null; error: { message: string } | null }>,
  pageSize = 1000,
  maxRows = 30000,
  onProgress?: (p: LoadProgress) => void
): Promise<T[]> {
  const out: T[] = [];
  let knownTotal: number | null = null;

  onProgress?.({ loaded: 0, total: null, remaining: null, percent: 5 });

  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, count, error } = await queryFactory(from, from + pageSize - 1);
    if (error) throw new Error(error.message);

    if (typeof count === 'number' && count >= 0) {
      knownTotal = count;
    }

    if (Array.isArray(data) && data.length) {
      out.push(...data);
    }

    const done = !data || data.length < pageSize;
    const total = done ? out.length : knownTotal;
    const remaining = total !== null ? Math.max(0, total - out.length) : null;
    const percent = done
      ? 100
      : total && total > 0
      ? Math.min(99, Math.max(8, Math.round((out.length / total) * 100)))
      : Math.min(92, Math.round(15 + (out.length / (out.length + pageSize * 2)) * 80));

    onProgress?.({
      loaded: out.length,
      total,
      remaining,
      percent,
    });

    if (done) break;
  }
  return out;
}
