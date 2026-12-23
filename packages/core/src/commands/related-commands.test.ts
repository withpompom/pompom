import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RelatedService, RelatedStatus } from "../related/service.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { RELATED_COMMANDS } from "./related-commands.ts";

let dir: string;
let vault: string;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-related-commands-"));
  vault = join(dir, "vault");
  put("Gripper.md", "# Gripper\n\nIt links to [[Torque]].\n");
  put("Torque.md", "# Torque\n\nLimits.\n");
  put("Fingers.md", "# Fingers\n\nThey link to [[Gripper]].\n");
  put("Pads.md", "# Pads\n\nThe Gripper slips without them.\n");
  put("Grip test.md", "---\nicon: 🧪\n---\n# Grip test\n\nHeld a cup.\n");
  put("Daily/2026-10-26.md", "A day.\n");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HERE: RelatedStatus = {
  model: "here",
  got: 0,
  size: 0,
  elsewhere: false,
  reading: false,
  read: 0,
  total: 0,
  stopped: false,
  notes: 5,
  unreadable: 0,
};

/** A stand-in for the server's finder: records what was left out, offers every note there is. */
function service(o: Partial<RelatedStatus> = {}) {
  const asked: { path: string; skip: string[] }[] = [];
  const s: RelatedService & { asked: typeof asked } = {
    asked,
    async find(path, skip) {
      asked.push({ path, skip });
      const all = ["Gripper.md", "Torque.md", "Fingers.md", "Pads.md", "Grip test.md"];
      return {
        state: "ready",
        related: all
          .filter((p) => p !== path && !skip.includes(p))
          .map((p, i) => ({ path: p, score: 0.9 - i / 10, line: 3, preview: "Held a cup." })),
      };
    },
    status: () => ({ ...HERE, ...o }),
    get() {},
    stop() {},
    async remove() {},
    retry() {},
  };
  return s;
}

async function run(name: string, input: Record<string, unknown>, related?: RelatedService) {
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), ...(related ? { related } : {}) });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    // biome-ignore lint/suspicious/noExplicitAny: a command's answer, read by field name
    return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
  } finally {
    ctx.close();
  }
}

describe("related notes' commands (docs/related-notes-plan.md, section 6)", () => {
  it("leaves out what the note links to, what links to it and its unlinked mentions, before the best", async () => {
    const s = service();
    const out = await run("related", { note: "Gripper" }, s);
    expect(s.asked[0]?.skip.sort()).toEqual(["Fingers.md", "Pads.md", "Torque.md"]);
    expect(out.state).toBe("ready");
    expect(out.related.map((r: { path: string }) => r.path)).toEqual(["Grip test.md"]);
    expect(out.related[0]).toMatchObject({
      title: "Grip test",
      icon: "🧪",
      line: 3,
      preview: "Held a cup.",
    });
  });

  it("a daily note has none; a vault with no model says how to get it", async () => {
    expect((await run("related", { note: "Daily/2026-10-26.md" }, service())).state).toBe("daily");
    const none = service({ model: "missing" });
    none.find = async () => ({ state: "unread", related: [] });
    expect((await run("related", { note: "Gripper" }, none)).state).toBe("no model");
  });

  it("with no server, answers from the files as they stand: nothing read yet is said as such", async () => {
    const out = await run("related", { note: "Torque" });
    expect(["unread", "no model"]).toContain(out.state);
    expect(out.related).toEqual([]);
  });

  it("are for the user's own screens and terminal: never a guest or MCP, the list never in a scoped form", () => {
    for (const c of RELATED_COMMANDS) {
      expect(c.guest).toBeUndefined();
      expect(c.feature).toBe("related-notes");
    }
    const byName = Object.fromEntries(RELATED_COMMANDS.map((c) => [c.name, c]));
    // The list names and quotes private notes as backlinks do: no scoped form, so a terminal
    // without its grant to see Private notes is refused.
    expect(byName.related?.scoped).toBeUndefined();
    expect(byName.related?.noNoteData).toBeUndefined();
    expect(byName.related?.clients).toEqual(["cli", "browser"]);
    for (const n of ["related status", "related get", "related retry"])
      expect(byName[n]?.noNoteData).toBe(true);
    // A path on disk, and reading in the terminal, only in the terminal's own process.
    for (const n of ["related from", "related build"]) {
      expect(byName[n]?.clients).toEqual(["cli"]);
      expect(byName[n]?.local).toBe(true);
    }
  });

  it("status says only totals, never a note's name", async () => {
    const out = await run("related status", {}, service({ reading: true, read: 2, total: 5 }));
    expect(out).toMatchObject({ model: "here", reading: true, read: 2, total: 5 });
    expect(JSON.stringify(out)).not.toMatch(/Gripper|Torque|\.md/);
  });
});
