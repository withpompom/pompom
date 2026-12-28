// A new vault's example notes (docs/examples-day0-plan.md, option 3a): written by init only into a
// new vault, with the examples piece on and not left out; never into one already set up, by an
// import or a restore; never over a file; finished by init run again after a crash; and plainly the
// person's own, so Echoes may file into them.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXAMPLES_FOLDER,
  type ExampleFile,
  examplesRoot,
  LIST_FILE,
  shippedList,
} from "../examples/bundle.ts";
import { readFeatures } from "../features.ts";
import { receivers } from "../filing/plan.ts";
import { parseNote } from "../markdown/parse.ts";
import { sha256 } from "../write/records.ts";
import { Context } from "./context.ts";
import { init } from "./init.ts";
import { migrate, migrateApply } from "./migrate-commands.ts";
import { PlainError } from "./registry.ts";

// Where init finds the examples: the repository's, unless a test points it at a folder of its own
// (a list missing or broken, as a broken install would have it).
const source = vi.hoisted(() => ({
  root: undefined as string | undefined,
  /** Run as the examples are about to be written: what another program does at that moment. */
  meanwhile: undefined as ((vault: string) => void) | undefined,
  /** Run each time init asks where the examples are: after the folder was first judged, if it is empty. */
  asked: undefined as (() => void) | undefined,
  /** Run just before init writes a file of its own (not an example). */
  creating: undefined as ((path: string) => void) | undefined,
  /** Run just after a folder was found to be a real one, before anything is written in it. */
  found: undefined as ((folder: string) => void) | undefined,
}));
vi.mock("../examples/bundle.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../examples/bundle.ts")>();
  return {
    ...real,
    examplesRoot: () => {
      source.asked?.();
      return source.root ?? real.examplesRoot();
    },
    realFolders: (vault: string, rel: string[]) => {
      const whole = real.realFolders(vault, rel);
      source.found?.(join(vault, ...rel));
      return whole;
    },
    createOnly: (path: string, bytes: string | Uint8Array) => {
      source.creating?.(path);
      return real.createOnly(path, bytes);
    },
    writeExamples: (vault: string, ...rest: [string?, ExampleFile[]?]) => {
      source.meanwhile?.(vault);
      return real.writeExamples(vault, ...rest);
    },
  };
});

const list = shippedList();
const at = (vault: string, path: string) => join(vault, ...path.split("/"));

let dir: string;
const saved: Record<string, string | undefined> = {};
const ENV = ["HOME", "POMPOM_NO_EXAMPLES"];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-init-examples-"));
  for (const k of ENV) saved[k] = process.env[k];
  process.env.HOME = join(dir, "home");
  mkdirSync(process.env.HOME);
});
afterEach(() => {
  source.root = undefined;
  source.meanwhile = undefined;
  source.asked = undefined;
  source.creating = undefined;
  source.found = undefined;
  for (const k of ENV)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  rmSync(dir, { recursive: true, force: true });
});

const features = (examples: boolean) => ({ ...readFeatures({}), examples });

async function run(vault: string, on: boolean, input: Record<string, unknown> = {}) {
  const ctx = new Context({ cacheDir: join(dir, "cache"), features: features(on) });
  try {
    return await init.run(ctx, init.input.parse({ path: vault, service: false, ...input }));
  } finally {
    ctx.close();
  }
}

/** The examples in the vault, by path. */
const present = (vault: string) =>
  existsSync(join(vault, EXAMPLES_FOLDER))
    ? readdirSync(join(vault, EXAMPLES_FOLDER), { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) =>
          join(e.parentPath, e.name)
            .slice(vault.length + 1)
            .replaceAll("\\", "/"),
        )
        .sort()
    : [];

describe("init's examples", { timeout: 60_000 }, () => {
  it("writes none with the examples piece off", async () => {
    const vault = join(dir, "Notes");
    await run(vault, false, { examples: true });
    expect(existsSync(join(vault, EXAMPLES_FOLDER))).toBe(false);
  });

  it("writes every shipped example into a new vault, byte for byte, with the piece on", async () => {
    const vault = join(dir, "Notes");
    const o = await run(vault, true, { examples: true });
    expect(o.created).toContain(`${EXAMPLES_FOLDER}/`);
    expect(present(vault)).toEqual(list.map((f) => f.path).sort());
    for (const f of list) expect(sha256(readFileSync(at(vault, f.path))), f.path).toBe(f.hash);
    expect(existsSync(join(vault, "pompom.yaml"))).toBe(true);
  });

  it("leaves them out with --no-examples, and in tests and generated vaults unless asked", async () => {
    await run(join(dir, "A"), true, { examples: false });
    expect(existsSync(join(dir, "A", EXAMPLES_FOLDER))).toBe(false);
    process.env.POMPOM_NO_EXAMPLES = "1";
    await run(join(dir, "B"), true);
    expect(existsSync(join(dir, "B", EXAMPLES_FOLDER))).toBe(false);
    delete process.env.POMPOM_NO_EXAMPLES;
    await run(join(dir, "C"), true);
    expect(present(join(dir, "C"))).toHaveLength(list.length);
  });

  it("never adds them to a vault already set up, even with the piece switched on later", async () => {
    const vault = join(dir, "Notes");
    await run(vault, false);
    const o = await run(vault, true, { examples: true });
    expect(o.made).toBe(false);
    expect(existsSync(join(vault, EXAMPLES_FOLDER))).toBe(false);
  });

  it("an import into a vault writes none, with the piece on", async () => {
    const vault = join(dir, "Notes");
    await run(vault, false);
    const src = join(dir, "Old notes");
    mkdirSync(src);
    writeFileSync(join(src, "Bread.md"), "# Bread\n\nFlour, water, salt.\n");
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), features: features(true) });
    try {
      const report = await migrate.run(ctx, migrate.input.parse({ path: src, from: "markdown" }));
      await migrateApply.run(
        ctx,
        migrateApply.input.parse({ path: src, from: "markdown", token: report.token }),
      );
    } finally {
      ctx.close();
    }
    expect(readdirSync(vault, { recursive: true }).map(String)).toContain("Bread.md");
    expect(existsSync(join(vault, EXAMPLES_FOLDER))).toBe(false);
  });

  it("only init's new-vault path writes them: no import, restore or other code calls the writer", () => {
    const callers: string[] = [];
    const scan = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) {
          if (e.name !== "node_modules" && e.name !== "dist") scan(p);
        } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          const t = readFileSync(p, "utf8");
          if (/\b(writeExamples|makeVault)\(/.test(t)) callers.push(p.slice(repo.length + 1));
        }
      }
    };
    const repo = join(import.meta.dirname, "../../../..");
    for (const top of ["packages", "apps"])
      for (const pkg of readdirSync(join(repo, top))) {
        const src = join(repo, top, pkg, "src");
        if (existsSync(src)) scan(src);
      }
    expect(callers.map((c) => c.replaceAll("\\", "/")).sort()).toEqual([
      "packages/core/src/commands/init.ts",
      "packages/core/src/examples/bundle.ts",
    ]);
    // In init, the writer is reached only past the check for a vault already set up.
    const initText = readFileSync(join(repo, "packages/core/src/commands/init.ts"), "utf8");
    expect(initText.match(/\bmakeVault\(/g)).toHaveLength(2);
    expect(initText.indexOf("if (isVault(root)) return already(")).toBeLessThan(
      initText.indexOf("const created = makeVault("),
    );
  });

  it("keeps a file already there, and init run again after a crash finishes the set", async () => {
    const vault = join(dir, "Notes");
    await run(vault, true, { examples: true });
    // As a crash before the marker would leave it: some examples written, the rest not, and one
    // of the writer's temporary files left behind.
    rmSync(join(vault, "pompom.yaml"));
    rmSync(join(vault, ".git"), { recursive: true, force: true });
    const gone = list.slice(0, 5).map((f) => f.path);
    for (const p of gone) rmSync(at(vault, p));
    const kept = list[6]?.path as string;
    const half = readFileSync(at(vault, kept)).subarray(0, 50);
    const left = `${kept}.123.0a1b2c3d.tmp`;
    writeFileSync(at(vault, left), half);
    const agents = readFileSync(join(vault, "AGENTS.md"), "utf8");
    const o = await run(vault, true, { examples: true });
    expect(o.made).toBe(true);
    // The temporary file stays, whatever it holds: init takes no file away.
    expect(present(vault)).toEqual([...list.map((f) => f.path), left].sort());
    expect(readFileSync(at(vault, left)).equals(half)).toBe(true);
    for (const f of list) expect(sha256(readFileSync(at(vault, f.path))), f.path).toBe(f.hash);
    // The Guidelines note was already there: kept as it was, its id unchanged.
    expect(readFileSync(join(vault, "AGENTS.md"), "utf8")).toBe(agents);
    expect(o.created).not.toContain("AGENTS.md");
    expect(existsSync(join(vault, "pompom.yaml"))).toBe(true);
  });

  it("refuses to finish a folder where an example was changed, and changes nothing", async () => {
    const vault = join(dir, "Notes");
    await run(vault, true, { examples: true });
    rmSync(join(vault, "pompom.yaml"));
    rmSync(join(vault, ".git"), { recursive: true, force: true });
    const changed = list[0]?.path as string;
    writeFileSync(at(vault, changed), "Someone's own words.\n");
    rmSync(at(vault, list[1]?.path as string));
    await expect(run(vault, true, { examples: true })).rejects.toThrow(PlainError);
    expect(readFileSync(at(vault, changed), "utf8")).toBe("Someone's own words.\n");
    expect(existsSync(at(vault, list[1]?.path as string))).toBe(false);
    expect(existsSync(join(vault, "pompom.yaml"))).toBe(false);
  });

  it("writes them as the person's own: no agent named as maker, and Echoes may file into each", async () => {
    const vault = join(dir, "Notes");
    await run(vault, true, { examples: true });
    const ctx = new Context({ vault, cacheDir: join(dir, "cache") });
    try {
      const index = ctx.index();
      const read = (p: string) => readFileSync(at(vault, p), "utf8");
      const verdict = receivers(index, (p) => parseNote(p, read(p)).properties);
      const notes = list.filter((f) => f.path.endsWith(".md"));
      expect(notes.length).toBeGreaterThan(0);
      for (const f of notes) {
        const props = parseNote(f.path, read(f.path)).properties;
        for (const key of ["created_by", "creator", "agent", "author_agent", "made_by"])
          expect(props[key], `${f.path}: ${key}`).toBeUndefined();
        expect(index.origin(f.path)?.creator ?? null, f.path).toBeNull();
        expect(verdict(f.path).ok, f.path).toBe(true);
      }
    } finally {
      ctx.close();
    }
  });

  it("with the piece off, never reads the list: init works with it missing, as before", async () => {
    source.root = join(dir, "no examples here");
    const vault = join(dir, "Notes");
    const o = await run(vault, false, { examples: true });
    expect(o.made).toBe(true);
    expect(existsSync(join(vault, "pompom.yaml"))).toBe(true);
    // A folder with someone's own files is refused as not empty, not with the list's error.
    const full = join(dir, "Full");
    mkdirSync(join(full, EXAMPLES_FOLDER), { recursive: true });
    writeFileSync(join(full, "My note.md"), "Mine.\n");
    await expect(run(full, false)).rejects.toThrow(/is not empty/);
    rmSync(join(full, "My note.md"));
    // Only an Examples/ folder, and no list to judge it by: not a set init left, so refused.
    await expect(run(full, true, { examples: true })).rejects.toThrow(/is not empty/);
  });

  it("with the piece on and the list missing or broken, makes the vault without them and says why", async () => {
    const src = join(dir, "src");
    mkdirSync(join(src, EXAMPLES_FOLDER), { recursive: true });
    writeFileSync(join(src, EXAMPLES_FOLDER, "A.md"), "An example from Pompom.\n");
    source.root = src;
    const cases: [string, string | undefined, RegExp][] = [
      ["Missing", undefined, /left out: the examples' list cannot be read/],
      ["Not JSON", "[{", /left out: the examples' list is not JSON/],
      [
        "Outside",
        JSON.stringify([{ path: "Examples/../../Outside.md", hash: "a".repeat(64) }]),
        /left out: the examples' list is not a list of safe example paths/,
      ],
    ];
    for (const [name, body, said] of cases) {
      if (body === undefined) rmSync(join(src, LIST_FILE), { force: true });
      else writeFileSync(join(src, LIST_FILE), body);
      const vault = join(dir, name);
      const o = await run(vault, true, { examples: true });
      expect(o.made, name).toBe(true);
      expect(
        o.said.some((l) => said.test(l)),
        `${name}: ${o.said.join(" | ")}`,
      ).toBe(true);
      expect(existsSync(join(vault, EXAMPLES_FOLDER)), name).toBe(false);
      expect(existsSync(join(dir, "Outside.md")), name).toBe(false);
    }
  });

  it("leaves them out of a new folder inside another vault, and says so", async () => {
    const outer = join(dir, "Notes");
    await run(outer, false);
    const inner = join(outer, "Sub", "Deeper");
    const o = await run(inner, true, { examples: true });
    expect(o.made).toBe(true);
    expect(existsSync(join(inner, EXAMPLES_FOLDER))).toBe(false);
    expect(o.said.some((l) => l.includes(`inside the vault at ${outer}`))).toBe(true);
    // A folder beside the vault, not inside it, gets them.
    expect(present(join(dir, "Beside"))).toEqual([]);
    await run(join(dir, "Beside"), true, { examples: true });
    expect(present(join(dir, "Beside"))).toHaveLength(list.length);
  });

  describe("a set init left part made", () => {
    /** A vault made with the examples, then put back as a crash before the marker would leave it. */
    async function halfMade(name: string) {
      const vault = join(dir, name);
      await run(vault, true, { examples: true });
      rmSync(join(vault, "pompom.yaml"));
      rmSync(join(vault, ".git"), { recursive: true, force: true });
      return vault;
    }

    it("is refused once the person has added a file of their own, and nothing changes", async () => {
      const vault = await halfMade("Notes");
      writeFileSync(join(vault, "My note.md"), "Mine.\n");
      await expect(run(vault, true, { examples: true })).rejects.toThrow(/is not empty/);
      expect(existsSync(join(vault, "pompom.yaml"))).toBe(false);
      expect(readFileSync(join(vault, "My note.md"), "utf8")).toBe("Mine.\n");
      // The same in a folder of init's own, and in Examples/.
      rmSync(join(vault, "My note.md"));
      writeFileSync(join(vault, "Inbox", "Mine.md"), "Mine.\n");
      await expect(run(vault, true, { examples: true })).rejects.toThrow(/is not empty/);
      rmSync(join(vault, "Inbox", "Mine.md"));
      writeFileSync(join(vault, EXAMPLES_FOLDER, "Mine.md"), "Mine.\n");
      await expect(run(vault, true, { examples: true })).rejects.toThrow(/is not empty/);
    });

    it("is finished with its own temporary files left as they are, and ends whole", async () => {
      const vault = await halfMade("Notes");
      const agents = readFileSync(join(vault, "AGENTS.md"));
      const shippedNote = list.find((f) => f.path.endsWith("Start here.md"))?.path ?? "";
      const picture = list.find((f) => f.path.endsWith(".png"))?.path ?? "";
      // Cut part way through a letter of more than one byte.
      const accented =
        list.find(
          (f) => f.path.endsWith(".md") && readFileSync(at(vault, f.path)).some((b) => b > 127),
        )?.path ?? "";
      const words = readFileSync(at(vault, accented));
      const half: [string, string | Buffer][] = [
        ["AGENTS.md.123.0a1b2c3d.tmp", agents],
        ["AGENTS.md.124.0a1b2c3d.tmp", agents.subarray(0, 8)],
        ["AGENTS.md.125.0a1b2c3d.tmp", agents.subarray(0, 300)],
        ["AGENTS.md.126.0a1b2c3d.tmp", ""],
        ["AGENTS.md.127.0a1b2c3d.tmp", Buffer.alloc(200)],
        [`${accented}.9.deadbeef.tmp`, words.subarray(0, words.findIndex((b) => b > 127) + 1)],
        ["pompom.yaml.456.deadbeef.tmp", "# Pompom vault settings. This file marks"],
        [`${shippedNote}.7.deadbeef.tmp`, readFileSync(at(vault, shippedNote)).subarray(0, 50)],
        [`${picture}.8.deadbeef.tmp`, readFileSync(at(vault, picture)).subarray(0, 50)],
      ];
      for (const [t, words] of half) writeFileSync(at(vault, t), words);
      // Stopped as the examples were written: some are there, and some are not.
      for (const f of list.slice(2)) rmSync(at(vault, f.path));
      const o = await run(vault, true, { examples: true });
      expect(o.made).toBe(true);
      for (const [t, words] of half)
        expect(readFileSync(at(vault, t)), t).toEqual(Buffer.from(words));
      for (const f of list) expect(sha256(readFileSync(at(vault, f.path))), f.path).toBe(f.hash);
      expect(readFileSync(join(vault, "AGENTS.md"))).toEqual(agents);
      expect(existsSync(join(vault, "pompom.yaml"))).toBe(true);
    });

    it("keeps a temporary-looking file that is not one of init's, by refusing the folder", async () => {
      const vault = await halfMade("Notes");
      writeFileSync(join(vault, "Diary.md.123.0a1b2c3d.tmp"), "mine");
      await expect(run(vault, true, { examples: true })).rejects.toThrow(/is not empty/);
      expect(existsSync(join(vault, "Diary.md.123.0a1b2c3d.tmp"))).toBe(true);
    });

    it("finishes the set in an installed Pompom too, where notes have other names", async () => {
      const vault = await halfMade("Notes");
      const note = list.find((f) => f.path.endsWith("Start here.md"))?.path ?? "";
      const words = readFileSync(at(vault, note));
      // The examples as the package holds them (shipped-name.ts), their names written out here.
      const share = join(dir, "share");
      cpSync(examplesRoot(), share, { recursive: true });
      for (const f of list)
        if (f.path.endsWith(".md")) renameSync(at(share, f.path), at(share, `${f.path}.example`));
      source.root = share;
      const tmp = at(vault, `${note}.7.deadbeef.tmp`);
      writeFileSync(tmp, words.subarray(0, 50));
      rmSync(at(vault, note));
      const o = await run(vault, true, { examples: true });
      expect(o.made).toBe(true);
      expect(readFileSync(tmp)).toEqual(words.subarray(0, 50));
      expect(readFileSync(at(vault, note))).toEqual(words);
    });

    // Codex, 24 and 26 December 2026: the name alone had it deleted, then its bytes.
    it("never takes away a file of the person's named like one of init's, whatever it holds", async () => {
      const marker =
        "# Pompom vault settings. This file marks the folder as a Pompom vault.\nversion: 1\n";
      for (const [i, [name, own]] of (
        [
          ["AGENTS.md.123.deadbeef.tmp", "My own words.\n"],
          ["AGENTS.md.123.deadbeef.tmp", "---\n"],
          ["AGENTS.md.123.deadbeef.tmp", ""],
          ["AGENTS.md.123.deadbeef.tmp", "\0".repeat(9000)],
          ["AGENTS.md.123.deadbeef.tmp", "---\nid: 7"],
          ["AGENTS.md.123.deadbeef.tmp", "---\nid: Call the bank about the loan"],
          ["AGENTS.md.123.deadbeef.tmp", "---\nid: bread"],
          ["AGENTS.md.123.deadbeef.tmp", "---\nid: strawberry"],
          ["AGENTS.md.123.deadbeef.tmp", "---\nid: abc\ncreated_by: pompom\n---\n"],
          ["pompom.yaml.123.deadbeef.tmp", `${marker}My own words.\n`],
          [".claude/CLAUDE.md.123.deadbeef.tmp", "My own words.\n"],
          [`${list[0]?.path}.123.deadbeef.tmp`, "My own words.\n"],
        ] as [string, string][]
      ).entries()) {
        const vault = join(dir, `Own ${i}`);
        const file = at(vault, name);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, own);
        expect((await run(vault, true, { examples: true })).made, name).toBe(true);
        expect(readFileSync(file, "utf8"), name).toBe(own);
        expect(present(vault).filter((f) => !f.endsWith(".tmp"))).toHaveLength(list.length);
        expect(existsSync(join(vault, ".claude", "CLAUDE.md")), name).toBe(true);
      }
    });

    it("is finished from init's empty folders alone, with no Guidelines note or examples yet", async () => {
      const vault = await halfMade("Notes");
      rmSync(join(vault, "AGENTS.md"));
      rmSync(join(vault, EXAMPLES_FOLDER), { recursive: true });
      const folders = readdirSync(vault).sort();
      expect(folders.length).toBeGreaterThan(0);
      const o = await run(vault, false);
      expect(o.made).toBe(true);
      expect(existsSync(join(vault, "AGENTS.md"))).toBe(true);
      expect(existsSync(join(vault, "pompom.yaml"))).toBe(true);
    });

    it("is finished from a stop just after .claude/CLAUDE.md, or part way through writing it", async () => {
      const vault = await halfMade("Notes");
      const note = join(vault, ".claude", "CLAUDE.md");
      const words = readFileSync(note, "utf8");
      const agents = readFileSync(join(vault, "AGENTS.md"), "utf8");
      // Stopped just after it, before any example.
      rmSync(join(vault, EXAMPLES_FOLDER), { recursive: true });
      const o = await run(vault, true, { examples: true });
      expect(o.made).toBe(true);
      expect(o.created).not.toContain(".claude/CLAUDE.md");
      expect(readFileSync(note, "utf8")).toBe(words);
      expect(readFileSync(join(vault, "AGENTS.md"), "utf8")).toBe(agents);
      expect(present(vault)).toEqual(list.map((f) => f.path).sort());
      // Stopped while writing it: the folder is there, the note is not, and its temporary file is.
      const other = await halfMade("Other");
      const tmp = join(other, ".claude", "CLAUDE.md.123.0a1b2c3d.tmp");
      rmSync(join(other, ".claude", "CLAUDE.md"));
      rmSync(join(other, EXAMPLES_FOLDER), { recursive: true });
      writeFileSync(tmp, words.slice(0, 5));
      const again = await run(other, true, { examples: true });
      expect(again.created).toContain(".claude/CLAUDE.md");
      expect(readFileSync(tmp, "utf8")).toBe(words.slice(0, 5));
      expect(readFileSync(join(other, ".claude", "CLAUDE.md"), "utf8")).toBe(words);
    });

    // Codex, 26 December 2026: refused on the second run what the first had accepted.
    it("is finished beside a .claude with the person's own in it, which stays as it is", async () => {
      const vault = await halfMade("Notes");
      const claude = join(vault, ".claude");
      writeFileSync(join(claude, "settings.json"), "{}");
      writeFileSync(join(claude, "CLAUDE.md"), "My own rule.\n");
      expect((await run(vault, true, { examples: true })).made).toBe(true);
      expect(readFileSync(join(claude, "settings.json"), "utf8")).toBe("{}");
      expect(readFileSync(join(claude, "CLAUDE.md"), "utf8")).toBe("My own rule.\n");
      // Stopped just after its first folder; settings alone, so no note is added beside them.
      const other = join(dir, "Other");
      mkdirSync(join(other, ".claude"), { recursive: true });
      writeFileSync(join(other, ".claude", "settings.json"), "{}");
      mkdirSync(join(other, "Inbox"));
      expect((await run(other, true, { examples: true })).made).toBe(true);
      expect(readdirSync(join(other, ".claude"))).toEqual(["settings.json"]);
    });

    it("is refused beside a folder of the person's named pompom.yaml, which marks no vault", async () => {
      const vault = join(dir, "Notes");
      mkdirSync(join(vault, "pompom.yaml"), { recursive: true });
      await expect(run(vault, true, { examples: true })).rejects.toThrow(/is not empty/);
      expect(readdirSync(vault)).toEqual(["pompom.yaml"]);
    });

    it("finished without the examples, says that some are there from before", async () => {
      const vault = await halfMade("Notes");
      const left = list[0]?.path ?? "";
      for (const f of list.slice(1)) rmSync(at(vault, f.path));
      const o = await run(vault, true, { examples: false });
      expect(o.made).toBe(true);
      expect(present(vault)).toEqual([left]);
      expect(o.said.join(" | ")).toContain("Some example notes from an earlier start are in");
    });

    it("stops when another init marks the vault first, and leaves that marker as it is", async () => {
      const vault = join(dir, "Notes");
      const theirs = "version: 1\nid: theirs\n";
      source.meanwhile = (v) => writeFileSync(join(v, "pompom.yaml"), theirs);
      await expect(run(vault, true, { examples: true })).rejects.toThrow(/Another pompom init/);
      expect(readFileSync(join(vault, "pompom.yaml"), "utf8")).toBe(theirs);
    });

    // Codex, 26 December 2026: its examples went into the vault the other had finished without them.
    it("writes no example into a vault another init finished first", async () => {
      const vault = join(dir, "Notes");
      source.creating = (path) => {
        if (path.endsWith("CLAUDE.md")) writeFileSync(join(vault, "pompom.yaml"), "id: theirs\n");
      };
      await expect(run(vault, true, { examples: true })).rejects.toThrow(/Another pompom init/);
      expect(existsSync(join(vault, EXAMPLES_FOLDER))).toBe(false);
      expect(readFileSync(join(vault, "pompom.yaml"), "utf8")).toBe("id: theirs\n");
    });

    // The same read: a repository of the person's became the vault's, and a note went into its history.
    it("marks no vault round a repository or a note that comes as it is made", async () => {
      for (const [i, came] of [".git", "Mine.md", "Inbox/Mine.md"].entries()) {
        const vault = join(dir, `Came ${i}`);
        source.meanwhile = (v) => {
          if (came === ".git") mkdirSync(join(v, came));
          else writeFileSync(at(v, came), "Mine.\n");
        };
        await expect(run(vault, true, { examples: true }), came).rejects.toThrow(/Something else/);
        expect(existsSync(at(vault, came)), came).toBe(true);
        expect(existsSync(join(vault, "pompom.yaml")), came).toBe(false);
        if (came === ".git") expect(readdirSync(join(vault, came))).toEqual([]);
      }
    });

    // Codex, 24 December 2026: judged before the questions, then written whatever came meanwhile.
    it("makes nothing when something else comes into the folder after it was judged", async () => {
      const outside = join(dir, "Outside");
      const vault = join(dir, "Notes");
      mkdirSync(outside);
      source.asked = () => {
        source.asked = undefined;
        mkdirSync(vault);
        symlinkSync(outside, join(vault, EXAMPLES_FOLDER), "junction");
      };
      await expect(run(vault, true, { examples: true })).rejects.toThrow(
        /Something else was put in/,
      );
      expect(readdirSync(outside)).toEqual([]);
      expect(readdirSync(vault)).toEqual([EXAMPLES_FOLDER]);
    });

    it("writes nothing through a link that comes as the vault is made, and marks no vault", async () => {
      const outside = join(dir, "Outside");
      mkdirSync(outside);
      const link = (...at: string[]) => symlinkSync(outside, join(...at), "junction");
      // As the examples are written: their folder, and their pictures' own.
      const vault = join(dir, "Notes");
      source.meanwhile = (v) => link(v, EXAMPLES_FOLDER);
      await expect(run(vault, true, { examples: true })).rejects.toThrow(/Something else/);
      const more = join(dir, "More");
      source.meanwhile = (v) => {
        mkdirSync(join(v, EXAMPLES_FOLDER));
        link(v, EXAMPLES_FOLDER, "Pictures");
      };
      await expect(run(more, true, { examples: true })).rejects.toThrow(/Something else/);
      source.meanwhile = undefined;
      // Init's own folders, just after the last look has listed what is there: the examples' place is
      // asked for by the first look, the one after the questions, the examples themselves and that one.
      const made = [vault, more];
      for (const f of ["Inbox", ".claude"]) {
        const half = await halfMade(`Half ${f}`);
        rmSync(join(half, f), { recursive: true });
        let looks = 0;
        source.asked = () => {
          if (++looks === 4) link(half, f);
        };
        await expect(run(half, true, { examples: true }), f).rejects.toThrow(/Something else/);
        source.asked = undefined;
        made.push(half);
      }
      expect(readdirSync(outside)).toEqual([]);
      for (const v of made) expect(existsSync(join(v, "pompom.yaml")), v).toBe(false);
    });

    it("writes nothing through a .claude that turned into a link just after it was found", async () => {
      const outside = join(dir, "Outside");
      mkdirSync(outside);
      writeFileSync(join(outside, "settings.json"), "{}");
      for (const examples of [true, false]) {
        const vault = join(dir, `Notes ${examples}`);
        let turned = false;
        source.found = (folder) => {
          if (turned || !folder.endsWith(".claude")) return;
          turned = true;
          rmSync(folder, { recursive: true });
          symlinkSync(outside, folder, "junction");
        };
        await expect(run(vault, true, { examples })).rejects.toThrow(/Something else/);
        expect(turned).toBe(true);
        expect(readdirSync(outside)).toEqual(["settings.json"]);
        expect(existsSync(join(vault, "pompom.yaml"))).toBe(false);
      }
    });

    // The first look and the one just before writing judge a person's own `.claude` alike.
    it("makes a vault round a .claude of the person's own, never through one that is a link", async () => {
      const own = [
        ["settings.json"],
        ["commands", "mine.md"],
        ["CLAUDE.md"],
        ["CLAUDE.md.123.deadbeef.tmp", "settings.json"],
      ];
      for (const [i, names] of own.entries()) {
        const vault = join(dir, `Opened ${i}`);
        const claude = join(vault, ".claude");
        mkdirSync(claude, { recursive: true });
        if (names[0] === "commands") {
          mkdirSync(join(claude, "commands"));
          writeFileSync(join(claude, "commands", "mine.md"), "My own words.\n");
        } else for (const n of names) writeFileSync(join(claude, n), "My own words.\n");
        const before = readdirSync(claude, { recursive: true }).sort();
        const o = await run(vault, true, { examples: true });
        expect(o.made, names.join()).toBe(true);
        expect(o.created).not.toContain(".claude/CLAUDE.md");
        expect(readdirSync(claude, { recursive: true }).sort()).toEqual(before);
        const file = names[0] === "commands" ? join("commands", "mine.md") : (names[0] as string);
        expect(readFileSync(join(claude, file), "utf8")).toBe("My own words.\n");
        expect(present(vault)).toEqual(list.map((f) => f.path).sort());
      }
      const outside = join(dir, "Outside");
      mkdirSync(outside);
      writeFileSync(join(outside, "settings.json"), "{}");
      const linked = join(dir, "Linked");
      mkdirSync(linked);
      symlinkSync(outside, join(linked, ".claude"), "junction");
      await expect(run(linked, true, { examples: true })).rejects.toThrow(/is not empty/);
      expect(readdirSync(outside)).toEqual(["settings.json"]);
      expect(readdirSync(linked)).toEqual([".claude"]);
    });

    it("is refused when its Guidelines note was changed", async () => {
      const vault = await halfMade("Notes");
      const agents = join(vault, "AGENTS.md");
      writeFileSync(agents, `${readFileSync(agents, "utf8")}\nMy own rule.\n`);
      await expect(run(vault, true, { examples: true })).rejects.toThrow(/is not empty/);
    });
  });
});
