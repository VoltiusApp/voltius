import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TransferQueue } from "./TransferQueue";
import type { Transfer } from "./SFTPTypes";

afterEach(() => cleanup());

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts?.count !== undefined ? `${key}:${String(opts.count)}` : key,
  }),
}));

const offer: Transfer = {
  id: "o", label: "report.pdf", direction: "→", transferred: 0, total: 100, status: "running",
  rerun: { fn: async () => {}, detached: true },
};
const upload: Transfer = { id: "u", label: "logs", direction: "→", transferred: 50, total: 100, status: "running" };

const renderQueue = (transfers: Transfer[]) =>
  render(
    <TransferQueue transfers={transfers} onClear={vi.fn()} onCancel={vi.fn()} onCancelAll={vi.fn()} onRetry={vi.fn()} />,
  );

describe("an offer waiting to be pasted", () => {
  it("does not count as an active transfer", () => {
    renderQueue([offer]);
    expect(screen.getByTitle("fileTransfer.queue.transferCount:1")).toBeTruthy();
  });

  it("stays out of the active count next to a running transfer", () => {
    renderQueue([offer, upload]);
    expect(screen.getByTitle("fileTransfer.queue.transferCountActive:1")).toBeTruthy();
  });

  it("counts once the remote starts reading it", () => {
    renderQueue([{ ...offer, transferred: 10 }, upload]);
    expect(screen.getByTitle("fileTransfer.queue.transferCountActive:2")).toBeTruthy();
  });
});
