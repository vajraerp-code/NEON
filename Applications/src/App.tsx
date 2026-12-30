import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import { AuthProvider, useAuth } from './lib/auth';
import { playKeySound } from './lib/keySound';
import { ThemeProvider } from './lib/theme';
import { ToastProvider } from './components/Toast';
import { LoginScreen } from './components/LoginScreen';
import { AppShell } from './components/AppShell';
import { SplashScreen } from './components/SplashScreen';
import { GlobalPOSKeyboard } from './components/GlobalPOSKeyboard';
import { AppUpdateBanner } from './components/AppUpdateBanner';
import { AppRoute, BillingConversionIntent, BillingEditIntent } from './lib/types';
import { DashboardPage } from './pages/DashboardPage';
import { BillingPage } from './pages/BillingPage';
import { ReturnsPage } from './pages/ReturnsPage';
import { CashPage } from './pages/CashPage';
import { CreditPage } from './pages/CreditPage';
import { CRMPage } from './pages/CRMPage';
import { AIStudioPage } from './pages/AIStudioPage';
import { VoiceAIPage } from './pages/VoiceAIPage';
import { ReportsPage } from './pages/ReportsPage';
import { PurchasePage } from './pages/PurchasePage';
import { StockPage } from './pages/StockPage';
import { GSTReportPage } from './pages/GSTReportPage';
import { DamagePage } from './pages/DamagePage';
import { DigitalFilePage } from './pages/DigitalFilePage';
import { WebsiteOrdersPage } from './pages/WebsiteOrdersPage';
import { MorePage } from './pages/MorePage';
import { startPhonePeNotificationBridge } from './lib/upiNotificationBridge';

const ROUTE_META: Record<AppRoute, { title: string; subtitle: string; perm?: string }> = {
  dashboard: { title: 'VAJRA ERP', subtitle: 'Lights & Electricals' },
  billing: { title: 'Billing', subtitle: 'Sales, Quotation, Order & Packing', perm: 'sales' },
  returns: { title: 'Sales Returns', subtitle: 'Create & accept returns', perm: 'sales' },
  cash: { title: 'Cash & Credit', subtitle: 'Accept payments, receipts & credit', perm: 'paymentreceipt' },
  ai: { title: 'VAJRA AI', subtitle: 'Malayalam Voice AI, Stock & Price Scanner' },
  credit: { title: 'Credit & Ledger', subtitle: 'Canonical balances & reminders', perm: 'sales' },
  crm: { title: 'CRM', subtitle: 'Complaints, leads & follow-ups', perm: 'crm' },
  studio: { title: 'AI Photo Studio', subtitle: 'Smart backgrounds & website publish', perm: 'crm' },
  reports: { title: 'Sales Reports', subtitle: 'Sales, Packing, Quotations & SO', perm: 'sales' },
  purchase: { title: 'Purchases & PO', subtitle: 'Bills, orders & purchase returns', perm: 'purchase' },
  stock: { title: 'Stock Ledger', subtitle: 'Live balance & movements', perm: 'sales' },
  gst: { title: 'GST Reports', subtitle: 'Monthly output, ITC & liability', perm: 'gstreport' },
  damage: { title: 'Damage Log', subtitle: 'Track & resolve damaged stock', perm: 'purchase' },
  digital_file: { title: 'Digital File', subtitle: 'Shop A4 sheets, custom columns & rate notes' },
  website_orders: { title: 'Website Orders', subtitle: 'Online showroom, combo orders & UPI auto-sync' },
  more: { title: 'All Modules', subtitle: 'Reports, CRM, Stock & Settings' },
};

const MainApp: React.FC = () => {
  const { profile, loading, hasAccess } = useAuth();
  const [route, setRoute] = useState<AppRoute>('dashboard');
  const [pendingCount, setPendingCount] = useState(0);
  const [conversionIntent, setConversionIntent] = useState<BillingConversionIntent | null>(null);
  const [editIntent, setEditIntent] = useState<BillingEditIntent | null>(null);
  const [billingDirty, setBillingDirty] = useState(false);
  const [pendingExitTarget, setPendingExitTarget] = useState<AppRoute | 'back' | null>(null);
  const [splashMinDone, setSplashMinDone] = useState(false);
  const [splashExiting, setSplashExiting] = useState(false);
  const [splashHidden, setSplashHidden] = useState(false);

  // Ultra-snappy cascading waterfall & fly-in splash (~0.95s total — zero lag!)
  useEffect(() => {
    const minTimer = window.setTimeout(() => setSplashMinDone(true), 920);
    return () => window.clearTimeout(minTimer);
  }, []);

  useEffect(() => {
    if (!loading && splashMinDone && !splashExiting) {
      setSplashExiting(true);
      const hideTimer = window.setTimeout(() => setSplashHidden(true), 240);
      return () => window.clearTimeout(hideTimer);
    }
  }, [loading, splashMinDone, splashExiting]);

  useEffect(() => {
    if (!profile) return;
    startPhonePeNotificationBridge();
  }, [profile]);

  // Global crisp click sound for all app buttons
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-pos-dock="true"]')) return;
      const btn = target.closest('button') as HTMLButtonElement | null;
      if (!btn || btn.disabled) return;
      playKeySound('tap');
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, []);

  // Guarded navigation: prevents accidental loss of unsaved bill items on Billing screen
  const handleNavigate = useCallback(
    (next: AppRoute) => {
      if (route === 'billing' && next !== 'billing' && billingDirty) {
        setPendingExitTarget(next);
        return;
      }
      setRoute(next);
    },
    [route, billingDirty]
  );

  // Protect browser/PWA Back button & tab close/refresh when Billing has unsaved items
  useEffect(() => {
    if (route !== 'billing' || !billingDirty) return;

    try {
      window.history.pushState({ vajraBillGuard: true }, '');
    } catch {
      // ignore
    }

    const onPopState = () => {
      try {
        window.history.pushState({ vajraBillGuard: true }, '');
      } catch {
        // ignore
      }
      setPendingExitTarget('back');
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };

    window.addEventListener('popstate', onPopState);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [route, billingDirty]);

  // Native Android APK Hardware/Gesture Back Button handler (called from MainActivity.java)
  useEffect(() => {
    const w = window as unknown as { __vajraHandleAndroidBack?: () => string };
    w.__vajraHandleAndroidBack = () => {
      if (!profile) return 'exit';
      if (pendingExitTarget !== null) {
        setPendingExitTarget(null);
        return 'handled';
      }
      if (route === 'billing' && billingDirty) {
        setPendingExitTarget('back');
        return 'handled';
      }
      if (route !== 'dashboard') {
        setRoute('dashboard');
        return 'handled';
      }
      return 'exit';
    };
    return () => {
      delete w.__vajraHandleAndroidBack;
    };
  }, [profile, route, billingDirty, pendingExitTarget]);

  const confirmExitBilling = () => {
    const target = pendingExitTarget;
    setPendingExitTarget(null);
    setBillingDirty(false);
    if (target === 'back' || !target) {
      setRoute('dashboard');
    } else {
      setRoute(target);
    }
  };

  if (loading && !splashHidden) {
    return <SplashScreen exiting={false} />;
  }

  if (!profile) {
    return (
      <>
        <LoginScreen />
        {!splashHidden && <SplashScreen exiting={splashExiting} />}
      </>
    );
  }

  const meta = ROUTE_META[route];
  const allowed = !meta.perm || hasAccess(meta.perm);

  const handleConvert = (intent: BillingConversionIntent) => {
    setEditIntent(null);
    setConversionIntent(intent);
    setRoute('billing');
  };

  const handleEdit = (intent: BillingEditIntent) => {
    setConversionIntent(null);
    setEditIntent(intent);
    setRoute('billing');
  };

  return (
    <>
      <AppShell
        route={route}
        onNavigate={handleNavigate}
        title={meta.title}
        subtitle={meta.subtitle}
        pendingCount={pendingCount}
      >
        {!allowed ? (
          <div className="py-16 text-center space-y-3 bg-white rounded-3xl border border-slate-200 p-6">
            <ShieldAlert className="w-10 h-10 text-rose-500 mx-auto" />
            <h2 className="text-base font-extrabold text-slate-900">Access Restricted</h2>
            <p className="text-xs text-slate-500 max-w-xs mx-auto">
              Your role ({profile.role}) does not have permission for <strong>{meta.title}</strong>. Ask Owner/Admin to enable it.
            </p>
            <button
              onClick={() => handleNavigate('dashboard')}
              className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold"
            >
              Back to Dashboard
            </button>
          </div>
        ) : (
          <>
            {route === 'dashboard' && <DashboardPage onNavigate={handleNavigate} onPendingChange={setPendingCount} />}
            {route === 'billing' && (
              <BillingPage
                conversionIntent={conversionIntent}
                onClearConversion={() => setConversionIntent(null)}
                editIntent={editIntent}
                onClearEdit={() => setEditIntent(null)}
                onDirtyChange={setBillingDirty}
              />
            )}
            {route === 'returns' && <ReturnsPage />}
            {route === 'cash' && <CashPage />}
            {route === 'ai' && <VoiceAIPage onOpenStudio={() => handleNavigate('studio')} />}
            {route === 'credit' && <CreditPage />}
            {route === 'crm' && <CRMPage />}
            {route === 'studio' && <AIStudioPage />}
            {route === 'reports' && <ReportsPage onConvert={handleConvert} onEdit={handleEdit} />}
            {route === 'purchase' && <PurchasePage />}
            {route === 'stock' && <StockPage />}
            {route === 'gst' && <GSTReportPage />}
            {route === 'damage' && <DamagePage />}
            {route === 'digital_file' && <DigitalFilePage />}
            {route === 'website_orders' && <WebsiteOrdersPage onConvert={handleConvert} />}
            {route === 'more' && <MorePage onNavigate={handleNavigate} />}
          </>
        )}
      </AppShell>

      {/* Accidental Billing Exit Confirmation Modal ("Do you want to exit?") */}
      {pendingExitTarget !== null &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[100] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white w-full max-w-sm rounded-3xl border border-slate-200 shadow-2xl p-5 space-y-4 animate-in">
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-6 h-6" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-black text-slate-900">Do you want to exit?</h3>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    നിങ്ങൾ അടിച്ച ബിൽ സേവ് ചെയ്തിട്ടില്ല. ഇപ്പോൾ പുറത്തുപോയാൽ അടിച്ച വിവരങ്ങൾ നഷ്ടപ്പെടും.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setPendingExitTarget(null)}
                  className="h-11 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-sm active:scale-95 transition"
                >
                  No, Stay
                </button>
                <button
                  type="button"
                  onClick={confirmExitBilling}
                  className="h-11 rounded-2xl bg-rose-100 hover:bg-rose-200 text-rose-700 font-extrabold text-sm active:scale-95 transition"
                >
                  Yes, Exit
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {!splashHidden && <SplashScreen exiting={splashExiting} />}
    </>
  );
};

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <MainApp />
          <AppUpdateBanner />
          <GlobalPOSKeyboard />
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
