import { appToast } from "@/services/appToast";

export const tapOrExplain = <A extends unknown[]>(reason: string | null | undefined, onTap: (...args: A) => void) => (...args: A) => {
  if (reason) appToast("info", reason);
  else onTap(...args);
};

export const greyedTapProps = <A extends unknown[]>(reason: string | null | undefined, onTap: (...args: A) => void) => ({
  "aria-disabled": !!reason || undefined,
  title: reason ?? undefined,
  onClick: tapOrExplain(reason, onTap),
});
