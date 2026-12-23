import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};

async function backlinks(note: string) {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: Date.UTC(2026, 10, 15, 9) });
  const command = COMMANDS.find((c) => c.name === "links");
  if (!command) throw new Error("no links command");
  const r = (await command.run(ctx, command.input.parse({ note, mentions: false }))) as {
    backlinks: { from: string; text: string }[];
  };
  return r.backlinks.map((b) => b.text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-excerpt-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
  put("Shopping.md", "# Shopping\n\nApple\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

// 15 November 2026: a backlink to Shopping from a long pasted note showed a passage without
// "Shopping", the paragraph before the link's.
describe("a backlink shows the words around its link", () => {
  it("a link in a heading shows the heading, not the paragraph before it", async () => {
    put(
      "2026-11-15.md",
      "A long passage about the measured problem, option B and Fable.\n\n## Buy for [[Shopping]] today\n\n- boots\n",
    );
    expect(await backlinks("Shopping")).toEqual(["Buy for Shopping today"]);
  });

  it("a link in a paragraph, a list item and a long paragraph still shows its paragraph", async () => {
    put("A.md", "First.\n\nThe second line\nnames [[Shopping]] here.\n");
    put("B.md", "Intro.\n\n- milk\n- [ ] boots from [[Shopping]]\n");
    put("C.md", "简介。\n\n去[[Shopping|购物]]买牛奶。\n");
    expect(await backlinks("Shopping")).toEqual([
      "The second line\nnames Shopping here.",
      "boots from Shopping",
      "去购物买牛奶。",
    ]);
  });
});
