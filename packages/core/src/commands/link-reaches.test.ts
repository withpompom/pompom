// `link reaches` (Stream A's hunt, 4 December 2026): the `[[` list's Create row asks core whether a
// name already reaches a note, as a link written there would, so a note reached by an alias, by a
// file name other than its title, or past search's first rows is never offered as new.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { runForClient, terminalNeedsPrivate } from "../privacy/egress.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import type { Command } from "./registry.ts";

let dir: string;
let root: string;
const opened: Context[] = [];
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const command = COMMANDS.find((c) => c.name === "link reaches") as Command;

async function reaches(link: string, from = "Home.md"): Promise<boolean> {
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
  opened.push(ctx);
  ctx.index().sync();
  const r = await runForClient(command, ctx, command.input.parse({ link, from }));
  return (r.output as { reaches: boolean }).reaches;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-link-reaches-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", "version: 1\nid: b4c11e4b0005a003\n");
  put("Home.md", "Home.\n");
  put("Project plan.md", "---\naliases: [Plan]\n---\nBeds.\n");
  put("orchard.md", "---\ntitle: Fruit trees notes\n---\nApples.\n");
  put("Work/机器人 笔记.md", "笔记.\n");
  put("Pictures/photo.png", "not a picture");
});
afterEach(() => {
  for (const c of opened.splice(0)) c.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a name reaches a note by its alias, its file name, its title, a path's end, in any case", async () => {
  expect(command.clients).toEqual(["cli", "browser"]);
  expect(await reaches("Plan")).toBe(true);
  expect(await reaches("orchard")).toBe(true);
  expect(await reaches("Project plan")).toBe(true);
  expect(await reaches("project PLAN.md")).toBe(true);
  expect(await reaches("机器人 笔记")).toBe(true);
  expect(await reaches("Work/机器人 笔记")).toBe(true);
});

test("a name that reaches nothing, or only a file of another kind, says no without failing", async () => {
  expect(await reaches("Gripper plan")).toBe(false);
  expect(await reaches("Archive/Plan")).toBe(false);
  expect(await reaches("photo.png")).toBe(false);
});

test("a note to read from outside the vault is refused", async () => {
  await expect(reaches("Plan", "../outside.md")).rejects.toThrow();
});

test("is for the terminal with the Private grant and Pompom's own page only: never a guest", () => {
  // Yes or no about any note's name: a terminal without the grant is refused, and no guest form.
  expect(terminalNeedsPrivate(command)).toBe(true);
  expect(command.guest).toBeUndefined();
  expect(command.clients).toEqual(["cli", "browser"]);
});
