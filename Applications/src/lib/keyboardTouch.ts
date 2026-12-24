/**
 * Pro-grade Zero-Drop Multi-Touch Engine for VAJRA Built-in POS Keyboards.
 *
 * Solves every mobile touchscreen fast-typing drop issue:
 * 1. Native `touchstart` (`passive: false`) looping `e.changedTouches` -> simultaneous 2-thumb / 3-finger
 *    overlapping taps register 100% of keystrokes (browser never cancels finger #2 while finger #1 is down).
 * 2. `e.preventDefault()` + `touch-action: none` -> Android WebView & iOS Safari never hijack rapid thumb
 *    taps as scroll/pan/double-tap-zoom gestures.
 * 3. 16px Dead-Gap Rescue -> fast taps landing on the 3px seam between keys automatically snap to the
 *    exact nearest key instead of silently dropping!
 * 4. Zero-React-render visual press feedback (`data-kb-pressed="true"`) + burst-throttled haptics.
 */

let lastVibrateMs = 0;

export function microTickThrottled() {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (now - lastVibrateMs < 70) return;
  lastVibrateMs = now;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      // Defer 0ms so Android VibratorService IPC NEVER stalls the touch-dispatch frame!
      window.setTimeout(() => {
        try {
          navigator.vibrate(5);
        } catch {
          // ignore
        }
      }, 0);
    }
  } catch {
    // ignore
  }
}

export function flashKeyButton(btn: HTMLElement) {
  btn.setAttribute('data-kb-pressed', 'true');
  const prevTimer = Number(btn.dataset.kbFlashTimer || '0');
  if (prevTimer) window.clearTimeout(prevTimer);
  const tid = window.setTimeout(() => {
    btn.removeAttribute('data-kb-pressed');
    delete btn.dataset.kbFlashTimer;
  }, 90);
  btn.dataset.kbFlashTimer = String(tid);
}

export function findKeyButtonFromPoint(
  dockEl: HTMLElement,
  target: EventTarget | null,
  clientX: number,
  clientY: number
): HTMLElement | null {
  // 1. Direct target hit (fastest path)
  if (target instanceof Element) {
    const direct = target.closest('[data-kb-key]') as HTMLElement | null;
    if (direct && dockEl.contains(direct)) return direct;
  }

  // 2. Exact coordinate hit
  if (typeof document.elementFromPoint === 'function') {
    const atPt = document.elementFromPoint(clientX, clientY);
    const hit = atPt?.closest('[data-kb-key]') as HTMLElement | null;
    if (hit && dockEl.contains(hit)) return hit;
  }

  // 3. Dead-gap rescue: snap fast taps landing in the 3px gap between keys to the closest key (within 16px)
  const buttons = dockEl.querySelectorAll<HTMLElement>('[data-kb-key]');
  let best: HTMLElement | null = null;
  let bestDistSq = 16 * 16;

  for (let i = 0; i < buttons.length; i++) {
    const btn = buttons[i];
    const r = btn.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
    const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = btn;
    }
  }
  return best;
}

export interface ZeroDropKeyboardCallbacks {
  onKey: (key: string) => void;
  onBackStart: () => void;
  onBackEnd: () => void;
}

export function attachZeroDropKeyboardListeners(
  dockEl: HTMLElement,
  callbacksRef: React.RefObject<ZeroDropKeyboardCallbacks>
): () => void {
  let lastTouchMs = 0;
  const activeBackTouchIds = new Set<number>();

  const dispatchButton = (btn: HTMLElement, touchId: number | null) => {
    const key = btn.getAttribute('data-kb-key');
    if (!key) return;
    flashKeyButton(btn);
    if (key === 'BACK') {
      if (touchId !== null) activeBackTouchIds.add(touchId);
      callbacksRef.current?.onBackStart();
    } else {
      callbacksRef.current?.onKey(key);
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    // Prevent browser scroll/pan/zoom/synthetic-mouse so multi-thumb rapid typing NEVER drops a finger!
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    lastTouchMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const changed = e.changedTouches;
    for (let i = 0; i < changed.length; i++) {
      const t = changed[i];
      const btn = findKeyButtonFromPoint(dockEl, t.target, t.clientX, t.clientY);
      if (btn) {
        dispatchButton(btn, t.identifier);
      }
    }
  };

  const onTouchEndOrCancel = (e: TouchEvent) => {
    lastTouchMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (activeBackTouchIds.size === 0) return;
    const changed = e.changedTouches;
    for (let i = 0; i < changed.length; i++) {
      activeBackTouchIds.delete(changed[i].identifier);
    }
    if (activeBackTouchIds.size === 0) {
      callbacksRef.current?.onBackEnd();
    }
  };

  const onMouseDown = (e: MouseEvent) => {
    // Ignore emulated mouse events right after touch
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastTouchMs < 650) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const btn = findKeyButtonFromPoint(dockEl, e.target, e.clientX, e.clientY);
    if (btn) {
      dispatchButton(btn, null);
    }
  };

  const onMouseUpOrLeave = () => {
    callbacksRef.current?.onBackEnd();
  };

  dockEl.addEventListener('touchstart', onTouchStart, { passive: false });
  dockEl.addEventListener('touchend', onTouchEndOrCancel, { passive: true });
  dockEl.addEventListener('touchcancel', onTouchEndOrCancel, { passive: true });
  dockEl.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mouseup', onMouseUpOrLeave);

  return () => {
    dockEl.removeEventListener('touchstart', onTouchStart);
    dockEl.removeEventListener('touchend', onTouchEndOrCancel);
    dockEl.removeEventListener('touchcancel', onTouchEndOrCancel);
    dockEl.removeEventListener('mousedown', onMouseDown);
    window.removeEventListener('mouseup', onMouseUpOrLeave);
    activeBackTouchIds.clear();
  };
}
