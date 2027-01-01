import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { focusSession, getTerminalApi, holdSessionFit } from "@/hooks/useTerminal";
import { sendSpecialKey } from "@/services/terminalInput";
import { showAndroidKeyboard, hideAndroidKeyboard, setAndroidKeyboardTarget, setSelectionTouchFeed } from "@/services/androidKeyboard";
import { useIsAndroid } from "@/utils/platform";
import { isDoubleTap, type TapPoint } from "./doubleTap";
import { FLING_MIN_V, flingStep, fontSizeFromPinch, linesFromPixelDelta, panArrows, touchCentroidX, touchDistance, twoFingerIntent, type TwoFingerIntent } from "./mobileTerminalGesturesCore";
import { createNativeSelection } from "./nativeSelectionOverlay";
import { readClipboard } from "@/utils/clipboard";
import { MAX_TERMINAL_FONT_SIZE, MIN_TERMINAL_FONT_SIZE, useUIStore } from "@/stores/uiStore";
import { useThemeStore } from "@/stores/themeStore";
import { haptic } from "@/lib/haptics";
import { animate, motionMs, prefersReducedMotion, SESSION_MOTION } from "@/lib/motion";
import { mobileSessions } from "./useMobileSessions";
import { useSessionStore } from "@/stores/sessionStore";
import { VelocityTracker } from "./sheets/sheetDrag";
import MobileLivePill, { TERMINAL_CHIP_STYLE } from "./MobileLivePill";
import { adjacentSessionId, claimSwipeAxis, inEdgeZone, sessionSwipeStep, SWIPE_FOLLOW } from "./sessionSwipeCore";
import { typingBlockedReason } from "./mobileKeys";
import { appToast } from "@/services/appToast";

const LONG_PRESS_MS = 380;
const DOUBLE_TAP = { ms: 300, px: 24 };
const NO_MODS = { ctrl: false, alt: false };

type Phase = "idle" | "pending" | "scrolling" | "swiping" | "native" | "pinching";

/** Terminal sessions in chip order. */
const sessionIds = () => mobileSessions(useSessionStore.getState().sessions).map((s) => s.id);

/** Mobile terminal gestures: drag scrolls, a sideways swipe switches session, long-press selects
 *  natively (Paste on blank), double-tap sends Tab, pinch sets the font size (#159), a two-finger
 *  sideways drag sends Left/Right (#938); single taps reach xterm. */
export default function MobileTerminalGestures({ sessionId, active }: { sessionId: string; active: boolean }) {
  const { t } = useTranslation();
  const isAndroid = useIsAndroid();
  const rootRef = useRef<HTMLDivElement>(null);
  const [hintKey, setHintKey] = useState(0);
  const [paste, setPaste] = useState<{ x: number; y: number } | null>(null);
  const pasteOpen = useRef(false);

  const phase = useRef<Phase>("idle");
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const onText = useRef(false);
  const lastY = useRef(0);
  const carry = useRef(0);
  const panSent = useRef(0);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = useRef(false);
  const lastTap = useRef<TapPoint | null>(null);
  const pinch = useRef<{ dist: number; size: number; x: number; intent: TwoFingerIntent } | null>(null);
  const swipeVelocity = useRef(new VelocityTracker());
  const scrollVelocity = useRef(new VelocityTracker());

  const cellHeight = (): number => {
    const api = getTerminalApi(sessionId);
    const rows = api?.rows();
    const h = api?.screenEl()?.getBoundingClientRect().height;
    return rows && h ? h / rows : 0;
  };

  useEffect(() => {
    if (!active) return;
    const root = rootRef.current;
    const container = root?.parentElement;
    if (!root || !container) return;
    const sel = createNativeSelection(root, () => getTerminalApi(sessionId), (on) => {
      if (isAndroid) setSelectionTouchFeed(on);
      if (!on) holdSessionFit(sessionId, false);
    }, isAndroid);
    const disarmUnlessSelecting = () => {
      sel.disarm();
      if (!sel.isSelecting()) holdSessionFit(sessionId, false);
    };
    const w = window as unknown as { __voltiusSelTouch?: (y: number | null) => void };
    const onFinger = (y: number | null) => sel.finger(y);
    w.__voltiusSelTouch = onFinger;

    const clearLongPress = () => {
      if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
    };

    const showPaste = (x: number, y: number) => {
      const r = rootRef.current?.getBoundingClientRect();
      setPaste({ x: x - (r?.left ?? 0), y: y - (r?.top ?? 0) });
    };

    // Sideways swipe: the terminal follows the finger a little; release switches or settles back.
    const follow = (dx: number) => { container.style.transform = dx ? `translateX(${dx * SWIPE_FOLLOW}px)` : ""; };
    const endSwipe = (dx: number, t: number) => {
      const step = sessionSwipeStep(dx, swipeVelocity.current.velocity(t), container.clientWidth || window.innerWidth);
      const target = adjacentSessionId(sessionIds(), sessionId, step);
      if (target) {
        haptic("tick");
        useSessionStore.getState().setActive(target);
        // MobileSessionLayer slides this session out from where the finger left it; drop the
        // follow offset once it is hidden again.
        setTimeout(() => follow(0), motionMs(SESSION_MOTION.exit.duration) + 50);
        return;
      }
      const from = container.style.transform;
      follow(0);
      if (from && typeof container.animate === "function") {
        animate(container, [{ transform: from }, { transform: "none" }], SESSION_MOTION.snapBack.duration, SESSION_MOTION.snapBack.easing);
      }
    };

    // The alternate buffer has no scrollback: a drag there is a wheel, which the app gets as mouse
    // wheel reports, or (no mouse mode) the wheel handler in useTerminal turns into arrow keys.
    const scrollByTouch = (lines: number, cellH: number, x: number, y: number) => {
      const api = getTerminalApi(sessionId);
      if (!api?.alternateScreen()) { api?.scrollLines(lines); return; }
      const target = api.screenEl();
      for (let i = 0; i < Math.abs(lines); i++) {
        target?.dispatchEvent(new WheelEvent("wheel", {
          deltaY: Math.sign(lines) * cellH, deltaMode: 0, clientX: x, clientY: y, bubbles: true, cancelable: true,
        }));
      }
    };

    let flingFrame = 0;
    const stopFling = () => { cancelAnimationFrame(flingFrame); flingFrame = 0; };
    const startFling = (v0: number, x: number, y: number) => {
      const ch = cellHeight();
      if (Math.abs(v0) < FLING_MIN_V || !ch || prefersReducedMotion()) return;
      let v = v0, carry = 0, last = performance.now();
      const frame = (now: number) => {
        const step = flingStep(v, now - last);
        last = now;
        v = step.v;
        const acc = linesFromPixelDelta(step.dy, ch, carry);
        carry = acc.carry;
        if (acc.lines !== 0) scrollByTouch(-acc.lines, ch, x, y);
        flingFrame = v === 0 ? 0 : requestAnimationFrame(frame);
      };
      flingFrame = requestAnimationFrame(frame);
    };

    const reset = () => {
      phase.current = "idle";
      pinch.current = null;
      start.current = null;
      onText.current = false;
      carry.current = 0;
      panSent.current = 0;
      longPressFired.current = false;
      clearLongPress();
    };

    const onTouchStart = (e: TouchEvent) => {
      stopFling();
      if ((e.target as Element | null)?.closest("[data-mobile-live-pill]")) return;
      if (sel.isSelecting()) { reset(); return; }
      if (pasteOpen.current) {
        if ((e.target as Element | null)?.closest("[data-mobile-term-toolbar]")) return;
        setPaste(null);
      }
      if (e.touches.length === 2) {
        if (phase.current === "swiping") follow(0);
        clearLongPress();
        sel.disarm();
        longPressFired.current = false;
        phase.current = "pinching";
        pinch.current = {
          dist: touchDistance(e.touches[0], e.touches[1]),
          size: useThemeStore.getState().getActiveTheme().terminalFontSize,
          x: touchCentroidX(e.touches[0], e.touches[1]),
          intent: null,
        };
        return;
      }
      if (e.touches.length !== 1) { sel.disarm(); reset(); return; }
      const t = e.touches[0];
      start.current = { x: t.clientX, y: t.clientY, t: e.timeStamp };
      lastY.current = t.clientY;
      carry.current = 0;
      longPressFired.current = false;
      phase.current = "pending";
      sel.arm();
      onText.current = sel.hitsText(t.clientX, t.clientY);
      // Mouse-reporting apps need short taps on the canvas, so arm only once the press is long.
      if (!onText.current || getTerminalApi(sessionId)?.mouseMode()) sel.disarm();
      clearLongPress();
      longPressTimer.current = setTimeout(() => {
        longPressTimer.current = null;
        if (phase.current !== "pending" || !start.current) return;
        longPressFired.current = true;
        haptic("press");
        if (onText.current) {
          phase.current = "native";
          sel.arm();
          if (isAndroid) {
            // The keyboard closing grows the terminal; refitting would slide other text under the finger.
            holdSessionFit(sessionId, true);
            hideAndroidKeyboard(true);
          }
        } else {
          showPaste(start.current.x, start.current.y);
        }
      }, LONG_PRESS_MS);
    };

    const onTouchMove = (e: TouchEvent) => {
      if (phase.current === "native" || sel.isSelecting()) return;
      if (phase.current === "pinching") {
        const p = pinch.current;
        if (!p || e.touches.length < 2) return;
        e.preventDefault();
        const dist = touchDistance(e.touches[0], e.touches[1]);
        const dx = touchCentroidX(e.touches[0], e.touches[1]) - p.x;
        p.intent ??= twoFingerIntent(dist - p.dist, dx);
        if (p.intent === "pan") {
          const want = panArrows(dx, container.clientWidth || window.innerWidth);
          for (; panSent.current < want; panSent.current++) sendSpecialKey(sessionId, "Right", NO_MODS);
          for (; panSent.current > want; panSent.current--) sendSpecialKey(sessionId, "Left", NO_MODS);
        } else if (p.intent === "pinch") {
          const size = fontSizeFromPinch(p.size, p.dist, dist, MIN_TERMINAL_FONT_SIZE, MAX_TERMINAL_FONT_SIZE);
          if (size !== useThemeStore.getState().getActiveTheme().terminalFontSize) {
            useUIStore.getState().setTerminalFontSize(size);
          }
        }
        return;
      }

      const s = start.current;
      const t = e.touches[0];
      if (!s || !t) return;

      if (phase.current === "pending") {
        const axis = claimSwipeAxis(t.clientX - s.x, t.clientY - s.y);
        if (!axis) return;
        clearLongPress();
        sel.disarm();
        // Sideways = session swipe, unless it started in the system back-gesture strips or
        // there is nowhere to go; anything else (diagonals too) scrolls the scrollback.
        if (axis === "x" && sessionIds().length > 1 && !inEdgeZone(s.x, window.innerWidth)) {
          phase.current = "swiping";
          swipeVelocity.current.reset();
        } else {
          phase.current = "scrolling";
          lastY.current = t.clientY;
          scrollVelocity.current.reset();
        }
      }

      if (phase.current === "swiping") {
        e.preventDefault();
        swipeVelocity.current.add(e.timeStamp, t.clientX);
        follow(t.clientX - s.x);
        return;
      }

      if (phase.current === "scrolling") {
        e.preventDefault();
        scrollVelocity.current.add(e.timeStamp, t.clientY);
        const ch = cellHeight();
        if (!ch) return;
        const dy = t.clientY - lastY.current;
        lastY.current = t.clientY;
        const acc = linesFromPixelDelta(dy, ch, carry.current);
        carry.current = acc.carry;
        if (acc.lines !== 0) scrollByTouch(-acc.lines, ch, t.clientX, t.clientY);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      clearLongPress();
      const wasPhase = phase.current;

      if (wasPhase === "native" || sel.isSelecting()) {
        disarmUnlessSelecting();
        reset();
        return;
      }

      if (wasPhase === "pinching") {
        e.preventDefault();
        // The lifted finger must not be read as the start of a tap or a scroll.
        if (e.touches.length === 0) reset();
        return;
      }

      if (wasPhase === "swiping") {
        e.preventDefault();
        const t = e.changedTouches[0];
        const s = start.current;
        if (t && s) swipeVelocity.current.add(e.timeStamp, t.clientX);
        endSwipe(t && s ? t.clientX - s.x : 0, e.timeStamp);
        reset();
        return;
      }

      if (longPressFired.current || wasPhase === "scrolling") {
        e.preventDefault();
        const t = e.changedTouches[0];
        if (wasPhase === "scrolling" && t) startFling(scrollVelocity.current.velocity(e.timeStamp), t.clientX, t.clientY);
        if (longPressFired.current) e.stopPropagation();
        reset();
        return;
      }

      // Drop the overlay before the tap's click is dispatched so it lands on xterm.
      sel.disarm();
      if (wasPhase === "pending") {
        const t = e.changedTouches[0];
        if (t) {
          const now: TapPoint = { t: e.timeStamp, x: t.clientX, y: t.clientY };
          const prev = lastTap.current;
          // A mouse-reporting app gets both taps as a double click; elsewhere a double tap is Tab.
          if (prev && isDoubleTap(prev, now, DOUBLE_TAP) && !getTerminalApi(sessionId)?.mouseMode()) {
            e.preventDefault();
            e.stopPropagation();
            lastTap.current = null; // a triple-tap is not two double-taps
            sendSpecialKey(sessionId, "Tab", NO_MODS);
            setHintKey((k) => k + 1);
            reset();
            return;
          }
          lastTap.current = now;
        }
        // Plain tap: xterm's textarea has inputmode=none on Android, so raise the native
        // keyboard overlay ourselves (idempotent; see services/androidKeyboard.ts). iOS has no
        // overlay: focusing xterm's textarea inside the tap raises the system keyboard.
        const blocked = typingBlockedReason(sessionId);
        if (blocked) appToast("info", blocked);
        else if (isAndroid) showAndroidKeyboard(sessionId);
        else focusSession(sessionId);
      }
      reset();
    };

    const onTouchCancel = () => {
      if (phase.current === "swiping") endSwipe(0, 0);
      disarmUnlessSelecting();
      reset();
    };

    // A WebView long-press fires contextmenu, which the terminal container turns into a paste.
    const onContextMenu = (e: Event) => {
      e.stopPropagation();
      // The Copy menu is asked for at the overlay's menu anchor, which is not part of the overlay.
      if (sel.isSelecting()) return;
      if (!(e.target as Element | null)?.closest?.("[data-native-selection]")) e.preventDefault();
    };

    const opts: AddEventListenerOptions = { capture: true, passive: false };
    container.addEventListener("touchstart", onTouchStart, opts);
    container.addEventListener("touchmove", onTouchMove, opts);
    container.addEventListener("touchend", onTouchEnd, opts);
    container.addEventListener("touchcancel", onTouchCancel, opts);
    container.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      const rm: EventListenerOptions = { capture: true };
      container.removeEventListener("touchstart", onTouchStart, rm);
      container.removeEventListener("touchmove", onTouchMove, rm);
      container.removeEventListener("touchend", onTouchEnd, rm);
      container.removeEventListener("touchcancel", onTouchCancel, rm);
      container.removeEventListener("contextmenu", onContextMenu, rm);
      clearLongPress();
      stopFling();
      lastTap.current = null;
      sel.dispose();
      holdSessionFit(sessionId, false);
      if (w.__voltiusSelTouch === onFinger) delete w.__voltiusSelTouch;
      setPaste(null);
    };
  }, [active, sessionId, isAndroid]);

  // Route native IME input to the active session; dismiss the keyboard when this terminal is
  // no longer the active one.
  useEffect(() => {
    if (!isAndroid) return;
    if (active) setAndroidKeyboardTarget(sessionId);
    else hideAndroidKeyboard();
    // Unmount (e.g. session disconnects while keyboard up) must dismiss too, else hide() never
    // runs and the WebView stays non-focusable app-wide (#34).
    return () => { hideAndroidKeyboard(); };
  }, [active, sessionId, isAndroid]);

  useEffect(() => { pasteOpen.current = paste !== null; }, [paste]);

  return (
    <div ref={rootRef} className="absolute inset-0 pointer-events-none flex items-center justify-center z-20">
      <MobileLivePill sessionId={sessionId} />
      {hintKey > 0 && (
        <span
          key={hintKey}
          data-tab-hint
          className="animate-tab-hint rounded-full px-3 py-1 text-sm font-semibold"
          style={TERMINAL_CHIP_STYLE}
        >
          Tab
        </span>
      )}
      {paste && (
        <div
          data-mobile-term-toolbar
          className="absolute pointer-events-auto flex items-center gap-1 rounded-lg p-1"
          style={{
            left: `${Math.max(8, Math.min(paste.x, window.innerWidth - 160))}px`,
            top: `${Math.max(8, paste.y - 44)}px`,
            background: "var(--t-bg-modal)",
            border: "1px solid var(--t-border-hover)",
            boxShadow: "var(--t-elev-2)",
          }}
          onMouseDown={(e) => e.preventDefault()}
          onTouchStart={(e) => e.preventDefault()}
        >
          <button
            data-toolbar-paste
            className="vt-hit px-3 py-1.5 rounded-md text-xs font-medium text-(--t-text-primary)"
            onClick={() => {
              void readClipboard().then((text) => {
                if (text) getTerminalApi(sessionId)?.paste(text);
              });
              setPaste(null);
            }}
          >
            {t("mobile.terminalGestures.paste")}
          </button>
        </div>
      )}
    </div>
  );
}
