import SettingsModal from "@/components/settings/SettingsModal";
import { ImportExportModal } from "@/components/import-export/ImportExportModal";
import ThemeCreator from "@/components/theme-creator/ThemeCreator";
import CloudAuthModal from "@/components/layout/CloudAuthModal";
import EnrollModal from "@/components/enrollment/EnrollModal";
import WhatsNewModal from "@/components/changelog/WhatsNewModal";
import ExtraKeysEditor from "@/components/mobile/ExtraKeysEditor";
import { useIsMobile } from "@/utils/platform";

export function WorkspaceDialogs() {
  const isMobile = useIsMobile();
  return <><SettingsModal />{isMobile && <ExtraKeysEditor />}<ImportExportModal /><ThemeCreator /><CloudAuthModal /><EnrollModal /><WhatsNewModal /></>;
}
