import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { tapGreyedReasons } from "@/test/touchTap";

vi.mock("../runtime", () => ({ getProxmoxApi: () => null, useProxmoxT: () => (k: string) => k }));

vi.mock("@voltius/ui", () => ({
  ConfirmModal: ({ title, onConfirm, onCancel }: { title: string; onConfirm: () => void; onCancel: () => void }) => (
    <div role="dialog" aria-label={title}>
      <button onClick={onConfirm}>confirm</button>
      <button onClick={onCancel}>cancel</button>
    </div>
  ),
}));

import { SnapshotList } from "./SnapshotList";
import type { LxcSnapshot } from "../types";

const noop = vi.fn(async () => {});

afterEach(() => { cleanup(); noop.mockClear(); });

const saved: LxcSnapshot = { name: "saved", timestamp: null, description: "", is_current: false };

const renderList = (snapshotInput: string, over: Partial<Parameters<typeof SnapshotList>[0]> = {}) =>
  render(
    <SnapshotList
      vmid={101}
      vmName="ct101"
      snapshots={[]}
      snapshotInput={snapshotInput}
      snapshotInputDesc=""
      onSnapshotInputChange={noop}
      onSnapshotDescChange={noop}
      onCreate={noop}
      onRollback={noop}
      onDelete={noop}
      onBack={noop}
      {...over}
    />,
  );

describe("SnapshotList create", () => {
  it("a tap on create without a name says a name is needed", () => {
    renderList("  ");
    expect(tapGreyedReasons(screen.getByRole("button", { name: "+" }))).toEqual(["snapshotNameRequired"]);
  });

  it("with a name the create button is named, not explained", () => {
    renderList("before-upgrade");
    const button = screen.getByRole("button", { name: "+" });
    expect(button.getAttribute("title")).toBe("createSnapshot");
    expect(button.hasAttribute("data-greyed-reason")).toBe(false);
  });
});

describe.each([
  ["rollbackToSnapshot", "rollbackConfirmTitle", "onRollback"],
  ["deleteSnapshot", "deleteSnapshotConfirmTitle", "onDelete"],
] as const)("SnapshotList %s", (button, title, handler) => {
  function ask() {
    const run = vi.fn(async () => {});
    renderList("", { snapshots: [saved], [handler]: run });
    fireEvent.click(screen.getByTitle(button));
    expect(screen.getByRole("dialog", { name: title })).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    return run;
  }

  it("runs only once confirmed", async () => {
    const run = ask();
    fireEvent.click(screen.getByText("confirm"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(run).toHaveBeenCalledWith(101, "saved");
    await waitFor(() => expect((screen.getByTitle(button) as HTMLButtonElement).disabled).toBe(false));
  });

  it("does nothing when cancelled", () => {
    const run = ask();
    fireEvent.click(screen.getByText("cancel"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });
});
