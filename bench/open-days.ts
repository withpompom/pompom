// Opening a topic note that night filing has filed 300 passages into (docs/night-filing-plan.md,
// the gate: "a topic note of 300 entries opening within 200 ms"): from asking for the note to its
// "From your daily notes" section drawn, its month lines there and its entries in view rendered, once with
// the months before this one folded (as it opens) and once with every month open, the worst case,
// against the 200 ms open-a-note budget. Folded months are left out of the render (plan D14).
//
// Usage: pnpm bench:days. Writes only to the system temp folder.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { startServer } from "@pompom/server";
import { memoryKeychain } from "@pompom/testkit";
import { chromium } from "playwright";
import { readFeatures } from "../packages/core/src/features.ts";

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));
const BUDGET = 200;
/** Days with two filed passages each: 300 entries. */
const DAYS = 150;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const iso = (t: Date) =>
  `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;

const work = mkdtempSync(join(tmpdir(), "pompom-days-"));
const vault = join(work, "vault");
mkdirSync(join(vault, "Daily"), { recursive: true });
writeFileSync(join(vault, "Start.md"), "# Start\n\nA small note to open first.\n");
// 150 days over the last twelve months, two filed passages each, oldest first.
const now = new Date();
const section: string[] = [];
for (let i = DAYS - 1; i >= 0; i--) {
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Math.round((i * 360) / DAYS));
  const day = iso(t);
  const ids = [`a${i}`, `b${i}`];
  writeFileSync(
    join(vault, "Daily", `${day}.md`),
    `Fitted the soft fingers to the gripper again on day ${i}, and they held the cup. ^${ids[0]}\n\n` +
      `Ordered more silicone for the gripper's pads, the softer kind, number ${i}. ^${ids[1]}\n\n` +
      "Lunch, and the rest of the day.\n",
  );
  section.push(
    `### ${WEEKDAYS[t.getDay()]}, ${t.getDate()} ${MONTHS[t.getMonth()]} ${t.getFullYear()}`,
    "",
    ...ids.flatMap((id) => [`![[Daily/${day}#^${id}]]`, ""]),
  );
}
const topic = [
  "---",
  "days_section: From your daily notes",
  "---",
  "",
  "# Gripper",
  "",
  "The soft gripper project, and what the days said about it.",
  "",
  "## From your daily notes",
  "",
  ...section,
].join("\n");
writeFileSync(join(vault, "Gripper.md"), topic);
const server = await startServer({
  keychain: memoryKeychain() as unknown as Keychain,
  vault,
  cacheDir: join(work, "cache"),
  port: 0,
  webRoot: "apps/web/dist",
  // Night filing's piece on, whatever this Mac says: its section is what is timed.
  features: { ...readFeatures({}), "night-filing": true },
});
while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
const browser = await chromium.launch();
// Tall enough that, with a year of months folded above it, this month's first entry is in view.
const page = await browser.newPage({ viewport: { width: 1280, height: 1300 }, bypassCSP: true });
const lines: string[] = [`A topic note of ${DAYS * 2} entries over ${DAYS} days in twelve months:`];
try {
  await page.goto(server.signInUrl());
  for (const open of [false, true]) {
    await page.evaluate((months) => {
      const key = "pompom.daysOpen:Gripper.md";
      if (months.length) localStorage.setItem(key, JSON.stringify(months));
      else localStorage.removeItem(key);
    }, open ? Array.from({ length: 13 }, (_, k) => iso(new Date(now.getFullYear(), now.getMonth() - k, 1)).slice(0, 7)) : []);
    const times: number[] = [];
    for (let i = 0; i < 6; i++) {
      await page.goto(`${server.url}/#/note/Start.md`);
      await page.locator(".live-editor .cm-content").waitFor();
      await page.waitForTimeout(300);
      const t = (await page.evaluate(`(async () => {
        const t0 = performance.now();
        location.hash = "#/note/" + encodeURIComponent("Gripper.md");
        await new Promise((resolve) => {
          const look = () => {
            if (document.body.dataset.noteShown === "Gripper.md" && document.querySelector(".live-editor .cm-days-month") && document.querySelector(".live-editor .cm-lp-drawn .embed")) requestAnimationFrame(() => resolve(null));
            else requestAnimationFrame(look);
          };
          look();
        });
        return performance.now() - t0;
      })()`)) as number;
      // The first is the server's cold start for the note: not counted.
      if (i > 0) times.push(t);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] as number;
    lines.push(
      `  ${open ? "every month open" : "older months folded"}: opened and drawn in ${median.toFixed(0)} ms (median of ${times.length}, worst ${(times[times.length - 1] as number).toFixed(0)} ms) ${median <= BUDGET ? "ok" : "OVER"}`,
    );
  }
} finally {
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}
console.log(lines.join("\n"));
