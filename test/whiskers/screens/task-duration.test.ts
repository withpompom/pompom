// A length of time is never a task's time of day (by hand, 3 December 2026): a plain task in
// today's note showed under To do > Schedule as 00:00, because "a second test machine" was read as
// "a second" from the start of the day. The kind: a length of time read as a clock time. Here the
// screen the user saw; every length in the task reader is covered by
// packages/core/src/tasks/task-duration.test.ts, with a property test over plain sentences.
// Build apps/web/dist before running it. A fresh temporary vault; never a real one.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Keychain } from "@pompom/core";
import { type RunningServer, startServer } from "@pompom/server";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { readFeatures } from "../../../packages/core/src/features.ts";
import { closeAndWait } from "../../close-server.ts";

const WEB = join(import.meta.dirname, "../../../apps/web/dist");
let browser: Browser;
let server: RunningServer | undefined;
let work: string;
let clock: Date;
const madeUpDisplay = process.platform === "linux" && process.env.DISPLAY === undefined;
const oldDisplay = process.env.DISPLAY;

const FOUND =
  "Still worth doing when convenient: a new shelf by the window and a brighter lamp. The old one has flickered before and gone out. Both matter more if the spare desk becomes a second reading corner.";

const running = () => {
  if (!server) throw new Error("The server has not started");
  return server;
};
const today = () => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${clock.getFullYear()}-${p(clock.getMonth() + 1)}-${p(clock.getDate())}`;
};
const put = async (path: string, text: string) => {
  const file = join(work, "vault", path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  await running().host.syncFiles([path]);
};

beforeAll(async () => {
  if (!existsSync(join(WEB, "index.html"))) {
    throw new Error("Build apps/web/dist before running this check.");
  }
  if (madeUpDisplay) process.env.DISPLAY = ":0";
  browser = await chromium.launch(
    madeUpDisplay
      ? {
          env: Object.fromEntries(
            Object.entries(process.env).filter(([k, v]) => k !== "DISPLAY" && v !== undefined),
          ) as Record<string, string>,
        }
      : {},
  );
});

beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "pompom-task-duration-"));
  // Early in the day, so the 7pm control is still to come wherever the run is.
  clock = new Date();
  clock.setHours(8, 0, 0, 0);
  const vault = join(work, "vault");
  mkdirSync(vault);
  // A vault id as Pompom writes them (no i, l, o or u): one it cannot read leaves the vault with
  // none, and Today's capture list is refused (403) with "Open this vault in Pompom first".
  writeFileSync(
    join(vault, "pompom.yaml"),
    'version: 1\nid: t45kd4r4t10nzzzz\nprivate_tags: []\nmorning_notice: "off"\n',
  );
  const secrets = new Map<string, string>();
  const keychain = {
    get: async (account: string) => secrets.get(account) ?? null,
    set: async (account: string, value: string) => {
      secrets.set(account, value);
    },
    delete: async (account: string) => secrets.delete(account),
  };
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    webRoot: WEB,
    keychain: keychain as unknown as Keychain,
    now: () => clock.getTime(),
    features: readFeatures({}),
    spawnBrowser: () => {},
  });
  await expect.poll(() => running().host.status.lastSync, { timeout: 25_000 }).toBeTruthy();
});

afterEach(async () => {
  for (const context of browser?.contexts() ?? []) await context.close();
  await closeAndWait(server);
  server = undefined;
  if (work) rmSync(work, { recursive: true, force: true });
});
afterAll(async () => {
  await browser?.close();
  if (oldDisplay === undefined) delete process.env.DISPLAY;
  else process.env.DISPLAY = oldDisplay;
});

async function watched(): Promise<{ page: Page; problems: string[] }> {
  const page = await browser.newPage();
  // Signed in first, unwatched: the sign-in page's own asks before its cookie is set may be
  // refused (403), as in the shared harness, which signs in on a page of its own.
  const settings = page.waitForResponse((r) => r.url().endsWith("/api/settings/show"));
  await Promise.all([page.goto(running().signInUrl()), settings.then((r) => r.finished())]);
  const problems: string[] = [];
  page.on("dialog", (d) => {
    problems.push(`dialog: ${d.message()}`);
    void d.dismiss();
  });
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`error: ${e.message}`));
  page.on("request", (r) => {
    if (!r.url().startsWith(running().url)) problems.push(`outside request: ${r.url()}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400) problems.push(`status ${r.status()}: ${r.url()}`);
  });
  await page.goto(`${running().url}/#/`);
  return { page, problems };
}

test("a task whose words hold a length of time shows no time under To do > Schedule", async () => {
  await put(
    `Daily/${today()}.md`,
    [
      `# ${today()}`,
      "",
      `- [ ] ${FOUND}`,
      "- [ ] Read the router manual, a minute or two",
      "- [ ] Half an hour talk with the installer",
      // The control: a clock time is still the task's time, so the Schedule list is drawn.
      "- [ ] Call the plumber at 7pm",
      "",
    ].join("\n"),
  );
  const { page, problems } = await watched();
  const schedule = page.locator(".do-zone ul.do-schedule");
  await expect.poll(() => schedule.locator(":scope > li").count(), { timeout: 15_000 }).toBe(1);
  const only = schedule.locator(":scope > li").first();
  expect(await only.textContent()).toContain("Call the plumber");
  expect(await only.locator(".do-time").textContent()).toBe("19:00");
  // Nowhere in To do: no 00:00, 00:01 or 00:30, and none of the length tasks.
  const zone = (await page.locator(".do-zone").textContent()) ?? "";
  expect(zone).not.toMatch(/00:(?:00|01|30)/);
  expect(zone).not.toContain("reading corner");
  expect(zone).not.toContain("router manual");
  expect(zone).not.toContain("installer");
  expect(problems).toEqual([]);
});
