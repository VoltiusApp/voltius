import type { LoginScript } from "@/types";
import { loginScriptFields, loginScriptIssue, normalizeLoginScripts } from "@/services/loginScripts";
import { encodeLoginSecrets } from "@/services/loginSecrets";
import { escapeRegExp } from "@/utils/escapeRegExp";
import type { ConnectionExport } from "../formats";

export type ImportedAnswers = Pick<ConnectionExport, "login_scripts" | "login_steps" | "login_secrets">;

const SEPARATOR = "\x1f";
// A backslash starts an escape such as a pause, which the automatic answers don't have.
// eslint-disable-next-line no-control-regex
const UNSUPPORTED = /[\\\x00-\x1f\x7f]/;
// The whole prompt, often without its first letter as in SecureCRT's own examples.
const USERNAME_PROMPT = /^\s*(((u?s)?er)?[ _-]?name|u?ser([ _-]?id)?|l?ogin([ _-]?(as|name|id))?)\s*:?\s*$/i;
// "assword>" ends like a shell prompt too, so the reply has to be one of these as well.
const SHELL_PROMPT = /^[^\s:]*[>#$%]\s*$/;
const PASSWORD_WORD = /pass|word|secret|ecret|pin|pw|key|code|token/i;
const HARMLESS_COMMAND = /^(en|ena|enable|exit|conf t|configure terminal|terminal length 0)$/i;

// Some devices take "name password" or "name/password" at the user name prompt.
const PLAIN_NAME = /^[^\s/,:;]+$/;

const sendsNoPassword = (expect: string, send: string) =>
  (USERNAME_PROMPT.test(expect) && PLAIN_NAME.test(send)) || (SHELL_PROMPT.test(expect) && !PASSWORD_WORD.test(expect) && HARMLESS_COMMAND.test(send));

/** The decrypted Logon Actions of a SecureCRT session as automatic answers: "hide, expect, send" for each step.
 *  Null when any step can't be carried over, because leaving one out would answer the wrong prompt.
 *  What a step sends counts as a password, unless it clearly is a user name or a harmless command. */
export function answersFromLogonActions(text: string, initialReturn: boolean): ImportedAnswers | null {
  const fields = text.split(SEPARATOR);
  if (fields.pop() !== "" || fields.length === 0 || fields.length % 3 !== 0) return null;
  const secrets = new Map<string, string>();
  const scripts: LoginScript[] = [];
  const add = (step: Omit<LoginScript, "id">) => {
    const id = crypto.randomUUID();
    scripts.push({ id, ...step });
    return id;
  };
  if (initialReturn) add({ expect: "", send: "", source: "enter" });
  for (let i = 0; i < fields.length; i += 3) {
    const [hide, expect, send] = fields.slice(i, i + 3);
    if (!/^\d+$/.test(hide) || !expect || UNSUPPORTED.test(expect) || UNSUPPORTED.test(send)) return null;
    const pattern = escapeRegExp(expect);
    if (!send) add({ expect: pattern, send: "", source: "enter" });
    else if (Number(hide) === 0 && sendsNoPassword(expect, send)) add({ expect: pattern, send });
    else secrets.set(add({ expect: pattern, send: "", source: "secret" }), send);
  }
  if (!normalizeLoginScripts(scripts) || scripts.some(loginScriptIssue)) return null;
  const login_secrets = encodeLoginSecrets(scripts, secrets);
  return { ...loginScriptFields(scripts), ...(login_secrets && { login_secrets }) };
}
