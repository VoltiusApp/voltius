import { createDialogFlag } from "./dialogFlag";

export const RECENTLY_DELETED_ICON = "lucide:archive-restore";

const flag = createDialogFlag();

export const useRecentlyDeletedDialogStore = flag.useFlag;
export const openRecentlyDeleted = flag.open;
export const closeRecentlyDeleted = flag.close;
