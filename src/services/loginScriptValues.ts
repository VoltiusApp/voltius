import type { Connection, LoginScript, LoginScriptSource } from "@/types";
import { logFailure } from "@/lib/logger";
import type { ResolvedCredentials } from "@/services/credentialLogic";
import { resolveConnectionCredentials } from "@/services/credentials";
import type { LoginScriptStep } from "@/services/loginScripts";
import { decodeLoginSecrets } from "@/services/loginSecrets";
import { loginSecretsKey } from "@/services/teamVaultSecretKeys";
import { getSecret } from "@/services/vault";

/** Fills in the saved values a host's answers send. An answer whose value isn't there or can't be read
 *  is marked, so the run stops at it instead of pressing Enter at a password prompt.
 *  `signedInWith` is the login the session itself uses, which can differ from the host's saved one. */
export async function resolveLoginScripts(
  connection: Connection,
  scripts: LoginScript[],
  signedInWith?: Pick<ResolvedCredentials, "username" | "password">,
): Promise<LoginScriptStep[]> {
  const uses = (...sources: LoginScriptSource[]) => scripts.some((s) => s.source && sources.includes(s.source));
  const [creds, secrets] = await Promise.all([
    signedInWith ?? (uses("username", "password")
      ? resolveConnectionCredentials(connection).catch(logFailure("login scripts: saved login"))
      : undefined),
    uses("secret")
      ? getSecret(loginSecretsKey(connection.id)).then(decodeLoginSecrets).catch(logFailure("login scripts: saved secrets"))
      : undefined,
  ]);
  return scripts.map((script) => {
    if (!script.source || script.source === "enter") return script;
    // Undefined too for a source only a newer version knows.
    const value = {
      username: creds?.username,
      password: creds?.password,
      secret: secrets?.get(script.id),
    }[script.source];
    return value ? { ...script, send: value } : { ...script, missing: true };
  });
}
