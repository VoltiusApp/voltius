// The vault every release fixture in this folder was exported from. Shared by the
// generator (scripts/export-fixtures), which runs a release's own exporter over it,
// and by compat.spec.ts. No imports, so it loads against any release's source.

export const FIXTURE_EXPORTED_AT = "2026-01-01T00:00:00.000Z";
export const FIXTURE_PASSWORD = "fixture-password";

// Recognisable fakes: a fixture never holds a real key.
export const FIXTURE_SECRETS: Record<string, string> = {
  "password:c-app": "fake-password-app",
  "proxy_password:c-app": "fake-proxy-password",
  "totp:c-app": "JBSWY3DPEHPK3PXP",
  "sudo_password:c-app": "fake-sudo-password",
  "knock_sequence:c-app": "7000,8000,9000",
  "key:c-legacy": "-----BEGIN OPENSSH PRIVATE KEY-----\nfake-inline-key\n-----END OPENSSH PRIVATE KEY-----",
  "passphrase:c-legacy": "fake-inline-passphrase",
  "key:k-deploy:private": "-----BEGIN OPENSSH PRIVATE KEY-----\nfake-deploy-key\n-----END OPENSSH PRIVATE KEY-----",
  "key:k-deploy:public": "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeDeployKey ops@example",
  "key:k-deploy:passphrase": "fake-key-passphrase",
  "identity:i-ops:password": "fake-password-ops",
  "identity:i-ops:totp": "KRSXG5CTMVRXEZLU",
};

/** Whether the release being exported knows `field` on `type` (an interface name, or "SnippetStep" with a step kind). */
export type FieldCheck = (type: string, field: string) => boolean;

/**
 * Store slices with one of everything, all linked to each other. Each field goes
 * in only if the release knows it: connections pass unknown fields straight into
 * the export, and a value a release never had would make its fixture a fake.
 */
export function fixtureVault(has: FieldCheck = () => true) {
  const at = FIXTURE_EXPORTED_AT;
  const base = { vault_id: "personal", created_at: at, updated_at: at, clocks: {} };
  const record = (type: string, id: string, fields: Record<string, unknown>) =>
    ({ ...base, id, ...Object.fromEntries(Object.entries(fields).filter(([field]) => has(type, field))) });
  const folder = (id: string, name: string, object_type: string, parent?: string) =>
    record("Folder", id, { name, object_type, parent_folder_id: parent, color: "#22c55e", icon: "lucide:server" });
  const steps = (...more: unknown[]) => [{ kind: "script", content: "echo hello" }, ...more];

  return {
    folders: [
      folder("f-servers", "Servers", "connection"),
      folder("f-prod", "Prod", "connection", "f-servers"),
      folder("f-keys", "Keys", "keychain"),
      folder("f-tunnels", "Tunnels", "port_forwarding"),
    ],
    snippetFolders: [folder("f-scripts", "Scripts", "snippet")],
    keys: [record("SshKey", "k-deploy", {
      name: "deploy", key_type: "ed25519", tags: ["ci"], folder_id: "f-keys",
      certificate: "ssh-ed25519-cert-v01@openssh.com AAAAFakeCertificate",
    })],
    identities: [record("Identity", "i-ops", { name: "ops", username: "ops", key_id: "k-deploy", tags: ["team"], folder_id: "f-keys" })],
    snippets: [
      record("Snippet", "s-hello", {
        name: "hello", description: "says hello", content: "echo hello", steps: steps(), folder_id: "f-scripts",
        tags: ["demo"], favorite: true, only_for_connection_tags: ["prod"], only_for_distros: ["debian"],
      }),
      record("Snippet", "s-deploy", {
        name: "release", content: "echo release",
        steps: has("SnippetStep", "snippet") ? steps({ kind: "snippet", snippet_id: "s-hello" }) : steps(),
        tags: [], favorite: false, only_for_connection_tags: [], only_for_distros: [],
      }),
    ],
    connections: [
      record("Connection", "c-bastion", {
        name: "bastion", host: "bastion.example.com", port: 22, username: "ops", auth_type: "key", tags: ["prod"],
        key_id: "k-deploy", folder_id: "f-servers", icon: "lucide:shield", notes: "jump host",
        agent_forwarding: true, legacy_algorithms: false,
      }),
      record("Connection", "c-app", {
        name: "app", host: "10.0.0.5", port: 2222, username: "deploy", auth_type: "password", tags: ["prod"],
        identity_id: "i-ops", folder_id: "f-prod", pre_snippet_id: "s-hello", post_snippet_id: "s-deploy",
        jump_hosts: [{ id: "j-1", connection_id: "c-bastion", host: "bastion.example.com", port: 22, username: "ops" }],
        pre_command: "uptime", post_command: "whoami", terminal_encoding: "utf-8",
        env_vars: [{ id: "e-1", key: "APP_ENV", value: "production" }],
        persist_session: true, shell_integration: true, connection_type: "ssh",
        proxy: { mode: "socks5", host: "proxy.example.com", port: 1080, username: "proxy" },
        port_knock: { enabled: true, delay_ms: 100 },
      }),
      // Its key lives on the host itself, the only way a host could have a key in the first releases.
      record("Connection", "c-legacy", { name: "legacy", host: "192.0.2.10", port: 22, username: "root", auth_type: "key", tags: [] }),
    ],
    pfRules: [record("PortForwardingRule", "p-db", {
      name: "db", local_port: 5432, remote_port: 5432, remote_host: "127.0.0.1", connection_ids: ["c-app"],
      // Not the defaults, which the exporter leaves out.
      tunnel_type: "remote", bind_host: "0.0.0.0", target_host: "db.internal", description: "postgres",
      folder_id: "f-tunnels", tags: [],
    })],
  };
}

export interface FixtureExport {
  enabled: Record<string, boolean>;
  includeRelatedCredentials: boolean;
}

/**
 * The exports written per release, by file suffix: everything, and the hosts
 * alone with their keys and identities left out (written as refs from v0.43.0).
 */
export const FIXTURE_EXPORTS: Record<string, FixtureExport> = {
  "": { enabled: { keys: true, identities: true, connections: true, snippets: true, portForwardingRules: true }, includeRelatedCredentials: true },
  "-hosts": { enabled: { keys: false, identities: false, connections: true, snippets: false, portForwardingRules: false }, includeRelatedCredentials: false },
};

/** Runs a `buildBundle`, today's or a release's, over the fixture vault. */
export async function exportFixture(
  buildBundle: (...args: never[]) => Promise<unknown>,
  { enabled, includeRelatedCredentials }: FixtureExport,
  has?: FieldCheck,
): Promise<Record<string, unknown>> {
  // Later releases added arguments; older ones ignore the extra ones.
  const build = buildBundle as unknown as (...args: unknown[]) => Promise<Record<string, unknown>>;
  const bundle = await build(enabled, fixtureVault(has), ["personal"], {}, () => true, { includeRelatedCredentials });
  return { ...bundle, exported_at: FIXTURE_EXPORTED_AT };
}
