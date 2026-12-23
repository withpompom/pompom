import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe as anyDescribe, beforeEach, expect, it, vi } from "vitest";
import { featuresAtStart } from "../features.ts";
import { type Chooser, PanelLimits, serialPanels, TERMINAL_MESSAGE } from "../opened/choose.ts";
import { FoundIds, type OnThisMac, PageLimits, SpotlightFinder } from "../opened/find.ts";
import { listGrants, makeGrant } from "../opened/grants.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

/**
 * Open, the Mac's helper, is stood in for here by shell scripts, which Windows cannot run; step 4's
 * parts 2 to 4 give Linux and Windows their own (docs/markdown-reader-step4-plan.md).
 */
const describe = anyDescribe.skipIf(process.platform === "win32");
const MAC = process.platform === "darwin";
const TERMINAL_REFUSAL = "On this computer, open a file from the terminal: pompom open <path>.";

// A temporary folder stands in for a guarded place (Documents), so no test goes near the real one.
let guarded = "/nowhere";
vi.mock("../opened/places.ts", async (original) => {
  const m = await original<typeof import("../opened/places.ts")>();
  return {
    ...m,
    isGuarded: (real: string, home: string) =>
      real.startsWith(`${guarded}/`) || m.isGuarded(real, home),
  };
});

let dir: string;
let ctx: Context | undefined;
const VAULT_ID = "0123456789abcdef";
const asked: { at?: string; message: string; find?: string; pick?: string }[] = [];
let answer: string | undefined;
/** What the tab was told in a quiet line. */
const told: unknown[] = [];
const chooser: Chooser = async (o) => {
  asked.push(o);
  return answer;
};

async function run(
  name: string,
  input: Record<string, unknown>,
  o: {
    client?: "cli" | "browser" | "control";
    limits?: PanelLimits;
    chooser?: Chooser;
    fromOpen?: boolean;
    off?: boolean;
    page?: { pageLimits?: PageLimits; onThisMac?: OnThisMac; pageSession?: string };
  } = {},
): Promise<Record<string, any>> {
  ctx?.close();
  ctx = new Context({
    vault: join(dir, "vault"),
    cacheDir: join(dir, "cache"),
    client: o.client ?? "browser",
    cwd: dir,
    ...(o.chooser !== undefined ? { chooser: o.chooser } : {}),
    panelLimits: o.limits ?? new PanelLimits(),
    show: async () => ({ shown: "tab" }),
    tell: (n) => told.push(n) > 0,
    ...(o.fromOpen ? { fromOpen: true } : {}),
    ...(o.off ? { features: { ...featuresAtStart(), "opened-files": false } } : {}),
    ...o.page,
  });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
}
const byOf = (path: string) => listGrants(VAULT_ID).find((g) => g.path === path)?.by;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-choose-cmd-")));
  guarded = join(dir, "Documents");
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  mkdirSync(join(dir, "vault", "Notes"), { recursive: true });
  writeFileSync(join(dir, "vault", "pompom.yaml"), `version: 1\nid: ${VAULT_ID}\n`);
  writeFileSync(join(dir, "vault", "Notes", "Plan.md"), "# Plan\n");
  mkdirSync(join(dir, "project", "docs"), { recursive: true });
  writeFileSync(join(dir, "project", "README.md"), "# Project\n");
  mkdirSync(guarded, { recursive: true });
  writeFileSync(join(guarded, "Diary.md"), "# Diary\n");
  asked.length = 0;
  told.length = 0;
  answer = undefined;
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

describe("opened choose (docs/markdown-reader-step3-plan.md, the open panel)", () => {
  it("opens what the user chose in the panel as a panel grant; Cancel opens nothing", async () => {
    answer = join(guarded, "Diary.md");
    const r = await run("opened choose", {}, { chooser });
    expect(r).toMatchObject({ opened: true, grant: expect.any(String) });
    // The panel may open a guarded place: the user chose it in macOS's own window.
    expect(byOf(join(guarded, "Diary.md"))).toBe("panel");
    expect(asked[0]).toEqual(
      MAC
        ? { message: "Open in Pompom", ifFree: true }
        : { message: "Open a Markdown file", ifFree: true, kind: "file" },
    );
    answer = undefined;
    expect(await run("opened choose", {}, { chooser })).toEqual({ opened: false });
  });

  it("a folder chosen in the panel is a folder grant, listed under Outside the vault (7 November)", async () => {
    answer = join(dir, "project");
    const r = await run("opened choose", {}, { chooser });
    expect(r).toMatchObject({ opened: true, grant: expect.any(String) });
    const listed = await run("opened list", {}, { chooser });
    expect(listed.grants).toContainEqual(
      expect.objectContaining({ id: r.grant, kind: "folder", name: "project" }),
    );
    expect(byOf(join(dir, "project"))).toBe("panel");
  });

  it("starts at a link from a grant, resolved by the server; the page sends no path", async () => {
    const g = makeGrant(VAULT_ID, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    answer = undefined;
    await run("opened choose", { grant: g.id, link: "../vault/Notes/Plan.md" }, { chooser });
    expect(asked.at(-1)?.at).toBe(join(dir, "vault", "Notes", "Plan.md"));
    await run("opened choose", { grant: g.id, link: "docs/missing.md" }, { chooser });
    expect(asked.at(-1)?.at).toBe(join(dir, "project", "docs"));
    await run("opened choose", { grant: g.id }, { chooser });
    expect(asked.at(-1)?.at).toBe(join(dir, "project"));
  });

  it("shows the page the place it asked about, in what was chosen (part 3)", async () => {
    const g = makeGrant(VAULT_ID, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    // A link out of the grant, to a guarded file: the user chooses the file itself, or its folder.
    answer = join(guarded, "Diary.md");
    let r = await run("opened choose", { grant: g.id, link: "../Documents/Diary.md" }, { chooser });
    expect(r).toMatchObject({ opened: true, file: "" });
    answer = guarded;
    r = await run("opened choose", { grant: g.id, link: "../Documents/Diary.md" }, { chooser });
    expect(r).toMatchObject({ opened: true, file: "Diary.md" });
    expect(r.grant).not.toBe(g.id);
    // Something else chosen: the grant is made, with no place in it named.
    answer = join(dir, "project", "README.md");
    r = await run("opened choose", { grant: g.id, link: "../Documents/Diary.md" }, { chooser });
    expect(r.file).toBeUndefined();
    // "Show pictures from this folder": a file alone, its folder chosen, the file shown in it.
    const f = makeGrant(VAULT_ID, {
      kind: "file",
      path: join(dir, "project", "README.md"),
      by: "cli",
    }).grant;
    answer = join(dir, "project");
    r = await run("opened choose", { grant: f.id }, { chooser });
    expect(asked.at(-1)?.at).toBe(join(dir, "project"));
    expect(r).toMatchObject({ opened: true, file: "README.md" });
    // The terminal is never told it.
    if (MAC) {
      r = await run("opened choose", { grant: f.id }, { chooser, client: "cli" });
      expect(r.file).toBeUndefined();
    } else {
      const panels = asked.length;
      await expect(
        run("opened choose", { grant: f.id }, { chooser, client: "cli" }),
      ).rejects.toThrow(TERMINAL_REFUSAL);
      expect(asked).toHaveLength(panels);
    }
    // No panel to show: the terminal is told how to set the Mac's app up, then its own way (23
    // November 2026: the line once gave no way forward); Pompom's own page sets it up at the press,
    // never sending anyone to the terminal (bug 3, 25 November 2026); elsewhere the terminal's way.
    {
      const { setUpStep } = await import("./set-up-step.ts");
      const { SETTING_UP } = await import("../macapp/set-up.ts");
      const NO_APP =
        "Pompom's app for Finder is not set up on this Mac yet, so its open window cannot be shown.";
      await expect(run("opened choose", { grant: f.id }, { client: "cli" })).rejects.toThrow(
        MAC
          ? `${NO_APP} ${setUpStep(undefined, undefined, "terminal")} Until then, open a file from the terminal: pompom open <path>.`
          : TERMINAL_REFUSAL,
      );
      // The terminal starts no build: only the page's press does (Claude review).
      const { settingUp } = await import("../macapp/set-up.ts");
      expect(settingUp()).toBe(false);
      await expect(run("opened choose", { grant: f.id }, {})).rejects.toThrow(
        MAC ? `${NO_APP} ${SETTING_UP}` : TERMINAL_REFUSAL,
      );
    }
    // A name that only starts with two dots is inside (Claude review).
    mkdirSync(join(dir, "project", "..notes"));
    writeFileSync(join(dir, "project", "..notes", "A.md"), "# A\n");
    answer = join(dir, "project");
    r = await run("opened choose", { grant: g.id, link: "..notes/A.md" }, { chooser });
    expect(r).toMatchObject({ opened: true, file: "..notes/A.md" });
  });

  it("never looks at a link into the automounter's places: the panel starts at the grant", async () => {
    const g = makeGrant(VAULT_ID, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    answer = undefined;
    await run("opened choose", { grant: g.id, link: "/net/host/share/a.md" }, { chooser });
    expect(asked.at(-1)?.at).toBe(join(dir, "project"));
    // Through a symbolic link too, caught before anything is looked at there (Codex review).
    symlinkSync("/net/host/share", join(dir, "project", "network"));
    symlinkSync("network", join(dir, "project", "again"));
    // `..` after a link climbs from where it led, as the system does (Codex recheck).
    mkdirSync(join(dir, "project", "local"));
    symlinkSync("network/../local", join(dir, "project", "alias"));
    for (const link of ["network/Guide.md", "again/Guide.md", "alias/Guide.md"]) {
      await run("opened choose", { grant: g.id, link }, { chooser });
      expect(asked.at(-1)?.at).toBe(join(dir, "project"));
    }
  });

  it("asks for a dropped file by its name, where the panel was last, for the page only", async () => {
    answer = undefined;
    await run("opened choose", { dropped: "READ\u202eME “x”.md" }, { chooser });
    // Open is given the name to look for, so the panel can start in its folder (finding 4).
    expect(asked.at(-1)).toEqual({
      message: "Choose “README 'x'.md” to open it in Pompom",
      ifFree: true,
      find: "READ\u202eME “x”.md",
      ...(!MAC ? { kind: "file" } : {}),
    });
    await expect(
      run("opened choose", { dropped: "a.md" }, { chooser, client: "cli" }),
    ).rejects.toThrow(/for Pompom's own page/);
    const g = makeGrant(VAULT_ID, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    await expect(
      run("opened choose", { dropped: "a.md", grant: g.id }, { chooser }),
    ).rejects.toThrow(/where the panel was last/);
  });

  it("tells the terminal the grant's id, never a note's path; the page is told the note", async () => {
    answer = join(dir, "vault", "Notes", "Plan.md");
    if (MAC) {
      expect(await run("opened choose", {}, { chooser, client: "cli" })).toEqual({ opened: true });
    } else {
      await expect(run("opened choose", {}, { chooser, client: "cli" })).rejects.toThrow(
        TERMINAL_REFUSAL,
      );
      expect(asked).toEqual([]);
    }
    expect(await run("opened choose", {}, { chooser })).toEqual({
      opened: true,
      note: "Notes/Plan.md",
    });
  });

  it("from the terminal, any program's: its own words, no link of its choosing, and the limits", async () => {
    const limits = new PanelLimits();
    const g = makeGrant(VAULT_ID, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    await expect(
      run(
        "opened choose",
        { grant: g.id, link: "../Documents/Diary.md" },
        { chooser, client: "cli", limits },
      ),
    ).rejects.toThrow(/for Pompom's own page/);
    if (!MAC) {
      await expect(
        run("opened choose", { grant: g.id }, { chooser, client: "cli", limits }),
      ).rejects.toThrow(TERMINAL_REFUSAL);
      expect(asked).toEqual([]);
      return;
    }
    answer = join(dir, "project", "README.md");
    await run("opened choose", { grant: g.id }, { chooser, client: "cli", limits });
    answer = undefined;
    await run("opened choose", {}, { chooser, client: "cli", limits });
    expect(asked.map((a) => a.message)).toEqual([TERMINAL_MESSAGE, TERMINAL_MESSAGE]);
    expect(asked[0]?.at).toBe(join(dir, "project"));
    // After a Cancel, not again for ten minutes.
    await expect(run("opened choose", {}, { chooser, client: "cli", limits })).rejects.toThrow(
      /past the limits/,
    );
    expect(asked).toHaveLength(2);
  });

  it("never tells the terminal the path chosen, even when it cannot be opened", async () => {
    answer = join(guarded, "Gone.md");
    const e = await run("opened choose", {}, { chooser, client: "cli" }).catch((x) => x);
    expect(String(e.message)).toBe(MAC ? "What was chosen could not be opened." : TERMINAL_REFUSAL);
    expect(asked).toHaveLength(MAC ? 1 : 0);
  });

  it("says so where there is no panel: on a Mac, Pompom's page sets its app up (bug 3)", async () => {
    await expect(run("opened choose", {})).rejects.toThrow(
      MAC ? /setting up its app for Finder/ : /pompom open <path>/,
    );
    await expect(run("opened choose", {}, { client: "cli" })).rejects.toThrow(/pompom open <path>/);
  });
});

// Guarded places are a Mac's alone: Linux and Windows ask nothing before a program reads Documents
// (step 4 plan, decision 1), so there is nothing to guard there (Ubuntu CI).
describe.runIf(process.platform === "darwin")(
  "a guarded place another program asked for (open from the control socket)",
  () => {
    const send = (o: Parameters<typeof run>[2], from = "other") =>
      run("open", { from, paths: [join(guarded, "Diary.md")] }, { client: "control", ...o });

    it("is never granted on its word: only through the panel, with the server's fixed message", async () => {
      answer = join(guarded, "Diary.md");
      expect(await send({ chooser })).toMatchObject({ opened: 1, refused: 0, shown: "tab" });
      expect(asked[0]).toEqual({
        at: join(guarded, "Diary.md"),
        message: "Another program asked Pompom to open “Diary.md”. Choose it to allow.",
        ifFree: true,
      });
      expect(byOf(join(guarded, "Diary.md"))).toBe("panel");
    });

    it("with no panel, or Cancel, opens nothing; after Cancel none again for that file", async () => {
      expect(await send({})).toMatchObject({ opened: 0, refused: 1 });
      const limits = new PanelLimits();
      answer = undefined;
      expect(await send({ chooser, limits })).toMatchObject({ opened: 0, refused: 1 });
      expect(asked).toHaveLength(1);
      answer = join(guarded, "Diary.md");
      expect(told).toEqual([]);
      expect(await send({ chooser, limits })).toMatchObject({ opened: 0, refused: 1 });
      expect(asked).toHaveLength(1);
      expect(byOf(join(guarded, "Diary.md"))).toBeUndefined();
      // Past the limits the tab is told a request was refused, by kind alone; nothing over the user's work.
      expect(told).toEqual([{ kind: "refused" }]);
    });

    it("past the most Open sends at once, the tab is told how many were left out", async () => {
      const paths = [join(dir, "project", "README.md")];
      // Believed only from the genuine Open: anything else saying so tells the tab nothing.
      await run("open", { from: "other", paths, more: 7 }, { client: "control" });
      expect(told).toEqual([]);
      const r = await run(
        "open",
        { from: "finder", paths, more: 7 },
        { client: "control", fromOpen: true },
      );
      expect(r).toMatchObject({ opened: 1, refused: 0, shown: "tab" });
      expect(told).toEqual([{ kind: "left out", count: 7 }]);
      // Only Open sends it: the terminal is refused the flag.
      await expect(
        run("open", { path: join(dir, "project", "README.md"), more: 1 }, { client: "cli" }),
      ).rejects.toThrow(/for Pompom's Open app only/);
    });

    it("--launched is the pompom command's alone: refused from the control socket and the browser", async () => {
      const paths = [join(dir, "project", "README.md")];
      for (const client of ["control", "browser"] as const)
        await expect(run("open", { launched: true, paths }, { client })).rejects.toThrow(
          /--launched is for the pompom command alone/,
        );
      expect(told).toEqual([]);
    });

    it("Open still sends at most 50 files at once", async () => {
      const paths = Array.from({ length: 51 }, (_, i) => join(dir, `n${i}.md`));
      await expect(run("open", { from: "other", paths }, { client: "control" })).rejects.toThrow(
        /at most 50 files/,
      );
    });

    it("a guarded file Pompom would not open, or a vault note, never costs a panel", async () => {
      writeFileSync(join(guarded, "taxes.pdf"), "%PDF");
      answer = join(guarded, "Diary.md");
      const r = await run(
        "open",
        { from: "other", paths: [join(guarded, "taxes.pdf")] },
        { client: "control", chooser },
      );
      expect(r).toMatchObject({ opened: 0, refused: 1 });
      expect(asked).toHaveLength(0);
    });

    it("is refused, never queued, while a panel is open; each panel answers only its asker", async () => {
      let release: (v: string | undefined) => void = () => {};
      const shown: string[] = [];
      const one = serialPanels(
        (o) =>
          new Promise((resolve) => {
            shown.push(o.message);
            release = resolve;
          }),
      );
      // The user's own panel is open.
      const own = one({ message: "Open in Pompom" });
      await new Promise((r) => setTimeout(r, 0));
      const r = await run(
        "open",
        { from: "other", paths: [join(guarded, "Diary.md")] },
        { client: "control", chooser: one },
      );
      expect(r).toMatchObject({ opened: 0, refused: 1 });
      expect(shown).toEqual(["Open in Pompom"]);
      release(join(dir, "project", "README.md"));
      expect(await own).toBe(join(dir, "project", "README.md"));
      expect(byOf(join(guarded, "Diary.md"))).toBeUndefined();
      // The second panel waits for the first and gets its own answer.
      const a = one({ message: "first" });
      const b = one({ message: "second" });
      await new Promise((r) => setTimeout(r, 0));
      release("/a.md");
      expect(await a).toBe("/a.md");
      await new Promise((r) => setTimeout(r, 0));
      expect(shown.at(-1)).toBe("second");
      release("/b.md");
      expect(await b).toBe("/b.md");
    });

    it("switched off, a vault file still opens as its note, and nothing else opens", async () => {
      const r = await run(
        "open",
        { from: "other", paths: [join(dir, "vault", "Notes", "Plan.md")] },
        { client: "control", off: true },
      );
      expect(r).toMatchObject({ opened: 1, refused: 0, shown: "tab" });
      await expect(
        run(
          "open",
          { from: "other", paths: [join(dir, "project", "README.md")] },
          { client: "control", off: true },
        ),
      ).rejects.toThrow(/switched off/);
      expect(byOf(join(dir, "project", "README.md"))).toBeUndefined();
    });

    it("the genuine Open from Finder needs no panel", async () => {
      ctx?.close();
      ctx = new Context({
        vault: join(dir, "vault"),
        cacheDir: join(dir, "cache"),
        client: "control",
        fromOpen: true,
        chooser,
        show: async () => ({ shown: "tab" }),
      });
      const open = COMMANDS.find((c) => c.name === "open");
      const r = await open?.run(
        ctx,
        open.input.parse({ from: "finder", paths: [join(guarded, "Diary.md")] }),
      );
      expect(r).toMatchObject({ opened: 1 });
      expect(asked).toHaveLength(0);
      expect(byOf(join(guarded, "Diary.md"))).toBe("finder");
    });
  },
);

describe("opened choose for a row found On this Mac (markdown-reader-plan, Finding and choosing files, 1)", () => {
  const page = () => {
    const ids = new FoundIds();
    const onThisMac: OnThisMac = { finder: new SpotlightFinder(), ids };
    return { ids, page: { onThisMac, pageSession: "s1", pageLimits: new PageLimits() } };
  };

  // 26 November 2026 (decision 7 "b"): a file row outside the guarded places opens at once on
  // a Mac, as the terminal's grant; off a Mac there is no On this Mac section, and the panel stays.
  it("opens a file row outside the guarded places at once on a Mac, as the terminal's grant", async () => {
    const { ids, page: p } = page();
    const file = join(dir, "project", "README.md");
    const id = ids.add("s1", { path: file, folder: false });
    answer = join(dir, "project");
    const r = await run("opened choose", { found: id }, { chooser, page: p });
    if (MAC) {
      expect(asked).toHaveLength(0);
      expect(r).toEqual({ opened: true, grant: expect.any(String), file: "" });
      expect(byOf(file)).toBe("cli");
      // Twenty a minute at most, with no panel to slow them (Claude review).
      const limits = new PageLimits(() => 0);
      for (let i = 0; i < 19; i++) expect(limits.takeOpen()).toBe(true);
      writeFileSync(join(dir, "project", "A.md"), "# A\n");
      writeFileSync(join(dir, "project", "B.md"), "# B\n");
      const last = ids.add("s1", { path: join(dir, "project", "A.md"), folder: false });
      await run("opened choose", { found: last }, { chooser, page: { ...p, pageLimits: limits } });
      const over = ids.add("s1", { path: join(dir, "project", "B.md"), folder: false });
      await expect(
        run("opened choose", { found: over }, { chooser, page: { ...p, pageLimits: limits } }),
      ).rejects.toThrow(/too many/);
      return;
    }
    expect(asked[0]).toEqual({
      at: join(dir, "project"),
      message: "Choose “README.md” to open it in Pompom",
      kind: "file",
      ifFree: true,
    });
    expect(r).toMatchObject({ opened: true, grant: expect.any(String), file: "README.md" });
    expect(byOf(join(dir, "project"))).toBe("panel");
  });

  it.runIf(MAC)(
    "keeps the panel for a guarded file row: at its folder, the file picked, saying why",
    async () => {
      const { ids, page: p } = page();
      const file = join(guarded, "Diary.md");
      const id = ids.add("s1", { path: file, folder: false });
      answer = file;
      const r = await run("opened choose", { found: id }, { chooser, page: p });
      expect(asked[0]).toEqual({
        at: guarded,
        message: expect.stringMatching(
          /^macOS guards .+: press Open to let Pompom open “Diary\.md”$/,
        ),
        ifFree: true,
        pick: "Diary.md",
      });
      expect(r).toMatchObject({ opened: true, grant: expect.any(String), file: "" });
      expect(byOf(file)).toBe("panel");
    },
  );

  it.runIf(MAC)(
    "sends a file row reached through a link to the panel, never opening it at once",
    async () => {
      const { ids, page: p } = page();
      // A link on the way could lead into a guarded place: the row is not followed, the panel decides.
      symlinkSync(join(dir, "project"), join(dir, "linked"));
      const id = ids.add("s1", { path: join(dir, "linked", "README.md"), folder: false });
      const r = await run("opened choose", { found: id }, { chooser, page: p });
      expect(r).toEqual({ opened: false });
      expect(asked[0]).toMatchObject({
        at: join(dir, "linked"),
        message: "Choose “README.md” to open it in Pompom",
      });
      expect(asked[0]?.pick).toBeUndefined();
      expect(listGrants(VAULT_ID)).toEqual([]);
      // A link met while looking around the file (a package's Contents, an .obsidian folder) is
      // never followed: the panel instead (Codex review r1, 1).
      mkdirSync(join(dir, "project.v1"));
      writeFileSync(join(dir, "project.v1", "README.md"), "# v1\n");
      symlinkSync(guarded, join(dir, "project.v1", "Contents"));
      const pkg = ids.add("s1", { path: join(dir, "project.v1", "README.md"), folder: false });
      expect(await run("opened choose", { found: pkg }, { chooser, page: p })).toEqual({
        opened: false,
      });
      mkdirSync(join(dir, "notes"));
      writeFileSync(join(dir, "notes", "Plan.md"), "# Plan\n");
      symlinkSync(guarded, join(dir, "notes", ".obsidian"));
      const vaultish = ids.add("s1", { path: join(dir, "notes", "Plan.md"), folder: false });
      expect(await run("opened choose", { found: vaultish }, { chooser, page: p })).toEqual({
        opened: false,
      });
      expect(asked.map((a) => a.at)).toEqual([
        join(dir, "linked"),
        join(dir, "project.v1"),
        join(dir, "notes"),
      ]);
      expect(listGrants(VAULT_ID)).toEqual([]);
      asked.length = 1;
      // A folder row keeps the panel too: a folder's grant reaches more than the name clicked.
      const folder = ids.add("s1", { path: join(dir, "project", "docs"), folder: true });
      await run("opened choose", { found: folder }, { chooser, page: p });
      expect(asked).toHaveLength(2);
    },
  );

  it("shows the panel inside a folder row, and a file row's folder with foundFolder", async () => {
    const { ids, page: p } = page();
    const folder = ids.add("s1", { path: join(dir, "project", "docs"), folder: true });
    await run("opened choose", { found: folder }, { chooser, page: p });
    expect(asked[0]).toEqual({
      at: join(dir, "project", "docs"),
      message: "Press Open to open “docs” in Pompom",
      ...(!MAC ? { kind: "file" } : {}),
      ifFree: true,
    });
    const file = ids.add("s1", { path: join(dir, "project", "README.md"), folder: false });
    await run("opened choose", { found: file, foundFolder: true }, { chooser, page: p });
    expect(asked[1]).toEqual({
      at: join(dir, "project"),
      message: "Press Open to open “project” in Pompom",
      ...(!MAC ? { kind: "file" } : {}),
      ifFree: true,
    });
    // A row is never looked at on disk before the panel: one gone by now still starts the panel
    // at its folder's name, and macOS's panel finds its own way (Claude review).
    const gone = ids.add("s1", { path: join(dir, "Gone", "Old.md"), folder: false });
    await run("opened choose", { found: gone }, { chooser, page: p });
    expect(asked[2]?.at).toBe(join(dir, "Gone"));
  });

  it("opens a row inside an existing grant without a panel, after checking the grant again", async () => {
    const { ids, page: p } = page();
    const g = makeGrant(VAULT_ID, {
      kind: "folder",
      path: join(dir, "project"),
      by: "panel",
    }).grant;
    const file = ids.add("s1", { path: join(dir, "project", "README.md"), folder: false });
    expect(await run("opened choose", { found: file }, { chooser, page: p })).toEqual({
      opened: true,
      grant: g.id,
      file: "README.md",
    });
    const same = ids.add("s1", { path: join(dir, "project"), folder: true });
    expect(await run("opened choose", { found: same }, { chooser, page: p })).toEqual({
      opened: true,
      grant: g.id,
    });
    expect(asked).toHaveLength(0);
    // A grant record pointing somewhere a grant may never be is refused, not opened.
    makeGrant(VAULT_ID, { kind: "folder", path: join(dir, "vault", "Notes"), by: "panel" });
    const inVault = ids.add("s1", { path: join(dir, "vault", "Notes"), folder: true });
    await expect(
      run("opened choose", { found: inVault }, { chooser, page: p }),
    ).rejects.toMatchObject({
      code: "refused",
    });
    expect(asked).toHaveLength(0);
  });

  it("sends a row to the panel when its grant's place is gone, replaced, or reached through a link", async () => {
    const { ids, page: p } = page();
    mkdirSync(join(dir, "elsewhere"), { recursive: true });
    writeFileSync(join(dir, "elsewhere", "README.md"), "# elsewhere\n");
    makeGrant(VAULT_ID, { kind: "folder", path: join(dir, "project"), by: "panel" });
    // The granted folder replaced by a link to another place: never followed, the panel instead.
    renameSync(join(dir, "project"), join(dir, "project-was"));
    symlinkSync(join(dir, "elsewhere"), join(dir, "project"));
    const file = ids.add("s1", { path: join(dir, "project", "README.md"), folder: false });
    await run("opened choose", { found: file }, { chooser, page: p });
    const same = ids.add("s1", { path: join(dir, "project"), folder: true });
    await run("opened choose", { found: same }, { chooser, page: p });
    // Gone altogether.
    rmSync(join(dir, "project"));
    const gone = ids.add("s1", { path: join(dir, "project"), folder: true });
    await run("opened choose", { found: gone }, { chooser, page: p });
    expect(asked.map((a) => a.at)).toEqual([
      join(dir, "project"),
      join(dir, "project"),
      join(dir, "project"),
    ]);
  });

  it("shows nothing for a path, an unknown id, another session's id, or from the terminal", async () => {
    const { ids, page: p } = page();
    const id = ids.add("s2", { path: join(dir, "project", "README.md"), folder: false });
    await expect(run("opened choose", { found: id }, { chooser, page: p })).rejects.toThrow(/gone/);
    await expect(
      run("opened choose", { found: join(dir, "project", "README.md") }, { chooser, page: p }),
    ).rejects.toThrow(/gone/);
    await expect(run("opened choose", { found: "unknown" }, { chooser, page: p })).rejects.toThrow(
      /gone/,
    );
    const mine = ids.add("s1", { path: join(dir, "project", "README.md"), folder: false });
    await expect(
      run("opened choose", { found: mine }, { chooser, client: "cli", page: p }),
    ).rejects.toThrow(/own page/);
    await expect(run("opened choose", { foundFolder: true }, { chooser, page: p })).rejects.toThrow(
      /goes with/,
    );
    expect(asked).toHaveLength(0);
  });

  it("keeps every panel the page raises to six a minute, refusing one while one shows", async () => {
    const pageLimits = new PageLimits();
    const p = { pageLimits };
    for (let i = 0; i < 6; i++) await run("opened choose", {}, { chooser, page: p });
    await expect(run("opened choose", {}, { chooser, page: p })).rejects.toThrow(/Not shown/);
    expect(asked).toHaveLength(6);
    // One showing: a second is refused, not queued.
    let release: (v: string | undefined) => void = () => {};
    const slow: Chooser = (o) => {
      asked.push(o);
      return new Promise((r) => {
        release = r;
      });
    };
    const fresh = { pageLimits: new PageLimits() };
    const ctxFirst = new Context({
      vault: join(dir, "vault"),
      cacheDir: join(dir, "cache"),
      client: "browser",
      chooser: slow,
      ...fresh,
    });
    const command = COMMANDS.find((c) => c.name === "opened choose");
    const first = command?.run(ctxFirst, {});
    await expect(run("opened choose", {}, { chooser, page: fresh })).rejects.toThrow(/Not shown/);
    release(undefined);
    expect(await first).toEqual({ opened: false });
    ctxFirst.close();
    // A panel that could not be shown gives its turn back.
    const broken: Chooser = async () => {
      throw new Error("Open failed");
    };
    const once = { pageLimits: new PageLimits() };
    await expect(run("opened choose", {}, { chooser: broken, page: once })).rejects.toThrow(
      /could not be shown/,
    );
    await run("opened choose", {}, { chooser, page: once });
    // Any panel showing, another program's included: the page's is refused, never queued.
    let letGo: (v: string | undefined) => void = () => {};
    const one = serialPanels(
      () =>
        new Promise((r) => {
          letGo = r;
        }),
    );
    const theirs = one({ message: TERMINAL_MESSAGE, ifFree: true });
    const waiting = { pageLimits: new PageLimits() };
    // Refusals while another program's panel shows cost the page nothing (Codex recheck).
    for (let i = 0; i < 7; i++)
      await expect(run("opened choose", {}, { chooser: one, page: waiting })).rejects.toThrow(
        /showing already/,
      );
    letGo(undefined);
    expect(await theirs).toBeUndefined();
    await run("opened choose", {}, { chooser, page: waiting });
    expect(asked.at(-1)).toMatchObject({ message: expect.any(String) });
    const theirs2 = one({ message: TERMINAL_MESSAGE, ifFree: true });
    await expect(
      run("opened choose", {}, { chooser: one, page: { pageLimits: new PageLimits() } }),
    ).rejects.toThrow(/showing already/);
    letGo(undefined);
    expect(await theirs2).toBeUndefined();
    // The terminal keeps to its own limits, not the page's.
    if (MAC) {
      await run("opened choose", {}, { chooser, client: "cli", page: p });
    } else {
      const panels = asked.length;
      await expect(run("opened choose", {}, { chooser, client: "cli", page: p })).rejects.toThrow(
        TERMINAL_REFUSAL,
      );
      expect(asked).toHaveLength(panels);
    }
  });
});
