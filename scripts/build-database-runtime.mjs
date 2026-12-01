import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const target = fileURLToPath(
  new URL("../database-jdbc/target/", import.meta.url),
);
const runtime = join(target, "runtime");
// Maven clean removes the old runtime when upgrading the JDK used for distribution.
if (!existsSync(runtime)) {
  const stage = mkdtempSync(join(target, "jlink-"));
  const executable = process.platform === "win32" ? "jlink.exe" : "jlink";
  const jlink = process.env.JAVA_HOME
    ? resolve(process.env.JAVA_HOME, "bin", executable)
    : executable;
  try {
    const result = spawnSync(
      jlink,
      [
        "--add-modules",
        "java.sql,java.naming,java.security.jgss,java.management,jdk.crypto.ec,jdk.charsets,jdk.unsupported,java.security.sasl,jdk.localedata",
        "--strip-debug",
        "--no-header-files",
        "--no-man-pages",
        "--output",
        join(stage, "image"),
      ],
      { stdio: "inherit" },
    );
    if (result.error || result.status !== 0)
      throw result.error ?? Error("jlink failed");
    renameSync(join(stage, "image"), runtime);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
