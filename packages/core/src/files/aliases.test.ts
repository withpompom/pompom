import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { editAliases } from "./aliases.ts";

describe("editing aliases in place", () => {
  test("a note without properties gets them, and its text is kept", () => {
    const r = editAliases("# MPC\n\nBody.\n", { add: "Model predictive control" });
    expect(r.text).toBe('---\naliases:\n  - "Model predictive control"\n---\n\n# MPC\n\nBody.\n');
    expect(r.aliases).toEqual(["Model predictive control"]);
  });

  test("an alias joins the list; the other properties and the body stay", () => {
    const t = "---\nid: abc1234567\naliases: [MPC]\ntags: [control] # mine\n---\nBody stays.\n";
    const r = editAliases(t, { add: "Receding horizon" });
    expect(r.aliases).toEqual(["MPC", "Receding horizon"]);
    expect(r.text).toContain("id: abc1234567");
    expect(r.text).toContain("# mine");
    expect(r.text.endsWith("---\nBody stays.\n")).toBe(true);
  });

  test("the same name in other capitals is not added twice; removing ignores capitals", () => {
    const t = "---\naliases: [MPC]\n---\n";
    expect(editAliases(t, { add: "mpc" }).text).toBe(t);
    expect(editAliases(t, { remove: "mpc" }).aliases).toEqual([]);
  });

  test("a single alias: becomes the list when it changes; the last one removed takes the key away", () => {
    const r = editAliases("---\nalias: MPC\nid: abc1234567\n---\nX\n", { add: "Control" });
    expect(r.text).not.toMatch(/^alias:/m);
    expect(r.aliases).toEqual(["MPC", "Control"]);
    const gone = editAliases("---\naliases: [MPC]\nid: abc1234567\n---\nX\n", { remove: "MPC" });
    expect(gone.text).toBe("---\nid: abc1234567\n---\nX\n");
    expect(editAliases("---\naliases: [MPC]\n---\nX\n", { remove: "MPC" }).text).toBe("X\n");
  });

  test("Windows line endings are kept", () => {
    const r = editAliases("---\r\nid: abc1234567\r\n---\r\nBody\r\n", { add: "Other" });
    expect(r.text).not.toMatch(/[^\r]\n/);
  });

  test("properties that do not read, or share values, are refused, never guessed", () => {
    expect(() => editAliases("---\naliases: [MPC\n---\n", { add: "X" })).toThrow(/by hand/);
    expect(() => editAliases("---\na: &x [1]\naliases: *x\n---\n", { add: "X" })).toThrow(
      /by hand/,
    );
  });

  test("an alias that would break a link is refused", () => {
    for (const bad of ["a|b", "a]]b", "x#y", "a/b", "", "   "])
      expect(() => editAliases("X\n", { add: bad })).toThrow();
  });
});

const dir = mkdtempSync(join(tmpdir(), "pompom-alias-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the note alias command", () => {
  test("adds and removes, and says when another note already has that name", async () => {
    const root = join(dir, "vault");
    mkdirSync(root);
    writeFileSync(join(root, "pompom.yaml"), "version: 1\nprivate_tags: []\n");
    writeFileSync(join(root, "Model predictive control.md"), "# MPC\n\nControl.\n");
    writeFileSync(join(root, "Robotics.md"), "# Robotics\n\nRobots.\n");
    const run = async (input: Record<string, unknown>) => {
      const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
      try {
        const c = COMMANDS.find((x) => x.name === "note alias");
        return await c?.run(ctx, c.input.parse(input));
      } finally {
        await ctx.finish();
      }
    };
    expect(await run({ note: "Model predictive control", add: "MPC" })).toEqual({
      path: "Model predictive control.md",
      aliases: ["MPC"],
      clashes: [],
    });
    expect(readFileSync(join(root, "Model predictive control.md"), "utf8")).toMatch(/aliases:/);
    // "Robotics" is another note's name: added, and the clash is reported.
    expect(await run({ note: "Model predictive control", add: "Robotics" })).toMatchObject({
      clashes: ["Robotics.md"],
    });
    expect(await run({ note: "Model predictive control", remove: "Robotics" })).toMatchObject({
      aliases: ["MPC"],
    });
  });
});
