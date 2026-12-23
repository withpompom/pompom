import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestClient } from "../privacy/clients.ts";
import { runForClient } from "../privacy/egress.ts";
import { grantsFile, setGrant } from "../privacy/grants.ts";
import { CATALOGUE, GROUPS, sectionsOf } from "../settings/catalogue.ts";
import { PROBLEM_HIDDEN } from "../settings/show.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import type { Client } from "./registry.ts";

const ID = "0123456789abcdef";
let dir: string;
let vault: string;
const contexts: Context[] = [];
const put = (path: string, text: string) => writeFileSync(join(vault, path), text);
function context(client: Client = "browser") {
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), client });
  contexts.push(ctx);
  return ctx;
}
function command() {
  const c = COMMANDS.find((c) => c.name === "settings needs");
  expect(c, "settings needs is registered").toBeDefined();
  if (!c) throw new Error("settings needs is missing");
  return c;
}
async function needs(client: Client = "browser") {
  return (await runForClient(command(), context(client), {})).output as {
    things: { key: string; kind: string; waits: boolean; words: string; data: unknown }[];
    safeAddress?: string;
  };
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-needs-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", `version: 1\nid: ${ID}\n`);
  put("AGENTS.md", "# Conventions\n");
  rmSync(grantsFile(ID, "clients"), { force: true });
  setGrant(ID, "cli", false);
});
afterEach(() => {
  for (const ctx of contexts.splice(0)) ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("settings needs", () => {
  it("is read-only, filtered by the grant, offered to the terminal and page, never a guest", async () => {
    const c = command();
    expect(c.effects).toEqual({ vault: "read", cache: "read" });
    expect(c.noNoteData).toBe(true);
    expect(c.byGrant).toBe(true);
    expect(c.forAgents).toBe("ask");
    expect(c.clients).toEqual(["cli", "browser"]);
    expect(c.guest).toBeUndefined();
    await expect(runForClient(c, context("guest"), {})).rejects.toThrow();
  });

  it("has no things when nothing needs attention; headless says the safe address is unknown", async () => {
    const out = await needs();
    expect(out).toEqual({ things: [], safeAddress: "unknown" });
    expect(command().format(out)).toBe("Safe address: unknown while Pompom is not running.");
  });

  it("lists each waiting program with the strip's words and no token or last-used data", async () => {
    const { client } = requestClient(ID, { name: "A program", scope: "append" });
    const out = await needs();
    expect(out.things).toEqual([
      {
        key: `program:${client.id}`,
        kind: "program",
        waits: true,
        words: "A program asks to read your notes and add notes of its own.",
        data: { id: client.id, name: "A program", scope: "append" },
      },
    ]);
    expect(command().format(out).split("\n")).toHaveLength(2);
  });

  it("keys two known settings separately and groups unknown names without putting their text in keys", async () => {
    put(
      "pompom.yaml",
      `version: 1\nid: ${ID}\ntheme: bad\nenglish: bad\nsecret-person: yes\nanother-secret: yes\n`,
    );
    const out = await needs();
    expect(out.things.map((t) => t.key)).toEqual([
      "settings-file:theme",
      "settings-file:english",
      "settings-file:other",
    ]);
    expect(out.things.every((t) => t.waits && t.kind === "settings-file")).toBe(true);
    expect(out.things[2]?.data).toEqual({
      problems: [
        '"secret-person" is not a setting Pompom knows; it is left as it is and ignored.',
        '"another-secret" is not a setting Pompom knows; it is left as it is and ignored.',
      ],
    });
    expect(out.things.map((t) => t.words)).toEqual(
      Array(3).fill("A setting in pompom.yaml has a mistake."),
    );
  });

  it("keeps spelling keys stable, never reads conventions into words, and drops resolved keys", async () => {
    renameSync(join(vault, "AGENTS.md"), join(vault, "Agents.md"));
    const first = await needs();
    expect(first.things).toEqual([
      {
        key: "agents:spelled",
        kind: "agents:spelled",
        waits: true,
        words: "Your Guidelines note is named Agents.md, so AI tools cannot find it.",
        data: { name: "Agents.md" },
      },
    ]);
    put("Agents.md", "---\ntags: [secret]\n---\nNever disclose these conventions.\n");
    put("pompom.yaml", `version: 1\nid: ${ID}\nprivate_tags: [secret]\n`);
    expect(await needs()).toEqual(first);
    renameSync(join(vault, "Agents.md"), join(vault, "AGENTS.md"));
    expect((await needs()).things).toEqual([]);
    renameSync(join(vault, "AGENTS.md"), join(vault, "Agents.md"));
    expect(await needs()).toEqual(first);
  });

  it("uses one non-waiting key for AGENTS in the Trash and gone", async () => {
    const trash = COMMANDS.find((c) => c.name === "note trash");
    if (!trash) throw new Error("missing trash command");
    const deleted = (await trash.run(
      context(),
      trash.input.parse({ note: "AGENTS", guidelines: "accept" }),
    )) as { id: string };
    const out = await needs();
    expect(out.things).toEqual([
      {
        key: "agents:missing",
        kind: "agents:missing",
        waits: false,
        words:
          "Your Guidelines note (AGENTS.md) is missing, so AI agents cannot see your instructions.",
        data: { state: "trash", deletion: deleted.id },
      },
    ]);
    // A fresh cache has no record of a deletion; the state has the same key.
    const ctx = new Context({ vault, cacheDir: join(dir, "empty-cache"), client: "browser" });
    contexts.push(ctx);
    const gone = (await command().run(ctx, {})) as typeof out;
    expect(gone.things[0]).toEqual({ ...out.things[0], data: { state: "missing" } });
  });

  it("compares the whole terminal JSON: no problem keys, counts or private Trash deletion", async () => {
    put("pompom.yaml", `version: 1\nid: ${ID}\nprivate_tags: [secret]\n`);
    put("AGENTS.md", "# Conventions\n\n#secret\n");
    const trash = COMMANDS.find((c) => c.name === "note trash");
    if (!trash) throw new Error("missing trash command");
    await trash.run(context(), trash.input.parse({ note: "AGENTS", guidelines: "accept" }));
    put(
      "pompom.yaml",
      `version: 1\nid: ${ID}\nprivate_tags: [secret]\nsecret-tag: bad\ntheme: bad\n`,
    );
    expect(await needs("cli")).toEqual({
      things: [
        {
          key: "settings-file",
          kind: "settings-file",
          waits: true,
          words: "A setting in pompom.yaml has a mistake.",
          data: { problems: [PROBLEM_HIDDEN] },
        },
        {
          key: "agents:missing",
          kind: "agents:missing",
          waits: false,
          words:
            "Your Guidelines note (AGENTS.md) is missing, so AI agents cannot see your instructions.",
          data: { state: "missing" },
        },
      ],
      safeAddress: "unknown",
    });
    setGrant(ID, "cli", true);
    expect((await needs("cli")).things.map((t) => t.key)).toEqual([
      "settings-file:other",
      "settings-file:theme",
      "agents:missing",
    ]);
  });

  it("adds a catalogue kind with no group and no Contents section", () => {
    const entry = CATALOGUE.find((e) => e.id === "needs");
    expect(entry).toMatchObject({
      kind: "needs",
      title: "Needs you",
      words: ["needs you", "waiting", "attention", "fix", "需要", "待处理"],
      read: "settings needs",
    });
    expect(entry).not.toHaveProperty("group");
    for (const g of GROUPS) expect(sectionsOf(g.id).map((e) => e.id)).not.toContain("needs");
  });
});
