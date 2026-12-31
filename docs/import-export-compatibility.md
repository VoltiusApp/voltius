# JSON export compatibility

A JSON backup written by any released Voltius build imports in the current one, encrypted or not. Nobody has to find and run an old build to get their hosts back. A link the old file never stored can't come back, but the import lists it as lost instead of reporting a clean restore.

## How it's checked

`src/services/import-export/fixtures/` holds files written by the releases themselves, not by hand. `scripts/export-fixtures/generate.mjs` extracts a release's `src/` with `git archive`, runs its own `buildBundle` over the vault in `fixtures/vault.ts` and saves three files:

- `<tag>.json`: everything in the vault.
- `<tag>-hosts.json`: the hosts alone, with their keys and identities left out (written as refs from v0.43.0 on).
- `<tag>-encrypted.json`: the full export in the encrypted envelope, password `fixture-password` (from v0.1.50 on, the first release with encrypted backups).

The vault has folders for hosts, keys, tunnels and snippets, a key with a certificate, an identity using that key, a snippet calling another snippet, three hosts (one jumping through another, one with a proxy, port knocking, pre/post-connect snippets and every host secret, one with its key stored on the host itself) and a port forwarding rule. Each field goes in only if the release's own types have it, so a fixture never holds a value that release couldn't have written. The secrets are fakes.

`compat.spec.ts` imports every file with today's code and checks that each object arrives with every field and secret the file carries, and that exactly the links that couldn't be restored are listed as lost.

Not covered: the settings blocks of non-SSH hosts (database, VNC, RDP, NetBird, Wake-on-LAN), saved database queries and team vault exports.

## What changed between releases

| From | Change in the file | Import today |
|---|---|---|
| v0.1.40 | First format. Hosts carry their own key, snippets a single `content`. | `content` becomes one script step |
| v0.1.41 | Hosts get a `connection_type`. | restored |
| v0.1.43 | Keys and identities get tags. | restored |
| v0.1.45 | Port forwarding rules get folders, a tunnel type, a bind host and a target host. | restored |
| v0.1.46 | Hosts get an icon. | restored |
| v0.1.50 | Hosts link a key through `_key_eid`, with the raw `key_id` next to it. Identities and keys export passwords and passphrases. Encrypted backups appear. | `_key_eid` is used |
| v0.4.0 | Persistent sessions. | restored |
| v0.7.0 | Legacy algorithms. | restored |
| v0.9.0 | Snippets carry `steps`. A call to another snippet holds the raw `snippet_id`. | a snippet with such a call is refused (counted as an error) rather than saved without it |
| v0.10.0 | Host notes. | restored |
| v0.16.0 | Snippet calls use `_eid`. Hosts carry pre/post-connect snippets as raw `pre_snippet_id` / `post_snippet_id`. | snippet calls restored, the hook snippets listed as lost |
| v0.20.0 | Shell integration. | restored |
| v0.42.0 | Linked keys and identities become opt-in. A host export without them keeps only the raw `key_id` and drops the identity link from the file. | the key listed as lost, the identity can't be known |
| v0.43.0 | `_pre_snippet_eid` / `_post_snippet_eid`, `keyRefs` and `identityRefs` replace the raw ids, and `key_id` is gone. Hosts get proxies. | restored, refs matched to the keys and identities already in the vault |
| v0.48.0 | Folders carry `color` and `icon`. | restored |
| v0.50.0 | Port knocking. | restored |
| v0.90.0 | Key certificates and TOTP secrets for hosts and identities. | restored |
| v0.93.0 | Sudo passwords. | restored |
| v0.101.0 | Automatic answers and their secrets on hosts, saved hosts on snippets. | restored |

Every other release writes the same files for the fixture vault as the one before it, so it has no fixture of its own. `pnpm gen:export-fixtures --drop-unchanged $(git tag --list 'v*' --sort=v:refname)` rebuilds the whole set and finds these releases again.

## Changing the format

`compat.spec.ts` snapshots the fields today's exporter writes. If a change moves that snapshot, the format changed:

1. Keep the existing fixtures importing. If older files have to be read differently, translate them in `fromJSON`, right after parsing, so the handlers only see the current shape. The older translations (snippet `content` to steps in the snippets handler, raw ids reported by `linkTo`) predate this rule and stay where they are. If the change alters what an existing field or link means, raise the schema version (below).
2. Add the new field or object to `fixtures/vault.ts`, or the next fixture can't show it, and update the snapshot.
3. Once the release that ships the change is out, add its fixture on `dev`:

   ```sh
   pnpm gen:export-fixtures vX.Y.Z
   ```

   Then add a row to the table above. If older files can't carry something new, add it to the expectations at the top of `compat.spec.ts`.

The generator runs a release's source with today's dependencies. That is safe for the exporter, which only maps objects and calls `JSON.stringify` and `@noble/ciphers`.

## Schema version

`version` is `EXPORT_SCHEMA_VERSION` in `formats.ts`, still 1.

- Raise it when a change alters or removes what an existing field or link means. Adding a field or a collection doesn't raise it: older builds ignore what they don't know.
- A newer build reads every older version, as checked by the fixtures.
- An older build imports a file with a higher version. What it knows arrives, and the review screen and the MCP import result warn that the backup comes from a newer Voltius and what that version added may be missing. The same warning shows for a file with the same version whose `app_version` is newer than the running build, since added fields don't raise the version.
- When an older build would import the new file wrongly rather than incompletely, the exporter also writes `min_reader_version` with the new version. Builds below it refuse the file and ask to update Voltius.

Builds released before this policy refuse anything but `version: 1`. Leave a few releases between shipping it and the first bump, so most installs read the new files.
