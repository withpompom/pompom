// Part C2 of the save-wait plan (docs/save-wait-step3-plan.md): notes the watcher names again with
// nothing changed are not read again, and the names index makes a note's names cheap to drop.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { search } from "./search.ts";
import { SearchIndex } from "./store.ts";

const temps: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "pompom-c2-"));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// A whole second, so a time put back with utimes is the time the index holds to the last digit.
const T = 1_700_000_000;

function vaultWith(files: Record<string, string>) {
  const root = temp();
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), text);
    utimesSync(join(root, p), T, T);
  }
  const index = new SearchIndex(new Vault(root), join(temp(), "cache"));
  index.sync();
  return { root, index };
}

const changes = (index: SearchIndex) =>
  (index.db.prepare("select total_changes() n").get() as { n: number }).n;

test("200 notes named again with nothing changed write nothing", () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 200; i++)
    files[`Folder/Note ${i}.md`] =
      `# Note ${i}\n\nSome words about apples and pears, number ${i}.\n`;
  const { index } = vaultWith(files);
  const before = changes(index);
  expect(index.syncPaths(Object.keys(files)).failed).toEqual([]);
  expect(changes(index) - before).toBe(0);
  expect((index.db.prepare("select count(*) n from notes").get() as { n: number }).n).toBe(200);
  expect(search(index, "apples").length).toBeGreaterThan(0);
});

test("a note whose words changed under the same size and time is read again", () => {
  const { root, index } = vaultWith({ "A.md": "# A\n\nthe word walrus here\n" });
  expect(search(index, "walrus").length).toBe(1);
  writeFileSync(join(root, "A.md"), "# A\n\nthe word ferret here\n");
  // Same length: "walrus" and "ferret" are both six letters.
  utimesSync(join(root, "A.md"), T, T);
  index.syncPaths(["A.md"]);
  expect(search(index, "ferret").length).toBe(1);
  expect(search(index, "walrus").length).toBe(0);
});

test("a note marked not current is read again even when unchanged", () => {
  const { index } = vaultWith({ "B.md": "# B\n\nplain words\n" });
  index.db.prepare("insert into failed values (?)").run("B.md");
  index.syncPaths(["B.md"]);
  expect(index.db.prepare("select 1 from failed where path = ?").get("B.md")).toBeUndefined();
});

test("another file named again still has its bytes checked afresh", () => {
  const { index } = vaultWith({ "doc.pdf": "%PDF-1.4 not really", "C.md": "# C\n" });
  index.db.prepare("update files set hash = 'h' where path = 'doc.pdf'").run();
  index.syncPaths(["doc.pdf"]);
  expect(
    (index.db.prepare("select hash from files where path = 'doc.pdf'").get() as { hash: unknown })
      .hash,
  ).toBeNull();
});

test("a note's names are dropped through an index, not a scan of every name", () => {
  const { index } = vaultWith({ "D.md": "# D\n" });
  const plan = index.db.prepare("explain query plan delete from names where note = ?").all(1) as {
    detail: string;
  }[];
  expect(plan.map((r) => r.detail).join(" ")).toMatch(/USING (COVERING )?INDEX names_note/);
});

test("a saved answer named again is always read again: its standing follows its sources", () => {
  const { index } = vaultWith({
    "Source.md": "# Source\n\nfacts\n",
    "Answers/Q.md":
      '---\nkind: answer\ncites:\n  - "[[Source]]"\ncites_version: 2\n---\n\nThe answer, from [[Source]].\n',
  });
  const before = changes(index);
  index.syncPaths(["Answers/Q.md"]);
  expect(changes(index) - before).toBeGreaterThan(0);
});

test("a note indexed while Pompom's records could not be read is read again when named", () => {
  const root = temp();
  writeFileSync(join(root, "E.md"), "# E\n\nwords\n");
  utimesSync(join(root, "E.md"), T, T);
  const cache = join(temp(), "cache");
  mkdirSync(cache, { recursive: true });
  // Records there but unreadable: who made the note cannot be told this time.
  writeFileSync(join(cache, "records.db"), "not a database");
  const first = new SearchIndex(new Vault(root), cache);
  first.sync();
  first.close();
  // The records readable again (here: none at all), after a restart: the mark was kept.
  rmSync(join(cache, "records.db"));
  const index = new SearchIndex(new Vault(root), cache);
  let before = changes(index);
  index.syncPaths(["E.md"]);
  expect(changes(index) - before).toBeGreaterThan(0);
  // Read with the records, the note is as indexed: named again, it is skipped.
  before = changes(index);
  index.syncPaths(["E.md"]);
  expect(changes(index) - before).toBe(0);
});
