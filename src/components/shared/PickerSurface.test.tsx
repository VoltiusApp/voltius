// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { PickerSurface } from "./PickerSurface";

vi.mock("@/utils/platform", () => ({ useIsMobile: () => false }));

function anchorAt(rect: { left: number; right: number; top: number; bottom: number }) {
  const anchor = document.createElement("button");
  document.body.appendChild(anchor);
  anchor.getBoundingClientRect = () => ({
    ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top, x: rect.left, y: rect.top,
    toJSON: () => ({}),
  }) as DOMRect;
  return { current: anchor };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 768 });
});

describe("PickerSurface right placement", () => {
  it("opens upwards near the bottom edge and limits its width to the viewport", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 300 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });
    const anchorRef = createRef<HTMLButtonElement>() as { readonly current: HTMLElement | null };
    (anchorRef as { current: HTMLElement | null }).current = anchorAt({
      left: 4, right: 150, top: 524, bottom: 560,
    }).current;
    render(
      <PickerSurface open onClose={() => {}} anchorRef={anchorRef} width="content" minWidth="16rem" gap={0} placement="right">
        <div data-testid="content">menu</div>
      </PickerSurface>,
    );
    const panel = screen.getByTestId("content").parentElement!;
    await waitFor(() => expect(panel.style.bottom).toBe("40px"));
    expect(panel.style.top).toBe("");
    expect(panel.style.maxWidth).toBe("142px");
    expect(panel.style.minWidth).toBe("min(16rem, 142px)");
    expect(panel.style.left).toBe("150px");
  });
});
