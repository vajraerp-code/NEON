import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Lock, User, ArrowRight, ShieldCheck, Loader2, Sun, Moon } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import {
  getRememberMe,
  getSavedAutoLoginCreds,
  getSavedFullName,
  hydrateSavedCredsFromIDB,
  setRememberMe,
  setSavedAutoLoginCreds,
} from '../lib/supabase';
import { InstallBanner } from './InstallBanner';

export const LoginScreen: React.FC = () => {
  const { login } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const [fullName, setFullName] = useState(() => getSavedFullName() || getSavedAutoLoginCreds()?.fullName || '');
  const [password, setPassword] = useState(() => getSavedAutoLoginCreds()?.password || '');
  const [remember, setRemember] = useState(() => getRememberMe());
  const [showPwd, setShowPwd] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!getRememberMe()) return;
    let alive = true;
    (async () => {
      const saved = getSavedAutoLoginCreds() || (await hydrateSavedCredsFromIDB());
      if (!alive || !saved) return;
      if (saved.fullName) setFullName((prev) => prev || saved.fullName);
      if (saved.password) setPassword((prev) => prev || saved.password);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    const res = await login(fullName, password, remember);
    if (!res.ok) {
      setError(res.error || 'Login failed.');
    }
    setSubmitting(false);
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col relative overflow-hidden">
      {/* Fresh Modern Curved Hero Top Band */}
      <div className="relative bg-gradient-to-br from-blue-700 via-indigo-700 to-slate-900 text-white pt-10 pb-24 px-5 safe-top overflow-hidden">
        {/* Subtle clean architectural rings */}
        <div className="pointer-events-none absolute -top-20 -right-16 w-64 h-64 rounded-full border border-white/15" />
        <div className="pointer-events-none absolute -top-8 -right-4 w-44 h-44 rounded-full bg-sky-400/20 blur-2xl" />
        <div className="pointer-events-none absolute bottom-0 -left-12 w-48 h-48 rounded-full bg-indigo-400/20 blur-2xl" />

        <div className="max-w-md mx-auto relative z-10">
          {/* Top Bar with Theme Toggle */}
          <div className="flex items-center justify-between mb-6">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 backdrop-blur-md text-[11px] font-bold tracking-wide text-blue-50">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-300" />
              VAJRA Cloud ERP
            </span>
            <button
              type="button"
              onClick={toggleTheme}
              className="h-9 px-3 rounded-full bg-white/15 hover:bg-white/25 backdrop-blur-md text-white text-xs font-bold flex items-center gap-1.5 transition"
              aria-label="Toggle Day / Dark Mode"
            >
              {isDark ? <Sun className="w-3.5 h-3.5 text-amber-300" /> : <Moon className="w-3.5 h-3.5" />}
              {isDark ? 'Day' : 'Dark'}
            </button>
          </div>

          {/* Clean Brand Identity */}
          <div className="flex items-center gap-3.5">
            <div className="w-14 h-14 rounded-2xl bg-white shadow-lg shadow-slate-950/20 p-2 flex items-center justify-center shrink-0">
              <img src="./pwa-192x192.png" alt="VAJRA" className="w-full h-full object-contain" />
            </div>
            <div>
              <h1 className="text-2xl font-black tracking-tight leading-none text-white">
                VAJRA <span className="text-sky-300">ERP</span>
              </h1>
              <p className="text-xs font-medium text-blue-100/90 mt-1">
                Lights &amp; Electricals • Smart Mobile Suite
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Elevated Fresh Login Card overlapping Hero */}
      <div className="flex-1 px-4 -mt-14 pb-8 relative z-20 safe-bottom">
        <div className="max-w-md mx-auto space-y-4 animate-in">
          <InstallBanner />

          <div className="bg-white rounded-[28px] border border-slate-200/80 shadow-[0_20px_50px_rgba(15,23,42,0.10)] p-6 sm:p-7 space-y-5">
            <div>
              <h2 className="text-xl font-extrabold text-slate-900 tracking-tight">Sign in</h2>
              <p className="text-xs text-slate-500 mt-1">Enter your approved staff name and password to continue.</p>
            </div>

            <form onSubmit={handleSubmit} autoComplete="on" className="space-y-4">
              {/* Full Name */}
              <div className="space-y-1.5">
                <label htmlFor="vajra-username" className="block text-xs font-bold text-slate-700">Full Name</label>
                <div className="relative">
                  <User className="w-4.5 h-4.5 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="vajra-username"
                    name="username"
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value.toUpperCase())}
                    placeholder="ENTER FULL NAME"
                    autoComplete="username"
                    required
                    className="w-full h-12 pl-11 pr-4 rounded-2xl bg-slate-50 border border-slate-200 text-slate-900 placeholder:text-slate-400 font-bold uppercase focus:bg-white focus:border-blue-600 focus:ring-4 focus:ring-blue-600/10 focus:outline-none transition"
                  />
                </div>
              </div>

              {/* Password */}
              <div className="space-y-1.5">
                <label htmlFor="vajra-password" className="block text-xs font-bold text-slate-700">Password</label>
                <div className="relative">
                  <Lock className="w-4.5 h-4.5 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="vajra-password"
                    name="password"
                    type={showPwd ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    autoComplete="current-password"
                    required
                    className="w-full h-12 pl-11 pr-12 rounded-2xl bg-slate-50 border border-slate-200 text-slate-900 placeholder:text-slate-400 font-semibold focus:bg-white focus:border-blue-600 focus:ring-4 focus:ring-blue-600/10 focus:outline-none transition"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPwd((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-700 rounded-xl"
                    aria-label={showPwd ? 'Hide password' : 'Show password'}
                  >
                    {showPwd ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                  </button>
                </div>
              </div>

              {/* Clean Remember Me Switch */}
              <button
                type="button"
                onClick={() =>
                  setRemember((v) => {
                    const next = !v;
                    setRememberMe(next);
                    if (!next) {
                      setSavedAutoLoginCreds(null);
                    }
                    return next;
                  })
                }
                className="w-full flex items-center justify-between px-4 py-3 rounded-2xl bg-slate-50 border border-slate-200/80 hover:bg-slate-100 transition text-left"
              >
                <div className="flex items-center gap-2.5">
                  <ShieldCheck className={`w-4.5 h-4.5 ${remember ? 'text-emerald-600' : 'text-slate-400'}`} />
                  <div>
                    <div className="text-xs font-extrabold text-slate-900">Keep me signed in</div>
                    <div className="text-[11px] text-slate-500">Skip login next time you open the app</div>
                  </div>
                </div>
                <div
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                    remember ? 'bg-blue-600' : 'bg-slate-300'
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                      remember ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </div>
              </button>

              {error && (
                <div className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-2.5 text-xs font-bold text-rose-700 text-center">
                  {error}
                </div>
              )}

              {/* Fresh Primary CTA */}
              <button
                type="submit"
                disabled={submitting}
                className="w-full h-13 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:brightness-105 active:scale-[0.98] text-white font-extrabold text-sm shadow-lg shadow-blue-600/25 flex items-center justify-center gap-2 transition disabled:opacity-60"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4.5 h-4.5 animate-spin" />
                    Signing in...
                  </>
                ) : (
                  <>
                    <span>Continue to Dashboard</span>
                    <ArrowRight className="w-4.5 h-4.5" />
                  </>
                )}
              </button>
            </form>
          </div>

          <p className="text-[11px] text-center text-slate-400 font-medium">
            VAJRA Lights &amp; Electricals • Billing, Cash, Credit, CRM &amp; AI Studio
          </p>
        </div>
      </div>
    </div>
  );
};
