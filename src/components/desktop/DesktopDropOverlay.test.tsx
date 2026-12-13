// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@iconify/react", () => ({ Icon: ({ icon }: { icon: string }) => <i data-icon={icon} /> }));

import { DesktopDropOverlay } from "./DesktopDropOverlay";

afterEach(cleanup);

describe("DesktopDropOverlay", () => {
  test("an allowed drop uses the accent frame and the arrow", () => {
    const { container } = render(<DesktopDropOverlay marker={null} count={1} />);
    expect(container.querySelector("[data-icon='lucide:arrow-down-to-line']")).toBeTruthy();
    expect((container.firstElementChild as HTMLElement).style.border).toContain("--t-accent");
  });

  test("a reason renders the muted variant with the ban icon and no marker", () => {
    const { container, getByText } = render(<DesktopDropOverlay reason="VNC has no file transfer" marker={{ left: 1, top: 2 }} count={1} />);
    expect(getByText("VNC has no file transfer")).toBeTruthy();
    expect(container.querySelector("[data-icon='lucide:ban']")).toBeTruthy();
    expect(container.querySelector("[data-icon='lucide:arrow-down-to-line']")).toBeNull();
    expect((container.firstElementChild as HTMLElement).style.border).toContain("--t-border");
    expect(container.querySelector("[data-icon='lucide:file']")).toBeNull();
  });
});
