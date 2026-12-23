// A table found by search is quoted as the row holding the match, as its label and value pairs,
// never pipes (whole-kind check K6, from the user's 23 November 2026 screenshot). The index's own tables
// say a paragraph is one, so a table with no rows, or a row not lining up, is still read as words.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { matchesInNote, search } from "./search.ts";
import { SearchIndex } from "./store.ts";

const root = mkdtempSync(join(tmpdir(), "pompom-table-passage-"));
const vault = join(root, "vault");
mkdirSync(vault, { recursive: true });
writeFileSync(
  join(vault, "Visits.md"),
  "# Visits\n\n| Who | When | Where |\n| --- | --- | --- |\n| Elena | Tuesday | Riverside |\n| Sam | Friday | Elsewhere |\n",
);
writeFileSync(join(vault, "Header.md"), "# Header\n\n| Plumage | Wingspan |\n| --- | --- |\n");
writeFileSync(
  join(vault, "Ragged.md"),
  "# Ragged\n\n| A | B |\n| --- | --- |\n| Quokka | one | extra |\n",
);
writeFileSync(join(vault, "Prose.md"), "# Prose\n\nKeep the | pipe in Marmalade prose.\n");
const index = new SearchIndex(new Vault(vault), join(root, "cache"));
index.sync();
afterAll(() => {
  index.close();
  rmSync(root, { recursive: true, force: true });
});

const passageOf = (query: string, path: string) =>
  search(index, query, { limit: 10 }).find((r) => r.path === path)?.passage;

test("the matching row reads as its pairs, highlight on the value, other rows left out", () => {
  const p = passageOf("Riverside", "Visits.md");
  expect(p?.text).toBe("Who Elena · When Tuesday · Where Riverside");
  const [s, e] = p?.highlights[0] ?? [0, 0];
  expect(p?.text.slice(s, e)).toBe("Riverside");
  const inside = matchesInNote(index, "Riverside", "Visits.md").matches[0];
  expect(inside?.text).toBe("Who Elena · When Tuesday · Where Riverside");
});

test("a table with no rows, and a row not lining up, never show pipes", () => {
  expect(passageOf("Wingspan", "Header.md")?.text).toBe("Plumage · Wingspan");
  expect(passageOf("Quokka", "Ragged.md")?.text).toBe("Quokka · one · extra");
});

test("a paragraph of prose with a pipe is quoted as written", () => {
  expect(passageOf("Marmalade", "Prose.md")?.text).toContain("the | pipe");
});
