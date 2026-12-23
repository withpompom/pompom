// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// A picture or PDF moved on its own, or brought back by undoing a change, is judged as a move in
// Files judges it: by the notes that link to it, read as they are now, not by its folder alone and
// not by an index that has not yet caught up with an edit (found in the files-many review,
// 18 November 2026).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planGroup } from "../files/group.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;
const NOW = Date.UTC(2026, 10, 18, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const has = (path: string) => existsSync(join(vault, path));
const read = (path: string) => readFileSync(join(vault, path), "utf8");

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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-move-privacy-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("a note moved away from a picture it draws by raw HTML (Stream A, 23 November 2026)", () => {
  it('a private note\'s <img src="./p.png"> no longer reaches the picture from its new folder: the picture, left with no private note showing it, is asked about', async () => {
    put("p.png", "PNG");
    put("Sec.md", '---\ntags: [secret]\n---\n\n<img src="./p.png">\n');
    const asked = await refusal(run("note move", { note: "Sec.md", folder: "Archive" }));
    expect(asked.code).toBe("privacy_change");
    expect(has("Sec.md")).toBe(true);
  });

  it("a private note's Markdown link to the picture is rewritten by the move, so it still shows it: nothing is asked", async () => {
    put("p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![](./p.png)\n");
    const out = await run("note move", { note: "Sec.md", folder: "Archive" });
    expect(out.to).toBe("Archive/Sec.md");
    expect(read("Archive/Sec.md")).toContain("p.png");
  });

  it("drawn by raw HTML from a folder where the same name is another picture, the old one is still asked about", async () => {
    put("p.png", "PNG");
    put("Archive/p.png", "PNG2");
    put("Pub.md", "# Pub\n\n![[Archive/p.png]]\n");
    put("Sec.md", '---\ntags: [secret]\n---\n\n<img src="./p.png">\n');
    const asked = await refusal(run("note move", { note: "Sec.md", folder: "Archive" }));
    expect(asked.code).toBe("privacy_change");
  });
});

describe("a link broken before a move is left as written, and judged from the new folder (Claude review, 24 November 2026)", () => {
  it("a public note's broken ![](./q.png), moved where a q.png only a private note shows sits, asks: it would show that picture", async () => {
    put("B/q.png", "PNG");
    put("B/Sec.md", "---\ntags: [secret]\n---\n\n![[B/q.png]]\n");
    put("A/n.md", "# N\n\n![](./q.png)\n");
    const asked = await refusal(run("note move", { note: "A/n.md", folder: "B" }));
    expect(asked.code).toBe("privacy_change");
    expect(has("A/n.md")).toBe(true);
  });

  it("the same with ../q.png, broken at the top of the vault and reaching it one folder down", async () => {
    put("q.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[q.png]]\n");
    put("n.md", "# N\n\n![](../q.png)\n");
    const asked = await refusal(run("note move", { note: "n.md", folder: "Down" }));
    expect(asked.code).toBe("privacy_change");
  });
});

describe("a picture moved alone is judged by the notes that show it", () => {
  it("into Private, a picture only a private note shows is private already: nothing is asked", async () => {
    put("Pics/p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    const out = await run("note move", { note: "Pics/p.png", folder: "Private" });
    expect(out.to).toBe("Private/p.png");
  });

  it("out of Private, a picture is asked about even while a private note still shows it: fail closed (Codex)", async () => {
    put("Private/p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    const asked = await refusal(run("note move", { note: "Private/p.png", folder: "Pics" }));
    expect(asked.code).toBe("privacy_change");
    expect(has("Private/p.png")).toBe(true);
  });

  it("between public folders, a picture only a private note draws by raw HTML is asked about: the move leaves that HTML as it is (Codex's recheck)", async () => {
    put("Pics/p.png", "PNG");
    put("Sec.md", '---\ntags: [secret]\n---\n\n<img src="Pics/p.png">\n');
    const asked = await refusal(run("note move", { note: "Pics/p.png", folder: "Archive" }));
    expect(asked.code).toBe("privacy_change");
    expect(has("Pics/p.png")).toBe(true);
  });

  it("between public folders, a picture a public note shows moves with nothing asked", async () => {
    put("Pics/p.png", "PNG");
    put("Pub.md", "# Pub\n\n![[p.png]]\n");
    const out = await run("note move", { note: "Pics/p.png", folder: "Archive" });
    expect(out.to).toBe("Archive/p.png");
  });

  it("out of Private, the answer binds the notes outside the move that a picture's privacy was judged from", async () => {
    put("Pics/p.png", "PNG");
    put("Private/N.md", "# N\n\n![[p.png]]\n");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    const asked = await refusal(run("note move", { note: "Private/N.md", folder: "" }, "browser"));
    expect(asked.code).toBe("privacy_change");
    // A note outside the move that shows the picture changes before the answer: it no longer holds.
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n\nA line more.\n");
    const stale = await refusal(
      run(
        "note move",
        { note: "Private/N.md", folder: "", privacy: "accept", confirm: asked.data.token },
        "browser",
      ),
    );
    expect(stale.code).toBe("privacy_change");
    expect(stale.data.token).not.toBe(asked.data.token);
    expect(has("Private/N.md")).toBe(true);
  });

  it("into Private, a picture a public note shows is judged as turning private, and moves at once (23 November 2026)", async () => {
    put("Pics/p.png", "PNG");
    put("Pub.md", "# Pub\n\n![[p.png]]\n");
    const p = await run(
      "files move",
      { from: ["Pics/p.png"], to: "Private", preview: true },
      "browser",
    );
    expect(p.becomesPrivate).toEqual(["Pics/p.png"]);
    await run("note move", { note: "Pics/p.png", folder: "Private" }, "browser");
    expect(has("Private/p.png")).toBe(true);
  });
});

describe("putting back a note judges the pictures its links show (G2, Stream C's list, 23 November 2026)", () => {
  const setUp = async () => {
    put("Pics/p.png", "PNG");
    put("Pub.md", "# Pub\n\n![[p.png]]\n");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    // Once the public note is in the trash, only the private note shows the picture: private.
    return await run("note trash", { note: "Pub.md", privacy: "accept" });
  };

  it("putting back a public note that shows a picture only a private note shows now asks: the picture would be public again", async () => {
    const t = await setUp();
    const asked = await refusal(run("trash restore", { id: t.id }, "browser"));
    expect(asked.code).toBe("privacy_change");
    expect(asked.message).toMatch(/1 file .*no longer be kept private/);
    expect(has("Pub.md")).toBe(false);
    await run(
      "trash restore",
      { id: t.id, privacy: "accept", confirm: asked.data.token },
      "browser",
    );
    expect(has("Pub.md")).toBe(true);
  });

  it("undoing the note's trashing asks the same", async () => {
    const t = await setUp();
    expect(t.path).toBe("Pub.md");
    const id = (await run("change list", {})).changes.find((c: any) => c.kind === "trash").id;
    const asked = await refusal(run("change undo", { id }, "browser"));
    expect(asked.code).toBe("privacy_change");
    expect(has("Pub.md")).toBe(false);
  });

  it("a picture another public note still shows is public already: nothing is asked", async () => {
    put("Other.md", "# Other\n\n![[p.png]]\n");
    const t = await setUp();
    await run("trash restore", { id: t.id }, "browser");
    expect(has("Pub.md")).toBe(true);
  });

  it("a note that showed the picture publicly, tagged private between the judgement and the write, refuses the put-back (Codex, 24 November 2026)", async () => {
    put("Pics/p.png", "PNG");
    put("Other.md", "# Other\n\n![[p.png]]\n");
    put("Pub.md", "# Pub\n\n![[p.png]]\n");
    const t = await run("note trash", { note: "Pub.md" });
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
    const w = ctx.writer() as any;
    const change = w.change.bind(w);
    // A sync tags the other note private just after the question was (not) asked.
    w.change = (spec: unknown) => {
      put("Other.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
      return change(spec);
    };
    const command = COMMANDS.find((c) => c.name === "trash restore") as any;
    await refusal(command.run(ctx, command.input.parse({ id: t.id })));
    expect(has("Pub.md")).toBe(false);
  });

  it("a restore waits for the index to have every change before it judges (Codex, 24 November 2026)", async () => {
    const t = await setUp();
    let settled = false;
    ctx?.close();
    ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      now: NOW,
      client: "browser",
      settle: async () => {
        settled = true;
      },
    });
    const command = COMMANDS.find((c) => c.name === "trash restore") as any;
    await refusal(command.run(ctx, command.input.parse({ id: t.id })));
    expect(settled).toBe(true);
  });

  it("putting back a saved answer that shows the picture asks nothing: the index never counts an answer (Claude review)", async () => {
    put("Pics/p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    put("Answer.md", "---\nkind: answer\n---\n\n![[p.png]]\n");
    const t = await run("note trash", { note: "Answer.md", privacy: "accept" });
    await run("trash restore", { id: t.id }, "browser");
    expect(has("Answer.md")).toBe(true);
  });

  it("a picture in the Private folder stays private whoever shows it: nothing is asked", async () => {
    put("Private/q.png", "PNG");
    put("Pub2.md", "# Pub2\n\n![[q.png]]\n");
    const t = await run("note trash", { note: "Pub2.md", privacy: "accept" });
    await run("trash restore", { id: t.id }, "browser");
    expect(has("Pub2.md")).toBe(true);
  });
});

describe("undoing a change judges a picture as a move does", () => {
  it("undoing a picture's move between public folders asks while a private note shows it: the restored link may find another file (Codex's recheck)", async () => {
    put("Pics/p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    const moved = await run("note move", {
      note: "Pics/p.png",
      folder: "Pics2",
      name: "q.png",
      privacy: "accept",
    });
    put("A/p.png", "OTHER");
    const asked = await refusal(run("change undo", { id: moved.change }, "browser"));
    expect(asked.code).toBe("privacy_change");
    expect(has("Pics2/q.png")).toBe(true);
  });

  it("undoing a public picture's move between public folders asks nothing", async () => {
    put("Pics/p.png", "PNG");
    put("Pub.md", "# Pub\n\n![[p.png]]\n");
    const moved = await run("note move", { note: "Pics/p.png", folder: "Pics2" });
    await run("change undo", { id: moved.change });
    expect(has("Pics/p.png")).toBe(true);
  });

  it("undoing a note's move into Private asks about the picture only it shows, as well as the note", async () => {
    put("Pics/a.png", "PNG");
    put("N.md", "# N\n\n![[a.png]]\n");
    const moved = await run(
      "note move",
      { note: "N.md", folder: "Private", privacy: "accept" },
      "cli",
    );
    const asked = await refusal(run("change undo", { id: moved.change }, "browser"));
    expect(asked.code).toBe("privacy_change");
    expect(asked.message).toMatch(/^Undoing this, 1 note and 1 file will no longer be private/);
    expect(has("Private/N.md")).toBe(true);
  });
});

describe("a note whose words no longer link to a picture does not judge it", () => {
  it("the only private note showing a picture in Private drops it, the index not caught up: moving it out asks", async () => {
    put("Private/p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    ctx.index().sync();
    // The link taken out, and the index not yet told.
    put("Sec.md", "---\ntags: [secret]\n---\n\nNo picture now.\n");
    expect(read("Sec.md")).not.toMatch(/p\.png/);
    const plan = planGroup(
      { index: ctx.index(), writer: ctx.writer(), vault: ctx.vault(), now: NOW, author: "Me" },
      ["Private/p.png"],
      "Pics",
    );
    expect(plan.becomesPublic).toEqual(["Private/p.png"]);
  });
});

describe("found in Claude's review, 18 November 2026", () => {
  it("a public note showing a picture by raw HTML counts, beside a private wikilink: moving it out of Private asks", async () => {
    put("Private/p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    put("Pub.md", '# Pub\n\n<img src="Private/p.png">\n');
    const asked = await refusal(run("note move", { note: "Private/p.png", folder: "Pics" }));
    expect(asked.code).toBe("privacy_change");
    expect(asked.message).toMatch(/^After this move, 1 file will no longer be private/);
    expect(has("Private/p.png")).toBe(true);
  });

  it("the only private note showing a picture in Private deleted, the index not caught up: moving it out asks", async () => {
    put("Private/p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    ctx.index().sync();
    rmSync(join(vault, "Sec.md"));
    const plan = planGroup(
      { index: ctx.index(), writer: ctx.writer(), vault: ctx.vault(), now: NOW, author: "Me" },
      ["Private/p.png"],
      "Pics",
    );
    expect(plan.becomesPublic).toEqual(["Private/p.png"]);
  });

  it("a note moved out of Private alone, with a picture only it shows, asks about both", async () => {
    put("Pics/a.png", "PNG");
    put("Private/N.md", "# N\n\n![[a.png]]\n");
    const asked = await refusal(run("note move", { note: "Private/N.md", folder: "" }));
    expect(asked.code).toBe("privacy_change");
    expect(asked.message).toMatch(/^After this move, 1 note and 1 file will no longer be private/);
    expect(has("Private/N.md")).toBe(true);
  });

  it("a note moved out of Private alone, showing nothing, keeps its own words", async () => {
    put("Private/N.md", "# N\n");
    const asked = await refusal(run("note move", { note: "Private/N.md", folder: "" }));
    expect(asked.message).toMatch(/^Moved out of Private, this note will no longer be private/);
  });
});

describe("found in Codex's review, 18 November 2026", () => {
  it("out of Private, a picture only a private note draws by raw HTML is asked about: the move leaves that HTML as it is", async () => {
    put("Private/p.png", "PNG");
    put("Sec.md", '---\ntags: [secret]\n---\n\n<img src="Private/p.png">\n');
    const asked = await refusal(run("note move", { note: "Private/p.png", folder: "Pics" }));
    expect(asked.code).toBe("privacy_change");
    expect(has("Private/p.png")).toBe(true);
  });

  it("undoing a picture's move into Private asks, even with a private note still showing it: the link it restores may now find another file", async () => {
    put("Pics/p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    const moved = await run("note move", { note: "Pics/p.png", folder: "Private", name: "q.png" });
    expect(read("Sec.md")).toMatch(/q\.png/);
    put("A/p.png", "OTHER");
    const asked = await refusal(run("change undo", { id: moved.change }, "browser"));
    expect(asked.code).toBe("privacy_change");
    expect(has("Private/q.png")).toBe(true);
  });

  it("an answer given while a picture appears that the move would also make public is not accepted", async () => {
    put("Private/N.md", "# N\n\n![[p.png]]\n");
    const asked = await refusal(run("note move", { note: "Private/N.md", folder: "" }, "browser"));
    expect(asked.message).toMatch(/^Moved out of Private, this note/);
    put("Pics/p.png", "PNG");
    const again = await refusal(
      run(
        "note move",
        { note: "Private/N.md", folder: "", privacy: "accept", confirm: asked.data.token },
        "browser",
      ),
    );
    expect(again.code).toBe("privacy_change");
    expect(again.message).toMatch(/1 note and 1 file/);
    expect(has("Private/N.md")).toBe(true);
  });

  it("a saved answer showing a picture does not judge it, as the index does not: moving it into Private turns it private", async () => {
    put("Pics/p.png", "PNG");
    put("Private/Answer.md", "---\nkind: answer\n---\n\n![[p.png]]\n");
    const p = await run("files move", { from: ["Pics/p.png"], to: "Private", preview: true });
    expect(p.becomesPrivate).toEqual(["Pics/p.png"]);
  });
});

describe("found in Codex's recheck, 18 November 2026", () => {
  it("a note moving out of Private judges a picture it links to since the index last looked", async () => {
    put("Pics/p.png", "PNG");
    put("Sec.md", "---\ntags: [secret]\n---\n\n![[p.png]]\n");
    put("Private/N.md", "# N\n");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    ctx.index().sync();
    put("Private/N.md", "# N\n\n![[p.png]]\n");
    const plan = planGroup(
      { index: ctx.index(), writer: ctx.writer(), vault: ctx.vault(), now: NOW, author: "Me" },
      ["Private/N.md"],
      "Open",
    );
    expect(plan.becomesPublic.sort()).toEqual(["Pics/p.png", "Private/N.md"]);
  });
});

describe("found in Codex's second recheck, 18 November 2026", () => {
  it("a saved answer moving with a picture does not make it public: the picture still asks", async () => {
    put("Pics/p.png", "PNG");
    put("Sec.md", '---\ntags: [secret]\n---\n\n<img src="Pics/p.png">\n');
    put("Pics/Answer.md", "---\nkind: answer\n---\n\n![[p.png]]\n");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    ctx.index().sync();
    const plan = planGroup(
      { index: ctx.index(), writer: ctx.writer(), vault: ctx.vault(), now: NOW, author: "Me" },
      ["Pics/p.png", "Pics/Answer.md"],
      "Archive",
    );
    expect(plan.becomesPublic).toContain("Pics/p.png");
  });
});

describe("a note the index cannot vouch for counts as unknown, whatever its words say (Codex, 13 December 2026)", () => {
  /** Runs a command on one index, with these notes marked as failed to read in it. */
  async function unsettled(paths: string[], name: string, input: Record<string, unknown>) {
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "cli" });
    const index = ctx.index();
    for (const p of paths) index.db.prepare("insert into failed(path) values (?)").run(p);
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
  }
  const task = (path: string, line = 1) => ({ path, line, hash: sha256(Buffer.from(read(path))) });

  it("a note moved asks first, and moves with nothing asked once the index has read it", async () => {
    put("Plain.md", "Ferry times.\n");
    const asked = await refusal(
      unsettled(["Plain.md"], "note move", { note: "Plain.md", folder: "Shelf" }),
    );
    expect(asked.code).toBe("privacy_change");
    expect(has("Plain.md")).toBe(true);
    ctx?.index().db.prepare("delete from failed").run();
    const out = await unsettled([], "note move", { note: "Plain.md", folder: "Shelf" });
    expect(out.to).toBe("Shelf/Plain.md");
  });

  it("a folder moved with such a note in it asks; another folder's failed note asks nothing", async () => {
    put("Bag/Plain.md", "Ferry times.\n");
    put("Else.md", "Other words.\n");
    const asked = await refusal(
      unsettled(["Bag/Plain.md"], "folder move", { folder: "Bag", to: "Archive" }),
    );
    expect(asked.code).toBe("privacy_change");
    expect(has("Bag/Plain.md")).toBe(true);
    ctx?.index().db.prepare("delete from failed").run();
    await unsettled(["Else.md"], "folder move", { folder: "Bag", to: "Archive" });
    expect(has("Archive/Bag/Plain.md")).toBe(true);
  });

  it.each([
    ["alone", "note trash", { note: "Bag/Plain.md" }],
    ["with its folder", "folder trash", { folder: "Bag" }],
  ])("put in the trash %s, its record there says private", async (_how, name, input) => {
    put("Bag/Plain.md", "Ferry times.\n");
    put("Bag/Open.md", "Known words.\n");
    const out = await unsettled(["Bag/Plain.md"], name, input);
    expect(has("Bag/Plain.md")).toBe(false);
    const listed = await run("trash list", {});
    expect(JSON.stringify(out)).not.toContain("privacy_change");
    expect(listed.deletions).toHaveLength(1);
    expect(listed.deletions[0].private).toBe(true);
  });

  it("several tasks moved at once ask when one comes from such a note, as one task moved alone does", async () => {
    put("Daily/2026-11-17.md", "- [ ] Book the ferry\n");
    put("Open.md", "- [ ] Water the fern\n");
    const tasks = [task("Daily/2026-11-17.md"), task("Open.md")];
    const asked = await refusal(
      unsettled(["Daily/2026-11-17.md"], "task move all", { tasks, to: "2026-11-20" }),
    );
    expect(asked.code).toBe("privacy_change");
    expect(read("Daily/2026-11-17.md")).toBe("- [ ] Book the ferry\n");
    expect(read("Open.md")).toBe("- [ ] Water the fern\n");
    ctx?.index().db.prepare("delete from failed").run();
    const out = await unsettled([], "task move all", { tasks, to: "2026-11-20" });
    expect(out.moved).toBe(2);
  });

  it("the same when two notes' names differ only by case, so the index cannot tell them apart", async () => {
    put("Daily/2026-11-17.md", "- [ ] Book the ferry\n");
    put("Other.md", "Other words.\n");
    const tasks = [task("Daily/2026-11-17.md")];
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "cli" });
    const index = ctx.index();
    // The Mac's disk holds only one of two such names, so another note's row is given this key.
    index.db
      .prepare("update notes set path_key = ? where path = 'Other.md'")
      .run("daily/2026-11-17.md");
    expect(index.privacyByKey("Daily/2026-11-17.md")).toBe("unknown");
    expect([...index.unsettledKeys()]).toEqual(["daily/2026-11-17.md"]);
    const command = COMMANDS.find((c) => c.name === "task move all");
    const asked = await refusal(
      Promise.resolve(command?.run(ctx, command.input.parse({ tasks, to: "2026-11-20" }))),
    );
    expect(asked.code).toBe("privacy_change");
    expect(read("Daily/2026-11-17.md")).toBe("- [ ] Book the ferry\n");
  });

  it("renamed in its folder it asks nothing: rename has no way to take an answer (Codex, 14 December 2026)", async () => {
    put("Shelf/Plain.md", "Ferry times.\n");
    await unsettled(["Shelf/Plain.md"], "note rename", { note: "Shelf/Plain.md", name: "Ferry" });
    expect(read("Shelf/Ferry.md")).toBe("Ferry times.\n");
  });

  it.each([
    ["several tasks", "task move all"],
    ["one block", "block move"],
  ])(
    "undoing a move of %s asks when the note giving the words back is such a note (Codex, 14 December 2026)",
    async (_what, name) => {
      const from = "Daily/2026-11-17.md";
      const to = "Daily/2026-11-20.md";
      put(from, "- [ ] Book the ferry\n\nStay.\n");
      put(to, "Plans.\n");
      const moved = await run(
        name,
        name === "block move"
          ? { note: from, line: 1, to }
          : { tasks: [task(from)], to: "2026-11-20" },
      );
      const after = read(to);
      expect(after).toContain("Book the ferry");
      const asked = await refusal(unsettled([to], "change undo", { id: moved.change }));
      expect(asked.code).toBe("privacy_change");
      expect(read(to)).toBe(after);
      ctx?.index().db.prepare("delete from failed").run();
      await unsettled([], "change undo", { id: moved.change });
      expect(read(from)).toContain("Book the ferry");
      expect(read(to)).toBe("Plans.\n");
    },
  );
});

describe("a saved answer's cite follows its source by the same name rules it was written with (Codex, 14 December 2026)", () => {
  const answer = (cite: string) =>
    `---\nkind: answer\ncites_version: 2\ncites:\n  - "[[${cite}]]"\n---\n\nFerry words.\n`;

  it("a note named as a PDF keeps its .md when it moves, so its answer stays public", async () => {
    put("Papers/Fern.pdf.md", "Fern words.\n");
    put("Answers/Ferns.md", answer("Papers/Fern.pdf.md"));
    await run("note move", { note: "Papers/Fern.pdf.md", folder: "Shelf" });
    expect(read("Answers/Ferns.md")).toContain("[[Shelf/Fern.pdf.md]]");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "cli" });
    expect(ctx.index().privacyOf("Answers/Ferns.md")).toBe("public");
  });

  it("a picture renamed as a note leaves the cite as written, so the answer made from it stays here", async () => {
    put("Plate.svg", "<svg/>");
    put("Reading.md", "[[Plate.svg]]\n");
    put("Answers/Plates.md", answer("Plate.svg"));
    await run("note rename", { note: "Plate.svg", name: "Plate.md" });
    expect(has("Plate.md")).toBe(true);
    expect(read("Answers/Plates.md")).toContain("[[Plate.svg]]");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "cli" });
    expect(ctx.index().privacyOf("Answers/Plates.md")).not.toBe("public");
  });
});
