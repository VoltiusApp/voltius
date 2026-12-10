import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = `const frames = (d, ox, oy) => [[d, ox, oy], ...[...d.querySelectorAll("iframe")].flatMap((f) => {
    try { const r = f.getBoundingClientRect(); return f.contentDocument ? frames(f.contentDocument, ox + r.x, oy + r.y) : []; } catch { return []; }
  })];`;

export const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

export async function targets(port = 9222, waitS = 90) {
  for (let i = 0; i < waitS; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const pages = list.filter((t) => t.type === "page" && !t.url.startsWith("devtools"));
      if (pages.length) return pages;
    } catch {}
    await sleep(1000);
  }
  return [];
}

export async function frameTargets(port = 9222) {
  try { return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === "iframe"); } catch { return []; }
}

export async function connect(target, out, prefix, offset) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise((r) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); log(prefix, "timeout", method); r({}); }, 15000);
    pending.set(id, (msg) => { clearTimeout(timer); r(msg); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const res = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res.result?.exceptionDetails) log("eval error", JSON.stringify(res.result.exceptionDetails).slice(0, 300));
    return res.result?.result?.value;
  };
  const mouse = async (x, y, button = "left") => {
    if (offset) return offset.mouse(x + offset.x, y + offset.y, button);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: 1 });
  };
  const find = (text, exact) => evaluate(`(() => {
    const want = ${JSON.stringify(text)}.toLowerCase();
    const ok = (e) => { const t = (e.innerText ?? e.value ?? "").trim().toLowerCase(); return ${exact ? "t === want" : "t.startsWith(want)"}; };
    ${FRAMES}
    for (const [d, ox, oy] of frames(document, 0, 0).reverse()) {
      const hits = [...d.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && ok(e); });
      for (const el of hits.reverse()) {
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        const top = d.elementFromPoint(x, y);
        if (top && (el.contains(top) || top.contains(el))) return { x: ox + x, y: oy + y };
      }
    }
    return null;
  })()`);
  const clickText = async (text, { exact = false, button = "left" } = {}) => {
    const pt = await find(text, exact);
    log(prefix, "click", JSON.stringify(text), pt ? "ok" : "missing");
    if (pt) await mouse(pt.x, pt.y, button);
    return !!pt;
  };
  const waitText = async (text, s = 30, opts) => {
    for (let i = 0; i < s; i++) { if (await find(text, opts?.exact)) return true; await sleep(1000); }
    log(prefix, "never saw", JSON.stringify(text));
    return false;
  };
  const key = async (k, code, vk, modifiers = 0, text) => {
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers, text });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
  };
  const focusTerminal = async () => {
    const pt = await evaluate(`(() => {
      ${FRAMES}
      for (const [d, ox, oy] of frames(document, 0, 0)) {
        const t = [...d.querySelectorAll(".xterm-screen")].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 50 && r.x >= 0).sort((a, b) => b.width * b.height - a.width * a.height)[0];
        if (t) return { x: ox + t.x + t.width / 2, y: oy + t.y + t.height / 2 };
      }
      return null;
    })()`);
    if (pt) await mouse(pt.x, pt.y);
    return !!pt;
  };
  const enter = () => key("Enter", "Enter", 13, 0, "\r");
  const type = (text) => send("Input.insertText", { text });
  let shotNo = 0;
  const shot = async (name) => {
    const res = await send("Page.captureScreenshot", { format: "png" });
    const file = join(out, `${prefix}-${String(++shotNo).padStart(2, "0")}-${name}.png`);
    if (res.result?.data) writeFileSync(file, Buffer.from(res.result.data, "base64"));
    writeFileSync(file.replace(/\.png$/, ".txt"), (await text()) ?? "");
    log(prefix, "shot", name);
  };
  const text = () => evaluate("document.body.innerText");
  const controls = () => evaluate(`[...document.querySelectorAll("input,textarea,select,button,[role=button],a")].filter((e) => e.getBoundingClientRect().width > 0)
    .map((e) => [e.tagName, e.type, e.name, e.id, e.placeholder, e.getAttribute("aria-label"), e.getAttribute("data-testid"), (e.innerText || e.value || "").trim().slice(0, 40)].join("|")).slice(0, 150)`);
  const fillInput = async (selector, value, { click = true } = {}) => {
    const pt = await evaluate(`(() => {
      const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => { const r = e.getBoundingClientRect(); return ${click} ? r.width > 0 && r.height > 0 : true; });
      if (!e) return null; e.focus(); e.select?.(); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!pt) return false;
    log(prefix, "fill", selector);
    if (click) await mouse(pt.x, pt.y);
    await key("a", "KeyA", 65, 2);
    await type(value);
    return true;
  };
  await send("Runtime.enable");
  if (!offset) await send("Page.enable");
  return { focusTerminal, controls, send, evaluate, mouse, clickText, waitText, find, key, enter, type, shot, text, fillInput, close: () => ws.close() };
}
