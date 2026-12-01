/** A drill-in setting as the form submits it: the edit once `complete` accepts it, the saved one while unfinished, nothing once off. */
export function submittedSetting<T>(
  edited: T | undefined,
  saved: T | undefined,
  complete: (setting: T) => T | undefined,
): T | undefined {
  if (!edited) return undefined;
  return complete(edited) ?? saved;
}
