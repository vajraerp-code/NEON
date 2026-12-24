import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, RefreshCw, ChevronRight, X, MessageCircle, Phone } from 'lucide-react';
import { CreditAccount } from '../lib/types';
import { loadCanonicalCreditAccounts } from '../lib/creditEngine';
import { formatINR, formatShortDate, LoadProgress, openWhatsApp } from '../lib/format';
import { useToast } from '../components/Toast';
import { LoadingProgressBar } from '../components/LoadingProgressBar';

export const CreditPage: React.FC = () => {
  const { toast } = useToast();
  const [accounts, setAccounts] = useState<CreditAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<LoadProgress>({
    label: 'Loading Credit Accounts...',
    loaded: 0,
    total: null,
    remaining: null,
    percent: 5,
  });
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'due' | 'high' | 'advance'>('due');
  const [selected, setSelected] = useState<CreditAccount | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setProgress({ label: 'Starting credit calculation...', loaded: 0, total: null, remaining: null, percent: 5 });
    try {
      const data = await loadCanonicalCreditAccounts({
        onlyValidMobile: true,
        onProgress: (p) => setProgress(p),
      });
      setAccounts(data);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load credit accounts', 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  const stats = useMemo(() => {
    let receivable = 0;
    let advance = 0;
    accounts.forEach((a) => {
      if (a.balance > 0) receivable += a.balance;
      else if (a.balance < 0) advance += Math.abs(a.balance);
    });
    return { receivable, advance, net: receivable - advance };
  }, [accounts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((a) => {
      if (filter === 'due' && a.balance <= 0.01) return false;
      if (filter === 'high' && a.balance < 5000) return false;
      if (filter === 'advance' && a.balance >= -0.01) return false;
      if (!q) return true;
      return `${a.name} ${a.mobile} ${a.address}`.toLowerCase().includes(q);
    });
  }, [accounts, search, filter]);

  const sendReminder = (acc: CreditAccount) => {
    const msg = [
      '🏬 *VAJRA LIGHTS & ELECTRICALS*',
      '💳 *Account Balance Update*',
      '',
      `👤 Customer: ${acc.name}`,
      `📱 Mobile: ${acc.mobile}`,
      `💰 Pending Balance: *${formatINR(acc.balance)}*`,
      '',
      'Kindly arrange payment at your earliest convenience. Thank you! 🙏',
    ].join('\n');
    openWhatsApp(acc.mobile, msg);
  };

  return (
    <div className="space-y-3.5 animate-in">
      {/* KPI Summary */}
      <div className="grid grid-cols-3 gap-2">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-3 shadow-xs">
          <div className="text-[10px] font-bold uppercase text-slate-400">Receivable</div>
          <div className="text-sm font-black text-rose-600 mt-0.5">{formatINR(stats.receivable, false)}</div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-3 shadow-xs">
          <div className="text-[10px] font-bold uppercase text-slate-400">Advances</div>
          <div className="text-sm font-black text-emerald-700 mt-0.5">{formatINR(stats.advance, false)}</div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-3 shadow-xs">
          <div className="text-[10px] font-bold uppercase text-slate-400">Net Credit</div>
          <div className="text-sm font-black text-slate-900 mt-0.5">{formatINR(stats.net, false)}</div>
        </div>
      </div>

      {/* Search & Filter */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs space-y-2.5">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer name or mobile..."
              className="w-full h-10 pl-9 pr-3 rounded-xl bg-slate-50 border border-slate-200 text-sm"
            />
          </div>
          <button
            onClick={load}
            disabled={loading}
            className="px-3 h-10 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { id: 'due', label: 'Due > 0' },
              { id: 'high', label: 'High (≥ ₹5k)' },
              { id: 'advance', label: 'Advance' },
              { id: 'all', label: 'All' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap ${
                filter === f.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Accounts List */}
      {loading ? (
        <LoadingProgressBar label="Loading Credit Accounts..." progress={progress} />
      ) : filtered.length === 0 ? (
        <div className="py-12 text-center text-slate-400 text-sm bg-white rounded-2xl border border-slate-200">
          No credit accounts matched.
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((acc) => (
            <button
              key={acc.key}
              onClick={() => setSelected(acc)}
              className="w-full text-left bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs hover:border-blue-300 flex items-center justify-between gap-3 transition active:scale-[0.99]"
            >
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900 truncate">{acc.name}</div>
                <div className="text-[11px] text-slate-500">
                  {acc.mobile} • {acc.bills} bill{acc.bills === 1 ? '' : 's'}
                  {acc.lastDate ? ` • Last: ${formatShortDate(acc.lastDate)}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <div className="text-right">
                  <div
                    className={`text-sm font-black ${
                      acc.balance >= 5000
                        ? 'text-rose-600'
                        : acc.balance > 0
                        ? 'text-amber-600'
                        : 'text-emerald-600'
                    }`}
                  >
                    {formatINR(acc.balance)}
                  </div>
                  <div className="text-[10px] text-slate-400 font-semibold">
                    {acc.balance > 0 ? 'Receivable' : acc.balance < 0 ? 'Advance' : 'Settled'}
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400" />
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Customer Ledger Drawer */}
      {selected && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full sm:max-w-xl max-h-[92vh] rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-in">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 bg-slate-50">
              <div className="min-w-0">
                <h3 className="text-base font-black text-slate-900 truncate">{selected.name}</h3>
                <div className="text-xs text-slate-500 flex items-center gap-2 mt-0.5">
                  <span>{selected.mobile}</span>
                  {selected.address && <span className="truncate">• {selected.address}</span>}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <a
                  href={`tel:${selected.mobile}`}
                  className="p-2 rounded-xl bg-blue-50 text-blue-700 hover:bg-blue-100"
                  title="Call"
                >
                  <Phone className="w-4 h-4" />
                </a>
                {selected.balance > 0 && (
                  <button
                    onClick={() => sendReminder(selected)}
                    className="px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold flex items-center gap-1"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    Remind
                  </button>
                )}
                <button onClick={() => setSelected(null)} className="p-2 rounded-xl hover:bg-slate-200 text-slate-600">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-4 border-b border-slate-100 grid grid-cols-3 gap-2 bg-white">
              <div className="p-2.5 rounded-xl bg-slate-50">
                <div className="text-[10px] font-bold text-slate-400 uppercase">Bills</div>
                <div className="text-xs font-black text-slate-900">{formatINR(selected.billAmount, false)}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50">
                <div className="text-[10px] font-bold text-slate-400 uppercase">Received</div>
                <div className="text-xs font-black text-emerald-700">
                  {formatINR(selected.receipts + selected.advances + selected.returns, false)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-900 text-white">
                <div className="text-[10px] font-bold text-slate-300 uppercase">Balance</div>
                <div className="text-xs font-black">{formatINR(selected.balance, false)}</div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {selected.entries
                .slice()
                .reverse()
                .map((e, i) => (
                  <div
                    key={`${e.ref}-${i}`}
                    className="p-3 rounded-xl border border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 truncate">{e.label}</div>
                      <div className="text-[11px] text-slate-500">
                        {formatShortDate(e.date)} • {e.ref}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className={`font-black ${e.debit > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                        {e.debit > 0 ? `+${formatINR(e.debit)}` : `-${formatINR(e.credit)}`}
                      </div>
                      <div className="text-[10px] text-slate-500">Bal: {formatINR(e.runningBalance || 0, false)}</div>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
