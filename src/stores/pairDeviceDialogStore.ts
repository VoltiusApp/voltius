import { createDialogFlag } from "./dialogFlag";

const flag = createDialogFlag();

export const usePairDeviceDialogStore = flag.useFlag;
export const openPairDeviceDialog = flag.open;
export const closePairDeviceDialog = flag.close;
