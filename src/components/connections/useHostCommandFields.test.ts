// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Connection } from "@/types";

vi.mock("@/hooks/useAllSnippets", () => ({
  useRunnableSnippets: () => [
    { id: "personal-snippet", vault_id: "personal" },
    { id: "team-snippet", vault_id: "team-1" },
  ],
}));
vi.mock("@/hooks/useWritableVaultIds", () => ({ resolveVaultIdForSave: (id: string) => id }));

import { useHostCommandFields } from "./formShared";

const host = { id: "h", pre_snippet_id: "personal-snippet", post_snippet_id: "team-snippet" } as Connection;

test("a vault change drops the snippets left outside the new vault and keeps the rest", () => {
  const { result, rerender } = renderHook(({ vaultId }) => useHostCommandFields(host, vaultId), {
    initialProps: { vaultId: "personal" },
  });
  expect(result.current.preSnippetId).toBe("personal-snippet");

  rerender({ vaultId: "team-1" });
  expect(result.current.vaultId).toBe("team-1");
  expect(result.current.preSnippetId).toBeUndefined();
  expect(result.current.postSnippetId).toBe("team-snippet");
});

test("a host without its own command follows the global one", () => {
  const { result } = renderHook(() => useHostCommandFields({ id: "h" } as Connection, "personal"));
  expect(result.current.preCommandMode).toBe("inherit");
});

test("a host saved with a command is custom unless it says otherwise", () => {
  const { result } = renderHook(() => useHostCommandFields(host, "personal"));
  expect(result.current.preCommandMode).toBe("custom");

  const { result: forced } = renderHook(() => useHostCommandFields(
    { id: "h", pre_command: "uptime", pre_command_mode: "inherit" } as Connection,
    "personal",
  ));
  expect(forced.current.preCommandMode).toBe("inherit");
});

test("a new serial host starts on Custom; anything else starts on Follow global", () => {
  const { result: serial } = renderHook(() => useHostCommandFields(undefined, "personal", "custom"));
  expect(serial.current.preCommandMode).toBe("custom");
  const { result: ssh } = renderHook(() => useHostCommandFields(undefined, "personal"));
  expect(ssh.current.preCommandMode).toBe("inherit");
});
