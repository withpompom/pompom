// Find and replace, step 7 (docs/find-replace-plan.md, section 5, "Speed"): Replace all in the
// bar, 1,000 matches in a note of about 100 KB, within 100 ms from the press to the frame that
// shows the new words; and the path where half the matches cannot be replaced (timed, kept under
// half a second, plan 4.3). Measured in a real browser (Playwright's Chromium, headless) on this
// Mac, the server and the editor as installed. Writes only to the system temp folder.
//
// Usage: pnpm bench:find-replace [rounds]  (5 by default; each round replaces there and back)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { startServer } from "@pompom/server";
import { memoryKeychain } from "@pompom/testkit";
import { chromium, type Page } from "playwright";

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));
/** BENCH_PROFILE=1: the page's own time by function, for each press (build unminified to read it). */
const PROFILE = process.env.BENCH_PROFILE === "1";
const ROUNDS = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 5);

/** About 100 KB: paragraphs with one match each, a list item every tenth, links, bold and code. */
function spreadNote(matches: number, word: string): string {
  const parts = ["# Spread", ""];
  for (let i = 0; i < matches; i++)
    parts.push(
      i % 10 === 5
        ? `- item ${i} with a ${word} and [a link](https://example.com/${i}) and more words here to fill`
        : `Paragraph ${i} has a ${word} in it, some **bold** words, \`code\` and filler text to reach size.`,
      "",
    );
  return `${parts.join("\n")}\n`;
}

/**
 * One paragraph of 500 lines, each `X wN X`: replaced by `- Y`, the X at a line's start would begin
 * a list and is left, the other kept, so half of 1,000 cannot be replaced. Then prose to 100 KB.
 */
function halfNote(): string {
  const para = Array.from({ length: 500 }, (_, i) => `X w${i} X`).join("\n");
  const filler =
    "World models let a robot plan inside a learned simulator. 世界模型让机器人在学到的模拟器里规划。";
  const parts = ["# Half", "", para, ""];
  for (let i = 0; Buffer.byteLength(parts.join("\n")) < 100 * 1024; i++) parts.push(`${filler} ${i}`, "");
  return `${parts.join("\n")}\n`;
}

const work = mkdtempSync(join(tmpdir(), "pompom-find-bench-"));
const vault = join(work, "vault");
mkdirSync(vault, { recursive: true });
const spread = spreadNote(1000, "cat");
writeFileSync(join(vault, "Spread.md"), spread);
writeFileSync(join(vault, "Half.md"), halfNote());
console.log(
  `Notes: Spread ${(Buffer.byteLength(spread) / 1024).toFixed(0)} KB, Half ${(Buffer.byteLength(halfNote()) / 1024).toFixed(0)} KB. Load ${loadavg()
    .map((l) => l.toFixed(1))
    .join(" ")}`,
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
page.on("pageerror", (e) => console.error(`page error: ${e.message}`));

const bar = {
  count: page.locator(".find-bar .find-count"),
  query: page.locator(".find-bar .find-query"),
  with: page.locator(".find-bar .find-with"),
  all: page.locator(".find-bar .find-replace-all"),
};

/** The press of Replace all to the first frame drawn with the note changed, in the page's clock. */
async function timedAll(p: Page): Promise<number> {
  // As a string: tsx's helpers are not on the page.
  await p.evaluate(`(() => {
    const v = document.querySelector(".live-editor").liveView;
    const before = v.state.doc;
    window.__rt = new Promise((done) => {
      document.addEventListener("click", (e) => {
        if (!e.target.closest(".find-replace-all")) return;
        const t0 = performance.now();
        const frame = () =>
          v.state.doc === before
            ? requestAnimationFrame(frame)
            : requestAnimationFrame(() => done(performance.now() - t0));
        requestAnimationFrame(frame);
      }, { capture: true, once: true });
    });
  })()`);
  const cdp = PROFILE ? await p.context().newCDPSession(p) : null;
  if (cdp) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    await cdp.send("Profiler.start");
  }
  await bar.all.click();
  const ms = (await p.evaluate(
    "Promise.race([window.__rt, new Promise((r) => setTimeout(() => r(-1), 15000))])",
  )) as number;
  if (cdp) {
    const { profile } = (await cdp.send("Profiler.stop")) as unknown as {
      profile: {
        nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount?: number }[];
        samples: number[];
        timeDeltas: number[];
      };
    };
    const self = new Map<string, number>();
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    profile.samples.forEach((id, i) => {
      const n = byId.get(id);
      if (!n) return;
      const f = n.callFrame;
      const key = `${f.functionName || "(anon)"} ${f.url.split("/").pop()}:${f.lineNumber}`;
      self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
    });
    for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 30))
      console.log(`      ${v.toFixed(1)} ms  ${k}`);
    await cdp.detach();
  }
  if (ms < 0) throw new Error(`Replace all changed nothing: the bar says "${await bar.count.innerText()}"`);
  return ms;
}

async function open(name: string) {
  await page.goto(`${server.url}/#/note/${encodeURIComponent(name)}`);
  await page.locator(".live-editor .cm-content").waitFor();
  await page.waitForTimeout(800);
  await page.locator(".live-editor .cm-content").click();
  await page.keyboard.press("ControlOrMeta+Alt+f");
  await bar.with.waitFor();
}

async function round(find: string, to: string, want: RegExp): Promise<number> {
  console.log(`  ${find} → ${to}`);
  await bar.query.fill(find);
  await bar.with.fill(to);
  await page.waitForFunction(
    () => /^1 of /.test(document.querySelector(".find-bar .find-count")?.textContent ?? ""),
    null,
    { timeout: 20_000 },
  );
  // Each match found again after the last change's pause, so Replace all is free.
  await page.waitForFunction(
    () => !(document.querySelector(".find-bar .find-replace-all") as HTMLButtonElement | null)?.disabled,
    null,
    { timeout: 20_000 },
  );
  const ms = await timedAll(page);
  await page
    .waitForFunction(
      (w) => new RegExp(w).test(document.querySelector(".find-bar .find-count")?.textContent ?? ""),
      want.source,
      { timeout: 20_000 },
    )
    .catch(async () => {
      throw new Error(`After Replace all the bar says "${await bar.count.innerText()}", not ${want}`);
    });
  console.log(`    ${ms.toFixed(0)} ms`);
  await page.waitForTimeout(500);
  return ms;
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return `median ${s[Math.floor(s.length / 2)]?.toFixed(0)} ms, worst ${s.at(-1)?.toFixed(0)} ms (${s.map((x) => x.toFixed(0)).join(", ")})`;
};

const out: string[] = [];
try {
  await page.goto(server.signInUrl());
  await open("Spread.md");
  const letters: number[] = [];
  const punct: number[] = [];
  for (let i = 0; i < ROUNDS; i++) {
    letters.push(await round("cat", "dog", /^Replaced 1000$/));
    letters.push(await round("dog", "cat", /^Replaced 1000$/));
  }
  for (let i = 0; i < ROUNDS; i++) {
    // Punctuation in the new words: every edit's block read again (plan, step 4, "every-edit path").
    punct.push(await round("cat", "c*t", /^Replaced 1000$/));
    punct.push(await round("c*t", "cat", /^Replaced 1000$/));
  }
  out.push(`Replace all, 1,000 matches, letters for letters: ${stats(letters)}`);
  out.push(`Replace all, 1,000 matches, punctuation in the new words: ${stats(punct)}`);
  await open("Half.md");
  const half: number[] = [];
  for (let i = 0; i < ROUNDS; i++) {
    half.push(await round("X", "```", /^Replaced \d+, \d+ left$/));
    // Back with the bar's Undo: the note as it was, all 1,000 there again.
    await page.locator(".find-bar .find-undo").click();
    await page.waitForTimeout(800);
  }
  out.push(`Replace all, 1,000 matches of which 500 cannot be replaced: ${stats(half)}`);
} finally {
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}
for (const l of out) console.log(l);
console.log(`Load after: ${loadavg().map((l) => l.toFixed(1)).join(" ")}`);
