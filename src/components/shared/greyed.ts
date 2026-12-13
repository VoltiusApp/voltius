export const GREYED_CLASS = "disabled:opacity-50 disabled:cursor-not-allowed";

export const GREYED_REASON_ATTR = "data-greyed-reason";

export function reasonTitle(reason: string | null | undefined | false, title?: string) {
  return { title: reason || title, [GREYED_REASON_ATTR]: reason ? "" : undefined };
}
