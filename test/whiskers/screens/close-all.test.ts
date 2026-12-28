// biome-ignore-all lint/style/noNonNullAssertion: set in beforeAll and each test's own start
// the user's Close all acceptance brief, 30 November 2026; independent of the feature author.
// Uses browser.test.ts's real server and signed-in page harness; the web app is built once per run by
// Whiskers' ensureWebBuilt. A Whiskers check (moved from test/ by Claude: grants are made before each
// server starts, so it keeps a server of its own rather than startHarness's one).

import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningServer, startServer } from "@pompom/server";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { readFeatures } from "../../../packages/core/src/features.ts";
import { EarlierSaves } from "../../../packages/core/src/opened/earlier.ts";
import {
  closeGrant,
  listGrants,
  makeGrant,
  type OpenedGrant,
} from "../../../packages/core/src/opened/grants.ts";
import { OpenedWatcher } from "../../../packages/core/src/opened/watch.ts";
import { closeAndWait } from "../../close-server.ts";
import { ensureWebBuilt } from "../shared/harness.ts";

const ROOT = join(import.meta.dirname, "../../..");
const VAULT_ID = "s4mp1e5a7rt2z0k2";
const CONFIRM = "Close all 3? Pompom can open none of them until you open each again.";
const NAMES = ["Alpha.md", "Beta.md", "Gamma.md"];
const WORDS = "Only this outside file contains the amber kestrel acceptance passage.";
let browser: Browser;
let server: RunningServer | undefined;
let work: string;
let grants: OpenedGrant[];
let previousGrantsDir: string | undefined;
const madeUpDisplay = process.platform === "linux" && process.env.DISPLAY === undefined;

beforeAll(async () => {
  ensureWebBuilt();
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
}, 600_000);

beforeEach(() => {
  work = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-close-all-browser-")));
  previousGrantsDir = process.env.POMPOM_GRANTS_DIR;
  process.env.POMPOM_GRANTS_DIR = join(work, "grants");
  // test/setup.ts also isolates POMPOM_HOME and POMPOM_CACHE for this test process.
  cpSync(join(ROOT, "fixtures/sample-vault"), join(work, "vault"), {
    recursive: true,
    verbatimSymlinks: true,
  });
  appendFileSync(join(work, "vault", "pompom.yaml"), 'morning_notice: "off"\n');
  mkdirSync(join(work, "outside"));
  grants = [];
});

afterEach(async () => {
  try {
    for (const context of browser?.contexts() ?? []) await context.close();
    await closeAndWait(server);
    rmSync(work, { recursive: true, force: true });
  } finally {
    server = undefined;
    vi.restoreAllMocks();
    if (previousGrantsDir === undefined) delete process.env.POMPOM_GRANTS_DIR;
    else process.env.POMPOM_GRANTS_DIR = previousGrantsDir;
  }
});

afterAll(async () => {
  await browser?.close();
  if (madeUpDisplay) delete process.env.DISPLAY;
});

async function start(count = 3) {
  // Grants exist before the server starts, as if opened in the previous session.
  grants = NAMES.slice(0, count).map((name) => {
    const path = join(work, "outside", name);
    writeFileSync(path, `# ${name}\n\n${WORDS}\n`);
    return makeGrant(VAULT_ID, { kind: "file", path, by: "cli" }).grant;
  });
  const secrets = new Map<string, string>();
  server = await startServer({
    vault: join(work, "vault"),
    cacheDir: join(work, "cache"),
    port: 0,
    webRoot: join(ROOT, "apps/web/dist"),
    features: { ...readFeatures({}), "opened-files": true },
    keychain: {
      get: async (key) => secrets.get(key) ?? null,
      getBytes: async (key) => {
        const value = secrets.get(key);
        return value === undefined ? null : Buffer.from(value);
      },
      set: async (key, value) => {
        secrets.set(key, typeof value === "string" ? value : Buffer.from(value).toString());
      },
      delete: async (key) => secrets.delete(key),
    },
    spawnBrowser: () => {},
  });
  // The first sync, waited for as the harness does (bounded by the test's own timeout): the poll's
  // one second was too short on the cloud Mac running the whole suite (Mac lane, 30 Nov).
  while (!server?.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
}

async function watched() {
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem("pompom.left.open", "0"));
  const problems: string[] = [];
  // Each of the page's change feeds is a socket of its own (api.ts onChange), so each is counted
  // apart: every one hears each closed grant once.
  const changes: { type: string; grant: string; socket: number }[] = [];
  let sockets = 0;
  const closes: Record<string, unknown>[] = [];
  let feedReady = false;
  page.on("dialog", (dialog) => {
    problems.push(`dialog: ${dialog.message()}`);
    void dialog.dismiss();
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    problems.push(`console: ${message.text()} at ${message.location().url}`);
  });
  page.on("pageerror", (error) => problems.push(`error: ${error.message}`));
  // Kept here, not read from `server` at each request: a request after afterEach has cleared it
  // threw an uncaught error that broke the whole unit stage on Windows (2 December 2026).
  const base = server!.url;
  page.on("request", (request) => {
    if (!request.url().startsWith(base)) problems.push(`outside request: ${request.url()}`);
    if (request.url().endsWith("/api/opened/close")) closes.push(request.postDataJSON());
  });
  page.on("websocket", (socket) => {
    const n = sockets++;
    socket.on("framesent", () => {
      feedReady = true;
    });
    socket.on("framereceived", ({ payload }) => {
      const event = JSON.parse(String(payload)) as { type: string; grant: string };
      if (event.type === "opened") changes.push({ ...event, socket: n });
    });
  });
  const settings = page.waitForResponse((response) =>
    response.url().endsWith("/api/settings/show"),
  );
  await Promise.all([
    page.goto(server!.signInUrl()),
    settings.then((response) => response.finished()),
  ]);
  return {
    page,
    problems,
    changes,
    closes,
    feedReady: () => feedReady,
  };
}

const row = (page: Page) => page.locator('[data-setting-id="opened-grants"]');
const closeAll = (page: Page) =>
  row(page).getByRole("button", { name: "Close all", exact: true }).last();
const listedIds = (page: Page) =>
  row(page)
    .locator("a[href^='#/opened/']")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")!.split("/")[2]).sort());
const serverIds = () =>
  listGrants(VAULT_ID)
    .map((g) => g.id)
    .sort();
const fixtureIds = () => grants.map((g) => g.id).sort();

async function settings(page: Page) {
  await page.goto(`${server!.url}/#/settings`);
  await row(page).waitFor();
  await expect.poll(() => listedIds(page)).toEqual(fixtureIds());
  if (grants.length === 0) {
    await row(page)
      .getByText(/^Files you open from .+ are listed here\.$/)
      .waitFor();
  }
}

async function ask(page: Page) {
  await closeAll(page).click();
  await row(page).getByText(CONFIRM, { exact: true }).waitFor();
  expect(await row(page).getByText(CONFIRM, { exact: true }).count()).toBe(1);
  await row(page).getByRole("button", { name: "Cancel", exact: true }).waitFor();
  // The focus on Cancel, the answer that loses nothing (review r1; the brief said Close all).
  await expect
    .poll(() =>
      row(page)
        .getByRole("button", { name: "Cancel", exact: true })
        .evaluate((button) => button === document.activeElement),
    )
    .toBe(true);
}

async function api(page: Page, command: string, input: Record<string, unknown>) {
  return page.evaluate(
    async ({ command, input }) => {
      const response = await fetch(`/api/${command.replaceAll(" ", "/")}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
        },
        body: JSON.stringify(input),
      });
      return { status: response.status, body: await response.json() };
    },
    { command, input },
  );
}

describe("Close all: Settings acceptance", () => {
  test("asks once in place, focuses Cancel, and Cancel preserves all three rows", async () => {
    await start();
    const { page, problems, closes } = await watched();
    await settings(page);
    await ask(page);
    expect(serverIds()).toEqual(fixtureIds());
    expect(closes).toEqual([]);
    await row(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.poll(() => row(page).getByText(CONFIRM, { exact: true }).count()).toBe(0);
    // Back on Close all (review r1).
    await expect
      .poll(() => closeAll(page).evaluate((button) => button === document.activeElement))
      .toBe(true);
    expect(await listedIds(page)).toEqual(fixtureIds());
    expect(serverIds()).toEqual(fixtureIds());
    expect(closes).toEqual([]);
    expect(problems).toEqual([]);
  });

  test("can confirm after cancelling, keeps earlier saves, and revokes an already viewed file", async () => {
    await start();
    const store = new EarlierSaves(join(work, "cache"));
    const saves = grants.map((g) => store.keep(g.path, Buffer.from(`Earlier ${g.id}\n`)));
    const watchedPage = await watched();
    const { page, problems, closes } = watchedPage;
    const first = grants[0]!;
    await page.goto(`${server!.url}/#/opened/${first.id}`);
    await page.locator(".live-editor .cm-content").waitFor();
    await expect
      .poll(() => page.locator(".live-editor").textContent(), { timeout: 10_000 })
      .toContain(WORDS);
    await page.keyboard.press("Escape");
    await settings(page);
    await ask(page);
    await row(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await ask(page);
    await closeAll(page).click();
    await row(page)
      .getByText(/^Files you open from .+ are listed here\.$/)
      .waitFor();
    // The focus on the row's own words once all are closed (review r1).
    await expect
      .poll(() =>
        row(page)
          .getByText(/^Files you open from .+ are listed here\.$/)
          .evaluate((p) => p === document.activeElement),
      )
      .toBe(true);
    expect(await listedIds(page)).toEqual([]);
    expect(serverIds()).toEqual([]);
    expect(await closeAll(page).count()).toBe(0);
    expect(closes).toHaveLength(1);
    expect(closes[0]?.all).toBe(true);
    expect(closes[0]?.id).toBeUndefined();
    expect(closes[0]?.earlier ?? "keep").toBe("keep");
    for (const [i, g] of grants.entries()) {
      expect(store.list(g.path)).toEqual([saves[i]]);
      expect(store.bytes(g.path, saves[i]!.id)?.toString()).toBe(`Earlier ${g.id}\n`);
    }
    await page.goto(`${server!.url}/#/opened/${first.id}`);
    await page.getByRole("heading", { name: "Not open any more", exact: true }).waitFor();
    expect(await page.locator(".live-editor").count()).toBe(0);
    expect(await page.locator("body").textContent()).not.toContain(WORDS);
    expect(problems).toEqual([]);
  });

  test.each([0, 1])("has no Close all with %i open grants", async (count) => {
    await start(count);
    const { page, problems } = await watched();
    await settings(page);
    expect(await closeAll(page).count()).toBe(0);
    if (count === 1) {
      expect(
        await row(page).getByRole("button", { name: "Close Alpha.md", exact: true }).count(),
      ).toBe(1);
    }
    expect(problems).toEqual([]);
  });

  test("a grant opened while the ask is up is not closed with the ones it counted (review r1)", async () => {
    await start();
    const { page, problems } = await watched();
    await settings(page);
    await ask(page);
    const path = join(work, "outside", "Late.md");
    writeFileSync(path, `# Late\n\n${WORDS}\n`);
    const late = makeGrant(VAULT_ID, { kind: "file", path, by: "cli" }).grant;
    await closeAll(page).click();
    await expect.poll(() => serverIds()).toEqual([late.id]);
    expect(problems).toEqual([]);
  });

  test("a file opened while the ask is up, once the page has listed it, is neither counted nor closed (review r2)", async () => {
    await start();
    const { page, problems } = await watched();
    await settings(page);
    await ask(page);
    const made = (name: string) => {
      const path = join(work, "outside", name);
      writeFileSync(path, `# ${name}\n\n${WORDS}\n`);
      return makeGrant(VAULT_ID, { kind: "file", path, by: "cli" }).grant;
    };
    const late = made("Late.md");
    // Another grant closed through the server: every page is told and lists them again, as when
    // Finder opens a file, so the page now shows Late too.
    const other = made("Other.md");
    expect((await api(page, "opened close", { id: other.id })).status).toBe(200);
    await expect.poll(() => listedIds(page)).toContain(late.id);
    // The question still counts the three it asked about.
    expect(await row(page).getByText(CONFIRM, { exact: true }).count()).toBe(1);
    await closeAll(page).click();
    await expect.poll(() => serverIds()).toEqual([late.id]);
    expect(problems).toEqual([]);
  });

  test("a partial failure is said as a status, the one left listed and focused, and Escape never cancels while closing (review r2)", async () => {
    await start();
    const { page, problems } = await watched();
    await settings(page);
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const [a, b, c] = grants;
    await page.route("**/api/opened/close", async (route) => {
      await held;
      closeGrant(VAULT_ID, a!.id);
      closeGrant(VAULT_ID, b!.id);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          closed: true,
          count: 2,
          ids: [a!.id, b!.id],
          forgotten: 0,
          failed: [c!.id],
        }),
      });
    });
    await ask(page);
    await closeAll(page).click();
    await row(page).getByRole("button", { name: "Closing…", exact: true }).waitFor();
    // Escape while closing: the ask stays, as Cancel does.
    await page.keyboard.press("Escape");
    expect(await row(page).getByText(CONFIRM, { exact: true }).count()).toBe(1);
    release();
    const notice = row(page).getByRole("status");
    await expect.poll(() => notice.textContent()).toBe("2 closed; one could not be closed.");
    await expect.poll(() => listedIds(page)).toEqual([c!.id]);
    await expect
      .poll(() =>
        row(page)
          .locator("ul.settings-opened")
          .evaluate((ul) => ul === document.activeElement),
      )
      .toBe(true);
    expect(problems).toEqual([]);
  });

  test("Escape cancels the confirmation without closing a grant", async () => {
    await start();
    const { page, problems, closes } = await watched();
    await settings(page);
    await ask(page);
    await page.keyboard.press("Escape");
    await expect.poll(() => row(page).getByText(CONFIRM, { exact: true }).count()).toBe(0);
    expect(await listedIds(page)).toEqual(fixtureIds());
    expect(serverIds()).toEqual(fixtureIds());
    expect(closes).toEqual([]);
    expect(problems).toEqual([]);
  });

  test("offers Close all from exactly two grants and says the current count", async () => {
    await start(2);
    const { page, problems, closes } = await watched();
    await settings(page);
    await closeAll(page).click();
    await row(page)
      .getByText("Close all 2? Pompom can open none of them until you open each again.", {
        exact: true,
      })
      .waitFor();
    expect(serverIds()).toEqual(fixtureIds());
    expect(closes).toEqual([]);
    await row(page).getByRole("button", { name: "Cancel", exact: true }).click();
    expect(problems).toEqual([]);
  });

  test.each([0, 1])(
    "shows a failure and the server's list after %i grants were closed",
    async (closed) => {
      await start();
      const { page, problems } = await watched();
      await settings(page);
      await page.route("**/api/opened/close", async (route) => {
        // Simulate either an outright failure or a partial close. Only the test's temp grant store
        // changes; the page must ask the real list again, rather than remove every row optimistically.
        for (const g of grants.slice(0, closed)) closeGrant(VAULT_ID, g.id);
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "io", message: "The disk could not close these files." },
          }),
        });
      });
      await ask(page);
      await closeAll(page).click();
      await row(page)
        .locator(".edit-notice", { hasText: "The disk could not close these files." })
        .waitFor();
      const remaining = grants
        .slice(closed)
        .map((g) => g.id)
        .sort();
      await expect.poll(() => listedIds(page)).toEqual(remaining);
      expect(serverIds()).toEqual(remaining);
      expect(problems).toEqual([]);
    },
  );

  test("the server stops each active watch and broadcasts each closed id once", async () => {
    // Observe the real watcher without replacing its behaviour; absence of future events alone
    // would not prove the watches were released.
    const use = vi.spyOn(OpenedWatcher.prototype, "use");
    await start();
    const { page, problems, changes, feedReady } = await watched();
    await expect.poll(feedReady).toBe(true);
    for (const g of grants) {
      const read = await api(page, "opened read", { id: g.id });
      expect(read.status).toBe(200);
      expect(read.body.text).toContain(WORDS);
    }
    const watcher = use.mock.contexts.find((w) => grants.every((g) => w.watching(g.id)));
    expect(watcher).toBeDefined();
    await settings(page);
    await ask(page);
    changes.length = 0;
    await closeAll(page).click();
    await row(page)
      .getByText(/^Files you open from .+ are listed here\.$/)
      .waitFor();
    const heard = (n: number) =>
      changes
        .filter((c) => c.socket === n)
        .map((c) => c.grant)
        .sort();
    const feeds = () => [...new Set(changes.map((c) => c.socket))];
    await expect.poll(() => feeds().length).toBeGreaterThan(0);
    await expect.poll(() => feeds().map(heard)).toEqual(feeds().map(() => fixtureIds()));
    for (const c of changes) expect(c.type).toBe("opened");
    for (const g of grants) expect(watcher!.watching(g.id)).toBe(false);
    expect(watcher!.count()).toBe(0);
    expect(problems).toEqual([]);
  });
});
