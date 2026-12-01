// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

import { TotpFields } from "./TotpFields";

afterEach(cleanup);

describe("TotpFields", () => {
  it("is greyed out in a team vault and says why", () => {
    render(<TotpFields secret="" autofill={false} teamVault onSecret={() => {}} onAutofill={() => {}} />);
    expect((screen.getByLabelText("connections.totp.secret") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("connections.totp.teamDisabled")).toBeTruthy();
  });

  it("flags a secret it can't use and keeps autofill off until it is valid", () => {
    render(<TotpFields secret="1!" autofill teamVault={false} onSecret={() => {}} onAutofill={() => {}} />);
    expect(screen.getByText("connections.totp.invalid")).toBeTruthy();
    const toggle = screen.getByRole("switch") as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("connections.totp.autofillNeedsSecret")).toBeTruthy();
  });

  it("keeps autofill off without a secret", () => {
    render(<TotpFields secret="" autofill={false} teamVault={false} onSecret={() => {}} onAutofill={() => {}} />);
    expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("connections.totp.autofillNeedsSecret")).toBeTruthy();
  });

  it("shows the current code for a usable secret", async () => {
    render(<TotpFields secret="JBSWY3DPEHPK3PXP" autofill={false} teamVault={false} onSecret={() => {}} onAutofill={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("totp-code").textContent).toMatch(/^\d{3} \d{3}$/));
  });

  it("reports the autofill switch", () => {
    const onAutofill = vi.fn();
    render(<TotpFields secret="JBSWY3DPEHPK3PXP" autofill={false} teamVault={false} onSecret={() => {}} onAutofill={onAutofill} />);
    fireEvent.click(screen.getByRole("switch"));
    expect(onAutofill).toHaveBeenCalledWith(true);
  });
});
