// Whiskers' browser harness: a throwaway vault and server, a browser, and notes opened in the page
// without reloading it (docs/hand-checks-plan.md, sections 2 and 3a). Kept apart from this Mac: a
// fresh temp folder for the vault and cache, the server on port 0, no keychain, no notifier.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Keychain, timeCloseStep } from "@pompom/core";
import { type RunningServer, startServer } from "@pompom/server";
import type { Browser, BrowserContext, Page } from "playwright";
import { expect } from "vitest";
import { readFeatures } from "../../../packages/core/src/features.ts";
import type { ModelTransport } from "../../../packages/core/src/models/call.ts";
import { writeTestPictures } from "../../../packages/testkit/src/pictures.ts";
import { closeAndWait } from "../../close-server.ts";
import { launchEngine, WEBKIT } from "../../engine.ts";
import { buildOnce } from "./build-once.ts";

const ROOT = join(import.meta.dirname, "../../..");

export interface Harness {
  vault: string;
  server: RunningServer;
  browser: Browser;
  context: BrowserContext;
  /** What the server logged as an error, so a failed request names its cause. */
  serverErrors: string[];
  close(): Promise<void>;
}

/** The newest change to the web app's own files and the packages it is built from. */
function newestSource(): number {
  let newest = 0;
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else newest = Math.max(newest, statSync(p).mtimeMs);
    }
  };
  walk(join(ROOT, "apps/web"));
  for (const pkg of readdirSync(join(ROOT, "packages"))) {
    const src = join(ROOT, "packages", pkg, "src");
    if (existsSync(src)) walk(src);
  }
  return newest;
}

/** What a check may add before the server starts: notes written into the vault, a model key and fake
 * model for Ask, and `prepare`, which changes the throwaway vault for a check that needs it in an unusual
 * state (a history Pompom cannot write, say). */
export interface HarnessOptions {
  notes?: Record<string, string>;
  /** A stand-in for the model provider; with it, an Anthropic key is in the keychain. */
  transport?: ModelTransport;
  prepare?: (vault: string) => void | Promise<void>;
  /** The built web app to serve, when a check changes it on disk while the server runs. */
  webRoot?: string;
  /**
   * Stand-ins the server takes for this Mac's own parts (Spotlight, the open panel), never the real
   * ones; and the pieces that are on, for a check of one that is off by default.
   */
  server?: Pick<
    Parameters<typeof startServer>[0],
    "spotlight" | "chooser" | "guardedFolders" | "features"
  >;
}

/** Builds the web app once per run, unless `POMPOM_WHISKERS_BUILT` says it is built (also for a
 * check that starts its own server, such as Close all's with grants made first). */
export function ensureWebBuilt(): void {
  if (!process.env.POMPOM_WHISKERS_BUILT)
    buildOnce({
      dir: join(ROOT, "node_modules/.cache/whiskers-build"),
      run: String(process.ppid),
      newest: newestSource(),
      build: () =>
        execFileSync("pnpm", ["--filter", "@pompom/web", "build"], {
          cwd: ROOT,
          stdio: ["ignore", "ignore", "pipe"],
        }),
      waitMs: 10 * 60_000,
    });
}

/** Builds the web app (unless `POMPOM_WHISKERS_BUILT` says it is built), starts a server and a browser. */
export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  ensureWebBuilt();
  const work = mkdtempSync(join(tmpdir(), "pompom-whiskers-"));
  const vault = join(work, "vault");
  cpSync(join(ROOT, "fixtures/sample-vault"), vault, { recursive: true, verbatimSymlinks: true });
  writeTestPictures(vault);
  for (const [path, text] of Object.entries(options.notes ?? {})) {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), text);
  }
  await options.prepare?.(vault);
  const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
  const keychain = {
    get: async (a: string) => (options.transport && a === "provider.anthropic" ? KEY : null),
    set: async () => {},
    delete: async () => false,
  };
  const serverErrors: string[] = [];
  const server = await startServer({
    log: (line) => {
      if (line.startsWith("Error in ")) serverErrors.push(line);
    },
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    webRoot: options.webRoot ?? join(ROOT, "apps/web/dist"),
    keychain: keychain as unknown as Keychain,
    notifyMac: async () => {},
    remindEvery: 3_600_000,
    features: readFeatures({}),
    ...(options.transport ? { transport: options.transport } : {}),
    ...options.server,
  });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  const browser = await launchEngine();
  // 1440 wide, a laptop's window: since the note's measure became 80ch (25 November 2026) the side
  // rail folds to its strip below about 1356 px of page, so at 1280 the rail's cards were hidden.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    try {
      localStorage.removeItem("pompom.mode");
      localStorage.setItem("pompom.left.open", "0");
    } catch {
      // No storage: nothing to clear.
    }
  });
  const first = await context.newPage();
  await first.goto(server.signInUrl());
  await first.close();
  return {
    vault,
    server,
    browser,
    context,
    serverErrors,
    async close() {
      await timeCloseStep("Whiskers browser close", () => browser.close());
      await timeCloseStep("Whiskers server close", () => closeAndWait(server));

      await timeCloseStep("Whiskers folder removal", () =>
        // Workers have exited; retain retries for transient filesystem locks on Windows.
        rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }),
      );
    },
  };
}

/** A page whose console errors, page errors and failed requests are kept. */
export interface Watched {
  page: Page;
  problems: string[];
}

export async function watchedPage(
  h: Harness,
  /** Run on the new page before it loads, for a route that must be in place from the start. */
  before?: (page: Page) => Promise<void>,
): Promise<Watched> {
  const page = await h.context.newPage();
  await before?.(page);
  const w: Watched = { page, problems: [] };
  page.on("console", (m) => {
    if (m.type() === "error") w.problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => {
    if (WEBKIT && / due to access control checks\.$/.test(e.message)) return;
    if (WEBKIT && e.message === "ResizeObserver loop completed with undelivered notifications.")
      return;
    w.problems.push(`error: ${e.message}`);
  });
  page.on("response", (r) => {
    const why =
      r.status() >= 500 && h.serverErrors.length
        ? ` (the server's last error: ${h.serverErrors.at(-1)})`
        : "";
    if (r.status() < 400) return;
    // Which note was not there: a render can race the move of its note (raced-render.ts).
    const asked = r.status() === 404 && r.url().endsWith("/api/render") && r.request().postData();
    let note = "";
    try {
      if (asked) note = ` for ${(JSON.parse(asked) as { note?: string }).note}`;
    } catch {
      // Not JSON: the problem is kept without the note's name.
    }
    w.problems.push(`status ${r.status()}: ${r.url()}${note}${why}`);
  });
  await page.goto(`${h.server.url}/`);
  // The page started and quiet before a check times anything: a first page on a loaded Mac took
  // over the 10 s a note's opening is given just to start (the opening check, cloud Mac, 21 and 22
  // November 2026: the editor not there yet, 2 runs in 18).
  await page.waitForFunction(() => "pompomSettled" in window, null, { timeout: 60_000 });
  await settled(page, 30_000);
  return w;
}

const hashOf = (path: string) => `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;

/** The editor's text. */
export const editorText = (page: Page) =>
  page.evaluate(() => {
    const v = (
      document.querySelector(".live-editor") as
        | (HTMLElement & { liveView?: { state: { doc: { toString(): string } } } })
        | null
    )?.liveView;
    return v ? v.state.doc.toString() : null;
  });

/** Writes a note, opens it in the page without a reload, and waits until it has settled. */
export async function openNote(h: Harness, page: Page, path: string, text: string): Promise<void> {
  writeFileSync(join(h.vault, path), text);
  await h.server.host.syncFiles([path]);
  await page.evaluate((hash) => {
    location.hash = hash;
  }, hashOf(path));
  // Longer on Windows beside other tests: in 4 of 19 whole runs (13 to 17 December 2026) the
  // page had its words only after 10 s there, then all of them, with nothing lost. Printed when it
  // is over 10 s, so a slow opening still shows; how fast a note opens has its own check.
  const asked = Date.now();
  const loaded = process.platform === "win32" && process.env.POMPOM_WHISKERS_ALONE !== "1";
  await expect.poll(() => editorText(page), { timeout: loaded ? 30_000 : 10_000 }).toBe(text);
  if (Date.now() - asked > 10_000)
    console.log(`openNote ${path} on ${process.platform}: ${Date.now() - asked} ms`);
  await settled(page);
}

/** Waits on the page's own settle signal (apps/web/src/settle.ts); fails past its deadline. */
export async function settled(page: Page, ms = 10_000): Promise<void> {
  await page.evaluate(
    (ms) =>
      (window as unknown as { pompomSettled: (ms: number) => Promise<void> }).pompomSettled(ms),
    ms,
  );
}

/** Puts the cursor at a place in the text and the focus in the editor, outside the step. */
export async function placeCursor(page: Page, pos: number): Promise<void> {
  await page.evaluate((pos) => {
    const v = (
      document.querySelector(".live-editor") as HTMLElement & {
        liveView: {
          dispatch(t: unknown): void;
          focus(): void;
        };
      }
    ).liveView;
    v.focus();
    v.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  }, pos);
  await settled(page);
}
