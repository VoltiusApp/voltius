import { describe, it, expect } from "vitest";
import { parseVariables, needsUserInput, buildDefaultValues, formatVariable, replaceVariable, unknownValues } from "./snippetParser";

describe("snippetParser choice variables", () => {
  const [choiceVar] = parseVariables("echo {{environment:choice:development,staging,production}}");

  it("parses the option list and defaults to the first option", () => {
    expect(choiceVar.type).toBe("choice");
    expect(choiceVar.choices).toEqual(["development", "staging", "production"]);
    expect(choiceVar.default).toBe("development");
  });

  it("prompts even though the first option pre-fills the picker", () => {
    expect(needsUserInput(choiceVar)).toBe(true);
    expect(buildDefaultValues([choiceVar])).toEqual({ environment: "development" });
  });

  it("still prompts when no options are declared", () => {
    const [v] = parseVariables("echo {{environment:choice}}");
    expect(needsUserInput(v)).toBe(true);
  });

  it("leaves other typed variables with a default resolved", () => {
    const vars = parseVariables("echo {{port:number:22}} {{flag:boolean:true}} {{name:text:web}}");
    expect(vars.map(needsUserInput)).toEqual([false, false, false]);
  });
});

describe("formatVariable", () => {
  it("round-trips through parseVariables", () => {
    const drafts = [
      { name: "env", type: "choice" as const, choices: ["dev", "prod"], label: "Environment" },
      { name: "count", type: "number" as const, default: "3" },
      { name: "token", type: "password" as const },
      { name: "msg", type: "text" as const },
    ];
    for (const d of drafts) {
      const [parsed] = parseVariables(formatVariable(d));
      expect(parsed).toMatchObject({ name: d.name, type: d.type, dynamic: false });
    }
    expect(formatVariable(drafts[0])).toBe("{{env:choice:dev,prod|Environment}}");
    expect(formatVariable(drafts[3])).toBe("{{msg}}");
  });

  it("drops the characters the parser splits on", () => {
    expect(formatVariable({ name: "a:b", type: "text", default: "x}y:z", label: "l|m" })).toBe("{{ab:text:xyz|lm}}");
  });
});

describe("replaceVariable", () => {
  it("rewrites every spelling of one variable and nothing else", () => {
    expect(replaceVariable("{{env}} {{env:text:x|E}} {{other}}", "env", "{{env:number}}"))
      .toBe("{{env:number}} {{env:number}} {{other}}");
  });
});

describe("unknownValues", () => {
  it("lists required built-ins with no value, ignoring ones that may be empty", () => {
    expect(unknownValues("cd {{terminal.cwd}} && {{clipboard}} {{connection.port}}", { "connection.port": "22", clipboard: "" }))
      .toEqual(["terminal.cwd"]);
  });
});
