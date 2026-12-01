// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o?.host ? `${k}:${o.host}` : k) }),
}));

import { AuthQuestionPanel } from "./AuthQuestionPanel";
import type { AuthPromptEvent } from "@/services/authPrompt";

const event = (prompts: AuthPromptEvent["prompts"], jump: number | null = null): AuthPromptEvent => ({
  session_id: "s1",
  hop: { host: "db.example.com", port: 22, jump_index: jump },
  name: "",
  instruction: "",
  prompts,
});

afterEach(cleanup);

describe("AuthQuestionPanel", () => {
  it("hides answers the server asked not to echo, and sends them in order", () => {
    const onSubmit = vi.fn();
    render(
      <AuthQuestionPanel
        event={event([
          { text: "Verification code:", echo: false, kind: "code" },
          { text: "Favourite colour?", echo: true, kind: "other" },
        ])}
        fillCode={null}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    const code = screen.getByLabelText("Verification code:") as HTMLInputElement;
    const colour = screen.getByLabelText("Favourite colour?") as HTMLInputElement;
    expect(code.type).toBe("password");
    expect(colour.type).toBe("text");
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.change(colour, { target: { value: "blue" } });
    fireEvent.click(screen.getByText("terminal.overlay.authQuestion.submit"));
    expect(onSubmit).toHaveBeenCalledWith(["123456", "blue"]);
  });

  it("offers the stored code only when there is one", async () => {
    const codeEvent = event([{ text: "Verification code:", echo: false, kind: "code" }]);
    const { rerender } = render(<AuthQuestionPanel event={codeEvent} fillCode={null} onSubmit={() => {}} onCancel={() => {}} />);
    expect(screen.queryByText("terminal.overlay.authQuestion.insertCode")).toBeNull();

    rerender(<AuthQuestionPanel event={codeEvent} fillCode={async () => "654321"} onSubmit={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByText("terminal.overlay.authQuestion.insertCode"));
    await waitFor(() => expect((screen.getByLabelText("Verification code:") as HTMLInputElement).value).toBe("654321"));
  });

  it("names the jump host that asks", () => {
    render(
      <AuthQuestionPanel
        event={event([{ text: "Verification code:", echo: false, kind: "code" }], 0)}
        fillCode={null}
        onSubmit={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByText("terminal.overlay.authQuestion.jumpHost:db.example.com")).toBeTruthy();
  });
});
