import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect, log, targets } from "./cdp.mjs";

const [app, out] = process.argv.slice(2);
const pages = await targets();
writeFileSync(join(out, `${app}-targets.json`), JSON.stringify(pages, null, 1));
log(app, "pages", pages.length, pages.map((p) => p.url).join(" "));
for (const [i, page] of pages.entries()) {
  const c = await connect(page, out, `${app}-p${i}`);
  await c.shot("first");
  const dom = { text: (await c.text())?.slice(0, 4000), inputs: await c.controls() };
  writeFileSync(join(out, `${app}-p${i}-dom.json`), JSON.stringify(dom, null, 1));
  c.close();
}
