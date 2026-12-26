import { describe, expect, it } from "vitest";
import { unsafeValues } from "./snippetShellSafety";

const name = (script: string, value: string) => unsafeValues(script, { "connection.name": value }).length > 0;

describe("unsafeValues", () => {
  it.each(["web-01", "web 1", "NAS - home", "10.0.0.1", "fe80::1%eth0", "データベース", "a_b.c,d+e@f:g=h~", "50%"])(
    "lets an ordinary name through anywhere: %s", (value) => {
      expect(name("echo {{connection.name}}", value)).toBe(false);
      expect(name('echo "{{connection.name}}"', value)).toBe(false);
    });

  it.each(["a;id", "a&id", "a|id", "a`id`", "$(id)", "a>b", "a\nid", "a\x1b[201~id", "a\"b", "a !id", "Bob's NAS", "Bob\u{2019}s NAS", "end\\", "-oProxyCommand=id"])(
    "refuses shell syntax, in quotes too: %j", (value) => {
      expect(name("echo {{connection.name}}", value)).toBe(true);
      expect(name('echo "{{connection.name}}"', value)).toBe(true);
      expect(name("echo '{{connection.name}}'", value)).toBe(true);
      expect(name("# {{connection.name}}", value)).toBe(true);
    });

  it.each(["web (prod)", "[prod] web", "web #1", "*", "watch out!", "web -rf"])("lets %s through only in quotes", (value) => {
    expect(name("echo {{connection.name}}", value)).toBe(true);
    expect(name('echo "== {{connection.name}} =="', value)).toBe(false);
    expect(name("echo '{{connection.name}}'", value)).toBe(false);
  });

  it("follows quotes past escapes, comments and other variables", () => {
    const value = "web (prod)";
    expect(name('echo "a \\" {{connection.name}}"', value)).toBe(false);
    expect(name('echo "a" {{connection.name}}', value)).toBe(true);
    expect(name("# don't\necho {{connection.name}}", value)).toBe(true);
    expect(name("echo {{note:text:it's}} {{connection.name}}", value)).toBe(true);
    expect(name("cd C:\\{{connection.name}}", value)).toBe(true);
  });

  it("refuses a space in a host or user name, where it would add an argument", () => {
    const values = { "connection.host": "h -v", "connection.username": "DOMAIN\\bob" };
    expect(unsafeValues("ssh {{connection.username}}@{{connection.host}}", values)).toEqual(["connection.host"]);
  });

  it("leaves the values the user gave alone", () => {
    expect(unsafeValues("{{cmd}} {{clipboard}}", { cmd: "a;b", clipboard: "a;b" })).toEqual([]);
  });
});
