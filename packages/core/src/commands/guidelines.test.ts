// The AGENTS note stays where AI tools look (docs/agent-guidelines-plan.md, sections 3 to 6).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GUIDELINES_FIXED, guidelinesAtTop, isGuidelines } from "../vault/guidelines.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { GUIDELINES } from "./init.ts";

let dir: string;
let vault: string;
let ctx: Context;
const NOW = Date.UTC(2026, 10, 11, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const top = () => readdirSync(vault).filter((n) => n.toLowerCase() === "agents.md");
// Whether this disk tells `AGENTS.md` and `agents.md` apart (Linux; not a Mac's or Windows' usual disk).
const caseSensitive = () => {
  const probe = mkdtempSync(join(tmpdir(), "pompom-case-"));
  writeFileSync(join(probe, "A"), "");
  const apart = !existsSync(join(probe, "a"));
  rmSync(probe, { recursive: true, force: true });
  return apart;
};

async function run(name: string, input: Record<string, unknown>, now = NOW) {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input)) as Promise<Record<string, unknown>>;
}
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("it went ahead");
    },
    (e: { code?: string; message: string; data?: Record<string, unknown> }) => e,
  );
const state = async () => (await run("settings show", {})).guidelines;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-guidelines-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => {
  ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("which file is the AGENTS note", () => {
  it("is the top's AGENTS.md in exactly that spelling", () => {
    expect(isGuidelines("AGENTS.md")).toBe(true);
    expect(isGuidelines("agents.md")).toBe(false);
    expect(isGuidelines("Agents.md")).toBe(false);
    expect(isGuidelines("Projects/AGENTS.md")).toBe(false);
  });

  it("is read from the folder's names, never by asking the disk for AGENTS.md", () => {
    const names = (list: string[]) => () => list;
    expect(guidelinesAtTop("/v", names(["AGENTS.md", "A.md"]))).toBe("here");
    // A Mac's disk would open agents.md for AGENTS.md: the names say which it is.
    expect(guidelinesAtTop("/v", names(["agents.md"]))).toEqual({ spelled: "agents.md" });
    expect(guidelinesAtTop("/v", names(["AGENTS.md", "agents.md"]))).toBe("here");
    expect(guidelinesAtTop("/v", names(["A.md"]))).toBe("none");
  });
});

describe("moving and renaming it", () => {
  it("refuses both, with the reason, and leaves it where it is", async () => {
    put("AGENTS.md", "# Guidelines\n");
    for (const [name, input] of [
      ["note rename", { note: "AGENTS", name: "Rules" }],
      ["note move", { note: "AGENTS.md", folder: "Projects" }],
      // A case-only rename away from the exact spelling is refused too.
      ["note rename", { note: "AGENTS", name: "agents" }],
    ] as const) {
      const e = await refusal(run(name, input));
      expect(e.code).toBe("guidelines_fixed");
      expect(e.message).toBe(GUIDELINES_FIXED);
    }
    expect(top()).toEqual(["AGENTS.md"]);
    expect(read("AGENTS.md")).toBe("# Guidelines\n");
  });

  it("refuses another note taking its name while it is there, and allows it when it is missing", async () => {
    put("AGENTS.md", "# Guidelines\n");
    put("Rules.md", "rules\n");
    await expect(run("note rename", { note: "Rules", name: "AGENTS" })).rejects.toThrow();
    expect(read("AGENTS.md")).toBe("# Guidelines\n");
    rmSync(join(vault, "AGENTS.md"));
    await run("note rename", { note: "Rules", name: "AGENTS" });
    expect(read("AGENTS.md")).toBe("rules\n");
    // It is now the AGENTS note, and stays.
    expect((await refusal(run("note rename", { note: "AGENTS", name: "Rules" }))).code).toBe(
      "guidelines_fixed",
    );
  });

  it("lets undo reverse a rename into it, as undo always does", async () => {
    put("Rules.md", "rules\n");
    const r = await run("note rename", { note: "Rules", name: "AGENTS" });
    await run("change undo", { id: r.change });
    expect(top()).toEqual([]);
    expect(read("Rules.md")).toBe("rules\n");
    expect(await state()).toBe("missing");
  });

  it("allows the case-only rename of agents.md to AGENTS.md", async () => {
    put("agents.md", "mine\n");
    await run("note rename", { note: "agents", name: "AGENTS" });
    expect(top()).toEqual(["AGENTS.md"]);
    expect(read("AGENTS.md")).toBe("mine\n");
    expect(await state()).toBe("here");
  });

  // Two spellings side by side are one name to Pompom ("One name, one note"): the writer refuses
  // either until one is renamed outside Pompom; the AGENTS note is refused first, with its reason
  // (Codex, 10 November 2026).
  it.runIf(caseSensitive())(
    "with both spellings side by side, AGENTS.md says why it stays",
    async () => {
      put("AGENTS.md", "the real one\n");
      put("agents.md", "another\n");
      expect((await refusal(run("note move", { note: "AGENTS.md", folder: "Old" }))).code).toBe(
        "guidelines_fixed",
      );
      expect(await state()).toBe("here");
    },
  );
});

describe("putting it in the Trash", () => {
  it("asks first, and the answer puts it in the Trash", async () => {
    put("AGENTS.md", "# Guidelines\n");
    const e = await refusal(run("note trash", { note: "AGENTS" }));
    expect(e.code).toBe("guidelines_trash");
    expect(e.message).toMatch(/^Agents read this note before they work in your vault\./);
    expect(e.data?.flag).toBe("--guidelines accept");
    expect(top()).toEqual(["AGENTS.md"]);
    await run("note trash", { note: "AGENTS", guidelines: "accept" });
    expect(top()).toEqual([]);
  });

  it("asks once for an action that trashes it with other files, and asks nothing without it", async () => {
    put("AGENTS.md", "# Guidelines\n");
    put("A.md", "a\n");
    put("B.md", "b\n");
    const e = await refusal(run("note trash", { note: "A", also: ["AGENTS", "B"] }));
    expect(e.code).toBe("guidelines_trash");
    expect(existsSync(join(vault, "A.md"))).toBe(true);
    await run("note trash", { note: "A", also: ["AGENTS", "B"], guidelines: "accept" });
    expect(top()).toEqual([]);
    expect(existsSync(join(vault, "A.md"))).toBe(false);
    put("C.md", "c\n");
    await run("note trash", { note: "C" });
    expect(existsSync(join(vault, "C.md"))).toBe(false);
  });
});

describe("settings show and making it again", () => {
  it("says here, then the newest deletion holding exactly it, then missing", async () => {
    put("AGENTS.md", "# Guidelines\n");
    put("A.md", "a\n");
    expect(await state()).toBe("here");
    const first = await run("note trash", { note: "AGENTS", guidelines: "accept" });
    put("AGENTS.md", "second\n");
    // A minute later: the newer deletion is the one named.
    const second = await run(
      "note trash",
      { note: "A", also: ["AGENTS"], guidelines: "accept" },
      NOW + 60_000,
    );
    expect(second.id).not.toBe(first.id);
    expect(await state()).toEqual({ trash: second.id });
    // Putting back only it, from a deletion of several, leaves the rest in the Trash.
    await run("trash restore", { id: second.id, path: "AGENTS.md" });
    expect(read("AGENTS.md")).toBe("second\n");
    expect(existsSync(join(vault, "A.md"))).toBe(false);
    expect(await state()).toBe("here");
  });

  it("puts it back by its path when it went alone (Claude review, 10 November 2026)", async () => {
    put("AGENTS.md", "alone\n");
    const t = await run("note trash", { note: "AGENTS", guidelines: "accept" });
    expect(await state()).toEqual({ trash: t.id });
    await run("trash restore", { id: t.id, path: "AGENTS.md" });
    expect(read("AGENTS.md")).toBe("alone\n");
  });

  it("is not fooled by a trashed agents.md or a folder's own AGENTS.md", async () => {
    put("agents.md", "lower\n");
    put("Projects/AGENTS.md", "a project's\n");
    put("Old/AGENTS.md", "an old folder's\n");
    await run("note trash", { note: "agents.md" });
    await run("note trash", { note: "Projects/AGENTS.md" });
    await run("folder trash", { folder: "Old" });
    expect(await state()).toBe("missing");
  });

  it("names a large deletion still being read, and never a private one to the terminal without the grant", async () => {
    put("AGENTS.md", "# Guidelines\n");
    const many = Array.from({ length: 80 }, (_, n) => `Bulk/N${n}.md`);
    for (const p of many) put(p, "x\n");
    // The AGENTS note last, so it is among the files still to read (a slice at a time).
    const big = await run("note trash", {
      note: many[0],
      also: [...many.slice(1), "AGENTS"],
      guidelines: "accept",
    });
    expect(await state()).toEqual({ trash: big.id });
    // Private through a tag when trashed: the ungranted terminal is not told of it (rule 8).
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    put("AGENTS.md", "# Guidelines\n\n#secret\n");
    await run("note trash", { note: "AGENTS", guidelines: "accept" }, NOW + 60_000);
    expect(await state()).toEqual({ trash: big.id });
    // Public when trashed, its tag made private since: hidden from that terminal too.
    put("AGENTS.md", "# Guidelines\n\n#later\n");
    const later = await run("note trash", { note: "AGENTS", guidelines: "accept" }, NOW + 120_000);
    expect(await state()).toEqual({ trash: later.id });
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, later]\n");
    expect(await state()).toBe("missing");
  });

  it("does not count a folder called AGENTS.md as the note", async () => {
    mkdirSync(join(vault, "AGENTS.md"));
    expect(guidelinesAtTop(vault)).toBe("none");
  });

  it("names another spelling, and Make it again refuses beside it", async () => {
    put("agents.md", "mine\n");
    expect(await state()).toEqual({ spelled: "agents.md" });
    expect((await refusal(run("guidelines make", {}))).message).toMatch(
      /named agents\.md\. Rename it to AGENTS\.md/,
    );
    expect(top()).toEqual(["agents.md"]);
  });

  it("makes it again with a new vault's starter text, as one change with one undo", async () => {
    expect(await state()).toBe("missing");
    const made = await run("guidelines make", {});
    const text = read("AGENTS.md");
    expect(text).toMatch(/^---\nid: [0-9a-z]{10}\ncreated_by: pompom\n---\n\n/);
    expect(text.endsWith(GUIDELINES)).toBe(true);
    expect(await state()).toBe("here");
    await run("change undo", { id: made.change });
    expect(top()).toEqual([]);
  });

  it("never overwrites: refused when it is there", async () => {
    put("AGENTS.md", "my own\n");
    expect((await refusal(run("guidelines make", {}))).message).toBe(
      "Your Guidelines note is back.",
    );
    expect(read("AGENTS.md")).toBe("my own\n");
  });

  it("is never a guest command, so an agent over MCP cannot call it", () => {
    const make = COMMANDS.find((c) => c.name === "guidelines make");
    expect(make?.clients).toEqual(["cli", "browser"]);
    expect(make?.forAgents).toBe("ask");
    expect((make as { guest?: unknown } | undefined)?.guest).toBeUndefined();
  });
});
