// A table found by search is quoted as the row holding the match, as its label and value pairs,
// never pipes (whole-kind check K6, from the user's 23 November 2026 screenshot). The index's own tables
// say a paragraph is one, so a table with no rows, or a row not lining up, is still read as words.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { matchesInNote, type Quote, search } from "./search.ts";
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

/** A passage as a screen shows it. */
const shownOf = (q: Quote | undefined) => q?.shown ?? q;
const passageOf = (query: string, path: string) =>
  shownOf(search(index, query, { limit: 10 }).find((r) => r.path === path)?.passage);

test("the matching row reads as its pairs, highlight on the value, other rows left out", () => {
  const p = passageOf("Riverside", "Visits.md");
  expect(p?.text).toBe("Who Elena · When Tuesday · Where Riverside");
  const [s, e] = p?.highlights[0] ?? [0, 0];
  expect(p?.text.slice(s, e)).toBe("Riverside");
  const inside = shownOf(matchesInNote(index, "Riverside", "Visits.md").matches[0]);
  expect(inside?.text).toBe("Who Elena · When Tuesday · Where Riverside");
});

test("a table with no rows, and a row not lining up, never show pipes", () => {
  expect(passageOf("Wingspan", "Header.md")?.text).toBe("Plumage · Wingspan");
  expect(passageOf("Quokka", "Ragged.md")?.text).toBe("Quokka · one · extra");
});

test("a paragraph of prose with a pipe is quoted as written", () => {
  expect(passageOf("Marmalade", "Prose.md")?.text).toContain("the | pipe");
});

test("found by a repeat's id at the end of a long row, the passage is cut there, not at its start", () => {
  const long = "word ".repeat(60).trim();
  writeFileSync(
    join(vault, "Long.md"),
    `# Long\n\n| A | B |\n| --- | --- |\n| ${long} | Bins 🔁 every Monday · m5n6p7 · 2026-12-14 |\n`,
  );
  index.sync();
  const text = passageOf("m5n6p7", "Long.md")?.text ?? "";
  expect(text).toContain("↻ every Monday");
  expect(text).not.toContain("m5n6p7");
});

test("a match in a long header and one in a row: the words marked in the note are the row's", () => {
  const wide = "Column of many words ".repeat(12).trim();
  writeFileSync(
    join(vault, "Wide.md"),
    `# Wide\n\n| Status | ${wide} |\n| --- | --- |\n| Dormant | x |\n| Pendent | y |\n`,
  );
  index.sync();
  const q = search(index, "status pendent", { limit: 10 }).find(
    (r) => r.path === "Wide.md",
  )?.passage;
  expect(q?.highlights.map(([s, e]) => q.text.slice(s, e))).toContain("Pendent");
});
