import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { expect, test } from "vitest";
import { DRAFT_KEY_SOURCE, DRAFT_OLD, offeredKey, readDraftKey, typingKey } from "./draft-keys.ts";

const repo = join(import.meta.dirname, "../../..");

test("the names already in people's browsers never change (Codex)", () => {
  // Drafts kept before a release must still be found after it: these spellings are fixed.
  expect(typingKey("editor-a", "Notes/a.md")).toBe("pompom.draft~editor-a:Notes/a.md");
  expect(offeredKey("Notes/a.md")).toBe("pompom.draft-offered:Notes/a.md");
  expect(DRAFT_OLD).toBe("pompom.draft:");
});

test("every name a draft is kept under reads back, path and editor, Chinese and colons included", () => {
  expect(readDraftKey(typingKey("6f1c2a-uuid", "日记/12:30 会议.md"))).toEqual({
    kind: "typing",
    owner: "6f1c2a-uuid",
    path: "日记/12:30 会议.md",
  });
  expect(readDraftKey(offeredKey("Notes/a.md"))).toEqual({ kind: "offered", path: "Notes/a.md" });
  expect(readDraftKey(`${DRAFT_OLD}Notes/a.md`)).toEqual({ kind: "old", path: "Notes/a.md" });
  expect(readDraftKey(typingKey("e1", "two\nlines.md"))).toEqual({
    kind: "typing",
    owner: "e1",
    path: "two\nlines.md",
  });
  expect(readDraftKey("pompom.theme")).toBeUndefined();
  expect(readDraftKey("pompom.cursor:Notes/a.md")).toBeUndefined();
});

test("one definition: no other source names a draft key, and the moved page builds its pattern from it", () => {
  // Every draft name lives in draft-keys.ts; the editor and the old address's moved page take them
  // from there, so a rename can never leave the way back reading the old names (7 December 2026).
  const roots = ["apps/web/src", "packages/server/src", "packages/core/src"];
  const strays: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
        if (path === join(repo, "packages/core/src/draft-keys.ts")) continue;
        const rel = relative(repo, path).split(sep).join("/");
        // A comment may name one; code may not.
        const code = readFileSync(path, "utf8")
          .split("\n")
          .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
          .map((l) => l.replace(/\s\/\/ .*$/, ""))
          .join("\n");
        if (/pompom\\?\.draft(?![-\w])|pompom\\?\.draft[~:-]/.test(code)) strays.push(rel);
      }
    }
  };
  for (const r of roots) walk(join(repo, r));
  expect(strays).toEqual([]);
  const moved = readFileSync(join(repo, "packages/server/src/https-front.ts"), "utf8");
  expect(moved).toContain(["new RegExp($", "{JSON.stringify(DRAFT_KEY_SOURCE)})"].join(""));
  expect(DRAFT_KEY_SOURCE.startsWith("^pompom")).toBe(true);
});
