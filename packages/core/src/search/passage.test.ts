// The passage a result shows (17 November 2026: a daily note found for "sell old" showed only
// "--"): where the words are in a heading and in no paragraph, the heading is the passage; where
// they are in no text at all, the first paragraph with words, never a line of dashes.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { search } from "./search.ts";
import { SearchIndex } from "./store.ts";

const root = mkdtempSync(join(tmpdir(), "pompom-passage-"));
const vault = join(root, "vault");
mkdirSync(join(vault, "Daily"), { recursive: true });
writeFileSync(
  join(vault, "Daily", "2026-11-16.md"),
  "--\n\nA slow start.\n\n## Sell old things\n\nThe bike, the desk and the lamp.\n",
);
writeFileSync(
  join(vault, "Daily", "2026-11-15.md"),
  "---\nmood: sell old\n---\n--\n\nQuiet day.\n",
);
writeFileSync(join(vault, "Plain.md"), "--\n\nNeed to sell old bikes this week.\n");
writeFileSync(
  join(vault, "Daily", "2026-11-14.md"),
  `${Array.from({ length: 21 }, () => "--").join("\n\n")}\n\nLate words.\n`,
);
writeFileSync(join(vault, "Lone.md"), "--\n\nIntro.\n\n## Sell old\n\n## Other\n\nText.\n");
writeFileSync(
  join(vault, "Sell old plans.md"),
  "--\n\nFirst line.\n\n## Sell old things\n\nBikes.\n",
);
writeFileSync(
  join(vault, "Repeat.md"),
  "--\n\n## Other\n\nEarlier.\n\n## Sell old\n\n## Other\n\nLater.\n",
);
writeFileSync(join(vault, "Listed.md"), "# Root\n\n- # Aside\n\n## Sell old\n\nItems.\n");
writeFileSync(join(vault, "Partial.md"), "--\n\n## Sell\n\nBackground.\n\n## Sell old\n\nGoods.\n");
writeFileSync(join(vault, "Mixed.md"), "--\n\n## 旧物\n\n甲。\n\n## 旧物 sell\n\n乙。\n");
writeFileSync(join(vault, "Flag.md"), "---\nmood: sell old\n---\n--\n\n🇮🇪\n");
writeFileSync(
  join(vault, "Daily", "2026-11-13.md"),
  "--\n# Sell Old Devices\n\n![](Attachments/trade-in.png)\n",
);
const index = new SearchIndex(new Vault(vault), join(root, "cache"));
index.sync();
afterAll(() => {
  index.close();
  rmSync(root, { recursive: true, force: true });
});

const passage = (path: string) => search(index, "sell old").find((r) => r.path === path)?.passage;

test("words only in a heading: the heading is the passage, its words lit, not the note's first line", () => {
  const p = passage("Daily/2026-11-16.md");
  expect(p?.text).toBe("Sell old things");
  expect(p?.highlights).toEqual([
    [0, 4],
    [5, 8],
  ]);
  expect(p?.headingPath).toEqual(["Sell old things"]);
});

test("words in no text: the first paragraph with words, never a line of dashes", () => {
  expect(passage("Daily/2026-11-15.md")?.text).toBe("Quiet day.");
});

test("words in a paragraph: that paragraph, as before", () => {
  expect(passage("Plain.md")?.text).toBe("Need to sell old bikes this week.");
});

const NOW = Date.parse("2026-11-17T12:00:00Z");
const day = (q: string, path: string) =>
  search(index, q, { now: NOW, zone: "Europe/London" }).find((r) => r.path === path)?.passage;

test("a day hit opens on its first paragraph with words, not a line of dashes", () => {
  expect(day("16 Nov", "Daily/2026-11-16.md")?.text).toBe("A slow start.");
});

test("a day note of nothing but dashes in its first twenty paragraphs still shows its opening", () => {
  expect(day("14 Nov", "Daily/2026-11-14.md")?.text).toBe("--");
});

test("a heading with no paragraph of its own: its own name as the trail, and no place of another paragraph", () => {
  const p = passage("Lone.md");
  expect(p?.text).toBe("Sell old");
  expect(p?.headingPath).toEqual(["Sell old"]);
  // No place of its own the index knows: the note opens at its words, not at another paragraph.
  expect(p?.line).toBe(0);
});

test("a title hit keeps the note's opening, not a heading that shares its words", () => {
  expect(passage("Sell old plans.md")?.text).toBe("First line.");
});

test("a lone heading between two of the same name never points back at the earlier one", () => {
  const p = passage("Repeat.md");
  expect(p?.text).toBe("Sell old");
  expect(p?.headingPath).toEqual(["Sell old"]);
  expect(p?.line).toBe(0);
});

test("a heading inside a list item does not change the trail of the heading found", () => {
  const p = passage("Listed.md");
  expect(p?.text).toBe("Sell old");
  expect(p?.headingPath).toEqual(["Root", "Sell old"]);
  expect(p?.line).toBe(7);
});

test("the heading holding all the words wins over an earlier one holding some, and says heading", () => {
  const r = search(index, "sell old").find((x) => x.path === "Partial.md");
  expect(r?.passage.text).toBe("Sell old");
  expect(r?.why).toBe("heading");
  const m = search(index, "旧物 sell").find((x) => x.path === "Mixed.md");
  expect(m?.passage.text).toBe("旧物 sell");
  expect(m?.why).toBe("heading");
});

test("a flag emoji counts as words", () => {
  expect(passage("Flag.md")?.text).toBe("🇮🇪");
});

test("The user's own shape: a dash line, a large heading, then only a picture (Mon 16 November 2026)", () => {
  const r = search(index, "sell old").find((x) => x.path === "Daily/2026-11-13.md");
  expect(r?.passage.text).toBe("Sell Old Devices");
  expect(r?.passage.highlights).toEqual([
    [0, 4],
    [5, 8],
  ]);
});
