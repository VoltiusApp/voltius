export type VariableGroup = "host" | "terminal" | "time" | "clipboard" | "sudo";

/** target: differs per terminal, resolved at send time. shared: read once per run. sudo: never substituted as text. */
export type VariableScope = "target" | "shared" | "sudo";

export interface BuiltInVariable {
  value: string;
  group: VariableGroup;
  scope: VariableScope;
  descKey: string;
  /** Unknown is not the same as empty: a command is never sent with this left blank. */
  required?: true;
}

const desc = (key: string) => `snippets.form.dynamicVars.${key}`;

export const BUILT_IN_VARIABLES: BuiltInVariable[] = [
  { value: "connection.host", group: "host", scope: "target", descKey: desc("connectionHost") },
  { value: "connection.username", group: "host", scope: "target", descKey: desc("connectionUsername") },
  { value: "connection.name", group: "host", scope: "target", descKey: desc("connectionName") },
  { value: "connection.port", group: "host", scope: "target", descKey: desc("connectionPort"), required: true },
  { value: "connection.os", group: "host", scope: "target", descKey: desc("connectionOs"), required: true },
  { value: "terminal.cwd", group: "terminal", scope: "target", descKey: desc("terminalCwd"), required: true },
  { value: "terminal.selection", group: "terminal", scope: "shared", descKey: desc("terminalSelection"), required: true },
  { value: "date", group: "time", scope: "shared", descKey: desc("date") },
  { value: "datetime", group: "time", scope: "shared", descKey: desc("datetime") },
  { value: "time", group: "time", scope: "shared", descKey: desc("time") },
  { value: "timestamp", group: "time", scope: "shared", descKey: desc("timestamp") },
  { value: "uuid", group: "time", scope: "shared", descKey: desc("uuid") },
  { value: "clipboard", group: "clipboard", scope: "shared", descKey: desc("clipboard") },
  { value: "connection.sudo_password", group: "sudo", scope: "sudo", descKey: desc("connectionSudoPassword") },
];

export const VARIABLE_GROUPS: VariableGroup[] = ["host", "terminal", "time", "clipboard", "sudo"];

/** The variable's name in the text between `{{` and `}}`. */
export const variableName = (inner: string): string => inner.split("|")[0].split(":")[0].trim();

const SCOPE = new Map(BUILT_IN_VARIABLES.map((v) => [v.value, v.scope]));

export const builtInScope = (name: string): VariableScope | undefined => SCOPE.get(name);

const REQUIRED = new Set(BUILT_IN_VARIABLES.filter((v) => v.required).map((v) => v.value));

export const isRequiredBuiltIn = (name: string): boolean => REQUIRED.has(name);
