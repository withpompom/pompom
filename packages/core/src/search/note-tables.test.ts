import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { SearchIndex } from "./store.ts";

// The index's list of each note's tables (docs/smart-table-plan.md, step 6), kept per changed note.
const temps: string[] = [];
const stores: SearchIndex[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});
const make = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-note-tables-"));
  temps.push(dir);
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  const vault = new Vault(root);
  const store = new SearchIndex(vault, join(dir, "cache"));
  stores.push(store);
  store.sync();
  return { root, store };
};

const TWO = [
  "---",
  "tags: [home]",
  "---",
  "# Home",
  "",
  "| Room | Paint |",
  "| :-- | --: |",
  "| Hall | White |",
  "| Study | Green |",
  "",
  "## Garden",
  "",
  "> | Plant |",
  "> | - |",
  "> | Rose |",
  "",
].join("\r\n");

test("each table of a note: its place, line, heading, columns and rows; one column and quoted too", () => {
  const { store } = make({
    "Home.md": TWO,
    "Plain.md": "---\ntitle: x\n---\n\nNo table | here.\n\n---\n",
  });
  expect(store.tables()).toEqual([
    {
      path: "Home.md",
      title: "Home",
      table: 1,
      line: 6,
      heading: "Home",
      columns: ["Room", "Paint"],
      rows: 2,
    },
    {
      path: "Home.md",
      title: "Home",
      table: 2,
      line: 13,
      heading: "Garden",
      columns: ["Plant"],
      rows: 1,
    },
  ]);
});

test("a changed note's tables follow its words, and go with it", () => {
  const { root, store } = make({ "Home.md": TWO });
  writeFileSync(join(root, "Home.md"), "| A | B | C |\n| - | - | - |\n");
  store.sync();
  expect(store.tables()).toEqual([
    { path: "Home.md", title: "Home", table: 1, line: 1, columns: ["A", "B", "C"], rows: 0 },
  ]);
  writeFileSync(join(root, "Home.md"), "No tables now.\n");
  store.sync();
  expect(store.tables()).toEqual([]);
  writeFileSync(join(root, "Home.md"), TWO);
  store.sync();
  expect(store.tables()).toHaveLength(2);
  unlinkSync(join(root, "Home.md"));
  store.sync();
  expect(store.tables()).toEqual([]);
  expect(store.db.prepare("select count(*) n from note_tables").get()).toEqual({ n: 0 });
});

test("found by every word of the title, heading or path, closest first, accents and case aside", () => {
  const { store } = make({
    "Café list.md": "## Ideas\n\n| Name |\n| - |\n| Flat white |\n",
    "Lists/Renewals.md": "| Name |\n| - |\n",
    "Old renewals archive.md": "## Renewals\n\n| Name |\n| - |\n",
  });
  expect(store.tables("CAFE").map((t) => t.path)).toEqual(["Café list.md"]);
  expect(store.tables("lists").map((t) => t.path)).toEqual(["Lists/Renewals.md"]);
  // Equal names first (the title "Renewals", the heading "Renewals"), then those that only hold it.
  const r = store.tables("renewals").map((t) => t.path);
  expect(r).toHaveLength(2);
  expect(r).toEqual(expect.arrayContaining(["Lists/Renewals.md", "Old renewals archive.md"]));
  expect(store.tables("renewals archive").map((t) => t.path)).toEqual(["Old renewals archive.md"]);
  expect(store.tables("nothing like it")).toEqual([]);
});
