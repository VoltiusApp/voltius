import type { ReactNode } from "react";
import { createWindowPortal } from "@/components/shared/WindowPortal";

const BLUR = "blur(10px) saturate(1.2)";

/** The dimmed backdrop and floating panel of a keyboard-driven search list. `seeThrough` keeps what is behind readable. */
export function OmniShell({ label, onClose, seeThrough, children }: {
  label: string; onClose: () => void; seeThrough?: boolean; children: ReactNode;
}) {
  return createWindowPortal(
    <div
      role="presentation"
      className="fixed inset-0 z-60 flex items-start justify-center pt-[20vh]"
      style={{
        background: "rgba(0,0,0,0.5)",
        ...(!seeThrough && { backdropFilter: BLUR, WebkitBackdropFilter: BLUR }),
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="surface-glass-solid w-full max-w-xl rounded-[var(--r-lg)] overflow-hidden animate-fadeIn mx-4"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function OmniSection({ title, first, children }: { title: string; first: boolean; children: ReactNode }) {
  return (
    <>
      {!first && <div role="presentation" className="border-t border-t-(--t-border) my-1.5" />}
      <p role="presentation" aria-hidden="true" className="px-4 pt-1 pb-1.5 text-xs font-bold uppercase section-label tracking-widest text-(--t-text-dim)">
        {title}
      </p>
      {children}
    </>
  );
}

export function KeyHint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <kbd className="font-mono text-(--t-text-secondary)">{keys}</kbd>
      {label}
    </span>
  );
}
