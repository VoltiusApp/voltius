import { afterEach, test, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import LocalEchoSelector from "./LocalEchoSelector";

afterEach(cleanup);

const option = (key: string) => {
  const all = screen.getAllByText(`connections.localEcho.options.${key}`);
  return all[all.length - 1];
};

test("unset shows automatic, and picking an override reports it", () => {
  const onChange = vi.fn();
  render(<LocalEchoSelector value={undefined} onChange={onChange} />);
  fireEvent.click(screen.getByText("connections.localEcho.options.auto"));
  fireEvent.click(option("off"));
  expect(onChange).toHaveBeenLastCalledWith("off");
});

test("going back to automatic clears the override", () => {
  const onChange = vi.fn();
  render(<LocalEchoSelector value="on" onChange={onChange} />);
  fireEvent.click(screen.getByText("connections.localEcho.options.on"));
  fireEvent.click(option("auto"));
  expect(onChange).toHaveBeenLastCalledWith(undefined);
});
