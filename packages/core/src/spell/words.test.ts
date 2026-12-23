// Your words for spelling (docs/spelling-plan.md, section 6): counted per note, only from your own
// prose, and added up for whoever asks, so a private note never changes a restricted caller's answer.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { noteEmoji, noteWords } from "./words.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-spell-words-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function vaultWith(name: string, files: Record<string, string>) {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "pompom.yaml"), "version: 1\n");
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  const index = new SearchIndex(new Vault(root), join(dir, `${name}-cache`));
  index.sync();
  return { root, index };
}

describe("your words, counted (section 6)", () => {
  test("a name mid-sentence in two notes, any word in three, a title's words: known", () => {
    const { index } = vaultWith("counts", {
      "One.md": "We met Wenjie today. The graphalogy notes grew.",
      "Two.md": "Later Wenjie wrote back. More graphalogy here.",
      "Three.md": "Still graphalogy, and Zorblat once.",
      "Kestrelwing.md": "A note named for a bird.",
    });
    const known = index.spellKnown(["wenjie", "graphalogy", "zorblat", "kestrelwing"], false);
    expect([...known].sort()).toEqual(["graphalogy", "kestrelwing", "wenjie"]);
  });

  test("a capital at a sentence's start is not a name; code, clips and agents' notes do not count", () => {
    const { index } = vaultWith("not-yours", {
      "A.md": "Florbix starts here.\n\n`florbix` in code",
      "B.md": "Florbix starts again.",
      "Clip.md": "---\nsource: https://example.com\n---\nQuixotal quixotal quixotal",
      "Clip 2.md": "---\nsource: https://example.com\n---\nQuixotal",
      "Clip 3.md": "---\nsource: https://example.com\n---\nQuixotal",
      "Answer.md": "---\ncreated_by: claude\n---\nWe saw Brindle and Brindle.",
      "Answer 2.md": "---\ncreated_by: claude\n---\nThen Brindle came.",
      "Inbox/Captured.md": "Then Brindle came.",
    });
    expect(index.spellKnown(["florbix", "quixotal", "brindle"], false).size).toBe(0);
  });

  test("a repeated typo never becomes a word", () => {
    const { index } = vaultWith("slips", {
      "A.md": "I recieve mail.",
      "B.md": "I recieve more.",
      "C.md": "We recieve it.",
    });
    expect(index.spellKnown(["recieve"], false).size).toBe(0);
  });

  test("a restricted caller is answered from public notes only, and follows a move into Private at once", () => {
    const { root, index } = vaultWith("audience", {
      "Private/A.md": "Then Yolandine called.",
      "Private/B.md": "Again Yolandine called.",
      "Public.md": "We met Quillford. Then Quillford again.",
      "Public 2.md": "And Quillford came by.",
    });
    expect(index.spellKnown(["yolandine"], false).has("yolandine")).toBe(true);
    expect(index.spellKnown(["yolandine"], true).size).toBe(0);
    expect(index.spellNear("Yolandime", true).has("Yolandine")).toBe(false);
    expect(index.spellNear("Yolandime", false).has("Yolandine")).toBe(true);
    expect(index.spellKnown(["quillford"], true).has("quillford")).toBe(true);
    // Moved into Private: gone for the restricted caller with the next sync.
    mkdirSync(join(root, "Private"), { recursive: true });
    renameSync(join(root, "Public 2.md"), join(root, "Private/Public 2.md"));
    index.sync();
    expect(index.spellKnown(["quillford"], true).size).toBe(0);
    expect(index.spellKnown(["quillford"], false).has("quillford")).toBe(true);
  });

  // This fixture needs POSIX permission bits; Windows uses access lists.
  test.skipIf(process.platform === "win32")(
    "a note that cannot be read counts for no restricted caller, its rows marked so (Codex recheck)",
    () => {
      const { root, index } = vaultWith("failed", {
        "A.md": "We met Grendolyn. Then Grendolyn left.",
        "B.md": "Later Grendolyn came.",
      });
      expect(index.spellKnown(["grendolyn"], true).has("grendolyn")).toBe(true);
      const file = join(root, "B.md");
      writeFileSync(file, "Later Grendolyn came again.");
      utimesSync(file, new Date(), new Date(Date.now() + 5000));
      chmodSync(file, 0o000);
      try {
        index.sync();
        const pub = index.db
          .prepare(
            "select max(s.pub) p from spell_words s join notes n on n.id = s.note where n.path = 'B.md'",
          )
          .get() as { p: number | null };
        expect(pub.p ?? 0).toBe(0);
        expect(index.spellKnown(["grendolyn"], true).size).toBe(0);
      } finally {
        chmodSync(file, 0o644);
      }
    },
  );

  test("completion by prefix and the note's own words", () => {
    const { index } = vaultWith("prefix", {
      "A.md": "Philosophy and philosophers, philosophy again.",
      "B.md": "More philosophy.",
    });
    expect(index.spellPrefix("philo", false)[0]?.word.toLowerCase()).toBe("philosophy");
    expect(index.spellNoteWords("A.md", false).has("philosophers")).toBe(true);
  });

  test("a word whose public rows went is not offered, whatever its total says (Codex, step 4)", () => {
    const { index } = vaultWith("prefix-gone", {
      "A.md": "Philosophy and philosophy, philosophy again.",
      "B.md": "Philosophers once.",
    });
    const words = () => index.spellPrefix("philo", true, 3).map((c) => c.word.toLowerCase());
    expect(words()).toEqual(["philosophy", "philosophers"]);
    // As another process sees it between the two reads: a total left with no row behind it.
    index.db.exec("delete from spell_words where wk = 'philosophers'");
    index.db.exec("insert or replace into spell_total_pub values ('philosophers', 99)");
    expect(words()).toEqual(["philosophy"]);
  });

  test("a note linked from more than 1,000 others takes 1,000 of them into its context, by path", () => {
    const files: Record<string, string> = { "Hub.md": "The hub." };
    for (let i = 0; i < 1005; i++) files[`Many/N${String(i).padStart(4, "0")}.md`] = "[[Hub]]";
    const { index } = vaultWith("hub", files);
    const context = index.phraseContext("Hub.md", false).map((m) => m.path);
    expect(context).toHaveLength(1000);
    expect(context[0]).toBe("Many/N0000.md");
    expect(context.at(-1)).toBe("Many/N0999.md");
  });
});

test("a note written with CRLF line breaks counts its emoji and words where they are (Codex review)", () => {
  const source = "a\r\n\r\nThe rocket 🚀 went up.\r\n\r\nAgain 🚀 and Zorvane.\r\n";
  const note = parseNote("Crlf.md", source);
  expect(Object.fromEntries(noteEmoji(note, source))).toEqual({ "🚀": 2 });
  expect(noteWords(note, source).map((w) => w.key)).toContain("zorvane");
});
