// Remove the examples (docs/examples-day0-plan.md, option 3a, step 3): only untouched examples that
// nothing of the person's links or embeds go to the trash, as one change undone in one step,
// checked again at the moment of removal; nothing outside `Examples/` is touched; the result names
// `Examples/` paths only.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXAMPLES_FOLDER, shippedList, writeExamples } from "../examples/bundle.ts";
import { applyRemoval, planRemoval } from "../examples/remove.ts";
import { readFeatures } from "../features.ts";
import { COMMANDS, commandsOn } from "./all.ts";
import { Context } from "./context.ts";
import { allows } from "./registry.ts";

const list = shippedList();
const ALL = list.map((f) => f.path);
const NOW = Date.UTC(2026, 11, 7, 9, 0);

let dir: string;
let vault: string;
let ctx: Context | undefined;

const at = (path: string) => join(vault, ...path.split("/"));
const put = (path: string, text: string) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};
const has = (path: string) => existsSync(at(path));
const features = (examples: boolean) => ({
  ...readFeatures({}),
  examples: true,
  "examples-remove": examples,
});

/** Run a command as the CLI would, in a fresh context so the index is current. */
async function run(name: string, input: Record<string, unknown> = {}, on = true) {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, features: features(on) });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input)) as Promise<Record<string, unknown>>;
}

type Out = {
  removed: string[];
  kept: Array<{ path: string; why: string }>;
  change: number | null;
  deletion: string | null;
  folderRemoved: boolean;
  said: string;
};
const remove = async (input: Record<string, unknown> = {}) =>
  (await run("examples remove", input)) as unknown as Out;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pompom-examples-remove-")));
  vault = join(dir, "vault");
  mkdirSync(vault);
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\n");
  writeExamples(vault);
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("examples remove", { timeout: 60_000 }, () => {
  it("moves every untouched example to the trash and removes the empty folder", async () => {
    const r = await remove();
    expect(r.removed).toEqual(ALL);
    expect(r.kept).toEqual([]);
    expect(r.said).toBe(`Removed ${ALL.length} examples.`);
    for (const p of ALL) expect(has(p)).toBe(false);
    expect(r.folderRemoved).toBe(true);
    expect(existsSync(join(vault, EXAMPLES_FOLDER))).toBe(false);
    // In Pompom's trash, as one deletion.
    expect(existsSync(join(vault, ".trash", r.deletion as string, "manifest.yaml"))).toBe(true);
  });

  it("keeps an example whose bytes changed", async () => {
    put(
      "Examples/Lantern team.md",
      `${readFileSync(at("Examples/Lantern team.md"), "utf8")}\nMine.\n`,
    );
    const r = await remove();
    // A changed example holds the person's words, so the examples it links stay too.
    expect(r.kept).toEqual([
      { path: "Examples/Lantern open questions.md", why: "linked" },
      { path: "Examples/Lantern principles.md", why: "linked" },
      { path: "Examples/Lantern team.md", why: "changed" },
      { path: "Examples/Project Lantern.md", why: "linked" },
    ]);
    expect(has("Examples/Lantern team.md")).toBe(true);
    expect(r.removed).toHaveLength(ALL.length - 4);
    expect(r.said).toBe(`Removed ${ALL.length - 4} examples; kept 4 you changed or linked.`);
    expect(r.folderRemoved).toBe(false);
  });

  it("keeps an example a note of the person's links to, and one it embeds", async () => {
    put("Notes/Mine.md", "Try [[Examples/Pastel de nata]] soon.\n");
    put("Notes/Shown.md", "![[Examples/Lantern principles]]\n");
    const r = await remove();
    expect(r.kept).toEqual([
      { path: "Examples/Lantern principles.md", why: "embedded" },
      { path: "Examples/Pastel de nata.md", why: "linked" },
    ]);
    expect(has("Examples/Pastel de nata.md")).toBe(true);
    expect(has("Examples/Lantern principles.md")).toBe(true);
    // Examples linking each other do not count: the hub that embeds it went.
    expect(has("Examples/Project Lantern.md")).toBe(false);
  });

  it("keeps a picture a kept example or a note of the person's shows", async () => {
    put(
      "Examples/Trip to Lisbon.md",
      `${readFileSync(at("Examples/Trip to Lisbon.md"), "utf8")}\nBooked.\n`,
    );
    put("Notes/Bread.md", "![[Examples/Pictures/cooking-1.png]]\n");
    const r = await remove();
    const pictures = r.kept.filter((k) => k.path.startsWith("Examples/Pictures/"));
    expect(pictures).toEqual([
      { path: "Examples/Pictures/cooking-1.png", why: "embedded" },
      { path: "Examples/Pictures/trip-1.png", why: "embedded" },
      { path: "Examples/Pictures/trip-2.png", why: "embedded" },
      { path: "Examples/Pictures/trip-3.png", why: "embedded" },
    ]);
    expect(r.kept).toContainEqual({ path: "Examples/Trip to Lisbon.md", why: "changed" });
    for (const k of r.kept) expect(has(k.path)).toBe(true);
    // The note that showed it went, untouched: its picture's only viewer is gone.
    expect(has("Examples/Sourdough bread.md")).toBe(false);
  });

  it("keeps what a changed example links, one hop only", async () => {
    // Start here links the four hubs; each hub links further examples that Start here does not.
    put("Examples/Start here.md", `${readFileSync(at("Examples/Start here.md"), "utf8")}\nMine.\n`);
    const r = await remove();
    expect(r.kept).toEqual([
      { path: "Examples/Books and reading.md", why: "linked" },
      { path: "Examples/Kitchen notebook.md", why: "linked" },
      // The kept hub that shows them is a note that stays.
      { path: "Examples/Pictures/trip-1.png", why: "embedded" },
      { path: "Examples/Pictures/trip-2.png", why: "embedded" },
      { path: "Examples/Pictures/trip-3.png", why: "embedded" },
      { path: "Examples/Project Lantern.md", why: "linked" },
      { path: "Examples/Start here.md", why: "changed" },
      { path: "Examples/Trip to Lisbon.md", why: "linked" },
    ]);
    // Linked only from kept, untouched hubs: not the person's words, so they go.
    for (const p of [
      "Examples/Lantern kickoff.md",
      "Examples/Lisbon budget.md",
      "Examples/Weeknight dal.md",
      "Examples/Slow reading.md",
    ]) {
      expect(r.removed).toContain(p);
      expect(has(p)).toBe(false);
    }
  });

  it("keeps a pinned example, and everything in a pinned folder", async () => {
    writeFileSync(
      join(vault, "pompom.yaml"),
      'version: 1\npins:\n  - "Examples/Slow reading.md"\n  - "Examples/Pictures"\n',
    );
    const r = await remove();
    expect(r.kept).toEqual([
      { path: "Examples/Pictures/cooking-1.png", why: "pinned" },
      { path: "Examples/Pictures/trip-1.png", why: "pinned" },
      { path: "Examples/Pictures/trip-2.png", why: "pinned" },
      { path: "Examples/Pictures/trip-3.png", why: "pinned" },
      { path: "Examples/Slow reading.md", why: "pinned" },
    ]);
    for (const k of r.kept) expect(has(k.path)).toBe(true);
    expect(r.folderRemoved).toBe(false);
  });

  it("checks each file again at the moment of removal", async () => {
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, features: features(true) });
    const deps = { index: ctx.index(), writer: ctx.writer() };
    const plan = planRemoval(deps, list);
    expect(plan.remove).toHaveLength(ALL.length);
    // Changed after the check, before the removal.
    put("Examples/Ideas to try.md", "My own now.\n");
    // And one changed after that recheck, just before the change: the change is refused whole and
    // made again.
    let once = false;
    const r = applyRemoval({ ...deps, author: "you", now: NOW }, plan, {
      beforeChange: () => {
        if (once) return;
        once = true;
        put("Examples/Weeknight dal.md", "Mine too.\n");
      },
    });
    expect(r.kept).toEqual([
      { path: "Examples/Ideas to try.md", why: "changed" },
      { path: "Examples/Weeknight dal.md", why: "changed" },
    ]);
    expect(readFileSync(at("Examples/Ideas to try.md"), "utf8")).toBe("My own now.\n");
    expect(readFileSync(at("Examples/Weeknight dal.md"), "utf8")).toBe("Mine too.\n");
    expect(r.removed).toHaveLength(ALL.length - 2);
  });

  it("is undone whole by one Undo, folder and all", async () => {
    const before = new Map(ALL.map((p) => [p, readFileSync(at(p))]));
    const r = await remove();
    expect(r.kept).toEqual([]);
    expect(r.folderRemoved).toBe(true);
    const trashed = join(vault, ".trash", r.deletion as string);
    expect(existsSync(trashed)).toBe(true);
    await run("change undo", { id: r.change });
    for (const p of ALL) {
      expect(has(p)).toBe(true);
      expect(readFileSync(at(p)).equals(before.get(p) as Buffer)).toBe(true);
    }
    expect(statSync(join(vault, EXAMPLES_FOLDER)).isDirectory()).toBe(true);
    expect(statSync(join(vault, EXAMPLES_FOLDER, "Pictures")).isDirectory()).toBe(true);
    // The trash no longer holds them.
    expect(existsSync(trashed)).toBe(false);
    // And the index sees them and their links again, in a fresh context.
    const links = (await run("links", {
      note: "Examples/Project Lantern.md",
      mentions: false,
    })) as {
      backlinks: Array<{ from: string }>;
    };
    expect(links.backlinks.map((b) => b.from)).toContain("Examples/Start here.md");
  });

  it("refuses the Undo whole when a removed path holds a note of the person's", async () => {
    const r = await remove();
    put("Examples/Start here.md", "My own start.\n");
    await expect(run("change undo", { id: r.change })).rejects.toThrow(/changed since/);
    // The person's note is untouched, and nothing else came back: no partial undo.
    expect(readFileSync(at("Examples/Start here.md"), "utf8")).toBe("My own start.\n");
    for (const p of ALL) if (p !== "Examples/Start here.md") expect(has(p)).toBe(false);
    expect(existsSync(join(vault, ".trash", r.deletion as string))).toBe(true);
  });

  it("touches nothing outside Examples/, even a file with an example's bytes", async () => {
    const copy = readFileSync(at("Examples/Slow reading.md"));
    put("Notes/Slow reading.md", copy.toString("utf8"));
    put("Examples-old/Slow reading.md", copy.toString("utf8"));
    const r = await remove();
    expect(readFileSync(at("Notes/Slow reading.md")).equals(copy)).toBe(true);
    expect(readFileSync(at("Examples-old/Slow reading.md")).equals(copy)).toBe(true);
    for (const p of [...r.removed, ...r.kept.map((k) => k.path)])
      expect(p.startsWith("Examples/")).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "never follows a linked Examples folder out of the vault",
    async () => {
      // The examples live elsewhere, and Examples/ in the vault is a link to them.
      const outside = join(dir, "outside");
      renameSync(join(vault, EXAMPLES_FOLDER), outside);
      symlinkSync(outside, join(vault, EXAMPLES_FOLDER), "dir");
      const r = await remove();
      expect(r.removed).toEqual([]);
      for (const p of ALL) expect(existsSync(join(outside, ...p.split("/").slice(1)))).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32")(
    "never follows a linked example file out of the vault",
    async () => {
      const outside = join(dir, "outside.md");
      renameSync(at("Examples/Start here.md"), outside);
      symlinkSync(outside, at("Examples/Start here.md"));
      const r = await remove();
      expect(r.kept).toContainEqual({ path: "Examples/Start here.md", why: "not as shipped" });
      expect(existsSync(outside)).toBe(true);
    },
  );

  it("never takes a folder spelt in another case for Examples/", async () => {
    renameSync(join(vault, EXAMPLES_FOLDER), join(vault, "examples-tmp"));
    renameSync(join(vault, "examples-tmp"), join(vault, "examples"));
    const r = await remove();
    expect(r.removed).toEqual([]);
    expect(existsSync(join(vault, "examples", "Start here.md"))).toBe(true);
  });

  it("gives paths and reasons only, never a note's words", async () => {
    put("Private/Plan.md", "Secret words [[Examples/Pastel de nata]]\n");
    const preview = await remove({ preview: true });
    const r = await remove();
    for (const out of [preview, r]) {
      expect(Object.keys(out).sort()).toEqual(
        ["change", "deletion", "folderRemoved", "kept", "preview", "removed", "said"].sort(),
      );
      const text = JSON.stringify(out);
      expect(text).not.toMatch(/An example from Pompom|Secret words|Private\//);
      for (const p of [...out.removed, ...out.kept.map((k) => k.path)])
        expect(p.startsWith("Examples/")).toBe(true);
    }
    expect(preview.said).toBe(
      `Would remove ${ALL.length - 1} examples; would keep 1 you changed or linked.`,
    );
    expect(preview.change).toBeNull();
  });

  // 0.1.1 ships the notes without Remove (24 December 2026): Files' own way out has to give all back.
  it("without it, the Examples folder goes to the trash whole and comes back, a changed note too", async () => {
    put("Examples/Slow reading.md", "My own words now.\n");
    const before = new Map(ALL.map((p) => [p, readFileSync(at(p))]));
    const { id } = (await run("folder trash", { folder: "Examples" }, false)) as { id: string };
    expect(ALL.filter(has)).toEqual([]);
    await run("trash restore", { id }, false);
    for (const [p, bytes] of before) expect(readFileSync(at(p)).equals(bytes), p).toBe(true);
  });

  it("is a piece apart from the notes: with the notes on alone, it is off", () => {
    const command = COMMANDS.find((c) => c.name === "examples remove");
    const notes = { ...readFeatures({}), examples: true };
    expect(commandsOn(notes).includes(command as never)).toBe(false);
    const start = readFileSync(at("Examples/Start here.md"), "utf8");
    expect(start).toContain("Delete the **Examples** folder in Files.");
    expect(start).not.toContain("Remove the examples");
  });

  it("with the piece off is offered nowhere, and does nothing if run", async () => {
    const command = COMMANDS.find((c) => c.name === "examples remove");
    expect(command).toBeDefined();
    expect(commandsOn(features(false)).includes(command as never)).toBe(false);
    expect(commandsOn(features(true)).includes(command as never)).toBe(true);
    await expect(run("examples remove", {}, false)).rejects.toThrow(/switched off/);
    for (const p of ALL) expect(has(p)).toBe(true);
  });

  it("is the person's own: no outside client may run it", () => {
    const command = COMMANDS.find((c) => c.name === "examples remove");
    expect(command?.guest).toBeUndefined();
    expect(allows(command as never, "guest")).toBe(false);
    expect(command?.clients).toEqual(["cli", "browser"]);
  });
});
