import { vi } from "vitest";

/** Gives every element a layout size, which jsdom leaves at 0. Virtual lists read the scroll
 *  element's client size and measure rows by their offset size, so both are set. Returns the
 *  restore. */
export function fakeElementSize(width: number, height: number): () => void {
  const spies = [
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(width),
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(height),
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width),
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height),
  ];
  return () => spies.forEach((s) => s.mockRestore());
}
