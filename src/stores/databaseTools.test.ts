import { describe, expect, it, vi } from "vitest";
import { disposeTool, registerToolDisposer } from "./databaseTools";

describe("disposeTool", () => {
  it("calls the disposer registered for the tab's tool kind, and nothing for a query tab", async () => {
    const dispose = vi.fn(async () => {});
    registerToolDisposer("import", dispose);
    await disposeTool({ id: "q", tool: null });
    expect(dispose).not.toHaveBeenCalled();
    await disposeTool({ id: "t", tool: { kind: "import", table: null, schema: null } });
    expect(dispose).toHaveBeenCalledWith("t");
  });
});
