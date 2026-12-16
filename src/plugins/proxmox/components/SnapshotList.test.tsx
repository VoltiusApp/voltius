import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { tapGreyedReasons } from "@/test/touchTap";

vi.mock("../runtime", () => ({ getProxmoxApi: () => null, useProxmoxT: () => (k: string) => k }));

import { SnapshotList } from "./SnapshotList";

const noop = vi.fn(async () => {});

afterEach(cleanup);

const renderList = (snapshotInput: string) =>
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
