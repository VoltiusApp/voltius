import { create } from "zustand";

/** Open/closed state of a dialog mounted once (in App) and opened from anywhere. */
export function createDialogFlag() {
  const useFlag = create<{ open: boolean }>(() => ({ open: false }));
  return {
    useFlag,
    open: () => useFlag.setState({ open: true }),
    close: () => useFlag.setState({ open: false }),
  };
}
