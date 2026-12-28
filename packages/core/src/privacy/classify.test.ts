import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { filesReached } from "../files/links-now.ts";
import { parseNote } from "../markdown/parse.ts";
import { drawnFiles } from "../render/render.ts";
import { SearchIndex } from "../search/store.ts";
import { isPrivateNote } from "../vault/private.ts";
import { Vault } from "../vault/vault.ts";
import {
  classifyNote,
  classifyTags,
  noteFacts,
  type PrivacyPolicy,
  policyFromSettings,
  policyRevision,
  readPolicy,
  screenshotNote,
  stricter,
  tagKey,
} from "./classify.ts";

const policy = (tags: string[] | null): PrivacyPolicy => ({ tags, revision: String(tags) });

describe("classifying a note", () => {
  it("the Private folder decides first, at any depth, and only that folder", () => {
    expect(classifyTags("Private/a.md", [], policy([]))).toBe("private");
    expect(classifyTags("Private/deep/a.md", null, policy(null))).toBe("private");
    expect(classifyTags("Privateer.md", [], policy([]))).toBe("public");
    expect(classifyTags("Notes/Private/a.md", [], policy([]))).toBe("public");
  });

  it("a private tag or a sub-tag makes a note private, in any case", () => {
    expect(classifyTags("a.md", ["health"], policy(["health"]))).toBe("private");
    expect(classifyTags("a.md", ["Health/Sleep"], policy(["health"]))).toBe("private");
    expect(classifyTags("a.md", ["healthy"], policy(["health"]))).toBe("public");
    expect(classifyTags("a.md", ["work"], policy(["health"]))).toBe("public");
  });

  it("is unknown, never public, when it cannot tell", () => {
    // The note could not be read.
    expect(classifyTags("a.md", null, policy(["health"]))).toBe("unknown");
    expect(classifyNote("a.md", null, policy([]))).toBe("unknown");
    // The settings could not be read, and the note has tags that might be private.
    expect(classifyTags("a.md", ["work"], policy(null))).toBe("unknown");
    // A note without tags cannot be private by tag, whatever the settings.
    expect(classifyTags("a.md", [], policy(null))).toBe("public");
  });

  it("reads tags from the note's text, properties and body", () => {
    expect(classifyNote("a.md", "---\ntags: [money]\n---\nx\n", policy(["money"]))).toBe("private");
    expect(classifyNote("a.md", "Spent it. #money/rent\n", policy(["money"]))).toBe("private");
    expect(classifyNote("a.md", "Nothing here.\n", policy(["money"]))).toBe("public");
  });

  it("hunt P: the tags property however it is spelled, in any capitals, beside an empty one, or as words", () => {
    const health = policy(["health"]);
    const withProps = (props: string) => classifyNote("a.md", `---\n${props}\n---\nx\n`, health);
    // The property's name in any capitals, as an import or a template may write it.
    expect(withProps("Tags: [health]")).toBe("private");
    expect(withProps("TAGS: [health]")).toBe("private");
    expect(withProps("Tag: health")).toBe("private");
    expect(withProps('Tags: "#Health/visits"')).toBe("private");
    // Both spellings in one note: neither hides the other.
    expect(withProps("tags: []\ntag: health")).toBe("private");
    expect(withProps("tags: [work]\ntag: health")).toBe("private");
    expect(withProps("tags: [work]\nTags: [health]")).toBe("private");
    // Words with spaces between are tags each, as with commas: a tag holds no space.
    expect(withProps("tags: work health")).toBe("private");
    expect(withProps("tags: work, health travel")).toBe("private");
    // A shape that cannot be read is unknown under any capitals too.
    expect(withProps("Tags: {health: true}")).toBe("unknown");
    // Nothing else becomes the tags property.
    expect(withProps("tags: [work]\nmeta:\n  tags: [health]")).toBe("public");
    expect(withProps("hashtags: [health]")).toBe("public");
    expect(withProps("tags: healthy work")).toBe("public");
  });

  it("review 2: tags in a shape that cannot be read make a note unknown", () => {
    const health = policy(["health"]);
    expect(classifyNote("a.md", "---\ntags: {health: true}\n---\nx\n", health)).toBe("unknown");
    expect(classifyNote("a.md", "---\n- tags: [health]\n---\nx\n", health)).toBe("unknown");
    expect(classifyNote("a.md", "---\ntags: [health]\nNo closing line.\n", health)).toBe("unknown");
    expect(classifyNote("a.md", "---\ntags: [work]\n---\nx\n", health)).toBe("public");
  });

  it("the stricter of two answers wins", () => {
    expect(stricter("public", "unknown")).toBe("unknown");
    expect(stricter("unknown", "private")).toBe("private");
    expect(stricter("public", "public")).toBe("public");
  });
});

// Mutation testing (recorded in a private test report) found these rules unguarded.
describe("what mutation testing found unguarded", () => {
  const health = policy(["health"]);

  it("the Private folder decides before the text is looked at, for any file", () => {
    expect(classifyNote("Private/a.md", null, policy([]))).toBe("private");
    expect(classifyNote("Private/scan.png", "PNG", policy([]))).toBe("private");
  });

  it("a file that is not a note is unknown, whatever its text says", () => {
    expect(classifyNote("scan.png", "No tags.\n", policy([]))).toBe("unknown");
    expect(classifyNote("a.md.png", "No tags.\n", policy([]))).toBe("unknown");
    expect(classifyNote("A.MD", "No tags.\n", policy([]))).toBe("public");
  });

  it("one private tag among others is enough", () => {
    expect(classifyTags("a.md", ["work", "health"], health)).toBe("private");
  });

  it("unknown wins over public in either order", () => {
    expect(stricter("unknown", "public")).toBe("unknown");
    expect(stricter("unknown", "unknown")).toBe("unknown");
  });

  it("a tag key drops only a leading #, and lowers the case", () => {
    expect(tagKey("#Health")).toBe("health");
    expect(tagKey("he#alth")).toBe("he#alth");
    expect(classifyTags("a.md", ["he#alth"], health)).toBe("public");
  });

  it("the tags are sorted, and the revision is 16 hex characters or the word unknown", () => {
    const a = policyFromSettings(Buffer.from("version: 1\nprivate_tags: [money, Health]\n"));
    const b = policyFromSettings(Buffer.from("version: 1\nprivate_tags: [health, money]\n"));
    expect(a.tags).toEqual(["health", "money"]);
    expect(a.revision).toBe(b.revision);
    expect(a.revision).toMatch(/^[0-9a-f]{16}$/);
    expect(policyRevision(null)).toBe("unknown");
    expect(policyFromSettings(Buffer.from("version: [1\n")).revision).toBe("unknown");
  });

  it("a setting Pompom does not know leaves the private tags as they are", () => {
    const p = policyFromSettings(
      Buffer.from("version: 1\nprivate_tags: [health]\nnot_a_setting: 1\n"),
    );
    expect(p.tags).toEqual(["health"]);
  });

  it("a note's id is kept only when it is short and plain", () => {
    const facts = (id: string) => noteFacts("a.md", `---\nid: ${id}\n---\nx\n`);
    expect(facts("abc").id).toBe("abc");
    expect(facts("a").id).toBe("a");
    expect(facts("x".repeat(64)).id).toBe("x".repeat(64));
    for (const unsafe of ["'!abc'", "'abc!'", "'two words'", "x".repeat(65)])
      expect(facts(unsafe)).not.toHaveProperty("id");
    expect(noteFacts("a.md", "No id.\n")).not.toHaveProperty("id");
  });

  it("a note the parser cannot take at all has tags that cannot be trusted", () => {
    // parseNote throws only on input that is not text; noteFacts must still answer, closed.
    expect(noteFacts("a.md", null as unknown as string)).toEqual({ tags: null });
  });
});

describe("the private tags in force", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-privacy-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  };

  it("are read from the settings, and unknown when the settings are missing, broken or wrong", () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [Health, '#money']\n");
    expect(readPolicy(new Vault(dir)).tags).toEqual(["health", "money"]);
    // A tag typed with a separate accent matches the note's composed one (Codex).
    put("pompom.yaml", "version: 1\nprivate_tags: [sante\u0301]\n");
    const nfd = readPolicy(new Vault(dir));
    expect(classifyTags("a.md", ["santé"], nfd)).toBe("private");
    put("pompom.yaml", "version: [1\n");
    expect(readPolicy(new Vault(dir)).tags).toBeNull();
    put("pompom.yaml", "version: 1\nprivate_tags: health\n");
    expect(readPolicy(new Vault(dir)).tags).toBeNull();
    rmSync(join(dir, "pompom.yaml"));
    expect(readPolicy(new Vault(dir)).tags).toBeNull();
  });

  it("an attachment is private in Private/, or used only by private notes; unknown when unsure", () => {
    const cache = join(dir, ".cache");
    put("vault/pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    for (const f of ["scan.png", "chart.png", "free.png", "shared.png"])
      put(`vault/Attachments/${f}`, "PNG");
    put("vault/Private/in.png", "PNG");
    put("vault/Private/Diary.md", "![[scan.png]] ![[shared.png]]\n");
    put("vault/Sleep.md", "![[chart.png]] #health\n");
    put("vault/Work.md", "![[shared.png]] ![[in.png]]\n");
    const index = new SearchIndex(new Vault(join(dir, "vault")), cache);
    index.sync();
    expect(index.attachmentPrivacy("Attachments/scan.png")).toBe("private");
    expect(index.attachmentPrivacy("Attachments/chart.png")).toBe("private");
    expect(index.attachmentPrivacy("Attachments/shared.png")).toBe("public");
    expect(index.attachmentPrivacy("Attachments/free.png")).toBe("public");
    // In Private/, private even when a public note shows it.
    expect(index.attachmentPrivacy("Private/in.png")).toBe("private");
    // A note that failed to index might refer to it: an unused attachment is then unknown.
    index.db.prepare("insert into failed values ('Broken.md')").run();
    expect(index.attachmentPrivacy("Attachments/free.png")).toBe("unknown");
    index.db.prepare("delete from failed").run();
    // Settings broken: a tagged note that refers to it is unknown, and so is the attachment.
    put("vault/pompom.yaml", "version: [1\n");
    index.syncPaths(["pompom.yaml"]);
    expect(index.attachmentPrivacy("Attachments/chart.png")).toBe("unknown");
    index.close();
  });

  // Hunt P, 12 November 2026: these files are drawn in the private note on Pompom's own screen
  // (render gives each a /file/ address). Raw HTML and a reference defined lower down are not
  // among the note's links, so the index held each as a file no note refers to, which is public.
  it("hunt P: a file only a private note shows, by raw HTML or by reference, is private", () => {
    const cache = join(dir, ".cache");
    put("vault/pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    for (const f of ["html.png", "linked.pdf", "reference.png"]) put(`vault/Attachments/${f}`, "x");
    put(
      "vault/Sleep.md",
      [
        "The scans. #health",
        "",
        '<img src="Attachments/html.png">',
        "",
        '<a href="Attachments/linked.pdf">the report</a>',
        "",
        "![a scan][scan]",
        "",
        "[scan]: Attachments/reference.png",
        "",
      ].join("\n"),
    );
    const index = new SearchIndex(new Vault(join(dir, "vault")), cache);
    index.sync();
    try {
      expect([
        index.attachmentPrivacy("Attachments/html.png"),
        index.attachmentPrivacy("Attachments/linked.pdf"),
        index.attachmentPrivacy("Attachments/reference.png"),
      ]).toEqual(["private", "private", "private"]);
      // A public note showing one the same way makes it public, as any reference does.
      put("vault/Open.md", '<img src="Attachments/html.png">\n');
      index.syncPaths(["Open.md"]);
      expect(index.attachmentPrivacy("Attachments/html.png")).toBe("public");
      expect(index.attachmentPrivacy("Attachments/linked.pdf")).toBe("private");
      // The note's own links are as they were: a move still rewrites only what it can place.
      expect(
        parseNote("Sleep.md", readFileSync(join(dir, "vault/Sleep.md"), "utf8")).links,
      ).toEqual([]);
    } finally {
      index.close();
    }
  });

  it("a file a private note draws is private though the note links another of its last name", () => {
    const md = (f: string) => `[a](${f})`;
    const html = (f: string) => `<a href="${f}">b</a>`;
    const reference = (f: string) => `[c][r]\n\n[r]: ${f}`;
    const pictures = [(f: string) => `![](${f})`, (f: string) => `<img src="${f}">`] as const;
    const url = encodeURI("B/计划.csv");
    // What the note says, and the files it shows: each a row once, however it is encoded.
    const cases: [string[], string[]][] = [
      [
        [md("A/p.csv"), html("B/p.csv")],
        ["A/p.csv", "B/p.csv"],
      ],
      [
        [html("B/p.csv"), md("A/p.csv")],
        ["A/p.csv", "B/p.csv"],
      ],
      [
        [html("A/p.csv"), html("B/p.csv")],
        ["A/p.csv", "B/p.csv"],
      ],
      [
        [md("A/p.csv"), reference("B/p.csv")],
        ["A/p.csv", "B/p.csv"],
      ],
      [["[c][r] and [d][s]\n\n[r]: A/p.csv\n[s]: B/p.csv"], ["A/p.csv", "B/p.csv"]],
      [
        [md("A/计划.csv"), html("B/计划.csv")],
        ["A/计划.csv", "B/计划.csv"],
      ],
      [
        [md("A/计划.csv"), html(url)],
        ["A/计划.csv", "B/计划.csv"],
      ],
      [
        [pictures[0]("A/p.png"), pictures[1]("B/p.png")],
        ["A/p.png", "B/p.png"],
      ],
      [[md("B/p.csv"), html("B/p.csv")], ["B/p.csv"]],
      [[md("B/计划.csv"), html(url), reference(url)], ["B/计划.csv"]],
      [[md("A/../B/p.csv"), html("B/p.csv")], ["B/p.csv"]],
    ];
    const all = ["p.csv", "计划.csv", "p.png"].flatMap((f) => [`A/${f}`, `B/${f}`]);
    for (const f of all) put(`vault/${f}`, "x");
    put("vault/pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    const index = new SearchIndex(new Vault(join(dir, "vault")), join(dir, ".cache"));
    try {
      put("vault/Kept.md", "Nothing.\n");
      index.sync();
      for (const [says, files] of cases) {
        const text = `${says.join("\n\n")}\n\nKept. #health\n`;
        put("vault/Kept.md", text);
        index.syncPaths(["Kept.md"]);
        const rows = index.db
          .prepare("select dest from links where dest is not null order by dest")
          .pluck()
          .all();
        expect([says, rows]).toEqual([says, files]);
        const hidden = all.filter((f) => index.attachmentPrivacy(f) === "private");
        expect([says, hidden.sort()]).toEqual([says, files]);
        expect([says, [...filesReached(index.resolver(), "Kept.md", text)].sort()]).toEqual([
          says,
          files,
        ]);
      }
      // Moved to `C`, a Markdown link keeps its file and raw HTML reaches from there: both count.
      put("vault/C/p.csv", "x");
      put("vault/p.csv", "x");
      index.syncPaths(["C/p.csv", "p.csv"]);
      const both = '[a](./p.csv)\n\n<a href="./p.csv">b</a>\n';
      const moved = filesReached(index.resolver(), "Kept.md", both, "C/Kept.md");
      expect([...moved].sort()).toEqual(["C/p.csv", "p.csv"]);
    } finally {
      index.close();
    }
  });

  it("review of hunt P: what a public note never draws leaves a private file private; what a private note draws, however written, makes it private", () => {
    const cache = join(dir, ".cache");
    put("vault/pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    const files = ["c.png", "p.png", "s.png", "u.png", "q.pdf", "d.png", "e.png", "x.png"];
    for (const f of files) put(`vault/Attachments/${f}`, "x");
    // Each file shown by a private note in plain Markdown.
    put("vault/Private/Scans.md", `${files.map((f) => `![](Attachments/${f})`).join("\n\n")}\n`);
    // A public note that refers to each one in a way the screen never draws.
    put(
      "vault/Open.md",
      [
        '<!-- <img src="Attachments/c.png"> -->',
        "",
        '<video poster="Attachments/p.png"><source src="Attachments/s.png"></video>',
        "",
        "[unused]: Attachments/u.png",
        "",
        '<a href="Attachments/q.pdf?download">open</a>',
        "",
        "![first][ref]",
        "",
        "[ref]: Attachments/missing.png",
        "[REF]: Attachments/d.png",
        "",
        '<img alt="see src=Attachments/e.png" src="nowhere.png">',
        "",
        'Text <title><img src="Attachments/x.png"></title> and more.',
        "",
        '<template><img src="Attachments/x.png"></template>',
        "",
        "`![x][code]` and [code]: Attachments/u.png",
        "",
      ].join("\n"),
    );
    // A private note that shows two more files with character references and percent-encoding.
    for (const f of ["dot.png", "pct.png", "obj.png"]) put(`vault/Attachments/${f}`, "x");
    put(
      "vault/Night.md",
      [
        "#health",
        "",
        '<img src="Attachments/dot&#46;png">',
        "",
        '<img src="Attachments&#47;pct%2Epng">',
        "",
        // The sanitiser unwraps an <object>: the picture inside it is drawn.
        '<object><img src="Attachments/obj.png"></object>',
        "",
      ].join("\n"),
    );
    const index = new SearchIndex(new Vault(join(dir, "vault")), cache);
    index.sync();
    try {
      for (const f of files) expect(index.attachmentPrivacy(`Attachments/${f}`), f).toBe("private");
      expect(index.attachmentPrivacy("Attachments/dot.png")).toBe("private");
      expect(index.attachmentPrivacy("Attachments/pct.png")).toBe("private");
      expect(index.attachmentPrivacy("Attachments/obj.png")).toBe("private");
      // A link to a file is a link, not a picture the note shows.
      expect(
        drawnFiles(
          "Mixed.md",
          '<a href="Attachments/q.pdf">r</a>\n\n[r][ref]\n\n![p][pic]\n\n[ref]: a.pdf\n[pic]: b.png\n',
        ).map(({ target, embed }) => ({ target, embed })),
      ).toEqual([
        { target: "Attachments/q.pdf", embed: false },
        { target: "a.pdf", embed: false },
        { target: "b.png", embed: true },
      ]);
    } finally {
      index.close();
    }
  });

  it("review: in the index, broken properties and failed notes are unknown; an unfinished index too", () => {
    const cache = join(dir, ".cache");
    put("vault/pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("vault/Broken.md", "---\ntags: [health\n---\nText. #health\n");
    put("vault/Fine.md", "Fine.\n");
    put("vault/Attachments/free.png", "PNG");
    const index = new SearchIndex(new Vault(join(dir, "vault")), cache);
    // Before any full sync, nothing is known to be complete.
    expect(index.complete()).toBe(false);
    index.sync();
    expect(index.complete()).toBe(true);
    expect(index.privacyOf("Broken.md")).toBe("unknown");
    expect(index.privacyOf("Fine.md")).toBe("public");
    // A note that fails to index is unknown, whatever its row from before says.
    index.db.prepare("insert into failed values ('Fine.md')").run();
    expect(index.privacyOf("Fine.md")).toBe("unknown");
    expect(index.attachmentPrivacy("Attachments/free.png")).toBe("unknown");
    index.db.prepare("delete from failed").run();
    // A sync that has not finished leaves the index incomplete.
    index.db.prepare("update meta set v = '0' where k = 'complete'").run();
    expect(index.attachmentPrivacy("Attachments/free.png")).toBe("unknown");
    index.close();
  });

  // chmod cannot make a folder unreadable on Windows.
  it.skipIf(process.platform === "win32")(
    "review 2: a note in a folder that can no longer be read is unknown, and proves nothing",
    () => {
      const cache = join(dir, ".cache");
      put("vault/pompom.yaml", "version: 1\nprivate_tags: [health]\n");
      put("vault/Shut/Open.md", "![[pic.png]]\n");
      put("vault/Attachments/pic.png", "PNG");
      const index = new SearchIndex(new Vault(join(dir, "vault")), cache);
      index.sync();
      expect(index.attachmentPrivacy("Attachments/pic.png")).toBe("public");
      chmodSync(join(dir, "vault", "Shut"), 0o000);
      try {
        index.sync();
        expect(index.privacyOf("Shut/Open.md")).toBe("unknown");
        expect(index.attachmentPrivacy("Attachments/pic.png")).toBe("unknown");
        // Readable again, unchanged: the next sync reads it again and it is public once more.
        chmodSync(join(dir, "vault", "Shut"), 0o755);
        index.sync();
        expect(index.privacyOf("Shut/Open.md")).toBe("public");
        expect(index.complete()).toBe(true);
        expect(index.attachmentPrivacy("Attachments/pic.png")).toBe("public");
      } finally {
        chmodSync(join(dir, "vault", "Shut"), 0o755);
        index.close();
      }
    },
  );

  it("the index classifies by folder and tags, and again for every note when the tags change", () => {
    const cache = join(dir, ".cache");
    put("vault/pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("vault/Private/Diary.md", "Dear diary.\n");
    put("vault/Sleep.md", "Slept badly. #health/sleep\n");
    put("vault/Work.md", "Shipped it. #work\n");
    put("vault/Plain.md", "No tags.\n");
    const vault = new Vault(join(dir, "vault"));
    const index = new SearchIndex(vault, cache);
    index.sync();
    expect(index.privacyOf("Private/Diary.md")).toBe("private");
    expect(index.privacyOf("Sleep.md")).toBe("private");
    expect(index.privacyOf("Work.md")).toBe("public");
    // Work becomes private; health no longer is. No note was edited.
    put("vault/pompom.yaml", "version: 1\nprivate_tags: [work]\n");
    index.syncPaths(["pompom.yaml"]);
    expect(index.privacyOf("Work.md")).toBe("private");
    expect(index.privacyOf("Sleep.md")).toBe("public");
    // Broken settings: a tagged note is unknown, an untagged one public, the folder still private.
    put("vault/pompom.yaml", "version: [1\n");
    index.syncPaths(["pompom.yaml"]);
    expect(index.privacyOf("Work.md")).toBe("unknown");
    expect(index.privacyOf("Plain.md")).toBe("public");
    expect(index.privacyOf("Private/Diary.md")).toBe("private");
    index.close();
  });
  it("a # word that reads as no tag (#3d, #fff, #2x) still makes its note private when marked private (Codex review of the tag rule, 20 November 2026)", () => {
    const cache = join(dir, ".cache");
    put("vault/pompom.yaml", "version: 1\nprivate_tags: [3d]\n");
    put("vault/Prints.md", "Plans for the printer. #3d\n");
    put("vault/Palette.md", "Paper #fff and ink #2x.\n");
    const vault = new Vault(join(dir, "vault"));
    const index = new SearchIndex(vault, cache);
    index.sync();
    // Read as words, not tags: Tags and search never show it.
    expect(parseNote("Prints.md", "Plans. #3d\n").tags).toEqual([]);
    // Yet the note is as private as it was, written and when the private tags change.
    expect(index.privacyOf("Prints.md")).toBe("private");
    expect(index.privacyOf("Palette.md")).toBe("public");
    put("vault/pompom.yaml", "version: 1\nprivate_tags: [fff]\n");
    index.syncPaths(["pompom.yaml"]);
    expect(index.privacyOf("Palette.md")).toBe("private");
    expect(index.privacyOf("Prints.md")).toBe("public");
    index.close();
    expect(classifyNote("a.md", "Plans. #3d\n", policy(["3d"]))).toBe("private");
    expect(isPrivateNote("a.md", Buffer.from("Plans. #3d\n"), ["3d"])).toBe(true);
    expect(isPrivateNote("a.md", Buffer.from("Plans. #3d\n"), ["work"])).toBe(false);
  });
});

describe("reading the policy and a note's facts again (kept by exact input)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-classify-kept-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("settings changed between two reads are seen on the second", () => {
    writeFileSync(join(dir, "pompom.yaml"), "version: 1\nprivate_tags: [health]\n");
    const vault = new Vault(dir);
    expect(readPolicy(vault).tags).toEqual(["health"]);
    writeFileSync(join(dir, "pompom.yaml"), "version: 1\nprivate_tags: [health, money]\n");
    expect(readPolicy(vault).tags).toEqual(["health", "money"]);
    // Broken, then missing: each still gives exactly what it gave without keeping.
    writeFileSync(join(dir, "pompom.yaml"), "version: 1\nprivate_tags: [health\n");
    expect(readPolicy(vault)).toEqual(
      policyFromSettings(Buffer.from("version: 1\nprivate_tags: [health\n")),
    );
    expect(readPolicy(vault).tags).toBeNull();
    rmSync(join(dir, "pompom.yaml"));
    expect(readPolicy(vault)).toEqual(policyFromSettings(null));
  });

  it("a policy changed by its caller does not change the next one", () => {
    writeFileSync(join(dir, "pompom.yaml"), "version: 1\nprivate_tags: [health]\n");
    const vault = new Vault(dir);
    const first = readPolicy(vault);
    first.tags?.splice(0, 1);
    expect(readPolicy(vault).tags).toEqual(["health"]);
  });

  it("the same text under another path is not mixed up, and returned tags are the caller's own", () => {
    const text = "---\nid: n1\ntags: [work]\n---\n# A\n\nWords.\n";
    const a = noteFacts("a.md", text);
    expect(a).toEqual({ tags: ["work"], id: "n1" });
    a.tags?.push("health");
    expect(noteFacts("a.md", text).tags).toEqual(["work"]);
    // Another note with the same words but its own id is its own facts.
    expect(noteFacts("c.md", text.replace("n1", "n2"))).toEqual({ tags: ["work"], id: "n2" });
    expect(noteFacts("c.md", text)).toEqual({ tags: ["work"], id: "n1" });
    expect(noteFacts("b.md", "---\ntags: [\n---\nBroken.\n").tags).toBeNull();
    expect(noteFacts("b.md", text).tags).toEqual(["work"]);
  });
});

describe("a screenshot note, kept with its facts", () => {
  it("says captured: screenshot, and a note the parser cannot take counts as one", () => {
    const shot = "---\ncaptured: screenshot\n---\nWords from a picture.\n";
    expect(screenshotNote("s.md", shot)).toBe(true);
    // The same words with the property taken away: not one, the kept answer not reused.
    expect(screenshotNote("s.md", shot.replace("captured: screenshot", "captured: typed"))).toBe(
      false,
    );
    expect(screenshotNote("s.md", shot)).toBe(true);
    expect(screenshotNote("t.md", null as unknown as string)).toBe(true);
  });

  it("reads screenshot: true, and any value but false, as the mark (step 5, card 2)", () => {
    const with_ = (v: string) => `---\nsource: screen\nscreenshot: ${v}\n---\nWords.\n`;
    expect(screenshotNote("a.md", with_("true"))).toBe(true);
    for (const v of ["yes", '"true"', "Grasp.png", '""', "1", "[]"])
      expect(screenshotNote(`b-${v}.md`, with_(v))).toBe(true);
    expect(screenshotNote("c.md", with_("").replace("screenshot: \n", "screenshot:\n"))).toBe(true);
    expect(screenshotNote("d.md", with_("false"))).toBe(false);
    expect(screenshotNote("e.md", "---\nsource: screen\n---\nWords.\n")).toBe(false);
    // The old spelling still marks, whatever the new property says.
    expect(screenshotNote("f.md", "---\ncaptured: screenshot\nscreenshot: false\n---\nW\n")).toBe(
      true,
    );
    // Any capitalisation of the name marks (an imported `Screenshot:`).
    expect(screenshotNote("g.md", "---\nScreenshot: shot.png\n---\nW\n")).toBe(true);
    expect(screenshotNote("h.md", "---\nSCREENSHOT: false\n---\nW\n")).toBe(false);
  });
});
