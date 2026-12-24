import React from 'react';
import { Loader2 } from 'lucide-react';
import { LoadProgress } from '../lib/format';

interface Props {
  label: string;
  progress: LoadProgress;
  compact?: boolean;
}

export const LoadingProgressBar: React.FC<Props> = ({ label, progress, compact = false }) => {
  const pct = Math.min(100, Math.max(0, Math.round(progress.percent || 0)));
  const hasTotal = progress.total !== null && progress.total > 0;

  return (
    <div
      className={`rounded-2xl bg-white border border-blue-200/80 shadow-xs space-y-2 animate-in ${
        compact ? 'p-3' : 'p-4'
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-extrabold text-slate-900 min-w-0">
          <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
          <span className="truncate">{progress.label || label}</span>
        </div>
        <span className="px-2 py-0.5 rounded-full bg-blue-600 text-white font-black text-[11px] shrink-0">
          {pct}%
        </span>
      </div>

      <div className="w-full h-2.5 rounded-full bg-slate-200 overflow-hidden">
        <div
          className="h-full rounded-full bg-gradient-to-r from-blue-600 via-sky-500 to-emerald-500 transition-all duration-300 ease-out"
          style={{ width: `${Math.max(4, pct)}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
        <span>
          {hasTotal
            ? `Loaded ${progress.loaded.toLocaleString('en-IN')} / ${progress.total!.toLocaleString('en-IN')}`
            : progress.loaded > 0
            ? `Loaded ${progress.loaded.toLocaleString('en-IN')} items...`
            : 'Connecting to database...'}
        </span>
        {hasTotal && progress.remaining !== null && progress.remaining > 0 ? (
          <span className="text-blue-600 font-bold">{progress.remaining.toLocaleString('en-IN')} left</span>
        ) : pct === 100 ? (
          <span className="text-emerald-600 font-bold">Done ✓</span>
        ) : null}
      </div>
    </div>
  );
};
