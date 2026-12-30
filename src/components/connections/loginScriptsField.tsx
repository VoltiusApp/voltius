import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Connection, LoginScript } from "@/types";
import { isValidLoginScriptExpect } from "@/services/loginScripts";
import { SlideOver } from "@/components/shared/slideOver";
import { DrillInRow } from "./formShared";
import LoginScriptsPanel, { type LoginScriptsProtocol } from "./LoginScriptsPanel";

export interface LoginScriptsField {
  scripts: LoginScript[];
  /** The rows to save, without blank ones; undefined when none is left. */
  toSave: LoginScript[] | undefined;
  valid: boolean;
  open: boolean;
  setScripts: (scripts: LoginScript[]) => void;
  setOpen: (open: boolean) => void;
}

/** The automatic answers a host form keeps and submits. */
export function useLoginScriptsField(initial: Connection | undefined): LoginScriptsField {
  const [scripts, setScripts] = useState(initial?.login_scripts ?? []);
  const [open, setOpen] = useState(false);
  const filled = scripts.filter((s) => s.expect !== "" || s.send !== "");
  return {
    scripts,
    toSave: filled.length > 0 ? filled : undefined,
    valid: scripts.every((s) => isValidLoginScriptExpect(s.expect)),
    open,
    setScripts,
    setOpen,
  };
}

export function LoginScriptsRow({ field }: { field: LoginScriptsField }) {
  const { t } = useTranslation();
  return (
    <DrillInRow
      icon="lucide:scroll-text"
      label={t("connections.loginScripts.title")}
      count={field.scripts.length}
      value={field.valid ? undefined : t("connections.loginScripts.invalidRegex")}
      onClick={() => field.setOpen(true)}
    />
  );
}

/** Slides over the whole form, so it goes beside the form's shell, not inside it. */
export function LoginScriptsSlideOver({ field, protocol, markDirty }: {
  field: LoginScriptsField;
  protocol: LoginScriptsProtocol;
  markDirty: () => void;
}) {
  return (
    <SlideOver open={field.open}>
      <LoginScriptsPanel
        protocol={protocol}
        scripts={field.scripts}
        onChange={(updated) => { markDirty(); field.setScripts(updated); }}
        onBack={() => field.setOpen(false)}
      />
    </SlideOver>
  );
}
