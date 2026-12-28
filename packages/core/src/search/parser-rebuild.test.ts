// An index an earlier Pompom left, its parser older, is built again from the notes: nothing it alone
// knew is lost, and while it is being built no other connection reads a private note, answer or file
// as public (24 December 2026; 0.1.0 left parser 8, 0.1.1 leaves 10).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { LinkResolver } from "../links/resolve.ts";
import { Vault } from "../vault/vault.ts";
import { SearchIndex } from "./store.ts";

const temps: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const answer = (cite: string) =>
  `---\nkind: answer\ncites_version: 2\ncites: ["[[${cite}]]"]\n---\n# Answer\n\nWhat the note says.\n`;
const files: Record<string, string> = {
  "pompom.yaml": "version: 1\nprivate_tags: [health]\n",
  "Home.md": "# Home\n\n[open](A/open.csv) and [[Notes/Topic]]\n",
  "Notes/Topic.md": "# Topic\n\nOpen words.\n",
  // Private by its tag, and it shows two files with one last name.
  "Clinic.md": '[a](A/p.csv)\n\n<a href="B/p.csv">b</a>\n\n![[B/scan.csv]] #health\n',
  "Answers/Private.md": answer("Clinic"),
  "Answers/Broken.md": answer("Notes/Gone"),
  "Notes/Gone.md": "# Gone\n",
  "A/open.csv": "1",
  "A/p.csv": "1",
  "B/p.csv": "2",
  "B/scan.csv": "4",
};
const HIDDEN_FILES = ["A/p.csv", "B/p.csv", "B/scan.csv"];
const HIDDEN_NOTES = ["Clinic.md", "Answers/Private.md", "Answers/Broken.md"];

test.each(["8", "9"])("an index of parser %s is built again, whole and never open", (parser) => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-parser-rebuild-"));
  temps.push(dir);
  const root = join(dir, "vault");
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  for (const [p, t] of Object.entries(files)) put(p, t);
  const cache = join(dir, "cache");
  const open = () => new SearchIndex(new Vault(root), cache);
  const old = open();
  old.sync();
  old.setOrigin("Notes/Topic.md", "Folio", true);
  // The source of an answer went and another note took its path: only the index knows.
  rmSync(join(root, "Notes/Gone.md"));
  old.syncPaths(["Notes/Gone.md"]);
  put("Notes/Gone.md", "# Another note\n");
  old.syncPaths(["Notes/Gone.md"]);
  expect(old.privacyByKey("Answers/Broken.md")).toBe("unknown");
  // As that parser left it: one of the two files not among the links.
  old.db.prepare("delete from links where target = 'B/p.csv'").run();
  old.db.prepare("update meta set v = ? where k = 'parser'").run(parser);
  expect(old.attachmentPrivacy("B/p.csv")).toBe("public");
  old.close();

  const index = open();
  // Nothing read yet, so no row from before is left to answer from, and cites are still owed.
  expect(index.noteCount()).toBe(0);
  expect(index.db.prepare("select * from owed_cites").all()).toHaveLength(1);
  const other = open();
  let looks = 0;
  const look = () => {
    looks++;
    for (const f of HIDDEN_FILES) {
      expect([f, other.attachmentPrivacy(f)]).not.toEqual([f, "public"]);
      expect([f, other.attachmentLeaving(f)]).not.toEqual([f, "public"]);
    }
    for (const n of HIDDEN_NOTES) expect([n, other.privacyByKey(n)]).not.toEqual([n, "public"]);
  };
  look();
  const run = index.syncBegin();
  look();
  while (index.syncSlice(run, 0)) look();
  look();
  // Its end: every note is read, and its links are not resolved yet.
  const resolve = LinkResolver.prototype.resolve;
  let ending = 0;
  vi.spyOn(LinkResolver.prototype, "resolve").mockImplementation(function (
    this: LinkResolver,
    ...a
  ) {
    if (ending++ === 0) look();
    return resolve.apply(this, a);
  });
  index.syncEnd(run);
  vi.restoreAllMocks();
  look();
  expect(ending).toBeGreaterThan(0);
  expect(looks).toBeGreaterThan(8);

  for (const f of HIDDEN_FILES) expect([f, index.attachmentPrivacy(f)]).toEqual([f, "private"]);
  expect(index.attachmentPrivacy("A/open.csv")).toBe("public");
  expect(index.complete()).toBe(true);
  expect(index.privacyByKey("Clinic.md")).toBe("private");
  expect(index.privacyByKey("Answers/Private.md")).toBe("private");
  // What the vault cannot say again: the broken cite, handed over, and who made a note.
  expect(index.privacyByKey("Answers/Broken.md")).toBe("unknown");
  expect(index.brokenCites("Answers/Broken.md").size).toBe(1);
  expect(index.db.prepare("select * from owed_cites").all()).toEqual([]);
  expect(index.origin("Notes/Topic.md")).toEqual({ creator: "Folio", byYou: true });
  // The rest is as an index made new has it.
  const fresh = new SearchIndex(new Vault(root), join(dir, "fresh"));
  fresh.sync();
  const rows = (s: SearchIndex) => [
    s.db.prepare("select path, size, kind, folder, ftype from files order by path").all(),
    s.db.prepare("select path, title, tags, props, hash from notes order by path").all(),
    s.db
      .prepare(
        "select n.path, l.target, l.embed, l.source, l.key, l.dest, l.status from links l join notes n on n.id = l.src order by 1, 2, 3",
      )
      .all(),
    s.db
      .prepare(
        "select n.path, p.pos, p.text from paras p join notes n on n.id = p.note order by 1, 2",
      )
      .all(),
  ];
  expect(rows(index)).toEqual(rows(fresh));
  for (const s of [index, other, fresh]) s.close();
});
