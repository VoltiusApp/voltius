import type { OmniCommand } from "@/plugins/api";
import { useUIStore, type PageNavItem } from "@/stores/uiStore";
import { lazyT } from "@/i18n";

/** Checked before a palette run: `proceed: false` only reports, `proceed: true` asks for a second Enter. */
export interface CommandGuard { message: string; proceed: boolean }
export type CoreCommand = OmniCommand & {
  guard?: () => CommandGuard | undefined;
  /** Short tag shown at the end of the palette row, e.g. the plan a command needs. */
  badge?: () => string | undefined;
};

export function commandGuard(cmd: OmniCommand): (() => CommandGuard | undefined) | undefined {
  return (cmd as CoreCommand).guard;
}

export function commandBadge(cmd: OmniCommand): (() => string | undefined) | undefined {
  return (cmd as CoreCommand).badge;
}

type CommandDef = Omit<CoreCommand, "section"> & { section?: OmniCommand["section"] };

const actionsSection = lazyT("omni.sections.actions");

/** Wrap a command, defaulting it into the "Actions" section. */
export function defineCommand(def: CommandDef): CoreCommand {
  return { section: actionsSection, ...def };
}

type NavCommandDef = Omit<CommandDef, "execute"> & { nav: PageNavItem };

/** Command that just switches to a top-level nav target. */
export function navCommand({ nav, ...def }: NavCommandDef): OmniCommand {
  return defineCommand({ ...def, execute: () => useUIStore.getState().openPage(nav) });
}

type UIState = ReturnType<typeof useUIStore.getState>;

/** UI store setters that take a single argument (e.g. set*PendingAction). */
type PendingActionSetter = {
  [K in keyof UIState]: UIState[K] extends (action: never) => void ? K : never;
}[keyof UIState];

type PendingActionCommandDef<K extends PendingActionSetter> = Omit<CommandDef, "execute"> & {
  nav: PageNavItem;
  setter: K;
  action: Parameters<UIState[K]>[0];
};

/** Command that sets a pending action on the UI store, then navigates to its view. */
export function pendingActionCommand<K extends PendingActionSetter>({
  nav,
  setter,
  action,
  ...def
}: PendingActionCommandDef<K>): OmniCommand {
  return defineCommand({
    ...def,
    execute: () => {
      const ui = useUIStore.getState();
      (ui[setter] as (a: typeof action) => void)(action);
      ui.openPage(nav);
    },
  });
}
