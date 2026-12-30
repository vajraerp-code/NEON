import { Capacitor, registerPlugin } from '@capacitor/core';
import { sb } from './supabase';

export interface UpiNotificationPayload {
  id: string;
  appPackage: string;
  appName: string;
  title: string;
  body: string;
  amount: number;
  utr?: string;
  timestamp: number;
}

interface UpiNotificationNativePlugin {
  getStatus(): Promise<{
    supported: boolean;
    permissionGranted: boolean;
    enabled: boolean;
    pendingCount: number;
    syncedCount: number;
  }>;
  setEnabled(opts: { enabled: boolean }): Promise<{ enabled: boolean }>;
  openNotificationSettings(): Promise<void>;
  saveSyncConfig(opts: { accessToken: string; restUrl: string }): Promise<void>;
  drainPending(): Promise<{ items: UpiNotificationPayload[] }>;
  addListener(
    eventName: 'upiNotificationReceived',
    listenerFunc: (payload: UpiNotificationPayload) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const UpiNotificationNative = registerPlugin<UpiNotificationNativePlugin>('UpiNotification');

const NEON_REST_URL = 'https://ep-wandering-shape-b3m1t5am.apirest.c-4.ap-southeast-1.aws.neon.tech/neondb/rest/v1';

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function getPhonePeSyncStatus() {
  if (!isNativeAndroid()) {
    return { supported: false, permissionGranted: false, enabled: false, pendingCount: 0, syncedCount: 0 };
  }
  try {
    return await UpiNotificationNative.getStatus();
  } catch {
    return { supported: false, permissionGranted: false, enabled: false, pendingCount: 0, syncedCount: 0 };
  }
}

export async function setPhonePeSyncEnabled(enabled: boolean) {
  if (!isNativeAndroid()) return false;
  try {
    const res = await UpiNotificationNative.setEnabled({ enabled });
    if (enabled) await pushNeonTokenToNativeSync();
    return Boolean(res.enabled);
  } catch {
    return false;
  }
}

export async function openAndroidNotificationAccessSettings() {
  if (!isNativeAndroid()) return;
  try {
    await UpiNotificationNative.openNotificationSettings();
  } catch {
    // ignore
  }
}

export async function pushNeonTokenToNativeSync() {
  if (!isNativeAndroid()) return;
  try {
    const { data } = await sb.auth.getSession();
    const token = data?.session?.access_token || '';
    if (token) {
      await UpiNotificationNative.saveSyncConfig({
        accessToken: token,
        restUrl: NEON_REST_URL,
      });
    }
  } catch {
    // ignore
  }
}

export async function syncUpiNotificationPayload(item: UpiNotificationPayload) {
  try {
    const { data, error } = await sb.rpc('record_shop_upi_notification', {
      p_app_package: item.appPackage || '',
      p_app_name: item.appName || 'PhonePe Business',
      p_title: item.title || '',
      p_body: item.body || '',
      p_amount: Number(item.amount || 0) || null,
      p_utr: item.utr || null,
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, matched: Boolean(row?.matched), enquiryId: row?.enquiry_id || null, amount: row?.parsed_amount || item.amount };
  } catch (err) {
    console.warn('syncUpiNotificationPayload failed:', err);
    return { ok: false, matched: false, enquiryId: null, amount: item.amount };
  }
}

export async function flushPendingNativeUpiNotifications() {
  if (!isNativeAndroid()) return 0;
  try {
    await pushNeonTokenToNativeSync();
    const res = await UpiNotificationNative.drainPending();
    const items = Array.isArray(res?.items) ? res.items : [];
    let synced = 0;
    for (const item of items) {
      const r = await syncUpiNotificationPayload(item);
      if (r.ok) synced++;
    }
    return synced;
  } catch {
    return 0;
  }
}

let bridgeStarted = false;

export function startPhonePeNotificationBridge(onMatched?: (info: { enquiryId: number | null; amount: number }) => void) {
  if (!isNativeAndroid() || bridgeStarted) return;
  bridgeStarted = true;

  pushNeonTokenToNativeSync();
  flushPendingNativeUpiNotifications();

  // Keep native cached token fresh when returning to foreground
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      pushNeonTokenToNativeSync();
      flushPendingNativeUpiNotifications();
    }
  });

  UpiNotificationNative.addListener('upiNotificationReceived', async (payload) => {
    const res = await syncUpiNotificationPayload(payload);
    if (res.ok && res.matched && onMatched) {
      onMatched({ enquiryId: res.enquiryId, amount: res.amount });
    }
  }).catch(() => {});
}
