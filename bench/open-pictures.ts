// Opening a note full of large screenshots (rule 17; docs/code-and-pictures-plan.md, section 2,
// item 9): from asking for the note to the pictures in view drawn, against the 200 ms open-a-note
// budget, with each picture fetched as it comes into view, as a preview at the column's width.
// The first open makes the previews, so it is told apart; the budget is for the opens after it.
//
// Usage: pnpm bench:pictures. Writes only to the system temp folder.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { startServer } from "@pompom/server";
import { memoryKeychain } from "@pompom/testkit";
import { chromium } from "playwright";
import sharp from "sharp";

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));
const BUDGET = 200;
const COUNT = 40;

const work = mkdtempSync(join(tmpdir(), "pompom-pictures-"));
const vault = join(work, "vault");
mkdirSync(join(vault, "Shots"), { recursive: true });
writeFileSync(join(vault, "Start.md"), "# Start\n\nA small note to open first.\n");
// A Retina screenshot's size, with detail enough that it does not shrink to nothing.
const noise = Buffer.alloc(2880 * 1800 * 3);
for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
const shot = join(work, "shot.png");
await sharp(noise, { raw: { width: 2880, height: 1800, channels: 3 } })
  .png({ compressionLevel: 1 })
  .toFile(shot);
const lines: string[] = [];
for (let i = 0; i < COUNT; i++) copyFileSync(shot, join(vault, "Shots", `Shot ${i}.png`));
writeFileSync(
  join(vault, "Screenshots.md"),
  `# Screenshots\n\n${Array.from({ length: COUNT }, (_, i) => `A step, ${i}.\n\n![[Shot ${i}.png]]\n`).join("\n")}`,
);
const server = await startServer({
  keychain: memoryKeychain() as unknown as Keychain,
  vault,
  cacheDir: join(work, "cache"),
  port: 0,
  webRoot: "apps/web/dist",
});
while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, bypassCSP: true });
let bytes = 0;
page.on("response", async (r) => {
  if (r.url().includes("/file/")) bytes += Number((await r.allHeaders())["content-length"] ?? 0);
});
try {
  await page.goto(server.signInUrl());
  const times: number[] = [];
  for (let i = 0; i < 7; i++) {
    await page.goto(`${server.url}/#/note/Start.md`);
    await page.locator(".live-editor .cm-content").waitFor();
    await page.waitForTimeout(300);
    bytes = 0;
    const t = (await page.evaluate(`(async () => {
      const t0 = performance.now();
      location.hash = "#/note/Screenshots.md";
      await new Promise((resolve) => {
        const look = () => {
          const shown = [...document.querySelectorAll(".live-editor img.cm-lp-image")].filter((im) => {
            const r = im.getBoundingClientRect();
            return r.bottom > 0 && r.top < innerHeight;
          });
          if (shown.length && shown.every((im) => im.complete && im.naturalWidth > 0)) requestAnimationFrame(() => resolve(null));
          else requestAnimationFrame(look);
        };
        look();
      });
      return performance.now() - t0;
    })()`)) as number;
    await page.waitForTimeout(300);
    const first = (await page.evaluate(
      `(() => { const im = document.querySelector(".live-editor img.cm-lp-image"); return im ? im.naturalWidth + " px wide, " + (im.src.includes("w=") ? "a preview" : "the original") : "none"; })()`,
    )) as string;
    if (i === 0) lines.push(`The first picture drawn: ${first}`);
    if (i === 0)
      lines.push(
        `First open, previews made: ${t.toFixed(0)} ms, ${(bytes / 1e6).toFixed(1)} MB of pictures fetched`,
      );
    else times.push(t);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)] as number;
  lines.push(
    `A note of ${COUNT} large screenshots: the pictures in view drawn in ${median.toFixed(0)} ms (median of ${times.length}, worst ${(times[times.length - 1] as number).toFixed(0)} ms), ${(bytes / 1e6).toFixed(1)} MB fetched ${median <= BUDGET ? "ok" : "OVER"}`,
  );
} finally {
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}
console.log(lines.join("\n"));
