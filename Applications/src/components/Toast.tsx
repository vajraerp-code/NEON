import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastContextValue {
  toast: (message: string, kind?: ToastKind) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev.slice(-2), { id, kind, message }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((x) => x.id !== id));
    }, 3600);
  }, []);

  const dismiss = (id: number) => setItems((prev) => prev.filter((x) => x.id !== id));

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] flex flex-col gap-2 w-[min(92vw,420px)] pointer-events-none no-print">
        {items.map((item) => (
          <div
            key={item.id}
            className={`pointer-events-auto animate-in flex items-center gap-3 px-4 py-3 rounded-2xl shadow-xl border text-sm font-medium backdrop-blur-md ${
              item.kind === 'success'
                ? 'bg-emerald-950/95 border-emerald-500/30 text-emerald-50'
                : item.kind === 'error'
                ? 'bg-rose-950/95 border-rose-500/30 text-rose-50'
                : 'bg-slate-900/95 border-slate-700 text-white'
            }`}
          >
            {item.kind === 'success' && <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />}
            {item.kind === 'error' && <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />}
            {item.kind === 'info' && <Info className="w-5 h-5 text-sky-400 shrink-0" />}
            <span className="flex-1 leading-snug">{item.message}</span>
            <button onClick={() => dismiss(item.id)} className="opacity-70 hover:opacity-100 p-1">
              <X className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
