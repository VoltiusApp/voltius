export function assertNotAborted(signal: AbortSignal | null | undefined): void {
  if (signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
}
