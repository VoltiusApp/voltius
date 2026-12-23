// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import KeySelector from "./KeySelector";

afterEach(cleanup);

const OPTION = "connections.sshAgent.option";
const show = (agent?: { chosen: boolean; onChoose: () => void }) =>
  render(<KeySelector value={null} keys={[]} onChange={() => {}} onGoToKeychain={() => {}} agent={agent} />);

test("the SSH agent is offered beside the keys", () => {
  const onChoose = vi.fn();
  show({ chosen: false, onChoose });
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(screen.getByText(OPTION));
  expect(onChoose).toHaveBeenCalledTimes(1);
});

test("a chosen agent is what the field shows", () => {
  show({ chosen: true, onChoose: () => {} });
  expect(screen.getByRole("button").textContent).toContain(OPTION);
});

test("without an agent to offer the list stays as it was", () => {
  show();
  fireEvent.click(screen.getByRole("button"));
  expect(screen.queryByText(OPTION)).toBeNull();
});
