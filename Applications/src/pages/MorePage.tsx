import React, { useState } from 'react';
import {
  RotateCcw,
  Users,
  BarChart3,
  ShoppingBag,
  Package,
  AlertTriangle,
  KeyRound,
  LogOut,
  ChevronRight,
  UserCheck,
  Shield,
  Sparkles,
  Sun,
  Moon,
  Download,
  FolderOpen,
  ShoppingCart,
  Wallet,
} from 'lucide-react';
import { AppRoute } from '../lib/types';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { sb } from '../lib/supabase';
import { useToast } from '../components/Toast';
import { getInstalledAppVersion, triggerManualUpdateCheck } from '../components/AppUpdateBanner';

interface Props {
  onNavigate: (r: AppRoute) => void;
}

export const MorePage: React.FC<Props> = ({ onNavigate }) => {
  const { profile, hasAccess, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const { toast } = useToast();
  const [showPwdModal, setShowPwdModal] = useState(false);
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);

  const items: {
    id: AppRoute;
    title: string;
    sub: string;
    icon: React.ComponentType<{ className?: string }>;
    color: string;
    perm?: string;
  }[] = [
    {
      id: 'website_orders',
      title: 'Website & Combo Orders',
      sub: 'Online orders, UPI status & PhonePe auto-sync',
      icon: ShoppingCart,
      color: 'bg-emerald-100 text-emerald-700',
    },
    {
      id: 'digital_file',
      title: 'Digital File (ഡിജിറ്റൽ ഫയൽ)',
      sub: 'A4 sheets, custom columns & rate notes',
      icon: FolderOpen,
      color: 'bg-amber-100 text-amber-700',
    },
    {
      id: 'studio',
      title: 'AI Photo Studio',
      sub: 'Smart backgrounds & website publish',
      icon: Sparkles,
      color: 'bg-violet-100 text-violet-700',
      perm: 'crm',
    },
    {
      id: 'returns',
      title: 'Returns & Accept',
      sub: 'Create return & accept pending',
      icon: RotateCcw,
      color: 'bg-rose-100 text-rose-700',
      perm: 'sales',
    },
    {
      id: 'cash',
      title: 'Cash & Approvals',
      sub: 'Payment/receipt entries & approvals',
      icon: Wallet,
      color: 'bg-teal-100 text-teal-700',
      perm: 'paymentreceipt',
    },
    {
      id: 'credit',
      title: 'Credit & Customer Ledger',
      sub: 'Receivables, advances & reminders',
      icon: Users,
      color: 'bg-amber-100 text-amber-700',
      perm: 'sales',
    },
    {
      id: 'crm',
      title: 'CRM & Follow-ups',
      sub: 'Complaints, leads & WhatsApp',
      icon: UserCheck,
      color: 'bg-emerald-100 text-emerald-700',
      perm: 'crm',
    },
    {
      id: 'reports',
      title: 'Sales & Order Reports',
      sub: 'Sales, Packing, Quotations & SO',
      icon: BarChart3,
      color: 'bg-blue-100 text-blue-700',
      perm: 'sales',
    },
    {
      id: 'purchase',
      title: 'Purchases, PO & Returns',
      sub: 'Supplier bills & pending POs',
      icon: ShoppingBag,
      color: 'bg-indigo-100 text-indigo-700',
      perm: 'purchase',
    },
    {
      id: 'stock',
      title: 'Stock & Products',
      sub: 'Live stock balance & ledger',
      icon: Package,
      color: 'bg-cyan-100 text-cyan-700',
      perm: 'sales',
    },
    {
      id: 'damage',
      title: 'Damage Tracker',
      sub: 'Log & resolve damaged items',
      icon: AlertTriangle,
      color: 'bg-orange-100 text-orange-700',
      perm: 'purchase',
    },
  ];

  const visibleItems = items.filter((it) => !it.perm || hasAccess(it.perm));

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPwd.length < 6) {
      toast('Password must be at least 6 characters.', 'error');
      return;
    }
    if (newPwd !== confirmPwd) {
      toast('Passwords do not match.', 'error');
      return;
    }
    setSavingPwd(true);
    const { error } = await sb.auth.updateUser({ password: newPwd });
    setSavingPwd(false);
    if (error) {
      toast(error.message, 'error');
    } else {
      toast('Password updated successfully!', 'success');
      setShowPwdModal(false);
      setNewPwd('');
      setConfirmPwd('');
    }
  };

  return (
    <div className="space-y-4 animate-in">
      {/* Profile Banner */}
      <div className="bg-slate-950 text-white rounded-3xl p-4 flex items-center justify-between gap-3 shadow-md">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-white/10 flex items-center justify-center font-black text-base text-sky-300 shrink-0">
            {(profile?.full_name || 'U').slice(0, 2)}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-extrabold truncate">{profile?.full_name}</div>
            <div className="text-[11px] text-slate-400 flex items-center gap-1">
              <Shield className="w-3 h-3 text-emerald-400" />
              {profile?.role}
            </div>
          </div>
        </div>
        <button
          onClick={() => logout()}
          className="px-3 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-xs font-bold flex items-center gap-1.5"
        >
          <LogOut className="w-3.5 h-3.5" />
          Logout
        </button>
      </div>

      {/* Modules Grid */}
      <div className="bg-white rounded-3xl border border-slate-200/80 divide-y divide-slate-100 overflow-hidden shadow-xs">
        {visibleItems.map((it) => {
          const Icon = it.icon;
          return (
            <button
              key={it.id}
              onClick={() => onNavigate(it.id)}
              className="w-full px-4 py-3.5 flex items-center gap-3.5 hover:bg-slate-50 active:bg-slate-100 transition text-left"
            >
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${it.color}`}>
                <Icon className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-extrabold text-slate-900">{it.title}</div>
                <div className="text-[11px] text-slate-500">{it.sub}</div>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          );
        })}
      </div>

      {/* Appearance & Security */}
      <div className="bg-white rounded-3xl border border-slate-200/80 divide-y divide-slate-100 overflow-hidden shadow-xs">
        <div className="px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              {theme === 'dark' ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
            </div>
            <div>
              <div className="text-sm font-extrabold text-slate-900">Display Theme</div>
              <div className="text-[11px] text-slate-500">Choose Day (White) or Dark Mode</div>
            </div>
          </div>
          <div className="bg-slate-100 p-1 rounded-xl flex gap-1">
            <button
              type="button"
              onClick={() => setTheme('light')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-extrabold flex items-center gap-1 transition ${
                theme === 'light' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              Day
            </button>
            <button
              type="button"
              onClick={() => setTheme('dark')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-extrabold flex items-center gap-1 transition ${
                theme === 'dark' ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-500'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
              Dark
            </button>
          </div>
        </div>
        <button
          onClick={() => setShowPwdModal(true)}
          className="w-full px-4 py-3.5 flex items-center gap-3.5 hover:bg-slate-50 text-left"
        >
          <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div className="flex-1">
            <div className="text-sm font-extrabold text-slate-900">Change Password</div>
            <div className="text-[11px] text-slate-500">Update your login security</div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>
        <button
          type="button"
          onClick={() => triggerManualUpdateCheck()}
          className="w-full px-4 py-3.5 flex items-center gap-3.5 hover:bg-slate-50 text-left"
        >
          <div className="w-10 h-10 rounded-xl bg-sky-100 text-sky-700 flex items-center justify-center shrink-0">
            <Download className="w-5 h-5" />
          </div>
          <div className="flex-1">
            <div className="text-sm font-extrabold text-slate-900">Check for App Update</div>
            <div className="text-[11px] text-slate-500">
              Current: {getInstalledAppVersion().isNativeApk ? `v${getInstalledAppVersion().versionName} (Android APK)` : 'Live Web App'}
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>
      </div>

      {showPwdModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleChangePassword}
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-5 space-y-4 animate-in"
          >
            <h3 className="text-base font-extrabold text-slate-900">Change Password</h3>
            <input
              type="password"
              required
              minLength={6}
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              placeholder="New password (min 6 chars)"
              className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
            />
            <input
              type="password"
              required
              value={confirmPwd}
              onChange={(e) => setConfirmPwd(e.target.value)}
              placeholder="Confirm new password"
              className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowPwdModal(false)}
                className="flex-1 h-11 rounded-xl bg-slate-100 text-slate-700 font-bold text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPwd}
                className="flex-1 h-11 rounded-xl bg-blue-600 text-white font-extrabold text-sm"
              >
                {savingPwd ? 'Updating...' : 'Update Password'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
