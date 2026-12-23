// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o?.host ? `${k}:${o.host}` : k) }),
}));

import { AgentWaitPanel } from "./AgentWaitPanel";

afterEach(cleanup);

test("names the machine the agent signs for and can be cancelled", () => {
  const onCancel = vi.fn();
  const event = { session_id: "s1", hop: { host: "bastion", port: 22, jump_index: 0 }, name: "", instruction: "", prompts: [], agent: "waiting" as const };
  render(<AgentWaitPanel event={event} onCancel={onCancel} />);
  expect(screen.getByRole("status").textContent).toBe("terminal.overlay.authQuestion.jumpHost:bastion");
  fireEvent.click(screen.getByText("common.action.cancel"));
  expect(onCancel).toHaveBeenCalledTimes(1);
});
