import { spawn } from "node:child_process";
import { connect, frameTargets, log, sleep, targets } from "./cdp.mjs";

const [app, out, host, user, pass, exe] = process.argv.slice(2);
const TABS = 3;
const FILL = `1..20000 | % { "line $_ " + ('x' * 80) }`;
const HOST_KEY_BUTTONS = ["Not now", "Trust", "Accept", "Add and continue", "Connect anyway", "Yes"];

async function dismiss(c, labels) {
  for (const t of labels) if (await c.clickText(t, { exact: true })) await sleep(1500);
}

async function auth(c, i) {
  for (let s = 0; s < 20; s++) {
    for (const t of HOST_KEY_BUTTONS) if (await c.clickText(t)) await sleep(1500);
    if (await c.fillInput('input[type="password"]', pass)) {
      await c.enter();
      await sleep(2000);
      await c.clickText("Connect", { exact: true });
      await sleep(3000);
      for (const t of HOST_KEY_BUTTONS) if (await c.clickText(t)) await sleep(1500);
      return;
    }
    await sleep(1000);
  }
  log(app, `tab${i}: no password field, typing into the terminal`);
  await c.type(pass);
  await c.enter();
}

async function wizard(c, { pick = [], advance }, max = 15) {
  for (let n = 0; n < max; n++) {
    for (const t of pick) if (await c.clickText(t, { exact: true })) await sleep(800);
    let advanced = false;
    for (const t of advance) if (await c.clickText(t, { exact: true })) { advanced = true; await sleep(2000); break; }
    if (!advanced) return;
    await c.shot(`wizard${n}`);
  }
}

async function fill(c, i, term = c) {
  await sleep(6000);
  await c.shot(`tab${i}-connected`);
  if (!(await term.focusTerminal())) log(app, `tab${i}: no terminal found to focus`);
  await sleep(500);
  await c.type(FILL);
  await c.enter();
  await sleep(25000);
  await c.shot(`tab${i}-filled`);
}

async function quickConnect(c, { open, input, query }) {
  for (let i = 0; i < TABS; i++) {
    await open();
    await sleep(1500);
    await c.fillInput(input, query);
    await sleep(800);
    await c.enter();
    await sleep(3000);
    await c.shot(`tab${i}-auth`);
    await auth(c, i);
    await fill(c, i);
  }
}

const drivers = {
  async voltius(c) {
    await c.waitText("Get started", 60);
    await c.clickText("Get started");
    await sleep(4000);
    await dismiss(c, ["Not now", "Skip", "Close"]);
    await quickConnect(c, {
      open: () => c.key("k", "KeyK", 75, 2),
      input: 'input[placeholder^="Search hosts"]',
      query: `ssh ${user}@${host}`,
    });
  },
  async reach(c) {
    await wizard(c, { pick: ["Local only"], advance: ["Next", "Finish", "Done", "Get started", "Skip"] });
    await c.clickText("Initialize", { exact: true });
    await sleep(3000);
    await dismiss(c, ["Not now"]);
    await c.shot("setup");
    await quickConnect(c, {
      open: () => {},
      input: 'input[placeholder$="user@host"]',
      query: `${user}@${host}`,
    });
  },
  async termix(c) {
    for (let i = 0; i < 120 && (await c.find("Loading...", true)); i++) await sleep(1000);
    await c.shot("loaded");
    await wizard(c, { advance: ["Next", "Continue", "Finish", "Done", "Skip", "Get started"] }, 20);
    await c.shot("after-wizard");
    const filled = new Set();
    const frames = async () => {
      const found = [];
      for (const t of (await frameTargets()).filter((t) => !filled.has(t.id))) {
        const at = await c.evaluate(`(() => { const f = [...document.querySelectorAll("iframe")].find((f) => f.src === ${JSON.stringify(t.url)} && f.getBoundingClientRect().width > 0); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
        log(app, "iframe target", t.url, JSON.stringify(at));
        if (at) found.push([t.id, await connect(t, out, `${app}-frame`, { ...at, mouse: c.mouse })]);
      }
      return found;
    };
    for (let i = 0; i < TABS; i++) {
      await c.clickText("Quick Connect", { exact: true });
      await sleep(2500);
      await c.fillInput('input[placeholder="192.168.1.1 or example.com"]', host.replace(/\.1$/, `.${i + 1}`));
      await c.fillInput('input[placeholder="username"]', user);
      await c.fillInput('input[type="password"]', pass);
      await c.shot(`tab${i}-form`);
      await c.clickText("Connect to Terminal", { exact: true });
      await sleep(4000);
      await c.shot(`tab${i}-auth`);
      for (const t of HOST_KEY_BUTTONS) if (await c.clickText(t)) await sleep(1500);
      for (const [id, f] of await frames()) {
        for (const t of HOST_KEY_BUTTONS) if (await f.clickText(t)) await sleep(1500);
        if (await f.focusTerminal()) { await fill(c, i, f); filled.add(id); }
        f.close();
      }
    }
  },
  async tabby(c) {
    await dismiss(c, ["Close and never show again"]);
    await sleep(2000);
    for (let i = 0; i < TABS; i++) {
      spawn(exe, ["quickConnect", "ssh", `${user}@${host}`], { detached: true, stdio: "ignore" }).unref();
      await sleep(5000);
      await c.shot(`tab${i}-auth`);
      await auth(c, i);
      await fill(c, i);
    }
  },
};

const drive = drivers[app];
if (!drive) { log(app, "no driver"); process.exit(3); }
const [page] = await targets();
if (!page) { log(app, "no CDP target"); process.exit(2); }
const c = await connect(page, out, app);
try { await drive(c); } catch (e) { log(app, "driver failed", e.message); process.exitCode = 1; }
await c.shot("done");
c.close();
