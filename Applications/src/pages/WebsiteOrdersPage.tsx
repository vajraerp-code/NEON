import React, { useCallback, useEffect, useState } from 'react';
import {
  RefreshCw,
  Phone,
  MessageCircle,
  MapPin,
  CheckCircle2,
  Trash2,
  ReceiptText,
  BellRing,
  Settings,
  Gift,
  ExternalLink,
} from 'lucide-react';
import { sb } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';
import { BillingConversionIntent } from '../lib/types';
import {
  flushPendingNativeUpiNotifications,
  getPhonePeSyncStatus,
  isNativeAndroid,
  openAndroidNotificationAccessSettings,
  setPhonePeSyncEnabled,
} from '../lib/upiNotificationBridge';

interface Props {
  onConvert: (intent: BillingConversionIntent) => void;
}

interface EnquiryItem {
  product_id?: string;
  item_code?: string;
  item_name?: string;
  quantity?: number;
  displayed_price?: number;
  image_url?: string;
  is_combo?: boolean;
  combo_id?: number | null;
  combo_items?: {
    stock_item_id?: number | null;
    item_code?: string;
    item_name?: string;
    qty?: number;
    unit_price?: number;
    image_url?: string;
  }[];
}

interface WebsiteEnquiryRow {
  id: number;
  customer_name?: string | null;
  mobile: string;
  note?: string | null;
  items: EnquiryItem[];
  item_count: number;
  estimated_total: number;
  payable_amount?: number | null;
  status?: string | null;
  source?: string | null;
  combo_id?: number | null;
  payment_status?: string | null;
  payment_method?: string | null;
  paid_amount?: number | null;
  payment_utr?: string | null;
  payment_screenshot_url?: string | null;
  payment_submitted_at?: string | null;
  payment_verified_at?: string | null;
  payment_verified_by?: string | null;
  created_at: string;
}

function moneyExact(v: number | null | undefined) {
  const n = Number(v || 0);
  const hasPaise = Math.abs(n - Math.round(n)) > 0.001;
  return '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: hasPaise ? 2 : 0, maximumFractionDigits: 2 });
}

function parseNote(rawNote?: string | null) {
  const text = String(rawNote || '').trim();
  if (!text) return { address: '', mapsUrl: '', note: '' };
  let address = '';
  let mapsUrl = '';
  const extra: string[] = [];
  text.split(/\r?\n/).forEach((line) => {
    const t = line.trim();
    if (!t) return;
    if (/^location\s*:/i.test(t)) {
      const val = t.replace(/^location\s*:/i, '').trim();
      if (/^https?:\/\//i.test(val)) mapsUrl = val;
      else extra.push(t);
    } else if (/^address\s*:/i.test(t)) {
      address = t.replace(/^address\s*:/i, '').trim();
    } else if (/^note\s*:/i.test(t)) {
      extra.push(t.replace(/^note\s*:/i, '').trim());
    } else {
      extra.push(t);
    }
  });
  if (!mapsUrl) {
    const m = text.match(/https?:\/\/(?:www\.)?(?:maps\.google\.com|google\.com\/maps|goo\.gl\/maps|maps\.app\.goo\.gl)\S*/i);
    if (m) mapsUrl = m[0];
  }
  return { address, mapsUrl, note: extra.filter(Boolean).join(' · ') };
}

export const WebsiteOrdersPage: React.FC<Props> = ({ onConvert }) => {
  const { profile } = useAuth();
  const { toast } = useToast();
  const [orders, setOrders] = useState<WebsiteEnquiryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [syncStatus, setSyncStatus] = useState({
    supported: false,
    permissionGranted: false,
    enabled: false,
    pendingCount: 0,
    syncedCount: 0,
  });

  const refreshSyncStatus = useCallback(async () => {
    if (!isNativeAndroid()) return;
    const st = await getPhonePeSyncStatus();
    setSyncStatus(st);
  }, []);

  const loadOrders = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        if (isNativeAndroid()) {
          await flushPendingNativeUpiNotifications();
          await refreshSyncStatus();
        }
        const { data, error } = await sb
          .from('website_enquiries')
          .select('*')
          .or('status.is.null,status.neq.converted')
          .order('created_at', { ascending: false })
          .limit(150);
        if (error) throw error;
        const rows = ((data || []) as WebsiteEnquiryRow[]).filter(
          (r) => String(r.status || '').trim().toLowerCase() !== 'converted'
        );
        setOrders(rows);
      } catch (err) {
        if (!silent) toast(err instanceof Error ? err.message : 'Failed to load website orders', 'error');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [refreshSyncStatus, toast]
  );

  useEffect(() => {
    loadOrders();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadOrders(true);
      }
    }, 12000);
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        refreshSyncStatus();
        loadOrders(true);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [loadOrders, refreshSyncStatus]);

  const handleToggleAutoSync = async () => {
    if (!syncStatus.permissionGranted) {
      toast('Enable Notification Access for VAJRA Neon ERP, then return here!', 'info');
      await openAndroidNotificationAccessSettings();
      return;
    }
    const next = !syncStatus.enabled;
    await setPhonePeSyncEnabled(next);
    await refreshSyncStatus();
    toast(next ? 'PhonePe Business Auto-Sync enabled!' : 'PhonePe Business Auto-Sync paused.', 'success');
  };

  const handleVerifyPayment = async (row: WebsiteEnquiryRow) => {
    if (!window.confirm(`Mark payment of ${moneyExact(row.paid_amount || row.payable_amount || row.estimated_total)} for Order #${row.id} as VERIFIED?`)) {
      return;
    }
    setBusyId(row.id);
    try {
      const { error } = await sb
        .from('website_enquiries')
        .update({
          payment_status: 'paid_verified',
          payment_verified_at: new Date().toISOString(),
          payment_verified_by: profile?.full_name || 'OWNER',
        })
        .eq('id', row.id);
      if (error) throw error;
      toast(`Order #${row.id} payment verified!`, 'success');
      await loadOrders(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to verify payment', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteOrder = async (row: WebsiteEnquiryRow) => {
    if (!window.confirm(`Delete Website Order #${row.id} (${row.customer_name || row.mobile}) permanently?`)) {
      return;
    }
    setBusyId(row.id);
    try {
      const { error } = await sb.from('website_enquiries').delete().eq('id', row.id);
      if (error) throw error;
      setOrders((prev) => prev.filter((x) => x.id !== row.id));
      toast(`Order #${row.id} deleted.`, 'info');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete order', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-3.5 animate-in">
      {/* Native Android PhonePe Business Sound Box Auto-Sync Card */}
      {isNativeAndroid() && (
        <div
          className={`rounded-2xl border p-3.5 shadow-xs space-y-2 ${
            syncStatus.permissionGranted && syncStatus.enabled
              ? 'bg-emerald-50/90 border-emerald-200'
              : 'bg-white border-slate-200'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  syncStatus.permissionGranted && syncStatus.enabled
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-900 text-white'
                }`}
              >
                <BellRing className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-black text-slate-900">PhonePe Business Auto-Sync</div>
                <div className="text-[11px] text-slate-600 leading-snug">
                  {syncStatus.permissionGranted && syncStatus.enabled
                    ? `Active · Auto-marks combo orders PAID (${syncStatus.syncedCount} synced)`
                    : 'Auto-reads PhonePe Business payment alerts & marks orders PAID'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleAutoSync}
              className={`px-3 py-1.5 rounded-xl text-[11px] font-extrabold shrink-0 ${
                syncStatus.permissionGranted && syncStatus.enabled
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-900 text-white'
              }`}
            >
              {!syncStatus.permissionGranted
                ? 'Enable Access'
                : syncStatus.enabled
                ? 'ON'
                : 'Turn ON'}
            </button>
          </div>
          {!syncStatus.permissionGranted && (
            <button
              type="button"
              onClick={openAndroidNotificationAccessSettings}
              className="w-full py-2 rounded-xl bg-slate-100 text-slate-700 text-[11px] font-bold flex items-center justify-center gap-1.5"
            >
              <Settings className="w-3.5 h-3.5" />
              Open Android Notification Access Settings
            </button>
          )}
        </div>
      )}

      {/* Header Toolbar */}
      <div className="bg-white rounded-2xl border border-slate-200/80 px-3.5 py-2.5 flex items-center justify-between gap-2 shadow-xs">
        <div>
          <div className="text-xs font-black text-slate-900">
            {orders.length} Pending Website Order{orders.length === 1 ? '' : 's'}
          </div>
          <div className="text-[10.5px] text-emerald-700 font-bold">● Auto-refreshes every 12s</div>
        </div>
        <button
          type="button"
          onClick={() => loadOrders(false)}
          className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-800 text-xs font-extrabold flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {loading ? (
        <div className="py-12 text-center text-slate-400 text-sm">Loading website orders…</div>
      ) : orders.length === 0 ? (
        <div className="py-12 text-center text-slate-400 text-sm bg-white rounded-2xl border border-slate-200">
          No pending website or combo orders right now.
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((row) => {
            const parsed = parseNote(row.note);
            const cleanMobile = String(row.mobile || '').replace(/\D/g, '');
            const items = Array.isArray(row.items) ? row.items : [];
            const isCombo = row.source === 'website_combo' || Boolean(row.combo_id) || items.some((i) => i.is_combo);
            const payStatus = String(row.payment_status || 'unpaid').toLowerCase();
            const payable = Number(row.payable_amount || row.estimated_total || 0);
            const paid = Number(row.paid_amount || payable || 0);
            const isAutoPaid = String(row.payment_verified_by || '').startsWith('AUTO:');

            return (
              <div
                key={row.id}
                className="bg-white rounded-2xl border border-slate-200/90 p-3.5 shadow-xs space-y-2.5"
              >
                {/* Top Row */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-black text-slate-900 flex items-center gap-1.5 flex-wrap">
                      <span>#{row.id} · {row.customer_name || 'Customer'}</span>
                      {isCombo && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-extrabold">
                          <Gift className="w-3 h-3" /> COMBO
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {new Date(row.created_at).toLocaleString('en-IN')}
                    </div>
                  </div>

                  {/* Payment Status Pill */}
                  <div className="shrink-0">
                    {payStatus === 'paid_verified' ? (
                      <span className="px-2.5 py-1 rounded-full bg-emerald-600 text-white text-[10.5px] font-extrabold">
                        ✅ {isAutoPaid ? 'AUTO PAID' : 'PAID'}
                      </span>
                    ) : payStatus === 'pending_verification' ? (
                      <span className="px-2.5 py-1 rounded-full bg-amber-500 text-white text-[10.5px] font-extrabold">
                        💳 PAID (VERIFY)
                      </span>
                    ) : (
                      <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[10.5px] font-extrabold">
                        {isCombo ? `Awaiting ${moneyExact(payable)}` : 'NEW'}
                      </span>
                    )}
                  </div>
                </div>

                {/* Contact Row */}
                <div className="flex items-center gap-2 flex-wrap">
                  <a
                    href={`tel:+${cleanMobile}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 text-xs font-bold"
                  >
                    <Phone className="w-3.5 h-3.5" /> +{cleanMobile}
                  </a>
                  {cleanMobile && (
                    <a
                      href={`https://wa.me/${cleanMobile}?text=${encodeURIComponent(
                        `Hi ${row.customer_name || ''}, thank you for your order #${row.id} at VAJRA Lights & Electricals!`
                      )}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-bold"
                    >
                      <MessageCircle className="w-3.5 h-3.5" /> WhatsApp
                    </a>
                  )}
                  {parsed.mapsUrl && (
                    <a
                      href={parsed.mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-bold"
                    >
                      <MapPin className="w-3.5 h-3.5" /> Maps
                    </a>
                  )}
                </div>

                {/* Payment Details Box */}
                {(payStatus === 'paid_verified' || payStatus === 'pending_verification') && (
                  <div
                    className={`rounded-xl p-2.5 border text-xs space-y-1.5 ${
                      payStatus === 'paid_verified'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-amber-50 border-amber-200 text-amber-950'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-extrabold">
                        {payStatus === 'paid_verified' ? '✅ Paid & Verified' : '💳 Customer Paid'} · {moneyExact(paid)}
                      </span>
                      {row.payment_method && <span className="text-[11px] font-bold opacity-80">{row.payment_method}</span>}
                    </div>
                    {row.payment_utr && (
                      <div className="text-[11px] font-bold">UTR: {row.payment_utr}</div>
                    )}
                    <div className="flex items-center gap-2 flex-wrap pt-0.5">
                      {row.payment_screenshot_url && (
                        <a
                          href={row.payment_screenshot_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-800 text-[11px] font-bold"
                        >
                          <ExternalLink className="w-3 h-3" /> View Screenshot
                        </a>
                      )}
                      {payStatus === 'pending_verification' && (
                        <button
                          type="button"
                          disabled={busyId === row.id}
                          onClick={() => handleVerifyPayment(row)}
                          className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-extrabold"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Verify Payment
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Delivery Address & Note */}
                {(parsed.address || parsed.note) && (
                  <div className="bg-slate-50 rounded-xl p-2.5 border border-slate-100 text-[11.5px] text-slate-700 space-y-1">
                    {parsed.address && (
                      <div>
                        <span className="font-bold text-slate-900">Address:</span> {parsed.address}
                      </div>
                    )}
                    {parsed.note && (
                      <div>
                        <span className="font-bold text-slate-900">Note:</span> {parsed.note}
                      </div>
                    )}
                  </div>
                )}

                {/* Items List */}
                <div className="border-t border-slate-100 pt-2 space-y-1.5">
                  {items.map((it, i) => (
                    <div key={i} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          {it.image_url && (
                            <img
                              src={it.image_url}
                              alt=""
                              className="w-9 h-9 rounded-lg object-contain border border-slate-200 bg-white shrink-0"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 truncate">
                              {it.is_combo ? '🎁 ' : ''}
                              {it.item_name}
                            </div>
                            <div className="text-[10.5px] text-slate-500">
                              {it.item_code || ''} × {Number(it.quantity || 1)}
                            </div>
                          </div>
                        </div>
                        <span className="font-black text-slate-900 shrink-0">
                          {moneyExact(Number(it.displayed_price || 0) * Number(it.quantity || 1))}
                        </span>
                      </div>
                      {it.is_combo && Array.isArray(it.combo_items) && it.combo_items.length > 0 && (
                        <div className="ml-11 pl-2.5 border-l-2 border-slate-200 space-y-0.5">
                          {it.combo_items.map((ci, j) => (
                            <div key={j} className="text-[11px] text-slate-600">
                              • {ci.item_name} {ci.item_code ? `(${ci.item_code})` : ''} ×{' '}
                              <b>{Number(ci.qty || 1) * Number(it.quantity || 1)}</b>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  <div className="flex items-center justify-between pt-1.5 border-t border-dashed border-slate-200 text-xs font-black text-slate-900">
                    <span>Order Total</span>
                    <span>{moneyExact(row.estimated_total)}</span>
                  </div>
                </div>

                {/* Actions */}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busyId === row.id}
                    onClick={() => onConvert({ kind: 'website_enquiry', id: row.id })}
                    className="h-9 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                  >
                    <ReceiptText className="w-3.5 h-3.5" /> Convert to Sale
                  </button>
                  <button
                    type="button"
                    disabled={busyId === row.id}
                    onClick={() => handleDeleteOrder(row)}
                    className="h-9 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-extrabold flex items-center justify-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
