// Gate 1b, check 3, without a model: how many of the 20 questions find an expected passage among
// the passages Ask would send, from the question alone. Retrieval's ceiling, measured for free
// before the paid gate run. Not a pass or fail on its own: it is reported, and kept from sliding.
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { queriesFor } from "../../packages/core/src/models/ask.ts";
import { send } from "../../packages/core/src/privacy/boundary.ts";
import { SearchIndex } from "../../packages/core/src/search/store.ts";
import { Vault } from "../../packages/core/src/vault/vault.ts";
import { rawParagraph } from "./paragraphs.ts";

interface Question {
  id: string;
  question: string;
  expected: { path: string; quote: string }[];
}
const file = JSON.parse(readFileSync(join(import.meta.dirname, "ask-questions.json"), "utf8")) as {
  questions: Question[];
};

const dir = mkdtempSync(join(tmpdir(), "pompom-ask-retrieval-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("the expected passage is among those Ask would send, from the question alone", async () => {
  cpSync(join(import.meta.dirname, "../../fixtures/sample-vault"), join(dir, "vault"), {
    recursive: true,
    verbatimSymlinks: true,
  });
  const vault = new Vault(join(dir, "vault"));
  const index = new SearchIndex(vault, join(dir, "cache"));
  index.sync();
  const found: string[] = [];
  const missed: string[] = [];
  for (const q of file.questions) {
    let texts: { path: string; text: string }[] = [];
    await send({
      audience: { kind: "cloud-model" },
      vault,
      index,
      request: "ask.answer",
      build: (reads) => {
        const ps = reads.askPassages(queriesFor(q.question, []), {
          max: 12,
          perNote: 3,
          maxChars: 40_000,
        });
        texts = [];
        return { passages: ps.map((p) => p.passage) };
      },
      sink: (_bytes, receipt) => {
        // The paragraph each passage came from, as written in its note: never its title or heading.
        texts = receipt.items.flatMap((item) => {
          const l = item.locator;
          if (!l) return [];
          const raw = rawParagraph(l.path, readFileSync(join(dir, "vault", l.path), "utf8"), l.pos);
          return raw === null ? [] : [{ path: l.path, text: raw }];
        });
      },
    });
    const hit = q.expected.some((e) =>
      texts.some((t) => t.path === e.path && t.text.includes(e.quote)),
    );
    (hit ? found : missed).push(q.id);
  }
  index.close();
  console.log(
    `Ask retrieval: ${found.length} of 20 find an expected passage. Missed: ${missed.join(", ") || "none"}`,
  );
  // Kept from sliding: the gate needs 16 answers citing one, so retrieval must at least reach that.
  expect(found.length).toBeGreaterThanOrEqual(16);
  // Indexes a whole test vault: slower than five seconds when every test runs at once.
}, 30_000);
