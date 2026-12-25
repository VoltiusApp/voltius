import { expect, test } from "vitest";
import { agentKeyMaterial, agentKeyOf, resolveCredentials } from "./credentialLogic";

const KEY = "ssh-ed25519 AAAAC3Nza";
const secrets: Record<string, string> = { "password:c1": "pw", "key:c1": "PASTED", "passphrase:c1": "pp", "key:k1:private": "STORED", "identity:i1:password": "ipw" };
const resolve = (over: object) =>
  resolveCredentials({ id: "c1", username: "root", ...over }, async () => ({ username: "alice" }), async (k) => secrets[k] ?? null);

test("the format the backend parses", () => {
  expect(agentKeyMaterial({})).toBe("voltius-ssh-agent");
  expect(agentKeyMaterial({ key: KEY })).toBe(`voltius-ssh-agent\n${KEY}`);
});

test("agent material is told apart from a private key", () => {
  expect(agentKeyOf(agentKeyMaterial({ key: KEY }))).toBe(KEY);
  expect(agentKeyOf(agentKeyMaterial({}))).toBeNull();
  for (const other of [undefined, "", "-----BEGIN OPENSSH PRIVATE KEY-----\nvoltius-ssh-agent"]) expect(agentKeyOf(other)).toBeUndefined();
});

test("a host on the agent sends no stored key, and keeps its password as the fallback", async () => {
  expect(await resolve({ ssh_agent: { key: KEY } })).toEqual({ username: "root", password: "pw", privateKey: agentKeyMaterial({ key: KEY }) });
});

test("an identity or a keychain key set on the host goes before the agent", async () => {
  expect((await resolve({ ssh_agent: {}, key_id: "k1" })).privateKey).toBe("STORED");
  expect(await resolve({ ssh_agent: {}, identity_id: "i1" })).toMatchObject({ username: "alice", password: "ipw", privateKey: undefined });
});

test("a database host never asks the agent", async () => {
  expect((await resolve({ ssh_agent: {}, connection_type: "database" })).privateKey).toBeUndefined();
});
