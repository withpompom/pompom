import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Git } from "../history/git.ts";
import { gitOrigins } from "./origins.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-origins-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const commit = (root: string, who: string, file: string, text: string) => {
  writeFileSync(join(root, file), text);
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: who,
    GIT_AUTHOR_EMAIL: `${who}@x.invalid`,
    GIT_COMMITTER_NAME: "Pompom",
    GIT_COMMITTER_EMAIL: "p@x.invalid",
  };
  execFileSync("git", ["add", file], { cwd: root, env });
  execFileSync("git", ["commit", "-qm", `by ${who}`], { cwd: root, env });
};

it("tells who first committed a note from git, and whether you wrote in it after", async () => {
  const root = join(dir, "vault");
  mkdirSync(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  commit(root, "claude", "Agent made.md", "one\n");
  commit(root, "claude", "Agent made, mine now.md", "one\n");
  commit(root, "you", "Mine.md", "one\n");
  commit(root, "you", "Agent made, mine now.md", "edited\n");
  commit(root, "claude", "Mine.md", "claude edit\n");
  const git = new Git(root, join(dir, "cache"));
  const found = await gitOrigins(git, [
    "Agent made.md",
    "Agent made, mine now.md",
    "Mine.md",
    "Nothing.md",
  ]);
  expect(found.get("Agent made.md")).toEqual({ creator: "claude", byYou: false });
  expect(found.get("Agent made, mine now.md")).toEqual({ creator: "claude", byYou: true });
  // An agent editing a note you made does not make it the agent's.
  expect(found.get("Mine.md")).toEqual({ creator: "you", byYou: true });
  expect(found.get("Nothing.md")).toEqual({ creator: null, byYou: false });
});

it("says nothing for a vault without history", async () => {
  const root = join(dir, "vault");
  mkdirSync(root);
  const found = await gitOrigins(new Git(root, join(dir, "cache")), ["A.md"]);
  expect(found.size).toBe(0);
});
