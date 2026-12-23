// The Captures tray and card's speed (docs/capture-step3-plan.md, section 5, Speed): on a generated
// vault (100,000 notes by default) with 200 captures waiting, timed inside the page in a real
// browser through the server:
//   1. the tray opening: from the click on its button to the frame that shows it, within one
//      frame (16.7 ms);
//   2. its fresh list: from the click to the frame that shows a capture sent just before, under
//      100 ms;
//   3. the card: from Enter on a row to the frame that shows the card, within one frame; and to
//      the frame that shows its answers (its own `capture show`), reported against 100 ms.
// Each is timed 20 times; the 95th percentile is held to its budget. Writes only to the system
// temp folder.
// Usage: pnpm bench:captures [100000]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Keychain, SearchIndex, Vault } from "@pompom/core";
import { startServer } from "@pompom/server";
import { generateVault, memoryKeychain } from "@pompom/testkit";
import { chromium, type Page } from "playwright";
import { readFeatures } from "../packages/core/src/features.ts";

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));

const sizes = (process.argv[2] ?? "100000").split(",").map(Number);
const WAITING = 200;
const ROUNDS = 20;
const FRAME = 1000 / 60;

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
};
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
let failed = false;
const line = (label: string, xs: number[], budget: number, held = true) => {
  const s = stats(xs);
  const ok = s.p95 <= budget;
  if (held && !ok) failed = true;
  console.log(
    `  ${label.padEnd(34)} p50 ${fmt(s.p50)} ms  p95 ${fmt(s.p95)} ms  max ${fmt(s.max)} ms  ${ok ? "ok" : held ? `OVER ${fmt(budget)} ms` : `over ${fmt(budget)} ms (reported)`}`,
  );
};

/** A capture sent as the terminal would, through the page's own session. */
const submit = (page: Page, text: string) =>
  page.evaluate(async (t) => {
    const r = await fetch("/api/capture/submit", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
      },
      body: JSON.stringify({ kind: "text", text: t }),
    });
    return ((await r.json()) as { id: string }).id;
  }, text);

const checking = (page: Page) =>
  page.evaluate(async () => {
    const r = await fetch("/api/capture/list", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
      },
      body: "{}",
    });
    const l = (await r.json()) as { captures: { privacy: string }[] };
    return l.captures.filter((c) => c.privacy === "checking").length;
  });

/**
 * Send a capture and, as soon as the server has taken it, click the tray's button: from the click
 * to the first frame showing the tray, and to the first frame showing that capture's row (the
 * list asked for afresh, the feed's message racing it). Gives up after 5 seconds.
 */
const openTray = (page: Page, text: string) =>
  page.evaluate(async (t) => {
    const r = await fetch("/api/capture/submit", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
      },
      body: JSON.stringify({ kind: "text", text: t }),
    });
    const { id } = (await r.json()) as { id: string };
    return new Promise<{ id: string; at: [number, number] }>((resolve, reject) => {
      const at: [number, number] = [-1, -1];
      const t0 = performance.now();
      (document.querySelector(".cap-button") as HTMLElement).click();
      const look = () => {
        const now = performance.now() - t0;
        if (at[0] < 0 && document.querySelector(".cap-panel")) at[0] = now;
        if (at[1] < 0 && document.querySelector(`.cap-row[data-capture="${id}"]`)) at[1] = now;
        if (at[0] >= 0 && at[1] >= 0) resolve({ id, at });
        else if (now > 5000) reject(new Error("the tray or its row never showed"));
        else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
  }, text);

/**
 * Wait, in the page, for the next real Enter and then for the frames showing the card and its
 * answers, timed from the key event's own time stamp. Call before the key is pressed; collect with
 * `cardShown`.
 */
const awaitCard = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { cardTimes?: Promise<[number, number]> };
    w.cardTimes = new Promise((resolve, reject) => {
      const heard = (e: KeyboardEvent) => {
          if (e.key !== "Enter") return;
          window.removeEventListener("keydown", heard, true);
          const t0 = e.timeStamp;
          const at: [number, number] = [-1, -1];
          const look = () => {
            const now = performance.now() - t0;
            if (at[0] < 0 && document.querySelector(".cap-card")) at[0] = now;
            if (at[1] < 0 && document.querySelector(".cap-card .cap-answers")) at[1] = now;
            if (at[0] >= 0 && at[1] >= 0) resolve(at);
            else if (now > 5000) reject(new Error("the card never showed"));
            else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
      };
      window.addEventListener("keydown", heard, true);
    });
  });
const cardShown = (page: Page) =>
  page.evaluate(() => (window as unknown as { cardTimes: Promise<[number, number]> }).cardTimes);

const browser = await chromium.launch();
try {
  for (const n of sizes) {
    const work = mkdtempSync(join(tmpdir(), `pompom-bench-captures-${n}-`));
    const vaultDir = join(work, "vault");
    const cache = join(work, "cache");
    try {
      generateVault({ out: vaultDir, notes: n, seed: 1 });
      let t = performance.now();
      const first = new SearchIndex(new Vault(vaultDir), cache);
      first.sync();
      first.close();
      console.log(
        `\n${n.toLocaleString()} notes, ${WAITING} captures waiting: index built in ${((performance.now() - t) / 1000).toFixed(1)} s`,
      );
      const server = await startServer({
        keychain: memoryKeychain() as unknown as Keychain,
        vault: vaultDir,
        cacheDir: cache,
        port: 0,
        webRoot: "apps/web/dist",
        features: { ...readFeatures({}), capture: true },
      });
      try {
        while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        // tsx names the functions it compiles with a helper the page does not have.
        await page.addInitScript("globalThis.__name = (f) => f;");
        await page.goto(server.signInUrl());
        await page.locator(".cap-button").waitFor();
        t = performance.now();
        for (let i = 0; i < WAITING; i++)
          await submit(page, `Waiting capture ${i}: notes about the gripper and its soft pads.`);
        while ((await checking(page)) > 0) await new Promise((r) => setTimeout(r, 200));
        console.log(`  sent and checked in ${((performance.now() - t) / 1000).toFixed(1)} s`);
        const opened: number[] = [];
        const fresh: number[] = [];
        const card: number[] = [];
        const answers: number[] = [];
        for (let round = 0; round < ROUNDS + 1; round++) {
          await page.goto(`${server.url}/#/`);
          await page.locator(".cap-button").waitFor();
          await page.waitForTimeout(300);
          // One sent just now: the list must be asked for afresh to show it.
          const { id, at } = await openTray(page, `Fresh capture ${round} for the gripper.`);
          const [o, f] = at;
          await page.locator(`.cap-row[data-capture="${id}"] .cap-open`).focus();
          await page.waitForTimeout(100);
          await awaitCard(page);
          await page.keyboard.press("Enter");
          const [c, a] = await cardShown(page);
          await page.keyboard.press("Escape");
          // The first round warms the page and the server: not counted.
          if (round === 0) continue;
          opened.push(o);
          fresh.push(f);
          card.push(c);
          answers.push(a);
        }
        line("tray open (click to frame)", opened, FRAME);
        line("fresh list (click to new row)", fresh, 100);
        line("card (Enter to frame)", card, FRAME);
        line("card's answers (Enter to frame)", answers, 100, false);
        await page.close();
      } finally {
        await server.close();
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
if (failed) {
  console.log("\nOver budget.");
  process.exitCode = 1;
}
