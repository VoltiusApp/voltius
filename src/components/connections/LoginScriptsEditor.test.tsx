// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({ global: [] as { id: string; expect: string; send: string }[] }));

vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/stores/connectivitySettingsStore", () => ({
  getGlobalLoginScripts: () => h.global,
  useGlobalLoginScripts: () => [h.global, vi.fn()],
}));

import { LoginScriptsEditor, useLoginScriptField } from "./LoginScriptsEditor";
import { MAX_LOGIN_SCRIPTS } from "@/services/loginScripts";

afterEach(cleanup);

describe("LoginScriptsEditor", () => {
  test("adds and edits rows", () => {
    const onChange = vi.fn();
    render(<LoginScriptsEditor scripts={[]} onChange={onChange} />);
    fireEvent.click(screen.getByText("New item"));
    const added = onChange.mock.calls[0][0];
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ expect: "", send: "" });
  });

  test("updates a field and flags an invalid regex", () => {
    const onChange = vi.fn();
    const { rerender } = render(<LoginScriptsEditor scripts={[{ id: "1", expect: "", send: "" }]} onChange={onChange} />);
    const [expectInput] = screen.getAllByRole("textbox");
    fireEvent.change(expectInput, { target: { value: "[" } });
    expect(onChange).toHaveBeenLastCalledWith([{ id: "1", expect: "[", send: "" }]);
    rerender(<LoginScriptsEditor scripts={[{ id: "1", expect: "[", send: "" }]} onChange={onChange} />);
    expect(screen.getByText("Invalid regular expression")).toBeTruthy();
    fireEvent.change(screen.getAllByRole("textbox")[1], { target: { value: "uptime" } });
    expect(onChange).toHaveBeenLastCalledWith([{ id: "1", expect: "[", send: "uptime" }]);
  });

  test("disables adding beyond the row limit", () => {
    const many = Array.from({ length: MAX_LOGIN_SCRIPTS }, (_, i) => ({ id: `r${i}`, expect: "", send: "x" }));
    render(<LoginScriptsEditor scripts={many} onChange={vi.fn()} />);
    expect(screen.getByText("New item").closest("button")?.disabled).toBe(true);
  });

  test("removes a row", () => {
    const onChange = vi.fn();
    render(<LoginScriptsEditor scripts={[{ id: "1", expect: "", send: "uptime" }]} onChange={onChange} />);
    fireEvent.click(screen.getByTitle("Remove item"));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});

describe("useLoginScriptField", () => {
  test("an unset host inherits the global list", () => {
    const { result } = renderHook(() => useLoginScriptField(undefined));
    expect(result.current.mode).toBe("inherit");
    expect(result.current.scripts).toEqual([]);
  });

  test("a host with its own list starts in custom mode", () => {
    const own = [{ id: "h", expect: "\\$ ", send: "tmux a" }];
    const { result } = renderHook(() => useLoginScriptField({ id: "c1", login_scripts: own } as never));
    expect(result.current.mode).toBe("custom");
    expect(result.current.scripts).toEqual(own);
  });

  test("switching to custom seeds the global scripts", () => {
    h.global = [{ id: "g", expect: "", send: "tmux -u attach || tmux -u" }];
    const { result } = renderHook(() => useLoginScriptField(undefined));
    act(() => result.current.setMode("custom"));
    expect(result.current.mode).toBe("custom");
    expect(result.current.scripts).toMatchObject([{ expect: "", send: "tmux -u attach || tmux -u" }]);
    h.global = [];
  });

  test("an invalid Expect makes a custom list invalid", () => {
    const { result } = renderHook(() =>
      useLoginScriptField({ id: "c1", login_scripts: [{ id: "h", expect: "[", send: "x" }] } as never),
    );
    expect(result.current.valid).toBe(false);
  });

  test("switching back to inherit ignores an invalid custom row", () => {
    const { result } = renderHook(() =>
      useLoginScriptField({ id: "c1", login_scripts: [{ id: "h", expect: "[", send: "x" }] } as never),
    );
    act(() => result.current.setMode("inherit"));
    expect(result.current.valid).toBe(true);
  });
});
