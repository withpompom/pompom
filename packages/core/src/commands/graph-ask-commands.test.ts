// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// The Graph's questions as commands: the filter box and its chips (tags, folders, English and
// Chinese periods, private, ways by name, words, chips taken back as words), the ways in, the
// sentences, why two notes connect, times read from history (an edit, Pompom's own upkeep, a
// rename, history rewritten), and every outside route answering from its own scoped graph.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runForClient } from "../privacy/egress.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;
const DAY = 86_400_000;
// Sunday 1 November 2026, 09:00 UTC.
const NOW = Date.UTC(2026, 10, 1, 9, 0);

/** Write a note, dated `age` days before NOW unless told otherwise. */
const put = (path: string, text: string, age = 400) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
  const at = new Date(NOW - age * DAY);
  utimesSync(join(vault, path), at, at);
};
const note = (
  title: string,
  o: { tags?: string[]; links?: string[]; props?: string; body?: string } = {},
) =>
  `---\n${o.tags ? `tags: [${o.tags.join(", ")}]\n` : ""}${o.props ?? ""}---\n\n# ${title}\n\n## Notes\n\n${o.body ?? ""}${(o.links ?? []).map((l) => `See [[${l}]].`).join(" ")}\n`;

async function run(name: string, input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input));
}

/** The command as the terminal without the Private grant, or an outside client, gets it. */
async function outside(name: string, input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await runForClient(command as never, ctx, command.input.parse(input))).output;
}

const titles = (r: { notes: { title: string }[] }) => r.notes.map((n) => n.title).sort();
const ten = (prefix: string) => Array.from({ length: 10 }, (_, i) => `${prefix} ${i + 1}`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-graph-ask-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  // Two topics of ten notes each that link only among themselves.
  const film = ten("Film");
  for (const t of film)
    put(`Cameras/${t}.md`, note(t, { tags: ["film"], links: film.filter((x) => x !== t) }));
  const brew = ten("Brew");
  for (const t of brew)
    put(`Coffee/${t}.md`, note(t, { tags: ["coffee"], links: brew.filter((x) => x !== t) }));
  // A private note that is all that joins them.
  put("Private/Bridge plan.md", note("Bridge plan", { links: ["Film 1", "Brew 1"] }));
  // Notes standing alone, a daily note standing alone, and a quiet folder dated by its properties.
  put("Lone thought.md", note("Lone thought", { body: "A gripper idea. " }), 3);
  put("Another lone.md", note("Another lone", { props: "created: 2026-10-20\n" }), 2);
  put("Daily/2026-10-30.md", note("2026-10-30"), 1);
  for (const t of ["Old 1", "Old 2", "Old 3"])
    put(
      `Archive/${t}.md`,
      note(t, { props: "modified: 2024-01-05\ncreated: 2023-06-01\n", links: ["Old 1"] }),
      2,
    );
  // A new note with a nested tag, made last week.
  put(
    "Cameras/Lens notes.md",
    note("Lens notes", { tags: ["film/lens"], links: ["Film 1"], body: "机器人和镜头。 " }),
    5,
  );
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("graph filter", () => {
  it("lights notes by tag, nested tags included, and by folder", async () => {
    const r = await run("graph filter", { text: "#film" });
    expect(r.chips).toEqual([{ kind: "tag", text: "#film", label: "tagged #film" }]);
    expect(r.total).toBe(11);
    expect(titles(r)).toContain("Lens notes");
    const f = await run("graph filter", { text: "archive" });
    expect(f.chips[0]).toMatchObject({ kind: "folder", label: "in Archive" });
    expect(titles(f)).toEqual(["Old 1", "Old 2", "Old 3"]);
    expect(f.sentence).toBe("3 notes: in Archive.");
  });

  it("reads periods in English and Chinese, made or changed in them", async () => {
    const r = await run("graph filter", { text: "#film this week" });
    expect(r.chips.map((c: any) => c.kind)).toEqual(["tag", "date"]);
    expect(r.chips[1].label).toBe("made or changed this week");
    expect(titles(r)).toEqual(["Lens notes"]);
    const cn = await run("graph filter", { text: "十月以来" });
    expect(cn.chips[0]).toMatchObject({
      kind: "date",
      label: "made or changed since 1 October 2026",
    });
    expect(titles(cn)).toEqual(["2026-10-30", "Another lone", "Lens notes", "Lone thought"]);
    // The archive was last changed, by its own properties, long ago; its files are new.
    const old = await run("graph filter", { text: "before 2025" });
    expect(titles(old)).toEqual(["Old 1", "Old 2", "Old 3"]);
  });

  it("keeps the words beside a period, and never reads one inside a tag, a path or quotes", async () => {
    const cn = await run("graph filter", { text: "本周机器人" });
    expect(cn.chips.map((c: any) => c.kind)).toEqual(["date"]);
    expect(cn.words).toBe("机器人");
    expect(titles(cn)).toEqual(["Lens notes"]);
    put("Projects/2025/Plan.md", note("Plan", { tags: ["2025"] }));
    const tag = await run("graph filter", { text: "#2025" });
    expect(tag.chips).toEqual([{ kind: "tag", text: "#2025", label: "tagged #2025" }]);
    const folder = await run("graph filter", { text: "Projects/2025" });
    expect(folder.chips).toEqual([
      { kind: "folder", text: "Projects/2025", label: "in Projects/2025" },
    ]);
    const quoted = await run("graph filter", { text: '"gripper since March"' });
    expect(quoted.chips).toEqual([]);
    expect(quoted.words).toBe('"gripper since March"');
  });

  it("keeps unknown tags and other words as words, searched as Search does", async () => {
    const r = await run("graph filter", { text: "#nope gripper" });
    expect(r.chips).toEqual([]);
    expect(r.words).toBe("#nope gripper");
    const w = await run("graph filter", { text: "gripper" });
    expect(titles(w)).toEqual(["Lone thought"]);
    const cn = await run("graph filter", { text: "镜头" });
    expect(titles(cn)).toEqual(["Lens notes"]);
  });

  it("reads folder: as that folder exactly, a quoted path with spaces included", async () => {
    put("Projects/My robots/Arm.md", note("Arm"));
    put("Projects/Archive/Kept.md", note("Kept"));
    const f = await run("graph filter", { text: "folder:Projects/Archive" });
    expect(f.chips).toEqual([
      { kind: "folder", text: "folder:Projects/Archive", label: "in Projects/Archive" },
    ]);
    // The top-level Archive is not lit by Projects/Archive.
    expect(titles(f)).toEqual(["Kept"]);
    const spaced = await run("graph filter", { text: 'folder:"Projects/My robots"' });
    expect(spaced.chips).toEqual([
      { kind: "folder", text: 'folder:"Projects/My robots"', label: "in Projects/My robots" },
    ]);
    expect(titles(spaced)).toEqual(["Arm"]);
    // A folder with no notes still reads as that folder, and says so; a quote in a name is \".
    // Only that folder: another folder of the same last name is not it (Codex).
    put("Projects/Odd/Lone.md", note("Lone"));
    const odd = await run("graph filter", { text: "folder:Odd" });
    expect(odd.sentence).toBe("No notes in this folder: Odd.");
    const none = await run("graph filter", { text: "folder:Nowhere" });
    expect(none.chips).toEqual([{ kind: "folder", text: "folder:Nowhere", label: "in Nowhere" }]);
    expect(none.total).toBe(0);
    expect(none.sentence).toBe("No notes in this folder: Nowhere.");
    // Windows forbids double quotes in filenames; keep the quoted-folder query active there.
    const folder = process.platform === "win32" ? "Projects/Say 'hi'" : 'Projects/Say "hi"';
    put(`${folder}/Wave.md`, note("Wave"));
    const text = `folder:${JSON.stringify(folder)}`;
    const quoted = await run("graph filter", { text });
    expect(quoted.chips).toEqual([{ kind: "folder", text, label: `in ${folder}` }]);
    expect(titles(quoted)).toEqual(["Wave"]);
  });

  it("takes a chip back as words when asked", async () => {
    const r = await run("graph filter", { text: "Archive", asWords: ["Archive"] });
    expect(r.chips).toEqual([]);
    expect(r.words).toBe("Archive");
  });

  it("reads private and not private, and a way in by name", async () => {
    const p = await run("graph filter", { text: "private" });
    expect(titles(p)).toEqual(["Bridge plan"]);
    expect(p.notes[0].private).toBe(true);
    const np = await run("graph filter", { text: "#film not private" });
    expect(np.chips.map((c: any) => c.label)).toEqual(
      ["not private", "tagged #film"].sort().reverse(),
    );
    const alone = await run("graph filter", { text: "standing alone" });
    expect(alone.chips).toEqual([
      { kind: "way", text: "standing alone", label: "Notes with no links" },
    ]);
    expect(titles(alone)).toEqual(["Another lone", "Lone thought"]);
    // Its name since 5 November 2026, and the old one, both find it.
    const none = await run("graph filter", { text: "notes with no links" });
    expect(none.chips).toEqual([
      { kind: "way", text: "notes with no links", label: "Notes with no links" },
    ]);
    expect(titles(none)).toEqual(["Another lone", "Lone thought"]);
  });

  it("knows a nested tag's parent as a tag", async () => {
    put("Cameras/Bodies.md", note("Bodies", { tags: ["gear/bodies"] }));
    const r = await run("graph filter", { text: "#gear" });
    expect(r.chips[0]).toMatchObject({ kind: "tag", label: "tagged #gear" });
    expect(titles(r)).toEqual(["Bodies"]);
  });

  it("never dates a copied-in note after its own modified property", async () => {
    put("Archive/Older.md", note("Older", { props: "modified: 2020-01-01\n" }), 1);
    const r = await run("graph filter", { text: "this week" });
    expect(titles(r)).not.toContain("Older");
    const quiet = (await run("graph ways", { way: "quiet" })).ways[0];
    expect(quiet.notes.map((n: any) => n.title)).toContain("Older");
  });

  it("says how to start when the box is empty", async () => {
    const r = await run("graph filter", { text: "" });
    expect(r.total).toBe(0);
    expect(r.sentence).toMatch(/^Type a tag/);
  });

  it("outside Pompom, reads history's times as kept and writes nothing", async () => {
    await outside("graph filter", { text: "this week" });
    expect(existsSync(join(dir, "cache", "graph-history.sqlite"))).toBe(false);
  });

  it("outside Pompom, recognises only what the scope may see", async () => {
    // "private" is the word for private notes; a folder is named with its slash.
    expect((await run("graph filter", { text: "Private/" })).chips[0]).toMatchObject({
      kind: "folder",
      label: "in Private",
    });
    const folder = await outside("graph filter", { text: "Private/" });
    expect(folder.chips).toEqual([]);
    expect(folder.total).toBe(0);
    // folder: answers a folder of private notes exactly as one that is not there.
    const named = await outside("graph filter", { text: "folder:Private" });
    const nowhere = await outside("graph filter", { text: "folder:Privata" });
    expect(named.total).toBe(0);
    expect(named.sentence).toBe("No notes in this folder: Private.");
    expect(nowhere.sentence).toBe("No notes in this folder: Privata.");
    expect(named.chips[0].label).toBe("in Private");
    const p = await outside("graph filter", { text: "private" });
    expect(p.total).toBe(0);
    const all = await outside("graph filter", { text: "#film" });
    expect(all.notes.every((n: any) => n.private === false)).toBe(true);
    expect(JSON.stringify(all)).not.toContain("Bridge");
  });
});

describe("graph ways", () => {
  it("answers each way in, leaving daily notes out", async () => {
    const r = await run("graph ways");
    const w = (id: string) => r.ways.find((x: any) => x.id === id);
    expect(r.ways.map((x: any) => x.id)).toEqual(["alone", "quiet", "connected", "meet", "grown"]);
    expect(titles(w("alone"))).toEqual(["Another lone", "Lone thought"]);
    // Newest first: made on 20 October, then the one made three days ago.
    expect(w("alone").notes.map((n: any) => n.title)).toEqual(["Lone thought", "Another lone"]);
    expect(w("alone").sentence).toBe(
      "2 notes stand alone: nothing links to them and they link to nothing. Newest first.",
    );
    expect(w("quiet").groups.map((g: any) => [g.kind, g.name])).toContainEqual([
      "folder",
      "Archive",
    ]);
    expect(w("quiet").sentence).toMatch(
      /Archive is the quietest, untouched since 5 January 2024\./,
    );
    expect(w("connected").notes[0].title).toBe("Film 1");
    expect(
      w("grown")
        .notes.map((n: any) => n.title)
        .sort(),
    ).toEqual(["Another lone", "Lens notes", "Lone thought"]);
  });

  it("on Pompom's own screens, topics joined by a private note meet; outside, they never do", async () => {
    const mine = (await run("graph ways", { way: "meet" })).ways[0];
    expect(mine.apart).toEqual([]);
    expect(mine.notes.map((n: any) => n.title)).toContain("Bridge plan");
    const theirs = (await outside("graph ways", { way: "meet" })).ways[0];
    expect(theirs.apart).toHaveLength(1);
    expect(theirs.sentence).toMatch(/never meet: no link joins them/);
    expect(JSON.stringify(theirs)).not.toContain("Bridge");
  });
});

describe("daily notes in the ways in", () => {
  it("are no meeting place for topics", async () => {
    put("Daily/2026-10-29.md", note("2026-10-29", { links: ["Film 3", "Brew 3"] }), 2);
    const theirs = (await outside("graph ways", { way: "meet" })).ways[0];
    expect(theirs.apart).toHaveLength(1);
    expect(theirs.notes.map((n: any) => n.title)).not.toContain("2026-10-29");
  });
});

describe("graph summary", () => {
  it("says a few true things, each lighting what it names", async () => {
    const r = await outside("graph summary");
    const texts = r.sentences.map((s: any) => s.text);
    expect(texts[0]).toMatch(/^27 notes in \d+ topics\. /);
    expect(texts).toContainEqual(expect.stringMatching(/never meet: no link joins them\.$/));
    expect(texts).toContain("2 notes stand alone.");
    const fresh = r.sentences.find((s: any) => s.text.startsWith("Since 2 October 2026"));
    expect(fresh.notes).toHaveLength(3);
    const mine = await run("graph summary");
    expect(mine.sentences.map((s: any) => s.text).join(" ")).not.toMatch(/never meet/);
    expect(mine.sentences[0].text).toMatch(/^28 notes in /);
  });

  it("says how a selected note is linked", async () => {
    const r = await run("graph summary", { note: "Film 1" });
    expect(r.note.text).toBe("Film 1: 11 notes link here, from 2 topics; it links to 9 notes.");
    const o = await outside("graph summary", { note: "Film 1" });
    expect(o.note.text).toMatch(/^Film 1: 10 notes link here/);
    await expect(outside("graph summary", { note: "Bridge plan" })).rejects.toThrow(/No note/);
  });
});

describe("graph why", () => {
  it("gives the passage in each note that links to the other, with its headings", async () => {
    const r = await run("graph why", { a: "Film 1", b: "Film 2" });
    expect(r.sentence).toBe("Film 1 and Film 2 link to each other.");
    expect(r.links).toHaveLength(2);
    expect(r.links[0]).toMatchObject({
      from: "Cameras/Film 1.md",
      to: "Cameras/Film 2.md",
      headings: ["Notes"],
      kind: "text",
    });
    expect(r.links[0].text).toContain("See Film 2.");
    const none = await run("graph why", { a: "Film 1", b: "Brew 1" });
    expect(none.links).toEqual([]);
    expect(none.sentence).toBe("Film 1 and Brew 1 do not link to each other.");
  });

  it("outside Pompom, a private note is as missing as one that does not exist", async () => {
    const mine = await run("graph why", { a: "Bridge plan", b: "Film 1" });
    expect(mine.links).toHaveLength(1);
    await expect(outside("graph why", { a: "Bridge plan", b: "Film 1" })).rejects.toThrow(
      /No note/,
    );
    const ok = await outside("graph why", { a: "Lens notes", b: "Film 1" });
    expect(ok.sentence).toBe("Lens notes links to Film 1.");
  });
});

describe("times from history", () => {
  const git = (args: string[], author = "you", at = NOW - 300 * DAY) => {
    const date = `@${Math.floor(at / 1000)} +0000`;
    const r = spawnSync("git", args, {
      cwd: vault,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        GIT_AUTHOR_NAME: author,
        GIT_AUTHOR_EMAIL: "a@pompom.invalid",
        GIT_COMMITTER_NAME: "Pompom",
        GIT_COMMITTER_EMAIL: "c@pompom.invalid",
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  const commitAll = (message: string, author: string, age: number) => {
    git(["add", "-A"], author, NOW - age * DAY);
    git(["commit", "-q", "-m", message], author, NOW - age * DAY);
  };

  it("dates notes by their commits: edits count, Pompom's upkeep does not, a rename keeps the date", async () => {
    git(["init", "-q", "-b", "main"]);
    commitAll("Started history", "you", 300);
    put("Cameras/Film 1.md", note("Film 1", { tags: ["film"], body: "Changed. " }), 400);
    commitAll("Edited Film 1", "you", 20);
    put("Coffee/Brew 1.md", note("Brew 1", { tags: ["coffee"], body: "Kept in step. " }), 400);
    commitAll("Updated links", "pompom", 10);
    put("Fresh idea.md", note("Fresh idea"), 400);
    commitAll("New note", "you", 40);
    git(["mv", "Fresh idea.md", "Moved idea.md"]);
    commitAll("Renamed", "you", 5);

    const r = await run("graph filter", { text: "since 1 October" });
    expect(titles(r)).toContain("Film 1");
    expect(titles(r)).not.toContain("Brew 1");
    // Renamed five days ago, made forty days ago: not changed since October.
    expect(titles(r)).not.toContain("Moved idea");
    const grown = (await run("graph ways", { way: "grown" })).ways[0];
    expect(grown.notes.map((n: any) => n.title)).not.toContain("Moved idea");
    // Outside Pompom, history is not read at all: the note is dated by its file.
    const theirs = (await outside("graph ways", { way: "grown" })).ways[0];
    expect(theirs.notes.map((n: any) => n.title)).not.toContain("Moved idea");
  });

  it("counts the links kept in step by a rename as upkeep, not edits", async () => {
    git(["init", "-q", "-b", "main"]);
    commitAll("Started history", "you", 300);
    git(["mv", "Cameras/Film 2.md", "Cameras/Film two.md"]);
    // The links to it kept in step, as the rename command writes them.
    const film3 = join(vault, "Cameras/Film 3.md");
    put(
      "Cameras/Film 3.md",
      readFileSync(film3, "utf8").replaceAll("[[Film 2]]", "[[Film two]]"),
      400,
    );
    commitAll("Renamed Film 2", "you", 2);
    const r = await run("graph filter", { text: "this week" });
    expect(titles(r)).not.toContain("Film 3");
  });

  it("outside Pompom, dates notes by the index and never by history", async () => {
    git(["init", "-q", "-b", "main"]);
    put("Private/Plan.md", note("Plan", { props: "created: 2025-01-01\n" }), 400);
    commitAll("Started history", "you", 300);
    put("Private/Plan.md", note("Plan", { props: "created: 2025-01-01\n", body: "Edited. " }), 400);
    commitAll("Edited the plan", "you", 20);
    git(["mv", "Private/Plan.md", "Plan.md"]);
    commitAll("Moved the plan", "you", 5);
    const mine = (await run("graph filter", { text: "Plan" })).notes.find(
      (n: any) => n.title === "Plan",
    );
    expect(mine.edited).toBe(NOW - 20 * DAY);
    const theirs = (await outside("graph filter", { text: "Plan" })).notes.find(
      (n: any) => n.title === "Plan",
    );
    // The file's own date (the move kept it), not the edit made while the note was private.
    expect(theirs.edited).toBe(NOW - 400 * DAY);
  });

  it("still counts a real edit made in a commit that also renames a note", async () => {
    git(["init", "-q", "-b", "main"]);
    commitAll("Started history", "you", 300);
    git(["mv", "Cameras/Film 2.md", "Cameras/Film two.md"]);
    put("Coffee/Brew 4.md", note("Brew 4", { tags: ["coffee"], body: "A real change. " }), 400);
    commitAll("Another app's commit", "another app", 2);
    expect(titles(await run("graph filter", { text: "this week" }))).toContain("Brew 4");
  });

  it("reads history again from the start when it was rewritten", async () => {
    git(["init", "-q", "-b", "main"]);
    commitAll("Started history", "you", 300);
    put("Cameras/Film 2.md", note("Film 2", { tags: ["film"] }), 400);
    commitAll("Edited Film 2", "you", 3);
    expect(titles(await run("graph filter", { text: "this week" }))).toContain("Film 2");
    // As `pompom forget` does: the last commit made again with another id and date.
    git(
      ["commit", "-q", "--amend", "--reset-author", "-m", "Edited Film 2 again"],
      "you",
      NOW - 60 * DAY,
    );
    expect(titles(await run("graph filter", { text: "this week" }))).not.toContain("Film 2");
  });
});
