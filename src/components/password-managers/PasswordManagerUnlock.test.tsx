// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ pmUnlock: vi.fn() }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("@/services/passwordManagers/api", () => ({ pmUnlock: h.pmUnlock }));

import { PasswordManagerUnlock } from "./PasswordManagerUnlock";

const k = (key: string) => `importExport.passwordManagers.${key}`;

afterEach(() => {
  cleanup();
  h.pmUnlock.mockReset();
});

describe("PasswordManagerUnlock", () => {
  it("unlocks with the typed password and reports back", async () => {
    h.pmUnlock.mockResolvedValue("unlocked");
    const onUnlocked = vi.fn();
    render(<PasswordManagerUnlock manager="bitwarden" onUnlocked={onUnlocked} />);
    fireEvent.change(screen.getByLabelText(k("masterPassword")), { target: { value: "hunter2" } });
    fireEvent.click(screen.getByText(k("unlock")));
    await waitFor(() => expect(onUnlocked).toHaveBeenCalled());
    expect(h.pmUnlock).toHaveBeenCalledWith("bitwarden", "hunter2");
  });

  it("shows why unlocking failed and keeps the form", async () => {
    h.pmUnlock.mockRejectedValue("Invalid master password");
    const onUnlocked = vi.fn();
    render(<PasswordManagerUnlock manager="bitwarden" onUnlocked={onUnlocked} />);
    fireEvent.change(screen.getByLabelText(k("masterPassword")), { target: { value: "wrong" } });
    fireEvent.click(screen.getByText(k("unlock")));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Invalid master password");
    expect(onUnlocked).not.toHaveBeenCalled();
  });
});
