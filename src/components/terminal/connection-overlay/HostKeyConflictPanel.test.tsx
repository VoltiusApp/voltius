import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import { HostKeyConflictPanel } from "./HostKeyConflictPanel";
import type { HostKeyConflictEvent } from "./types";
import type { KnownHost } from "@/types";

const stored = { id: "k1", host: "srv", port: 22, fingerprint: "SHA256:old" } as KnownHost;
const event = (over: Partial<HostKeyConflictEvent>): HostKeyConflictEvent => ({
  session_id: "s1",
  host: "srv",
  port: 22,
  stored_entries: [stored],
  new_fingerprint: "SHA256:new",
  ...over,
});

const tlsPin = (byte: string) => `tls-sha256:${byte.repeat(32)}`;

afterEach(cleanup);

describe("HostKeyConflictPanel", () => {
  test("a first sight on a host a certificate authority covers warns and offers trust as the dangerous choice", () => {
    const onResolve = vi.fn();
    const { getByText, queryByText } = render(
      <HostKeyConflictPanel conflict={event({ stored_entries: [], certificate_expected: true })} resolving={false} onResolve={onResolve} />,
    );
    expect(getByText("terminal.overlay.hostKeyConflict.unknownTitle")).toBeTruthy();
    expect(getByText("terminal.overlay.hostKeyConflict.certificateExpected")).toBeTruthy();
    expect(queryByText("terminal.overlay.hostKeyConflict.replace")).toBeNull();
    const trust = getByText("terminal.overlay.hostKeyConflict.trust");
    expect(trust.className).toContain("btn-danger");
    fireEvent.click(trust);
    expect(onResolve).toHaveBeenCalledWith("add_new");
  });

  test("a changed key on a covered host styles both ways to accept it as dangerous", () => {
    const { getByText } = render(
      <HostKeyConflictPanel conflict={event({ certificate_expected: true })} resolving={false} onResolve={vi.fn()} />,
    );
    expect(getByText("terminal.overlay.hostKeyConflict.replace").className).toContain("btn-danger");
    expect(getByText("terminal.overlay.hostKeyConflict.addAsNew").className).toContain("btn-danger");
  });

  test("an ordinary changed key keeps its usual prompt", () => {
    const { getByText, queryByText } = render(
      <HostKeyConflictPanel conflict={event({})} resolving={false} onResolve={vi.fn()} />,
    );
    expect(getByText("terminal.overlay.hostKeyConflict.title")).toBeTruthy();
    expect(queryByText("terminal.overlay.hostKeyConflict.certificateExpected")).toBeNull();
    expect(getByText("terminal.overlay.hostKeyConflict.replace").className).not.toContain("btn-danger");
  });

  test("a changed certificate says certificate and shows both pins as SHA-256 digests", () => {
    const { getByText, queryByText } = render(
      <HostKeyConflictPanel
        conflict={event({ port: 5900, stored_entries: [{ ...stored, fingerprint: tlsPin("ab") }], new_fingerprint: tlsPin("cd") })}
        resolving={false}
        onResolve={vi.fn()}
      />,
    );
    expect(getByText("terminal.overlay.hostKeyConflict.certificate.title")).toBeTruthy();
    expect(getByText("terminal.overlay.hostKeyConflict.certificate.description")).toBeTruthy();
    expect(queryByText("terminal.overlay.hostKeyConflict.title")).toBeNull();
    expect(getByText(`SHA-256 ${"ab".repeat(13)}…`)).toBeTruthy();
    expect(getByText(`SHA-256 ${"cd".repeat(13)}…`)).toBeTruthy();
    expect(queryByText(/tls-sha256/)).toBeNull();
  });

  test("a first-sight certificate offers to trust the certificate, not a key", () => {
    const onResolve = vi.fn();
    const { getByText, queryByText } = render(
      <HostKeyConflictPanel conflict={event({ stored_entries: [], new_fingerprint: tlsPin("cd") })} resolving={false} onResolve={onResolve} />,
    );
    expect(getByText("terminal.overlay.hostKeyConflict.certificate.unknownTitle")).toBeTruthy();
    expect(getByText("terminal.overlay.hostKeyConflict.certificate.unknownDescription")).toBeTruthy();
    expect(queryByText("terminal.overlay.hostKeyConflict.trust")).toBeNull();
    fireEvent.click(getByText("terminal.overlay.hostKeyConflict.certificate.trust"));
    expect(onResolve).toHaveBeenCalledWith("add_new");
  });
});
