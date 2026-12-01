import { test, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen } from "@testing-library/react";

const info = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }), initReactI18next: { type: "3rdParty", init: () => {} } }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/keyCertificate", () => ({ certificateInfo: async () => info.value }));

const { CertificateBadge } = await import("./CertificateBadge");

const CERT = "ssh-ed25519-cert-v01@openssh.com AAAA alice";
const now = Math.floor(Date.now() / 1000);

afterEach(cleanup);

test("a key without a certificate shows no badge", () => {
  const { container } = render(<CertificateBadge certificate={undefined} />);
  expect(container.innerHTML).toBe("");
});

test("a valid certificate shows a plain badge", async () => {
  info.value = { key_id: "a", principals: [], valid_after: null, valid_before: now + 3600, matches_key: null };
  render(<CertificateBadge certificate={CERT} />);
  expect((await screen.findByText("keychain.cards.certificate.valid")).closest("[data-certificate-badge]")?.getAttribute("data-certificate-badge")).toBe("ok");
});

test("an expired certificate says so and is flagged as a problem", async () => {
  info.value = { key_id: "a", principals: [], valid_after: null, valid_before: now - 3600, matches_key: null };
  render(<CertificateBadge certificate={CERT} />);
  expect((await screen.findByText("keychain.cards.certificate.expired")).closest("[data-certificate-badge]")?.getAttribute("data-certificate-badge")).toBe("problem");
});
