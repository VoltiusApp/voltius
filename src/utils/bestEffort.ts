/** A full or unavailable storage must never fail the action that wrote to it. */
export function bestEffort(write: () => void): void {
  try {
    write();
  } catch (e) {
    console.warn("[voltius] local write skipped", e);
  }
}
