import { useEffect, useRef, useState, type RefObject } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { VaultVersion } from "@/services/vaultHistory/api";
import type { VaultChange } from "@/services/vaultHistory/diff";
import type { BlobPayload } from "@/services/sync";
import { MobileScreenHeader } from "@/components/mobile/MobileScreenHeader";
import MobileSectionHeading from "@/components/mobile/MobileSectionHeading";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { SAFE_AREA_PADDING } from "@/components/mobile/safeArea";
import { DialogButton } from "@/components/shared/AdaptiveDialog";
import { TintBadge } from "@/components/shared/ProBadge";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import { closeVaultHistory } from "@/stores/vaultHistoryDialogStore";
import { changeDetail, compareRows, localDayKey, versionDay, versionDayLabel, versionGroup, versionTime, type VersionGroup } from "./presentation";
import type { VaultHistoryState } from "./useVaultHistory";
import { HistoryStatus, listedChanges, useVaultHistoryScreen, useVaultName, VaultRestoreConfirm } from "./VaultHistoryShared";
import { KindBadge, TypeTile } from "./VaultChangeRow";
import { SECRET_MASK } from "./VaultCompareTable";

const T = "shared.vaultHistory";
const GROUPS: VersionGroup[] = ["today", "yesterday", "older"];

/**
 * Full-screen history: versions by day → changes since one → an item's bottom sheet. Back pops one level.
 * Kept mounted while `open` goes false so the overlay can slide out (`useOverlayTransition`).
 */
export function VaultHistoryMobile({ open, overlayRef }: { open: boolean; overlayRef: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation();
  const s = useVaultHistoryScreen();
  const { h, when } = s;
  const vaultName = useVaultName();
  const [page, setPage] = useState<"versions" | "changes">("versions");
  const [item, setItem] = useState<VaultChange | null>(null);

  const back = () => (page === "changes" ? setPage("versions") : closeVaultHistory());
  useBackInterceptor(open, back, () =>
    page === "versions" && overlayRef.current ? { el: overlayRef.current, kind: "page", handoff: true } : null);

  const openVersion = (id: string) => {
    void h.select(id);
    setItem(null);
    setPage("changes");
  };

  const onVersions = page === "versions";
  const listed = onVersions ? null : listedChanges(h);
  const header = onVersions || !h.version
    ? { title: t(`${T}.title`), subtitle: onVersions ? t(`${T}.mobileSubtitle`) : null }
    : {
      title: t(`${T}.whenTitle`, { day: versionDayLabel(t, h.version.capturedAt), time: versionTime(h.version.capturedAt) }),
      subtitle: listed ? t(`${T}.changesSinceShort`, { count: listed.changes.length }) : null,
    };
  const body = () => {
    if (onVersions) return h.versions?.length ? <VersionList h={h} onOpen={openVersion} /> : <HistoryStatus h={h} />;
    if (!listed) return <HistoryStatus h={h} />;
    return listed.changes.map((c) => (
      <ChangeRow key={`${c.file}:${c.id}`} change={c} detail={changeDetail(t, c, vaultName(c.vaultId))} onOpen={() => setItem(c)} />
    ));
  };

  return (
    <div ref={overlayRef} className="fixed inset-0 z-50 flex flex-col bg-(--t-bg-base)" style={SAFE_AREA_PADDING}>
      <MobileScreenHeader title={header.title} subtitle={header.subtitle} onBack={back} />
      <div className="flex-1 overflow-auto">{body()}</div>
      {listed && (
        <div className="shrink-0 px-4 pt-2 pb-4 bg-(--t-bg-base) border-t border-(--t-border)">
          <DialogButton tone="primary" disabled={!s.canRestoreAll} onClick={() => void s.askRestoreAll()}>
            {t(`${T}.restoreAll`)}
          </DialogButton>
        </div>
      )}
      {item && listed && h.version && (
        <ItemSheet
          change={item}
          capturedAt={h.version.capturedAt}
          then={listed.then}
          now={listed.now}
          busy={h.busy}
          onRestore={async () => {
            if (await h.recover(item)) setItem(null);
          }}
          onClose={() => setItem(null)}
        />
      )}
      {s.confirm && when && (
        <VaultRestoreConfirm counts={s.confirm} when={when} busy={h.busy} onCancel={s.cancelConfirm} onConfirm={() => void s.confirmRestoreAll()} />
      )}
    </div>
  );
}

function VersionList({ h, onOpen }: { h: VaultHistoryState; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const versions = h.versions ?? [];
  const now = new Date();
  const perDay = new Map<string, number>();
  for (const v of versions) {
    const day = localDayKey(new Date(v.capturedAt));
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  const title = (v: VaultVersion, g: VersionGroup) => {
    if (g !== "older") return versionTime(v.capturedAt);
    const day = versionDayLabel(t, v.capturedAt);
    return perDay.get(localDayKey(new Date(v.capturedAt)))! > 1 ? t(`${T}.whenTitle`, { day, time: versionTime(v.capturedAt) }) : day;
  };
  const groups = GROUPS
    .map((g) => ({ g, list: versions.filter((v) => versionGroup(v.capturedAt, now) === g) }))
    .filter(({ list }) => list.length > 0);
  return groups.map(({ g, list }) => (
    <div key={g} data-version-group={g}>
      <MobileSectionHeading label={t(`${T}.${g}`)} />
      {list.map((v) => (
        <VersionRow key={v.id} version={v} title={title(v, g)} h={h} onOpen={() => onOpen(v.id)} />
      ))}
    </div>
  ));
}

/** True while the element is on screen; always true where IntersectionObserver is missing. */
function useOnScreen(ref: RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return visible;
}

function VersionRow({ version, title, h, onOpen }: { version: VaultVersion; title: string; h: VaultHistoryState; onOpen: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLButtonElement>(null);
  const visible = useOnScreen(ref);
  const count = h.countOf(version.id);
  const { requestCount, cancelCount } = h;
  // Only rows on screen are counted: each count downloads and decrypts a version.
  useEffect(() => {
    if (!visible || count !== undefined) return;
    requestCount(version.id);
    return () => cancelCount(version.id);
  }, [visible, count, version.id, requestCount, cancelCount]);

  return (
    <button
      ref={ref}
      data-version-id={version.id}
      onClick={onOpen}
      className="w-full flex items-center gap-4 min-h-[60px] px-4 py-2 text-left"
    >
      <span className="w-10 h-10 rounded-full flex items-center justify-center bg-(--t-bg-elevated) shrink-0">
        <Icon icon="lucide:history" width={20} className="text-(--t-text-secondary)" />
      </span>
      <span className="flex-1 flex flex-col min-w-0">
        <span className="flex items-center gap-2 text-base font-medium text-(--t-text-primary)">
          <span className="truncate">{title}</span>
          {version.reason === "pre_restore" && <TintBadge color="var(--t-text-dim)">{t(`${T}.beforeRestore`)}</TintBadge>}
        </span>
        {typeof count === "number" && (
          <span className="text-sm text-(--t-text-dim)">{t(`${T}.changesSinceShort`, { count })}</span>
        )}
      </span>
      <Icon icon="lucide:chevron-right" width={20} className="text-(--t-text-dim)" />
    </button>
  );
}

function ChangeRow({ change, detail, onOpen }: { change: VaultChange; detail: string; onOpen: () => void }) {
  const added = change.kind === "added";
  const content = (
    <>
      <TypeTile change={change} size={40} />
      <span className="flex-1 flex flex-col min-w-0">
        <span className="flex items-center gap-2 text-base font-medium text-(--t-text-primary)">
          <span className="truncate">{change.name}</span>
          <KindBadge kind={change.kind} />
        </span>
        <span className="text-sm text-(--t-text-dim) truncate">{detail}</span>
      </span>
      {!added && <Icon icon="lucide:chevron-right" width={20} className="text-(--t-text-dim)" />}
    </>
  );
  const cls = "w-full flex items-center gap-4 min-h-[72px] px-4 py-2 text-left";
  // Nothing to bring back for an item created since: the row only informs.
  return added ? <div className={cls}>{content}</div> : <button onClick={onOpen} className={cls}>{content}</button>;
}

/** The sheet's "Yesterday at 18:00 → today" line, and the captions under a changed value then and now. */
function sheetWhen(t: TFunction, capturedAt: string) {
  const group = versionGroup(capturedAt);
  const time = versionTime(capturedAt);
  const today = group === "today";
  return {
    span: t(today ? `${T}.spanToNow` : `${T}.spanToToday`, { day: versionDayLabel(t, capturedAt), time }),
    then: today ? time : group === "yesterday" ? t(`${T}.valueYesterday`) : versionDay(capturedAt),
    now: t(today ? `${T}.valueNow` : `${T}.valueToday`),
  };
}

function ItemSheet({ change, capturedAt, then, now, busy, onRestore, onClose }: {
  change: VaultChange;
  capturedAt: string;
  then: BlobPayload;
  now: BlobPayload;
  busy: boolean;
  onRestore: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [reveal, setReveal] = useState(false);
  const rows = compareRows(t, change, then.secrets, now.secrets);
  const when = sheetWhen(t, capturedAt);
  const show = (secret: boolean, v: string) => (secret && !reveal ? SECRET_MASK : v);

  return (
    <BottomSheet
      title={change.name}
      onClose={onClose}
      footer={
        <div className="px-4 pt-2 pb-3 flex flex-col gap-2">
          <DialogButton tone="primary" disabled={busy} onClick={onRestore}>
            {t(change.kind === "removed" ? `${T}.recover` : `${T}.revert`)}
          </DialogButton>
        </div>
      }
    >
      <div className="px-2 py-1 space-y-3">
        <div className="flex items-center gap-2">
          <KindBadge kind={change.kind} />
          <span className="text-xs text-(--t-text-dim)">{when.span}</span>
        </div>
        {rows.map((r) => (
          <div key={r.key} className="rounded-xl bg-(--t-bg-elevated) px-3 py-2">
            <div className="text-xs text-(--t-text-dim) flex items-center">
              <span className="flex-1">{r.label}</span>
              {r.secret && (
                <button
                  onClick={() => setReveal(!reveal)}
                  aria-label={t(reveal ? `${T}.hideSecrets` : `${T}.showSecrets`)}
                  className="text-(--t-text-dim)"
                >
                  <Icon icon={reveal ? "lucide:eye-off" : "lucide:eye"} width={16} />
                </button>
              )}
            </div>
            {r.differs ? (
              <div className="mt-0.5 space-y-0.5">
                <div className="font-mono text-sm text-(--t-text-bright) break-all whitespace-pre-wrap">
                  <span>{show(r.secret, r.then)}</span> <span className="text-[11px] text-(--t-text-dim) font-sans">{when.then}</span>
                </div>
                <div className="font-mono text-sm text-(--t-text-dim) line-through break-all whitespace-pre-wrap">
                  <span>{show(r.secret, r.now)}</span> <span className="text-[11px] font-sans">{when.now}</span>
                </div>
              </div>
            ) : (
              <div className="font-mono text-sm text-(--t-text-muted) mt-0.5 break-all">{change.kind === "removed" ? r.then : r.now}</div>
            )}
          </div>
        ))}
      </div>
    </BottomSheet>
  );
}
