import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';

const VERSION_JSON_URL = 'https://vajraerp-code.github.io/NEON/app/version.json';
const FALLBACK_APK_URL = 'https://vajraerp-code.github.io/NEON/app/VAJRA-Neon-ERP.apk';

interface RemoteVersionInfo {
  versionCode: number;
  versionName: string;
  apkUrl: string;
  notes?: string;
}

interface NativeUpdaterBridge {
  getAppVersionCode?: () => number;
  getAppVersionName?: () => string;
  downloadAndInstallApk?: (url: string) => void;
}

function getUpdaterBridge(): NativeUpdaterBridge | null {
  try {
    const w = window as unknown as { VajraAndroid?: NativeUpdaterBridge };
    if (w?.VajraAndroid && typeof w.VajraAndroid.getAppVersionCode === 'function') {
      return w.VajraAndroid;
    }
  } catch {
    // ignore
  }
  return null;
}

export function getInstalledAppVersion(): { isNativeApk: boolean; versionCode: number; versionName: string } {
  const bridge = getUpdaterBridge();
  if (!bridge) {
    return { isNativeApk: false, versionCode: 0, versionName: 'Web App' };
  }
  try {
    return {
      isNativeApk: true,
      versionCode: Number(bridge.getAppVersionCode?.() || 0),
      versionName: String(bridge.getAppVersionName?.() || '6.3'),
    };
  } catch {
    return { isNativeApk: false, versionCode: 0, versionName: 'Web App' };
  }
}

type ManualCheckListener = (silent?: boolean) => void;
const manualListeners = new Set<ManualCheckListener>();

export function triggerManualUpdateCheck(): void {
  manualListeners.forEach((fn) => fn(false));
}

export const AppUpdateBanner: React.FC = () => {
  const [updateInfo, setUpdateInfo] = useState<RemoteVersionInfo | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [infoNotice, setInfoNotice] = useState('');

  const checkForUpdate = useCallback(async (silent = true) => {
    const installed = getInstalledAppVersion();
    // Only prompt APK download on native Android APK (Web App / iOS PWA updates automatically via Service Worker!)
    if (!installed.isNativeApk) {
      if (!silent) {
        setInfoNotice('Web App updates automatically whenever you reopen it.');
        window.setTimeout(() => setInfoNotice(''), 3500);
      }
      return;
    }

    try {
      const res = await fetch(`${VERSION_JSON_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Could not check version');
      const remote = (await res.json()) as RemoteVersionInfo;
      if (remote && Number(remote.versionCode) > installed.versionCode) {
        setUpdateInfo({
          versionCode: Number(remote.versionCode),
          versionName: String(remote.versionName || 'New'),
          apkUrl: remote.apkUrl || FALLBACK_APK_URL,
          notes: remote.notes || 'New features and improvements are ready.',
        });
        setDismissed(false);
      } else if (!silent) {
        setInfoNotice(`You are already on the latest version (v${installed.versionName}).`);
        window.setTimeout(() => setInfoNotice(''), 3500);
      }
    } catch {
      if (!silent) {
        setInfoNotice('Could not reach update server. Check internet and try again.');
        window.setTimeout(() => setInfoNotice(''), 3500);
      }
    }
  }, []);

  useEffect(() => {
    manualListeners.add(checkForUpdate);

    // Expose native Android download progress callback
    const w = window as unknown as {
      __vajraUpdateProgress?: (pct: number, state: string, msg: string) => void;
    };
    w.__vajraUpdateProgress = (pct: number, state: string, msg: string) => {
      setProgress(Number(pct) || 0);
      setStatusText(msg || '');
      if (state === 'downloading') {
        setDownloading(true);
      } else if (state === 'installing') {
        setDownloading(false);
      } else if (state === 'error' || state === 'permission') {
        setDownloading(false);
      }
    };

    // Silent check on app launch (free static GitHub Pages check — does NOT touch Neon!)
    let lastCheckedAt = Date.now();
    const initTimer = window.setTimeout(() => {
      checkForUpdate(true);
    }, 2000);

    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheckedAt > 30 * 60 * 1000) {
        lastCheckedAt = Date.now();
        checkForUpdate(true);
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      manualListeners.delete(checkForUpdate);
      window.clearTimeout(initTimer);
      document.removeEventListener('visibilitychange', onVisible);
      delete w.__vajraUpdateProgress;
    };
  }, [checkForUpdate]);

  const startDownload = () => {
    if (!updateInfo || downloading) return;
    const bridge = getUpdaterBridge();
    const url = `${updateInfo.apkUrl}${updateInfo.apkUrl.includes('?') ? '&' : '?'}v=${updateInfo.versionCode}`;
    if (bridge?.downloadAndInstallApk) {
      setDownloading(true);
      setProgress(2);
      setStatusText('Starting download...');
      bridge.downloadAndInstallApk(url);
    } else {
      window.open(url, '_blank');
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <>
      {infoNotice && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[140] px-4 py-2.5 rounded-2xl bg-slate-900/95 text-white text-xs font-bold shadow-xl border border-white/15 max-w-[92vw] text-center">
          {infoNotice}
        </div>
      )}

      {updateInfo && !dismissed && (
        <div className="fixed inset-x-3 top-3 z-[135] flex justify-center pointer-events-none safe-top">
          <div className="pointer-events-auto w-full max-w-md rounded-3xl bg-gradient-to-br from-slate-900 via-blue-950 to-indigo-950 text-white border border-sky-400/35 shadow-[0_20px_50px_rgba(2,6,23,0.6)] p-4 space-y-3 animate-in">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-sky-500/20 border border-sky-400/30 text-sky-300 flex items-center justify-center shrink-0">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-black tracking-tight text-white">
                    New Update Available (v{updateInfo.versionName})
                  </div>
                  <div className="text-[11px] text-sky-100/85 mt-0.5 leading-snug">
                    പുതിയ വേർഷൻ വന്നിട്ടുണ്ട് — {updateInfo.notes}
                  </div>
                </div>
              </div>
              {!downloading && (
                <button
                  type="button"
                  onClick={() => setDismissed(true)}
                  className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 shrink-0"
                  aria-label="Close update notice"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {(downloading || statusText) && (
              <div className="space-y-1.5">
                <div className="h-2 rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-200"
                    style={{ width: `${Math.max(4, Math.min(100, progress))}%` }}
                  />
                </div>
                <div className="text-[11px] font-bold text-sky-200 flex items-center gap-1.5">
                  {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                  <span>{statusText || `Downloading... ${progress}%`}</span>
                </div>
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={downloading}
                onClick={startDownload}
                className="flex-1 h-10 rounded-2xl bg-gradient-to-r from-emerald-500 to-sky-500 hover:brightness-110 active:scale-[0.98] text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 shadow-lg disabled:opacity-60 transition"
              >
                {downloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                {downloading ? `Downloading ${progress}%...` : 'Update Now'}
              </button>
              {!downloading && (
                <button
                  type="button"
                  onClick={() => setDismissed(true)}
                  className="h-10 px-4 rounded-2xl bg-white/10 hover:bg-white/20 text-white font-bold text-xs transition"
                >
                  Later
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>,
    document.body
  );
};
