import { describe, expect, it } from "vitest";
import type { FileEntry } from "./SFTPTypes";
import { flattenTree } from "./fileTreeCore";

const dir = (path: string): FileEntry => ({ name: path.split("/").pop()!, path, size: 0, isDir: true });
const file = (path: string): FileEntry => ({ name: path.split("/").pop()!, path, size: 1, isDir: false });
const byName = (list: FileEntry[]) => [...list].sort((a, b) => a.name.localeCompare(b.name));
const rows = (out: ReturnType<typeof flattenTree>) => out.rows.map((f) => `${"  ".repeat(out.depthOf.get(f.path)!)}${f.name}`);

describe("flattenTree", () => {
  const top = [dir("/etc/nginx/conf.d"), dir("/etc/nginx/sites-enabled"), file("/etc/nginx/nginx.conf")];
  const children = {
    "/etc/nginx/sites-enabled": [file("/etc/nginx/sites-enabled/default"), dir("/etc/nginx/sites-enabled/app"), file("/etc/nginx/sites-enabled/.hidden")],
    "/etc/nginx/sites-enabled/app": [file("/etc/nginx/sites-enabled/app/site.conf")],
    "/etc/nginx/conf.d": [file("/etc/nginx/conf.d/gzip.conf")],
  };

  it("lists expanded folders' arranged children one level deeper", () => {
    const arrange = (list: FileEntry[]) => byName(list.filter((f) => !f.name.startsWith(".")));
    const out = flattenTree(top, children, new Set(["/etc/nginx/sites-enabled", "/etc/nginx/sites-enabled/app"]), arrange);
    expect(rows(out)).toEqual(["conf.d", "sites-enabled", "  app", "    site.conf", "  default", "nginx.conf"]);
  });

  it("keeps a folder collapsed while its listing hasn't arrived, and hides a collapsed parent's open children", () => {
    const out = flattenTree(top, { "/etc/nginx/sites-enabled/app": children["/etc/nginx/sites-enabled/app"] }, new Set(["/etc/nginx/conf.d/missing", "/etc/nginx/sites-enabled/app", "/etc/nginx/conf.d"]), byName);
    expect(rows(out)).toEqual(["conf.d", "sites-enabled", "nginx.conf"]);
  });
});
