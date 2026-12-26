// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { Terminal } from "@xterm/xterm";
import { __setTerminalCacheForTest, cursorAtPasswordPrompt } from "./useTerminal";

async function showing(output: string, cols = 80) {
  const terminal = new Terminal({ cols, rows: 5, allowProposedApi: true });
  await new Promise<void>((resolve) => terminal.write(output, resolve));
  __setTerminalCacheForTest(new Map([["s1", { terminal }]]) as never);
  return cursorAtPasswordPrompt("s1");
}

afterEach(() => __setTerminalCacheForTest(new Map()));

test("a password prompt names a password and leaves the cursor after a colon", async () => {
  for (const prompt of ["[sudo] password for deploy: ", "Password:", "Mot de passe : ", "请输入密码：", "[sudo] пароль для deploy: ", "Enter passphrase for key 'id_ed25519': "]) {
    expect(await showing(`one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n${prompt}`), prompt).toBe(true);
  }
});

test("a prompt wrapped onto the next row still counts", async () => {
  expect(await showing("[sudo] password for deploy: ", 20)).toBe(true);
  expect(await showing("Password:\r\n0123456789012345678901234567: ", 20)).toBe(false);
});

test("git log's pager and a question for the username do not count", async () => {
  for (const output of ["commit 1\r\n:", "Username for 'https://github.com': ", "Username for 'https://passwords.example.com': ", "web-01 login: ", "parola login: ", "Save password? [y/N]: "]) expect(await showing(output), output).toBe(false);
});

test("a shell prompt, an empty line and a full-screen program do not count", async () => {
  for (const output of ["root@web:~# ", "Password:\r\n", "\x1b[?1049hPassword:"]) expect(await showing(output), output).toBe(false);
  expect(cursorAtPasswordPrompt("gone")).toBe(false);
});
