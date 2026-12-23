// Part C2c of the save-wait plan (docs/save-wait-step3-plan.md): a note read again writes only the
// spelling rows that changed, and ends with exactly the rows and totals a fresh index has.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { SearchIndex } from "./store.ts";

const temps: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "pompom-c2c-"));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

let tick = 1_700_000_000;
function put(root: string, p: string, text: string) {
  mkdirSync(join(root, p, ".."), { recursive: true });
  writeFileSync(join(root, p), text);
  tick += 10;
  utimesSync(join(root, p), tick, tick);
}

/** The spelling rows and totals, by note path (ids differ between two indexes). */
function spelling(index: SearchIndex) {
  return {
    rows: index.db
      .prepare(
        `select n.path, s.wk, s.wp, s.w, s.uses, s.mid, s.named, s.pub from spell_words s
         join notes n on n.id = s.note order by n.path, s.wk`,
      )
      .all(),
    total: index.db.prepare("select wk, uses from spell_total order by wk").all(),
    pub: index.db.prepare("select wk, uses from spell_total_pub order by wk").all(),
  };
}

function counted(index: SearchIndex) {
  index.db.exec(`
    create temp table if not exists spell_writes(n integer);
    delete from spell_writes; insert into spell_writes values (0);
    create temp trigger if not exists spell_w_ins after insert on main.spell_words begin update spell_writes set n = n + 1; end;
    create temp trigger if not exists spell_w_del after delete on main.spell_words begin update spell_writes set n = n + 1; end;
    create temp trigger if not exists spell_w_upd after update on main.spell_words begin update spell_writes set n = n + 1; end;`);
  return () => (index.db.prepare("select n from spell_writes").get() as { n: number }).n;
}

const LONG =
  "# Garden notes\n\nThe quince tree flowered early this spring, and the medlar followed. " +
  "Rhubarb, sorrel and lovage came back; the artichokes did not. Mulched the asparagus bed " +
  "with seaweed, and sowed parsnips, salsify and scorzonera in the long border.\n";

test("a word added to a long note writes its own row, not every row again", () => {
  const root = temp();
  put(root, "Garden.md", LONG);
  const index = new SearchIndex(new Vault(root), join(temp(), "cache"));
  index.sync();
  const rows = (index.db.prepare("select count(*) n from spell_words").get() as { n: number }).n;
  expect(rows).toBeGreaterThan(20);
  const writes = counted(index);
  put(root, "Garden.md", `${LONG}\nAlso cardoons.\n`);
  index.syncPaths(["Garden.md"]);
  // "also" and "cardoons": two new rows (and nothing else rewritten).
  expect(writes()).toBeLessThanOrEqual(3);
});

test("after edits of every kind, the rows and totals are exactly a fresh index's", () => {
  const root = temp();
  put(root, "Garden.md", LONG);
  put(root, "Kitchen.md", "# Kitchen\n\nQuince jelly and medlar cheese; rhubarb crumble.\n");
  put(root, "Private/Diary.md", "# Diary\n\nQuince again, and the medlar.\n");
  const index = new SearchIndex(new Vault(root), join(temp(), "cache"));
  index.sync();
  const steps: [string, string][] = [
    // Words added, counted again (uses), and gone.
    ["Garden.md", LONG.replace("the artichokes did not", "the artichokes did not; quince quince")],
    ["Kitchen.md", "# Kitchen\n\nQuince jelly; rhubarb crumble.\n"],
    // The same word written another way (its key kept, its spelling changed).
    ["Kitchen.md", "# Kitchen\n\nQUINCE jelly; Rhubarb crumble.\n"],
    // A word moved into the title (named).
    ["Kitchen.md", "# Rhubarb kitchen\n\nQUINCE jelly; crumble.\n"],
    // Made private by a tag the policy does not know, then by the folder: pub changes.
    ["Kitchen.md", "---\ntags: [secret]\n---\n# Rhubarb kitchen\n\nQUINCE jelly; crumble.\n"],
    ["Private/Diary.md", "# Diary\n\nQuince again, and the medlar, and lovage.\n"],
    // Emptied, then words again.
    ["Garden.md", "# Garden notes\n"],
    ["Garden.md", LONG],
  ];
  for (const [p, text] of steps) {
    put(root, p, text);
    index.syncPaths([p]);
    const fresh = new SearchIndex(new Vault(root), join(temp(), "cache"));
    fresh.sync();
    expect(spelling(index), `after writing ${p}`).toEqual(spelling(fresh));
    fresh.close();
  }
});

test("a note made private by its tag and public again keeps rows, totals and pub marks as a fresh index's", () => {
  const root = temp();
  put(root, "pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  put(root, "Garden.md", LONG);
  put(root, "Kitchen.md", "# Kitchen\n\nQuince jelly and medlar cheese. See [[Garden notes]].\n");
  const index = new SearchIndex(new Vault(root), join(temp(), "cache"));
  index.sync();
  const marks = (i: SearchIndex) => ({
    ...spelling(i),
    links: i.db.prepare("select path, link_pub from notes order by path").all(),
    aliases: i.db
      .prepare(
        "select n.path, a.pub from note_aliases a join notes n on n.id = a.note order by n.path, a.pub",
      )
      .all(),
  });
  const steps: [string, string][] = [
    // A private tag on a public note, with its words kept: every kept row's pub goes to 0.
    ["Garden.md", `---\naliases: [Plot]\n---\n${LONG}\n#secret\n`],
    // A word added while private.
    ["Garden.md", `---\naliases: [Plot]\n---\n${LONG}\nAlso cardoons. #secret\n`],
    // The tag taken off again: pub back to 1.
    ["Garden.md", `---\naliases: [Plot]\n---\n${LONG}\nAlso cardoons.\n`],
    // Properties that cannot be read: the note is unknown, so not public.
    ["Garden.md", `---\naliases: [Plot\n---\n${LONG}\nAlso cardoons.\n`],
    ["Garden.md", LONG],
  ];
  let sawPrivate = false;
  for (const [p, text] of steps) {
    put(root, p, text);
    index.syncPaths([p]);
    const fresh = new SearchIndex(new Vault(root), join(temp(), "cache"));
    fresh.sync();
    const now = marks(index);
    expect(now, `after writing ${p}: ${text.slice(-30)}`).toEqual(marks(fresh));
    if ((now.rows as { path: string; pub: number }[]).some((r) => r.path === p && r.pub === 0))
      sawPrivate = true;
    fresh.close();
  }
  expect(sawPrivate).toBe(true);
});
