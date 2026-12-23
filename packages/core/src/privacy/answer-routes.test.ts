// The routes that judged a note by its file alone now judge a saved answer by its sources too
// (docs/answer-privacy-plan.md, section 6), including before the index catches up (section 4).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { unsafe } from "../files/fresh.ts";
import { originPrivacy } from "../models/ask-chain.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";

let dir: string;
let root: string;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};
const answer = (path: string, cite: string, words: string) =>
  put(path, `---\nkind: answer\ncites_version: 2\ncites:\n  - "[[${cite}]]"\n---\n\n${words}\n`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-answer-routes-"));
  root = join(dir, "vault");
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  put("Notes/Open.md", "# Open\n\nPublic words.\n");
  answer("Answers/A.md", "Notes/Open", "ANSWER-WORDS from the open note.");
  put("Page.md", "# Page\n\n![[Answers/A]]\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const tagSource = () => put("Notes/Open.md", "# Open\n\nPublic words. #health\n");

describe("a saved answer on the routes that read files", () => {
  test("Ask about this: a passage quoted from the answer is not public once its source is tagged, before any sync", () => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    index.sync();
    expect(originPrivacy(vault, index, "Answers/A.md")).toBe("public");
    tagSource();
    expect(originPrivacy(vault, index, "Answers/A.md")).not.toBe("public");
    index.close();
  });

  test("a scoped page's freshness check holds the answer back and names its stale source", () => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    index.sync();
    expect([...unsafe(index, vault, ["Answers/A.md"])]).toEqual([]);
    tagSource();
    expect([...unsafe(index, vault, ["Answers/A.md"])].sort()).toEqual([
      "Answers/A.md",
      "Notes/Open.md",
    ]);
    index.close();
  });

  test("a scoped page's freshness check holds back an answer edited since it was indexed", () => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    index.sync();
    tagSource();
    // An ordinary edit of the answer before the index reads either file.
    answer("Answers/A.md", "Notes/Open", "ANSWER-WORDS from the open note, edited.");
    expect([...unsafe(index, vault, ["Answers/A.md"])]).toContain("Answers/A.md");
    index.close();
  });

  test("export withholds the embedded answer, and its own page carries the private mark", async () => {
    const render = async (note: string, target: "app" | "export") => {
      const ctx = new Context({ vault: root, cacheDir: join(dir, "cache") });
      try {
        const command = COMMANDS.find((c) => c.name === "render");
        if (!command) throw new Error("no render command");
        return (await command.run(ctx, command.input.parse({ note, target }))) as {
          html: string;
          meta: { private: boolean };
        };
      } finally {
        ctx.close();
      }
    };
    expect((await render("Page", "export")).html).toContain("ANSWER-WORDS");
    expect((await render("Answers/A", "app")).meta.private).toBe(false);
    tagSource();
    expect((await render("Page", "export")).html).not.toContain("ANSWER-WORDS");
    expect((await render("Answers/A", "app")).meta.private).toBe(true);
  });
});
