// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// An outside app's own note in `Agents/` (note add) never counts as a file's referring note: the
// security review, area 3, finding 1, and Codex's review of its fix (26 November 2026). These are
// the places beyond search and `note files` (boundary-pdf.test.ts): the folder named in another
// case, the Files list and a folder's marks, a pin's side, a move's privacy question, and an index
// made under the old rule.
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { judgeMoves, planFolder } from "../files/folder.ts";
import { freshlyPublic } from "../files/pin-writes.ts";
import { pinSide } from "../files/pins.ts";
import { type FilesList, listFolder } from "../files/tree.ts";
import { PUBLIC_PDFS, SCHEMA_VERSION, SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));

let dir: string;
let root: string;
const NOW = Date.UTC(2026, 10, 26, 22, 0);
const stores: SearchIndex[] = [];
let ctx: Context | undefined;

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const open = () => {
  const index = new SearchIndex(new Vault(root), join(dir, "cache"));
  stores.push(index);
  index.sync();
  return index;
};
const publicPdfs = (index: SearchIndex) =>
  (index.db.prepare(PUBLIC_PDFS).all() as { path: string }[]).map((r) => r.path);
const fileNames = (l: FilesList) => l.rows.flatMap((r) => (r.kind === "file" ? [r.name] : []));
const papers = (index: SearchIndex, who: "full" | "public") =>
  fileNames(
    listFolder(index, new Vault(root), who, NOW, {
      folder: "Papers",
      sort: "name",
      limit: 100,
      files: true,
    }),
  );
const marks = (index: SearchIndex) =>
  index.db.prepare("select pub_files, free_files from folders where path = 'Papers'").get();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-agents-referrer-"));
  root = join(dir, "vault");
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  // Papers/Med.pdf is private only because its one note of the user's is.
  put("Health.md", "# Health\n\nThe results. #secret\n\n![[Papers/Med.pdf]]\n");
  put("Papers/Med.pdf", "%PDF-1.4\n");
  put("Papers/Open.pdf", "%PDF-1.4\n");
  put("Reading.md", "# Reading\n\n![[Papers/Open.pdf]]\n");
  // An app's own note, as note add writes it, links the private PDF by its name.
  put("Agents/Linker/Probe.md", "![[Papers/Med.pdf]]\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  for (const s of stores.splice(0)) if (s.db.open) s.close();
  rmSync(dir, { recursive: true, force: true });
});

test("an app's note does not show its linked private PDF in a reader's Files list, nor mark its folder; the user still sees it", () => {
  const index = open();
  expect(publicPdfs(index)).not.toContain("Papers/Med.pdf");
  expect(papers(index, "public")).toEqual(["Open.pdf"]);
  expect(papers(index, "full").sort()).toEqual(["Med.pdf", "Open.pdf"]);
  // Open.pdf alone holds the folder's mark; with it gone, nothing does.
  rmSync(join(root, "Reading.md"));
  rmSync(join(root, "Papers/Open.pdf"));
  index.sync();
  expect(marks(index)).toEqual({ pub_files: 0, free_files: 0 });
  expect(papers(index, "public")).toEqual([]);
});

test("a picture is judged the same way as a PDF", () => {
  put("Diary.md", "# Diary\n\nA hard day. #secret\n\n![[Photos/Scan.png]]\n");
  put("Photos/Scan.png", "PNG");
  put("Agents/Linker/Look.md", "![[Photos/Scan.png]]\n");
  const index = open();
  expect(publicPdfs(index)).not.toContain("Photos/Scan.png");
  expect(publicPdfs(index)).toContain("Papers/Open.pdf");
});

test("the folder renamed in another case still holds app notes", () => {
  renameSync(join(root, "Agents"), join(root, "agents-tmp"));
  renameSync(join(root, "agents-tmp"), join(root, "agents"));
  const index = open();
  expect(index.db.prepare("select path from notes where path like 'agents/%'").all()).toEqual([
    { path: "agents/Linker/Probe.md" },
  ]);
  expect(publicPdfs(index)).not.toContain("Papers/Med.pdf");
  expect(papers(index, "public")).toEqual(["Open.pdf"]);
});

test("a pin on the private PDF stays a private pin though an app links it", () => {
  const index = open();
  const view = { index, vault: new Vault(root), policy: { tags: ["secret"], revision: "now" } };
  expect(pinSide(view, "Papers/Med.pdf")).toBe("private");
  // Nor does a note about to be saved in `Agents/` make it public.
  const texts = new Map([["Agents/Linker/Other.md", "![[Papers/Med.pdf]]\n"]]);
  expect(pinSide({ ...view, texts }, "Papers/Med.pdf")).toBe("private");
});

test("a pin follows an app note that a move takes out of Agents/", () => {
  // The app's public note links the PDF beside Health.md, which is private: in Agents/ it says
  // nothing, so the pin is private; moved to Notes/, it is a public referrer like any note.
  const index = open();
  const view = { index, vault: new Vault(root), policy: { tags: ["secret"], revision: "now" } };
  expect(pinSide(view, "Papers/Med.pdf")).toBe("private");
  const remap = (p: string) => p.replace(/^Agents\/Linker\//, "Notes/Linker/");
  expect(pinSide({ ...view, remap }, "Papers/Med.pdf")).toBe("public");
});

test("a private app note still keeps the file it links private (Claude review, round 3)", () => {
  // The app's note, marked private, is the PDF's one referrer; Health.md no longer links it.
  put("Health.md", "# Health\n\nThe results. #secret\n");
  put("Agents/Linker/Probe.md", "Mine. #secret\n\n![[Papers/Med.pdf]]\n");
  const index = open();
  expect(index.attachmentPrivacy("Papers/Med.pdf")).toBe("private");
  expect(publicPdfs(index)).not.toContain("Papers/Med.pdf");
  expect(papers(index, "public")).toEqual(["Open.pdf"]);
  const view = { index, vault: new Vault(root), policy: { tags: ["secret"], revision: "now" } };
  expect(pinSide(view, "Papers/Med.pdf")).toBe("private");
  // Rewritten before saving, the app's note still keeps it private.
  const texts = new Map([["Agents/Linker/Probe.md", "Still mine. #secret ![[Papers/Med.pdf]]\n"]]);
  expect(pinSide({ ...view, texts }, "Papers/Med.pdf")).toBe("private");
  // A public app note alone is no referrer: the file is as free as one nothing links.
  put("Agents/Linker/Probe.md", "![[Papers/Med.pdf]]\n");
  index.sync();
  expect(index.attachmentPrivacy("Papers/Med.pdf")).toBe("public");
});

test("the fresh check behind a pin and note files never takes an app note as a public referrer", () => {
  // Health.md is the PDF's one note of the user's, public when the index read it; the user then marks it
  // private, and the index has not caught up. The app's note still links the PDF.
  put("Health.md", "# Health\n\nThe results.\n\n![[Papers/Med.pdf]]\n");
  const index = open();
  expect(index.attachmentPrivacy("Papers/Med.pdf")).toBe("public");
  put("Health.md", "# Health\n\nThe results. #secret\n\n![[Papers/Med.pdf]]\n");
  expect(freshlyPublic(index, new Vault(root), "Papers/Med.pdf")).toBe(false);
});

test("moving the app's note out of Agents/ makes the PDF public, so the move asks first", async () => {
  ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), now: NOW });
  const command = COMMANDS.find((c) => c.name === "note move");
  if (!command) throw new Error("no note move");
  const asked = await command
    .run(ctx, command.input.parse({ note: "Agents/Linker/Probe.md", folder: "Notes" }))
    .then(
      () => undefined,
      (e: any) => e,
    );
  expect(asked?.code).toBe("privacy_change");
});

test("an index made under the old rule is worked out again when opened: answers and folder marks", () => {
  put(
    "Answers/Q.md",
    '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Papers/Med.pdf]]"\n---\n\nWhat the results say.\n',
  );
  rmSync(join(root, "Reading.md"));
  rmSync(join(root, "Papers/Open.pdf"));
  const index = open();
  const answer = () =>
    index.db.prepare("select private from notes where path = 'Answers/Q.md'").get() as any;
  expect(answer().private).not.toBe(0);
  // As schema 30 left them: the answer and the folder judged public by the app's link.
  index.db.exec(`update notes set private = 0 where path = 'Answers/Q.md';
    update folders set pub_files = 1 where path in ('', 'Papers');
    update meta set v = '30' where k = 'schema';`);
  index.close();
  const again = new SearchIndex(new Vault(root), join(dir, "cache"));
  stores.push(again);
  expect((again.db.prepare("select v from meta where k = 'schema'").get() as { v: string }).v).toBe(
    SCHEMA_VERSION,
  );
  // Unknown until the next sync reads it again, never public meanwhile.
  expect(again.db.prepare("select 1 x from failed where path = 'Answers/Q.md'").get()).toEqual({
    x: 1,
  });
  expect(marks(again)).toEqual({ pub_files: 0, free_files: 0 });
  again.sync();
  expect(
    (again.db.prepare("select private from notes where path = 'Answers/Q.md'").get() as any)
      .private,
  ).not.toBe(0);
});

// c-agents-moves part 1 (Codex's merge review of a-folder-fast, findings 1 and 2, 6 December 2026).
const judge = (index: SearchIndex, moves: Array<{ from: string; to: string }>) =>
  judgeMoves(
    {
      index,
      writer: new VaultWriter(new Vault(root), join(dir, "cache")),
      policy: { tags: ["secret"], revision: "now" },
      texts: new Map(
        moves.filter((m) => m.from.endsWith(".md")).map((m) => [m.from, readText(m.from)]),
      ),
    },
    moves,
  );
const readText = (path: string) => readFileSync(join(root, path), "utf8");

test("an app note the index holds or failed keeps the PDF from public, so moving another app note out asks", () => {
  // Health.md no longer links the PDF; two apps' notes do. One is held by a change in flight
  // (or failed to index): the index counts it as unknown, so readers never get the PDF.
  put("Health.md", "# Health\n\nThe results. #secret\n");
  put("Agents/Other/Held.md", "![[Papers/Med.pdf]]\n");
  for (const table of ["held", "failed"]) {
    const index = open();
    index.db.prepare(`insert into ${table} values (?)`).run("Agents/Other/Held.md");
    expect(index.attachmentPrivacy("Papers/Med.pdf")).not.toBe("public");
    // Probe.md taken out of Agents/ is a public referrer like any note: the PDF would be public.
    const judged = judge(index, [{ from: "Agents/Linker/Probe.md", to: "Notes/Probe.md" }]);
    expect(judged.becomesPublic).toContain("Papers/Med.pdf");
    index.close();
    rmSync(join(dir, "cache"), { recursive: true, force: true });
  }
});

test("a PDF only app notes link is not public to a move while the index is incomplete", () => {
  put("Health.md", "# Health\n\nThe results. #secret\n");
  const index = open();
  expect(index.attachmentPrivacy("Papers/Med.pdf")).toBe("public");
  index.db.prepare("insert into failed values (?)").run("Elsewhere.md");
  expect(index.attachmentPrivacy("Papers/Med.pdf")).toBe("unknown");
  const judged = judge(index, [{ from: "Agents/Linker/Probe.md", to: "Notes/Probe.md" }]);
  expect(judged.becomesPublic).toContain("Papers/Med.pdf");
});

test("a private app note about to show a picture only by an HTML image keeps its pin private", () => {
  put("Papers/p.png", "png");
  put("Agents/Linker/Pic.md", "Mine. #secret\n\n![[Papers/p.png]]\n");
  const index = open();
  expect(index.attachmentPrivacy("Papers/p.png")).toBe("private");
  const view = { index, vault: new Vault(root), policy: { tags: ["secret"], revision: "now" } };
  expect(pinSide(view, "Papers/p.png")).toBe("private");
  const texts = new Map([
    ["Agents/Linker/Pic.md", 'Mine. #secret\n\n<img src="../../Papers/p.png">\n'],
  ]);
  expect(pinSide({ ...view, texts }, "Papers/p.png")).toBe("private");
});

test("a public saved answer showing a picture never makes its pin public, as the index judges it", () => {
  put("Papers/p.png", "png");
  put("Health.md", "# Health\n\nThe results. #secret\n\n![[Papers/p.png]]\n");
  const answer =
    "---\nkind: answer\ncites_version: 2\ncites: []\n---\n\nThe scan.\n\n![[Papers/p.png]]\n";
  put("Answers/Q.md", answer);
  const index = open();
  expect(index.attachmentPrivacy("Papers/p.png")).toBe("private");
  const view = { index, vault: new Vault(root), policy: { tags: ["secret"], revision: "now" } };
  expect(pinSide(view, "Papers/p.png")).toBe("private");
  const texts = new Map([["Answers/R.md", answer]]);
  expect(pinSide({ ...view, texts }, "Papers/p.png")).toBe("private");
});

test("an answer about to be saved reaches nothing, as the index counts no answer's links (Codex, 7 December 2026, finding 14)", () => {
  // Only the answer shows the picture: to the index nothing does, so the picture is public, and
  // the pin's side agrees. Counting the answer would hold it private by a note the index ignores.
  put("Papers/p.png", "png");
  const index = open();
  expect(index.attachmentPrivacy("Papers/p.png")).toBe("public");
  const view = { index, vault: new Vault(root), policy: { tags: ["secret"], revision: "now" } };
  const answer =
    "---\nkind: answer\ncites_version: 2\ncites: []\n---\n\nThe scan.\n\n![[Papers/p.png]]\n";
  expect(pinSide({ ...view, texts: new Map([["Answers/R.md", answer]]) }, "Papers/p.png")).toBe(
    "public",
  );
});

test("an app note whose HTML image stops reaching a picture once moved out of Agents/ does not make its pin public", () => {
  put("Papers/p.png", "png");
  put("Health.md", "# Health\n\nThe results. #secret\n\n![[Papers/p.png]]\n");
  put("Agents/Linker/Html.md", '<img src="../../Papers/p.png">\n');
  const index = open();
  expect(index.attachmentPrivacy("Papers/p.png")).toBe("private");
  const view = { index, vault: new Vault(root), policy: { tags: ["secret"], revision: "now" } };
  expect(pinSide(view, "Papers/p.png")).toBe("private");
  // From Notes/ the same relative image reaches nothing: the note no longer shows the picture.
  const remap = (p: string) => p.replace(/^Agents\/Linker\//, "Notes/");
  expect(pinSide({ ...view, remap }, "Papers/p.png")).toBe("private");
});

const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no ${name}`);
  return c;
};
const asked = (name: string, input: Record<string, unknown>) => {
  ctx?.close();
  ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), now: NOW });
  const c = command(name);
  return c.run(ctx, c.input.parse(input)).then(
    () => undefined,
    (e: any) => e,
  );
};

test("trashing a folder that holds a PDF's only private referrer, an app's note, asks first (finding 5)", async () => {
  // Health.md no longer links the PDF; the app's private note is its one private referrer, and
  // another app's public note still links it, which says nothing.
  put("Health.md", "# Health\n\nThe results. #secret\n");
  put("Agents/Linker/Probe.md", "Mine. #secret\n\n![[Papers/Med.pdf]]\n");
  put("Agents/Other/Loud.md", "![[Papers/Med.pdf]]\n");
  const folder = await asked("folder trash", { folder: "Agents/Linker" });
  expect(folder?.code).toBe("privacy_change");
  expect(String(folder?.message)).toMatch(/in the trash/);
  const group = await asked("files move", { from: ["Agents/Linker/Probe.md"], trash: true });
  expect(group?.code).toBe("privacy_change");
});

test("trashing a folder of an ordinary private note that alone kept a picture private asks first", async () => {
  put("Papers/p.png", "png");
  put("Diary/Day.md", "Today. #secret\n\n![[Papers/p.png]]\n");
  put("Album.md", "# Album\n");
  expect((await asked("folder trash", { folder: "Diary" }))?.code).toBe("privacy_change");
  // A public note still showing it: nothing changes for readers, so nothing is asked.
  put("Album.md", "# Album\n\n![[Papers/p.png]]\n");
  expect((await asked("folder trash", { folder: "Diary" }))?.code).toBeUndefined();
});

test("a public note put back into Agents/ raises no question about a private PDF it links (finding 7)", () => {
  const index = open();
  expect(index.attachmentPrivacy("Papers/Med.pdf")).toBe("private");
  const restored = [{ to: "Agents/Other/Back.md", text: "![[Papers/Med.pdf]]\n" }];
  const o = {
    index,
    writer: new VaultWriter(new Vault(root), join(dir, "cache")),
    policy: { tags: ["secret"], revision: "now" },
    texts: new Map<string, string>(),
  };
  expect(judgeMoves(o, [], restored).becomesPublic).toEqual([]);
  // The same note put back outside Agents/ does show it, so that still asks.
  expect(judgeMoves(o, [], [{ ...restored[0], to: "Notes/Back.md" }]).becomesPublic).toEqual([
    "Papers/Med.pdf",
  ]);
});

// Codex's review of c-agents-moves, round 1 (7 December 2026).
const writerOf = () => new VaultWriter(new Vault(root), join(dir, "cache"));
const plan = (index: SearchIndex, kind: "trash" | "move", from: string, to: string | null) =>
  planFolder(
    { index, writer: writerOf(), vault: new Vault(root), now: NOW, author: "test" },
    kind,
    from,
    to,
  );
const leaving = (index: SearchIndex, gone: string[]) =>
  judgeMoves(
    {
      index,
      writer: writerOf(),
      policy: { tags: ["secret"], revision: "now" },
      texts: new Map(gone.filter((p) => p.endsWith(".md")).map((p) => [p, readText(p)])),
      gone: new Set(gone),
    },
    [],
  );

test("trashing a file whose name a surviving public link then finds in another folder asks first (finding 1)", async () => {
  put("A/scan.pdf", "%PDF-1.4 a\n");
  put("Z/B/scan.pdf", "%PDF-1.4 b\n");
  put("Pub.md", "# Pub\n\n![[scan.pdf]]\n");
  put("Secret.md", "Mine. #secret\n\n![[Z/B/scan.pdf]]\n");
  const index = open();
  const dest = index.db
    .prepare("select l.dest from links l join notes n on n.id = l.src where n.path = 'Pub.md'")
    .get() as { dest: string };
  expect(dest.dest).toBe("A/scan.pdf");
  expect(index.attachmentPrivacy("Z/B/scan.pdf")).toBe("private");
  expect(leaving(index, ["A/scan.pdf"]).becomesPublic).toEqual(["Z/B/scan.pdf"]);
  expect((await asked("files move", { from: ["A/scan.pdf"], trash: true }))?.code).toBe(
    "privacy_change",
  );
});

test("trashing a file's only private referrer asks though an unrelated note failed to index (finding 2)", () => {
  const index = open();
  expect(index.attachmentPrivacy("Papers/Med.pdf")).toBe("private");
  index.db.prepare("insert into failed values (?)").run("Elsewhere.md");
  expect(leaving(index, ["Health.md"]).becomesPublic).toEqual(["Papers/Med.pdf"]);
});

test("any note the index holds or failed keeps a file from public, before and after the change (finding 3)", () => {
  put("Health.md", "# Health\n\nThe results. #secret\n");
  put("Notes/Held.md", "![[Papers/Med.pdf]]\n");
  for (const table of ["held", "failed"]) {
    const index = open();
    index.db.prepare(`insert into ${table} values (?)`).run("Notes/Held.md");
    expect(index.attachmentPrivacy("Papers/Med.pdf")).not.toBe("public");
    // An ordinary held note, public by its words: still unknown to the index, so moving the app's
    // note out of Agents/ makes the PDF public and asks.
    const judged = judge(index, [{ from: "Agents/Linker/Probe.md", to: "Notes/Probe.md" }]);
    expect(judged.becomesPublic).toContain("Papers/Med.pdf");
    index.close();
    rmSync(join(dir, "cache"), { recursive: true, force: true });
  }
  // The other way: a private referrer trashed while a held app note survives: the index still
  // withholds the PDF, so nothing is asked.
  put("Health.md", "# Health\n\nThe results. #secret\n\n![[Papers/Med.pdf]]\n");
  rmSync(join(root, "Notes/Held.md"));
  put("Agents/Other/Held.md", "![[Papers/Med.pdf]]\n");
  for (const table of ["held", "failed"]) {
    const index = open();
    index.db.prepare(`insert into ${table} values (?)`).run("Agents/Other/Held.md");
    expect(leaving(index, ["Health.md"]).becomesPublic).toEqual([]);
    index.close();
    rmSync(join(dir, "cache"), { recursive: true, force: true });
  }
});

test("a private note that reaches a pinned picture only from where a move takes it keeps the pin private (finding 4)", async () => {
  put("Papers/p.png", "png");
  put("Drafts/One.md", 'One. #secret\n\n<img src="../Papers/p.png">\n');
  put("Drafts/Two.md", 'Two. #secret\n\n<img src="../../Papers/p.png">\n');
  put("Private/pins.yaml", "pins:\n  - Papers/p.png\n");
  const index = open();
  expect(index.attachmentPrivacy("Papers/p.png")).toBe("private");
  index.close();
  expect((await asked("folder move", { folder: "Drafts", to: "Archive" }))?.code).toBeUndefined();
  expect(readText("pompom.yaml")).not.toContain("p.png");
  expect(readText("Private/pins.yaml")).toContain("Papers/p.png");
});

test("a trash plan binds the bytes of each file it makes public (finding 5)", () => {
  put("Diary/Day.md", "Today. #secret\n\n![[Papers/Med.pdf]]\n");
  put("Health.md", "# Health\n\nThe results. #secret\n");
  const index = open();
  const first = plan(index, "trash", "Diary", null);
  expect(first.becomesPublic).toEqual(["Papers/Med.pdf"]);
  put("Papers/Med.pdf", "%PDF-1.4 replaced\n");
  expect(plan(index, "trash", "Diary", null).token).not.toBe(first.token);
});

test("a trash plan guards the outside notes that keep a file private (finding 6)", () => {
  put("Diary/Day.md", "Today. #secret\n\n![[Papers/Med.pdf]]\n");
  const index = open();
  const p = plan(index, "trash", "Diary", null);
  expect(p.becomesPublic).toEqual([]);
  expect((p.deps ?? []).map(([path]) => path)).toContain("Health.md");
});

test("trashing the only public note showing a pinned picture moves its pin to the private side (finding 7)", () => {
  put("Papers/p.png", "png");
  put("Album/Pub.md", "# Pub\n\n![[Papers/p.png]]\n");
  put("Health.md", "# Health\n\nThe results. #secret\n\n![[Papers/p.png]]\n");
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\npins:\n  - Papers/p.png\n");
  const index = open();
  expect(index.attachmentPrivacy("Papers/p.png")).toBe("public");
  const p = plan(index, "trash", "Album", null);
  expect(p.becomesPrivate).toEqual(["Papers/p.png"]);
  const written = (path: string) =>
    p.ops.flatMap((op) =>
      op.op !== "move" && op.path === path && "content" in op ? [op.content] : [],
    );
  expect(written("pompom.yaml").join("")).not.toContain("p.png");
  expect(written("Private/pins.yaml").join("")).toContain("Papers/p.png");
});

// Codex's recheck of c-agents-moves, round 2 (7 December 2026).
const destOf = (index: SearchIndex, note: string) =>
  (
    index.db
      .prepare("select l.dest from links l join notes n on n.id = l.src where n.path = ?")
      .get(note) as { dest: string }
  ).dest;

test("a surviving link by whole path to a trashed file reaches nothing after, so a namesake left with no referrer asks (round 2, finding 1)", () => {
  put("A/scan.pdf", "%PDF-1.4 a\n");
  put("Z/B/scan.pdf", "%PDF-1.4 b\n");
  put("Keep.md", "Mine. #secret\n\n![[A/scan.pdf]]\n");
  put("Secret.md", "Mine. #secret\n\n![[Z/B/scan.pdf]]\n");
  const index = open();
  expect(leaving(index, ["A/scan.pdf", "Secret.md"]).becomesPublic).toEqual(["Z/B/scan.pdf"]);
});

test("a link by name to a trashed note finds a picture of the same name after (round 2, finding 1)", () => {
  put("A/scan.pdf.md", "# Scan\n");
  put("A/Pub.md", "# Pub\n\n![[scan.pdf]]\n");
  put("Z/B/scan.pdf", "%PDF-1.4 b\n");
  put("Secret.md", "Mine. #secret\n\n![[Z/B/scan.pdf]]\n");
  const index = open();
  expect(destOf(index, "A/Pub.md")).toBe("A/scan.pdf.md");
  expect(index.attachmentPrivacy("Z/B/scan.pdf")).toBe("private");
  expect(leaving(index, ["A/scan.pdf.md"]).becomesPublic).toEqual(["Z/B/scan.pdf"]);
});

test("a moving note that newly reaches a pinned picture is judged by the words that reach it, not the index's older tags (round 2, finding 4)", () => {
  put("Papers/p.png", "png");
  put("Drafts/One.md", 'One. #secret\n\n<img src="../Papers/p.png">\n');
  put("Drafts/Two.md", 'Two.\n\n<img src="../../Papers/p.png">\n');
  const index = open();
  const view = { index, vault: new Vault(root), policy: { tags: ["secret"], revision: "now" } };
  const remap = (p: string) => p.replace(/^Drafts\//, "Archive/Drafts/");
  // Two gained #secret since the index read it.
  const moving = new Map([["Drafts/Two.md", 'Two. #secret\n\n<img src="../../Papers/p.png">\n']]);
  expect(pinSide({ ...view, remap, moving }, "Papers/p.png")).toBe("private");
});

test("a trash plan guards the files it makes public and the held notes it judged from (round 2, findings 5 and 6)", () => {
  put("Diary/Day.md", "Today. #secret\n\n![[Papers/Med.pdf]]\n");
  put("Health.md", "# Health\n\nThe results. #secret\n");
  let index = open();
  expect((plan(index, "trash", "Diary", null).deps ?? []).map(([path]) => path)).toContain(
    "Papers/Med.pdf",
  );
  index.close();
  rmSync(join(dir, "cache"), { recursive: true, force: true });
  put("Health.md", "# Health\n\nThe results. #secret\n\n![[Papers/Med.pdf]]\n");
  index = open();
  index.db.prepare("insert into held values (?)").run("Health.md");
  expect((plan(index, "trash", "Diary", null).deps ?? []).map(([path]) => path)).toContain(
    "Health.md",
  );
});

test("a pinned picture a surviving private note finds by name once its namesake is trashed keeps its private pin (round 2, finding 7)", () => {
  put("T/scan.pdf", "%PDF-1.4 t\n");
  put("T/Secret.md", "Mine. #secret\n\n![[Z/B/scan.pdf]]\n");
  put("Z/B/scan.pdf", "%PDF-1.4 b\n");
  put("Keep.md", "Mine. #secret\n\n![[scan.pdf]]\n");
  put("Private/pins.yaml", "pins:\n  - Z/B/scan.pdf\n");
  const index = open();
  expect(destOf(index, "Keep.md")).toBe("T/scan.pdf");
  const p = plan(index, "trash", "T", null);
  expect(p.becomesPublic).toEqual([]);
  const written = (path: string) =>
    p.ops.flatMap((op) =>
      op.op !== "move" && op.path === path && "content" in op ? [op.content] : [],
    );
  expect(written("pompom.yaml").join("")).not.toContain("scan.pdf");
});
