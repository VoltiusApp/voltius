// Top bar of the database page: the way back to the connection library and to
// open another connection. The open sessions themselves are tabs in the app
// title bar (layout/DatabaseTitlebarTabs), so they are not listed here again.
import { useTranslation } from "react-i18next";
import { ToolButton } from "./results/ToolButton";

export interface SessionStripProps {
  /** The connection library is shown instead of a session. */
  libraryShown: boolean;
  onShowLibrary: () => void;
}

export function SessionStrip({ libraryShown, onShowLibrary }: SessionStripProps) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t("database.workbench.session.stripLabel")}
      className="flex items-center gap-1 h-10 px-1.5 shrink-0 border-b border-(--t-border) bg-(--t-bg-toolbar)"
    >
      <ToolButton
        icon="lucide:library"
        label={t("database.workbench.session.library")}
        text={t("database.workbench.session.library")}
        pressed={libraryShown}
        onClick={onShowLibrary}
      />
      <span className="flex-1" />
      <ToolButton
        icon="lucide:plus"
        label={t("database.workbench.session.open")}
        onClick={onShowLibrary}
      />
    </nav>
  );
}
