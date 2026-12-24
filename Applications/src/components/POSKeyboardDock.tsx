import React, { useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CornerDownLeft } from 'lucide-react';
import { playKeySound } from '../lib/keySound';
import {
  attachZeroDropKeyboardListeners,
  microTickThrottled,
  type ZeroDropKeyboardCallbacks,
} from '../lib/keyboardTouch';

export interface POSKeyboardActions {
  onSearchKey: (key: string) => void;
  onNumpadKey: (key: string) => void;
  onNumpadEnter: () => void;
}

interface POSKeyboardDockProps {
  mode: 'search' | 'numpad';
  bottomNavHeight: number;
  goEnabled: boolean;
  enterLabel: string;
  actionsRef: React.RefObject<POSKeyboardActions>;
}

const NUM_ROW = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const QWERTY_ROW1 = ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'];
const QWERTY_ROW2 = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'];
const QWERTY_ROW3 = ['Z', 'X', 'C', 'V', 'B', 'N', 'M'];

/**
 * Memoized, zero-drop Multi-Touch POS Touch Keyboard & Numpad Dock.
 * Uses a single native non-passive `touchstart` listener looping `e.changedTouches`
 * with `touch-action: none` + 16px dead-gap rescue so rapid 2-thumb typing NEVER drops
 * the 2nd or 3rd keystroke on any Android or iOS screen.
 */
export const POSKeyboardDock: React.FC<POSKeyboardDockProps> = React.memo(
  ({ mode, bottomNavHeight, goEnabled, enterLabel, actionsRef }) => {
    const dockRef = useRef<HTMLDivElement | null>(null);
    const repeatTimerRef = useRef<number | null>(null);
    const repeatIntervalRef = useRef<number | null>(null);
    const modeRef = useRef(mode);
    modeRef.current = mode;

    const stopRepeat = useCallback(() => {
      if (repeatTimerRef.current !== null) {
        window.clearTimeout(repeatTimerRef.current);
        repeatTimerRef.current = null;
      }
      if (repeatIntervalRef.current !== null) {
        window.clearInterval(repeatIntervalRef.current);
        repeatIntervalRef.current = null;
      }
    }, []);

    useEffect(() => stopRepeat, [stopRepeat, mode]);

    const kbCallbacksRef = useRef<ZeroDropKeyboardCallbacks>({
      onKey: () => {},
      onBackStart: () => {},
      onBackEnd: () => {},
    });

    kbCallbacksRef.current = {
      onKey: (key: string) => {
        // Dispatch character FIRST (0ms priority) BEFORE sound & throttled haptics!
        if (modeRef.current === 'numpad') {
          if (key === 'ENTER') {
            actionsRef.current.onNumpadEnter();
            playKeySound('enter');
          } else {
            actionsRef.current.onNumpadKey(key);
            playKeySound(key === 'CLEAR' ? 'back' : 'key');
          }
        } else {
          actionsRef.current.onSearchKey(key);
          playKeySound(key === 'ENTER' ? 'enter' : key === 'CLEAR' || key === 'HIDE' ? 'back' : 'key');
        }
        microTickThrottled();
      },
      onBackStart: () => {
        if (modeRef.current === 'numpad') {
          actionsRef.current.onNumpadKey('BACK');
        } else {
          actionsRef.current.onSearchKey('BACK');
        }
        playKeySound('back');
        microTickThrottled();
        stopRepeat();
        repeatTimerRef.current = window.setTimeout(() => {
          repeatIntervalRef.current = window.setInterval(() => {
            if (modeRef.current === 'numpad') {
              actionsRef.current.onNumpadKey('BACK');
            } else {
              actionsRef.current.onSearchKey('BACK');
            }
            playKeySound('back');
          }, 65);
        }, 340);
      },
      onBackEnd: stopRepeat,
    };

    useEffect(() => {
      const el = dockRef.current;
      if (!el) return;
      return attachZeroDropKeyboardListeners(el, kbCallbacksRef);
    }, []);

    return createPortal(
      <div
        ref={dockRef}
        data-pos-dock="true"
        style={{ bottom: `${bottomNavHeight}px` }}
        className={`fixed inset-x-0 lg:left-64 z-40 bg-slate-100 border-t-2 border-slate-300 shadow-[0_-8px_22px_rgba(15,23,42,0.18)] no-print select-none touch-none ${
          bottomNavHeight === 0 ? 'safe-bottom' : ''
        }`}
      >
        <div className="max-w-lg mx-auto px-1 pt-1.5 pb-1.5 select-none touch-none">
          {mode === 'numpad' ? (
            <div className="grid grid-cols-4 gap-1">
              {['1', '2', '3'].map((k) => (
                <button
                  key={k}
                  type="button"
                  data-kb-key={k}
                  className="h-12 rounded-xl bg-white border border-slate-200 text-slate-900 font-black text-lg touch-none"
                >
                  {k}
                </button>
              ))}
              <button
                type="button"
                data-kb-key="BACK"
                className="h-12 rounded-xl bg-slate-200 text-slate-800 font-black text-base touch-none"
              >
                ⌫
              </button>

              {['4', '5', '6'].map((k) => (
                <button
                  key={k}
                  type="button"
                  data-kb-key={k}
                  className="h-12 rounded-xl bg-white border border-slate-200 text-slate-900 font-black text-lg touch-none"
                >
                  {k}
                </button>
              ))}
              <button
                type="button"
                data-kb-key="CLEAR"
                className="h-12 rounded-xl bg-rose-100 text-rose-700 font-extrabold text-xs touch-none"
              >
                CLR
              </button>

              {['7', '8', '9'].map((k) => (
                <button
                  key={k}
                  type="button"
                  data-kb-key={k}
                  className="h-12 rounded-xl bg-white border border-slate-200 text-slate-900 font-black text-lg touch-none"
                >
                  {k}
                </button>
              ))}
              <button
                type="button"
                data-kb-key="ENTER"
                className="row-span-2 rounded-xl bg-emerald-600 text-white font-black text-xs flex flex-col items-center justify-center gap-0.5 touch-none"
              >
                <CornerDownLeft className="w-5 h-5 pointer-events-none" />
                <span className="text-[11px] leading-tight pointer-events-none">ENTER</span>
                <span className="text-[9px] font-bold opacity-90 pointer-events-none">{enterLabel}</span>
              </button>

              <button
                type="button"
                data-kb-key="."
                className="h-12 rounded-xl bg-white border border-slate-200 text-slate-900 font-black text-xl touch-none"
              >
                .
              </button>
              <button
                type="button"
                data-kb-key="0"
                className="col-span-2 h-12 rounded-xl bg-white border border-slate-200 text-slate-900 font-black text-lg touch-none"
              >
                0
              </button>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="grid grid-cols-10 gap-[3px]">
                {NUM_ROW.map((k) => (
                  <button
                    key={k}
                    type="button"
                    data-kb-key={k}
                    className="h-10 rounded-lg bg-white border border-slate-200 text-slate-900 font-black text-sm touch-none"
                  >
                    {k}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-10 gap-[3px]">
                {QWERTY_ROW1.map((k) => (
                  <button
                    key={k}
                    type="button"
                    data-kb-key={k}
                    className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-extrabold text-[15px] touch-none"
                  >
                    {k}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-9 gap-[3px]">
                {QWERTY_ROW2.map((k) => (
                  <button
                    key={k}
                    type="button"
                    data-kb-key={k}
                    className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-extrabold text-[15px] touch-none"
                  >
                    {k}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-10 gap-[3px]">
                <button
                  type="button"
                  data-kb-key="CLEAR"
                  className="h-11 rounded-lg bg-rose-100 text-rose-700 font-black text-[10px] touch-none"
                >
                  CLR
                </button>
                {QWERTY_ROW3.map((k) => (
                  <button
                    key={k}
                    type="button"
                    data-kb-key={k}
                    className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-extrabold text-[15px] touch-none"
                  >
                    {k}
                  </button>
                ))}
                <button
                  type="button"
                  data-kb-key="BACK"
                  className="col-span-2 h-11 rounded-lg bg-slate-200 text-slate-800 font-black text-base touch-none"
                >
                  ⌫
                </button>
              </div>
              <div className="grid grid-cols-10 gap-[3px]">
                <button
                  type="button"
                  data-kb-key="HIDE"
                  className="h-11 rounded-lg bg-slate-200 text-slate-700 font-black text-[9px] touch-none"
                  title="Hide Keyboard"
                >
                  HIDE
                </button>
                <button
                  type="button"
                  data-kb-key="&"
                  className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-black text-sm touch-none"
                >
                  &amp;
                </button>
                <button
                  type="button"
                  data-kb-key="."
                  className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-black text-lg touch-none"
                >
                  .
                </button>
                <button
                  type="button"
                  data-kb-key="/"
                  className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-black text-sm touch-none"
                >
                  /
                </button>
                <button
                  type="button"
                  data-kb-key="SPACE"
                  className="col-span-4 h-11 rounded-lg bg-white border border-slate-200 text-slate-700 font-extrabold text-xs touch-none"
                >
                  SPACE
                </button>
                <button
                  type="button"
                  data-kb-key="ENTER"
                  className={`col-span-2 h-11 rounded-lg font-black text-xs flex items-center justify-center gap-0.5 touch-none ${
                    goEnabled
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-300 text-slate-600'
                  }`}
                >
                  <CornerDownLeft className="w-3.5 h-3.5 pointer-events-none" />
                  <span className="pointer-events-none">GO</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>,
      document.body
    );
  }
);
