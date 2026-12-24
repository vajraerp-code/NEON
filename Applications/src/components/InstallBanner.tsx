import React, { useEffect, useState } from 'react';
import { Download, Share, X, Smartphone } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const InstallBanner: React.FC = () => {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [showAndroidApk, setShowAndroidApk] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem('vajra_install_dismissed') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const isCapacitorNative =
      window.location.protocol === 'capacitor:' ||
      (window.location.hostname === 'localhost' && !window.location.port) ||
      Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
    const isStandalone =
      isCapacitorNative ||
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    if (isStandalone) return;

    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handler);

    const ua = navigator.userAgent.toLowerCase();
    const isIOS = /iphone|ipad|ipod/.test(ua) && !/crios|fxios/.test(ua);
    const isAndroid = /android/.test(ua);
    if (isIOS) {
      setShowIosGuide(true);
    } else if (isAndroid) {
      setShowAndroidApk(true);
    }

    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  if (dismissed || (!deferredPrompt && !showIosGuide && !showAndroidApk)) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem('vajra_install_dismissed', '1');
    } catch {
      // ignore
    }
  };

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    setDeferredPrompt(null);
  };

  return (
    <div className="mb-4 rounded-2xl bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 text-white p-3.5 shadow-lg border border-blue-500/20 flex items-center gap-3 animate-in no-print">
      <div className="w-10 h-10 rounded-xl bg-blue-500/20 border border-blue-400/30 flex items-center justify-center shrink-0">
        <Smartphone className="w-5 h-5 text-sky-300" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-bold leading-tight">Install VAJRA App</div>
        {showIosGuide ? (
          <div className="text-xs text-slate-300 mt-0.5 flex items-center gap-1 flex-wrap">
            Tap <Share className="w-3.5 h-3.5 inline text-sky-300" /> then <strong className="text-white">Add to Home Screen</strong>
          </div>
        ) : (
          <div className="text-xs text-slate-300 mt-0.5">Install Web App or download Android APK directly.</div>
        )}
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {!showIosGuide && (
          <a
            href="./VAJRA-ERP.apk"
            download="VAJRA-ERP.apk"
            className="px-3 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-xs flex items-center gap-1 transition active:scale-95"
          >
            <Download className="w-3.5 h-3.5" />
            APK
          </a>
        )}
        {deferredPrompt && (
          <button
            onClick={handleInstall}
            className="px-3 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold text-xs flex items-center gap-1 transition active:scale-95"
          >
            <Download className="w-3.5 h-3.5" />
            App
          </button>
        )}
      </div>
      <button onClick={dismiss} className="p-1.5 text-slate-400 hover:text-white shrink-0" aria-label="Dismiss">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
};
