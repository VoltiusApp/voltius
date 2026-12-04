import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import en from "@/i18n/locales/en/database.json";
import type { DbCondition, DbFilterOp } from "@/services/database";
import {
  arity, booleanValue, conditionLabel, hasFilter, joinList, newConditionId, NO_FILTER, operatorLabel, operatorsFor,
  splitList, typeCategory, valueProblem, whereChange,
} from "./filters";

const lookup = (key: string): string =>
  key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], en) as string;

const t = ((key: string, vars?: Record<string, string>) =>
  lookup(key).replace(/{{(\w+)}}/g, (_, name: string) => vars?.[name] ?? "")) as unknown as TFunction;

const column = (op: DbFilterOp, name: string, ...values: string[]): DbCondition =>
  ({ kind: "column", id: "x", column: name, op, values });

describe("typeCategory", () => {
  it.each([
    ["int4", "integer"], ["bigint", "integer"], ["numeric(10,2)", "decimal"], ["tinyint", "integer"],
    ["int unsigned", "integer"], ["bit", "boolean"], ["boolean", "boolean"], ["uniqueidentifier", "uuid"],
    ["jsonb", "json"], ["bytea", "binary"], ["character varying", "text"], ["varchar(20)", "text"],
    ["datetime2", "timestamp"], ["timestamp with time zone", "timestamp"], ["double precision", "float"],
    ["enum('a','b')", "text"], ["int4[]", "other"], ["interval", "other"], ["", "other"],
  ])("%s is %s", (type, expected) => {
    expect(typeCategory("postgres", type)).toBe(expected);
  });
});

describe("operatorsFor", () => {
  it("lets binary columns only test for null", () => {
    expect(operatorsFor("postgres", "bytea")).toEqual(["isNull", "isNotNull"]);
  });

  it("limits booleans to equality and null checks", () => {
    expect(operatorsFor("postgres", "bool")).toEqual(["eq", "ne", "isNull", "isNotNull"]);
  });

  it("offers text matching on text and lists on integers", () => {
    expect(operatorsFor("postgres", "text")).toEqual(expect.arrayContaining(["contains", "startsWith", "in", "between"]));
    expect(operatorsFor("postgres", "int4")).toEqual(expect.arrayContaining(["in", "between"]));
    expect(operatorsFor("postgres", "int4")).not.toContain("contains");
  });

  it("lets SQL Server's rowversion, spatial and variant columns only test for null, as Rust refuses the rest", () => {
    for (const type of ["timestamp", "rowversion", "geography", "geometry", "hierarchyid", "sql_variant"]) {
      expect(operatorsFor("mssql", type)).toEqual(["isNull", "isNotNull"]);
    }
    expect(operatorsFor("postgres", "timestamp")).toContain("between");
    expect(operatorsFor("mysql", "geometry")).toContain("contains");
  });

  it("reads the schema's MySQL and SQL Server type names", () => {
    expect(operatorsFor("mysql", "text")).toContain("contains");
    expect(operatorsFor("mysql", "int")).toEqual(expect.arrayContaining(["in", "between"]));
    expect(operatorsFor("mssql", "bit")).toEqual(["eq", "ne", "isNull", "isNotNull"]);
    expect(valueProblem("mysql", "int", "1.5")).toBe("database.filter.problem.wholeNumber");
  });

  it("returns a copy", () => {
    operatorsFor("postgres", "text").pop();
    expect(operatorsFor("postgres", "text")).toContain("isNotNull");
  });
});

describe("arity", () => {
  it("counts the values each operator takes", () => {
    expect(arity("isNull")).toBe(0);
    expect(arity("isNotNull")).toBe(0);
    expect(arity("eq")).toBe(1);
    expect(arity("contains")).toBe(1);
    expect(arity("between")).toBe(2);
    expect(arity("in")).toBe("list");
    expect(arity("notIn")).toBe("list");
  });
});

describe("booleanValue", () => {
  it("spells booleans per engine", () => {
    expect(booleanValue("postgres", true)).toBe("true");
    expect(booleanValue("postgres", false)).toBe("false");
    expect(booleanValue("mysql", false)).toBe("0");
    expect(booleanValue("mssql", true)).toBe("1");
    expect(booleanValue("sqlite", true)).toBe("1");
  });
});

describe("whereChange", () => {
  it("gives the trimmed text when it differs, null when only spacing changed", () => {
    expect(whereChange("  total > 50 ", "")).toBe("total > 50");
    expect(whereChange(" a = 1\n", "a = 1")).toBeNull();
    expect(whereChange("", "a = 1")).toBe("");
  });
});

describe("hasFilter", () => {
  it("is false for no filter and blank WHERE text", () => {
    expect(hasFilter(NO_FILTER)).toBe(false);
    expect(hasFilter({ conditions: [], whereText: "  \n" })).toBe(false);
  });

  it("is true with a condition or WHERE text", () => {
    expect(hasFilter({ conditions: [{ kind: "search", id: "a", text: "x" }], whereText: "" })).toBe(true);
    expect(hasFilter({ conditions: [], whereText: "id > 1" })).toBe(true);
  });

  it("freezes NO_FILTER", () => {
    expect(Object.isFrozen(NO_FILTER)).toBe(true);
    expect(Object.isFrozen(NO_FILTER.conditions)).toBe(true);
  });
});

describe("newConditionId", () => {
  it("never repeats", () => {
    expect(newConditionId()).not.toBe(newConditionId());
  });
});

describe("valueProblem", () => {
  it("wants whole numbers on integer columns", () => {
    expect(valueProblem("postgres", "int4", "42")).toBeNull();
    expect(valueProblem("postgres", "bigint", " -7 ")).toBeNull();
    expect(valueProblem("postgres", "int4", "1.5")).toBe("database.filter.problem.wholeNumber");
    expect(valueProblem("postgres", "int4", "abc")).toBe("database.filter.problem.wholeNumber");
  });

  it("wants numbers on decimal and float columns", () => {
    expect(valueProblem("postgres", "numeric(10,2)", "1.5")).toBeNull();
    expect(valueProblem("postgres", "float8", "1e3")).toBeNull();
    expect(valueProblem("postgres", "numeric", "1,5")).toBe("database.filter.problem.number");
    expect(valueProblem("postgres", "double precision", "x")).toBe("database.filter.problem.number");
  });

  it("does not judge other columns or blank values", () => {
    expect(valueProblem("postgres", "uuid", "not-a-uuid")).toBeNull();
    expect(valueProblem("postgres", "boolean", "maybe")).toBeNull();
    expect(valueProblem("postgres", "text", "anything")).toBeNull();
    expect(valueProblem("postgres", "int4", "")).toBeNull();
  });
});

describe("splitList", () => {
  it("splits on commas and trims", () => {
    expect(splitList("1, 2 ,3")).toEqual(["1", "2", "3"]);
  });

  it("keeps commas inside double quotes and unescapes doubled quotes", () => {
    expect(splitList('a, "b, c", "say ""hi"""')).toEqual(["a", "b, c", 'say "hi"']);
  });

  it("keeps quoted blanks and drops empty items", () => {
    expect(splitList('"", ,x,')).toEqual(["", "x"]);
    expect(splitList("")).toEqual([]);
  });
});

describe("joinList", () => {
  it("writes items back so splitList reads the same items", () => {
    const items = ["a", "b, c", 'say "hi"', "", " padded "];
    expect(joinList(items)).toBe('a, "b, c", "say ""hi""", "", " padded "');
    expect(splitList(joinList(items))).toEqual(items);
  });
});

describe("operatorLabel", () => {
  it("names comparisons by symbol and the rest by word", () => {
    expect(operatorLabel("ge", t)).toBe("≥");
    expect(operatorLabel("between", t)).toBe("between");
    expect(operatorLabel("isNotNull", t)).toBe("is not null");
  });
});

describe("conditionLabel", () => {
  it("writes comparisons with symbols", () => {
    expect(conditionLabel(column("eq", "status", "paid"), t)).toBe("status = paid");
    expect(conditionLabel(column("ne", "status", "paid"), t)).toBe("status ≠ paid");
    expect(conditionLabel(column("lt", "n", "5"), t)).toBe("n < 5");
    expect(conditionLabel(column("le", "n", "5"), t)).toBe("n ≤ 5");
    expect(conditionLabel(column("gt", "n", "5"), t)).toBe("n > 5");
    expect(conditionLabel(column("ge", "n", "5"), t)).toBe("n ≥ 5");
  });

  it("writes ranges, lists and null checks", () => {
    expect(conditionLabel(column("between", "amount", "1", "5"), t)).toBe("amount between 1 and 5");
    expect(conditionLabel(column("in", "id", "1", "2"), t)).toBe("id in (1, 2)");
    expect(conditionLabel(column("notIn", "id", "1", "2"), t)).toBe("id not in (1, 2)");
    expect(conditionLabel(column("isNull", "note"), t)).toBe("note is null");
    expect(conditionLabel(column("isNotNull", "note"), t)).toBe("note is not null");
  });

  it("writes text matches", () => {
    expect(conditionLabel(column("contains", "name", "ab"), t)).toBe("name contains ab");
    expect(conditionLabel(column("notContains", "name", "ab"), t)).toBe("name does not contain ab");
    expect(conditionLabel(column("startsWith", "name", "ab"), t)).toBe("name starts with ab");
    expect(conditionLabel(column("endsWith", "name", "ab"), t)).toBe("name ends with ab");
  });

  it("writes the any-column search", () => {
    expect(conditionLabel({ kind: "search", id: "s", text: "foo" }, t)).toBe('any column contains "foo"');
  });

  it("cuts values past 40 characters", () => {
    const long = "x".repeat(60);
    expect(conditionLabel(column("eq", "c", long), t)).toBe(`c = ${"x".repeat(40)}…`);
    expect(conditionLabel({ kind: "search", id: "s", text: long }, t)).toBe(`any column contains "${"x".repeat(40)}…"`);
  });
});
