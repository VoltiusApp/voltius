import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@iconify/react";
import type { Modifier } from "@/stores/modifierLatchCore";
import { haptic } from "@/lib/haptics";
import { KEY_HOLD_MS, keyForGesture, keyGesture, type ExtraKey } from "./extraKeysCore";
import { DrawerToggle, KEY_CLASS, KEY_STYLE, LatchKey, TapKey, isTouch, keepKeyboardClosed, keyClass, noFocusSteal, pressKeyId, useKeysTarget, type KeysTarget } from "./mobileKeys";
import { useExtraKeyName } from "./useExtraKeys";

const MOD_LABELS: Record<Modifier, ReactNode> = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: <><Icon icon="lucide:arrow-big-up" width={16} /><span className="sr-only">Shift</span></>,
};

export default function MobileExtraKeysRow({ keyboardOpen, target }: { keyboardOpen?: boolean; target?: KeysTarget }) {
  const keys = useKeysTarget(target);
  const cls = keyClass(keys.blocked);
  const name = useExtraKeyName();
  // Tap / hold / swipe-up / scroll tracking for the keys: record the touch origin and only decide
  // on touchend (extraKeysCore.keyGesture), so dragging the row sideways never fires a key.
  const keyTouch = useRef<{ x: number; y: number; dx: number; dy: number; held: boolean; armed: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [altArmed, setAltArmed] = useState<{ key: ExtraKey; rect: DOMRect } | null>(null);

  const gestureOf = (e: React.TouchEvent) => {
    const kt = keyTouch.current;
    const t = e.changedTouches[0] ?? e.touches[0];
    if (!kt || !t) return null;
    kt.dx = t.clientX - kt.x;
    kt.dy = t.clientY - kt.y;
    return keyGesture(kt.dx, kt.dy, kt.held);
  };
  const endKeyTouch = () => {
    if (keyTouch.current) clearTimeout(keyTouch.current.timer);
    keyTouch.current = null;
    setAltArmed(null);
  };
  const armAlt = (k: ExtraKey, el: HTMLElement, on: boolean) => {
    const kt = keyTouch.current;
    if (!kt || !k.alt || kt.armed === on) return;
    kt.armed = on;
    if (on) haptic("tick");
    setAltArmed(on ? { key: k, rect: el.getBoundingClientRect() } : null);
  };

  const renderKey = (k: ExtraKey) => (
    <button key={k.key} data-mobile-key={k.key} data-mobile-key-alt={k.alt} aria-label={k.icon && name(k.key)}
      data-alt-armed={altArmed?.key === k ? "" : undefined}
      onMouseDown={noFocusSteal}
      onTouchStart={(e) => {
        noFocusSteal(e);
        endKeyTouch();
        const t = e.touches[0];
        if (!t) return;
        const el = e.currentTarget;
        const timer = setTimeout(() => {
          const kt = keyTouch.current;
          if (!kt) return;
          kt.held = true;
          armAlt(k, el, keyGesture(kt.dx, kt.dy, true) === "alt");
        }, KEY_HOLD_MS);
        keyTouch.current = { x: t.clientX, y: t.clientY, dx: 0, dy: 0, held: false, armed: false, timer };
      }}
      onTouchMove={(e) => armAlt(k, e.currentTarget, gestureOf(e) === "alt")}
      onTouchEnd={(e) => {
        noFocusSteal(e);
        const g = gestureOf(e);
        endKeyTouch();
        const key = g && keyForGesture(k, g);
        if (key) pressKeyId(keys, key);
      }}
      onTouchCancel={endKeyTouch}
      onClick={(e) => { noFocusSteal(e); if (!isTouch()) pressKeyId(keys, k.key); }}
      className={`${cls} font-medium`}
      style={{ ...KEY_STYLE, ...(altArmed?.key === k && { background: "color-mix(in srgb, var(--t-accent) 25%, var(--t-bg-card))" }) }}>
      <span className="mt-2.5 flex">{k.icon ? <Icon icon={k.icon} width={16} /> : k.label}</span>
      {k.altLabel && (
        <sup data-mobile-key-alt-label aria-hidden
          className="absolute top-[3px] right-1 text-3xs leading-none font-medium pointer-events-none"
          style={{ color: altArmed?.key === k ? "var(--t-accent)" : "var(--t-text-secondary)" }}>
          {k.altLabel}
        </sup>
      )}
    </button>
  );

  return (
    <div data-mobile-extra-keys className="shrink-0 flex items-center gap-0.5 overflow-x-auto px-1 py-0.5 border-t scrollbar-none"
      style={{
        background: "var(--t-bg-chrome)", borderColor: "var(--t-border)",
        // Vertical travel belongs to the swipe-up alternates; the row itself only pans sideways.
        touchAction: "pan-x",
        // Keyboard closed: the shell spans edge-to-edge, so inset the row above the Android
        // system nav bar. Keyboard open: stay flush above the keyboard (no inset; the nav bar
        // is behind the keyboard).
        paddingBottom: keyboardOpen ? undefined : "calc(var(--spacing) * 0.5 + var(--vt-safe-bottom))",
      }}
      onMouseDown={noFocusSteal} onTouchStart={(e) => { noFocusSteal(e); keepKeyboardClosed(keyboardOpen); }}>
      {keys.mods.map((mod) => (
        <LatchKey key={mod} mod={mod} className={`${cls} font-semibold`}>{MOD_LABELS[mod]}</LatchKey>
      ))}
      {keys.lead.map((k) => <TapKey key={k.label} k={k} target={keys} className={cls} attr="data-mobile-key" />)}
      {keys.row.map(renderKey)}
      {altArmed && createPortal(
        <div data-mobile-key-alt-popup aria-hidden
          className="fixed z-[1000] pointer-events-none flex items-center justify-center h-14 px-3 rounded-xl text-xl font-semibold shadow-lg"
          style={{
            left: altArmed.rect.left + altArmed.rect.width / 2, top: altArmed.rect.top - 6,
            minWidth: altArmed.rect.width + 8, transform: "translate(-50%, -100%)",
            background: "var(--t-accent)", color: "var(--t-on-accent)",
          }}>
          {altArmed.key.altLabel}
        </div>,
        document.body,
      )}
      <DrawerToggle className={`${KEY_CLASS} font-medium`} keyboardOpen={keyboardOpen} />
    </div>
  );
}
