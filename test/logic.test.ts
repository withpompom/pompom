// The logic test suite (docs/logic-test-plan.md): Pompom's rules, end to end, as the user would meet
// them. Each area gets a fresh copy of the sample vault, its own server and a clock the test sets:
// the server's `now` (commands and reminders) and the browser's clock move together, so "now" is
// the same everywhere. Each check looks at the screen and at the file on disk.
//
// A rule that fails is a bug: its test stays as it should be, marked test.fails with a "BUG:"
// comment saying what happens instead. Rules already checked in test/browser.test.ts are pointed
// to by that test's name rather than checked twice.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cacheDirFor, type Keychain, type ModelTransport } from "@pompom/core";
import { type RunningServer, startServer } from "@pompom/server";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { approveClient, requestClient } from "../packages/core/src/privacy/clients.ts";
import { setGrant } from "../packages/core/src/privacy/grants.ts";
import { closeAndWait } from "./close-server.ts";

const ROOT = join(import.meta.dirname, "..");
const WEB = join(ROOT, "apps/web/dist");
let browser: Browser;

beforeAll(async () => {
  // Always build first, so the checks run against the current sources, never an old bundle.
  execFileSync("pnpm", ["--filter", "@pompom/web", "build"], { cwd: ROOT, stdio: "ignore" });
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

/** A moment on this Mac's clock: a day as YYYY-MM-DD and a time as HH:MM, plus seconds. */
const at = (day: string, hhmm: string, seconds = 0) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  return new Date(y, m - 1, d, h, mi, seconds).getTime();
};

/** A Keychain stand-in and a model stand-in: tests never touch the real ones. */
const keychain = (start: Record<string, string> = {}) => {
  const secrets = new Map<string, string>(Object.entries(start));
  return {
    get: async (a: string) => secrets.get(a) ?? null,
    set: async (a: string, v: string) => {
      secrets.set(a, v);
    },
    delete: async (a: string) => secrets.delete(a),
  } as unknown as Keychain;
};
const fakeModel: ModelTransport = {
  async send() {
    return { text: "OK", tokensIn: 1, tokensOut: 1, stop: "finished" };
  },
};

interface Area {
  root: string;
  server: RunningServer;
  context: BrowserContext;
  /** Mac notifications sent, through the stand-in. */
  mac: { title: string; body: string }[];
  /** What the server logged. */
  logs: string[];
  /** Move the clock, here and in the browser, then look for reminders. */
  setNow(t: number): Promise<void>;
  /** Move the clock only, as time passing with nothing looked for. */
  setClock(t: number): Promise<void>;
  /** A new tab, signed in, watching for errors and counting reminders that arrive. */
  page(hash?: string): Promise<Page>;
  /** Uncaught errors in the pages so far. */
  errors: string[];
  disk(path: string): string;
  write(path: string, text: string): void;
  exists(path: string): boolean;
}

/**
 * A fresh area: the sample vault copied, its own server and browser context, and a clock that
 * starts at `start` and runs on from there, the same in the server and the browser.
 */
function area(
  start: number,
  o: {
    remindEvery?: number;
    transport?: ModelTransport;
    secrets?: Record<string, string>;
    /** Where the terminal looks for this vault's server, so a real `pompom` process finds it. */
    terminal?: true;
    /** Files in the vault before Pompom starts, so no test waits for them to be noticed. */
    files?: Record<string, string>;
  } = {},
): Area {
  const a = { mac: [], logs: [], errors: [] } as unknown as Area;
  let base = start;
  let realAt = Date.now();
  const now = () => base + (Date.now() - realAt);
  let work = "";
  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "pompom-logic-test-"));
    a.root = join(work, "vault");
    cpSync(join(ROOT, "fixtures/sample-vault"), a.root, {
      recursive: true,
      verbatimSymlinks: true,
    });
    for (const [p, text] of Object.entries(o.files ?? {})) {
      mkdirSync(dirname(join(a.root, p)), { recursive: true });
      writeFileSync(join(a.root, p), text);
    }
    base = start;
    realAt = Date.now();
    a.server = await startServer({
      vault: a.root,
      cacheDir: o.terminal ? cacheDirFor(realpathSync(a.root)) : join(work, "cache"),
      port: 0,
      webRoot: WEB,
      keychain: keychain(o.secrets),
      transport: o.transport ?? fakeModel,
      now,
      notifyMac: async (title, body) => {
        a.mac.push({ title, body });
      },
      log: (m) => a.logs.push(m),
      // Reminders are looked for when the test moves the clock, so nothing fires by chance.
      remindEvery: o.remindEvery ?? 3_600_000,
    });
    while (!a.server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
    a.context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await a.context.clock.install({ time: now() });
    // Each page starts in editing: a Reading choice is kept in the browser and would carry over.
    await a.context.addInitScript(() => {
      try {
        localStorage.removeItem("pompom.mode");
      } catch {
        // A page with no storage: nothing to clear.
      }
    });
    await a.context.addInitScript(() => {
      const w = window as unknown as { arrivals: unknown[] };
      w.arrivals = [];
      window.addEventListener("pompom-reminder", (e) => w.arrivals.push((e as CustomEvent).detail));
    });
    // The page's change feeds, so a test can wait until they are open (feedsOpen).
    await a.context.addInitScript(() => {
      const w = window as unknown as { feeds: WebSocket[] };
      w.feeds = [];
      window.WebSocket = class extends window.WebSocket {
        constructor(...args: ConstructorParameters<typeof WebSocket>) {
          super(...args);
          w.feeds.push(this);
        }
      };
    });
    const first = await a.context.newPage();
    await first.goto(a.server.signInUrl());
    await first.close();
  }, 60_000);
  afterAll(async () => {
    await a.context?.close();
    await closeAndWait(a.server);
    rmSync(work, { recursive: true, force: true });
  });
  a.setClock = async (t: number) => {
    base = t;
    realAt = Date.now();
    // The page's last minute passes as time does, firing its timers, so a page that looks at the
    // clock now and then has had its chance.
    await a.context.clock.setSystemTime(t - 61_000);
    await a.context.clock.fastForward(61_000);
  };
  a.setNow = async (t: number) => {
    await a.setClock(t);
    await a.server.remindNow();
  };
  a.page = async (hash = "#/") => {
    const page = await a.context.newPage();
    page.on("pageerror", (e) => a.errors.push(e.message));
    await page.goto(`${a.server.url}/${hash}`);
    return page;
  };
  a.disk = (p) => readFileSync(join(a.root, p), "utf8");
  a.exists = (p) => existsSync(join(a.root, p));
  a.write = (p, text) => {
    mkdirSync(dirname(join(a.root, p)), { recursive: true });
    writeFileSync(join(a.root, p), text);
  };
  return a;
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** The file on disk, or "" while it is not there. */
const diskOr = (a: Area, p: string) => (a.exists(p) ? a.disk(p) : "");

/** Run a command as the page would: POST /api/<name>, signed in as this tab. */
async function api<T = unknown>(page: Page, name: string, input: object = {}): Promise<T> {
  return page.evaluate(
    async ([n, i]) => {
      const r = await fetch(`/api/${(n as string).split(" ").join("/")}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
        },
        body: JSON.stringify(i),
      });
      if (!r.ok) throw new Error(`${n}: ${r.status} ${await r.text()}`);
      return r.json();
    },
    [name, input] as const,
  ) as Promise<T>;
}

/**
 * Wait until the page's change feeds are open. What changes between a page's first data and its
 * feed opening is not told to it (found 16 December 2026; its fix and its own test are planned for
 * 0.1.1), so a test about something else waits here before it changes anything.
 */
async function feedsOpen(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const { feeds } = window as unknown as { feeds: WebSocket[] };
          const any = (state: number) => feeds.some((f) => f.readyState === state);
          return any(WebSocket.OPEN) && !any(WebSocket.CONNECTING);
        }),
      { timeout: 10_000 },
    )
    .toBe(true);
}

/** Every note in the vault with a hash of its bytes; Pompom's own folders (dot-names) left out. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), p);
      else if (e.isSymbolicLink()) out[p] = `link to ${readlinkSync(join(dir, e.name))}`;
      else
        out[p] = createHash("sha256")
          .update(readFileSync(join(dir, e.name)))
          .digest("hex");
    }
  };
  walk(root, "");
  return out;
}

/** The Do zone's lists, by what each one is called on the screen. */
const zone = (page: Page) => {
  const z = page.locator(".do-zone");
  const words = (list: ReturnType<Page["locator"]>) => list.locator(".do-text").allTextContents();
  return {
    z,
    row: (text: string) => z.locator(".do-task", { hasText: text }),
    // The Do card lists what is not on the page: tasks due that day in other notes ("From other
    // notes"), the day's schedule (every timed task, this note's too), what is overdue (listed,
    // open from the start, 12 October 2026) and missed reminders from other notes.
    dueToday: () => words(z.locator('ul[aria-label="Due today"]')),
    timed: () => words(z.locator(".do-schedule")),
    overdue: async () => {
      // The overdue fold, not Later's (reminders B3) or Not dated's, which are folded until opened.
      const fold = z.locator(".do-overdue-head .do-fold");
      if (await fold.count()) expect(await fold.getAttribute("aria-expanded")).toBe("true");
      return words(z.locator('ul[aria-label="Overdue"]'));
    },
    missed: () => words(z.locator('h3.do-sub:has-text("Missed") + ul')),
  };
};

// ---------------------------------------------------------------------------------------------
// 1. Days and tasks
// ---------------------------------------------------------------------------------------------

describe("1. Days and tasks", { timeout: 60_000 }, () => {
  // Wednesday 14 May 2031, two in the afternoon.
  const TODAY = "2031-05-14";
  const START = at(TODAY, "14:00");
  const a = area(START);
  beforeEach(async () => {
    await a.setNow(START);
  });

  test("1.1 a task's day is its daily note's day, or the day it links to", async () => {
    a.write("Daily/2031-05-20.md", "# A Tuesday\n\n- [ ] Pack the gripper fingers\n");
    a.write(
      "Projects/Linked tasks.md",
      "# Linked tasks\n\n- [ ] Send the drawings [[Daily/2031-05-20]]\n- [ ] Order the bolts [[2031-05-20]]\n- [ ] Undated idea for the arm\n",
    );
    const page = await a.page("#/day/2031-05-20");
    const z = zone(page);
    // Tasks linked to the day come from another note, so the Do card lists them; the day's own
    // note is on the page, so its task is not listed again (1.11).
    await expect
      .poll(z.dueToday, { timeout: 10_000 })
      .toEqual(
        expect.arrayContaining([
          expect.stringContaining("Send the drawings"),
          expect.stringContaining("Order the bolts"),
        ]),
      );
    expect((await z.dueToday()).join("\n")).not.toContain("Undated idea");
    expect((await z.dueToday()).join("\n")).not.toContain("Pack the gripper fingers");
    expect(await z.row("Send the drawings").locator(".do-meta").textContent()).toContain(
      "Projects/Linked tasks",
    );
    // The day before has none of them.
    await page.goto(`${a.server.url}/#/day/2031-05-19`);
    await page.locator(".day-heading").waitFor();
    expect(await page.locator(".do-task", { hasText: "Send the drawings" }).count()).toBe(0);
    await page.close();
  });

  test("1.2 overdue goes by now, on every day's page; viewing tomorrow never makes today's tasks overdue", async () => {
    a.write(
      `Daily/${TODAY}.md`,
      "# Today\n\n- [ ] 09:00 Early call with Ana\n- [ ] 18:00 Evening run\n- [ ] Untimed today chore\n",
    );
    a.write(
      "Daily/2031-05-13.md",
      "# Yesterday\n\n- [ ] Yesterday's loose end\n- [ ] 20:00 Yesterday evening thing\n",
    );
    // Days with a note: a day without one is the next test.
    a.write("Daily/2031-05-15.md", "# Tomorrow\n\nNothing planned yet.\n");
    a.write("Daily/2031-05-08.md", "# Last Thursday\n\nA quiet day.\n");
    const page = await a.page("#/");
    const z = zone(page);
    // Today's page, at 14:00: yesterday's are overdue; today's are listed under today.
    await expect
      .poll(z.overdue, { timeout: 10_000 })
      .toEqual(expect.arrayContaining(["Yesterday's loose end", "Yesterday evening thing"]));
    let overdue = (await z.overdue()).join("\n");
    expect(overdue).not.toContain("Untimed today chore");
    expect(overdue).not.toContain("Evening run");
    expect(overdue).not.toContain("Early call");
    // The untimed chore is in today's note, on the page: not listed again. Timed ones are in the
    // schedule, which lists every timed task by time.
    expect(await z.dueToday()).not.toContain("Untimed today chore");
    expect(await z.timed()).toEqual(expect.arrayContaining(["Early call with Ana", "Evening run"]));

    // Tomorrow's page and a past day's page: overdue is the same, by now.
    for (const day of ["2031-05-15", "2031-05-08"]) {
      await page.goto(`${a.server.url}/#/day/${day}`);
      await expect
        .poll(z.overdue, { timeout: 10_000 })
        .toEqual(
          expect.arrayContaining([
            "Yesterday's loose end",
            "Yesterday evening thing",
            "Early call with Ana",
          ]),
        );
      overdue = (await z.overdue()).join("\n");
      expect(overdue, day).not.toContain("Untimed today chore");
      expect(overdue, day).not.toContain("Evening run");
    }

    // At half past six the evening run's time has passed; the untimed chore waits for midnight.
    // The clock moves as it would with the Mac awake, so its reminder fires rather than is missed.
    await a.setNow(at(TODAY, "17:59"));
    await a.setNow(at(TODAY, "18:00", 10));
    await a.setNow(at(TODAY, "18:30"));
    await page.goto(`${a.server.url}/#/day/2031-05-15`);
    await expect.poll(z.overdue, { timeout: 10_000 }).toContain("Evening run");
    expect((await z.overdue()).join("\n")).not.toContain("Untimed today chore");

    // After midnight, the day is over: the untimed chore is overdue too, on the new today.
    await a.setNow(at("2031-05-15", "00:30"));
    // A fresh page: an open one following the clock is a test of its own, below.
    await page.goto(`${a.server.url}/#/`);
    await page.reload();
    await expect
      .poll(() => page.locator(".day-title .note-title").textContent())
      .toBe("Thursday, 15 May");
    await expect.poll(z.overdue, { timeout: 10_000 }).toContain("Untimed today chore");
    await page.close();
  });

  test("1.2 an open Today follows the clock: a time passing marks late, midnight turns the day", async () => {
    a.write(
      `Daily/${TODAY}.md`,
      "# Today\n\n- [ ] 23:00 Lock the workshop\n- [ ] Untimed today chore\n",
    );
    a.write("Daily/2031-05-15.md", "# Tomorrow\n\nNothing planned yet.\n");
    await a.setNow(at(TODAY, "22:50"));
    const page = await a.page("#/");
    const z = zone(page);
    await expect.poll(z.timed, { timeout: 10_000 }).toContain("Lock the workshop");
    // Its reminder fires on time and the list is fetched again; minutes on, the task is late.
    const refetched = page.waitForResponse((r) => r.url().endsWith("/api/today"));
    await a.setNow(at(TODAY, "23:00", 10));
    await refetched;
    // The clock moves on with nothing else happening: no reminder check, no change in the vault.
    await a.setClock(at(TODAY, "23:05"));
    await expect
      .poll(() => z.row("Lock the workshop").getAttribute("class"), { timeout: 10_000 })
      .toContain("do-late");
    await a.setClock(at("2031-05-15", "00:10"));
    await expect
      .poll(() => page.locator(".day-title .note-title").textContent(), { timeout: 10_000 })
      .toBe("Thursday, 15 May");
    await expect.poll(z.overdue, { timeout: 10_000 }).toContain("Untimed today chore");
    await page.close();
  });

  test("1.2 overdue shows the same on a day with no note yet, Today included", async () => {
    a.write("Daily/2031-05-13.md", "# Yesterday\n\n- [ ] Still to post the parcel\n");
    const page = await a.page("#/day/2031-06-02");
    await page.locator(".day-start").waitFor();
    await expect
      .poll(zone(page).overdue, { timeout: 10_000 })
      .toContain("Still to post the parcel");
    await page.close();
  });

  test("1.3 a task on the page's own day that is already late is marked late in place", async () => {
    a.write(
      `Daily/${TODAY}.md`,
      "# Today\n\n- [ ] 09:00 Early call with Ana\n- [ ] 18:00 Evening run\n",
    );
    const page = await a.page("#/");
    const z = zone(page);
    await expect.poll(z.timed, { timeout: 10_000 }).toContain("Early call with Ana");
    const early = z.row("Early call with Ana");
    expect(await early.getAttribute("class")).toContain("do-late");
    expect(await early.locator(".do-late-mark").textContent()).toBe("late");
    expect(await z.row("Evening run").getAttribute("class")).not.toContain("do-late");
    // In place: in today's list at a time, not moved to Overdue.
    expect((await z.overdue()).join("\n")).not.toContain("Early call");
    await page.close();
  });

  test("1.4 the next-day button never moves a task earlier: a day to come goes to the day after it, an earlier one to tomorrow, keeping words, time and !", async () => {
    a.write(
      "Daily/2031-05-17.md",
      "# Saturday\n\n- [ ] !10:30 Ring the lab about the arm\n- [ ] Stay on Saturday\n",
    );
    a.write("Daily/2031-05-09.md", "# Last week\n\n- [ ] Old errand from last week\n");
    const page = await a.page("#/day/2031-05-17");
    const z = zone(page);
    await z.row("Ring the lab about the arm").waitFor({ timeout: 10_000 });
    // A day still to come: the button says Next day, and the task goes to the day after it.
    await z.row("Ring the lab about the arm").getByRole("button", { name: "Next day" }).click();
    await expect
      .poll(() => diskOr(a, "Daily/2031-05-18.md"))
      .toContain("- [ ] !10:30 Ring the lab about the arm");
    expect(a.disk("Daily/2031-05-17.md")).not.toContain("Ring the lab");
    expect(a.disk("Daily/2031-05-17.md")).toContain("- [ ] Stay on Saturday");
    expect(diskOr(a, "Daily/2031-05-15.md")).not.toContain("Ring the lab");
    await expect.poll(() => z.row("Ring the lab").count()).toBe(0);

    // From Overdue on Today: to tomorrow, never to the day after the task's own day.
    await page.goto(`${a.server.url}/#/`);
    await expect.poll(z.overdue, { timeout: 10_000 }).toContain("Old errand from last week");
    await z.row("Old errand from last week").getByRole("button", { name: "Tomorrow" }).click();
    await expect
      .poll(() => diskOr(a, "Daily/2031-05-15.md"))
      .toContain("- [ ] Old errand from last week");
    expect(diskOr(a, "Daily/2031-05-10.md")).not.toContain("Old errand");
    await page.close();
  });

  test("1.5 ticking in the Do card ticks the line in its note, and the reverse; a ticked task leaves the card", async () => {
    a.write("Daily/2031-05-21.md", "# Wednesday\n\nA quiet day.\n");
    a.write(
      "Projects/Errands.md",
      "# Errands\n\n- [ ] Tick me from the card [[Daily/2031-05-21]]\n- [ ] Tick me in the note [[Daily/2031-05-21]]\n",
    );
    const page = await a.page("#/day/2031-05-21");
    const z = zone(page);
    await z.row("Tick me from the card").waitFor({ timeout: 10_000 });
    await z.z.getByRole("checkbox", { name: /Done: Tick me from the card/ }).check();
    await expect.poll(() => a.disk("Projects/Errands.md")).toContain("- [x] Tick me from the card");
    await expect.poll(() => z.row("Tick me from the card").count()).toBe(0);

    // And the reverse: ticked in its own note, it leaves the card.
    await page.goto(`${a.server.url}/#/note/Projects%2FErrands.md`);
    const box = page
      .locator(".live-editor .cm-line", { hasText: "Tick me in the note" })
      .locator(".cm-lp-task");
    await box.click();
    await expect
      .poll(() => a.disk("Projects/Errands.md"), { timeout: 5000 })
      .toContain("- [x] Tick me in the note");
    await page.goto(`${a.server.url}/#/day/2031-05-21`);
    await page.locator(".day-heading").waitFor();
    await expect.poll(() => z.row("Tick me in the note").count(), { timeout: 5000 }).toBe(0);
    await page.close();
  });

  test("1.11 the Do card never repeats the note on the page: its untimed tasks are there, ticked there", async () => {
    a.write(
      "Daily/2031-05-26.md",
      "# Monday\n\n- [ ] Only in the note\n- [ ] 11:00 Timed, in the schedule\n",
    );
    a.write(
      "Projects/Elsewhere.md",
      "# Elsewhere\n\n- [ ] From another note [[Daily/2031-05-26]]\n",
    );
    const page = await a.page("#/day/2031-05-26");
    const z = zone(page);
    await expect
      .poll(z.dueToday, { timeout: 10_000 })
      .toEqual([expect.stringContaining("From another note")]);
    expect(await z.timed()).toEqual(["Timed, in the schedule"]);
    expect(await z.row("Only in the note").count()).toBe(0);
    // A day whose tasks all live in its own note, untimed: nothing of it in the card (what is
    // overdue from other days, here from other tests, may still be).
    a.write("Daily/2031-05-27.md", "# Tuesday\n\n- [ ] Just this\n");
    await page.goto(`${a.server.url}/#/day/2031-05-27`);
    await page.locator(".day-heading").waitFor();
    await page.locator(".live-editor .cm-content", { hasText: "Just this" }).waitFor();
    expect(await z.row("Just this").count()).toBe(0);
    expect(await z.dueToday()).toEqual([]);
    expect(await z.timed()).toEqual([]);
    await page.close();
  });

  test("1.6 a time anywhere in the words counts; a choice of times gives none", async () => {
    a.write(
      "Daily/2031-05-22.md",
      "# Thursday\n\n- [ ] Call Ana at 2:48 pm\n- [ ] 下午三点 开组会\n- [ ] Meet Bo 9am or 10am\n",
    );
    const page = await a.page("#/day/2031-05-22");
    const z = zone(page);
    await expect.poll(z.timed, { timeout: 10_000 }).toHaveLength(2);
    expect(await z.row("Call Ana").locator(".do-time").textContent()).toBe("14:48");
    expect(await z.row("开组会").locator(".do-time").textContent()).toBe("15:00");
    // A choice of times gives none: not in the schedule; and, in the note on the page, not
    // listed again.
    expect((await z.timed()).join("\n")).not.toContain("Meet Bo");
    expect(await z.row("Meet Bo").count()).toBe(0);
    await page.close();
  });

  test("1.7 shown words leave out the ! and the leading time, which are shown apart", async () => {
    a.write("Daily/2031-05-23.md", "# Friday\n\n- [ ] !14:30 Call the bank\n");
    const page = await a.page("#/day/2031-05-23");
    const z = zone(page);
    await z.row("Call the bank").waitFor({ timeout: 10_000 });
    expect(await z.row("Call the bank").locator(".do-text").textContent()).toBe("Call the bank");
    expect(await z.row("Call the bank").locator(".do-time").textContent()).toBe("14:30");
    await z.z.getByRole("checkbox", { name: "Done: Call the bank" }).waitFor();
    await page.close();
  });

  // The open note and a private note are checked in test/browser.test.ts: "the command bar shows
  // a task in blue, dashed, and Ctrl-T adds it" and "Ctrl-T pressed twice adds once; asked on a
  // private note, the task stays in it". Here: Today, and a note elsewhere, by the moved clock.
  test("1.8 Ctrl-T on Today adds to today's note; elsewhere, to today's note linking back", async () => {
    const page = await a.page("#/");
    await page.locator(".day-heading").waitFor();
    await page.locator(".command-bar").waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.locator(".bar-input").fill("water the ferns at 5pm");
    await expect.poll(() => page.locator(".bar-task-time").textContent()).toBe("17:00");
    await page.keyboard.press("Control+t");
    await page.locator(".bar-done").waitFor();
    const today = a.disk(`Daily/${TODAY}.md`);
    expect(today).toMatch(/- \[ \] 17:00 water the ferns\n/);
    // On Today the task is in the day's own note, so there is no link back to anything.
    expect(today).not.toMatch(/water the ferns \(\[\[/);
    await page.keyboard.press("Escape");
    await page.locator(".bar-panel").waitFor({ state: "detached" });

    await page.goto(`${a.server.url}/#/note/World%20models.md`);
    await page.locator(".live-editor .cm-content").waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.locator(".bar-input").fill("reread the survey at 6pm");
    await expect.poll(() => page.locator(".bar-task-time").textContent()).toBe("18:00");
    await page.keyboard.press("Control+t");
    await page.locator(".bar-done").waitFor();
    expect(a.disk(`Daily/${TODAY}.md`)).toMatch(
      /- \[ \] 18:00 reread the survey \(\[\[World models\]\]\)/,
    );
    expect(a.disk("World models.md")).not.toContain("reread the survey");
    await page.close();
  });

  // "an empty day shows how to start: write a thought, or paste something" in test/browser.test.ts
  // checks the empty day's offers. Here: the paste lands in today's note by the moved clock.
  test("1.9 pasting text into the command bar adds it to today's note", async () => {
    const page = await a.page("#/note/Attention.md");
    await page.locator(".live-editor .cm-content").waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.locator(".bar-input").waitFor();
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "A pasted thought from the logic suite.\nIts second line.");
      document
        .querySelector(".bar-input")
        ?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    });
    await page.locator(".bar-pasted").waitFor();
    await page.keyboard.press("Enter");
    await expect
      .poll(() => diskOr(a, `Daily/${TODAY}.md`))
      .toContain("A pasted thought from the logic suite.\nIts second line.");
    expect(a.disk("Attention.md")).not.toContain("pasted thought");
    await page.close();
  });

  test("1.10 moving between days with [ and ] and the month picker never changes a note", async () => {
    a.write("Daily/2031-05-12.md", "# Monday\n\n- [ ] A task on Monday\n");
    const page = await a.page("#/day/2031-05-12");
    await page.locator(".live-editor .cm-line", { hasText: "A task on Monday" }).waitFor();
    const before = snapshot(a.root);
    // Each day shown in full before the next key; a written day opens ready to write, so Escape
    // first leaves its text, as the key's tooltip says.
    const shown = async (day = "2031-05-12") => {
      // The day's own page, not the last one's still on its way out.
      const [y, m, d] = day.split("-").map(Number) as [number, number, number];
      const date = new Date(y, m - 1, d);
      const title = `${new Intl.DateTimeFormat("en-GB", { weekday: "long" }).format(date)}, ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" }).format(date)}`;
      await expect.poll(() => page.locator(".day-title .note-title").textContent()).toBe(title);
      await page.locator(".day-start, .live-editor .cm-content").first().waitFor();
      // A written day's text loaded: the editor takes the cursor then, if it is going to.
      if (await page.locator(".live-editor").count())
        await expect
          .poll(() =>
            page.evaluate(
              "(() => { const v = document.querySelector('.live-editor')?.liveView; return v ? v.state.doc.length : 0; })()",
            ),
          )
          .toBeGreaterThan(0);
    };
    await shown();
    for (const [key, day] of [
      ["[", "2031-05-11"],
      ["[", "2031-05-10"],
      ["]", "2031-05-11"],
      ["]", "2031-05-12"],
      ["]", "2031-05-13"],
    ] as const) {
      await page.keyboard.press("Escape");
      await page.keyboard.press(key);
      await expect.poll(() => page.url()).toContain(`#/day/${day}`);
      await shown(day);
    }
    await page.keyboard.press("Escape");
    await page.keyboard.press("]");
    await expect.poll(() => page.url()).toMatch(/#\/$/);
    await page.getByRole("button", { name: "Choose a day", exact: true }).click();
    await page.getByRole("button", { name: "The month before" }).click();
    await page.locator(".month-day", { hasText: /^7$/ }).click();
    await expect.poll(() => page.url()).toContain("#/day/2031-04-07");
    await page.locator(".day-start").waitFor();
    await page.getByRole("button", { name: "Choose a day", exact: true }).click();
    await page.getByRole("button", { name: "The month after" }).click();
    await page.locator(".month-day", { hasText: /^12$/ }).click();
    await page.locator(".live-editor .cm-line", { hasText: "A task on Monday" }).waitFor();
    await page.goto(`${a.server.url}/#/graph`);
    // Nothing to poll for when nothing should happen: wait out the editor's save delay (gate 4
    // allows 1.5 seconds), then look.
    await page.waitForTimeout(2000);
    expect(snapshot(a.root)).toEqual(before);
    expect(a.exists("Daily/2031-04-07.md")).toBe(false);
    expect(a.exists("Daily/2031-05-10.md")).toBe(false);
    await page.close();
  });

  test("no page error in this area", () => {
    expect(a.errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 2. Reminders and focus
// ---------------------------------------------------------------------------------------------

/** A notice as it reached a tab: what its card shows. */
interface Arrival {
  kind: string;
  key: string;
  id?: string;
  title: string;
  body: string;
}
const arrivals = (page: Page) =>
  page.evaluate(() => (window as unknown as { arrivals: Arrival[] }).arrivals);
/** How many notices of a kind reached this tab, with these words. */
const arrived = async (page: Page, kind: string, words = "") =>
  (await arrivals(page)).filter((x) => x.kind === kind && x.body.includes(words)).length;
const card = (page: Page, text: string) => page.locator(".rem-card", { hasText: text });
const openBell = async (page: Page) => {
  if ((await page.locator(".bell-panel").count()) === 0) await page.locator(".bell-button").click();
  return page.locator(".bell-panel");
};
const closeBell = async (page: Page) => {
  if (await page.locator(".bell-panel").count()) await page.locator(".bell-button").click();
  await page.locator(".bell-panel").waitFor({ state: "detached" });
};

// The bell's Focus session (the ! one gets through, the rest are held and released in one
// notice), Done, a snooze coming back, and a link from a notification that answers nothing (rule
// 2.8) are checked in test/browser.test.ts: "a reminder: card, snooze, back once, Done; private
// words only on Pompom's own screen; Focus holds and releases; one nudge". Here each rule is
// checked on its own, counting what reaches the Mac and the tab, by a clock that only moves forward.
describe("2. Reminders and focus", { timeout: 90_000 }, () => {
  const DAY = "2031-05-14";
  const a = area(at(DAY, "08:00"));
  const mac = (words: string) => a.mac.filter((n) => n.body.includes(words)).length;
  /** Pompom knows the reminder before the clock moves past it. */
  const known = async (page: Page, day: string, words: string) =>
    expect
      .poll(
        async () =>
          (
            await api<{ reminders: { text: string }[] }>(page, "reminders", { date: day })
          ).reminders.some((r) => r.text.includes(words)),
        { timeout: 10_000 },
      )
      .toBe(true);

  test("2.1 a reminder fires once at its minute, through one route only, and waits in the bell until answered", async () => {
    a.write(`Daily/${DAY}.md`, "# Wednesday\n\n- [ ] 09:00 Feed the cat\n");
    const page = await a.page("#/graph");
    await known(page, DAY, "Feed the cat");
    await a.setNow(at(DAY, "08:59", 30));
    expect(mac("Feed the cat")).toBe(0);
    expect(await arrived(page, "reminder", "Feed the cat")).toBe(0);
    await a.setNow(at(DAY, "09:00", 10));
    await card(page, "Feed the cat").waitFor({ timeout: 10_000 });
    expect(mac("Feed the cat")).toBe(1);
    // Looked for again, and again a minute on: nothing more is sent.
    await a.server.remindNow();
    await a.setNow(at(DAY, "09:01"));
    expect(mac("Feed the cat")).toBe(1);
    expect(await arrived(page, "reminder", "Feed the cat")).toBe(1);
    // It waits in the bell, after a reload too, until it is answered.
    await page.reload();
    const bell = await openBell(page);
    const row = bell.locator(".rem", { hasText: "Feed the cat" });
    await row.waitFor();
    await row.getByRole("button", { name: "Done" }).click();
    await expect.poll(() => a.disk(`Daily/${DAY}.md`)).toContain("- [x] 09:00 Feed the cat");
    await expect.poll(() => row.count()).toBe(0);
    await page.close();
  });

  test("2.2 Done ticks the task; In 10 minutes brings it back once; Tomorrow moves it to the day after today", async () => {
    a.write(
      `Daily/${DAY}.md`,
      "# Wednesday\n\n- [ ] 09:30 Snooze me\n- [ ] 09:30 Move me\n- [ ] 09:30 Done me\n",
    );
    const page = await a.page("#/graph");
    await known(page, DAY, "Done me");
    // Startup's check can precede the first index sync. Establish the window before the tasks
    // fall due, even when 2.1 has not run: the first check recovers due tasks silently as missed.
    await a.server.remindNow();
    await a.setNow(at(DAY, "09:30", 10));
    for (const t of ["Snooze me", "Move me", "Done me"])
      await card(page, t).waitFor({ timeout: 10_000 });

    await card(page, "Done me").getByRole("button", { name: "Done" }).click();
    await expect.poll(() => a.disk(`Daily/${DAY}.md`)).toContain("- [x] 09:30 Done me");
    await expect.poll(() => card(page, "Done me").count()).toBe(0);

    await card(page, "Move me").getByRole("button", { name: "Tomorrow" }).click();
    await expect.poll(() => diskOr(a, "Daily/2031-05-15.md")).toContain("- [ ] 09:30 Move me");
    expect(a.disk(`Daily/${DAY}.md`)).not.toContain("Move me");

    await card(page, "Snooze me").getByRole("button", { name: "In 10 minutes" }).click();
    await expect.poll(() => card(page, "Snooze me").count()).toBe(0);
    const bell = await openBell(page);
    await bell.locator(".rem-snoozed", { hasText: "Snooze me" }).waitFor();
    await closeBell(page);
    // Not before its time; at its time, back once.
    await a.setNow(at(DAY, "09:35"));
    expect(await arrived(page, "reminder", "Snooze me")).toBe(1);
    await a.setNow(at(DAY, "09:40", 20));
    await card(page, "Snooze me").waitFor({ timeout: 10_000 });
    await a.setNow(at(DAY, "09:42"));
    expect(await arrived(page, "reminder", "Snooze me")).toBe(2);
    expect(mac("Snooze me")).toBe(2);
    await card(page, "Snooze me").getByRole("button", { name: "Done" }).click();
    await expect.poll(() => a.disk(`Daily/${DAY}.md`)).toContain("- [x] 09:30 Snooze me");
    await page.close();
  });

  test("2.3 unanswered for 10 minutes: one nudge, never two", async () => {
    a.write(`Daily/${DAY}.md`, "# Wednesday\n\n- [ ] 10:00 Nudge me once\n");
    const page = await a.page("#/graph");
    await known(page, DAY, "Nudge me once");
    await a.setNow(at(DAY, "10:00", 10));
    await card(page, "Nudge me once").waitFor({ timeout: 10_000 });
    await a.setNow(at(DAY, "10:05"));
    expect(await arrived(page, "nudge", "Nudge me once")).toBe(0);
    await a.setNow(at(DAY, "10:10", 20));
    await card(page, "Still waiting").waitFor({ timeout: 10_000 });
    for (const t of ["10:20", "10:30", "10:45"]) await a.setNow(at(DAY, t));
    expect(await arrived(page, "nudge", "Nudge me once")).toBe(1);
    expect(mac("Nudge me once")).toBe(2);
    const bell = await openBell(page);
    await bell
      .locator(".rem", { hasText: "Nudge me once" })
      .getByRole("button", { name: "Done" })
      .click();
    await expect.poll(() => a.disk(`Daily/${DAY}.md`)).toContain("- [x] 10:00 Nudge me once");
    await page.close();
  });

  test("2.4 quiet hours hold every reminder not marked !, a late one is held not missed, and all are released in one notice", async () => {
    const settings = a.disk("pompom.yaml");
    a.write("pompom.yaml", `${settings}quiet_hours: "11:00-11:30"\n`);
    a.write(
      `Daily/${DAY}.md`,
      "# Wednesday\n\n- [ ] 11:05 Quiet one\n- [ ] 11:10 Quiet two\n- [ ] !11:15 Loud one\n- [ ] 11:20 Late in quiet\n",
    );
    const page = await a.page("#/graph");
    await known(page, DAY, "Late in quiet");
    const before = a.mac.length;
    await a.setNow(at(DAY, "11:05", 10));
    await a.setNow(at(DAY, "11:10", 10));
    expect(a.mac.length).toBe(before);
    expect(await arrived(page, "reminder")).toBe(0);
    const bell = await openBell(page);
    await bell.locator(".rem-held", { hasText: "Quiet one" }).waitFor();
    await bell.locator(".rem-held", { hasText: "Quiet two" }).waitFor();
    await closeBell(page);
    // The ! one gets through.
    await a.setNow(at(DAY, "11:15", 10));
    await card(page, "Loud one").waitFor({ timeout: 10_000 });
    expect(mac("Loud one")).toBe(1);
    await card(page, "Loud one").getByRole("button", { name: "Done" }).click();
    await expect.poll(() => a.disk(`Daily/${DAY}.md`)).toContain("- [x] !11:15 Loud one");
    // The clock jumps past a reminder during the hold: held like the rest, not sent as missed.
    await a.setNow(at(DAY, "11:28"));
    await openBell(page);
    await bell.locator(".rem-held", { hasText: "Late in quiet" }).waitFor();
    expect(await bell.locator(".rem-missed").count()).toBe(0);
    await closeBell(page);
    expect(await arrived(page, "missed")).toBe(0);
    // The hours end: one notice for all three, and none of their own.
    await a.setNow(at(DAY, "11:31"));
    await card(page, "Back from Focus").waitFor({ timeout: 10_000 });
    await a.setNow(at(DAY, "11:32"));
    expect(await arrived(page, "held")).toBe(1);
    expect(a.mac.length).toBe(before + 2);
    expect(await arrived(page, "reminder", "Quiet")).toBe(0);
    await openBell(page);
    for (const t of ["Quiet one", "Quiet two", "Late in quiet"]) {
      const row = bell.locator(".rem", { hasText: t });
      expect(await row.getAttribute("class")).toContain("rem-open");
      await row.getByRole("button", { name: "Done" }).click();
      await expect.poll(() => row.count()).toBe(0);
    }
    a.write("pompom.yaml", settings);
    await page.close();
  });

  test("2.6 ticking, moving or rewording the task in its note closes its reminder and takes back its card", async () => {
    a.write(
      `Daily/${DAY}.md`,
      "# Wednesday\n\n- [ ] 13:00 Tick in the note\n- [ ] 13:00 Move from the Do zone\n- [ ] 13:00 Reword in the note\n",
    );
    const watching = await a.page("#/graph");
    await known(watching, DAY, "Reword in the note");
    // Pompom's first look for reminders only starts its window: made before 13:00, so this test
    // runs by itself too, not only after 2.1's.
    await a.setNow(at(DAY, "12:59"));
    await a.setNow(at(DAY, "13:00", 10));
    for (const t of ["Tick in the note", "Move from the Do zone", "Reword in the note"])
      await card(watching, t).waitFor({ timeout: 10_000 });

    // In another tab, opened after the cards, Today: the note and its Do zone.
    const page = await a.page("#/");
    const z = zone(page);
    await page
      .locator(".live-editor .cm-line", { hasText: "Tick in the note" })
      .locator(".cm-lp-task")
      .click();
    await expect
      .poll(() => a.disk(`Daily/${DAY}.md`), { timeout: 5000 })
      .toContain("- [x] 13:00 Tick in the note");
    // The Do zone hears of the tick from the server once it has read the file again: on a busy
    // runner past Vitest's 1 s default poll (16 runs failed here, Linux and the cloud Mac, 24-26
    // November 2026, always at this line), so it is given the disk's 5 s, as the line above.
    await expect.poll(() => z.row("Tick in the note").count(), { timeout: 5000 }).toBe(0);
    await z.row("Move from the Do zone").getByRole("button", { name: "Tomorrow" }).click();
    await expect
      .poll(() => diskOr(a, "Daily/2031-05-15.md"))
      .toContain("- [ ] 13:00 Move from the Do zone");
    await expect
      .poll(() => page.locator(".live-editor .cm-line", { hasText: "Move from" }).count())
      .toBe(0);
    await page.locator(".live-editor .cm-line", { hasText: "Reword in the note" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" today");
    await expect
      .poll(() => a.disk(`Daily/${DAY}.md`), { timeout: 5000 })
      .toContain("- [ ] 13:00 Reword in the note today");

    // At the next check each is closed: its card goes, and the bell no longer lists it.
    await a.setNow(at(DAY, "13:01"));
    for (const t of ["Tick in the note", "Move from the Do zone", "Reword in the note"])
      await expect.poll(() => card(watching, t).count(), { timeout: 10_000 }).toBe(0);
    const bell = await openBell(watching);
    await bell.locator(".bell-head").waitFor();
    // The bell's list may still be the one from before the check answered them: polled, as the
    // list reloads on the answer's event (seen failing on a loaded Mac, 7 November 2026).
    for (const t of ["Tick in the note", "Move from the Do zone", "Reword in the note"])
      await expect.poll(() => bell.locator(".rem", { hasText: t }).count()).toBe(0);
    // The reworded task is a new reminder whose time has passed: nothing from the old one waits.
    await page.close();
    await watching.close();
  });

  test("2.7 a private task's words never reach a card, a notification or a log; the bell shows them", async () => {
    a.write(
      "Private/Plans.md",
      `# Plans\n\n- [ ] 14:00 SECRET-PLAN visit the clinic [[Daily/${DAY}]]\n`,
    );
    const page = await a.page("#/graph");
    await known(page, DAY, "SECRET-PLAN");
    await a.setNow(at(DAY, "14:00", 10));
    await card(page, "Reminder from Pompom").waitFor({ timeout: 10_000 });
    expect(await page.locator(".rem-cards").textContent()).not.toContain("SECRET");
    expect(JSON.stringify(await arrivals(page))).not.toContain("SECRET");
    expect(JSON.stringify(a.mac)).not.toContain("SECRET");
    expect(a.mac.some((n) => n.body === "Reminder from Pompom")).toBe(true);
    // The bell is Pompom's own screen: it names the task.
    const bell = await openBell(page);
    const row = bell.locator(".rem", { hasText: "SECRET-PLAN visit the clinic" });
    await row.waitFor();
    await row.getByRole("button", { name: "Done" }).click();
    await expect.poll(() => a.disk("Private/Plans.md")).toContain("- [x] 14:00 SECRET-PLAN");
    expect(a.logs.join("\n")).not.toContain("SECRET");
    await page.close();
  });

  // Last: the clock jumps overnight, and every later check is on the next day.
  test("2.5 the Mac asleep across a reminder's time: one missed notice, the reminder in the bell and Today", async () => {
    a.write(`Daily/${DAY}.md`, "# Wednesday\n\n- [ ] 20:00 Asleep one\n- [ ] 20:15 Asleep two\n");
    const page = await a.page("#/graph");
    await known(page, DAY, "Asleep two");
    await a.setNow(at(DAY, "19:59"));
    const before = a.mac.length;
    await a.setNow(at("2031-05-15", "09:00"));
    await card(page, "Missed").waitFor({ timeout: 10_000 });
    expect(await arrived(page, "missed")).toBe(1);
    expect(await arrived(page, "reminder", "Asleep")).toBe(0);
    expect(a.mac.length).toBe(before + 1);
    expect(mac("Asleep")).toBe(0);
    const bell = await openBell(page);
    await bell.locator(".rem-missed", { hasText: "Asleep one" }).waitFor();
    await bell.locator(".rem-missed", { hasText: "Asleep two" }).waitFor();
    await closeBell(page);
    // Today, now the fifteenth, lists them first.
    await page.goto(`${a.server.url}/#/`);
    await expect
      .poll(() => page.locator(".day-title .note-title").textContent())
      .toBe("Thursday, 15 May");
    await expect.poll(zone(page).missed, { timeout: 10_000 }).toEqual(["Asleep one", "Asleep two"]);
    // Tomorrow from the bell: the day after today, the sixteenth, not the day after the task's.
    await openBell(page);
    await bell
      .locator(".rem", { hasText: "Asleep one" })
      .getByRole("button", { name: "Tomorrow" })
      .click();
    await expect.poll(() => diskOr(a, "Daily/2031-05-16.md")).toContain("- [ ] 20:00 Asleep one");
    expect(diskOr(a, "Daily/2031-05-15.md")).not.toContain("Asleep one");
    expect(a.disk(`Daily/${DAY}.md`)).not.toContain("Asleep one");
    await page.close();
  });

  test("no page error in this area", () => {
    expect(a.errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Notes, links and folders
// ---------------------------------------------------------------------------------------------

/** Open a note in the editor once the server can show it, so no request meets a 404. */
const openNote = async (a: Area, page: Page, path: string) => {
  await expect
    .poll(
      () =>
        api(page, "render", { note: path, target: "app" }).then(
          () => true,
          () => false,
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
  await page.goto(`${a.server.url}/#/note/${path.split("/").map(encodeURIComponent).join("/")}`);
  await page.locator(".live-editor .cm-content").waitFor();
};
/** The titles listed under Backlinks, or Unlinked mentions, in the side rail. */
const rail = (page: Page, heading: "Backlinks" | "Unlinked mentions") =>
  page
    .locator(".rail section", { has: page.locator(".rail-title", { hasText: heading }) })
    .locator(".backlink-title")
    .allTextContents();

describe("3. Notes, links and folders", { timeout: 60_000 }, () => {
  const a = area(at("2031-05-14", "10:00"));

  // 3.1, a path such as Projects/Gripper/Kick-off from the command bar making the note and its
  // folders, and 3.3's Move control, are checked in test/browser.test.ts: "folders: a path in the
  // command bar makes the note and its folders; Move puts a note in another, links updated".

  // Renaming one link and undoing it is checked in test/browser.test.ts: "the title is edited in
  // place; renaming asks first, updates links, and undoes as one". Here: every kind of link, in
  // every note, and the backlinks.
  test("3.2 a daily note in the side rail is named by its day: its backlinks, the link to it in their words, and Around this note (20 October 2026)", async () => {
    a.write("Daily/2031-05-13.md", "RTF EP 14 [[Daily/2031-05-14]] 11am\n");
    a.write("Daily/2031-05-14.md", "Recording day.\n");
    // A date typed as words stays as written; so does a link with its own label or heading.
    a.write(
      "Daily/2031-05-12.md",
      "Due 2031-05-14, see [[Daily/2031-05-14]].\n\nThen [[2031-05-14|the recording]] and [[2031-05-14#Plans]], 2031-05-14.\n",
    );
    const page = await a.page("#/graph");
    await openNote(a, page, "Daily/2031-05-14.md");
    await expect
      .poll(() => rail(page, "Backlinks"), { timeout: 10_000 })
      .toEqual(["Mon 12 May", "Tue 13 May"]);
    const card = page.locator(".backlink", { hasText: "Tue 13 May" });
    // The day says where it is, so no "Daily" under it; the link here reads as this day.
    expect(await card.locator(".backlink-where").count()).toBe(0);
    expect(await card.locator(".backlink-text").textContent()).toBe("RTF EP 14 Wed 14 May 11am");
    expect(await card.locator("mark").textContent()).toBe("Wed 14 May");
    await expect
      .poll(() => page.locator(".around-name.me").textContent(), { timeout: 10_000 })
      .toBe("Wed 14 May");
    const other = page.locator(".backlink", { hasText: "Mon 12 May" });
    expect(await other.locator(".backlink-text").allTextContents()).toEqual([
      "Due 2031-05-14, see Wed 14 May.",
      "Then the recording and 2031-05-14, 2031-05-14.",
    ]);
    expect((await page.locator(".around-node title").allTextContents()).sort()).toEqual([
      "Mon 12 May",
      "Tue 13 May",
    ]);
    expect(a.errors).toEqual([]);
  });

  test("3.2 renaming a note updates every link to it, in every note, and its backlinks follow", async () => {
    a.write("Gripper spec.md", "# Gripper spec\n\nSizes and forces.\n\n## Sizes\n\nSmall.\n");
    a.write(
      "Design review.md",
      "# Design review\n\nSee [[Gripper spec]] and [[Gripper spec|the spec]].\n",
    );
    a.write("Projects/Arm notes.md", "# Arm notes\n\nSizes in [[Gripper spec#Sizes]].\n");
    a.write("夹爪.md", "# 夹爪\n\n规格见 [[Gripper spec]]。\n");
    const page = await a.page("#/graph");
    await openNote(a, page, "Gripper spec.md");
    await expect
      .poll(() => rail(page, "Backlinks"), { timeout: 10_000 })
      .toEqual(expect.arrayContaining(["Design review", "Arm notes", "夹爪"]));
    const title = page.getByLabel("Title");
    await title.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Gripper design");
    await page.keyboard.press("Enter");
    await page.locator(".rename-confirm").waitFor();
    await page.keyboard.press("Enter");
    await expect.poll(() => decodeURIComponent(page.url())).toContain("Gripper design.md");
    expect(a.exists("Gripper spec.md")).toBe(false);
    expect(a.disk("Gripper design.md")).toContain("Sizes and forces.");
    expect(a.disk("Design review.md")).toBe(
      "# Design review\n\nSee [[Gripper design]] and [[Gripper design|the spec]].\n",
    );
    expect(a.disk("Projects/Arm notes.md")).toBe(
      "# Arm notes\n\nSizes in [[Gripper design#Sizes]].\n",
    );
    expect(a.disk("夹爪.md")).toBe("# 夹爪\n\n规格见 [[Gripper design]]。\n");
    await expect
      .poll(() => rail(page, "Backlinks"), { timeout: 10_000 })
      .toEqual(expect.arrayContaining(["Design review", "Arm notes", "夹爪"]));
    await page.close();
  });

  // There is no screen for moving a note yet: the command the screens would call is used.
  test("3.3 moving a note to another folder updates the links to it", async () => {
    a.write("Sensor log.md", "# Sensor log\n\nReadings.\n");
    a.write(
      "Bench notes.md",
      "# Bench notes\n\nBy name [[Sensor log]], by path [[Projects/Wiring plan]].\n",
    );
    a.write("Projects/Wiring plan.md", "# Wiring plan\n\nRed to red.\n");
    const page = await a.page("#/graph");
    await openNote(a, page, "Bench notes.md");
    await api(page, "note move", { note: "Projects/Wiring plan.md", folder: "Archive/Wiring" });
    await api(page, "note move", { note: "Sensor log.md", folder: "Lab" });
    expect(a.exists("Archive/Wiring/Wiring plan.md")).toBe(true);
    expect(a.exists("Lab/Sensor log.md")).toBe(true);
    const bench = a.disk("Bench notes.md");
    expect(bench).not.toContain("[[Projects/Wiring plan]]");
    // Each link still reaches its note: by the new path, or by a name that is still unique.
    expect(bench).toMatch(/\[\[(Archive\/Wiring\/)?Wiring plan\]\]/);
    expect(bench).toMatch(/\[\[(Lab\/)?Sensor log\]\]/);
    for (const moved of ["Archive/Wiring/Wiring plan.md", "Lab/Sensor log.md"]) {
      await openNote(a, page, moved);
      await expect
        .poll(() => rail(page, "Backlinks"), { timeout: 10_000 })
        .toContain("Bench notes");
    }
    await page.close();
  });

  test("3.4 a saved change shows in search and backlinks within a second", async () => {
    a.write("Fresh words.md", "# Fresh words\n\nNothing yet.\n");
    const target = await a.page("#/graph");
    await openNote(a, target, "Attention.md");
    const page = await a.page("#/graph");
    await openNote(a, page, "Fresh words.md");
    await page.locator(".live-editor .cm-line", { hasText: "Nothing yet." }).click();
    await page.keyboard.press("End");
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", " Zebrafinchery, see [[Attention]].");
      document
        .querySelector(".live-editor .cm-content")
        ?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    });
    await expect
      .poll(() => a.disk("Fresh words.md"), { timeout: 5000, interval: 20 })
      .toContain("Zebrafinchery, see [[Attention]].");
    const saved = Date.now();
    const found = async () =>
      (
        await api<{ results: { path: string }[] }>(page, "search", { query: "zebrafinchery" })
      ).results.some((r) => r.path === "Fresh words.md");
    await expect.poll(found, { timeout: 1000, interval: 50 }).toBe(true);
    await expect
      .poll(() => rail(target, "Backlinks"), { timeout: Math.max(0, 1000 - (Date.now() - saved)) })
      .toContain("Fresh words");
    expect(Date.now() - saved).toBeLessThan(1000);
    await page.close();
    await target.close();
  });

  test("3.4b a note already shown takes its new backlinks as soon as they answer, not after its whole render too", async () => {
    const target = await a.page("#/graph");
    await openNote(a, target, "Attention.md");
    await expect.poll(() => rail(target, "Backlinks")).not.toContain("Slow render");
    // From here this tab's renders answer four seconds late, as on a busy computer.
    await target.route("**/api/render", async (route) => {
      await new Promise((r) => setTimeout(r, 4000));
      await route.continue().catch(() => {});
    });
    a.write("Slow render.md", "# Slow render\n\nSee [[Attention]].\n");
    // Fails without it: the backlink waited for the late render.
    await expect
      .poll(() => rail(target, "Backlinks"), { timeout: 2500, interval: 50 })
      .toContain("Slow render");
    await target.unroute("**/api/render");
    await target.close();
  });

  test("3.4c a note already shown keeps one question for backlinks under way through a stream of changes elsewhere: never dropped, never piled up", async () => {
    const target = await a.page("#/graph");
    await openNote(a, target, "Attention.md");
    await expect.poll(() => rail(target, "Backlinks")).not.toContain("Steady stream");
    // From here each answer for links takes 1.5 s, and another note changes every 300 ms.
    let waiting = 0;
    let most = 0;
    await target.route("**/api/links", async (route) => {
      // Counted: the backlinks asked for; unlinked mentions are asked apart, once the page is up.
      const backlinks = !route.request().postData()?.includes('"mentions":true');
      if (backlinks) most = Math.max(most, ++waiting);
      await new Promise((r) => setTimeout(r, 1500));
      if (backlinks) waiting--;
      await route.continue().catch(() => {});
    });
    let busy = true;
    const others = (async () => {
      for (let i = 0; busy && i < 20; i++) {
        a.write(`Busy elsewhere/Busy ${i}.md`, `# Busy ${i}\n\nNothing linked.\n`);
        await new Promise((r) => setTimeout(r, 300));
      }
    })();
    try {
      a.write("Steady stream.md", "# Steady stream\n\nSee [[Attention]].\n");
      // Fails without it: each change elsewhere dropped the question under way and asked again.
      await expect
        .poll(() => rail(target, "Backlinks"), { timeout: 3500, interval: 50 })
        .toContain("Steady stream");
      // And the questions never pile up behind one another, holding the connections a save needs.
      expect(most).toBe(1);
    } finally {
      busy = false;
      await others;
      await target.unroute("**/api/links");
      await target.close();
    }
  });

  // A clashing alias warned of is checked in test/browser.test.ts: "aliases under the title:
  // added, warned of a clash, removed".
  test("3.5 an alias finds the note and links to it", async () => {
    a.write(
      "Grasp planning.md",
      "---\naliases: [抓取规划, Grasp planner]\n---\n\n# Grasp planning\n\nHow the hand closes.\n",
    );
    a.write("Uses alias.md", "# Uses alias\n\nWe use the [[Grasp planner]] here.\n");
    const page = await a.page("#/graph");
    await openNote(a, page, "Uses alias.md");
    // Search by the alias, from the command bar.
    await page.keyboard.press("ControlOrMeta+k");
    await page.locator(".bar-input").fill("抓取规划");
    await page
      .locator(".bar-result", { hasText: "Grasp planning" })
      .first()
      .waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await page.locator(".bar-panel").waitFor({ state: "detached" });
    // The link by the alias opens the note, with a click on the note at rest.
    await page.locator(".live-editor .cm-content").getByText("Grasp planner").first().click();
    await expect.poll(() => decodeURIComponent(page.url())).toContain("#/note/Grasp planning.md");
    await expect.poll(() => rail(page, "Backlinks"), { timeout: 10_000 }).toContain("Uses alias");
    await page.close();
  });

  test("3.6 unlinked mentions list notes that name this one without linking it; linking one moves it to backlinks", async () => {
    a.write("Lidar calibration.md", "# Lidar calibration\n\nThe steps.\n");
    a.write("Field log.md", "# Field log\n\nSpent the day on lidar calibration again.\n");
    const page = await a.page("#/graph");
    await openNote(a, page, "Lidar calibration.md");
    await expect
      .poll(() => rail(page, "Unlinked mentions"), { timeout: 10_000 })
      .toContain("Field log");
    expect(await rail(page, "Backlinks")).not.toContain("Field log");
    a.write("Field log.md", "# Field log\n\nSpent the day on [[lidar calibration]] again.\n");
    await expect.poll(() => rail(page, "Backlinks"), { timeout: 10_000 }).toContain("Field log");
    await expect.poll(() => rail(page, "Unlinked mentions")).not.toContain("Field log");
    await page.close();
  });

  test("3.6b a note naming this one in several passages is one card, its long name wrapped inside it", async () => {
    const long = "Field_log_of_the_lidar_calibration_series_merged_with_the_gripper_trials_v1_1";
    a.write("Gripper torque.md", "# Gripper torque\n\nThe numbers.\n");
    a.write(
      `${long}.md`,
      `# ${long}\n\nGripper torque was low.\n\nThen gripper torque again.\n\nGripper torque, a third time.\n`,
    );
    const page = await a.page("#/graph");
    await openNote(a, page, "Gripper torque.md");
    await expect.poll(() => rail(page, "Unlinked mentions"), { timeout: 10_000 }).toEqual([long]);
    const card = page
      .locator(".rail section", {
        has: page.locator(".rail-title", { hasText: "Unlinked mentions" }),
      })
      .locator(".backlink")
      .first();
    expect(await card.locator(".backlink-text").count()).toBe(3);
    // The name stays inside its card: nothing in the card is wider than the card.
    expect(await card.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await page.close();
  });

  // Moving to the trash and putting back from the page and from the Trash panel are checked in
  // test/browser.test.ts: "a note moved to the trash is found in the Trash panel and put back".
  // Here: in a folder, with links to it.
  test("3.7 deleting a note puts it in the trash with its links left as they are; putting it back restores it at its path", async () => {
    a.write("Projects/Doomed idea.md", "# Doomed idea\n\nNot this one.\n");
    const keeper =
      "# Keeper\n\nOnce there was [[Doomed idea]], and [[Projects/Doomed idea|again]].\n";
    a.write("Keeper.md", keeper);
    const page = await a.page("#/graph");
    await openNote(a, page, "Projects/Doomed idea.md");
    await expect.poll(() => rail(page, "Backlinks"), { timeout: 10_000 }).toContain("Keeper");
    // The bin moves it at once, with Undo on the line, no question first (trash plan D8).
    await page.getByRole("button", { name: "The note's menu" }).first().click();
    await page.getByRole("menuitem", { name: "Move to the trash" }).click();
    // A note written by another app a moment ago is checkpointed first (trash plan 4.7): about
    // 1.5 s here, 0.2 s once history already holds it.
    await expect.poll(() => a.exists("Projects/Doomed idea.md"), { timeout: 10_000 }).toBe(false);
    expect(a.disk("Keeper.md")).toBe(keeper);
    await page.locator(".trash-button").click();
    const row = page.locator(".trash-sheet .trash-row", { hasText: "Doomed idea" });
    await row.waitFor();
    // Put back shows on the row under the pointer (the Trash sheet, docs/trash-plan.md 4.2).
    await row.hover();
    await row.getByRole("button", { name: "Put back" }).click();
    await expect.poll(() => a.exists("Projects/Doomed idea.md")).toBe(true);
    expect(a.disk("Projects/Doomed idea.md")).toBe("# Doomed idea\n\nNot this one.\n");
    expect(a.disk("Keeper.md")).toBe(keeper);
    await expect.poll(() => rail(page, "Backlinks"), { timeout: 10_000 }).toContain("Keeper");
    await page.close();
  });

  test("no page error in this area", () => {
    expect(a.errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 5. Writing safely
// ---------------------------------------------------------------------------------------------

// 5.4 is checked in test/browser.test.ts: "7b. A line selected with a triple click is made bold
// without its line break; lines each get their own marks" and "7c. --- typed under a line of text
// draws a rule, not a heading; elsewhere it is left as typed".
// 5.5 is checked there too: "selected text has a bar of what the keys do: Copy, Bold, Italic, Task".
describe("5. Writing safely", { timeout: 90_000 }, () => {
  const a = area(at("2031-05-14", "10:00"));

  // Keep my version, and an outside edit taken in when nothing is unsaved, are checked in
  // test/browser.test.ts: "changed in two places: Keep my version saves mine, Use the other version keeps mine in
  // recent saves" and "a change made elsewhere is taken in when nothing is unsaved, and never
  // overwritten". Here: after Use the other version, mine is there to read in the note's recent saves.
  test("5.1 an outside edit while typing: Use the other version keeps mine in recent saves, so nothing is lost", async () => {
    a.write("Both sides.md", "# Both sides\n\nStart.\n");
    const page = await a.page("#/graph");
    await openNote(a, page, "Both sides.md");
    await page.locator(".cm-line", { hasText: "Start." }).click();
    await page.keyboard.press("End");
    a.write("Both sides.md", "# Both sides\n\nTheirs.\n");
    await page.keyboard.type(" Mine.");
    await page.getByRole("button", { name: "Use the other version" }).waitFor({ timeout: 40_000 });
    expect(a.disk("Both sides.md")).toBe("# Both sides\n\nTheirs.\n");
    await page.getByRole("button", { name: "Use the other version" }).click();
    await expect
      .poll(() => page.locator(".live-editor .cm-content").textContent())
      .toContain("Theirs.");
    expect(a.disk("Both sides.md")).toBe("# Both sides\n\nTheirs.\n");
    const saves = page.locator('h3.rail-subtitle:text-is("Recent saves") + ol .history-row');
    await saves.first().waitFor({ timeout: 10_000 });
    await expect
      .poll(() => savedTexts(page), { timeout: 10_000 })
      .toContainEqual(expect.stringContaining("Start. Mine."));
    await page.close();
  });

  // Text that could not be saved, offered back after a reload, is checked in test/browser.test.ts:
  // "text that could not be saved is offered back when the note opens again". Here: the tab closed
  // before the save could be made.
  test("5.2 text typed but not saved, the tab closed, is offered back next time", async () => {
    a.write("Closed tab.md", "# Closed tab\n\nSaved part.\n");
    const page = await a.page("#/graph");
    await openNote(a, page, "Closed tab.md");
    // Saves never arrive, so the tab closes with the words unsaved.
    await page.route("**/api/note/write", (route) => route.abort());
    await page.route("**/api/note/keep", (route) => route.abort());
    await page.locator(".cm-line", { hasText: "Saved part." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Typed, then the tab closed.");
    await page.close();
    expect(a.disk("Closed tab.md")).toBe("# Closed tab\n\nSaved part.\n");
    const next = await a.page("#/graph");
    await openNote(a, next, "Closed tab.md");
    await next.getByRole("button", { name: "Put it back" }).click();
    await expect
      .poll(() => a.disk("Closed tab.md"), { timeout: 5000 })
      .toBe("# Closed tab\n\nSaved part. Typed, then the tab closed.\n");
    await next.close();
  });

  // Putting a version back is checked in test/browser.test.ts: "history shows earlier versions and
  // puts one back, keeping the current one". Here: the version replaced is there to read after.
  test("5.3 history restores an earlier version, and the version replaced stays in history", async () => {
    a.write("Versions.md", "# Versions\n\nFirst draft.\n");
    const page = await a.page("#/graph");
    await openNote(a, page, "Versions.md");
    await page.locator(".cm-line", { hasText: "First draft." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Second thoughts.");
    await expect
      .poll(() => a.disk("Versions.md"), { timeout: 5000 })
      .toBe("# Versions\n\nFirst draft. Second thoughts.\n");
    // The first draft, from recent saves, put back whole.
    const first = (t: string) => t === "# Versions\n\nFirst draft.\n";
    await expect
      .poll(async () => (await openSave(page, first)).some(first), { timeout: 10_000 })
      .toBe(true);
    await page.getByRole("button", { name: "Put this version back" }).click();
    await page.getByRole("button", { name: "Put it back" }).click();
    // The editor makes it at once; the disk has it after the editing session so far is made a
    // checkpoint of its own (a git commit) and the put-back saved as another: about a second on
    // the cloud Mac (10 December 2026), so the disk is given the browser test's 5 s.
    await expect
      .poll(() => page.locator(".live-editor .cm-content").textContent())
      .not.toContain("Second thoughts.");
    await expect
      .poll(() => a.disk("Versions.md"), { timeout: 5000 })
      .toBe("# Versions\n\nFirst draft.\n");
    // Kept first, then written over (rule 6): asked of history itself the moment the disk has the put-back,
    // with no wait, in the recent saves and in the vault's git, so a lost version never reads as a slow panel.
    const kept = await api<{ versions: { id: number }[]; checkpoints: { commit: string }[] }>(
      page,
      "history list",
      { note: "Versions.md" },
    );
    const shown = async (input: object) =>
      (await api<{ text: string | null }>(page, "history show", input)).text;
    const second = "# Versions\n\nFirst draft. Second thoughts.\n";
    const saves = await Promise.all(kept.versions.map((v) => shown({ id: v.id })));
    expect(saves, "the recent saves").toContain(second);
    const commits = await Promise.all(
      kept.checkpoints.map((c) => shown({ commit: c.commit, note: "Versions.md" })),
    );
    expect(commits, "the vault's git").toContain(second);
    // Then read as a person would, in the note's panel.
    await expect
      .poll(() => savedTexts(page), { timeout: 10_000 })
      .toContainEqual(expect.stringContaining("First draft. Second thoughts."));
    await page.close();
  });

  test("no page error in this area", () => {
    expect(a.errors).toEqual([]);
  });
});

/**
 * Open the note's recent saves one by one, as the user would, until one's text passes `wanted`; it is
 * left open. Returns every text read on the way.
 */
async function openSave(page: Page, wanted: (text: string) => boolean): Promise<string[]> {
  const rows = page.locator('h3.rail-subtitle:text-is("Recent saves") + ol .history-row');
  const out: string[] = [];
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i);
    const item = row.locator("xpath=..");
    // A row already open would close on a click.
    if ((await item.locator(".history-version").count()) === 0) await row.click();
    // A save made meanwhile comes in on top and moves every row down, so the row asked for may not be
    // the one opened: given up soon, and the caller's poll reads the list again from its start.
    await item.locator(".history-version").waitFor({ timeout: 1500 });
    const text = item.locator(".history-text");
    // A save with no text: the note did not exist yet.
    if ((await text.count()) === 0) continue;
    const t = (await text.textContent()) ?? "";
    out.push(t);
    if (wanted(t)) break;
  }
  return out;
}
const savedTexts = (page: Page) => openSave(page, () => false);

// ---------------------------------------------------------------------------------------------
// 5b. Writes under another name than the user's (15 December 2026: "test History with an
// agent's write too"). In 0.1 these are: a note a connected agent adds (it can replace nothing), an
// answer put in a note (Ask), a passage echoed into a note, and the terminal, which is recorded as
// "you" whoever types there. Each time the question is put to history once, the moment the write has
// answered, with no wait: is the text it replaced there, whole, and under whose name?
// ---------------------------------------------------------------------------------------------

const CLI = join(ROOT, "apps/cli/src/main.ts");
// On Windows a process of its own needs the suite's Windows answers given again (where git is, the
// access lists): the registry is closed to tests, and without git history records nothing.
const CHILD = new URL("./windows-child.ts", import.meta.url).href;
const cliArgs = (args: string[]) => [
  ...["--import", "tsx", "--conditions=source", "--import", CHILD],
  CLI,
  ...args,
];

/**
 * The terminal, as an agent with a shell runs it: a process of its own; its exit code, its answer and
 * what it said beside it.
 */
function pompom(
  vault: string,
  args: string[],
): Promise<{ code: number | null; out: string; said: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, cliArgs([...args, "--json", "--vault", vault]), {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let said = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      said += d;
    });
    child.on("error", fail);
    child.on("close", (code) => done({ code, out, said }));
  });
}

interface McpAnswer {
  error?: { message: string };
  result?: { isError: boolean; content: { text: string }[] };
}

/** A connected agent: `pompom mcp` running as Claude Desktop runs it, with this client's token. */
function agent(vault: string, vaultId: string, name: string) {
  const made = requestClient(vaultId, { name, scope: "append" });
  approveClient(vaultId, made.client.id);
  const child = spawn(process.execPath, cliArgs(["mcp", "--vault", vault]), {
    cwd: ROOT,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, POMPOM_TOKEN: made.token },
  });
  let said = "";
  let errors = "";
  child.stderr.on("data", (d) => {
    errors += d;
  });
  const waiting = new Map<number, (m: McpAnswer) => void>();
  child.stdout.on("data", (d) => {
    said += d;
    for (let at = said.indexOf("\n"); at >= 0; at = said.indexOf("\n")) {
      const m = JSON.parse(said.slice(0, at)) as McpAnswer & { id: number };
      said = said.slice(at + 1);
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    }
  });
  let id = 0;
  return {
    token: made.token,
    tool: (tool: string, args: object) =>
      new Promise<McpAnswer>((done, fail) => {
        child.once("close", () => fail(new Error(`pompom mcp ended: ${errors}`)));
        waiting.set(++id, done);
        const params = { name: tool, arguments: args };
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params })}\n`,
        );
      }),
    stop: () =>
      new Promise<void>((done) => {
        if (child.exitCode !== null) return done();
        child.once("close", () => done());
        child.stdin.end();
      }),
  };
}

interface Kept {
  author: string;
  reason: string;
  text: string | null;
}
type Asker = <T>(name: string, input: object) => Promise<T>;

/** Everything history holds of a note now, asked once: its recent saves, then its checkpoints. */
async function historyOf(ask: Asker, note: string): Promise<{ saves: Kept[]; all: Kept[] }> {
  const list = await ask<{
    versions: { id: number; author: string; reason: string }[];
    checkpoints: { commit: string; author: string; message: string }[];
  }>("history list", { note });
  const read = async (input: object) =>
    (await ask<{ text: string | null }>("history show", input)).text;
  const saves: Kept[] = [];
  for (const v of list.versions)
    saves.push({ author: v.author, reason: v.reason, text: await read({ id: v.id }) });
  const all = [...saves];
  for (const c of list.checkpoints)
    all.push({ author: c.author, reason: c.message, text: await read({ commit: c.commit, note }) });
  return { saves, all };
}

describe("5b. An agent's writes, kept in history", { timeout: 120_000 }, () => {
  const a = area(at("2031-05-14", "10:00"), {
    terminal: true,
    secrets: { "provider.anthropic": ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-") },
    transport: {
      async send({ purpose }) {
        const text =
          purpose === "ask.searches"
            ? "world model\nlearned simulator"
            : "A world model is a learned simulator [1].";
        return { text, tokensIn: 120, tokensOut: 20, stop: "finished" };
      },
    },
  });
  let claude: ReturnType<typeof agent>;
  let other: ReturnType<typeof agent>;
  let vaultId = "";
  // Every round's notes are its own, so a round repeated meets nothing of the one before.
  let round = 0;
  beforeAll(() => {
    vaultId = /^id: (\S+)$/m.exec(a.disk("pompom.yaml"))?.[1] as string;
    setGrant(vaultId, "cli", true);
    claude = agent(a.root, vaultId, "Claude");
    other = agent(a.root, vaultId, "Scribe");
  });
  afterAll(async () => {
    await claude?.stop();
    await other?.stop();
  });
  beforeEach(() => {
    round++;
  });

  const asker =
    (page: Page): Asker =>
    (name, input) =>
      api(page, name, input);
  /** Write a note from outside and have the server know it. */
  const put = async (path: string, text: string) => {
    a.write(path, text);
    await a.server.host.syncFiles([path]);
  };
  /** Type at the end of the line holding `on`, in the note open on the page. */
  const typeAfter = async (page: Page, on: string, words: string) => {
    await page.locator(".cm-line", { hasText: on }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(words);
  };
  /** Type and keep the words unsaved: saves are held, and the server has been told of them. */
  const typeUnsaved = async (page: Page, on: string, words: string) => {
    await page.route("**/api/note/write", (route) => route.abort());
    await typeAfter(page, on, words);
    await page.locator(".cm-line", { hasText: words.trim() }).waitFor();
  };
  /** A conversation with one answer, ready to be put in a note. */
  const answered = async (page: Page): Promise<string> => {
    let thread = "";
    // The check for private passages may still be getting ready on a fresh server.
    await expect
      .poll(
        async () => {
          const r = await api<{ thread?: string }>(page, "ask", {
            question: "What is a world model?",
          }).catch(() => ({ thread: "" }));
          thread = r.thread ?? "";
          return thread !== "";
        },
        { timeout: 30_000, intervals: [300, 1000] },
      )
      .toBe(true);
    return thread;
  };
  type Accepted = { waiting: boolean; path: string };

  test("5.6 a connected agent adds a note under its name and can replace nothing: not its own note, another agent's or yours", async () => {
    const page = await a.page("#/graph");
    const name = `Points ${round}`;
    const mine = `Mine ${round}.md`;
    const words = `# Mine ${round}\n\nMy own words.\n`;
    await put(mine, words);
    const added = await claude.tool("note_add", { name, text: "The first text.\n" });
    expect(added.result?.isError, JSON.stringify(added)).toBe(false);
    const path = `Agents/Claude/${name}.md`;
    const first = a.disk(path);
    expect(first).toContain("The first text.");
    expect(await api(page, "note made-by", { path })).toMatchObject({ by: "Claude" });
    // The same name again, straight after: refused, and the first text is whole.
    const again = await claude.tool("note_add", { name, text: "The second text.\n" });
    expect(again.result?.isError).toBe(true);
    expect(a.disk(path)).toBe(first);
    // Two agents adding one name together: each in a folder of its own, neither over the other.
    const both = `Both ${round}`;
    const [one, two] = await Promise.all([
      claude.tool("note_add", { name: both, text: "From Claude.\n" }),
      other.tool("note_add", { name: both, text: "From Scribe.\n" }),
    ]);
    expect([one.result?.isError, two.result?.isError]).toEqual([false, false]);
    expect(a.disk(`Agents/Claude/${both}.md`)).toContain("From Claude.");
    expect(a.disk(`Agents/Scribe/${both}.md`)).toContain("From Scribe.");
    // No tool writes to a note that is there, and the route behind the tools refuses it too.
    const write = { note: mine, text: "Gone.\n", expected: sha(words) };
    expect((await claude.tool("note_write", write)).error?.message).toBe("No such tool.");
    for (const [command, input] of [
      ["note/write", write],
      ["note/append", { note: mine, text: "More." }],
    ] as const) {
      const res = await fetch(`${a.server.url}/guest/${command}`, {
        method: "POST",
        headers: { authorization: `Bearer ${claude.token}`, "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      expect(res.ok, command).toBe(false);
    }
    expect(a.disk(mine)).toBe(words);
    await page.close();
  });

  test("5.7 an agent's note undone is gone from the folder, and its text is in history at once", async () => {
    const page = await a.page("#/graph");
    const name = `Undone ${round}`;
    const added = await claude.tool("note_add", { name, text: "Words the agent wrote.\n" });
    const { path, change } = JSON.parse(added.result?.content[0]?.text as string) as {
      path: string;
      change: number;
    };
    const text = a.disk(path);
    await api(page, "change undo", { id: change });
    expect(a.exists(path)).toBe(false);
    // By the undo's own recent save: a checkpoint made of the note may hold its text as well.
    const { saves } = await historyOf(asker(page), path);
    expect(saves).toContainEqual(expect.objectContaining({ author: "you", text }));
    await page.close();
  });

  test("5.8 an answer put in a note waits for words not saved, is refused over words it was not shown, and keeps the text it replaces under Ask's name", async () => {
    const page = await a.page("#/graph");
    const thread = await answered(page);
    const path = `Put ${round}.md`;
    const start = `# Put ${round}\n\nMine.\n`;
    await put(path, start);
    await openNote(a, page, path);
    const shown = () =>
      api<{ id: string; text: string }>(page, "ask put", { thread, turn: 1, into: path });
    const early = await shown();
    await typeUnsaved(page, "Mine.", " Typed.");
    expect(await api<Accepted>(page, "ask put accept", { id: early.id })).toMatchObject({
      waiting: true,
    });
    expect(a.disk(path)).toBe(start);
    // Saved now, the answer shown before them no longer fits.
    await page.unroute("**/api/note/write");
    await page.keyboard.type(" Saved.");
    const typed = `# Put ${round}\n\nMine. Typed. Saved.\n`;
    await expect.poll(() => a.disk(path), { timeout: 20_000 }).toBe(typed);
    await expect(api(page, "ask put accept", { id: early.id })).rejects.toThrow(/409/);
    expect(a.disk(path)).toBe(typed);
    // Asked and put in from the command bar, as a person does, straight after the save.
    const input = await bar(page);
    await input.fill("What is a world model good for?");
    await input.press("Shift+ControlOrMeta+Enter");
    await page.getByRole("button", { name: `Put in Put ${round}` }).click({ timeout: 30_000 });
    await page.getByRole("button", { name: "Put it in" }).click();
    await expect.poll(() => a.disk(path), { timeout: 20_000 }).toContain("learned simulator");
    const { saves } = await historyOf(asker(page), path);
    expect(saves).toContainEqual({ author: "Ask", reason: "Put an answer in a note", text: typed });
    expect(a.disk(path)).toContain("learned simulator");
    expect(a.disk(path).startsWith(typed.trimEnd())).toBe(true);
    const withAnswer = a.disk(path);
    // Taken back with Cmd-Z in the note: what Ask had written is in history at once too.
    await expect
      .poll(() => page.locator(".live-editor .cm-content").textContent(), { timeout: 20_000 })
      .toContain("learned simulator");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.locator(".bar-panel").waitFor({ state: "detached" });
    await page.locator(".live-editor .cm-content").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => a.disk(path), { timeout: 20_000 }).toBe(typed);
    const after = await historyOf(asker(page), path);
    expect(after.saves.map((v) => v.text)).toContain(withAnswer);
    // And still there once the session has become a checkpoint.
    await a.server.history.flushDue();
    const later = (await historyOf(asker(page), path)).all.map((v) => v.text);
    for (const text of [typed, withAnswer]) expect(later).toContain(text);
    await page.close();
  });

  test("5.9 an answer, then an echo, into one note: the text each replaced is in history at once, and the echoed text after its undo", async () => {
    const page = await a.page("#/graph");
    const thread = await answered(page);
    const title = `Gripper ${round}`;
    const path = `${title}.md`;
    const mine = `# ${title}\n\nThe soft gripper project.\n`;
    await put(path, mine);
    const day = `2031-05-${String(13 - (round % 12)).padStart(2, "0")}`;
    const daily = `Daily/${day}.md`;
    const start = `Round ${round}.\n\nTried the new fingers on [[${title}]] today and they held the cup.\n`;
    await put(daily, start);
    // The answer, then the echo straight after it.
    const shown = await api<{ id: string }>(page, "ask put", { thread, turn: 1, into: path });
    expect((await api<Accepted>(page, "ask put accept", { id: shown.id })).waiting).toBe(false);
    const withAnswer = a.disk(path);
    expect((await historyOf(asker(page), path)).saves).toContainEqual({
      author: "Ask",
      reason: "Put an answer in a note",
      text: mine,
    });
    type Run = { suggestions: { id: string; to: string }[] };
    const offer = async () =>
      (await api<Run>(page, "file run", { day })).suggestions.find((s) => s.to === path);
    const early = await offer();
    expect(early).toBeDefined();
    // Words typed in the day and not saved: the echo waits and neither note is touched.
    await openNote(a, page, daily);
    await typeUnsaved(page, `Round ${round}.`, " More.");
    type Filed = { waiting: string[]; change?: number };
    const waits = await api<Filed>(page, "file accept", { ids: [early?.id] });
    expect(waits.waiting).toEqual([daily]);
    expect([a.disk(path), a.disk(daily)]).toEqual([withAnswer, start]);
    await page.unroute("**/api/note/write");
    await page.keyboard.type(" Saved.");
    const typed = start.replace(`Round ${round}.`, `Round ${round}. More. Saved.`);
    await expect.poll(() => a.disk(daily), { timeout: 20_000 }).toBe(typed);
    let filed: Filed = { waiting: [] };
    await expect
      .poll(
        async () => {
          filed = await api<Filed>(page, "file accept", { ids: [(await offer())?.id] });
          return filed.change;
        },
        { timeout: 20_000 },
      )
      .toBeDefined();
    for (const [note, text] of [
      [path, withAnswer],
      [daily, typed],
    ] as const) {
      const { all } = await historyOf(asker(page), note);
      expect(
        all.map((v) => v.text),
        note,
      ).toContain(text);
    }
    const echoed = a.disk(path);
    expect(echoed).toContain("## Echoes from your daily notes");
    await api(page, "file undo", { change: filed.change });
    expect(a.disk(path)).toBe(withAnswer);
    const after = (await historyOf(asker(page), path)).all.map((v) => v.text);
    for (const text of [mine, withAnswer, echoed]) expect(after).toContain(text);
    await page.close();
  });

  test("5.10 an agent in the terminal, Pompom open: words just typed and saved are in history the moment it replaces them, and a version it did not read is refused", async () => {
    const page = await a.page("#/graph");
    const path = `Shell ${round}.md`;
    const start = `# Shell ${round}\n\nMine.\n`;
    await put(path, start);
    await openNote(a, page, path);
    await typeAfter(page, "Mine.", " Typed.");
    const typed = `# Shell ${round}\n\nMine. Typed.\n`;
    await expect.poll(() => a.disk(path), { timeout: 20_000 }).toBe(typed);
    const theirs = `---\nstatus: done\n---\n\n# Shell ${round}\n\nAll rewritten.\n`;
    const write = (expected: string) =>
      pompom(a.root, ["note", "write", path, `--text=${theirs}`, `--expected=${sha(expected)}`]);
    const stale = await write(start);
    expect(stale.code, stale.said).not.toBe(0);
    expect(a.disk(path)).toBe(typed);
    const r = await write(typed);
    expect(r.code, r.out + r.said).toBe(0);
    expect(a.disk(path)).toBe(theirs);
    const { saves } = await historyOf(asker(page), path);
    // The terminal is the user's, so History says "you" whoever ran the command there.
    expect(saves).toContainEqual({ author: "you", reason: "Edited", text: typed });
    await page.close();
  });

  test("5.11 an agent in the terminal, Pompom closed: every text it replaces, a property included, can be read back at once", async () => {
    const work = mkdtempSync(join(tmpdir(), "pompom-agent-shell-"));
    try {
      const vault = join(work, "vault");
      mkdirSync(vault);
      const id = "ag3nth1st0ry2222";
      writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${id}\n`);
      setGrant(id, "cli", true);
      const file = join(vault, "Plan.md");
      const texts = [
        "---\nstatus: draft\n---\n\n# Plan\n\nMine.\n",
        "---\nstatus: draft\n---\n\n# Plan\n\nRewritten.\n",
        "---\nstatus: done\n---\n\n# Plan\n\nRewritten.\n",
      ] as const;
      writeFileSync(file, texts[0]);
      const ask: Asker = async (name, input) => {
        // The names a command takes bare, in their order, then its options.
        const bare = { "history show": ["id"], "note append": ["note", "text"] }[name] ?? ["note"];
        const given = Object.entries(input);
        const words = bare.flatMap((k) => given.filter(([n]) => n === k).map(([, v]) => `${v}`));
        const flags = given.filter(([k]) => !bare.includes(k)).map(([k, v]) => `--${k}=${v}`);
        const r = await pompom(vault, [...name.split(" "), ...words, ...flags]);
        if (r.code !== 0) throw new Error(`${name}: ${r.out}${r.said}`);
        return JSON.parse(r.out);
      };
      for (const [was, now] of [
        [texts[0], texts[1]],
        [texts[1], texts[2]],
      ] as const) {
        await ask("note write", { note: "Plan.md", text: now, expected: sha(was) });
        expect(readFileSync(file, "utf8")).toBe(now);
        // The newest save alone: each question is a process of its own here, about a second.
        const list = await ask<{ versions: { id: number; author: string; reason: string }[] }>(
          "history list",
          { note: "Plan.md" },
        );
        const newest = list.versions.reduce((x, y) => (y.id > x.id ? y : x));
        expect([newest.author, newest.reason]).toEqual(["you", "Edited"]);
        const save = await ask<{ text: string | null }>("history show", { id: newest.id });
        expect(save.text).toBe(was);
      }
      const write = { note: "Plan.md", text: "Gone.\n", expected: sha(texts[0]) };
      await expect(ask("note write", write)).rejects.toThrow(/note write/);
      expect(readFileSync(file, "utf8")).toBe(texts[2]);
      await ask("note append", { note: "Plan.md", text: "One more." });
      const { saves, all } = await historyOf(ask, "Plan.md");
      expect(saves).toContainEqual({ author: "you", reason: "Added a paragraph", text: texts[2] });
      for (const text of texts) expect(all.map((v) => v.text)).toContain(text);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("no page error in this area", () => {
    expect(a.errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 4. Search
// ---------------------------------------------------------------------------------------------

/** The command bar, open on whatever screen the page shows. */
const bar = async (page: Page) => {
  await page.locator(".command-bar").waitFor();
  if ((await page.locator(".bar-panel").count()) === 0)
    await page.keyboard.press("ControlOrMeta+k");
  await page.locator(".bar-input").waitFor();
  return page.locator(".bar-input");
};
const titles = (page: Page) => page.locator(".bar-result .bar-title").allTextContents();

describe("4. Search", { timeout: 60_000 }, () => {
  const a = area(at("2031-05-14", "10:00"));

  test("4.1 a keystroke shows results within the 100 ms budget on the sample vault", async () => {
    const page = await a.page("#/graph");
    const input = await bar(page);
    const first = page.locator(".bar-result .bar-title").first();
    // Once to warm up, then measured: from the words typed to the first result drawn. Between
    // them, words that match nothing, so no earlier result stands in.
    const times: number[] = [];
    for (const [q, title] of [
      ["attention", "Attention"],
      ["transformer", "Transformer"],
      ["机器人", "机器人"],
      ["world models", "World models"],
      ["attention", "Attention"],
      ["transformer", "Transformer"],
      ["机器人", "机器人"],
      ["world models", "World models"],
    ] as const) {
      await input.fill("qqzzxxj");
      // No note matches: only the Ask row (and, with the chatbot bridge on, Copy for another AI) is
      // in the list.
      await expect
        .poll(() => page.locator(".bar-result:not(.bar-ask-row):not(.bar-copy-row)").count())
        .toBe(0);
      const t0 = performance.now();
      await input.fill(q);
      await expect.poll(() => first.textContent(), { interval: 5 }).toBe(title);
      times.push(performance.now() - t0);
    }
    const measured = times.slice(1).sort((x, y) => x - y);
    const median = measured[Math.floor(measured.length / 2)] as number;
    expect(median, `times: ${times.map(Math.round).join(", ")} ms`).toBeLessThan(100);
    await page.close();
  });

  test("4.2 a typo, a half-remembered word, Chinese words and mixed Chinese and English all find the note", async () => {
    const page = await a.page("#/graph");
    const input = await bar(page);
    for (const [q, title] of [
      ["transfromer", "Transformer"],
      ["reinforc", "Reinforcement learning"],
      ["摩擦力", "机器人"],
      ["learning rate 太大", "Mixed 中英 notes"],
      ["kettle 绿茶", "茶"],
    ] as const) {
      await input.fill(q);
      await expect.poll(() => titles(page), { timeout: 5000 }).toContain(title);
    }
    await page.close();
  });

  test("4.2 mixed English and Chinese with no space between, as written, finds the note", async () => {
    const page = await a.page("#/graph");
    const input = await bar(page);
    await input.fill("PyTorch训练");
    try {
      await expect.poll(() => titles(page), { timeout: 5000 }).toContain("Mixed 中英 notes");
    } finally {
      await page.close();
    }
  });

  // The matches inside one note, listed with Tab, are checked in test/browser.test.ts: "Tab lists
  // every match inside the note; Shift-Enter peeks beside the note open". Here: titles first, and
  // the count given is the number listed.
  test("4.3 title matches rank above body matches; the matches inside a note are listed with their count", async () => {
    const page = await a.page("#/graph");
    const input = await bar(page);
    await input.fill("transformer");
    await expect
      .poll(() => titles(page), { timeout: 5000 })
      .toEqual(expect.arrayContaining(["Transformer", "Mixed 中英 notes"]));
    const t = await titles(page);
    expect(t[0]).toBe("Transformer");
    expect(t.indexOf("Transformer")).toBeLessThan(t.indexOf("Mixed 中英 notes"));
    await input.fill("world model");
    await expect
      .poll(() => page.locator(".bar-result.active .bar-title").textContent(), { timeout: 5000 })
      .toBe("World models");
    // The keys give the count of matches in the selected note; that many are listed beside it.
    const keys = page.locator(".bar-keys");
    await expect
      .poll(() => keys.textContent())
      .toMatch(/Tab\s*show (the one place|\d+ places) in this note/);
    const said = Number(/Tab\s*show (\d+) places/.exec((await keys.textContent()) ?? "")?.[1]);
    expect(said).toBeGreaterThan(1);
    await expect.poll(() => page.locator(".bar-inside .bar-match").count()).toBe(said);
    await page.close();
  });

  test("4.4 earlier searches come back with Alt-Up and the button", async () => {
    const page = await a.page("#/graph");
    let input = await bar(page);
    for (const q of ["tea temperature", "fingertip friction"]) {
      input = await bar(page);
      await input.fill(q);
      await page.locator(".bar-result").first().waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await page.locator(".bar-panel").waitFor({ state: "detached" });
    }
    input = await bar(page);
    try {
      // It opens empty, on the recent notes; Alt-Up brings the last search, then the one before.
      expect(await input.inputValue()).toBe("");
      await page.keyboard.press("Alt+ArrowUp");
      await expect.poll(() => input.inputValue(), { timeout: 3000 }).toBe("fingertip friction");
      await page.keyboard.press("Alt+ArrowUp");
      await expect.poll(() => input.inputValue(), { timeout: 3000 }).toBe("tea temperature");
      await page.keyboard.press("Alt+ArrowDown");
      await expect.poll(() => input.inputValue()).toBe("fingertip friction");
      await page.locator("button.bar-key", { hasText: "earlier search" }).click();
      await expect.poll(() => input.inputValue(), { timeout: 3000 }).toBe("tea temperature");
    } finally {
      await page.close();
    }
  });

  // Never in what goes to a model: rule 6.2, in area 6.
  test("4.5 a private note is found on Pompom's own screens", async () => {
    const page = await a.page("#/graph");
    const input = await bar(page);
    await input.fill("blood pressure");
    await expect.poll(() => titles(page), { timeout: 5000 }).toContain("Health");
    await page.keyboard.press("Escape");
    await page.goto(`${a.server.url}/#/search?q=${encodeURIComponent("blood pressure")}`);
    await page.getByText("Health").first().waitFor({ timeout: 5000 });
    await page.close();
  });

  test("no page error in this area", () => {
    expect(a.errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 6. Ask and privacy
// ---------------------------------------------------------------------------------------------

// 6.5 is checked below the screens, in packages/server/src/server.test.ts: "a token does nothing
// until the browser approves it; a client cannot approve itself" and "a private note reads as
// missing until the browser gives that client Private access"; and its screen in
// test/browser.test.ts: "a waiting program shows on Settings and is approved there; Pompom tinkers".
describe("6. Ask and privacy", { timeout: 60_000 }, () => {
  /** What the model stand-in was sent, call by call, and what it answers. */
  const sent: string[] = [];
  const model = { searches: "world model\nlearned simulator", answer: "OK" };
  const recorder: ModelTransport = {
    async send({ purpose, bytes }) {
      sent.push(bytes.toString("utf8"));
      const text =
        purpose === "ask.searches"
          ? model.searches
          : purpose === "ask.answer"
            ? model.answer
            : "OK";
      return { text, tokensIn: 120, tokensOut: 20, stop: "finished" };
    },
  };
  const a = area(at("2031-05-14", "10:00"), {
    transport: recorder,
    secrets: { "provider.anthropic": ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-") },
  });

  /**
   * Ask from the command bar. The check for private passages may still be getting ready on a fresh
   * server, so a "try again" is asked again. Returns "answer", or the notice shown instead.
   */
  const ask = async (page: Page, question: string): Promise<string> => {
    const input = await bar(page);
    await input.fill(question);
    let outcome = "";
    await expect
      .poll(
        async () => {
          await input.press("Shift+ControlOrMeta+Enter");
          await page.locator(".ask-answer, .ask-body .edit-notice").first().waitFor();
          if (await page.locator(".ask-answer").count()) outcome = "answer";
          else outcome = (await page.locator(".ask-body .edit-notice").textContent()) ?? "";
          return outcome === "answer" || /private note/.test(outcome);
        },
        { timeout: 20_000, intervals: [500, 1000, 2000] },
      )
      .toBe(true);
    return outcome;
  };

  test("6.1 an answer cites only notes Pompom sent, and a citation opens the passage", async () => {
    model.searches = "world model\nlearned simulator";
    model.answer = "A world model is a learned simulator [1]. Some say it is a map [99].";
    const page = await a.page("#/graph");
    expect(await ask(page, "What is a world model?")).toBe("answer");
    await expect
      .poll(() => page.locator(".ask-answer").textContent())
      .toContain("Some say it is a map");
    // [1] is a source Pompom sent; [99] is not, so it is no citation.
    expect(await page.locator(".ask-cite").allTextContents()).toEqual(["[1]"]);
    expect(await page.locator(".ask-answer").textContent()).not.toContain("[99]");
    // The tooltip names the note it rests on, "From <title>", with its words after a colon (part B).
    const tip = (await page.locator(".ask-cite").getAttribute("title")) ?? "";
    expect(tip).toMatch(/^From /);
    const cited = tip.replace(/^From /, "").replace(/: \u2018[\s\S]*$/, "");
    await page.locator(".ask-cite").click();
    await page.locator(".bar-panel").waitFor({ state: "detached" });
    // The cited note opens, at the passage's section (a passage under the title opens at the top).
    await expect
      .poll(() => decodeURIComponent(page.url()))
      .toMatch(new RegExp(`#/note/${cited}\\.md(\\?at=.+)?$`));
    await expect.poll(() => page.getByLabel("Title").inputValue()).toBe(cited);
    await page.close();
  });

  test("6.2 private notes are left out of what goes to the model, and the answer says so", async () => {
    a.write("Clinic visits.md", "# Clinic visits\n\nThe blood pressure cuff lives in the hall.\n");
    model.searches = "blood pressure\nMonday checks";
    model.answer = "The cuff is in the hall [1].";
    const page = await a.page("#/graph");
    const before = sent.length;
    expect(await ask(page, "Where do I keep the blood pressure things?")).toBe("answer");
    const out = sent.slice(before).join("\n");
    expect(out).toContain("cuff lives in the hall");
    expect(out).not.toContain("every Monday morning");
    expect(out).not.toContain("Health");
    expect(await page.locator(".bar-keys").textContent()).toMatch(/Private notes left out/);
    await page.close();
  });

  // A question you type is yours and goes as written, even one repeating a private passage; the
  // private note itself still stays out (28 November 2026, private strictness card 1 a: the copy
  // check went).
  test("6.3 a question repeating eight or more words of a private passage goes as written; the private note stays out", async () => {
    model.searches = "blood pressure\nMonday checks";
    model.answer = "Once a week is common [1].";
    const page = await a.page("#/graph");
    const before = sent.length;
    const question =
      "Blood pressure checks every Monday morning, before coffee: is that too often?";
    expect(await ask(page, question)).toBe("answer");
    const out = sent.slice(before).join("\n");
    expect(out).toContain(question);
    expect(out).not.toContain("must never reach a cloud model");
    expect(out).not.toContain("Health");
    await page.close();
  });

  test("6.4 a saved answer is plain text: nothing in the model's words becomes a link, list, heading, tag or HTML", async () => {
    model.searches = "world model\nlearned simulator";
    model.answer =
      "See [[Café notes]] and #robots [1].\n# Big heading\n- a list item\n<b>bold words</b> and <img src=x>";
    const page = await a.page("#/graph");
    expect(await ask(page, "How do world models plan")).toBe("answer");
    await page.getByRole("button", { name: "Save as a note" }).click();
    await page.locator(".ask-saved").waitFor();
    const path = "Answers/How do world models plan.md";
    await expect.poll(() => a.exists(path)).toBe(true);
    await page.keyboard.press("Escape");
    await openNote(a, page, path);
    // As the server renders it (previews, versions, the printout), shown in the note's place.
    await page.evaluate("window.pompomShowRender?.(true)");
    const body = page.locator(".note-body");
    await body.waitFor();
    await expect.poll(() => body.textContent()).toContain("Big heading");
    expect(await body.locator("a", { hasText: "Café notes" }).count()).toBe(0);
    expect(await body.locator("h1, h2, h3, h4, h5, h6", { hasText: "Big heading" }).count()).toBe(
      0,
    );
    expect(await body.locator("li", { hasText: "a list item" }).count()).toBe(0);
    expect(await body.locator("b, strong", { hasText: "bold words" }).count()).toBe(0);
    expect(await body.locator("img").count()).toBe(0);
    expect(await body.locator(".tag, a.tag", { hasText: "robots" }).count()).toBe(0);
    expect(await body.textContent()).toContain("[[Café notes]]");
    expect(await body.textContent()).toContain("<b>bold words</b>");
    await page.close();
  });

  test("no page error in this area", () => {
    expect(a.errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 7. Settings and the vault's files
// ---------------------------------------------------------------------------------------------

// Settings changed on the page and written to pompom.yaml (notifications, theme, private tags) are
// checked in test/browser.test.ts: "Settings turns them off and on, and offers the one control the
// notifier needs", "the toggle switches to dark, keeps the choice in the vault's settings, and
// back" and "the model key: added, checked, seen in recent calls, removed; private tags edited".
describe("7. Settings and the vault's files", { timeout: 60_000 }, () => {
  const DAY = "2031-05-14";
  const a = area(at(DAY, "08:00"));
  const toggle = (page: Page) => page.getByRole("switch", { name: "Remind me with notifications" });

  test("7.1 an edit to pompom.yaml shows on the Settings page", async () => {
    const settings = a.disk("pompom.yaml");
    a.write("pompom.yaml", `${settings}notifications: off\n`);
    const page = await a.page("#/settings");
    await expect.poll(() => toggle(page).isChecked(), { timeout: 10_000 }).toBe(false);
    a.write("pompom.yaml", settings);
    await page.reload();
    await expect.poll(() => toggle(page).isChecked(), { timeout: 10_000 }).toBe(true);
    await page.close();
  });

  test("7.1 an edit to pompom.yaml shows on a Settings page already open", async () => {
    const settings = a.disk("pompom.yaml");
    const page = await a.page("#/settings");
    await expect.poll(() => toggle(page).isChecked(), { timeout: 10_000 }).toBe(true);
    a.write("pompom.yaml", `${settings}notifications: off\n`);
    try {
      await expect.poll(() => toggle(page).isChecked(), { timeout: 10_000 }).toBe(false);
    } finally {
      a.write("pompom.yaml", settings);
      await page.close();
    }
  });

  test("7.2 a setting that makes no sense: its usual value is used, and the file is never rewritten", async () => {
    const settings = a.disk("pompom.yaml");
    const odd = `${settings}notifications: sometimes\ntheme: purple\n`;
    a.write("pompom.yaml", odd);
    const page = await a.page("#/settings");
    // Notifications' usual value, on.
    await expect.poll(() => toggle(page).isChecked(), { timeout: 10_000 }).toBe(true);
    const shown = await api<{
      settings: { notifications: string; theme: string };
      problems: string[];
    }>(page, "settings show");
    expect(shown.settings.notifications).toBe("on");
    expect(shown.settings.theme).toBe("system");
    expect(shown.problems.join("\n")).toMatch(/notifications/);
    expect(shown.problems.join("\n")).toMatch(/theme/);
    // Reminders looked for, the page used, a reload: the file is as written.
    await a.setNow(at(DAY, "08:05"));
    await page.reload();
    await expect.poll(() => toggle(page).isChecked(), { timeout: 10_000 }).toBe(true);
    expect(a.disk("pompom.yaml")).toBe(odd);
    a.write("pompom.yaml", settings);
    await page.close();
  });

  test("7.2 a setting that makes no sense is reported on the Settings page", async () => {
    const settings = a.disk("pompom.yaml");
    a.write("pompom.yaml", `${settings}notifications: sometimes\n`);
    const page = await a.page("#/settings");
    try {
      await toggle(page).waitFor({ timeout: 10_000 });
      const { problems } = await api<{ problems: string[] }>(page, "settings show");
      expect(problems.length).toBeGreaterThan(0);
      await expect
        .poll(() => page.locator("main").textContent(), { timeout: 10_000 })
        .toContain(problems[0]);
    } finally {
      a.write("pompom.yaml", settings);
      await page.close();
    }
  });

  test("7.3 notifications off: no cards or alerts, but the bell still lists reminders", async () => {
    const settings = a.disk("pompom.yaml");
    a.write("pompom.yaml", `${settings}notifications: off\n`);
    a.write(`Daily/${DAY}.md`, "# Wednesday\n\n- [ ] 09:00 Quiet reminder\n");
    const page = await a.page("#/graph");
    await expect
      .poll(
        async () =>
          (
            await api<{ reminders: { text: string }[]; notifications: string }>(page, "reminders", {
              date: DAY,
            })
          ).reminders.some((r) => r.text.includes("Quiet reminder")),
        { timeout: 10_000 },
      )
      .toBe(true);
    await page.locator(".bell-button").waitFor({ timeout: 10_000 });
    await feedsOpen(page);
    await a.setNow(at(DAY, "09:00", 10));
    await a.setNow(at(DAY, "09:15"));
    expect(a.mac).toEqual([]);
    expect(await arrivals(page)).toEqual([]);
    expect(await page.locator(".rem-card").count()).toBe(0);
    // The bell's count follows with no other change in the vault: the check tells open tabs of the
    // reminders it puts back as missed (it did not, so the list waited for the vault to change).
    await expect
      .poll(() => page.locator(".bell-button").getAttribute("aria-label"), { timeout: 10_000 })
      .toBe("Reminders: 1 open");
    const bell = await openBell(page);
    await bell.locator(".rem", { hasText: "Quiet reminder" }).waitFor({ timeout: 10_000 });
    a.write("pompom.yaml", settings);
    await page.close();
  });

  test("no page error in this area", () => {
    expect(a.errors).toEqual([]);
  });
});

// What changed after a page's first data and before its change feed opened was never told to it: the
// bell kept "Reminders" with one open, an open note kept its old text (found 16 December 2026).
describe("8. What changes before the page's feed opens", { timeout: 60_000 }, () => {
  const DAY = "2031-05-14";
  const HELD = "# Held\n\nFirst words.\n";
  const a = area(at(DAY, "08:00"), {
    files: {
      "Gap/Held.md": HELD,
      "Gap/Quiet.md": "# Quiet\n\nStill words.\n",
      "Gap/Writing.md": "# Writing\n\nOwn words.\n",
      [`Daily/${DAY}.md`]: "# Wednesday\n\n- [ ] 09:00 Gap reminder\n",
    },
  });

  /** A page whose change feeds are held back until `open` is called, and what it asks for. */
  async function held(hash: string) {
    let open = () => {};
    const opened = new Promise<void>((r) => {
      open = r;
    });
    const page = await a.context.newPage();
    /** The page's feeds, and those that have been given their first message. */
    const feeds = { asked: 0, opened: 0 };
    await page.routeWebSocket(/\/ws$/, async (ws) => {
      feeds.asked++;
      await opened;
      const server = ws.connectToServer();
      server.onMessage((m) => {
        ws.send(m);
        if (String(m).includes('"type":"feed"')) feeds.opened++;
      });
    });
    const asked: string[] = [];
    let askedAt = Date.now();
    const waiting = new Set<unknown>();
    const done = (r: unknown) => void waiting.delete(r);
    page.on("requestfinished", done);
    page.on("requestfailed", done);
    page.on("request", (r) => {
      if (!r.url().includes("/api/")) return;
      waiting.add(r);
      asked.push(`${new URL(r.url()).pathname} ${r.postData() ?? ""}`);
      askedAt = Date.now();
    });
    await page.goto(`${a.server.url}/${hash}`);
    // Its first data has all come: every answer in, and nothing asked for a second and a half.
    await expect
      .poll(() => asked.length > 0 && waiting.size === 0 && Date.now() - askedAt > 1500, {
        timeout: 20_000,
      })
      .toBe(true);
    /** Let the feeds open, and wait until each has been told where it opens. */
    const openAll = async () => {
      open();
      await expect
        .poll(() => feeds.opened > 0 && feeds.opened === feeds.asked, { timeout: 10_000 })
        .toBe(true);
    };
    return { page, asked, open, openAll };
  }
  const feedUp = (page: Page) =>
    page.waitForFunction(() => document.documentElement.dataset.feed === "up", undefined, {
      timeout: 10_000,
    });

  /** A page of its own with its feeds open: it makes the changes, and hears what the server says. */
  let other: Page;
  let heard: string[] = [];
  let heardAt = 0;
  beforeAll(async () => {
    other = await a.context.newPage();
    other.on("websocket", (w) =>
      w.on("framereceived", (f) => {
        heard.push(String(f.payload));
        heardAt = Date.now();
      }),
    );
    await other.goto(`${a.server.url}/#/graph`);
    await feedUp(other);
  }, 60_000);
  /** Make a change, and wait until the server has told of it and then said nothing for 2 seconds. */
  async function told(words: string, change: () => Promise<unknown>) {
    heard = [];
    await change();
    await expect
      .poll(() => heard.some((h) => h.includes(words)) && Date.now() - heardAt > 2000, {
        timeout: 30_000,
      })
      .toBe(true);
  }

  test("8.1 an open note shows an edit made elsewhere", async () => {
    const { page, open } = await held("#/note/Gap/Held.md");
    await page.getByText("First words.").first().waitFor({ timeout: 10_000 });
    await told("Gap/Held.md", () =>
      api(other, "note write", {
        note: "Gap/Held.md",
        text: "# Held\n\nSecond words.\n",
        expected: sha(HELD),
      }),
    );
    open();
    const words = () => page.locator(".cm-content").first().innerText();
    await expect.poll(words, { timeout: 10_000 }).toContain("Second words.");
    expect(await words()).not.toContain("First words.");
    await page.close();
  });

  test("8.2 the bell counts a reminder that came due", async () => {
    const { page, open } = await held("#/graph");
    await page.locator(".bell-button").waitFor({ timeout: 10_000 });
    const label = () => page.locator(".bell-button").getAttribute("aria-label");
    expect(await label()).toBe("Reminders");
    await told(`Daily/${DAY}.md`, async () => {
      await a.setNow(at(DAY, "09:00", 10));
      await a.setNow(at(DAY, "09:15"));
    });
    open();
    await expect.poll(label, { timeout: 10_000 }).toBe("Reminders: 1 open");
    await page.close();
  });

  test("8.3 the Settings page shows a setting changed elsewhere", async () => {
    const { page, open } = await held("#/settings");
    const on = () => page.getByRole("switch", { name: "Remind me with notifications" }).isChecked();
    await expect.poll(on, { timeout: 10_000 }).toBe(true);
    await told("pompom.yaml", () =>
      api(other, "settings set", { name: "notifications", value: "off" }),
    );
    open();
    await expect.poll(on, { timeout: 10_000 }).toBe(false);
    await page.close();
  });

  test("8.4 nothing changed meanwhile: the feed opening asks again only for Needs you and the captures", async () => {
    // The server tells of its own checks of the vault too, when it likes: only a load in which it
    // said nothing shows this, and one of a few is.
    for (let tries = 0; tries < 8; tries++) {
      heard = [];
      const { page, asked, openAll } = await held("#/note/Gap/Quiet.md");
      const before = new Set(asked);
      const from = asked.length;
      await openAll();
      await new Promise((r) => setTimeout(r, 1500));
      // `status` is asked by every feed as it opens: the version check.
      // A note open for five seconds is counted as opened, and Recent is then asked for again.
      const since = asked.slice(from);
      const counted = since.some((r) => r.startsWith("/api/recent/record"));
      const again = since.filter(
        (r) =>
          before.has(r) &&
          !r.startsWith("/api/status") &&
          !(counted && r.startsWith("/api/recent ")),
      );
      await page.close();
      if (heard.length > 0) continue;
      // Needs you and the captures' count are asked for once more, on purpose (App.tsx): what the
      // server said of them before the feed was open reached no one. Once each, and nothing else.
      expect(again.sort()).toEqual(["/api/capture/list {}", "/api/settings/needs {}"]);
      return;
    }
    throw new Error("The server was never quiet for one load");
  });

  test("8.5 words being written when the feed opens keep their place, and one undo takes them back", async () => {
    const { page, asked, openAll } = await held("#/note/Gap/Writing.md");
    // Its saves are held too, so the words are still unsaved when everything is asked for again.
    let save = () => {};
    const saving = new Promise<void>((r) => {
      save = r;
    });
    await page.route(/\/api\/note\/write$/, async (route) => {
      await saving;
      await route.continue().catch(() => {});
    });
    const content = page.locator(".live-editor .cm-content").first();
    await content.getByText("Own words.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Added now");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    const picked = () => page.evaluate(() => String(getSelection()));
    expect(await picked()).toBe("ow");
    await told("Gap/Quiet.md", () =>
      api(other, "note write", {
        note: "Gap/Quiet.md",
        text: "# Quiet\n\nChanged words.\n",
        expected: sha("# Quiet\n\nStill words.\n"),
      }),
    );
    const from = asked.length;
    await openAll();
    await expect
      .poll(() => asked.slice(from).some((r) => r.startsWith("/api/reminder/open")), {
        timeout: 10_000,
      })
      .toBe(true);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await content.innerText()).toContain("Own words. Added now");
    expect(await picked()).toBe("ow");
    await page.keyboard.press("ControlOrMeta+z");
    expect(await content.innerText()).toContain("Own words.");
    expect(await content.innerText()).not.toContain("Added");
    expect(a.disk("Gap/Writing.md")).not.toContain("Added");
    save();
    await page.close();
  });
});

// Left up, it still said "1 overdue task" in the afternoon about a task moved to today that morning.
describe("2b. The morning notice's card", { timeout: 60_000 }, () => {
  const DAY = "2031-05-14";
  const a = area(at(DAY, "08:00"), {
    files: {
      "Daily/2031-05-12.md": "# Monday\n\n- [ ] Ring the plumber\n",
      [`Daily/${DAY}.md`]: "# Wednesday\n\nWords.\n\n- [ ] 10:00 Call the bank\n",
    },
  });

  test("2.8 the morning notice's card goes once its overdue task is moved to today", async () => {
    const page = await a.page("#/");
    await page.locator(".live-editor .cm-content").waitFor();
    await feedsOpen(page);
    // The first check only starts the clock.
    await a.server.remindNow();
    await a.setNow(at(DAY, "09:01"));
    await card(page, "1 overdue").waitFor({ timeout: 10_000 });
    await a.server.remindNow();
    expect(await card(page, "1 overdue").count()).toBe(1);
    await page.getByRole("button", { name: "Move all to today" }).click();
    await expect
      .poll(() => a.disk(`Daily/${DAY}.md`), { timeout: 10_000 })
      .toContain("Ring the plumber");
    // The index has seen the move, as the check needs.
    await expect.poll(() => zone(page).overdue()).toEqual([]);
    await a.server.remindNow();
    await page.locator(".rem-card").waitFor({ state: "detached", timeout: 10_000 });
    expect((await arrivals(page)).map((x) => x.kind)).toEqual(["morning"]);
    expect(a.errors).toEqual([]);
    await page.close();
  });

  test("2.9 the Missed card goes with the last reminder it spoke for", async () => {
    const page = await a.page("#/graph");
    await feedsOpen(page);
    await a.setNow(at(DAY, "14:00"));
    await card(page, "Missed").waitFor({ timeout: 10_000 });
    const note = `Daily/${DAY}.md`;
    a.write(note, a.disk(note).replace("- [ ] 10:00 Call the bank", "- [x] 10:00 Call the bank"));
    await expect
      .poll(
        async () => {
          await a.server.remindNow();
          return card(page, "Missed").count();
        },
        { timeout: 10_000 },
      )
      .toBe(0);
    expect(a.errors).toEqual([]);
    await page.close();
  });
});
