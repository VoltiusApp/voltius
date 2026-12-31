import { afterEach, test, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Identity } from "@/types";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import IdentitySelector from "./IdentitySelector";

afterEach(cleanup);

const ident = (id: string, name: string) => ({ id, name, username: id, tags: [] }) as unknown as Identity;

test("with own identities the list shows shared and own groups", () => {
  render(
    <IdentitySelector value={null} identities={[ident("t", "ops-deploy")]} ownIdentities={[ident("o", "Alice")]} sharedLabel="Ops vault · shared" onChange={() => {}} onGoToKeychain={() => {}} />,
  );
  fireEvent.click(screen.getByText("connections.identitySelector.noIdentityInline"));
  expect(screen.getByText("Ops vault · shared")).toBeTruthy();
  expect(screen.getByText("connections.identitySelector.ownGroup")).toBeTruthy();
  expect(screen.getByText("Alice")).toBeTruthy();
});

test("a blocked identity stays listed with its reason, except the current one", () => {
  const onChange = vi.fn();
  const blockedReason = () => "Needs View secrets";
  render(<IdentitySelector value="b" identities={[ident("a", "ops-a"), ident("b", "ops-b")]} blockedReason={blockedReason} onChange={onChange} onGoToKeychain={() => {}} />);
  fireEvent.click(screen.getByText("ops-b"));
  const row = screen.getByText("ops-a").closest("button")!;
  expect(row.disabled).toBe(true);
  expect(row.textContent).toContain("Needs View secrets");
  fireEvent.click(row);
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getAllByText("Needs View secrets")).toHaveLength(1);
});

test("without own identities the list is unchanged", () => {
  render(<IdentitySelector value={null} identities={[ident("t", "ops-deploy")]} onChange={() => {}} onGoToKeychain={() => {}} />);
  fireEvent.click(screen.getByText("connections.identitySelector.noIdentityInline"));
  expect(screen.queryByText("connections.identitySelector.ownGroup")).toBeNull();
});
