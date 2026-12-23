// The window copy started by the default vault's server (docs/dock-step2-plan.md, 2.2): only while
// the code's constant (here the test's option), the `dock-app` piece and the default vault all hold;
// and an open it received reaches the server only with the copy's own-act mark.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  askServer,
  COMMANDS,
  JobRoute,
  openChooser,
  openQueue,
  type Piece,
  readFeatures,
} from "@pompom/core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { EARLY_WINDOW } from "../../../apps/cli/src/dock-preview.ts";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { STAND_IN } from "../../../test/window-stand-in.ts";
import { OpenRecord } from "../../core/src/athand/record.ts";
import { TAKEN_FILE } from "./dock-taken.ts";
import { type RunningServer, receivedBody, startServer } from "./server.ts";
import { detachedSpawn, WEBKIT_GATE_PASSED, WINDOW_BUILT } from "./window-copy.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-window-server-"));
const script = join(work, "stand-in.cjs");
// This test file's own machine folder (test/setup.ts), whose settings name the default vault.
const home = process.env.POMPOM_HOME as string;
const started: RunningServer[] = [];
const pids: number[] = [];

beforeAll(() => {
  writeFileSync(script, STAND_IN);
});
afterEach(async () => {
  for (const s of started) await closeAndWait(s);
  started.splice(0);
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
});
afterAll(async () => {
  for (const s of started) await closeAndWait(s);
  rmSync(work, { recursive: true, force: true });
});

let n = 0;
async function serverWith(o: {
  machine?: string;
  built?: boolean | null;
  piece?: boolean;
  isDefault?: boolean;
  mode?: string;
  spawnBrowser?: () => void;
  jobRoute?: JobRoute;
  gate?: boolean;
  appReady?: Promise<unknown>;
  /** A vault id of its own, so its captures have a queue of their own. */
  ownId?: boolean;
  /** False: the capture piece is off. */
  capture?: boolean;
  /** Written as the Dock's taken record in the cache before the server starts. */
  taken?: unknown;
  /** The server's own log lines, kept here. */
  lines?: string[];
}) {
  const label = `v${++n}`;
  const vault = join(work, label);
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  if (o.ownId)
    writeFileSync(
      join(vault, "pompom.yaml"),
      `version: 1\nid: d0ck${label.padStart(12, "0")}\nprivate_tags: []\n`,
    );
  // The machine's own settings name the default vault: this one, or another.
  mkdirSync(join(work, "other"), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({ defaultVault: o.isDefault === false ? join(work, "other") : vault }),
  );
  const log = join(work, `${label}.log`);
  writeFileSync(log, "");
  // A Markdown file outside the vault, for an open the stand-in sends.
  const outside = join(work, `${label}-outside.md`);
  writeFileSync(outside, "# Outside\n");
  let spawned = 0;
  if (o.taken !== undefined) {
    mkdirSync(join(work, `cache-${label}`), { recursive: true });
    writeFileSync(join(work, `cache-${label}`, TAKEN_FILE), JSON.stringify(o.taken));
  }
  const s = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, `cache-${label}`),
    port: 0,
    commands: COMMANDS,
    features: {
      ...readFeatures({}),
      "dock-app": o.piece ?? true,
      ...(o.capture === false ? { capture: false } : {}),
    } as Record<Piece, boolean>,
    ...(o.built === null ? {} : { windowBuilt: o.built ?? true }),
    ...(o.gate !== undefined ? { webkitGatePassed: o.gate } : {}),
    windowCopy: {
      machine: o.machine ?? join(work, `${label}-machine`),
      program: process.execPath,
      args: [script, log, o.mode ?? "normal", outside],
      ...(o.appReady ? { appReady: o.appReady } : {}),
      spawn: (p, a) => {
        spawned++;
        // Every copy started is ended after its test, whether or not the test read its pid.
        const child = detachedSpawn(p, a);
        if (child.pid !== undefined) pids.push(child.pid);
        return child;
      },
    },
    // The stand-in is no signed Open; the check is the server's to ask, here always a yes.
    peerCheck: async () => true,
    ...(o.lines ? { log: (line: string) => o.lines?.push(line) } : {}),
    ...(o.jobRoute ? { jobRoute: o.jobRoute } : {}),
    ...(o.spawnBrowser
      ? {
          spawnBrowser: async () => {
            o.spawnBrowser?.();
          },
        }
      : {}),
  });
  started.push(s);
  return { s, log, spawned: () => spawned };
}

// A loaded Mac (the before-commit hook runs some 400 tests at once) can take most of 30 seconds to
// start a server and its copy.
const until = async (ok: () => boolean, ms = 45_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("Waited too long.");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const startedIn = (log: string) => {
  const m = /started (\d+)/.exec(readFileSync(log, "utf8"));
  if (m) pids.push(Number(m[1]));
  return m !== null;
};

test("merged, the constants start no copy and keep show() to tabs", () => {
  expect(WINDOW_BUILT).toBe(false);
  expect(WEBKIT_GATE_PASSED).toBe(false);
});

test("a machine's preview file cannot turn on a server with the options unset", async () => {
  const file = join(home, EARLY_WINDOW);
  const repo = join(work, "repo");
  execFileSync("git", ["init", repo], { cwd: work, stdio: "pipe" });
  writeFileSync(file, `${join(repo, ".git")}\n`, { mode: 0o600 });
  try {
    const { spawned } = await serverWith({ built: null });
    expect(spawned()).toBe(0);
  } finally {
    rmSync(file);
  }
}, 60_000);

test.skipIf(process.platform === "win32")(
  "the default vault's server starts the copy once, and stopping leaves it running",
  async () => {
    const { s, log } = await serverWith({});
    await until(() => startedIn(log));
    const pid = pids.at(-1) as number;
    await closeAndWait(s);
    started.splice(0);
    await until(() => readFileSync(log, "utf8").includes("stdin ended"));
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(readFileSync(log, "utf8").match(/started/g)).toHaveLength(1);
    expect(readFileSync(log, "utf8")).not.toMatch(/"op":"(quit|sign-in)"/);
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "the copy waits for the app's rebuild after an update, then starts",
  async () => {
    let built!: () => void;
    const appReady = new Promise<void>((r) => {
      built = r;
    });
    const { log, spawned } = await serverWith({ appReady });
    await new Promise((r) => setTimeout(r, 300));
    expect(spawned()).toBe(0);
    built();
    await until(() => startedIn(log));
    expect(spawned()).toBe(1);
  },
  120_000,
);

test.each([
  ["while the constant holds it back", { built: false }],
  ["with the piece off", { piece: false }],
  ["from a vault that is not the default", { isDefault: false }],
])(
  "no copy starts %s",
  async (_, o) => {
    // The copy would have been started before the server's start settled.
    const { spawned } = await serverWith(o);
    expect(spawned()).toBe(0);
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "an open the copy received counts as Finder's only with its own-act mark",
  async () => {
    // A file outside the vault opened from Finder is granted as Finder's; the same file from
    // another program, as the terminal's (opened/grants.ts records who).
    // The copies of the sample vault share its id, so each test file's grant is found by its name.
    const grantsBy = async (s: RunningServer, log: string) => {
      const name = log
        .replace(/\.log$/, "-outside.md")
        .split("/")
        .at(-1);
      for (let t = 0; t < 300; t++) {
        const r = await askServer(s.socket, "POST", "/api/opened/list", {});
        const grants = (r.json as { grants: { by: string; name: string }[] }).grants.filter(
          (g) => g.name === name,
        );
        if (grants.length > 0) return grants.map((g) => g.by);
        await new Promise((r) => setTimeout(r, 100));
      }
      return [];
    };
    const marked = await serverWith({ mode: "received", spawnBrowser: () => {} });
    await until(() => startedIn(marked.log));
    expect(await grantsBy(marked.s, marked.log)).toEqual(["finder"]);
    const unmarked = await serverWith({ mode: "unmarked", spawnBrowser: () => {} });
    await until(() => startedIn(unmarked.log));
    expect(await grantsBy(unmarked.s, unmarked.log)).toEqual(["cli"]);
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "with the copy attached, the panel is its job; once it is gone, a job copy's again",
  async () => {
    const jobRoute = new JobRoute();
    const { s, log } = await serverWith({ jobRoute });
    await until(() => startedIn(log));
    await until(() => jobRoute.attached);
    // Open's panel as the CLI wires it, through the same route (2.3): a program that cannot start,
    // so a panel answered at all was the copy's.
    const chooser = openChooser("/nonexistent/Open", jobRoute.run);
    await expect(chooser({ message: "Open in Pompom" })).resolves.toBeUndefined();
    expect(readFileSync(log, "utf8")).toMatch(/"op":"choose-path"/);
    // The server stopping lets the channel go: jobs no longer go to that copy.
    await closeAndWait(s);
    started.splice(0);
    await until(() => !jobRoute.attached);
  },
  60_000,
);

// On a Mac only, as the window copy is: a browser tab is the fallback here, and a Linux run with no
// screen opens none (Stream D, 17 November 2026).
test.skipIf(process.platform !== "darwin")(
  "the menu's list is pushed on attach; a show goes to the copy only once the gate has passed, and never without HTTPS",
  async () => {
    const opened: number[] = [];
    const gated = await serverWith({ mode: "shows", spawnBrowser: () => opened.push(1) });
    await until(() => startedIn(gated.log));
    await until(() => readFileSync(gated.log, "utf8").includes('"op":"menu-list"'));
    // New note and Today first, under ids of the list's own (docs/dock-steps4-6-plan.md, 5.1).
    expect(readFileSync(gated.log, "utf8")).toMatch(
      /"op":"menu-list","fields":\{"list":1,"items":\[\{"id":"[a-z0-9]{10}","kind":"new-note","title":"New note"\},\{"id":"[a-z0-9]{10}","kind":"today","title":"Today"\}/,
    );
    // The constant as merged: tabs, and the copy never asked to show.
    await askServer(gated.s.socket, "POST", "/control/run/show", {});
    expect(readFileSync(gated.log, "utf8")).not.toContain('"op":"show"');
    expect(opened.length).toBeGreaterThan(0);

    // The gate passed but HTTPS off (these servers have none): the browser, never the window, which
    // is signed in to the HTTPS address alone (docs/dock-step3-plan.md, 3.1). With HTTPS on, the
    // window's shows are https.test.ts's.
    const passed = await serverWith({
      mode: "shows",
      gate: true,
      spawnBrowser: () => opened.push(2),
    });
    await until(() => startedIn(passed.log));
    await until(() => readFileSync(passed.log, "utf8").includes('"op":"menu-list"'));
    const before = opened.length;
    const r = await askServer(passed.s.socket, "POST", "/control/run/show", {
      note: "Notes/a b.md",
    });
    expect(r.json).not.toMatchObject({ app: true });
    expect(opened.length).toBeGreaterThan(before);
    expect(readFileSync(passed.log, "utf8")).not.toContain('"op":"show"');
    // And the copy is told, so a window signed in before HTTPS was turned off goes (3.1).
    await until(() => readFileSync(passed.log, "utf8").includes('"op":"browser-only"'));
  },
  60_000,
);

test("what the copy received is checked before it is run", () => {
  expect(receivedBody({})).toBeUndefined();
  expect(receivedBody({ ownAct: "yes" })).toBeUndefined();
  expect(receivedBody({ ownAct: false, paths: ["/a.md"] })).toEqual({
    paths: ["/a.md"],
    from: "other",
  });
  expect(receivedBody({ ownAct: true })).toEqual({ from: "finder" });
  expect(receivedBody({ ownAct: true, paths: ["/a.md"], more: 2 })).toEqual({
    paths: ["/a.md"],
    from: "finder",
    more: 2,
  });
  expect(receivedBody({ ownAct: true, paths: ["a.md"] })).toBeUndefined();
  expect(receivedBody({ ownAct: true, paths: Array(51).fill("/a.md") })).toBeUndefined();
  expect(receivedBody({ ownAct: true, paths: [1] })).toBeUndefined();
  expect(receivedBody({ ownAct: true, more: -1 })).toBeUndefined();
});

test.skipIf(process.platform === "win32")(
  "pushes state before other attach requests, flushes a closing slot, and keeps it on a server restart (3.8)",
  async () => {
    const machine = join(work, "state-machine");
    mkdirSync(machine);
    const file = join(machine, "window-state.json");
    const kept = { x: -900, y: 50, width: 800, height: 600, zoom: 2 };
    writeFileSync(file, JSON.stringify({ version: 1, slots: { 0: kept, 2: kept } }));
    const first = await serverWith({ machine, mode: "state" });
    const frames = (log: string) =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line));
    await until(() => JSON.parse(readFileSync(file, "utf8")).slots[0].x === 30);
    const pushed = frames(first.log).find((f) => f.op);
    expect(pushed).toMatchObject({
      op: "window-state",
      fields: { version: 1, slots: { 0: kept, 2: kept } },
    });
    await closeAndWait(first.s);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.slots[0]).toEqual({
      x: 30,
      y: 20,
      width: 900,
      height: 700,
      zoom: 1.5,
      screen: "stand-in",
    });
    expect(saved.slots[2]).toEqual(kept);
    // Another cache and default vault, the same machine folder: the state belongs to this Mac.
    const second = await serverWith({ machine });
    await until(() => frames(second.log).some((f) => f.op === "window-state"));
    expect(frames(second.log).find((f) => f.op === "window-state").fields).toEqual(saved);
  },
  120_000,
);

/** The titles the stand-in was sent, in order: window, revision and title. */
const titlesSent = (log: string) =>
  [...readFileSync(log, "utf8").matchAll(/^title (\d+) (\d+) (.*)$/gm)].map((m) => ({
    window: Number(m[1]),
    revision: Number(m[2]),
    title: m[3],
  }));
/** When the stand-in answered each revision. */
const answeredAt = (log: string, revision: number) => {
  const m = new RegExp(`^title-answered ${revision} (\\d+)$`, "m").exec(readFileSync(log, "utf8"));
  return m ? Number(m[1]) : undefined;
};
/** The vault serverWith made beside its log. */
const vaultOf = (log: string) => log.replace(/\.log$/, "");
/** The cache folder of the server that writes this log. */
const cacheOf = (log: string) => join(dirname(log), `cache-${basename(log, ".log")}`);

test("a window's title is its note's only when core judges it not Private; a note made Private is Pompom before its change finishes (dock-step3-plan, 3.3)", async () => {
  const { s, log } = await serverWith({ mode: "titles-slow" });
  await until(() => startedIn(log));
  const vault = vaultOf(log);
  writeFileSync(join(vault, "pompom.yaml"), "private_tags: [secret]\n");
  mkdirSync(join(vault, "Plans"), { recursive: true });
  mkdirSync(join(vault, "Private"), { recursive: true });
  writeFileSync(join(vault, "Plans", "Open.md"), "# Open\n\nWords.\n");
  writeFileSync(join(vault, "Plans", "Tagged.md"), "Words #secret\n");
  writeFileSync(join(vault, "Private", "Hidden.md"), "# Hidden\n");
  writeFileSync(join(vault, "Plans", "picture.png"), "png");
  writeFileSync(
    `${log}.titles`,
    JSON.stringify([
      [1, "Plans/Open.md"],
      [2, "Private/Hidden.md"],
      [3, "Plans/Tagged.md"],
      [4, "Plans/Nowhere.md"],
      [5, "Plans/picture.png"],
      [6, "../outside.md"],
    ]),
  );
  await until(() => titlesSent(log).length >= 6);
  expect(new Map(titlesSent(log).map((t) => [t.window, t.title]))).toEqual(
    new Map([
      [1, "Open"],
      [2, "Pompom"],
      [3, "Pompom"],
      [4, "Pompom"],
      [5, "Pompom"],
      [6, "Pompom"],
    ]),
  );
  const last = Math.max(...titlesSent(log).map((t) => t.revision));
  await until(() => answeredAt(log, last) !== undefined);
  // The open note made Private: its window is told "Pompom" under a later revision, and the
  // change finishes only once the copy said so (the stand-in takes 800 ms).
  writeFileSync(join(vault, "Plans", "Open.md"), "# Open\n\nWords. #secret\n");
  s.changes?.add(["Plans/Open.md"]);
  await s.changes?.idle();
  const finished = Date.now();
  const again = titlesSent(log).filter((t) => t.revision > last);
  expect(again.map((t) => [t.window, t.title])).toEqual([[1, "Pompom"]]);
  const answered = answeredAt(log, again[0]?.revision ?? -1);
  expect(answered).toBeDefined();
  expect(finished).toBeGreaterThanOrEqual(answered ?? Number.POSITIVE_INFINITY);
}, 120_000);

/** The Dock menu lists the stand-in was sent, by number, each as "kind:title|...". */
const menusSent = (log: string) =>
  [...readFileSync(log, "utf8").matchAll(/^menu (\d+) (.*)$/gm)].map((m) => ({
    list: Number(m[1]),
    items: m[2],
  }));
const menuAnsweredAt = (log: string, list: number) => {
  const m = new RegExp(`^menu-answered ${list} (\\d+)$`, "m").exec(readFileSync(log, "utf8"));
  return m ? Number(m[1]) : undefined;
};

test("the Dock menu lists a note opened, leaves it out once made Private before the change finishes, and refuses a choice it never sent (dock-steps4-6-plan, 5.1, 5.3, 5.4)", async () => {
  const lines: string[] = [];
  const { s, log } = await serverWith({ mode: "titles-slow", lines });
  await until(() => startedIn(log));
  const vault = vaultOf(log);
  writeFileSync(join(vault, "pompom.yaml"), "private_tags: [secret]\n");
  mkdirSync(join(vault, "Plans"), { recursive: true });
  writeFileSync(join(vault, "Plans", "Open.md"), "# Open\n\nWords.\n");
  s.changes?.add(["pompom.yaml", "Plans/Open.md"]);
  await s.changes?.idle();
  await until(() => menusSent(log).length > 0);
  expect(menusSent(log)[0]?.items).toBe("new-note:New note|today:Today");
  // Opened in Pompom: kept in At hand's record, which the menu follows.
  const record = OpenRecord.open(cacheOf(log), vault) as OpenRecord;
  try {
    record.record({ kind: "note", path: "Plans/Open.md", at: Date.now(), tab: "tab-0123456789" });
  } finally {
    record.close();
  }
  // Any change judges the menu again; a place gained is pushed within a second.
  writeFileSync(join(vault, "Plans", "Other.md"), "# Other\n");
  s.changes?.add(["Plans/Other.md"]);
  await s.changes?.idle();
  await until(() => menusSent(log).some((m) => m.items.endsWith("|note:Open")));
  const listed = menusSent(log).find((m) => m.items.endsWith("|note:Open"))?.list ?? -1;
  expect(menusSent(log).find((m) => m.list === listed)?.items).toBe(
    "new-note:New note|today:Today|note:Open",
  );
  await until(() => menuAnsweredAt(log, listed) !== undefined);
  // Made Private: the list without it is pushed, and the change finishes only once the copy
  // answered it (the stand-in takes 800 ms).
  writeFileSync(join(vault, "Plans", "Open.md"), "# Open\n\nWords. #secret\n");
  s.changes?.add(["Plans/Open.md"]);
  await s.changes?.idle();
  const finished = Date.now();
  const after = menusSent(log).filter((m) => m.list > listed);
  expect(after[0]?.items).toBe("new-note:New note|today:Today");
  expect(finished).toBeGreaterThanOrEqual(
    menuAnsweredAt(log, after[0]?.list ?? -1) ?? Number.POSITIVE_INFINITY,
  );
  // A choice of an id the server never sent is refused: the stand-in chooses from the next list.
  writeFileSync(`${log}.choose`, "bogus");
  const record2 = OpenRecord.open(cacheOf(log), vault) as OpenRecord;
  try {
    record2.record({ kind: "note", path: "Plans/Other.md", at: Date.now(), tab: "tab-0123456789" });
  } finally {
    record2.close();
  }
  s.changes?.add(["Plans/Other.md"]);
  await s.changes?.idle();
  await until(() => lines.some((l) => /Dock menu choice was not one of the list sent/.test(l)));
}, 120_000);

/** The open-link-ok answers the stand-in was sent: window and address. */
const linksOked = (log: string) =>
  [...readFileSync(log, "utf8").matchAll(/^open-link-ok (\d+) (.*)$/gm)].map((m) => [
    Number(m[1]),
    m[2],
  ]);

test("an address clicked in a window's note text is cleared to open only when the note that window names links to it (dock-step3-plan, 3.2, option b)", async () => {
  const { log } = await serverWith({ mode: "titles" });
  await until(() => startedIn(log));
  const vault = vaultOf(log);
  mkdirSync(join(vault, "Plans"), { recursive: true });
  writeFileSync(
    join(vault, "Plans", "Links.md"),
    "# Links\n\nSee [the garden](https://example.com/garden) and www.example.org/plan.\n",
  );
  writeFileSync(join(vault, "Plans", "Plain.md"), "# Plain\n\nNo addresses here.\n");
  writeFileSync(join(vault, "Plans", "picture.png"), "https://example.com/garden");
  writeFileSync(
    `${log}.titles`,
    JSON.stringify([
      [1, "Plans/Links.md"],
      [2, "Plans/Plain.md"],
      [3, "Plans/picture.png"],
      [4, "../outside.md"],
    ]),
  );
  await until(() => titlesSent(log).length >= 4);
  writeFileSync(
    `${log}.links`,
    JSON.stringify([
      [1, "https://example.com/garden"],
      [1, "http://www.example.org/plan"],
      // A bare www. address is http, as GFM and the editor read it.
      [1, "https://www.example.org/plan"],
      // Near misses and other windows: never cleared.
      [1, "https://example.com/garden/more"],
      [1, "http://example.com/garden"],
      [2, "https://example.com/garden"],
      [3, "https://example.com/garden"],
      [4, "https://example.com/garden"],
      // A window that named no note.
      [9, "https://example.com/garden"],
    ]),
  );
  await until(() => linksOked(log).length >= 2);
  // Long enough for any wrong answer to have come.
  await new Promise((r) => setTimeout(r, 500));
  expect(linksOked(log)).toEqual([
    [1, "https://example.com/garden"],
    [1, "http://www.example.org/plan"],
  ]);
}, 120_000);

/** The captures in this test's vault's queue: their route and kind. */
const capturesOf = (log: string) => {
  const vault = vaultOf(log);
  const id = /id: (\S+)/.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1] ?? "";
  const { queue } = openQueue(vault, id);
  try {
    return queue.db.prepare("select route, kind from captures").all() as {
      route: string;
      kind: string;
    }[];
  } finally {
    queue.close();
  }
};

/** The one capture's privacy once checked, or undefined while it waits. */
const privacyOf = (log: string) => {
  const vault = vaultOf(log);
  const id = /id: (\S+)/.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1] ?? "";
  const { queue } = openQueue(vault, id);
  try {
    const row = queue.db.prepare("select id from captures").get() as { id: string } | undefined;
    const privacy = row ? queue.get(row.id)?.privacy : undefined;
    return privacy === "clear" || privacy === "private" ? privacy : undefined;
  } finally {
    queue.close();
  }
};

test("a file dropped on the tile: room given under the copy's ask, the file taken only when its digest matches, and the copy told (dock-steps4-6-plan, 4.2)", async () => {
  const { log } = await serverWith({ mode: "stage", ownId: true });
  await until(() => startedIn(log));
  const sent = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l) as { op?: string; fields?: Record<string, unknown> });
  await until(() => sent().filter((f) => f.op === "stage-done").length >= 2);
  const ids = sent().filter((f) => f.op === "stage-id");
  expect(ids.map((f) => f.fields?.ask)).toEqual([1, 2]);
  for (const f of ids) expect(f.fields?.id).toMatch(/^[0-9a-f]{32}$/);
  const done = sent().filter((f) => f.op === "stage-done");
  // Ask 1's digest was its file's; ask 2's was another's: refused as changed.
  // In whichever order their reads end.
  expect(done.map((f) => f.fields)).toEqual(
    expect.arrayContaining([
      { id: ids[0]?.fields?.id },
      { id: ids[1]?.fields?.id, refused: "changed" },
    ]),
  );
  expect(done).toHaveLength(2);
  // Both files are gone from the staging folder, taken or refused.
  const folder = join(log.replace(/\.log$/, "-machine"), "window-staging");
  await until(() => readdirSync(folder).length === 0);
  // The one taken is a capture from the Dock (4.3); the changed one is not.
  expect(capturesOf(log)).toEqual([{ route: "dock", kind: "file" }]);
  // Its place, told with its ask, reached core: outside the vault, its ordinary words are clear
  // (told nothing, core would count it private, as where file ids do not fit a frame, often on Windows).
  await until(() => privacyOf(log) !== undefined);
  const told = readFileSync(log, "utf8").includes("place-told true");
  if (process.platform === "darwin") expect(told).toBe(true);
  expect(privacyOf(log)).toBe(told ? "clear" : "private");
}, 120_000);

test("a file from the Dock is a capture only when it is a PDF, a picture or text, never Markdown, and once (dock-steps4-6-plan, 4.3)", async () => {
  // A record any process of this user could write, naming the text file and a capture that is not
  // there: never believed, so the file is still captured (Codex, 4.3).
  const forged = {
    sha256: createHash("sha256").update("A list for Saturday").digest("hex"),
    length: 19,
    named: createHash("sha256")
      .update(JSON.stringify(["List.txt"]))
      .digest("hex"),
    capture: "zzzzzzzzzzzzzzzz",
    at: Date.now(),
  };
  const { s, log } = await serverWith({ mode: "stage-kinds", ownId: true, taken: [forged] });
  await until(() => startedIn(log));
  const sent = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l) as { op?: string; fields?: Record<string, unknown> });
  await until(() => sent().filter((f) => f.op === "stage-done").length >= 4);
  const askOf = new Map(
    sent()
      .filter((f) => f.op === "stage-id")
      .map((f) => [f.fields?.id, f.fields?.ask]),
  );
  const done = new Map(
    sent()
      .filter((f) => f.op === "stage-done")
      .map((f) => [askOf.get(f.fields?.id), f.fields?.refused ?? "taken"]),
  );
  // Markdown is opened, never captured; a file of no capture's kind refused; the text taken, and
  // the same text again answered as taken without a second capture.
  expect(Object.fromEntries(done)).toEqual({ 1: "markdown", 2: "kind", 3: "taken", 4: "taken" });
  expect(capturesOf(log)).toEqual([{ route: "dock", kind: "file" }]);
  // The record that answers a repeat is in the vault's cache, so a restart remembers it.
  expect(readdirSync(cacheOf(log))).toContain(TAKEN_FILE);
  // With capture on, the control socket still runs no capture, and route is never an input.
  for (const body of [
    { kind: "file", name: "a.pdf", data: "JVBERi0=", route: "dock" },
    { kind: "file", name: "a.pdf", attachment: { route: "dock" } },
    { kind: "file", name: "a.pdf" },
  ])
    expect((await askServer(s.socket, "POST", "/control/run/capture/submit", body)).status).toBe(
      404,
    );
  // Nor does the terminal's route over the socket (the same handler as the page's): route and an
  // attachment are not inputs, and data stays required.
  for (const body of [
    { kind: "file", name: "a.pdf", data: "JVBERi0=", route: "dock" },
    { kind: "file", name: "a.pdf", data: "JVBERi0=", attachment: { route: "dock" } },
    { kind: "file", name: "a.pdf" },
  ])
    expect((await askServer(s.socket, "POST", "/api/capture/submit", body)).status).toBe(400);
  expect(capturesOf(log)).toHaveLength(1);
}, 120_000);

test("a file from the Dock that arrives during a restart's hold waits for it, and is captured once it is let go (Codex, 4.3)", async () => {
  const { s, log } = await serverWith({ mode: "stage-later", ownId: true });
  await until(() => startedIn(log));
  const sent = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l) as { op?: string; fields?: Record<string, unknown> });
  const held = await askServer(s.socket, "POST", "/control/https/hold", {});
  expect(held.status).toBe(200);
  const { token } = held.json as { token: string };
  writeFileSync(`${log}.go`, "");
  await until(() => sent().some((f) => f.op === "stage-id"));
  // Held: no answer, never a refusal.
  await new Promise((r) => setTimeout(r, 1_500));
  expect(sent().filter((f) => f.op === "stage-done")).toEqual([]);
  await askServer(s.socket, "POST", "/control/https/release", { token });
  await until(() => sent().filter((f) => f.op === "stage-done").length >= 2);
  expect(
    sent()
      .filter((f) => f.op === "stage-done")
      .map((f) => f.fields?.refused),
  ).toEqual([undefined, undefined]);
  expect(capturesOf(log)).toEqual([{ route: "dock", kind: "file" }]);
  // A forged entry for another file naming that real capture from the Dock is not believed either:
  // the capture does not hold the other file's bytes (Codex recheck).
  const record = JSON.parse(readFileSync(join(cacheOf(log), TAKEN_FILE), "utf8")) as {
    capture: string;
  }[];
  const other = Buffer.from("Another list here!!");
  writeFileSync(
    join(cacheOf(log), TAKEN_FILE),
    JSON.stringify([
      ...record,
      {
        sha256: createHash("sha256").update(other).digest("hex"),
        length: other.length,
        named: createHash("sha256").update("Other.txt").digest("hex"),
        capture: record[0]?.capture,
        at: Date.now(),
      },
    ]),
  );
  writeFileSync(`${log}.go2`, "");
  await until(() => sent().filter((f) => f.op === "stage-done").length >= 3);
  expect(sent().filter((f) => f.op === "stage-done")[2]?.fields?.refused).toBeUndefined();
  await until(() => capturesOf(log).length === 2);
}, 120_000);

test("with capture switched off a file from the Dock is refused as such (dock-steps4-6-plan, 4.3)", async () => {
  const { log } = await serverWith({ mode: "stage", ownId: true, capture: false });
  await until(() => startedIn(log));
  const sent = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l) as { op?: string; fields?: Record<string, unknown> });
  await until(() => sent().filter((f) => f.op === "stage-done").length >= 2);
  const ids = sent().filter((f) => f.op === "stage-id");
  expect(
    sent()
      .filter((f) => f.op === "stage-done")
      .map((f) => f.fields),
  ).toEqual(
    expect.arrayContaining([
      { id: ids[0]?.fields?.id, refused: "switched-off" },
      { id: ids[1]?.fields?.id, refused: "changed" },
    ]),
  );
  // Nothing was noted as taken: dropped again once capture is on, it is captured.
  expect(readdirSync(cacheOf(log))).not.toContain(TAKEN_FILE);
}, 120_000);

test("a copy that never acknowledges a title holds a privacy change about two seconds at most (dock-step3-plan, 3.3)", async () => {
  const { s, log } = await serverWith({ mode: "titles-mute" });
  await until(() => startedIn(log));
  const vault = vaultOf(log);
  writeFileSync(join(vault, "pompom.yaml"), "private_tags: [secret]\n");
  mkdirSync(join(vault, "Plans"), { recursive: true });
  writeFileSync(join(vault, "Plans", "Mute.md"), "Words\n");
  writeFileSync(`${log}.titles`, JSON.stringify([[1, "Plans/Mute.md"]]));
  await until(() => titlesSent(log).length >= 1);
  expect(titlesSent(log)[0]?.title).toBe("Mute");
  // A change with no privacy in it first, timed: the pipeline's own time on this machine (a slow
  // Windows VM took 15.7 seconds for the first change, 21 November 2026), so the bound below is the
  // hold alone.
  writeFileSync(join(vault, "Plans", "Other.md"), "More words\n");
  const before = Date.now();
  s.changes?.add(["Plans/Other.md"]);
  await s.changes?.idle();
  const plain = Date.now() - before;
  writeFileSync(join(vault, "Plans", "Mute.md"), "Words #secret\n");
  const start = Date.now();
  s.changes?.add(["Plans/Mute.md"]);
  await s.changes?.idle();
  // About two seconds of hold, with room for a slow machine; never the 60-second answer wait.
  expect(Date.now() - start - plain).toBeLessThan(10_000);
  // Not acknowledged, "Pompom" is kept and sent again at each later change (Claude review of 3.3,
  // finding 3), never the note's own title again. The plain change may send the unacknowledged
  // "Mute" again (a slow Windows VM did, 22 November 2026), and the stand-in logs in the order sent:
  // only "Mute" before the first "Pompom", only "Pompom" from it on.
  await until(() => titlesSent(log).some((t) => t.title === "Pompom"));
  const titles = titlesSent(log).map((t) => t.title);
  const first = titles.indexOf("Pompom");
  expect(first).toBeGreaterThanOrEqual(1);
  expect(titles.slice(0, first).every((t) => t === "Mute")).toBe(true);
  expect(titles.slice(first).every((t) => t === "Pompom")).toBe(true);
}, 120_000);
