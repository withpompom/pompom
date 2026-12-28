// A saved answer is as private as the notes it cites (docs/answer-privacy-plan.md, sections 1 to 3):
// the index works it out from its sources, keeps it current as they change, and every index-built
// route reads it from there.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { Vault } from "../vault/vault.ts";
import { search } from "./search.ts";
import { SearchIndex } from "./store.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("./file-type.ts", async (original) => ({
  ...(await original<typeof import("./file-type.ts")>()),
  staysHere: () => false,
}));

const dir = mkdtempSync(join(tmpdir(), "pompom-answer-privacy-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let root: string;
let index: SearchIndex;
let n = 0;

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const gone = (path: string) => rmSync(join(root, path));
const answer = (path: string, cites: string[], words = "The gripper answer.", extra = "") =>
  put(
    path,
    `---\nkind: answer\ncites_version: 2\n${extra}cites:${
      cites.length ? `\n${cites.map((c) => `  - "${c}"`).join("\n")}` : " []"
    }\n---\n\n${words}\n`,
  );
const sync = (...paths: string[]) => index.syncPaths(paths);
const fresh = () => {
  index?.close();
  index = new SearchIndex(new Vault(root), join(dir, `cache-${n++}`));
  index.sync();
};

beforeEach(() => {
  index?.close();
  root = join(dir, `v${n++}`);
  mkdirSync(root, { recursive: true });
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  put("Notes/Sleep.md", "# Sleep\n\nThe gripper slept well.\n");
  put("Notes/Other.md", "# Other\n\nThe gripper elsewhere.\n");
});

describe("a saved answer's privacy comes from its sources", () => {
  test("a source tagged private makes the answer private, and untagged public again", () => {
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    fresh();
    expect(index.privacyOf("Answers/A.md")).toBe("public");
    put("Notes/Sleep.md", "# Sleep\n\nThe gripper slept well. #health\n");
    sync("Notes/Sleep.md");
    expect(index.privacyOf("Answers/A.md")).toBe("private");
    expect(index.privacyOf("Notes/Sleep.md")).toBe("private");
    // Search for a restricted reader leaves the answer out, as it does its source.
    const shown = search(index, "gripper", { publicOnly: true }).map((r) => r.path);
    expect(shown).not.toContain("Answers/A.md");
    put("Notes/Sleep.md", "# Sleep\n\nThe gripper slept well.\n");
    sync("Notes/Sleep.md");
    expect(index.privacyOf("Answers/A.md")).toBe("public");
  });

  test("a full build reads the answer before its source and comes to the same answer", () => {
    put("Z/Late.md", "# Late\n\nPrivate words. #health\n");
    answer("A/Early.md", ["[[Z/Late]]"]);
    fresh();
    expect(index.privacyOf("A/Early.md")).toBe("private");
  });

  test("a full build cut short leaves answers unknown, never public, and the next sync works them out", () => {
    put("Notes/Sleep.md", "# Sleep\n\nThe gripper slept well. #health\n");
    answer("Answers/Tagged.md", ["[[Notes/Sleep]]"]);
    answer("Answers/Open.md", ["[[Notes/Other]]"]);
    const cache = join(dir, `cache-${n++}`);
    index?.close();
    index = new SearchIndex(new Vault(root), cache);
    // A crash after the first batch: the build never reaches its end.
    expect(() =>
      index.sync({
        onProgress: () => {
          throw new Error("crash");
        },
      }),
    ).toThrow("crash");
    expect(index.privacyOf("Answers/Tagged.md")).not.toBe("public");
    expect(index.privacyOf("Answers/Open.md")).not.toBe("public");
    index.close();
    index = new SearchIndex(new Vault(root), cache);
    index.sync();
    expect(index.privacyOf("Answers/Tagged.md")).toBe("private");
    expect(index.privacyOf("Answers/Open.md")).toBe("public");
  });

  test("a source moved into Private, or deleted with a namesake left, leaves the answer unknown", () => {
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    answer("Answers/B.md", ["[[Notes/Other]]"]);
    put("Elsewhere/Other.md", "# Other\n\nA public namesake.\n");
    fresh();
    expect(index.privacyOf("Answers/A.md")).toBe("public");
    gone("Notes/Sleep.md");
    put("Private/Sleep.md", "# Sleep\n\nThe gripper slept well.\n");
    sync("Notes/Sleep.md", "Private/Sleep.md");
    expect(index.privacyOf("Answers/A.md")).toBe("unknown");
    gone("Notes/Other.md");
    sync("Notes/Other.md");
    expect(index.privacyOf("Answers/B.md")).toBe("unknown");
  });

  test("a new note made where a source was does not inherit the cite, until the cite is written again", () => {
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    fresh();
    gone("Notes/Sleep.md");
    sync("Notes/Sleep.md");
    put("Notes/Sleep.md", "# Sleep\n\nA different, public note.\n");
    sync("Notes/Sleep.md");
    expect(index.privacyOf("Answers/A.md")).toBe("unknown");
    // An edit of the answer's words alone keeps the cite broken.
    answer("Answers/A.md", ["[[Notes/Sleep]]"], "The gripper answer, its words edited.");
    sync("Answers/A.md");
    expect(index.privacyOf("Answers/A.md")).toBe("unknown");
    // The cite taken out and written again, or a new answer (Keep again makes a new note), binds it.
    answer("Answers/A.md", []);
    sync("Answers/A.md");
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    sync("Answers/A.md");
    expect(index.privacyOf("Answers/A.md")).toBe("public");
    answer("Answers/B.md", ["[[Notes/Sleep]]"]);
    sync("Answers/B.md");
    expect(index.privacyOf("Answers/B.md")).toBe("public");
  });

  test("an index built again keeps a cite broken whose source went, also when cut short or built twice", () => {
    put("Notes/Sleep.md", "# Sleep\n\nThe gripper slept well. #health\n");
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    const cache = join(dir, `cache-${n++}`);
    const open = () => {
      index?.close();
      index = new SearchIndex(new Vault(root), cache);
    };
    /** An update whose parser reads notes another way: the next open builds the index again. */
    const updated = () => {
      index.db.prepare("update meta set v = '0' where k = 'parser'").run();
      open();
    };
    open();
    index.sync();
    expect(index.privacyOf("Answers/A.md")).toBe("private");
    gone("Notes/Sleep.md");
    sync("Notes/Sleep.md");
    put("Notes/Sleep.md", "# Sleep\n\nA different, public note.\n");
    sync("Notes/Sleep.md");
    expect(index.privacyOf("Answers/A.md")).toBe("unknown");

    updated();
    expect(index.brokenCites("Answers/A.md").size).toBe(0); // Nothing read yet: built from nothing.
    // Updated again before any note was read: the mark is still owed.
    updated();
    index.sync();
    expect(index.privacyOf("Notes/Sleep.md")).toBe("public");
    expect(index.privacyOf("Answers/A.md")).toBe("unknown");
    // And again, from marks a build has put back.
    updated();
    index.sync();
    expect(index.privacyOf("Answers/A.md")).toBe("unknown");
    // The cite taken out and written again binds it to the note there now, as before.
    answer("Answers/A.md", []);
    sync("Answers/A.md");
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    sync("Answers/A.md");
    expect(index.privacyOf("Answers/A.md")).toBe("public");
    updated();
    index.sync();
    expect(index.privacyOf("Answers/A.md")).toBe("public");
  });

  test("marks a build by another connection still owes are read by one open since before it", () => {
    put("Notes/Sleep.md", "# Sleep\n\nThe gripper slept well. #health\n");
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    const cache = join(dir, `cache-${n++}`);
    index.close();
    index = new SearchIndex(new Vault(root), cache);
    index.sync();
    // As an index made before this table was, and read once so.
    index.db.exec("drop table owed_cites");
    index.close();
    index = new SearchIndex(new Vault(root), cache);
    put("Notes/Other.md", "# Other\n");
    sync("Notes/Other.md");
    gone("Notes/Sleep.md");
    sync("Notes/Sleep.md");
    put("Notes/Sleep.md", "# Sleep\n\nA different, public note.\n");
    index.db.prepare("update meta set v = '0' where k = 'parser'").run();
    const other = new SearchIndex(new Vault(root), cache);
    try {
      index.sync();
      expect(index.privacyOf("Answers/A.md")).toBe("unknown");
    } finally {
      other.close();
    }
  });

  test("an index from before cites were kept as written is built again, once", () => {
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    const cache = join(dir, `cache-${n++}`);
    index.close();
    index = new SearchIndex(new Vault(root), cache);
    index.sync();
    index.db.exec(
      "alter table answer_cites drop column cite; drop table owed_cites; update meta set v = '0' where k = 'parser'",
    );
    index.close();
    index = new SearchIndex(new Vault(root), cache);
    index.sync();
    expect(index.brokenCites("Answers/A.md").size).toBe(0);
  });

  test("a build that cannot read the broken cites stops, and leaves the index as it was", () => {
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    const cache = join(dir, `cache-${n++}`);
    index.close();
    index = new SearchIndex(new Vault(root), cache);
    index.sync();
    gone("Notes/Sleep.md");
    sync("Notes/Sleep.md");
    const marks = index.brokenCites("Answers/A.md").size;
    expect(marks).toBe(1);
    // A table that is there and cannot be read: a view of nothing in its place.
    index.db.exec(
      "drop table owed_cites; create view owed_cites as select path, cite from not_there; update meta set v = '0' where k = 'parser'",
    );
    index.close();
    expect(() => new SearchIndex(new Vault(root), cache)).toThrow(/not_there/);
    const left = new Database(join(cache, "index.db"), { readonly: true });
    expect(left.prepare("select count(*) as n from answer_cites where broken = 1").get()).toEqual({
      n: marks,
    });
    left.close();
  });

  test("an answer moved keeps its broken cites (Codex recheck #2)", () => {
    answer("Answers/A.md", ["[[Notes/Sleep]]"], "The moved gripper answer.");
    fresh();
    gone("Notes/Sleep.md");
    sync("Notes/Sleep.md");
    put("Notes/Sleep.md", "# Sleep\n\nA different, public note.\n");
    sync("Notes/Sleep.md");
    expect(index.privacyOf("Answers/A.md")).toBe("unknown");
    // Moved as it is, outside Pompom: the index knows it by its words and continues it.
    gone("Answers/A.md");
    answer("Archive/A.md", ["[[Notes/Sleep]]"], "The moved gripper answer.");
    expect(index.sync().moved).toBe(1);
    expect(index.privacyOf("Archive/A.md")).toBe("unknown");
  });

  test("an answer moved in the same sync as its source went keeps that cite broken (Codex recheck 2)", () => {
    answer("Answers/A.md", ["[[Notes/Sleep]]"], "The moved gripper answer.");
    fresh();
    expect(index.privacyOf("Answers/A.md")).toBe("public");
    // Both moved outside Pompom, and taken in by one sync: the source into Private.
    gone("Answers/A.md");
    answer("Archive/A.md", ["[[Notes/Sleep]]"], "The moved gripper answer.");
    gone("Notes/Sleep.md");
    put("Private/Sleep.md", "# Sleep\n\nThe gripper slept well.\n");
    index.sync();
    // A public note made later where the source was never stands in for it.
    put("Notes/Sleep.md", "# Sleep\n\nA different, public note.\n");
    index.sync();
    expect(index.privacyOf("Archive/A.md")).toBe("unknown");
  });

  test("an edit of a public answer does not count the vault's folders again (Codex recheck #1)", () => {
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    fresh();
    expect(index.privacyOf("Answers/A.md")).toBe("public");
    // The first edit after a full build counts the folders again, whatever the note: the next is measured.
    answer("Answers/A.md", ["[[Notes/Sleep]]"], "The gripper answer, its words edited once.");
    sync("Answers/A.md");
    const prepare = vi.spyOn(index.db, "prepare");
    answer("Answers/A.md", ["[[Notes/Sleep]]"], "The gripper answer, its words edited.");
    sync("Answers/A.md");
    const recounts = prepare.mock.calls.filter(([sql]) => /then 0 else 1 end side/.test(sql));
    prepare.mockRestore();
    expect(recounts).toEqual([]);
    expect(index.privacyOf("Answers/A.md")).toBe("public");
  });

  test("a namesake nearer the answer never stands in for the cited path", () => {
    answer("Answers/A.md", ["[[Sleep]]"]);
    put("Sleep.md", "# Sleep\n\nPrivate at the root. #health\n");
    put("Answers/Sleep.md", "# Sleep\n\nA public namesake beside the answer.\n");
    fresh();
    expect(index.privacyOf("Answers/A.md")).toBe("private");
  });

  test("a note and a file whose names differ only by .md are unknown", () => {
    put("Reports/Report.pdf", "%PDF-1.4\n");
    put("Reports/Report.pdf.md", "# Report\n\nPrivate notes on it. #health\n");
    answer("Answers/A.md", ["[[Reports/Report.pdf]]"]);
    put("Notes/Embeds.md", "# Embeds\n\n![[Reports/Report.pdf]]\n");
    fresh();
    expect(index.privacyOf("Answers/A.md")).toBe("unknown");
  });

  test("through a chain, and a cycle loosens again when its source is untagged", () => {
    put("Notes/Sleep.md", "# Sleep\n\nPrivate. #health\n");
    answer("Answers/First.md", ["[[Notes/Sleep]]"]);
    answer("Answers/Second.md", ["[[Answers/First]]"]);
    answer("Answers/P.md", ["[[Answers/Q]]", "[[Notes/Sleep]]"]);
    answer("Answers/Q.md", ["[[Answers/P]]"]);
    fresh();
    for (const p of ["First", "Second", "P", "Q"])
      expect(index.privacyOf(`Answers/${p}.md`)).toBe("private");
    put("Notes/Sleep.md", "# Sleep\n\nPublic again.\n");
    sync("Notes/Sleep.md");
    for (const p of ["First", "Second", "P", "Q"])
      expect(index.privacyOf(`Answers/${p}.md`)).toBe("public");
  });

  test("an answer without trusted cites is unknown; one that drew on no note is not", () => {
    put("Answers/NoCites.md", "---\nkind: answer\ncites_version: 2\n---\n\nWords.\n");
    put("Answers/Old.md", '---\nkind: answer\ncites:\n  - "[[Notes/Sleep]]"\n---\n\nWords.\n');
    answer("Answers/Plain.md", ["Notes/Sleep"]);
    answer("Answers/None.md", []);
    fresh();
    expect(index.privacyOf("Answers/NoCites.md")).toBe("unknown");
    expect(index.privacyOf("Answers/Old.md")).toBe("unknown");
    expect(index.privacyOf("Answers/Plain.md")).toBe("unknown");
    expect(index.privacyOf("Answers/None.md")).toBe("public");
  });

  test("the kind is read as the parser reads it, however the properties are written", () => {
    put("Notes/Sleep.md", "# Sleep\n\nPrivate. #health\n");
    const cites = 'cites_version: 2\ncites:\n  - "[[Notes/Sleep]]"\n';
    put("Answers/Space.md", `--- \nkind: answer\n${cites}---\n\nWords.\n`);
    put("Answers/Escape.md", `---\nkind: "\\u0061nswer"\n${cites}---\n\nWords.\n`);
    put(
      "Answers/Crlf.md",
      `---\r\nkind: answer\r\n${cites.replaceAll("\n", "\r\n")}---\r\n\r\nWords.\r\n`,
    );
    fresh();
    for (const p of ["Space", "Escape", "Crlf"])
      expect([p, index.privacyOf(`Answers/${p}.md`)]).toEqual([p, "private"]);
  });

  test("the private tags changed: answers follow their sources", () => {
    put("Notes/Sleep.md", "# Sleep\n\nWords. #dreams\n");
    answer("Answers/A.md", ["[[Notes/Sleep]]"]);
    fresh();
    expect(index.privacyOf("Answers/A.md")).toBe("public");
    put("pompom.yaml", "version: 1\nprivate_tags: [health, dreams]\n");
    sync("pompom.yaml");
    expect(index.privacyOf("Answers/A.md")).toBe("private");
  });

  test("a cited PDF the index holds as not current leaves the answer unknown, even with a public referrer", () => {
    put("Files/Scan.pdf", "%PDF-1.4\n");
    put("Notes/Public scan.md", "# Scan\n\n![[Files/Scan.pdf]]\n");
    answer("Answers/A.md", ["[[Files/Scan.pdf]]"]);
    fresh();
    expect(index.privacyOf("Answers/A.md")).toBe("public");
    // An interrupted change or a failed read marks the file not current.
    index.db.prepare("insert into failed values (?)").run("Files/Scan.pdf");
    answer("Answers/A.md", ["[[Files/Scan.pdf]]"], "The answer, edited.");
    sync("Answers/A.md");
    expect(index.privacyOf("Answers/A.md")).not.toBe("public");
  });

  test("an answer's link never makes a PDF public, so a PDF only private notes embed keeps it back", () => {
    put("Files/Scan.pdf", "%PDF-1.4\n");
    put("Notes/Private scan.md", "# Scan\n\n![[Files/Scan.pdf]] #health\n");
    answer("Answers/A.md", ["[[Files/Scan.pdf]]"], "From the scan.\n\n![[Files/Scan.pdf]]");
    fresh();
    expect(index.attachmentPrivacy("Files/Scan.pdf")).toBe("private");
    expect(index.privacyOf("Answers/A.md")).not.toBe("public");
    // A public note embedding it makes both public.
    put("Notes/Public scan.md", "# Scan\n\n![[Files/Scan.pdf]]\n");
    sync("Notes/Public scan.md");
    expect(index.attachmentPrivacy("Files/Scan.pdf")).toBe("public");
    expect(index.privacyOf("Answers/A.md")).toBe("public");
  });
});
