// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { Terminal } from "@xterm/xterm";
import { __setTerminalCacheForTest, cursorAtColon } from "./useTerminal";

async function showing(output: string) {
  const terminal = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
  await new Promise<void>((resolve) => terminal.write(output, resolve));
  __setTerminalCacheForTest(new Map([["s1", { terminal }]]) as never);
  return cursorAtColon("s1");
}

afterEach(() => __setTerminalCacheForTest(new Map()));

test("a password prompt leaves the cursor after a colon, in any language", async () => {
  for (const prompt of ["[sudo] password for deploy: ", "Password:", "Mot de passe : ", "请输入密码："]) {
    expect(await showing(`one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n${prompt}`), prompt).toBe(true);
  }
});

test("a shell prompt, an empty line and a full-screen program do not count", async () => {
  for (const output of ["root@web:~# ", "Password:\r\n", "\x1b[?1049hPassword:"]) expect(await showing(output), output).toBe(false);
  expect(cursorAtColon("gone")).toBe(false);
});
