import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CornerDownLeft, Keyboard } from 'lucide-react';
import { playKeySound } from '../lib/keySound';
import {
  attachZeroDropKeyboardListeners,
  microTickThrottled,
  type ZeroDropKeyboardCallbacks,
} from '../lib/keyboardTouch';

const NUM_ROW = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const ROW1 = ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'];
const ROW2 = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'];
const ROW3 = ['Z', 'X', 'C', 'V', 'B', 'N', 'M'];

type EditableEl = HTMLInputElement | HTMLTextAreaElement;

function isEditableInput(el: EventTarget | null): el is EditableEl {
  if (!(el instanceof HTMLElement)) return false;
  if (el.closest('[data-pos-dock="true"]')) return false;
  if (el.closest('[data-billing-custom-kb="true"]')) return false;
  if (el.hasAttribute('readonly') || el.hasAttribute('disabled')) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return ['text', 'search', 'email', 'password', 'number', 'tel', 'url'].includes(type);
  }
  return false;
}

function isNumericInput(el: EditableEl): boolean {
  if (el.tagName === 'TEXTAREA') return false;
  const input = el as HTMLInputElement;
  const type = (input.type || 'text').toLowerCase();
  if (type === 'number' || type === 'tel') return true;
  const origMode = (input.dataset.origInputmode || '').toLowerCase();
  return origMode === 'decimal' || origMode === 'numeric' || origMode === 'tel';
}

function setNativeReactValue(el: EditableEl, nextValue: string) {
  const proto =
    el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) {
    desc.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Global App-Wide Built-in Touch Keyboard (Login, Billing native fields, Cash, Returns, CRM, Reports, More, etc.)
 * Powered by the exact same Zero-Drop Multi-Touch Engine (`touchstart` `e.changedTouches` + `touch-action: none`
 * + 16px dead-gap rescue) and a synchronous rapid-typing mirror so fast 2-thumb typing NEVER drops characters!
 */
export const GlobalPOSKeyboard: React.FC = () => {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const activeElRef = useRef<EditableEl | null>(null);
  // Synchronous shadow mirror prevents React render-batch race & `type="number"` trailing-dot wipes during rapid typing
  const mirrorRef = useRef<{ el: EditableEl | null; val: string; caret: number; ts: number }>({
    el: null,
    val: '',
    caret: 0,
    ts: 0,
  });

  const [visible, setVisible] = useState(false);
  const [mode, setMode] = useState<'qwerty' | 'numpad'>('qwerty');
  const [upper, setUpper] = useState(true);
  const [sysKbActive, setSysKbActive] = useState(false);

  const upperRef = useRef(upper);
  upperRef.current = upper;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const sysKbActiveRef = useRef(sysKbActive);
  sysKbActiveRef.current = sysKbActive;

  const repeatTimerRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);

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

  useEffect(() => stopRepeat, [stopRepeat, visible, mode]);

  // Add bottom spacer padding on body while keyboard is open so bottom-most inputs remain scrollable above it
  useEffect(() => {
    if (visible) {
      document.body.style.paddingBottom = '260px';
    } else {
      document.body.style.paddingBottom = '';
    }
    return () => {
      document.body.style.paddingBottom = '';
    };
  }, [visible]);

  const hideKeyboard = useCallback(() => {
    stopRepeat();
    const el = activeElRef.current;
    activeElRef.current = null;
    mirrorRef.current = { el: null, val: '', caret: 0, ts: 0 };
    setVisible(false);
    setSysKbActive(false);
    if (el) {
      try {
        el.blur();
      } catch {
        // ignore
      }
    }
  }, [stopRepeat]);

  const readLiveValueAndSelection = (el: EditableEl) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const m = mirrorRef.current;
    const type = el.tagName === 'INPUT' ? ((el as HTMLInputElement).type || 'text').toLowerCase() : 'textarea';

    // Within a 250ms rapid typing burst on the same input, trust our synchronous mirror if DOM hasn't caught up
    // (or if `type="number"` reports "" for an intermediate trailing decimal like "12.")
    if (m.el === el && now - m.ts < 250) {
      if (type === 'number' && (el.value === '' && m.val.endsWith('.'))) {
        return { current: m.val, start: m.val.length, end: m.val.length, type };
      }
      if (el.value !== m.val && now - m.ts < 90) {
        return { current: m.val, start: m.caret, end: m.caret, type };
      }
    }

    const current = el.value || '';
    if (type === 'number') {
      return { current, start: current.length, end: current.length, type };
    }
    let start = current.length;
    let end = current.length;
    try {
      if (typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
        start = el.selectionStart;
        end = el.selectionEnd;
      }
    } catch {
      // ignore
    }
    return { current, start, end, type };
  };

  const insertCharAtCursor = useCallback((el: EditableEl, char: string) => {
    const { current, start, end, type } = readLiveValueAndSelection(el);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if (type === 'number') {
      if (char === '.' && current.includes('.')) return;
      const next = current + char;
      mirrorRef.current = { el, val: next, caret: next.length, ts: now };
      setNativeReactValue(el, next);
      return;
    }

    const next = current.slice(0, start) + char + current.slice(end);
    const pos = start + char.length;
    mirrorRef.current = { el, val: next, caret: pos, ts: now };
    setNativeReactValue(el, next);
    try {
      el.setSelectionRange(pos, pos);
      if (pos === next.length) {
        el.scrollLeft = el.scrollWidth;
      }
    } catch {
      // ignore
    }
  }, []);

  const backspaceAtCursor = useCallback((el: EditableEl) => {
    const { current, start, end, type } = readLiveValueAndSelection(el);
    if (!current) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if (type === 'number') {
      const next = current.slice(0, -1);
      mirrorRef.current = { el, val: next, caret: next.length, ts: now };
      setNativeReactValue(el, next);
      return;
    }

    if (start !== end) {
      const next = current.slice(0, start) + current.slice(end);
      mirrorRef.current = { el, val: next, caret: start, ts: now };
      setNativeReactValue(el, next);
      try {
        el.setSelectionRange(start, start);
      } catch {
        // ignore
      }
    } else if (start > 0) {
      const next = current.slice(0, start - 1) + current.slice(end);
      const pos = start - 1;
      mirrorRef.current = { el, val: next, caret: pos, ts: now };
      setNativeReactValue(el, next);
      try {
        el.setSelectionRange(pos, pos);
      } catch {
        // ignore
      }
    }
  }, []);

  useEffect(() => {
    // On pointerdown BEFORE focus fires, set inputMode="none" so Android/iOS OS keyboard NEVER flashes open!
    const onPointerDownCapture = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-pos-dock="true"]')) return;

      if (isEditableInput(target)) {
        if (!target.dataset.origInputmode) {
          target.dataset.origInputmode = target.getAttribute('inputmode') || 'text';
        }
        if (!sysKbActiveRef.current) {
          target.setAttribute('inputmode', 'none');
        }
      } else if (visibleRef.current) {
        const isButton = Boolean(target.closest('button, a, select, label'));
        if (!isButton) {
          hideKeyboard();
        }
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!isEditableInput(target)) {
        return;
      }
      if (!target.dataset.origInputmode) {
        target.dataset.origInputmode = target.getAttribute('inputmode') || 'text';
      }
      if (sysKbActiveRef.current && activeElRef.current === target) {
        return;
      }
      setSysKbActive(false);
      target.setAttribute('inputmode', 'none');
      activeElRef.current = target;
      mirrorRef.current = { el: null, val: '', caret: 0, ts: 0 };

      const numeric = isNumericInput(target);
      setMode(numeric ? 'numpad' : 'qwerty');

      const inputType = target.tagName === 'INPUT' ? ((target as HTMLInputElement).type || 'text').toLowerCase() : 'text';
      const isPwdOrEmail =
        inputType === 'password' ||
        inputType === 'email' ||
        (target.getAttribute('autocomplete') || '').includes('password');
      setUpper(!isPwdOrEmail);
      setVisible(true);

      window.setTimeout(() => {
        try {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch {
          // ignore
        }
      }, 60);
    };

    const onFocusOut = () => {
      window.setTimeout(() => {
        const cur = document.activeElement;
        if (!cur || (!isEditableInput(cur) && !cur.closest?.('[data-pos-dock="true"]'))) {
          activeElRef.current = null;
          mirrorRef.current = { el: null, val: '', caret: 0, ts: 0 };
          setVisible(false);
          setSysKbActive(false);
        }
      }, 80);
    };

    document.addEventListener('pointerdown', onPointerDownCapture, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDownCapture, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
    };
  }, [hideKeyboard]);

  const kbCallbacksRef = useRef<ZeroDropKeyboardCallbacks>({
    onKey: () => {},
    onBackStart: () => {},
    onBackEnd: () => {},
  });

  kbCallbacksRef.current = {
    onKey: (key: string) => {
      const el = activeElRef.current;
      if (!el) return;

      if (key === 'HIDE') {
        hideKeyboard();
        playKeySound('back');
        microTickThrottled();
        return;
      }
      if (key === 'SHIFT') {
        setUpper((u) => !u);
        playKeySound('tap');
        microTickThrottled();
        return;
      }
      if (key === 'SYS') {
        setSysKbActive(true);
        setVisible(false);
        const orig = el.dataset.origInputmode || 'text';
        el.setAttribute('inputmode', orig);
        el.blur();
        window.setTimeout(() => el.focus(), 40);
        playKeySound('tap');
        microTickThrottled();
        return;
      }
      if (key === 'CLEAR') {
        mirrorRef.current = { el, val: '', caret: 0, ts: performance.now() };
        setNativeReactValue(el, '');
        playKeySound('back');
        microTickThrottled();
        return;
      }
      if (key === 'SPACE') {
        insertCharAtCursor(el, ' ');
        playKeySound('key');
        microTickThrottled();
        return;
      }
      if (key === 'ENTER') {
        playKeySound('enter');
        microTickThrottled();
        if (el.tagName === 'TEXTAREA') {
          insertCharAtCursor(el, '\n');
          return;
        }
        const form = el.closest('form');
        if (form) {
          const inputs = Array.from(form.querySelectorAll('input, textarea')).filter(
            (node) => isEditableInput(node) && (node as HTMLElement).offsetParent !== null
          ) as EditableEl[];
          const idx = inputs.indexOf(el);
          if (idx >= 0 && idx < inputs.length - 1) {
            const nextEl = inputs[idx + 1];
            nextEl.focus();
            return;
          }
          hideKeyboard();
          try {
            if (typeof form.requestSubmit === 'function') {
              form.requestSubmit();
            } else {
              form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            }
          } catch {
            // ignore
          }
          return;
        }
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
        hideKeyboard();
        return;
      }

      const char = /^[A-Z]$/.test(key) ? (upperRef.current ? key : key.toLowerCase()) : key;
      insertCharAtCursor(el, char);
      playKeySound('key');
      microTickThrottled();
    },
    onBackStart: () => {
      const el = activeElRef.current;
      if (!el) return;
      backspaceAtCursor(el);
      playKeySound('back');
      microTickThrottled();
      stopRepeat();
      repeatTimerRef.current = window.setTimeout(() => {
        repeatIntervalRef.current = window.setInterval(() => {
          if (activeElRef.current) backspaceAtCursor(activeElRef.current);
        }, 55);
      }, 340);
    },
    onBackEnd: stopRepeat,
  };

  useEffect(() => {
    if (!visible) return;
    const el = dockRef.current;
    if (!el) return;
    return attachZeroDropKeyboardListeners(el, kbCallbacksRef);
  }, [visible]);

  if (!visible || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={dockRef}
      data-pos-dock="true"
      className="fixed inset-x-0 bottom-0 z-60 bg-slate-100 border-t-2 border-slate-300 shadow-[0_-10px_28px_rgba(15,23,42,0.25)] safe-bottom select-none touch-none"
    >
      <div className="max-w-lg mx-auto px-1 pt-1.5 pb-1.5 select-none touch-none">
        {mode === 'numpad' ? (
          <div className="grid grid-cols-4 gap-1.5 px-0.5">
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
              <span className="text-[11px] leading-tight pointer-events-none">DONE</span>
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
              className="h-12 rounded-xl bg-white border border-slate-200 text-slate-900 font-black text-lg touch-none"
            >
              0
            </button>
            <button
              type="button"
              data-kb-key="HIDE"
              className="h-12 rounded-xl bg-slate-200 text-slate-700 font-extrabold text-xs touch-none"
            >
              HIDE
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
              {ROW1.map((k) => (
                <button
                  key={k}
                  type="button"
                  data-kb-key={k}
                  className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-extrabold text-[15px] touch-none"
                >
                  {upper ? k : k.toLowerCase()}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-9 gap-[3px]">
              {ROW2.map((k) => (
                <button
                  key={k}
                  type="button"
                  data-kb-key={k}
                  className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-extrabold text-[15px] touch-none"
                >
                  {upper ? k : k.toLowerCase()}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-10 gap-[3px]">
              <button
                type="button"
                data-kb-key="SHIFT"
                className={`h-11 rounded-lg font-black text-xs touch-none ${
                  upper ? 'bg-blue-600 text-white' : 'bg-slate-200 text-slate-800'
                }`}
                title="Toggle Uppercase / Lowercase"
              >
                {upper ? 'ABC' : 'abc'}
              </button>
              {ROW3.map((k) => (
                <button
                  key={k}
                  type="button"
                  data-kb-key={k}
                  className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-extrabold text-[15px] touch-none"
                >
                  {upper ? k : k.toLowerCase()}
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
                data-kb-key="@"
                className="h-11 rounded-lg bg-white border border-slate-200 text-slate-900 font-black text-sm touch-none"
              >
                @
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
                data-kb-key="SPACE"
                className="col-span-3 h-11 rounded-lg bg-white border border-slate-200 text-slate-700 font-extrabold text-xs touch-none"
              >
                SPACE
              </button>
              <button
                type="button"
                data-kb-key="CLEAR"
                className="h-11 rounded-lg bg-rose-100 text-rose-700 font-black text-[9px] touch-none"
              >
                CLR
              </button>
              <button
                type="button"
                data-kb-key="SYS"
                className="h-11 rounded-lg bg-slate-200 text-slate-700 font-black text-[9px] flex items-center justify-center touch-none"
                title="Switch to Phone Keyboard"
              >
                <Keyboard className="w-3.5 h-3.5 pointer-events-none" />
              </button>
              <button
                type="button"
                data-kb-key="ENTER"
                className="col-span-2 h-11 rounded-lg bg-emerald-600 text-white font-black text-xs flex items-center justify-center gap-0.5 touch-none"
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
};
