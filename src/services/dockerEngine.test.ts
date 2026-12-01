// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { dockerEngineFor, setDockerEngineFor } from "./dockerEngine";

beforeEach(() => localStorage.clear());

describe("per-host container engine", () => {
  it("is unset until picked, then remembered for that host only", () => {
    expect(dockerEngineFor("h1")).toBeUndefined();
    setDockerEngineFor("h1", "podman");
    expect(dockerEngineFor("h1")).toBe("podman");
    expect(dockerEngineFor("h2")).toBeUndefined();
  });

  it("forgets a pick when cleared", () => {
    setDockerEngineFor("h1", "podman");
    setDockerEngineFor("h1", undefined);
    expect(dockerEngineFor("h1")).toBeUndefined();
  });

  it("has nothing to remember without a host", () => {
    setDockerEngineFor(undefined, "podman");
    expect(dockerEngineFor(undefined)).toBeUndefined();
    expect(localStorage.length).toBe(0);
  });

  it("ignores a stored value that isn't an engine", () => {
    localStorage.setItem("voltius:docker-engine", JSON.stringify({ h1: "lxc" }));
    expect(dockerEngineFor("h1")).toBeUndefined();
    localStorage.setItem("voltius:docker-engine", "not json");
    expect(dockerEngineFor("h1")).toBeUndefined();
  });
});
