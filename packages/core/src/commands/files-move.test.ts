// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// `files move`: several notes, files and folders picked together, moved into one folder or to the
// trash as one change with one undo (docs/files-many-plan.md, "One change in core", tests 1 to 10).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planFolder } from "../files/folder.ts";
import { planGroup } from "../files/group.ts";
import { readPins } from "../files/pins.ts";
import { closeTrashIndexes } from "../files/trash-index.ts";
import { Vault } from "../vault/vault.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { filesMove } from "./folder-commands.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;
const NOW = Date.UTC(2026, 10, 18, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const has = (path: string) => existsSync(join(vault, path));
/** Every file and folder in the vault but Pompom's own records, as path to text ("/" a folder). */
const snapshot = () => {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of readdirSync(join(vault, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.name === ".git" || e.name === ".trash") continue;
      if (e.isDirectory()) {
        out[`${p}/`] = "";
        walk(p);
      } else out[p] = readFileSync(join(vault, p), "utf8");
    }
  };
  walk("");
  return out;
};

async function run(
  name: string,
  input: Record<string, unknown>,
  client: "cli" | "browser" = "cli",
): Promise<Record<string, any>> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
}

async function refusal(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error("it did not refuse");
}

/** Plan a group against the vault as it is, through a fresh context. */
function group(from: string[], to: string | null) {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  ctx.index().sync();
  return planGroup(
    { index: ctx.index(), writer: ctx.writer(), vault: ctx.vault(), now: NOW, author: "Me" },
    from,
    to,
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-files-move-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** Two folders whose notes link to each other, a loose note, and a fourth note linking in. */
function garden() {
  put("Garden/Roses.md", "# Roses\n\nSee [[Tools]] and [Shed](../Shed/Tools.md).\n");
  put("Garden/Sub/Beds.md", "# Beds\n\nUp: [Roses](../Roses.md).\n");
  put("Shed/Tools.md", "# Tools\n\nFor [[Roses]].\n");
  put("Loose.md", "# Loose\n\nOn [Roses](Garden/Roses.md).\n");
  put(
    "Other/Journal.md",
    "# Journal\n\n[Tools](../Shed/Tools.md), [Loose](../Loose.md), [Roses](../Garden/Roses.md).\n",
  );
}

describe("files move: one change for the group", () => {
  it("1. moves two folders and a loose note together, icons, pins and links with them; one undo puts all back", async () => {
    garden();
    put("Archive/Keep.md", "# Keep\n");
    await run("folder icon", { folder: "Garden", set: "🌱" });
    await run("folder icon", { folder: "Garden/Sub", set: "🪴" });
    await run("folder icon", { folder: "Shed", set: "🔧" });
    await run("pin add", { path: "Garden" });
    await run("pin add", { path: "Shed/Tools.md" });
    await run("pin add", { path: "Loose.md" });
    const before = snapshot();
    const pinsBefore = readPins(new Vault(vault));

    const p = await run("files move", {
      from: ["Garden", "Shed", "Loose.md"],
      to: "Archive",
      preview: true,
    });
    expect(p.name).toBe("1 note and 2 folders");
    expect(p.notes).toBe(4);
    expect(p.updated.map((u: any) => u.path)).toContain("Other/Journal.md");
    expect(p.pins.map((x: any) => x.to).sort()).toEqual([
      "Archive/Garden",
      "Archive/Loose.md",
      "Archive/Shed/Tools.md",
    ]);
    expect(snapshot()).toEqual(before);

    const r = await run("files move", { from: ["Garden", "Shed", "Loose.md"], to: "Archive" });
    expect(typeof r.change).toBe("number");
    expect(has("Garden")).toBe(false);
    expect(has("Shed")).toBe(false);
    expect(read("Archive/Garden/Sub/Beds.md")).toContain("[Roses](../Roses.md)");
    expect(read("Archive/Garden/Roses.md")).toContain("(../Shed/Tools.md)");
    expect(read("Archive/Loose.md")).toContain("(Garden/Roses.md)");
    expect(read("Other/Journal.md")).toContain("(../Archive/Shed/Tools.md)");
    expect(read("Other/Journal.md")).toContain("(../Archive/Loose.md)");
    expect(read("Other/Journal.md")).toContain("(../Archive/Garden/Roses.md)");
    expect(readPins(new Vault(vault)).public.sort()).toEqual([
      "Archive/Garden",
      "Archive/Loose.md",
      "Archive/Shed/Tools.md",
    ]);
    expect((await run("folder icon", { folder: "Archive/Garden" })).icon).toBe("🌱");
    expect((await run("folder icon", { folder: "Archive/Garden/Sub" })).icon).toBe("🪴");
    expect((await run("folder icon", { folder: "Archive/Shed" })).icon).toBe("🔧");

    await run("change undo", { id: r.change });
    expect(snapshot()).toEqual(before);
    expect(readPins(new Vault(vault))).toEqual(pinsBefore);
    expect((await run("folder icon", { folder: "Garden/Sub" })).icon).toBe("🪴");
    expect((await run("folder icon", { folder: "Shed" })).icon).toBe("🔧");

    // One folder's move, journalled the old way (`folderMove`), still undoes with its icon.
    const one = await run("folder move", { folder: "Shed", to: "Archive" });
    await run("change undo", { id: one.change });
    expect((await run("folder icon", { folder: "Shed" })).icon).toBe("🔧");
    expect(has("Shed/Tools.md")).toBe(true);
  });

  it("2. two folders whose notes link to each other keep every link, in either order", async () => {
    for (const order of [
      ["Garden", "Shed"],
      ["Shed", "Garden"],
    ]) {
      rmSync(vault, { recursive: true, force: true });
      rmSync(join(dir, "cache"), { recursive: true, force: true });
      mkdirSync(vault);
      put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
      garden();
      await run("files move", { from: order, to: "Archive" });
      expect(read("Archive/Garden/Roses.md"), order.join()).toContain("(../Shed/Tools.md)");
      expect(read("Archive/Shed/Tools.md")).toContain("[[Roses]]");
      const links = await run("links", { note: "Archive/Garden/Roses.md" });
      expect(JSON.stringify(links)).toContain("Archive/Shed/Tools.md");
    }
  });

  it("3. into Private: the preview names every note turning private; nothing moves without the preview's token, and nothing more is asked (23 November 2026)", async () => {
    put("Work/A.md", "# A\n");
    put("Work/Sub/B.md", "# B\n");
    put("Loose.md", "# Loose\n");
    put("Work/C.md", "---\ntags: [secret]\n---\n\nPrivate already.\n");
    const p = await run(
      "files move",
      { from: ["Work", "Loose.md"], to: "Private", preview: true },
      "browser",
    );
    expect(p.becomesPrivate.sort()).toEqual(["Loose.md", "Work/A.md", "Work/Sub/B.md"]);
    const no = await refusal(
      run("files move", { from: ["Work", "Loose.md"], to: "Private" }, "browser"),
    );
    expect(no.code).toBe("refused");
    // A note changed after the preview: the token fails, nothing moves.
    put("Work/A.md", "# A\n\nEdited.\n");
    const stale = await refusal(
      run("files move", { from: ["Work", "Loose.md"], to: "Private", confirm: p.token }, "browser"),
    );
    expect(stale.code).toBe("conflict");
    expect(has("Work/A.md")).toBe(true);
    expect(has("Private/Work")).toBe(false);
    const again = await run(
      "files move",
      { from: ["Work", "Loose.md"], to: "Private", preview: true },
      "browser",
    );
    await run(
      "files move",
      { from: ["Work", "Loose.md"], to: "Private", confirm: again.token },
      "browser",
    );
    expect(has("Private/Work/Sub/B.md")).toBe(true);
    expect(has("Private/Loose.md")).toBe(true);
  });

  it("3. a private tag taken off a note outside the group that embeds a picture in it makes the token fail", async () => {
    put("Pics/p.png", "PNG");
    put("Pics/Note.md", "# Note\n");
    put("Outside.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    const p = await run("files move", { from: ["Pics"], to: "Private", preview: true }, "browser");
    // The picture only a private note shows is private already: only the note turns private.
    expect(p.becomesPrivate).toEqual(["Pics/Note.md"]);
    put("Outside.md", "# Outside\n\n![[p.png]]\n");
    const stale = await refusal(
      run(
        "files move",
        { from: ["Pics"], to: "Private", privacy: "accept", confirm: p.token },
        "browser",
      ),
    );
    expect(stale.code).toBe("conflict");
    expect(has("Pics/p.png")).toBe(true);
  });

  it("3. folder move binds the outside notes a picture's privacy depends on too (Codex, 18 November 2026)", async () => {
    put("Pics/p.png", "PNG");
    put("Pics/Note.md", "# Note\n");
    put("Outside.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    const p = await run("folder move", { folder: "Pics", to: "Private", preview: true }, "browser");
    put("Outside.md", "# Outside\n\n![[p.png]]\n");
    const stale = await refusal(
      run(
        "folder move",
        { folder: "Pics", to: "Private", privacy: "accept", confirm: p.token },
        "browser",
      ),
    );
    expect(stale.code).toBe("conflict");
  });

  it("4. a trash of a note and a folder: one deletion naming them, put back as one, or a part alone", async () => {
    garden();
    const before = snapshot();
    const t = await run("files move", { from: ["Loose.md", "Garden"], trash: true });
    expect(has("Garden")).toBe(false);
    expect(has("Loose.md")).toBe(false);
    let list = await run("trash list", {});
    expect(list.deletions).toHaveLength(1);
    expect(list.deletions[0].name).toBe("1 note and 1 folder");
    expect(list.deletions[0].files).toBe(3);
    expect(read(`.trash/${t.id}/manifest.yaml`)).toMatch(/roots:/);
    await run("trash restore", { id: t.id });
    expect(snapshot()).toEqual(before);

    const t2 = await run("files move", { from: ["Loose.md", "Garden"], trash: true });
    await run("trash restore", { id: t2.id, path: "Loose.md" });
    expect(has("Loose.md")).toBe(true);
    list = await run("trash list", {});
    expect(list.deletions[0].name).toBe("1 folder");
    // Also once the trash's index is made again from the manifests. Closed first: Windows will not
    // delete a database file that is still open (EPERM, Windows run 21 November 2026).
    closeTrashIndexes();
    rmSync(join(dir, "cache", "trash.sqlite"), { force: true });
    list = await run("trash list", {});
    expect(list.deletions[0].name).toBe("1 folder");
    // The rest put back as one.
    await run("trash restore", { id: t2.id });
    expect(snapshot()).toEqual(before);
  });

  it("5. the AGENTS note: a move is refused with its words; a trash asks first", async () => {
    put("AGENTS.md", "# Guidelines\n");
    put("Other.md", "# Other\n");
    const move = await refusal(
      run("files move", { from: ["AGENTS.md", "Other.md"], to: "Archive" }),
    );
    expect(move.code).toBe("guidelines_fixed");
    expect(has("AGENTS.md")).toBe(true);
    const trash = await refusal(
      run("files move", { from: ["AGENTS.md", "Other.md"], trash: true }),
    );
    expect(trash.code).toBe("guidelines_trash");
    expect(has("AGENTS.md")).toBe(true);
    expect(has("Other.md")).toBe(true);
    await run("files move", { from: ["AGENTS.md", "Other.md"], trash: true, guidelines: "accept" });
    expect(has("AGENTS.md")).toBe(false);
  });

  it("6. names that would land on one path, or meet a name on the disk, block the group", async () => {
    put("A/Plan.md", "a\n");
    put("B/plan.md", "b\n");
    let p = await run("files move", { from: ["A/Plan.md", "B/plan.md"], to: "C", preview: true });
    expect(p.blocked).toMatch(/same name in C/);
    const e = await refusal(run("files move", { from: ["A/Plan.md", "B/plan.md"], to: "C" }));
    expect(e.code).toBe("refused");
    expect(has("A/Plan.md") && has("B/plan.md")).toBe(true);
    // Folders A/X and B/x would merge.
    put("A/X/one.md", "1\n");
    put("B/x/two.md", "2\n");
    p = await run("files move", { from: ["A/X", "B/x"], to: "C", preview: true });
    expect(p.blocked).toMatch(/same name/);
    // The same name in another Unicode form.
    put("D/Café.md", "nfc\n");
    put("E/Café.md", "nfd\n");
    p = await run("files move", { from: ["D/Café.md", "E/Café.md"], to: "C", preview: true });
    expect(p.blocked).toMatch(/same name/);
    // A name already on the disk there, in another case.
    put("C/PLAN.md", "c\n");
    p = await run("files move", { from: ["A/Plan.md"], to: "C", preview: true });
    expect(p.blocked).toMatch(/C already has a note called PLAN/);
    // `ς` and `σ` clash as the writer judges names, though their keys differ.
    put("F/Σοφος/a.md", "1\n");
    put("G/σοφοσ/b.md", "2\n");
    put("H/σοφος/c.md", "3\n");
    p = await run("files move", { from: ["G/σοφοσ", "H/σοφος"], to: "C", preview: true });
    expect(p.blocked).toMatch(/same name/);
  });

  it("6. past the limits across roots, each under them alone: blocked", async () => {
    const { LIMITS } = await import("../files/folder.ts");
    const half = Math.floor(LIMITS.notes / 2) + 1;
    for (let i = 0; i < half; i++) {
      put(`One/n${i}.md`, "x\n");
      put(`Two/n${i}.md`, "x\n");
    }
    const p = await run("files move", { from: ["One", "Two"], to: "Both", preview: true });
    expect(p.blocked).toMatch(/more than 2,000 notes/);
  });

  it("7. a folder and a note inside it count once; one already there stays; into itself is refused", async () => {
    garden();
    put("Archive/Old.md", "old\n");
    const p = await run("files move", {
      from: ["Garden", "Garden/Roses.md", "Archive/Old.md"],
      to: "Archive",
      preview: true,
    });
    expect(p.roots.map((r: any) => r.path)).toEqual(["Garden"]);
    expect(p.inside).toEqual(["Garden/Roses.md"]);
    expect(p.there).toEqual(["Archive/Old.md"]);
    expect(p.name).toBe("1 folder");
    const e = await refusal(run("files move", { from: ["Garden", "Shed"], to: "Garden/Sub" }));
    expect(e.code).toBe("usage");
    expect(e.message).toMatch(/into itself/);
    const all = await refusal(run("files move", { from: ["Archive/Old.md"], to: "Archive" }));
    expect(all.message).toMatch(/already there/);
  });

  it("8. Pompom's own folder is refused; a day note leaving Daily asks first", async () => {
    put("Daily/2026-11-18.md", "today\n");
    put("Other.md", "o\n");
    const own = await refusal(run("files move", { from: ["Daily", "Other.md"], to: "Archive" }));
    expect(own.code).toBe("refused");
    expect(own.message).toMatch(/Daily is made by Pompom/);
    const day = await refusal(
      run("files move", { from: ["Daily/2026-11-18.md", "Other.md"], to: "Archive" }),
    );
    expect(day.code).toBe("daily_change");
    expect(has("Daily/2026-11-18.md")).toBe(true);
    await run("files move", {
      from: ["Daily/2026-11-18.md", "Other.md"],
      to: "Archive",
      daily: "accept",
    });
    expect(has("Archive/2026-11-18.md")).toBe(true);
  });

  it("9. an empty folder moves with a note, and Undo makes it again where it was", async () => {
    put("Note.md", "n\n");
    mkdirSync(join(vault, "Empty/Inner"), { recursive: true });
    const before = snapshot();
    const r = await run("files move", { from: ["Note.md", "Empty"], to: "Archive" });
    expect(r.empty).toEqual(["Empty"]);
    expect(has("Archive/Note.md")).toBe(true);
    expect(has("Archive/Empty/Inner")).toBe(true);
    expect(has("Empty")).toBe(false);
    await run("change undo", { id: r.change });
    expect(snapshot()).toEqual(before);
  });

  it("9. a note and an empty folder trashed: the change's own undo brings both back, out of the trash", async () => {
    put("Note.md", "n\n");
    mkdirSync(join(vault, "Empty/Inner"), { recursive: true });
    const before = snapshot();
    const t = await run("files move", { from: ["Note.md", "Empty"], trash: true });
    expect(has("Note.md") || has("Empty")).toBe(false);
    await run("change undo", { id: t.change });
    expect(snapshot()).toEqual(before);
    expect(has("Empty/Inner")).toBe(true);
    expect((await run("trash list", {})).deletions).toEqual([]);
  });

  it("9. only empty folders: moved directly, and removed by a trash", async () => {
    mkdirSync(join(vault, "E1"), { recursive: true });
    mkdirSync(join(vault, "E2/Sub"), { recursive: true });
    const r = await run("files move", { from: ["E1", "E2"], to: "Archive" });
    expect(r.change).toBeUndefined();
    expect(has("Archive/E1") && has("Archive/E2/Sub")).toBe(true);
    expect(has("E1") || has("E2")).toBe(false);
    const t = await run("files move", { from: ["Archive/E1", "Archive/E2"], trash: true });
    expect(t.id).toBeUndefined();
    expect(has("Archive/E1") || has("Archive/E2")).toBe(false);
  });

  it("9. a folder holding a link to somewhere else refuses the whole group", async () => {
    put("Note.md", "n\n");
    put("Linked/a.md", "a\n");
    mkdirSync(join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), join(vault, "Linked/out"));
    const e = await refusal(run("files move", { from: ["Note.md", "Linked"], to: "Archive" }));
    expect(e.code).toBe("refused");
    expect(e.message).toMatch(/link to somewhere else/);
    expect(has("Note.md")).toBe(true);
  });

  it("review: a path with an empty or dot part is refused; a note never arrives at the top as AGENTS.md", async () => {
    put("A/B/x.md", "x\n");
    const e = await refusal(run("files move", { from: ["A//B"], to: "C" }));
    expect(e.code).toBe("usage");
    put("Sub/AGENTS.md", "# Not the guidelines\n");
    const g = await refusal(run("files move", { from: ["Sub/AGENTS.md"], to: "" }));
    expect(g.code).toBe("guidelines_fixed");
    expect(has("Sub/AGENTS.md")).toBe(true);
  });

  it("review: on a disk that tells case apart, a.md and A.md are never folded into one", async () => {
    put("Notes/a.md", "lower\n");
    put("Notes/A.md", "upper\n");
    if (readdirSync(join(vault, "Notes")).length < 2) return; // one file on this disk
    // The group keeps them as two; the vault's writer then refuses names that differ only in
    // case, as it does for one note, so nothing moves, rather than one trashed for both (Linux
    // cloud run, 20 November 2026).
    const t = await run("files move", { from: ["Notes/a.md", "Notes/A.md"], trash: true }).catch(
      (e: Error) => e,
    );
    expect(String((t as Error).message)).toMatch(/More than one file is named like/);
    expect(readdirSync(join(vault, "Notes")).sort()).toEqual(["A.md", "a.md"]);
  });

  it("review: a picture that stays, embedded only by a note leaving Private, is asked about", async () => {
    put("Pics/a.png", "PNG");
    put("Private/N.md", "# N\n\n![[a.png]]\n");
    const p = await run("files move", { from: ["Private/N.md"], to: "Open", preview: true });
    expect(p.becomesPublic.sort()).toEqual(["Pics/a.png", "Private/N.md"]);
    const f = await run("folder move", { folder: "Private", to: "Open", preview: true }).catch(
      (e) => e,
    );
    expect(f.code ?? "refused").toBe("refused"); // Private itself is Pompom's own
  });

  it("review: a trashed folder's row is named from where it lay, not its deepest common folder", async () => {
    put("A/Garden/Sub/a.md", "a\n");
    await run("files move", { from: ["A/Garden"], trash: true });
    const list = await run("trash list", {});
    expect(list.deletions[0].path).toBe("A");
    expect(list.deletions[0].name).toBe("1 folder");
  });

  it("Codex: a link on the way to the folder is refused; a folder typed in another case goes into the one on disk", async () => {
    mkdirSync(join(vault, "E"));
    symlinkSync(join(vault, "E"), join(vault, "Alias"));
    put("Note.md", "n\n");
    const e = await refusal(run("files move", { from: ["E", "Note.md"], to: "Alias" }));
    expect(e.code).toBe("refused");
    expect(has("E")).toBe(true);
    put("Archive/Keep.md", "k\n");
    await run("files move", { from: ["Note.md"], to: "archive" });
    expect(readdirSync(join(vault, "Archive")).sort()).toEqual(["Keep.md", "Note.md"]);
  });

  it("Codex: a hidden file in a folder with notes stops the whole group", async () => {
    put("Work/N.md", "n\n");
    put("Work/.keep", "");
    put("Other.md", "o\n");
    const p = await run("files move", { from: ["Work", "Other.md"], to: "Archive", preview: true });
    expect(p.blocked).toMatch(/hidden file \(Work\/.keep\)/);
    const t = await run("files move", { from: ["Work", "Other.md"], trash: true, preview: true });
    expect(t.blocked).toMatch(/hidden file/);
  });

  it("Codex: a change's guard holds the outside notes its privacy was judged from", async () => {
    const { guardOf, guardHoldsNow } = await import("../write/writer.ts");
    const { readPolicy } = await import("../privacy/classify.ts");
    const { sha256 } = await import("../write/records.ts");
    put("Outside.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    const policy = readPolicy(new Vault(vault));
    const guard = guardOf(policy, [["Outside.md", sha256(Buffer.from(read("Outside.md")))]]);
    const reader = (p: string) => (has(p) ? Buffer.from(read(p)) : null);
    expect(guardHoldsNow(guard, policy, reader)).toBe(true);
    expect(guardHoldsNow(guardOf(policy), policy, reader)).toBe(true);
    put("Outside.md", "# Outside\n\n![[p.png]]\n");
    expect(guardHoldsNow(guard, policy, reader)).toBe(false);
    // Before each part only the settings are looked at again; unreadable is never "as judged".
    expect(guardHoldsNow(guard, policy, reader, false)).toBe(true);
    const absent = guardOf(policy, [["Gone.md", null]]);
    expect(guardHoldsNow(absent, policy, reader)).toBe(true);
    expect(
      guardHoldsNow(absent, policy, () => {
        throw new Error("unreadable");
      }),
    ).toBe(false);
  });

  it("Codex: a move plan of other bytes than privacy was judged from refuses", async () => {
    const { sameBytes } = await import("../files/folder.ts");
    const hashes = new Map([["Private/N.md", "aaa"]]);
    expect(() =>
      sameBytes({ moves: [{ from: "Private/N.md", hash: "bbb" }], rewrites: [] }, hashes, []),
    ).toThrow(/changed just now/);
    expect(() =>
      sameBytes({ moves: [], rewrites: [{ path: "Out.md", hash: "x" }] }, hashes, [
        ["Out.md", "y"],
      ]),
    ).toThrow(/changed just now/);
    expect(() =>
      sameBytes({ moves: [{ from: "Private/N.md", hash: "aaa" }], rewrites: [] }, hashes, []),
    ).not.toThrow();
  });

  it("10b. is the terminal's and Pompom's own screens' only: never an MCP tool or a guest", () => {
    expect(filesMove.clients).toEqual(["cli", "browser"]);
    expect(filesMove.guest).toBeUndefined();
    expect(filesMove.scoped).toBeUndefined();
  });

  it("10. one folder through the group gives the same ops, rewrites, pins and privacy as folder move", async () => {
    garden();
    await run("pin add", { path: "Garden/Roses.md" });
    put("Private/Keep.md", "k\n");
    const g = group(["Garden"], "Private");
    const f = planFolder(
      {
        index: (ctx as Context).index(),
        writer: (ctx as Context).writer(),
        vault: (ctx as Context).vault(),
        now: NOW,
        author: "Me",
      },
      "move",
      "Garden",
      "Private/Garden",
    );
    expect(g.ops).toEqual(f.ops);
    expect(g.updated).toEqual(f.updated);
    expect(g.pins).toEqual(f.pins);
    expect(g.becomesPrivate).toEqual(f.becomesPrivate);
    expect(g.becomesPublic).toEqual(f.becomesPublic);
  });
});
