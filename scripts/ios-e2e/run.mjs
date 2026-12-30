// Drives the Voltius iOS app in the simulator: real taps through XCUITest,
// DOM reads through the WebView context. Every step leaves a screenshot and a
// DOM dump in OUT_DIR; a failing step is recorded and the run goes on, so one
// run reports every broken step at once.
//
// Env: APP_PATH (.app), UDID (booted simulator), OUT_DIR, SSH_PORT, SSH_USER,
//      SSH_PASSWORD, SSH_LOG_DIR (where ssh_server.py writes its logs).

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { remote } from "webdriverio";
import * as page from "./page.js";

const OUT = process.env.OUT_DIR;
const UDID = process.env.UDID;
const SSH = {
  host: "127.0.0.1",
  port: process.env.SSH_PORT,
  user: process.env.SSH_USER,
  password: process.env.SSH_PASSWORD,
  logs: process.env.SSH_LOG_DIR,
};
// STORE=1: the App Store screenshot run (see the store steps at the end).
const STORE = process.env.STORE === "1";
// VIDEO=1: the App Review screen recording, ending with the account steps against VOLTIUS_SERVER_URL.
const VIDEO = process.env.VIDEO === "1";
// TABS=1: the iPad layout pass — seed demo data, screenshot each tab and a wide
// sheet, assert the rail replaced the bottom bar, then stop. Needs a
// VITE_DEMO_SEED=1 build; runs on whatever UDID (an iPad) the job booted.
const TABS = process.env.TABS === "1";
// ROTATE=1: after the shell opens, rotate with a live session and check it survives,
// keeps its id and refits. Opt-in so the phone CI run is unchanged.
const ROTATE = process.env.ROTATE === "1";
const HOST_LABEL = STORE ? "prod-web" : VIDEO ? "review-server" : "e2e-local";
const MARKER = "voltius-e2e-ok";

fs.mkdirSync(OUT, { recursive: true });
const results = [];
let stepNo = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const driver = await remote({
  hostname: "127.0.0.1",
  port: 4723,
  path: "/",
  logLevel: "warn",
  connectionRetryTimeout: 15 * 60 * 1000,
  connectionRetryCount: 1,
  capabilities: {
    platformName: "iOS",
    "appium:automationName": "XCUITest",
    "appium:udid": UDID,
    "appium:app": process.env.APP_PATH,
    "appium:bundleId": "app.voltius",
    "appium:newCommandTimeout": 900,
    "appium:wdaLaunchTimeout": 15 * 60 * 1000,
    "appium:wdaConnectionTimeout": 15 * 60 * 1000,
    "appium:webviewConnectTimeout": 180000,
    "appium:fullContextList": true,
    "appium:connectHardwareKeyboard": false,
    "appium:autoAcceptAlerts": false,
    "appium:showSafariConsoleLog": true,
    // The recording must start at app launch, after the slow WebDriverAgent start.
    "appium:autoLaunch": !VIDEO,
  },
});

let recorder = null;
if (VIDEO) {
  recorder = spawn("xcrun", ["simctl", "io", UDID, "recordVideo", "--codec=h264", "--force", path.join(OUT, "app-review.mov")], { stdio: "inherit" });
  await sleep(3000);
  await driver.execute("mobile: launchApp", { bundleId: "app.voltius" });
}

// ---------------------------------------------------------------- contexts

let webContext = null;
let current = "NATIVE_APP";

async function toWeb(timeoutMs = 180000) {
  if (webContext && current === webContext) return;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const contexts = await driver.getContexts();
    const web = contexts.find((c) => {
      const id = typeof c === "string" ? c : c.id;
      return id.startsWith("WEBVIEW") && (typeof c === "string" || !c.bundleId || c.bundleId === "app.voltius");
    });
    if (web) {
      const id = typeof web === "string" ? web : web.id;
      if (id !== webContext) log("webview context", JSON.stringify(web));
      webContext = id;
      await driver.switchContext(id);
      current = id;
      return;
    }
    await sleep(2000);
  }
  throw new Error("no WEBVIEW context: is the WKWebView inspectable?");
}

async function toNative() {
  if (current === "NATIVE_APP") return;
  await driver.switchContext("NATIVE_APP");
  current = "NATIVE_APP";
}

async function web(fn, ...args) {
  await toWeb();
  try {
    return await driver.execute(fn, ...args);
  } catch (e) {
    // The page may have navigated or the context id changed: resolve it again once.
    current = "NATIVE_APP";
    webContext = null;
    await toWeb();
    return driver.execute(fn, ...args);
  }
}

// ---------------------------------------------------------------- evidence

function shot(name) {
  const file = path.join(OUT, `${name}.png`);
  try {
    execFileSync("xcrun", ["simctl", "io", UDID, "screenshot", file], { stdio: "ignore", timeout: 30000 });
  } catch (e) {
    log("screenshot failed", e.message);
  }
}

async function dump(name) {
  try {
    const d = await web(page.dumpPage);
    fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(d, null, 2));
    return d;
  } catch (e) {
    fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ error: String(e) }));
    return null;
  }
}

/** Shell output without escape sequences: CSI colors/cursor moves and OSC prompt marks
 *  (Debian's bash puts `ESC ] 133 ; C BEL` before a command's output). */
const plainShellOutput = (text) => text
  .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
  .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")
  .replace(/\r/g, "\n");

function sshLog(file) {
  try {
    return fs.readFileSync(path.join(SSH.logs, file), "utf8");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- actions

async function webviewOrigin() {
  await toNative();
  // An iPad can expose more than one WebView element (the app's and, for example,
  // the keyboard's); the visible one with the largest area is the app's.
  const views = await driver.$$("-ios class chain:**/XCUIElementTypeWebView");
  let best = null;
  for (const view of views) {
    const rect = await driver.getElementRect(view.elementId).catch(() => null);
    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
    if (!best || rect.width * rect.height > best.width * best.height) best = rect;
  }
  if (!best) throw new Error("no visible WebView element");
  return best;
}

/** Native tap at the centre of a CSS-pixel rect of the WebView. */
async function tapRect(rect) {
  const [x, y, w, h] = rect;
  // Rects are in layout-viewport CSS pixels; iOS may have zoomed the page (input
  // focus zoom), so map through the visual viewport's offset and size.
  const vv = await web(() => {
    const v = window.visualViewport;
    return v ? [v.offsetLeft, v.offsetTop, v.width, v.height] : [0, 0, innerWidth, innerHeight];
  });
  const origin = await webviewOrigin();
  // iOS zooms the page uniformly, so one factor maps both axes. Deriving y from
  // the heights would be wrong when the WebView is taller than the visual
  // viewport (an iPad window can end below the page's layout viewport).
  const scale = origin.width / vv[2];
  const px = Math.round(origin.x + (x + w / 2 - vv[0]) * scale);
  const py = Math.round(origin.y + (y + h / 2 - vv[1]) * scale);
  await driver.execute("mobile: tap", { x: px, y: py });
  return [px, py];
}

async function waitText(pattern, timeoutMs = 30000) {
  const re = new RegExp(pattern, "i");
  const end = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < end) {
    try {
      last = await web(() => document.body.innerText || "");
      if (re.test(last)) return true;
    } catch {
      /* page reloading */
    }
    await sleep(1000);
  }
  throw new Error(`text /${pattern}/ not shown after ${timeoutMs / 1000}s`);
}

async function tap(pattern, { timeoutMs = 20000, js = false } = {}) {
  const end = Date.now() + timeoutMs;
  let found = null;
  while (Date.now() < end && !found) {
    found = await web(page.findTarget, pattern);
    if (!found) await sleep(1000);
  }
  if (!found) throw new Error(`nothing matches /${pattern}/`);
  if (js) {
    await web(page.clickLastTarget);
    return `js-click <${found.tag}> "${found.text}"`;
  }
  const at = await tapRect(found.rect);
  return `tap <${found.tag}> "${found.text}" at ${at}`;
}

async function tapSel(selector) {
  const rect = await web(page.rectOf, selector);
  if (!rect) throw new Error(`no element ${selector}`);
  const at = await tapRect(rect);
  return `tap ${selector} at ${at}`;
}

async function fill(pattern, value) {
  await web(page.resetView);
  const found = await web(page.findInput, pattern);
  if (!found) throw new Error(`no input matches /${pattern}/`);
  await tapRect(found.rect);
  await sleep(400);
  await web(page.findInput, pattern);
  const ok = await web(page.setInputValue, value);
  if (!ok) throw new Error(`could not set /${pattern}/`);
  return `filled [${found.described}]`;
}

/** Taps keys of the iOS keyboard (letters, digits, space, "-", return). */
async function typeWithKeyboard(text) {
  await toNative();
  let layer = "letters";
  const press = async (name) => {
    // Key names follow the shift state ("e" or "E"); match either.
    const key = await driver.$(`-ios predicate string:type == "XCUIElementTypeKey" AND name ==[c] "${name}"`);
    if (!(await key.isExisting())) {
      const button = await driver.$(`-ios predicate string:type == "XCUIElementTypeButton" AND name == "${name}"`);
      if (!(await button.isExisting())) throw new Error(`no keyboard key "${name}"`);
      await button.click();
      return;
    }
    await key.click();
  };
  const toLayer = async (want) => {
    if (layer === want) return;
    await press("more");
    layer = want;
  };
  for (const ch of text) {
    if (ch === " ") await press("space");
    else if (ch === "\n") await press("Return").catch(() => press("return"));
    else if (/[a-z]/.test(ch)) { await toLayer("letters"); await press(ch); }
    else { await toLayer("numbers"); await press(ch); }
  }
  await toLayer("letters").catch(() => {});
}

async function optional(fn) {
  try {
    return await fn();
  } catch (e) {
    return `skipped (${e.message})`;
  }
}

// ---------------------------------------------------------------- steps

async function step(name, fn) {
  stepNo += 1;
  const id = `${String(stepNo).padStart(2, "0")}-${name}`;
  log("STEP", id);
  const started = Date.now();
  let status = "ok";
  let detail = "";
  try {
    // A hung WebDriver call must not eat the whole job: give up on the step.
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("step timed out after 4 min")), 4 * 60 * 1000);
    });
    detail = (await Promise.race([fn(), limit]).finally(() => clearTimeout(timer))) || "";
  } catch (e) {
    status = "FAILED";
    detail = e.message.split("\n")[0];
  }
  await sleep(1500);
  shot(id);
  try {
    const logs = await driver.getLogs("safariConsole");
    if (logs.length) fs.appendFileSync(path.join(OUT, "console.log"), `== ${id}\n${logs.map((l) => `${l.level} ${l.message}`).join("\n")}\n`);
  } catch {
    /* no console log type */
  }
  const d = await Promise.race([dump(id), sleep(30000).then(() => null)]);
  results.push({ id, status, detail, secs: Math.round((Date.now() - started) / 1000), text: d ? d.text.slice(0, 300) : "" });
  log(status, detail);
  fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
  return status === "ok";
}

await step("launch", async () => {
  await toWeb(240000);
  await waitText("Get started|Choose how|Unlock|Hosts", 240000);
  const d = await web(() => [navigator.userAgent, innerWidth, innerHeight]);
  return `webview up: ${d.join(" | ")}`;
});

await step("get-started", async () => {
  let r = await tap("Get started");
  // The welcome text itself says "hosts": wait for the app shell, not for words.
  const inApp = async (timeoutMs) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await web(() => !!document.querySelector("[data-mobile-tab], [data-mobile-add]"))) return true;
      await sleep(1000);
    }
    return false;
  };
  if (!(await inApp(10000))) {
    r += "; NATIVE TAP MISSED, js-click fallback";
    if (await web(page.findTarget, "Get started")) await web(page.clickLastTarget);
    if (!(await inApp(60000))) throw new Error(`${r}; still on the welcome screen`);
  }
  return r;
});

await step("dismiss-onboarding", async () => {
  // Possible one-off prompts (biometrics, what's new, tips): close them if present.
  const out = [];
  for (const p of ["Not now", "Skip", "Later", "Got it", "Close", "Dismiss", "Maybe later"]) {
    const found = await web(page.findTarget, `^${p}$`);
    if (found) out.push(await tap(`^${p}$`));
  }
  return out.join("; ") || "nothing to dismiss";
});

if (TABS && !STORE && !VIDEO) {
  // iPad: the shell is wide, so the rail replaces the bottom bar and sheets are dialogs.
  await step("ipad-seed", async () => {
    await toWeb();
    await driver.setTimeout({ script: 120000 });
    const seeded = await driver.execute(async () => {
      const f = window.__voltiusDemoSeed;
      if (!f) return "no __voltiusDemoSeed: build without VITE_DEMO_SEED=1?";
      if (localStorage.getItem("voltius-e2e-seeded") === "1") return "seeded already";
      const r = await f().catch((e) => `seed failed: ${e}`);
      if (/^seeded/.test(r)) localStorage.setItem("voltius-e2e-seeded", "1");
      return r;
    });
    if (!/^seeded/.test(seeded)) throw new Error(seeded);
    return seeded;
  });

  for (const [tab, name] of [["hosts", "ipad-hosts"], ["snippets", "ipad-snippets"], ["more", "ipad-more"], ["terminal", "ipad-terminal"], ["sftp", "ipad-sftp"]]) {
    await step(name, async () => {
      await toTabs();
      const r = await openTab(tab);
      await sleep(2000);
      return r;
    });
  }

  await step("ipad-sheet-dialog", async () => {
    await openTab("hosts");
    await sleep(1200);
    if (!(await web(page.rectOf, "[data-mobile-add]"))) throw new Error("hosts tab is not showing its add button");
    let r = await tapSel("[data-mobile-add]");
    await sleep(1500);
    const sheetMode = () => web(() => document.querySelector("[data-mobile-sheet]")?.getAttribute("data-mobile-sheet-mode") ?? null);
    let mode = await sheetMode();
    if (mode === null) {
      // The native tap can miss a FAB pinned to the bottom edge; click it from JS once.
      if (await web(page.rectOf, "[data-mobile-add]")) await web(page.clickLastTarget);
      r += "; js-click";
      await sleep(1500);
      mode = await sheetMode();
    }
    const handle = await web(() => !!document.querySelector("[data-mobile-sheet-handle]"));
    shot("10a-add-dialog");
    // Close it so the assertions below and later steps see the tabs.
    const closed = await web(() => {
      const scrim = document.querySelector("[data-mobile-sheet-scrim]");
      if (!scrim) return false;
      scrim.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return true;
    });
    await sleep(1500);
    if (mode !== "dialog") throw new Error(`sheet mode is ${mode}, expected dialog`);
    if (handle) throw new Error("wide sheet still renders the drag handle");
    return `${r}; mode=${mode}; scrim click ${closed ? "sent" : "missing"}`;
  });

  await step("ipad-host-edit", async () => {
    await openTab("hosts");
    await sleep(1000);
    if (!(await web(page.rectOf, "[data-mobile-add]"))) throw new Error("hosts tab is not showing its add button");
    await tapSel("[data-mobile-add]");
    await sleep(1200);
    const choice = await web(page.rectOf, "[data-add-choice=item]");
    if (!choice) throw new Error("add sheet did not open");
    await web(page.clickLastTarget); // the native tap can miss inside a dialog
    await sleep(1500);
    const r = await web(() => ({
      list: !!document.querySelector("[data-mobile-hosts]"),
      page: !!document.querySelector("[data-mobile-edit-form]"),
      inDetail: !!document.querySelector("[data-mobile-detail-column] [data-mobile-stack-page]"),
    }));
    if (!r.list) throw new Error(`the split list disappeared under a pushed page: ${JSON.stringify(r)}`);
    if (!r.page || !r.inDetail) throw new Error(`the editor did not open in the detail column: ${JSON.stringify(r)}`);
    shot("11a-host-edit");
    // Back to the list for the later steps.
    await web(page.rectOf, "[data-mobile-back]");
    await web(page.clickLastTarget);
    await sleep(1000);
    return JSON.stringify(r);
  });

  await step("ipad-layout", async () => {
    const r = await web(() => ({
      width: innerWidth,
      innerHeight,
      docHeight: document.documentElement.clientHeight,
      rootHeight: Math.round(document.getElementById("root")?.getBoundingClientRect().height ?? 0),
      shellHeight: Math.round(document.querySelector("[data-mobile-shell]")?.getBoundingClientRect().height ?? 0),
      visualHeight: Math.round(window.visualViewport?.height ?? 0),
      visualTop: Math.round(window.visualViewport?.offsetTop ?? 0),
      // What iOS reports for the home-indicator area, even when it is outside the viewport.
      safeBottom: (() => {
        const el = document.createElement("div");
        el.style.cssText = "position:fixed;padding-bottom:env(safe-area-inset-bottom);visibility:hidden";
        document.body.appendChild(el);
        const px = getComputedStyle(el).paddingBottom;
        el.remove();
        return px;
      })(),
      rail: !!document.querySelector("[data-mobile-rail]"),
      railTabs: document.querySelectorAll("[data-mobile-rail] [data-mobile-tab]").length,
      bottomBar: !!document.querySelector("[data-mobile-tab-bar]"),
      content: !!document.querySelector("[data-mobile-tab-content]"),
      // D1 split: the hosts list and the terminal detail column share the content row.
      direction: getComputedStyle(document.querySelector("[data-mobile-tab-content]")).flexDirection,
      listColumn: !!document.querySelector("[data-mobile-list-column]"),
      detailColumn: !!document.querySelector("[data-mobile-detail-column]"),
      listWidth: Math.round(document.querySelector("[data-mobile-list-column]")?.getBoundingClientRect().width ?? 0),
      detailWidth: Math.round(document.querySelector("[data-mobile-detail-column]")?.getBoundingClientRect().width ?? 0),
    }));
    if (!r.rail) throw new Error(`no navigation rail: ${JSON.stringify(r)}`);
    if (r.railTabs !== 5) throw new Error(`rail has ${r.railTabs} tabs`);
    if (r.bottomBar) throw new Error("bottom tab bar still rendered on a wide screen");
    if (r.direction !== "row" || !r.listColumn || !r.detailColumn) throw new Error(`hosts is not split: ${JSON.stringify(r)}`);
    const origin = await webviewOrigin();
    const win = await driver.getWindowRect().catch(() => null);
    return JSON.stringify({ ...r, webview: origin, window: win });
  });

  await step("ipad-landscape", async () => {
    await driver.setOrientation("LANDSCAPE");
    await sleep(2500);
    const r = await web(() => ({
      width: innerWidth,
      height: innerHeight,
      rail: !!document.querySelector("[data-mobile-rail]"),
      bottomBar: !!document.querySelector("[data-mobile-tab-bar]"),
      direction: getComputedStyle(document.querySelector("[data-mobile-tab-content]")).flexDirection,
    }));
    if (!r.rail || r.bottomBar) throw new Error(`landscape lost the rail: ${JSON.stringify(r)}`);
    if (r.direction !== "row") throw new Error(`landscape lost the split: ${JSON.stringify(r)}`);
    return JSON.stringify(r);
  });

  await step("ipad-portrait", async () => {
    await driver.setOrientation("PORTRAIT");
    await sleep(2500);
    const r = await web(() => ({ width: innerWidth, rail: !!document.querySelector("[data-mobile-rail]") }));
    if (!r.rail) throw new Error(`portrait lost the rail: ${JSON.stringify(r)}`);
    return JSON.stringify(r);
  });

  await finish();
  process.exit(0);
}

// Selectors follow MobileShell (same screens as Android): data-mobile-* attributes
// first, visible text as the fallback, so a desktop layout still gets a try.

await step("new-host", async () => {
  let r;
  if (await web(page.rectOf, "[data-mobile-add]")) {
    r = await tapSel("[data-mobile-add]");
    await sleep(1200);
    r += "; " + (await tapSel("[data-add-choice=item]").catch(() => tap("^New host$")));
  } else {
    r = await tap("New Host|New host|Add Host|Add host|Create host");
  }
  await waitText("Host / IP|Hostname|Host or IP|Address", 20000);
  return r;
});

await step("fill-host", async () => {
  const out = [];
  out.push(await optional(() => fill("^Label$|My Server", HOST_LABEL)));
  out.push(await fill("Host / IP|Hostname|Host or IP|Address|^Host$", SSH.host));
  out.push(await optional(() => fill("^Port$|Port", String(SSH.port))));
  out.push(await fill("Username|User", SSH.user));
  out.push(await fill("Password", SSH.password));
  return out.join("; ");
});

await step("save-host", async () => {
  // The mobile host editor autosaves: wait out the debounce, then go back.
  await sleep(2500);
  const reset = await web(page.resetView);
  await sleep(1200);
  let r = `page was scrolled by ${JSON.stringify(reset.scrolledBy)}; `;
  if (await web(page.rectOf, "[data-mobile-back]")) r += await tapSel("[data-mobile-back]");
  else r += await tap("^(Save|Create|Add|Add host|Save host|Done)$");
  await sleep(1500);
  const text = await web(() => document.body.innerText || "");
  if (/Leave without saving|Discard changes/i.test(text)) {
    r += "; exit guard shown: " + (await tap("^Save$|Keep editing"));
  }
  // Back on the hosts list: the host row exists and the editor is gone.
  const onList = () => web(() => !!document.querySelector("[data-mobile-hosts] [data-mobile-host]") &&
    !document.querySelector("[data-mobile-edit-form]"));
  for (let i = 0; i < 4; i++) {
    if (await onList()) return r;
    await sleep(1000);
  }
  // The native tap missed (page zoomed / scrolled by iOS): click it from JS and say so.
  r += "; NATIVE TAP MISSED, js-click fallback";
  if (await web(page.rectOf, "[data-mobile-back]")) await web(page.clickLastTarget);
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (await onList()) return r;
    await sleep(1000);
  }
  throw new Error(`${r}; still in the host editor`);
});

async function hideKeyboard() {
  await web(page.resetView);
  try {
    await toNative();
    if (await driver.isKeyboardShown()) await driver.execute("mobile: hideKeyboard", { keys: ["Done", "done", "Return"] });
  } catch {
    /* no keyboard */
  }
  await sleep(800);
  const h = await web(() => (window.visualViewport ? Math.round(visualViewport.height) : innerHeight));
  return `viewport height ${h}`;
}

await step("connect", async () => {
  const kb = await hideKeyboard();
  const row = "[data-mobile-hosts] [data-mobile-host] > button";
  let r = (await web(page.rectOf, row)) ? await tapSel(row) : await tap(HOST_LABEL);
  r = `${kb}; ${r}`;
  await sleep(1500);
  shot("07a-after-host-tap");
  // Latency pings also open TCP connections; only an auth attempt means "connect".
  await sleep(5000);
  if (!/AUTH_BEGIN/.test(sshLog("ssh-events.log"))) {
    r += "; NATIVE TAP MISSED, js-click fallback";
    if (await web(page.rectOf, row)) {
      await web(page.clickLastTarget);
    } else {
      r += "; " + (await optional(() => tap(HOST_LABEL, { js: true })));
    }
  }
  const end = Date.now() + 45000;
  while (Date.now() < end) {
    const text = await web(() => document.body.innerText || "");
    if (/fingerprint|unknown host|authenticity|trust this|host key/i.test(text)) {
      r += "; host-key prompt: " + (await tap("^(Trust|Accept|Trust & connect|Connect|Continue|Yes|Add and connect)$"));
    }
    if (/PTY_OPEN/.test(sshLog("ssh-events.log"))) return `${r}; shell open`;
    await sleep(1500);
  }
  const ev = sshLog("ssh-events.log").trim().split("\n").slice(-6).join(" / ");
  throw new Error(`no shell after 45s (server: ${ev || "no event"})`);
});

await step("type-command", async () => {
  const rect = await web(page.terminalRect);
  if (!rect) throw new Error("no terminal on screen");
  await tapRect(rect);
  await sleep(1500);
  let how = "native keyboard";
  try {
    await toNative();
    const shown = await driver.isKeyboardShown();
    how = `keyboard ${shown ? "shown" : "NOT SHOWN after tapping the terminal"}`;
    if (shown) {
      // Presses the on-screen keyboard keys one by one, like a user.
      await typeWithKeyboard(`echo ${MARKER}\n`);
      how += "; typed on the system keyboard";
    }
  } catch (e) {
    how += `; native typing failed (${e.message.split("\n")[0]})`;
  }
  shot("08a-after-typing");
  await sleep(3000);
  if (!sshLog("ssh-pty-input.log").includes(`echo ${MARKER}`)) {
    // Native typing can stop mid-word when this keyboard lacks a key (an iPad's
    // space bar can be unnamed): clear the line so the retype is not prefixed.
    await web(page.typeInTerminal, "\u0015");
    await sleep(300);
    how += "; fallback " + (await web(page.typeInTerminal, `echo ${MARKER}\r`));
    await sleep(3000);
  }
  return how;
});

await step("check-output", async () => {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const out = plainShellOutput(sshLog("ssh-pty-output.log"));
    if (out.split("\n").some((l) => l.trim() === MARKER)) {
      const rows = await web(() => [...document.querySelectorAll(".xterm-rows > div")].map((d) => d.textContent).join("\n"));
      const onScreen = rows ? (rows.includes(MARKER) ? "visible in DOM rows" : "not in DOM rows") : "WebGL renderer (see screenshot)";
      return `shell printed ${MARKER}; ${onScreen}`;
    }
    await sleep(1000);
  }
  throw new Error(`shell never printed ${MARKER} (input seen: ${JSON.stringify(sshLog("ssh-pty-input.log").slice(-80))})`);
});

if (ROTATE) {
  await step("rotate-with-session", async () => {
    const read = () => web(() => {
      const active = document.querySelector("[data-mobile-session][data-active]");
      const screen = document.querySelector("[data-mobile-session][data-active] .xterm-screen");
      const r = screen?.getBoundingClientRect();
      return { id: active?.getAttribute("data-mobile-session") ?? null, width: r ? Math.round(r.width) : 0 };
    });
    const before = await read();
    if (!before.id || !before.width) throw new Error(`no live terminal to rotate: ${JSON.stringify(before)}`);
    await driver.setOrientation("LANDSCAPE");
    await sleep(3500);
    const landscape = await read();
    await driver.setOrientation("PORTRAIT");
    await sleep(3000);
    const back = await read();
    if (landscape.id !== before.id || back.id !== before.id) {
      throw new Error(`session id changed across rotation: ${JSON.stringify({ before, landscape, back })}`);
    }
    if (landscape.width <= before.width) throw new Error(`terminal did not widen in landscape: ${JSON.stringify({ before, landscape })}`);
    if (back.width !== before.width) throw new Error(`terminal did not return to its portrait width: ${JSON.stringify({ before, back })}`);
    return JSON.stringify({ id: before.id, portrait: before.width, landscape: landscape.width });
  });
}

await step("open-sftp", async () => {
  // Mobile: terminal top bar "Panels" → SFTP; else the SFTP tab, then pick the host.
  let r;
  try {
    await hideKeyboard();
    r = await tap("^Panels$");
    await sleep(1500);
    if (!(await web(page.rectOf, "[data-mobile-panel=sftp]"))) {
      r += "; NATIVE TAP MISSED, js-click fallback";
      await web(page.findTarget, "^Panels$");
      await web(page.clickLastTarget);
      await sleep(1500);
    }
    const before = sshLog("ssh-events.log").length;
    // The panel row has a stable attribute; matching the label by text would pick the
    // wide rail's SFTP tab first on an iPad and skip the panel for this session.
    r += "; " + (await tapSel("[data-mobile-panel=sftp]"));
    await sleep(4000);
    if (!/SFTP_OPEN/.test(sshLog("ssh-events.log").slice(before))) {
      r += "; NATIVE TAP MISSED, js-click fallback";
      if (await web(page.rectOf, "[data-mobile-panel=sftp]")) await web(page.clickLastTarget);
    }
  } catch {
    r = await tapSel("[data-mobile-tab=sftp]").catch(() => tap("^SFTP$|Files|Open SFTP"));
    await sleep(1500);
    r += "; " + (await optional(() => tap(HOST_LABEL)));
  }
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    if (/SFTP_OPEN/.test(sshLog("ssh-events.log"))) return `${r}; SFTP session opened`;
    await sleep(1500);
  }
  throw new Error(`${r}; no SFTP session on the server`);
});

/** First native element matching an XCUITest predicate, or null. */
async function nativeFind(predicate, timeoutMs = 15000) {
  await toNative();
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const el = await driver.$(`-ios predicate string:${predicate}`);
    // An element looked up before it existed has no elementId: fetch it again once it does.
    if (await el.isExisting()) return el.elementId ? el : driver.$(`-ios predicate string:${predicate}`);
    await sleep(1000);
  }
  return null;
}

if (!STORE && !VIDEO) {
  await step("sftp-upload", async () => {
    // The Upload action opens WKWebView's file input: iOS offers Photo Library / Choose Files.
    const out = [await tapSel("[data-sftp-create]")];
    await sleep(1000);
    out.push(await tapSel('[data-sftp-action="upload"]'));
    await sleep(3000);
    await toNative();
    fs.writeFileSync(path.join(OUT, "upload-picker.xml"), await driver.getPageSource());
    const library = await nativeFind('label ==[c] "Photo Library" OR name ==[c] "Photo Library"');
    if (!library) throw new Error(`${out.join("; ")}; no system picker (see upload-picker.xml)`);
    await library.click();
    out.push("Photo Library");
    // The photos picker runs out of process: its thumbnails report visible=false, so tap their frame.
    const photo = await nativeFind('type == "XCUIElementTypeImage" AND name == "PXGGridLayout-Info"', 60000);
    fs.writeFileSync(path.join(OUT, "upload-photos.xml"), await driver.getPageSource());
    if (!photo) throw new Error(`${out.join("; ")}; no photo to pick (see upload-photos.xml)`);
    const at = await driver.getElementRect(photo.elementId);
    await driver.execute("mobile: tap", { x: Math.round(at.x + at.width / 2), y: Math.round(at.y + at.height / 2) });
    out.push(`picked "${await photo.getAttribute("label")}"`);
    await sleep(1500);
    const done = await nativeFind('type == "XCUIElementTypeButton" AND label IN {"Done", "Add"} AND enabled == 1', 10000);
    if (!done) throw new Error(`${out.join("; ")}; the picker did not take the photo`);
    await done.click();
    out.push("Done");
    const before = sshLog("ssh-events.log");
    const end = Date.now() + 90000;
    while (Date.now() < end) {
      const written = sshLog("ssh-events.log").slice(before.length).match(/SFTP_WRITE (.*)/);
      if (written) return `${out.join("; ")}; uploaded ${written[1]}`;
      await sleep(2000);
    }
    throw new Error(`${out.join("; ")}; nothing written on the server`);
  });
}

// ---------------------------------------------------------------- store

/** Taps a bottom-bar tab, falling back to a JS click if the tap misses. */
async function openTab(id) {
  await hideKeyboard();
  const sel = `[data-mobile-tab="${id}"]`;
  // Session and panel pages hide the bottom bar: go back until it shows.
  for (let i = 0; i < 4 && !(await web(page.rectOf, sel)); i++) {
    if (await web(page.rectOf, "[data-mobile-back]")) await web(page.clickLastTarget);
    await sleep(1200);
  }
  let r = await tapSel(sel);
  await sleep(1500);
  const active = () => web((s) => {
    const el = document.querySelector(s);
    return !!el && (el.getAttribute("aria-selected") === "true" || el.getAttribute("data-active") !== null || el.className.includes("active"));
  }, sel);
  if (!(await active())) {
    await web(page.rectOf, sel);
    await web(page.clickLastTarget);
    r += "; js-click";
    await sleep(1500);
  }
  return r;
}

/** Leaves the session and panel pages for the tab screens. */
async function toTabs() {
  for (let i = 0; i < 4 && !(await web(page.rectOf, "[data-mobile-tab]")); i++) {
    const exit = (await web(page.rectOf, "[data-mobile-terminal-exit]")) || (await web(page.rectOf, "[data-mobile-back]"));
    if (exit) await web(page.clickLastTarget);
    await sleep(1500);
  }
}

const demoPrompt = (host) => String.raw`\[\e[1;32m\]deploy@${host}\[\e[0m\]:\[\e[1;34m\]~\[\e[0m\]$ `;

function storeShot(name) {
  const dir = path.join(OUT, "store");
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("xcrun", ["simctl", "io", UDID, "screenshot", path.join(dir, `${name}.png`)], { stdio: "ignore", timeout: 30000 });
}

if (STORE) {
  // Order follows where the e2e steps leave the app: on the SFTP panel, opened
  // from the prod-web terminal.
  await step("store-seed", async () => {
    await toWeb();
    await driver.setTimeout({ script: 120000 });
    // execute() waits for the promise the script returns (webdriverio 10 dropped executeAsync).
    const seeded = await driver.execute(async () => {
      const f = window.__voltiusDemoSeed;
      if (!f) return "no __voltiusDemoSeed: build without VITE_DEMO_SEED=1?";
      return f().catch((e) => `seed failed: ${e}`);
    });
    if (!/^seeded/.test(seeded)) throw new Error(seeded);
    return seeded;
  });

  await step("store-sftp", async () => {
    await hideKeyboard();
    if (!(await web(page.findTarget, "^SFTP$"))) throw new Error("not on the SFTP panel");
    await sleep(1500);
    storeShot("03-sftp");
    return "SFTP panel";
  });

  await step("store-terminal", async () => {
    // Back from the panel to the terminal.
    if (await web(page.rectOf, "[data-mobile-back]")) await web(page.clickLastTarget);
    await sleep(2000);
    if (!/PTY_OPEN/.test(sshLog("ssh-events.log"))) throw new Error("no shell on prod-web");
    if (!(await web(page.terminalRect))) throw new Error("no terminal on screen");
    const prompt = demoPrompt("prod-web");
    const cmds = [
      `export PS1='${prompt}' LSCOLORS=ExGxFxdxCxDxDxhbadExEx; cd "$DEMO_DIR"; clear`,
      "ls -lhG",
      "tail -n 6 logs/deploy.log",
      "df -h / | awk '{print $1, $2, $3, $4, $5}' | column -t",
    ];
    for (const c of cmds) {
      await web(page.typeInTerminal, `${c}\r`);
      await sleep(1500);
    }
    await hideKeyboard();
    await sleep(1500);
    storeShot("02-terminal");
    return "terminal";
  });

  for (const [tab, name] of [["snippets", "04-snippets"], ["more", "05-more"], ["hosts", "01-hosts"]]) {
    await step(`store-${tab}`, async () => {
      await toTabs();
      const r = await openTab(tab);
      await sleep(2500);
      storeShot(name);
      return r;
    });
  }
}

// ---------------------------------------------------------------- App Review video

if (VIDEO) {
  const account = {
    email: `review-${Date.now().toString(36)}@example.com`,
    password: `Review-${crypto.randomUUID().slice(0, 8)}-Pass1`,
    server: process.env.VOLTIUS_SERVER_URL,
  };
  const present = (selector) => web(page.rectOf, selector).then(Boolean);
  const waitFor = async (selector, timeoutMs = 20000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await present(selector)) return true;
      await sleep(1000);
    }
    return false;
  };
  /** Taps `selector`; if `until` does not show up, clicks it from JS. */
  const press = async (selector, until, timeoutMs = 6000) => {
    let r = await tapSel(selector);
    if (until && !(await waitFor(until, timeoutMs))) {
      if (await present(selector)) await web(page.clickLastTarget);
      r += "; js-click";
      if (!(await waitFor(until, 20000))) throw new Error(`${r}; ${until} never showed`);
    }
    await sleep(1200);
    return r;
  };
  const hasInput = (pattern) => web(page.findInput, pattern).then(Boolean);
  /** Taps the `pattern` text until `done()` holds, clicking it from JS if the native tap misses. */
  const tapUntil = async (pattern, done) => {
    let r = await tap(pattern);
    for (let i = 0; i < 4 && !(await done()); i++) await sleep(1000);
    if (!(await done())) {
      if (await web(page.findTarget, pattern)) await web(page.clickLastTarget);
      r += "; js-click";
      for (let i = 0; i < 10 && !(await done()); i++) await sleep(1000);
      if (!(await done())) throw new Error(`${r}; no effect`);
    }
    await sleep(1200);
    return r;
  };
  // Signing out lands on the welcome screen or, with a local vault left, on More.
  const signedOut = async (timeoutMs) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await present("[data-more-signin]")) return true;
      if (await web(() => /Choose how you want to use Voltius/.test(document.body.innerText))) return true;
      await sleep(1000);
    }
    return false;
  };
  const submitAuth = async () => {
    await hideKeyboard();
    const r = await tapSel("form button[type=submit]");
    const end = Date.now() + 60000;
    while (Date.now() < end) {
      if (!(await present("form button[type=submit]"))) return r;
      await sleep(1000);
    }
    const err = await web(() => document.querySelector("form [role=alert]")?.innerText ?? "");
    throw new Error(`${r}; form still open after 60 s ${err}`);
  };
  const useLocalServer = async () => {
    const field = "api\\.voltius\\.app";
    if (!(await hasInput(field))) await tapUntil("^Custom server URL$", () => hasInput(field));
    return fill(field, account.server);
  };

  await step("video-sftp", async () => {
    await sleep(3000);
    return "SFTP listing";
  });

  await step("video-terminal", async () => {
    if (await present("[data-mobile-back]")) await web(page.clickLastTarget);
    await sleep(1500);
    const prompt = demoPrompt("review-server");
    for (const c of [`export PS1='${prompt}'; cd "$DEMO_DIR"; clear`, "ls -F", "cat README.md", "tail -n 4 logs/deploy.log"]) {
      await web(page.typeInTerminal, `${c}\r`);
      await sleep(2500);
    }
    await hideKeyboard();
    await sleep(2000);
    return "commands run";
  });

  await step("account-register", async () => {
    await toTabs();
    await openTab("more");
    await sleep(1500);
    const out = [await press("[data-more-signin]", "form button[type=submit]")];
    out.push(await tapUntil("^Create account$", () => hasInput("^Confirm master password$")));
    out.push(await fill("^Email$", account.email));
    out.push(await fill("^Create master password$", account.password));
    out.push(await fill("^Confirm master password$", account.password));
    out.push(await useLocalServer());
    await sleep(1500);
    out.push(await submitAuth());
    return out.join("; ");
  });

  await step("account-sign-out", async () => {
    await sleep(2000);
    const out = [await press("[data-more-account]", "[data-account-signout]")];
    await sleep(1500);
    out.push(await press("[data-account-signout]", "[data-account-signout-confirm]"));
    // Sign-out wipes the local vault before the screen changes: never click twice.
    out.push(await tapSel("[data-account-signout-confirm]"));
    await sleep(2500);
    if (await web(page.findTarget, "^Erase and sign out$")) out.push(await tap("^Erase and sign out$"));
    if (!(await signedOut(60000))) {
      const mode = await web(() => window.__TAURI_INTERNALS__?.invoke("keychain_get", { key: "mode" }).catch((e) => `error ${e}`));
      throw new Error(`${out.join("; ")}; still signed in after 60 s (mode=${mode})`);
    }
    return out.join("; ");
  });

  await step("account-sign-in", async () => {
    const out = [(await present("[data-more-signin]"))
      ? await press("[data-more-signin]", "form button[type=submit]")
      : await tapUntil("^Sign in$", () => hasInput("^Email$"))];
    out.push(await fill("^Email$", account.email));
    out.push(await fill("^Master password$", account.password));
    out.push(await useLocalServer());
    await sleep(1500);
    out.push(await submitAuth());
    return out.join("; ");
  });

  await step("account-delete", async () => {
    await sleep(2000);
    await toTabs();
    if (!(await present("[data-more-account]"))) await openTab("more");
    await sleep(1500);
    const out = [await press("[data-more-account]", "[data-account-delete]")];
    await sleep(1500);
    out.push(await press("[data-account-delete]", "[data-delete-account-confirm-input]"));
    out.push(await fill("to confirm", account.email));
    await hideKeyboard();
    await sleep(1000);
    const rect = await web(() => {
      const input = document.querySelector("[data-delete-account-confirm-input]");
      for (let p = input?.parentElement; p; p = p.parentElement) {
        const b = [...p.querySelectorAll("button")].find((x) => /^Delete account$/.test(x.innerText.trim()) && !x.hasAttribute("data-account-delete"));
        if (b) {
          window.__e2eTarget = b;
          const r = b.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height];
        }
      }
      return null;
    });
    if (!rect) throw new Error("no Delete account button in the dialog");
    await tapRect(rect);
    if (!(await waitFor("[data-delete-account-done], [data-more-signin]", 15000))) {
      await web(page.clickLastTarget);
      out.push("js-click");
    }
    if (!(await waitFor("[data-delete-account-done], [data-more-signin]", 30000))) throw new Error("account not deleted");
    await sleep(3000);
    if (await present("[data-delete-account-done]")) out.push(await press("[data-delete-account-done]"));
    await sleep(3000);
    return out.join("; ");
  });

  recorder.kill("SIGINT");
  await new Promise((r) => recorder.once("exit", r));
}

// ---------------------------------------------------------------- report

async function finish() {
  const lines = [
    "# Voltius iOS simulator run",
    "",
    "| Step | Result | Time | Detail |",
    "| --- | --- | --- | --- |",
    ...results.map((r) => `| ${r.id} | ${r.status} | ${r.secs}s | ${r.detail.replace(/[\\|]/g, "\\$&")} |`),
    "",
  ];
  fs.writeFileSync(path.join(OUT, "summary.md"), lines.join("\n"));
  fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
  console.log(lines.join("\n"));
  await driver.deleteSession().catch(() => {});
}

await finish();
process.exit(0);
