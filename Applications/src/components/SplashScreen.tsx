import React from 'react';

interface SplashScreenProps {
  exiting?: boolean;
}

const LETTERS = ['V', 'A', 'J', 'R', 'A'];

// Crisp, GPU-accelerated waterfall light streams (cascading chandelier/water-of-light feel!)
const WATERFALL_STREAMS = [
  { left: '8%', height: '90px', delay: '0s', dur: '0.78s', color: 'from-transparent via-sky-400/75 to-white/90' },
  { left: '16%', height: '65px', delay: '0.12s', dur: '0.72s', color: 'from-transparent via-blue-400/65 to-sky-200/80' },
  { left: '24%', height: '110px', delay: '0.05s', dur: '0.82s', color: 'from-transparent via-amber-300/70 to-white/85' },
  { left: '33%', height: '80px', delay: '0.18s', dur: '0.75s', color: 'from-transparent via-sky-300/70 to-white/90' },
  { left: '42%', height: '125px', delay: '0.02s', dur: '0.76s', color: 'from-transparent via-rose-400/70 to-white/90' },
  { left: '50%', height: '140px', delay: '0.08s', dur: '0.72s', color: 'from-transparent via-sky-400/90 to-white' },
  { left: '58%', height: '115px', delay: '0.04s', dur: '0.8s', color: 'from-transparent via-blue-400/75 to-white/90' },
  { left: '67%', height: '85px', delay: '0.15s', dur: '0.74s', color: 'from-transparent via-amber-300/75 to-white/85' },
  { left: '76%', height: '105px', delay: '0.06s', dur: '0.78s', color: 'from-transparent via-sky-400/70 to-white/90' },
  { left: '84%', height: '70px', delay: '0.2s', dur: '0.7s', color: 'from-transparent via-rose-400/65 to-white/80' },
  { left: '92%', height: '95px', delay: '0.1s', dur: '0.76s', color: 'from-transparent via-sky-300/70 to-white/85' },
];

export const SplashScreen: React.FC<SplashScreenProps> = ({ exiting = false }) => {
  return (
    <div
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden bg-gradient-to-b from-[#04091a] via-[#0a1636] to-[#020617] text-white transition-all duration-250 ease-out ${
        exiting ? 'opacity-0 scale-[1.03] pointer-events-none' : 'opacity-100 scale-100'
      }`}
    >
      {/* Cascading Waterfall-of-Light Curtain */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {WATERFALL_STREAMS.map((s, i) => (
          <span
            key={i}
            style={{
              left: s.left,
              height: s.height,
              animationDelay: s.delay,
              animationDuration: s.dur,
            }}
            className={`absolute -top-36 w-[2px] rounded-full bg-gradient-to-b ${s.color} vajra-waterfall-drop`}
          />
        ))}
      </div>

      {/* Soft Ambient Light Glow */}
      <div className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -translate-y-1/2 w-72 h-72 rounded-full bg-sky-500/20 blur-3xl vajra-halo" />

      {/* Center Stage */}
      <div className="relative z-10 flex flex-col items-center">
        {/* Logo Emblem Swoop-In + Fast Water/Light Ripple */}
        <div className="relative flex items-center justify-center">
          <div className="pointer-events-none absolute w-24 h-24 rounded-full border-2 border-sky-400/85 vajra-shockwave" />
          <div className="pointer-events-none absolute w-24 h-24 rounded-full border border-rose-400/70 vajra-shockwave-2" />

          <div className="relative vajra-logo-flyin">
            <div className="absolute -inset-2.5 rounded-[28px] bg-gradient-to-tr from-blue-500/45 via-sky-400/25 to-rose-500/40 blur-lg" />
            <div className="relative w-22 h-22 rounded-[24px] bg-white/[0.08] border border-white/20 backdrop-blur-xl shadow-[0_14px_40px_rgba(14,165,233,0.3)] flex items-center justify-center p-2.5 overflow-hidden">
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-white/35 to-transparent -skew-x-12 vajra-glass-sheen" />
              <img
                src="./pwa-192x192.png"
                alt="VAJRA"
                className="relative z-10 w-full h-full object-contain drop-shadow-[0_4px_14px_rgba(56,189,248,0.45)]"
              />
            </div>
          </div>
        </div>

        {/* Fast Cascading Letters: V A J R A + ERP */}
        <div className="mt-6 flex items-center justify-center gap-1">
          {LETTERS.map((ch, idx) => (
            <span
              key={idx}
              style={{ animationDelay: `${0.18 + idx * 0.045}s` }}
              className={`inline-block text-3xl font-black tracking-wider leading-none vajra-letter-fly ${
                idx === 0 ? 'vajra-led-v' : 'text-white'
              }`}
            >
              {ch}
            </span>
          ))}
          <span
            style={{ animationDelay: '0.42s' }}
            className="ml-2 px-2 py-0.5 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-300 font-black text-xs tracking-widest vajra-erp-slide"
          >
            ERP
          </span>
        </div>

        {/* Fast Light Divider Line */}
        <div className="mt-2.5 w-40 h-[2px] rounded-full bg-gradient-to-r from-transparent via-sky-400 to-transparent vajra-line-expand" />

        {/* Subtitle */}
        <div
          style={{ animationDelay: '0.48s' }}
          className="mt-2 text-[11px] font-bold tracking-[0.32em] uppercase text-slate-300 vajra-text-rise"
        >
          Lights &amp; Electricals
        </div>
      </div>
    </div>
  );
};
