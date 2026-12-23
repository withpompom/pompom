// biome-ignore-all lint/suspicious/noExplicitAny: command results vary by command
// `note files` (docs/note-files-plan.md, sections 2 and 8): what counts as a note's file, in what
// order, and what a reader without the Private grant is given.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fileEmbed } from "../links/file-link.ts";
import { LinkResolver } from "../links/resolve.ts";
import { runForClient } from "../privacy/egress.ts";
import { setGrant } from "../privacy/grants.ts";
import { Scope } from "../privacy/scope.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));

let dir: string;
let root: string;
let you: Context;
let cli: Context;
const put = (path: string, text: string | Buffer) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const files = async (path: string, c: Context, sync = true): Promise<any[]> => {
  const cmd = COMMANDS.find((x) => x.name === "note files");
  if (!cmd) throw new Error("Missing note files");
  if (sync) c.index().sync();
  return (await runForClient(cmd, c, cmd.input.parse({ path }))).output.files;
};
const paths = (list: any[]) => list.map((f) => f.path);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-note-files-"));
  root = join(dir, "vault");
  vi.stubEnv("POMPOM_GRANTS_DIR", join(dir, "grants"));
  put("pompom.yaml", "version: 1\nid: n0t3f13sabcdef0z\nprivate_tags: [secret]\n");
  put("Attachments/beach.jpg", Buffer.alloc(2048));
  put("Attachments/scan.pdf", Buffer.alloc(100));
  put("Attachments/song.mp3", "x");
  put("Attachments/report.pdf", "x");
  put("Attachments/cover.png", "x");
  put("Attachments/plain.png", "x");
  put("Attachments/data.csv", "x");
  put("Folder/inner.txt", "x");
  put("Other.md", "# Other\n");
  put(
    "Trip.md",
    [
      "---",
      'cover: "![[cover.png]]"',
      "banner: plain.png",
      "---",
      "# Trip",
      "",
      "See [[report.pdf]] and ![[scan.pdf]] too.",
      "",
      "![[beach.jpg]]",
      "![](Attachments/song.mp3)",
      "![[beach.jpg]] again, and [[scan.pdf]] linked.",
      "![[missing.png]] [[Other]] ![[Other]] [[Folder]]",
      "![web](https://example.com/a.png) [the data](Attachments/data.csv)",
      "",
    ].join("\n"),
  );
  put("Uses.md", "# Uses\n\n[[beach.jpg]]\n");
  put("Shows.md", "# Shows\n\n![[beach.jpg]]\n");
  you = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
  cli = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "cli" });
});
afterEach(() => {
  you.close();
  cli.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("what counts, for Pompom's own screens", () => {
  test("a note asked by another spelling of its name (decomposed accents, another case) answers with its files, not an error", async () => {
    put("Caf\u00e9 list.md", "# Caf\u00e9\n\n![[beach.jpg]]\n");
    expect(paths(await files("Caf\u00e9 list.md".normalize("NFD"), you))).toEqual([
      "Attachments/beach.jpg",
    ]);
    expect(paths(await files("trip.md", you))).toContain("Attachments/beach.jpg");
  });

  test("embedded files first by first line, then linked ones, then property-only ones; each once", async () => {
    const list = await files("Trip.md", you);
    expect(paths(list)).toEqual([
      "Attachments/scan.pdf",
      "Attachments/beach.jpg",
      "Attachments/song.mp3",
      "Attachments/report.pdf",
      "Attachments/data.csv",
      "Attachments/cover.png",
    ]);
    const by = Object.fromEntries(list.map((f) => [f.name, f]));
    // Linked on line 7 and embedded on the same line: listed once, as embedded, placed there.
    expect(by["scan.pdf"]).toMatchObject({ how: "embedded", inText: true, line: 7, kind: "pdf" });
    expect(by["beach.jpg"]).toMatchObject({
      how: "embedded",
      inText: true,
      line: 9,
      kind: "picture",
      size: 2048,
    });
    expect(by["song.mp3"]).toMatchObject({ how: "embedded", kind: "audio" });
    expect(by["report.pdf"]).toMatchObject({ how: "linked", inText: false, line: 7 });
    expect(by["data.csv"]).toMatchObject({ how: "linked", kind: "other" });
    // A picture embedded in a property: counted, no place in the text.
    expect(by["cover.png"]).toMatchObject({ how: "embedded", inText: false, line: null });
    // A property naming a file plainly makes no link; a missing file, a note, a folder and a web
    // picture are not the note's files.
    expect(by["plain.png"]).toBeUndefined();
    expect(paths(list).some((p) => /missing|Other|Folder|example/.test(p))).toBe(false);
  });

  test("other notes count those that embed the file and those that only link it", async () => {
    const beach = (await files("Trip.md", you)).find((f) => f.name === "beach.jpg");
    expect(beach.others).toBe(2);
    expect((await files("Other.md", you)).length).toBe(0);
  });

  test("Used in names the other notes, by name, at most five, never the note itself", async () => {
    const beach = (await files("Trip.md", you)).find((f) => f.name === "beach.jpg");
    expect(beach.usedIn).toEqual([
      { path: "Shows.md", title: "Shows" },
      { path: "Uses.md", title: "Uses" },
    ]);
    for (const n of ["A", "B", "C", "D", "E"]) put(`${n}.md`, `# ${n}\n\n![[beach.jpg]]\n`);
    const more = (await files("Trip.md", you)).find((f) => f.name === "beach.jpg");
    expect(more.others).toBe(7);
    expect(more.usedIn.map((n: any) => n.path)).toEqual(["A.md", "B.md", "C.md", "D.md", "E.md"]);
    const scan = (await files("Trip.md", you)).find((f) => f.name === "scan.pdf");
    expect(scan.usedIn).toEqual([]);
  });

  test("a path that is not a note is refused", async () => {
    await expect(files("Attachments/beach.jpg", you)).rejects.toThrow();
    await expect(files("Nowhere.md", you)).rejects.toThrow(/No note called/);
    await expect(files("../outside.md", you)).rejects.toThrow();
  });

  test("Copy link names as much of the path as makes it the one", async () => {
    put("Elsewhere/beach.jpg", "x");
    const beach = (await files("Trip.md", you)).find((f) => f.path === "Attachments/beach.jpg");
    expect(beach.link).toBe("![[Attachments/beach.jpg]]");
    const scan = (await files("Trip.md", you)).find((f) => f.name === "scan.pdf");
    expect(scan.link).toBe("![[scan.pdf]]");
  });
});

describe("a reader without the Private grant", () => {
  test("gets the same list for a public note, and is refused a private one as a missing one", async () => {
    expect(paths(await files("Trip.md", cli))).toEqual(paths(await files("Trip.md", you)));
    put("Private/Diary.md", "# Diary\n\n![[beach.jpg]]\n");
    put("Tagged.md", "---\ntags: [secret]\n---\n![[scan.pdf]]\n");
    await expect(files("Private/Diary.md", cli)).rejects.toThrow(/No note called/);
    await expect(files("Tagged.md", cli)).rejects.toThrow(/No note called/);
    expect((await files("Tagged.md", you)).length).toBe(1);
  });

  test("a picture in the Private folder is left out for it and counted for the user", async () => {
    put("Private/face.png", "x");
    put("Mixed.md", "# Mixed\n\n![[face.png]]\n![[beach.jpg]]\n");
    expect(paths(await files("Mixed.md", you))).toEqual([
      "Private/face.png",
      "Attachments/beach.jpg",
    ]);
    expect(paths(await files("Mixed.md", cli))).toEqual(["Attachments/beach.jpg"]);
  });

  test("is never given Used in's names, a private note's or any other", async () => {
    put("Private/Diary.md", "# Diary\n\n![[beach.jpg]]\n");
    const forYou = (await files("Trip.md", you)).find((f) => f.name === "beach.jpg");
    expect(forYou.usedIn.map((n: any) => n.path)).toContain("Private/Diary.md");
    for (const f of await files("Trip.md", cli)) expect(f).not.toHaveProperty("usedIn");
  });

  test("other notes never count a note it may not see", async () => {
    put("Private/Diary.md", "# Diary\n\n![[beach.jpg]]\n");
    const forYou = (await files("Trip.md", you)).find((f) => f.name === "beach.jpg");
    const forCli = (await files("Trip.md", cli)).find((f) => f.name === "beach.jpg");
    expect(forYou.others).toBe(3);
    expect(forCli.others).toBe(2);
  });

  test("a note made private before the index has seen it is refused, and a user made private is not counted", async () => {
    await files("Trip.md", cli);
    // Not yet seen by the index: the bytes as they are now decide.
    put("Uses.md", "# Uses\n\n[[beach.jpg]]\n".replace("# Uses", "#secret"));
    // A note linking the file has changed since the index read it: the file is not shown until the
    // index has read that note (`referrersCurrent`; docs/decisions.md, 6 December 2026). Once read,
    // the user made private is not counted.
    expect((await files("Trip.md", cli, false)).map((f) => f.name)).not.toContain("beach.jpg");
    const beach = (await files("Trip.md", cli)).find((f) => f.name === "beach.jpg");
    expect(beach.others).toBe(1);
    put("Trip.md", "#secret\n\n![[beach.jpg]]\n");
    await expect(files("Trip.md", cli, false)).rejects.toThrow(/No note called/);
  });

  test("a change of the private tags not yet taken in leaves nothing", async () => {
    await files("Trip.md", cli);
    put("pompom.yaml", "version: 1\nid: n0t3f13sabcdef0z\nprivate_tags: [secret, travel]\n");
    // Refused before the command runs (privacy/egress.ts); the command itself answers with nothing.
    await expect(files("Trip.md", cli, false)).rejects.toThrow(/catching up/);
  });

  test("other notes are counted by the links as it resolves them: a private namesake that takes a link from everyone takes none from its count", async () => {
    put("Pics/x.png", "x");
    put("Main.md", "# Main\n\n![[Pics/x.png]]\n");
    put("Second.md", "# Second\n\n![[x.png]]\n");
    // A note at the top named like the picture: for everyone it takes Second's link.
    put("x.png.md", "#secret\n");
    expect((await files("Main.md", you))[0].others).toBe(0);
    expect((await files("Main.md", cli))[0].others).toBe(1);
  });

  test("a file gone from the disk, or its folder made a link, before the index has seen it is left out", async () => {
    put("Pics/y.png", "x");
    put("Uses2.md", "# Uses2\n\n![[y.png]]\n![[beach.jpg]]\n");
    expect(paths(await files("Uses2.md", cli))).toEqual(["Pics/y.png", "Attachments/beach.jpg"]);
    rmSync(join(root, "Pics/y.png"));
    expect(paths(await files("Uses2.md", cli, false))).toEqual(["Attachments/beach.jpg"]);
    mkdirSync(join(dir, "outside"), { recursive: true });
    writeFileSync(join(dir, "outside/y.png"), "x");
    rmSync(join(root, "Pics"), { recursive: true });
    symlinkSync(join(dir, "outside"), join(root, "Pics"));
    expect(paths(await files("Uses2.md", cli, false))).toEqual(["Attachments/beach.jpg"]);
  });

  test("a namesake note made private before the index has seen it leaves the file out, since the link's form would tell of it", async () => {
    put("Other/beach.jpg.md", "# A note named like the picture\n");
    const before = (await files("Trip.md", cli)).find((f) => f.name === "beach.jpg");
    expect(before.link).toBe("![[Attachments/beach.jpg]]");
    put("Other/beach.jpg.md", "#secret\n");
    const after = await files("Trip.md", cli, false);
    expect(paths(after)).not.toContain("Attachments/beach.jpg");
    expect(paths(after)).toContain("Attachments/scan.pdf");
  });

  test("a file whose only known user was made private before the index saw it is left out, though the note asking links it afresh", async () => {
    put("Pics/only.png", "x");
    put("Only.md", "# Only\n\n![[only.png]]\n");
    put("Asker.md", "# Asker\n\nNothing yet.\n");
    await files("Asker.md", cli);
    // Neither change seen by the index yet: Only.md is private by its bytes now.
    put("Only.md", "#secret\n\n![[only.png]]\n");
    put("Asker.md", "# Asker\n\n![[only.png]]\n");
    expect(paths(await files("Asker.md", cli, false))).toEqual([]);
  });

  test("the Scope itself says nothing while the private tags are being taken in", async () => {
    await files("Trip.md", cli);
    put("pompom.yaml", "version: 1\nid: n0t3f13sabcdef0z\nprivate_tags: [secret, travel]\n");
    const scope = new Scope(cli.index(), cli.vault());
    expect(scope.noteFiles("Trip.md")).toEqual([]);
    expect(scope.leftOut).toBe(true);
  });

  test("with the grant it is Pompom's own list", async () => {
    put("Private/face.png", "x");
    put("Mixed.md", "# Mixed\n\n![[face.png]]\n");
    setGrant("n0t3f13sabcdef0z", "cli", true);
    expect(paths(await files("Mixed.md", cli))).toEqual(["Private/face.png"]);
  });
});

describe("fileEmbed, the one link writer", () => {
  test("the name alone when no other file has it", () => {
    expect(fileEmbed("Attachments/a.png")).toBe("![[a.png]]");
    expect(fileEmbed("Attachments/a.png", ["Attachments/b.png", "x/a.pngx"])).toBe("![[a.png]]");
  });
  test("enough of the path to be the one, ignoring case", () => {
    expect(fileEmbed("Trips/2024/a.png", ["Notes/A.PNG"])).toBe("![[2024/a.png]]");
    expect(fileEmbed("Trips/2024/a.png", ["Work/2024/a.png"])).toBe("![[Trips/2024/a.png]]");
    // A file at the vault's top has no other path: its name, which reaches it from every note
    // outside the namesake's folder (the best a link can do).
    expect(fileEmbed("a.png", ["Sub/a.png"])).toBe("![[a.png]]");
  });
  test("a whole path that is the end of a namesake's goes in a Markdown link, read from the top", () => {
    expect(fileEmbed("a/x.png", ["b/a/x.png"])).toBe("![](a/x.png)");
  });
  test("names are compared as the resolver compares them, in one Unicode form", () => {
    expect(fileEmbed("Pics/\u00e9.png", ["Other/e\u0301.png"])).toBe("![[Pics/\u00e9.png]]");
  });
  test("a note named like the file counts as a namesake", () => {
    expect(fileEmbed("Pics/photo.png", ["photo.png.md"])).toBe("![[Pics/photo.png]]");
  });
  test("each link written reaches its own file from a note in any folder", () => {
    const files = ["a/x.png", "b/a/x.png", "Trips/2024/y.png", "Work/2024/y.png", "Pics/z.png"];
    const notes = ["Top.md", "a/N.md", "b/a/N.md", "Work/2024/N.md", "Pics/z.png.md", "Pics/M.md"];
    const resolver = new LinkResolver(
      [...files, ...notes],
      notes.map((path) => ({ path, aliases: [], headings: [], blockIds: [] })),
    );
    for (const file of files) {
      const link = fileEmbed(file, resolver.namesakes(file));
      const md = /^!\[\]\((.*)\)$/.exec(link);
      const target = md ? (md[1] as string) : link.slice(3, -2);
      for (const from of notes)
        expect(resolver.resolveTarget(target, from, !!md).to, `${link} from ${from}`).toBe(file);
    }
  });
  test("a name a wikilink cannot hold goes in a Markdown link, escaped", () => {
    expect(fileEmbed("Attachments/a#1 (b).png")).toBe("![](a%231%20%28b%29.png)");
    expect(fileEmbed("X/a|b.png", ["Y/a|b.png"])).toBe("![](X/a%7Cb.png)");
  });
});
