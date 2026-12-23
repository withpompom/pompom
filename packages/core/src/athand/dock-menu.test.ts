// The Dock menu's places (docs/dock-steps4-6-plan.md, 5.1): notes and outside files from At hand's
// record of what you open, most recent first, at most eight, never a Private one.

import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { featuresAtStart } from "../features.ts";
import { makeGrant } from "../opened/grants.ts";
import { DOCK_MENU_READ_MOST } from "../privacy/dock-menu-title.ts";
import { DOCK_MENU_PLACES, dockMenuPlaces } from "./dock-menu.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const NOW = Date.UTC(2026, 10, 21, 12);
const MIN = 60_000;
const TAB = "tab-0123456789";
const VAULT_ID = "0123456789abcdef";
let dir: string;
let vault: string;
let cache: string;
// Outside files go under the temp folder as named, not its real path: on a Mac that is under /private,
// and the judge leaves out anything below a folder named Private, the system one too (failing closed).
let elsewhere: string;

const settings = (extra = "") =>
  writeFileSync(
    join(vault, "pompom.yaml"),
    `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n${extra}`,
  );
const put = (path: string, text = "# Note\n") => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const outside = (name: string, text = "Words\n") => {
  const path = join(elsewhere, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return makeGrant(VAULT_ID, { kind: "file", path, by: "cli" }).grant;
};
const context = (o: { now?: number; outsideOff?: boolean } = {}) =>
  new Context({
    vault,
    cacheDir: cache,
    now: o.now ?? NOW,
    client: "browser",
    ...(o.outsideOff ? { features: { ...featuresAtStart(), "opened-files": false } } : {}),
  });
async function opened(path: string, kind: "note" | "outside", now: number) {
  const ctx = context({ now });
  try {
    ctx.index().sync();
    const c = COMMANDS.find((x) => x.name === "recent record");
    if (!c) throw new Error("no recent record");
    await c.run(ctx, c.input.parse({ kind, path, tab: TAB }));
    await ctx.finish();
  } finally {
    ctx.close();
  }
}
function places(o: { now?: number; outsideOff?: boolean } = {}) {
  const ctx = context({ now: o.now ?? NOW + 60 * MIN, ...o });
  try {
    ctx.index().sync();
    return dockMenuPlaces(ctx);
  } finally {
    ctx.close();
  }
}
const titles = (o?: { outsideOff?: boolean }) => places(o).map((p) => p.title);

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-dock-menu-")));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  settings();
  elsewhere = mkdtempSync(join(tmpdir(), "pompom-dock-menu-outside-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
});
afterEach(() => {
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
  rmSync(elsewhere, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

describe("the Dock menu's places", () => {
  it("lists notes most recently opened first, each once, at most eight", async () => {
    for (let i = 0; i < 10; i++) put(`N${i}.md`, `# Note ${i}\n`);
    for (let i = 0; i < 10; i++) await opened(`N${i}.md`, "note", NOW + i * MIN);
    // Opened again: it moves to the top and is not listed twice.
    await opened("N3.md", "note", NOW + 20 * MIN);
    const got = places();
    expect(DOCK_MENU_PLACES).toBe(8);
    expect(got).toHaveLength(8);
    expect(got[0]).toEqual({ kind: "note", target: "N3.md", title: "N3" });
    expect(got.map((p) => p.target)).toEqual([
      "N3.md",
      "N9.md",
      "N8.md",
      "N7.md",
      "N6.md",
      "N5.md",
      "N4.md",
      "N2.md",
    ]);
  });

  it("leaves out a note in the Private folder, with a private tag, or in the Trash, never showing it untitled", async () => {
    put("Plain.md", "# Plain\n");
    put("Private/Diary.md", "# Diary\n");
    put("Visit.md", "# Visit\nDoctor on Friday #health\n");
    put("Later.md", "---\nid: later-1\n---\n# Later\n");
    await opened("Plain.md", "note", NOW);
    await opened("Private/Diary.md", "note", NOW + MIN);
    await opened("Visit.md", "note", NOW + 2 * MIN);
    await opened("Later.md", "note", NOW + 3 * MIN);
    mkdirSync(join(vault, ".trash"), { recursive: true });
    renameSync(join(vault, "Later.md"), join(vault, ".trash", "Later.md"));
    expect(places()).toEqual([{ kind: "note", target: "Plain.md", title: "Plain" }]);
  });

  it("follows a renamed note by its id, under its new path", async () => {
    put("Robots/Hands.md", "---\nid: hands-1\n---\n# Hands\n");
    await opened("Robots/Hands.md", "note", NOW);
    mkdirSync(join(vault, "Archive"));
    renameSync(join(vault, "Robots/Hands.md"), join(vault, "Archive/Robot hands.md"));
    expect(places()).toEqual([
      { kind: "note", target: "Archive/Robot hands.md", title: "Robot hands" },
    ]);
  });

  it("judges a note's tags from its file now, not the index's older reading", async () => {
    put("Plan.md", "# Plan\n");
    await opened("Plan.md", "note", NOW);
    expect(titles()).toEqual(["Plan"]);
    // Written after the index read it: a window's title would hide it, so the menu leaves it out.
    const ctx = context({ now: NOW + 60 * MIN });
    try {
      ctx.index().sync();
      put("Plan.md", "# Plan\nNow #health\n");
      expect(dockMenuPlaces(ctx)).toEqual([]);
    } finally {
      ctx.close();
    }
  });

  it("shows nothing with At hand's remembering switched off", async () => {
    put("Plain.md", "# Plain\n");
    await opened("Plain.md", "note", NOW);
    expect(titles()).toEqual(["Plain"]);
    settings("at_hand_remember: off\n");
    expect(places()).toEqual([]);
    // Switched on again, what is still kept counts again.
    settings();
    expect(titles()).toEqual(["Plain"]);
  });

  it("shows a public outside file by its file's name and its grant's id, never its path", async () => {
    put("Plain.md", "# Plain\n");
    const g = outside("Garden plan.md", "# Garden\nSeeds #garden\n");
    await opened("Plain.md", "note", NOW);
    await opened(g.id, "outside", NOW + MIN);
    const got = places();
    expect(got).toEqual([
      { kind: "outside", target: g.id, title: "Garden plan" },
      { kind: "note", target: "Plain.md", title: "Plain" },
    ]);
    expect(JSON.stringify(got)).not.toContain(dir);
    // With Any Markdown file switched off, outside files are not shown.
    expect(titles({ outsideOff: true })).toEqual(["Plain"]);
  });

  it("leaves out an outside file with a private tag, gone, or too large to read", async () => {
    const tagged = outside("Visit.md", "---\ntags: [Health]\n---\nWords\n");
    const gone = outside("Gone.md");
    const big = outside("Big.md");
    const fine = outside("Fine.md");
    await opened(tagged.id, "outside", NOW);
    await opened(gone.id, "outside", NOW + MIN);
    await opened(big.id, "outside", NOW + 2 * MIN);
    await opened(fine.id, "outside", NOW + 3 * MIN);
    rmSync(gone.path);
    truncateSync(big.path, DOCK_MENU_READ_MOST + 1);
    expect(places()).toEqual([{ kind: "outside", target: fine.id, title: "Fine" }]);
  });

  it.skipIf(process.platform === "win32")(
    "leaves out an outside file replaced by a FIFO or a link, without waiting on it (Codex's review)",
    async () => {
      const pipe = outside("Pipe.md");
      const linked = outside("Linked.md");
      const fine = outside("Fine.md");
      await opened(pipe.id, "outside", NOW);
      await opened(linked.id, "outside", NOW + MIN);
      await opened(fine.id, "outside", NOW + 2 * MIN);
      rmSync(pipe.path);
      execFileSync("mkfifo", [pipe.path]);
      rmSync(linked.path);
      symlinkSync(fine.path, linked.path);
      const t0 = Date.now();
      expect(places()).toEqual([{ kind: "outside", target: fine.id, title: "Fine" }]);
      expect(Date.now() - t0).toBeLessThan(2000);
    },
  );
});
