// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { PortListInput } from "./PortListInput";

afterEach(cleanup);

function setup(initial = "") {
  const onChange = vi.fn();
  function Host() {
    const [value, setValue] = useState(initial);
    return (
      <>
        <PortListInput label="ports" className="w-44" value={value} onChange={(v) => { onChange(v); setValue(v); }} />
        <button onClick={() => setValue("")}>reset</button>
      </>
    );
  }
  render(<Host />);
  return { onChange, input: screen.getByLabelText("ports") as HTMLInputElement };
}

test("saves valid lists while typing and tidies the text on leaving", () => {
  const { onChange, input } = setup();
  fireEvent.change(input, { target: { value: "3000,8000-8999" } });
  expect(onChange).toHaveBeenLastCalledWith("3000, 8000-8999");
  expect(input.value).toBe("3000,8000-8999");
  fireEvent.blur(input);
  expect(input.value).toBe("3000, 8000-8999");
});

test("an invalid list is marked and never saved", () => {
  const { onChange, input } = setup("3000");
  fireEvent.change(input, { target: { value: "3000, web" } });
  fireEvent.blur(input);
  expect(onChange).not.toHaveBeenCalled();
  expect(input.value).toBe("3000, web");
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test("a reset clears an invalid draft", () => {
  const { input } = setup("3000");
  fireEvent.change(input, { target: { value: "3000, web" } });
  fireEvent.click(screen.getByText("reset"));
  expect(input.value).toBe("");
  expect(input.getAttribute("aria-invalid")).toBeNull();
});
