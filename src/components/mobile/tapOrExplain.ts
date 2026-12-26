import { explainGreyed } from "@/services/greyedReason";
import { reasonTitle } from "@/components/shared/greyed";

export const tapOrExplain = <A extends unknown[]>(reason: string | null | undefined, onTap: (...args: A) => void) => (...args: A) => {
  if (reason) explainGreyed(reason);
  else onTap(...args);
};

export const greyedTapProps = <A extends unknown[]>(reason: string | null | undefined, onTap: (...args: A) => void) => ({
  "aria-disabled": !!reason || undefined,
  ...reasonTitle(reason),
  onClick: tapOrExplain(reason, onTap),
});

export const disabledProps = <A extends unknown[]>(reason: string | null | undefined, run: (...args: A) => void, title?: string) =>
  ({ disabled: !!reason, ...reasonTitle(reason, title), onClick: run });

export const greyedProps = <A extends unknown[]>(touch: boolean, reason: string | null | undefined, run: (...args: A) => void, title?: string) =>
  (touch ? greyedTapProps(reason, run) : disabledProps(reason, run, title));
