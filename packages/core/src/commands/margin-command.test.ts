import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { busyAllowance } from "@pompom/testkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFeatures } from "../features.ts";
import type { DiffBlock } from "../history/diff.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { Occurrences } from "./margin-command.ts";

let dir: string;
let vault: string;
const NOW = Date.UTC(2026, 9, 6, 9, 0);
/** Night filing's piece on, for its "Also in" marks; one test says what happens with it off. */
const ON = { ...readFeatures({}), "night-filing": true };

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const h = (s: string) => sha256(Buffer.from(s));

/** `kept: false` leaves the saves out of the note's history, as while the server waits for a pause. */
async function run(
  name: string,
  input: Record<string, unknown>,
  by?: (ctx: Context) => void,
  kept = true,
) {
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, features: ON });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    by?.(ctx);
    // biome-ignore lint/suspicious/noExplicitAny: a command's answer, read by field name in each test
    const out = (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
    if (kept) await ctx.finish();
    return out;
  } finally {
    ctx.close();
  }
}

const V1 =
  "# Gripper\n\nFirst, the price.\n\n## Second\n\nSecond, the supplier.\n\nThird, the weight.\n";
const write = (path: string, from: string, to: string) =>
  run("note write", { note: path, text: to, expected: h(from) });
/** A save as a guest agent makes it: its own name on it. */
const asAgent = (ctx: Context) => {
  const w = ctx.writer();
  w.write = ((o: Parameters<typeof w.write>[0]) =>
    Object.getPrototypeOf(w).write.call(w, { ...o, author: "Claude Code" })) as typeof w.write;
};
const first = async () => {
  const l = await run("history list", { note: "Gripper" });
  return l.checkpoints[l.checkpoints.length - 1].commit as string;
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-margin-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
  put("Gripper.md", V1);
  await run("history checkpoint", {});
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("margin command", { timeout: 30000 }, () => {
  it("marks the blocks that changed since a checkpoint, with what they were", async () => {
    const V2 = `${V1.replace("First, the price.", "First, the price: 40 pounds.")}\nFourth, colour.\n`;
    await write("Gripper.md", V1, V2);
    const m = await run("margin", { note: "Gripper", since: await first() });
    expect(m.base).toBe(h(V2));
    expect(
      m.changes.map((c: { line: number; kind: string; by: string }) => [c.line, c.kind, c.by]),
    ).toEqual([
      [3, "changed", "you"],
      [11, "added", "you"],
    ]);
    expect(m.changes[0].before).toContain("First, the price.");
    expect(m.changes[0].after).toContain("40 pounds");
    expect(m.changes[1].before).toBeNull();
  });

  it("has nothing to mark when the note is as the last checkpoint left it", async () => {
    const m = await run("margin", { note: "Gripper" });
    expect(m.changes).toEqual([]);
    expect(m.checkpoint).not.toBeNull();
  });

  it("shows an agent's changes in its name until they are seen", async () => {
    const V2 = V1.replace("Third, the weight.", "Third, the weight: 90 g.");
    await run("note write", { note: "Gripper", text: V2, expected: h(V1) }, (ctx) => {
      // As a guest agent writes: its own name on the save.
      const w = ctx.writer();
      w.write = ((o: Parameters<typeof w.write>[0]) =>
        Object.getPrototypeOf(w).write.call(w, { ...o, author: "Claude Code" })) as typeof w.write;
    });
    const m = await run("margin", { note: "Gripper" });
    expect(m.changes).toHaveLength(1);
    expect(m.changes[0]).toMatchObject({ by: "agent", name: "Claude Code", kind: "changed" });
    const seen = await run("margin", { note: "Gripper", seen: m.tip });
    expect(seen.changes).toEqual([]);
  });

  describe("an agent's change nobody looked at stays marked (17 December 2026)", () => {
    const unread = (more: Record<string, unknown> = {}) =>
      run("margin", { note: "Gripper", unseen: 0, ...more });
    const says = (m: Record<string, unknown>) =>
      (m.changes as { by: string; after: string }[]).map((c) => `${c.by}: ${c.after.trim()}`);
    let now: string;
    const edit = async (from: string, to: string, by?: (ctx: Context) => void) => {
      const next = now.replace(from, to);
      expect(next).not.toBe(now);
      await run("note write", { note: "Gripper", text: next, expected: h(now) }, by);
      await run("history checkpoint", {});
      now = next;
    };
    const named = (author: string) => (ctx: Context) => {
      const w = ctx.writer();
      w.write = ((o: Parameters<typeof w.write>[0]) =>
        Object.getPrototypeOf(w).write.call(w, { ...o, author })) as typeof w.write;
    };
    beforeEach(() => {
      now = V1;
    });

    it("after a save of yours, Pompom's own and another app's", async () => {
      await edit("the supplier", "the maker", asAgent);
      for (const [from, to, by] of [
        ["the price", "the cost", undefined],
        ["the cost", "the sum", named("pompom")],
        ["the sum", "the total", named("another app")],
      ] as const) {
        await edit(from, to, by && by);
        const m = await unread();
        expect(says(m)).toEqual(["agent: Second, the maker."]);
        // The put-back compares with the checkpoint before the agent's save.
        expect(m.changes[0]).toMatchObject({ kind: "changed", from: { commit: await first() } });
        expect(m.changes[0].before).toContain("Second, the supplier.");
      }
      // Without being asked, as before: yours alone end it.
      expect((await run("margin", { note: "Gripper" })).changes).toEqual([]);
    });

    it("agent, you, agent: both; each with the id it keeps", async () => {
      await edit("the supplier", "the maker", asAgent);
      const alone = (await unread()).changes[0].id;
      await edit("the price", "the cost");
      await edit("the weight", "the mass", asAgent);
      const m = await unread();
      expect(says(m)).toEqual(["agent: Second, the maker.", "agent: Third, the mass."]);
      expect(m.changes[0].id).toBe(alone);
      expect(m.changes[1].id).not.toBe(alone);
      // Seen up to the newest checkpoint: none.
      expect(says(await unread({ seen: m.tip }))).toEqual([]);
      // Saves made while the note is open compare with the checkpoint it opened on.
      const open = await unread({ since: m.checkpoint.commit });
      expect(says(open)).toEqual(says(m));
      expect(open.changes[0].id).toBe(alone);
    });

    it("the same words written again after yours are a new change", async () => {
      await edit("the supplier", "the maker", asAgent);
      const id = (await unread()).changes[0].id;
      await edit("the maker", "the supplier");
      expect(says(await unread())).toEqual([]);
      await edit("the supplier", "the maker", asAgent);
      const again = (await unread()).changes;
      expect(again).toHaveLength(1);
      expect(again[0].id).not.toBe(id);
    });

    it("what you changed after the agent is yours, and not marked", async () => {
      await edit("the supplier", "the maker", asAgent);
      await edit("the maker", "the maker I chose");
      expect(says(await unread())).toEqual([]);
    });

    it("a put-back takes back the agent's words only, never yours before them", async () => {
      await edit("the weight", "the mass", asAgent);
      await edit("the supplier", "the shop");
      await edit("the shop", "the maker", asAgent);
      await edit("the price", "the cost");
      const m = await unread();
      const c = m.changes.find((x: { after: string }) => x.after.includes("the maker"));
      expect(c.before).toContain("the shop");
      const put = await run("margin put-back", {
        note: "Gripper",
        block: `${c.lines.from}-${c.lines.to}`,
        base: m.base,
        since: c.from.commit,
        until: c.from.until,
      });
      expect(put.text).toBe(now.replace("the maker", "the shop"));
    });

    const putBack = (
      m: Record<string, unknown>,
      c: {
        lines: { from: number; to: number };
        from: { commit: string; until: string };
        back?: string;
      },
    ) =>
      run("margin put-back", {
        note: "Gripper",
        block: `${c.lines.from}-${c.lines.to}`,
        base: m.base,
        since: c.from.commit,
        until: c.from.until,
        back: c.back,
      });

    it("a put-back does what its card says, though the old words stand elsewhere too (Codex review)", async () => {
      await edit("Second, the supplier.", "Second, the maker.", asAgent);
      await edit("the weight.\n", "the weight.\n\nSecond, the supplier.\n");
      const m = await unread();
      const [c] = m.changes;
      expect(c).toMatchObject({ kind: "changed", by: "agent" });
      expect(c.before).toContain("Second, the supplier.");
      expect((await putBack(m, c)).text).toBe(now.replace("the maker", "the supplier"));
    });

    it("the same paragraph written by you above is yours, and stays (Codex review)", async () => {
      await edit("the weight.\n", "the weight.\n\nApproved.\n", asAgent);
      await edit("the price.\n", "the price.\n\nApproved.\n");
      for (const since of [undefined, await first()]) {
        const m = await unread(since ? { since } : {});
        const agents = m.changes.filter((c: { by: string }) => c.by === "agent");
        expect(agents).toHaveLength(1);
        expect(agents[0].line).toBe(now.trimEnd().split("\n").length);
      }
      // Whose each is cannot be sure enough to take one out: neither is, and the card says why.
      const m = await unread();
      const c = m.changes.find((x: { by: string }) => x.by === "agent");
      expect(c.refused).toMatch(/stood elsewhere/);
      await expect(putBack(m, c)).rejects.toThrow(/stood elsewhere/);
    });

    it("while the note stays open, a put-back still keeps your words from between (Codex review)", async () => {
      const opened = await first();
      await edit("the price", "the cost");
      await edit("the cost", "the sum", asAgent);
      const m = await unread({ since: opened });
      expect(m.changes).toHaveLength(1);
      expect((await putBack(m, m.changes[0])).text).toContain("First, the cost.");
    });

    it("two paragraphs with the same words have ids of their own (Codex review)", async () => {
      await edit("the weight.\n", "the weight.\n\nReview.\n\nReview.\n", asAgent);
      const ids = async () => (await unread()).changes.map((c: { id: string }) => c.id);
      const both = await ids();
      expect(new Set(both).size).toBe(2);
      await edit("the price", "the cost");
      expect(await ids()).toEqual(both);
    });

    it("a save not yet in a checkpoint keeps its id once it is (Codex review)", async () => {
      const next = now.replace("the supplier", "the maker");
      await run("note write", { note: "Gripper", text: next, expected: h(now) }, asAgent, false);
      const before = await run("margin", { note: "Gripper", unseen: 0 }, undefined, false);
      expect(before.changes[0].from?.until).toMatch(/^open:\d+$/);
      expect(says(before)).toEqual(["agent: Second, the maker."]);
      await run("history checkpoint", {});
      const after = await unread();
      expect(after.changes[0].id).toBe(before.changes[0].id);
    });

    it("two saves in a row by an agent: opened one at a time, both stay seen (Codex review)", async () => {
      const opened = await first();
      await edit("the supplier", "the maker", asAgent);
      const one = (await unread()).changes[0].id;
      await edit("the weight", "the mass", asAgent);
      await edit("the price", "the cost");
      const m = await unread({ since: opened });
      const agents = m.changes.filter((c: { by: string }) => c.by === "agent");
      expect(agents).toHaveLength(2);
      expect(agents[0].id).toBe(one);
    });

    it("words written while the note was private do not come back, though their tag was retired since (Codex review)", async () => {
      put("pompom.yaml", 'version: 1\nprivate_tags: ["health"]\n');
      now = V1;
      await edit("First, the price.", "I woke at three. #health");
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
      await edit("I woke at three.", "I woke at dawn.", asAgent);
      await edit("the weight", "the mass");
      const m = await unread();
      const c = m.changes.find((x: { by: string }) => x.by === "agent");
      expect(c.refused).toBeTruthy();
      await expect(putBack(m, c)).rejects.toThrow();
    });

    it("a privacy record that cannot be read refuses the put-back (Codex recheck)", async () => {
      await edit("the supplier", "the maker", asAgent);
      await edit("the price", "the cost");
      const m = await unread();
      const c = m.changes.find((x: { by: string }) => x.by === "agent");
      const spoilt = (ctx: Context) => {
        ctx.history().privacy.versionFacts = async () => {
          throw new Error("unreadable");
        };
      };
      // Listed, but its own words cannot be read: versionFacts answers "unknown", as for none.
      const listed = (ctx: Context) => {
        // The first reading alone fails.
        const privacy = ctx.history().privacy;
        const read = privacy.read.bind(privacy);
        let failed = false;
        privacy.read = async (commit) => {
          if (failed) return read(commit);
          failed = true;
          return null;
        };
      };
      const ask = {
        note: "Gripper",
        block: `${c.lines.from}-${c.lines.to}`,
        base: m.base,
        since: c.from.commit,
        until: c.from.until,
        back: c.back,
      };
      await expect(run("margin put-back", ask, spoilt)).rejects.toThrow(/private/);
      await expect(run("margin put-back", ask, listed)).rejects.toThrow(/private/);
      expect((await run("margin put-back", ask)).text).toContain("the supplier");
    });

    it("a put-back writes what the card said or nothing (Codex recheck)", async () => {
      await edit("the supplier", "the maker", asAgent);
      await edit("the price", "the cost", asAgent);
      const m = await unread();
      const [price, maker] = m.changes;
      await expect(putBack(m, { ...price, back: maker.back })).rejects.toThrow(/Look again/);
      expect((await putBack(m, price)).text).toContain("the price");
    });

    it("the agent's words taken out, and written again by you elsewhere, are yours (Codex recheck)", async () => {
      await edit("the weight.\n", "the weight.\n\nApproved on Monday.\n", asAgent);
      await edit("\nApproved on Monday.\n", "");
      await edit("the price.\n", "the price.\n\nApproved on Monday.\n");
      expect((await unread()).changes.filter((c: { by: string }) => c.by === "agent")).toEqual([]);
      // The same when the first answer was worked out while they still stood.
      await edit("the weight.\n", "the weight.\n\nAgreed.\n", asAgent);
      await edit("the supplier", "the maker");
      expect(says(await unread())).toContain("agent: Agreed.");
      await edit("\nAgreed.\n", "");
      await edit("the maker.\n", "the maker.\n\nAgreed.\n");
      expect(says(await unread()).filter((s) => s.startsWith("agent"))).toEqual([]);
    });

    it("your words saved just before the agent's, not in history yet, are not taken (Codex recheck)", async () => {
      const save = async (from: string, to: string, by?: (ctx: Context) => void) => {
        const next = now.replace(from, to);
        await run("note write", { note: "Gripper", text: next, expected: h(now) }, by, false);
        now = next;
      };
      await save("the price", "the price: 20");
      await save("the price: 20", "the price: 30", asAgent);
      await save("the weight", "the mass", asAgent);
      const m = await run("margin", { note: "Gripper", unseen: 0 }, undefined, false);
      const by = (words: string) =>
        m.changes.find((c: { after: string }) => c.after.includes(words));
      expect(by("30").refused).toMatch(/not in its history yet/);
      const ask = (c: { lines: { from: number; to: number } }) => ({
        note: "Gripper",
        block: `${c.lines.from}-${c.lines.to}`,
        base: m.base,
        since: m.checkpoint.commit,
      });
      await expect(run("margin put-back", ask(by("30")), undefined, false)).rejects.toThrow(
        /not in its history yet/,
      );
      // A block only the agent wrote goes back as ever.
      expect(by("mass").refused).toBeUndefined();
      expect((await run("margin put-back", ask(by("mass")), undefined, false)).text).toContain(
        "the weight",
      );
    });

    it("a second paragraph alike, written higher up, never takes the id of one looked at (Codex recheck)", async () => {
      await edit("the weight.\n", "the weight.\n\nReview.\n", asAgent);
      const looked = (await unread()).changes[0].id;
      await edit("the price.\n", "the price.\n\nReview.\n", asAgent);
      const ids = (await unread()).changes.map((c: { id: string }) => c.id);
      expect(new Set(ids).size).toBe(2);
      expect(ids).not.toContain(looked);
    });

    it("a paragraph alike under the same words, written higher up, never takes an id either (Codex, last recheck)", async () => {
      await edit(
        "First, the price.\n",
        "First, the price.\n\nAlice\n\nStatus.\n\nBob\n\nStatus.\n\nCarol\n\nStatus.\n",
      );
      const review = (name: string) => [`${name}\n\nStatus.\n`, `${name}\n\nStatus.\n\nReview.\n`];
      const ids = async () => (await unread()).changes.map((c: { id: string }) => c.id);
      const both = now.replace(...(review("Bob") as [string, string]));
      await edit(now, both.replace(...(review("Carol") as [string, string])), asAgent);
      const looked = (await ids())[0];
      await edit(...(review("Alice") as [string, string]), asAgent);
      expect(new Set(await ids()).size).toBe(3);
      expect(await ids()).not.toContain(looked);
    });

    it("a card of saves not in history yet is of those saves alone (Codex, last recheck)", async () => {
      const save = async (from: string, to: string) => {
        const next = now.replace(from, to);
        await run("note write", { note: "Gripper", text: next, expected: h(now) }, asAgent, false);
        now = next;
      };
      const asked = () => run("margin", { note: "Gripper", unseen: 0 }, undefined, false);
      await save("the weight.\n", "the weight.\n\nApproved.\n");
      const m = await asked();
      const old = m.changes[0];
      await run("history checkpoint", {});
      await edit("\nApproved.\n", "");
      await edit("the weight.\n", "the weight.\n\nApproved.\n\nFooter.\n");
      await save("\nFooter.\n", "");
      expect(h(now)).toBe(m.base);
      expect((await asked()).changes.filter((c: { by: string }) => c.by === "agent")).toEqual([]);
      await expect(putBack(m, old)).rejects.toThrow();
    });

    it("words that stood twice since are never put back, though one copy went (Codex, closing check)", async () => {
      await edit("the price.\n", "the price.\n\nApproved.\n");
      await edit("the supplier.\n", "the supplier.\n\nApproved.\n", asAgent);
      await edit("the weight", "the mass");
      const without = now.replace("the supplier.\n\nApproved.\n", "the supplier.\n");
      await edit(now, without);
      const m = await unread();
      for (const c of m.changes.filter((x: { by: string }) => x.by === "agent")) {
        expect(c.refused).toMatch(/stood elsewhere/);
        await expect(putBack(m, c)).rejects.toThrow(/stood elsewhere/);
      }
      expect(now).toContain("the price.\n\nApproved.\n");
    });

    it("pending saves: more than are followed, or two blocks that met, refuse for now (Codex, closing check)", async () => {
      const save = async (from: string, to: string, by?: (ctx: Context) => void) => {
        const next = now.replace(from, to);
        await run("note write", { note: "Gripper", text: next, expected: h(now) }, by, false);
        now = next;
      };
      const asked = () => run("margin", { note: "Gripper", unseen: 0 }, undefined, false);
      // Two budgets: yours at 20, the agent's other one at 20 too, then yours at 30.
      await edit("the price.\n", "Alice: 10.\n\nBudget: 10.\n\nBob:\n\nBudget: 10.\n");
      await save("Budget: 10.", "Budget: 20.");
      await save("Budget: 10.", "Budget: 20.", asAgent);
      await save("Budget: 20.", "Budget: 30.", asAgent);
      const m = await asked();
      const alice = m.changes.find((c: { after: string }) => c.after.includes("30"));
      expect(alice.refused).toMatch(/not in its history yet/);
      await expect(
        run(
          "margin put-back",
          {
            note: "Gripper",
            block: `${alice.lines.from}-${alice.lines.to}`,
            base: m.base,
            since: m.checkpoint.commit,
          },
          undefined,
          false,
        ),
      ).rejects.toThrow(/not in its history yet/);
      await run("history checkpoint", {});
      // More saves than are followed, the agent's first among them.
      await save("the weight.\n", "the weight.\n\nApproved.\n", asAgent);
      for (let i = 0; i < 9; i++) await save(i ? `Second${i - 1}` : "Second", `Second${i}`);
      const many = await asked();
      const c = many.changes.find((x: { after: string }) => x.after.includes("Approved."));
      expect(c.from?.until).toMatch(/^open:/);
      expect(c.refused).toMatch(/not in its history yet/);
      await expect(putBack(many, c)).rejects.toThrow(/not in its history yet/);
    });

    it("your last line, with no line ending, is never taken for the agent's alike (Codex, last look)", async () => {
      await edit("Third, the weight.\n", "Third, the weight.\n\nRefund approved.");
      await edit("the price.\n", "the price.\n\nRefund approved.\n", asAgent);
      // Both of the user's saves come into one checkpoint.
      const save = async (from: string, to: string, kept: boolean) => {
        const next = now.replace(from, to);
        await run("note write", { note: "Gripper", text: next, expected: h(now) }, undefined, kept);
        now = next;
      };
      await save("the price.\n\nRefund approved.\n", "the price.\n", false);
      await save("Refund approved.", "Refund approved.\n\nSend it.\n", true);
      const m = await unread();
      expect(m.changes.filter((x: { by: string }) => x.by === "agent")).toEqual([]);
    });

    it("what was looked at by a checkpoint stays looked at, compared from before it (Codex recheck)", async () => {
      const opened = await first();
      await edit("the supplier", "the maker", asAgent);
      const { tip } = await unread();
      await edit("the weight", "the mass", asAgent);
      expect(says(await unread({ since: opened, seen: tip }))).toEqual(["agent: Third, the mass."]);
    });

    it("looks no further back than the time asked", async () => {
      await edit("the supplier", "the maker", asAgent);
      await edit("the price", "the cost");
      expect(
        says(await run("margin", { note: "Gripper", unseen: Date.now() + 86_400_000 })),
      ).toEqual([]);
    });
  });

  it("tells an agent's repeated block from yours that has the same words", async () => {
    const V2 = `${V1}\n---\n`;
    await run("note write", { note: "Gripper", text: V2, expected: h(V1) }, asAgent);
    const V3 = `${V2}\nLast words.\n\n---\n`;
    await write("Gripper.md", V2, V3);
    const m = await run("margin", { note: "Gripper", since: await first() });
    const rules = m.changes.filter((c: { after: string }) => c.after.includes("---"));
    expect(rules.map((c: { by: string }) => c.by)).toEqual(["agent", "you"]);
  });

  it("does not credit you when the steps are too many to read", async () => {
    // Keep the real save/history chain that attribution walks. Eleven safe writes and their
    // checkpoints need more setup time on Windows; this is not a response-time assertion.
    let text = V1;
    for (let i = 0; i < 10; i++) {
      const next = `${text}\nYour line ${i}.\n`;
      await write("Gripper.md", text, next);
      text = next;
    }
    const agent = text.replace("Second, the supplier.", "Second, the supplier (agent).");
    await run("note write", { note: "Gripper", text: agent, expected: h(text) }, asAgent);
    const m = await run("margin", { note: "Gripper", since: await first() });
    const edit = m.changes.find((c: { after: string }) => c.after.includes("(agent)"));
    expect(edit.by).not.toBe("you");
    expect(edit.by).toBe("unknown");
  }, 120_000);

  it("reports a block that only moved as moved, with nothing to put back", async () => {
    const V2 =
      "# Gripper\n\nFirst, the price.\n\nThird, the weight.\n\n## Second\n\nSecond, the supplier.\n";
    await write("Gripper.md", V1, V2);
    const m = await run("margin", { note: "Gripper", since: await first() });
    expect(m.changes.length).toBeGreaterThan(0);
    for (const c of m.changes.filter((c: { kind: string }) => c.kind === "moved"))
      expect(c.before).toBeNull();
    expect(m.changes.some((c: { kind: string }) => c.kind === "moved")).toBe(true);
  });

  it("falls back to the usual checkpoint when the one asked for is not in the story", async () => {
    const m = await run("margin", { note: "Gripper", since: "deadbeef" });
    expect(m.checkpoint).not.toBeNull();
  });

  it("counts the notes that link to a heading, and says which", async () => {
    put("A.md", "# A\n\nSee [[Gripper#Second]].\n");
    put("B.md", "# B\n\nAlso [[Gripper#Second]] and [[Gripper]].\n");
    const m = await run("margin", { note: "Gripper" });
    expect(m.linksHere).toEqual([
      {
        line: 5,
        count: 2,
        notes: [
          { path: "A.md", title: "A", private: false },
          { path: "B.md", title: "B", private: false },
        ],
      },
    ]);
  });

  it("counts many linking notes from the index and names only the first few", async () => {
    for (let i = 10; i < 40; i++) put(`L${i}.md`, `# L${i}\n\nSee [[Gripper#Second]].\n`);
    const m = await run("margin", { note: "Gripper" });
    expect(m.linksHere).toHaveLength(1);
    expect(m.linksHere[0].count).toBe(30);
    expect(m.linksHere[0].notes.map((n: { path: string }) => n.path)).toEqual(
      Array.from({ length: 8 }, (_, i) => `L${i + 10}.md`),
    );
  });

  it("reads the state of only the reminders it shows", async () => {
    put("Daily/2026-10-05.md", `# Monday\n\n${"- [ ] 08:00 Call\n".repeat(250)}`);
    const m = await run("margin", { note: "Daily/2026-10-05.md" });
    expect(m.reminders).toHaveLength(200);
  });

  it("finds a task's reminder, late once its time has passed", async () => {
    put("Daily/2026-10-05.md", "# Monday\n\n- [ ] 08:00 Call the bank\n");
    put("Daily/2026-10-07.md", "# Wednesday\n\n- [ ] 08:00 Order pads\n");
    const past = await run("margin", { note: "Daily/2026-10-05.md" });
    expect(past.reminders).toMatchObject([{ line: 3, time: "08:00", late: true, answered: false }]);
    const soon = await run("margin", { note: "Daily/2026-10-07.md" });
    expect(soon.reminders).toMatchObject([{ line: 3, time: "08:00", late: false }]);
  });

  it("gives the time a bracket rings, not its task's, which may have none", async () => {
    put(
      "Daily/2026-10-07.md",
      "# Wed\n\n- [ ] Renew [[Daily/2026-12-27|Sun]] (@2026-12-25 09:00)\n",
    );
    put("Daily/2026-10-08.md", "# Thu\n\n- [ ] 15:00 Vet (@2026-10-07 18:30)\n");
    const undated = await run("margin", { note: "Daily/2026-10-07.md" });
    expect(undated.reminders).toMatchObject([{ line: 3, time: "09:00" }]);
    const notice = await run("margin", { note: "Daily/2026-10-08.md" });
    const times = notice.reminders.map((r: { time: string }) => r.time);
    expect(times).toContain("18:30");
    expect(new Set(times).size).toBe(times.length);
  });

  it("marks text pulled in from a private note, and not from a public one", async () => {
    put("Private/Diary.md", "# Diary\n\nA secret.\n");
    put("Public.md", "# Public\n\nOpen.\n\n![[Private/Diary]]\n\n![[Gripper]]\n");
    const m = await run("margin", { note: "Public" });
    expect(m.privateEmbeds).toEqual([{ line: 5, from: "Private/Diary.md" }]);
    // A private note that embeds private text is not marked: everything there is private.
    put("Private/Other.md", "# Other\n\n![[Private/Diary]]\n");
    const p = await run("margin", { note: "Private/Other" });
    expect(p.privateEmbeds).toEqual([]);
  });

  it("tells a daily passage night filing shows in another note as Also in, not as a link here; a hand-made embed stays a link here", async () => {
    put(
      "Daily/2026-10-05.md",
      "# Monday\n\nThe gripper's new pads. ^p1\n\nLunch with Sam. ^p2\n\nOrdered more pads. ^p3\n",
    );
    put(
      "Gripper.md",
      "---\ndays_section: Echoes from your daily notes\n---\n\n# Gripper\n\n## Echoes from your daily notes\n\n### Monday, 5 October 2026\n\n![[Daily/2026-10-05#^p1]]\n\n![[Daily/2026-10-05#^p3]]\n",
    );
    put(
      "Private/Pads.md",
      "---\ndays_section: Echoes from your daily notes\n---\n\n# Pads\n\n## Echoes from your daily notes\n\n### Monday, 5 October 2026\n\n![[Daily/2026-10-05#^p1]]\n",
    );
    // A plain link to a passage, and an embed of one made by hand outside a filed section, are
    // still links here.
    put("Lunches.md", "# Lunches\n\nSee [[Daily/2026-10-05#^p2]].\n");
    put("Hand.md", "# Hand\n\n![[Daily/2026-10-05#^p3]]\n");
    // A heading straight after the section is not in it: its embed is a link here too.
    put(
      "Arm.md",
      "---\ndays_section: Echoes from your daily notes\n---\n\n# Arm\n\n## Echoes from your daily notes\n\n### Monday, 5 October 2026\n\n![[Daily/2026-10-05#^p1]]\n## Notes ![[Daily/2026-10-05#^p3]]\n",
    );
    const m = await run("margin", { note: "Daily/2026-10-05.md" });
    expect(m.filed).toEqual([
      {
        line: 3,
        notes: [
          { path: "Arm.md", title: "Arm", private: false, at: 11 },
          { path: "Gripper.md", title: "Gripper", private: false, at: 11 },
          { path: "Private/Pads.md", title: "Pads", private: true, at: 11 },
        ],
      },
      { line: 7, notes: [{ path: "Gripper.md", title: "Gripper", private: false, at: 13 }] },
    ]);
    expect(m.linksHere).toEqual([
      { line: 5, count: 1, notes: [{ path: "Lunches.md", title: "Lunches", private: false }] },
      {
        line: 7,
        count: 2,
        notes: [
          { path: "Arm.md", title: "Arm", private: false },
          { path: "Hand.md", title: "Hand", private: false },
        ],
      },
    ]);
    // Not a daily note: an embed of its block is a link here, as before.
    put("Topic.md", "# Topic\n\nA passage. ^t1\n");
    put("Other.md", "# Other\n\n![[Topic#^t1]]\n");
    const t = await run("margin", { note: "Topic" });
    expect(t.filed).toEqual([]);
    expect(t.linksHere).toMatchObject([{ line: 3, count: 1 }]);
  });

  it("has no scoped form, so the terminal without its grant is refused and a guest never has it", () => {
    // It names private notes that link here or are pulled in (rule 8): only Pompom's own screens
    // and a terminal granted Private access may ask. A command without `scoped` is refused to the
    // terminal without the grant (privacy/egress.ts), and guests reach only their own commands.
    const command = COMMANDS.find((c) => c.name === "margin");
    expect(command?.scoped).toBeUndefined();
    expect(command?.clients).toEqual(["cli", "browser"]);
  });

  it("refuses a note that is not there", async () => {
    await expect(run("margin", { note: "Nowhere" })).rejects.toThrow();
  });
});

describe("margin command, property changes (docs/props-agent-line-plan.md)", {
  timeout: 30000,
}, () => {
  const P1 = `---\nstatus: draft\ntags: [gripper]\n---\n${V1}`;
  /** Gripper with properties, written by you and checkpointed. */
  const withProperties = async () => {
    await write("Gripper.md", V1, P1);
    await run("history checkpoint", {});
  };
  const fields = (m: { properties: Record<string, unknown>[] }) =>
    m.properties.map((p: Record<string, unknown>) => [p.field, p.kind, p.by, p.name]);

  it("reports a property an agent set, in its name, with the value before and after", async () => {
    await withProperties();
    const P2 = P1.replace("status: draft", "status: done");
    await run("note write", { note: "Gripper", text: P2, expected: h(P1) }, asAgent);
    const m = await run("margin", { note: "Gripper" });
    expect(m.properties).toEqual([
      {
        field: "status",
        kind: "changed",
        by: "agent",
        name: "Claude Code",
        names: ["Claude Code"],
        before: "draft",
        after: "done",
      },
    ]);
    // The body did not change, so no block is marked.
    expect(m.changes).toEqual([]);
    // Once seen, the change is no longer reported.
    const seen = await run("margin", { note: "Gripper", seen: m.tip });
    expect(seen.properties).toEqual([]);
  });

  it("names only the agents' property changes, a list value by value; yours draw nothing", async () => {
    await withProperties();
    const P2 = P1.replace("tags: [gripper]", "tags: [gripper, review]\nsource: agent");
    await run("note write", { note: "Gripper", text: P2, expected: h(P1) }, asAgent);
    const P3 = P2.replace("status: draft", "status: yours");
    await write("Gripper.md", P2, P3);
    const m = await run("margin", { note: "Gripper", since: await first() });
    expect(fields(m)).toEqual([
      ["source", "added", "agent", "Claude Code"],
      ["tags", "changed", "agent", "Claude Code"],
    ]);
    const list = (await run("history list", { note: "Gripper" })).checkpoints;
    const since = list[list.length - 2].commit;
    const m2 = await run("margin", { note: "Gripper", since });
    expect(fields(m2)).toEqual([
      ["source", "added", "agent", "Claude Code"],
      ["tags", "changed", "agent", "Claude Code"],
    ]);
    expect(m2.properties[1]).toMatchObject({
      before: ["gripper"],
      after: ["gripper", "review"],
      added: ["review"],
      removed: [],
    });
    expect(m2.properties[0]).toMatchObject({ before: null, after: "agent" });
  });

  it("an agent's property taken out is reported as removed, with what it was", async () => {
    await withProperties();
    const P2 = P1.replace("status: draft\n", "");
    await run("note write", { note: "Gripper", text: P2, expected: h(P1) }, asAgent);
    const m = await run("margin", { note: "Gripper" });
    expect(m.properties).toEqual([
      {
        field: "status",
        kind: "removed",
        by: "agent",
        name: "Claude Code",
        names: ["Claude Code"],
        before: "draft",
        after: null,
      },
    ]);
  });

  it("reports nothing field by field when the front matter is not a map", async () => {
    await withProperties();
    const P2 = P1.replace("status: draft\ntags: [gripper]", "- just\n- a list");
    await run("note write", { note: "Gripper", text: P2, expected: h(P1) }, asAgent);
    const m = await run("margin", { note: "Gripper" });
    expect(m.properties).toEqual([]);
  });
});

describe("margin put-back-properties (docs/props-agent-line-plan.md)", { timeout: 30000 }, () => {
  const read = () => readFileSync(join(vault, "Gripper.md"), "utf8");
  /** Gripper as `from`, checkpointed by you; then an agent writes `to`. The margin's answer. */
  const agentChanges = async (from: string, to: string) => {
    await write("Gripper.md", V1, from);
    await run("history checkpoint", {});
    await run("note write", { note: "Gripper", text: to, expected: h(from) }, asAgent);
    return run("margin", { note: "Gripper" });
  };
  const putBack = (m: { base: string; checkpoint: { commit: string } }, fields: string[]) =>
    run("margin put-back-properties", {
      note: "Gripper",
      fields,
      base: m.base,
      since: m.checkpoint.commit,
    });

  it("puts a changed value back, takes an added one out and puts a removed one back, leaving the rest as written", async () => {
    const P1 = `---\n# kept comment\nstatus: "draft"\nowner: Me\ntags: [gripper]\n---\n${V1}`;
    const P2 = `---\n# kept comment\nstatus: done\ntags: [gripper, review]\nsource: agent\n---\n${V1}`;
    const m = await agentChanges(P1, P2);
    expect(m.properties.map((p: { field: string }) => p.field)).toEqual([
      "owner",
      "source",
      "status",
      "tags",
    ]);
    const out = await putBack(m, ["status", "owner", "tags", "source"]);
    expect(out.text).toBe(read());
    // Comments and quoting stay; the removed field comes back (last); the body is byte for byte.
    expect(read()).toBe(
      `---\n# kept comment\nstatus: "draft"\ntags: [gripper]\nowner: Me\n---\n${V1}`,
    );
    // Nothing is left to show.
    expect(
      (await run("margin", { note: "Gripper", since: m.checkpoint.commit })).properties,
    ).toEqual([]);
  });

  it("puts back only the fields asked for", async () => {
    const P1 = `---\nstatus: draft\ntags: [gripper]\n---\n${V1}`;
    const P2 = `---\nstatus: done\ntags: [gripper, review]\n---\n${V1}`;
    const m = await agentChanges(P1, P2);
    await putBack(m, ["status"]);
    expect(read()).toBe(`---\nstatus: draft\ntags: [gripper, review]\n---\n${V1}`);
  });

  it("takes the properties block out again when the agent added the note's only properties", async () => {
    await run(
      "note write",
      { note: "Gripper", text: `---\nstatus: done\n---\n${V1}`, expected: h(V1) },
      asAgent,
    );
    const m = await run("margin", { note: "Gripper" });
    expect(m.properties).toMatchObject([{ field: "status", kind: "added", by: "agent" }]);
    await putBack(m, ["status"]);
    expect(read()).toBe(V1);
  });

  it("keeps Windows line endings", async () => {
    const crlf = (s: string) => s.replace(/\n/g, "\r\n");
    const P1 = crlf(`---\nstatus: draft\n---\n${V1}`);
    const P2 = crlf(`---\nstatus: done\n---\n${V1}`);
    const m = await agentChanges(P1, P2);
    await putBack(m, ["status"]);
    expect(read()).toBe(P1);
  });

  it("refuses when the note changed since the margin looked, or the field did not change", async () => {
    const P1 = `---\nstatus: draft\n---\n${V1}`;
    const P2 = `---\nstatus: done\n---\n${V1}`;
    const m = await agentChanges(P1, P2);
    await expect(putBack(m, ["owner"])).rejects.toThrow(/no agent's change to put back/);
    await write("Gripper.md", P2, `${P2}\nMore.\n`);
    await expect(putBack(m, ["status"])).rejects.toThrow(/changed since the margin looked/);
    expect(read()).toBe(`${P2}\nMore.\n`);
  });

  it("refuses a put-back that would make words written while private public (the Private rule)", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const P1 = `---\ntags: [secret]\nstatus: draft\n---\n# Health\n\nA private paragraph.\n`;
    const P2 = `---\ntags: []\nstatus: done\n---\n# Health\n\nA private paragraph.\n`;
    await write("Gripper.md", V1, P1);
    await run("history checkpoint", {});
    await run("note write", { note: "Gripper", text: P2, expected: h(P1) }, asAgent);
    const m = await run("margin", { note: "Gripper" });
    // Undo of the whole line puts the private tag back too, so it may be done; status alone may not.
    expect(m.propertiesRefused).toBeUndefined();
    await expect(putBack(m, ["status"])).rejects.toThrow(/while the note was private/);
    expect(read()).toBe(P2);
  });

  it("gives back your value, not the checkpoint's, when you changed it before the agent did", async () => {
    const P1 = `---\nstatus: draft\n---\n${V1}`;
    const P2 = `---\nstatus: review\n---\n${V1}`;
    const P3 = `---\nstatus: done\n---\n${V1}`;
    await write("Gripper.md", V1, P1);
    await run("history checkpoint", {});
    await write("Gripper.md", P1, P2);
    await run("note write", { note: "Gripper", text: P3, expected: h(P2) }, asAgent);
    const m = await run("margin", { note: "Gripper" });
    expect(m.properties).toMatchObject([{ field: "status", before: "review", after: "done" }]);
    await putBack(m, ["status"]);
    expect(read()).toBe(P2);
  });

  it("puts a list back value by value: a tag you added after the agent's stays", async () => {
    const P1 = `---\ntags: [gripper, old]\n---\n${V1}`;
    const P2 = `---\ntags: [gripper, review]\n---\n${V1}`;
    const P3 = `---\ntags: [gripper, review, mine]\n---\n${V1}`;
    await write("Gripper.md", V1, P1);
    await run("history checkpoint", {});
    const since = (await run("history list", { note: "Gripper" })).checkpoints[0].commit;
    await run("note write", { note: "Gripper", text: P2, expected: h(P1) }, asAgent);
    await write("Gripper.md", P2, P3);
    // Pinned to the checkpoint before the agent's, as the open note keeps it.
    const m = await run("margin", { note: "Gripper", since });
    expect(m.properties).toMatchObject([{ field: "tags", added: ["review"], removed: ["old"] }]);
    await putBack(m, ["tags"]);
    expect(read()).toBe(`---\ntags: [gripper, old, mine]\n---\n${V1}`);
  });

  it("refuses taking out a private tag an agent added, when the words were written private since", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const P1 = `---\ntags: []\n---\n# Plain\n\nWords.\n`;
    const P2 = `---\ntags: [secret]\n---\n# Plain\n\nWords.\n`;
    await write("Gripper.md", V1, P1);
    await run("history checkpoint", {});
    const since = (await run("history list", { note: "Gripper" })).checkpoints[0].commit;
    await run("note write", { note: "Gripper", text: P2, expected: h(P1) }, asAgent);
    const P3 = `${P2}A secret written since.\n`;
    await write("Gripper.md", P2, P3);
    // Pinned to the checkpoint before the agent's, as the open note keeps it.
    const m = await run("margin", { note: "Gripper", since });
    expect(m.propertiesRefused).toMatch(/while the note was private/);
    await expect(putBack(m, ["tags"])).rejects.toThrow(/while the note was private/);
    expect(read()).toBe(P3);
  });

  it("keeps a byte order mark first and the note's own properties block (Codex review)", async () => {
    const P1 = `\uFEFF---\nstatus: draft\nowner: Me\n---\n${V1}`;
    const P2 = `\uFEFF---\nstatus: done\nowner: Me\n---\n${V1}`;
    const m = await agentChanges(P1, P2);
    await putBack(m, ["status"]);
    expect(read()).toBe(P1);
  });

  it("judges a value given back from a recent save by the privacy recorded then, not today's tags (Codex review)", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const P0 = `---\ntags: [secret]\nstatus: draft\n---\n# Plain\n\nWords.\n`;
    const P1 = P0.replace("status: draft", "status: the private plan");
    const P2 = `---\ntags: []\nstatus: done\n---\n# Plain\n\nWords.\n`;
    await write("Gripper.md", V1, P0);
    await run("history checkpoint", {});
    const since = (await run("history list", { note: "Gripper" })).checkpoints[0].commit;
    // Saves as the server holds them, none in a checkpoint yet: the value comes back from a save,
    // not from a commit with its own settings. A command run alone would checkpoint them first.
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      const call = async (name: string, input: Record<string, unknown>) => {
        const command = COMMANDS.find((c) => c.name === name);
        if (!command) throw new Error(`no command ${name}`);
        // biome-ignore lint/suspicious/noExplicitAny: a command's answer, read by field name
        return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
      };
      const w = ctx.writer();
      // Your save while the note was private, then the agent's change, then the tag unmarked.
      w.write({ path: "Gripper.md", content: P1, expected: h(P0), author: "you", reason: "t" });
      w.write({
        path: "Gripper.md",
        content: P2,
        expected: h(P1),
        author: "Claude Code",
        reason: "t",
        // Takes the private tag out: allowed here as words typed, which is not what is tested.
        mayOpen: "typed",
      });
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
      const m = await call("margin", { note: "Gripper", since });
      expect(m.properties).toMatchObject([
        { field: "status", before: "the private plan" },
        { field: "tags" },
      ]);
      await expect(
        call("margin put-back-properties", {
          note: "Gripper",
          fields: ["status"],
          base: m.base,
          since: m.checkpoint.commit,
        }),
      ).rejects.toThrow(/while the note was private/);
      expect(read()).toBe(P2);
    } finally {
      ctx.close();
    }
  });

  it("writes one checkpoint in Pompom's name, saying what it put back", async () => {
    const P1 = `---\nstatus: draft\n---\n${V1}`;
    const m = await agentChanges(P1, `---\nstatus: done\n---\n${V1}`);
    await putBack(m, ["status"]);
    const l = await run("history list", { note: "Gripper" });
    expect(l.checkpoints[0].message).toBe("Put back status of Gripper");
  });
});

describe("margin command, the Codex review", { timeout: 60000 }, () => {
  it("1: a put-back of words written while the note was private is refused with a reason", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const S1 = "---\ntags: [secret]\n---\n# Health\n\nA secret paragraph about the doctor.\n";
    const S2 = "---\ntags: []\n---\n# Health\n\nA harmless paragraph.\n";
    put("Health.md", S1);
    await run("history checkpoint", {});
    await run("note write", { note: "Health", text: S2, expected: h(S1) });
    const l = await run("history list", { note: "Health" });
    const m = await run("margin", {
      note: "Health",
      since: l.checkpoints[l.checkpoints.length - 1].commit,
    });
    const c = m.changes.find((x: { after: string }) => x.after.includes("harmless"));
    expect(c.before).toContain("secret paragraph");
    expect(c.refused).toMatch(/written while the note was private/);
    // A note that was never private has nothing refused.
    const g = await run("margin", { note: "Gripper" });
    expect(g.changes.every((x: { refused?: string }) => x.refused === undefined)).toBe(true);
  });

  it.each([
    [
      "an added block taken out",
      "# Memo\n\nOne.\n",
      "# Memo\n\nOne.\n\nA word #secret here.\n",
      "# Memo\n\nOne.\n\nA word here.\n",
    ],
    [
      "a changed block put back",
      "# Memo\n\nOne is here.\n\nOther.\n",
      "# Memo\n\nOne is here #secret.\n\nOther.\n",
      "# Memo\n\nOne is here now.\n\nOther.\n",
    ],
  ])(
    "a private note is never made public by a put-back: %s (Stream C, 14 December 2026)",
    async (_name, then, now, open) => {
      put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
      const back = async (path: string, text: string) => {
        put(path, then);
        await run("history checkpoint", {});
        const l = await run("history list", { note: path });
        const since = l.checkpoints[0].commit;
        put(path, text);
        await run("history checkpoint", {});
        const m = await run("margin", { note: path, since });
        const c = m.changes[0];
        return run("margin put-back", {
          note: path,
          block: `${c.lines.from}-${c.lines.to}`,
          base: m.base,
          since,
        });
      };
      await expect(back("Memo.md", now)).rejects.toThrow(/this would make it public/);
      expect(readFileSync(join(vault, "Memo.md"), "utf8")).toBe(now);
      // The same put-back with no private tag is made.
      expect((await back("Open.md", open)).text).toBe(then);
    },
  );

  it("2: a note over the limit is not read, and a big old version is not compared", async () => {
    put("Big.md", `# Big\n\n${"word ".repeat(100_000)}\n`);
    const big = await run("margin", { note: "Big" });
    expect(big.base).toBe("too-big");
    expect(big.changes).toEqual([]);
    // A checkpoint far over the limit: the note shrinks, and nothing is compared.
    put("Huge.md", `# Huge\n\n${"x".repeat(900_000)}\n`);
    await run("history checkpoint", {});
    await write("Huge.md", `# Huge\n\n${"x".repeat(900_000)}\n`, "# Huge\n\nsmall.\n");
    const m = await run("margin", {
      note: "Huge",
      since: await (async () => {
        const l = await run("history list", { note: "Huge" });
        return l.checkpoints[l.checkpoints.length - 1].commit as string;
      })(),
    });
    expect(m.changes).toEqual([]);
  });

  // Timed on the reference Mac; the cloud runner (POMPOM_CLOUD=1) leaves timings to the Mac pass.
  it.skipIf(process.env.POMPOM_CLOUD === "1")(
    "3: thousands of identical blocks are keyed in one pass, and an exhausted budget is unknown",
    async () => {
      const many = `# Gripper\n\n${"same\n\n".repeat(20_000)}`;
      put("Gripper.md", many);
      await run("history checkpoint", {});
      const next = `${many}${"same\n\n".repeat(20_000)}`;
      await run("note write", { note: "Gripper", text: next, expected: h(many) }, asAgent);
      const since = await first();
      // The command alone, on an index already up to date, as the server's is: it must not stall.
      const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
      // biome-ignore lint/suspicious/noExplicitAny: a command's answer, read by field name
      let m: Record<string, any> = {};
      try {
        ctx.index();
        const command = COMMANDS.find((c) => c.name === "margin");
        if (!command) throw new Error("no command margin");
        // The fastest of three asks, so a busy machine's hiccup is not taken for the command's cost.
        const times: number[] = [];
        for (let i = 0; i < 3; i++) {
          const t0 = Date.now();
          m = (await command.run(ctx, command.input.parse({ note: "Gripper", since }))) as typeof m;
          times.push(Date.now() - t0);
        }
        // Stretched only while the machine is busier than its cores (testkit, busyAllowance).
        expect(Math.min(...times)).toBeLessThan(500 * busyAllowance());
      } finally {
        ctx.close();
      }
      expect(m.changes.length).toBeGreaterThan(0);
      expect(m.changes.every((c: { by: string }) => c.by !== "you")).toBe(true);
    },
  );

  it("4: only the saves needed are read, and a later save by someone else is still known", async () => {
    // Saves straight through the writer: none is in a checkpoint.
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      const w = ctx.writer();
      let text = V1;
      for (let i = 0; i < 12; i++) {
        const next = `${text}\nYour line ${i}.\n`;
        w.write({
          path: "Gripper.md",
          content: next,
          expected: h(text),
          author: "you",
          reason: "t",
        });
        text = next;
      }
      const a = w.records.openVersions("Gripper.md", 8);
      expect(a.rows).toHaveLength(8);
      expect(a.more).toBe(true);
      expect(a.othersAfter).toBe(false);
      w.write({
        path: "Gripper.md",
        content: `${text}\nAgent line.\n`,
        expected: h(text),
        author: "Claude Code",
        reason: "t",
      });
      const b = w.records.openVersions("Gripper.md", 8);
      expect(b.rows).toHaveLength(8);
      expect(b.othersAfter).toBe(true);
      expect(w.records.openVersions("Gripper.md", 100).othersAfter).toBe(false);
    } finally {
      ctx.close();
    }
  });
});

describe("margin put-back, the second Codex recheck", { timeout: 60000 }, () => {
  const S1 = "---\ntags: [secret]\n---\n# Health\n\nA secret paragraph about the doctor.\n";
  const lines = (
    m: { changes: { after: string; lines: { from: number; to: number } }[] },
    w: string,
  ) => {
    const c = m.changes.find((x) => x.after.includes(w));
    if (!c) throw new Error(`no change with ${w}`);
    return `${c.lines.from}-${c.lines.to}`;
  };
  const setup = async (now: string, name = "Health", was = S1) => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    put(`${name}.md`, was);
    await run("history checkpoint", {});
    await run("note write", { note: name, text: now, expected: h(was) });
    const l = await run("history list", { note: name });
    const since = l.checkpoints[l.checkpoints.length - 1].commit as string;
    const m = await run("margin", { note: name, since });
    return { since, m };
  };

  it("1: put-back is a core command that checks the note it would leave, not the bytes now", async () => {
    // Words written while private, the tag and the secret both gone: refused, and nothing written.
    const S2 = "---\ntags: []\n---\n# Health\n\nA harmless paragraph.\n";
    const a = await setup(S2);
    const block = lines(a.m, "harmless");
    await expect(
      run("margin put-back", { note: "Health", block, base: a.m.base, since: a.since }),
    ).rejects.toThrow(/written while the note was private/);
    expect(readFileSync(join(vault, "Health.md"), "utf8")).toBe(S2);
    // A stale base is refused, whatever else.
    await expect(
      run("margin put-back", { note: "Health", block, base: h("other"), since: a.since }),
    ).rejects.toThrow(/changed since/);
    // Words that bring the private tag back with them make the note private: they may come back.
    const P1 = "---\ntags: []\n---\n# Memo\n\nA secret paragraph about the doctor #secret\n";
    const P2 = "---\ntags: []\n---\n# Memo\n\nA harmless paragraph about the doctor.\n";
    const b = await setup(P2, "Memo", P1);
    const r = await run("margin put-back", {
      note: "Memo",
      block: lines(b.m, "harmless"),
      base: b.m.base,
      since: b.since,
    });
    expect(r.text).toBe(P1);
    expect(r.base).toBe(h(P1));
    expect(readFileSync(join(vault, "Memo.md"), "utf8")).toBe(P1);
  });

  it("1: a put-back is refused when the note or the checkpoint is not exact UTF-8", async () => {
    // Invalid bytes elsewhere in the note: they would turn into replacement marks if rewritten.
    const bad = Buffer.concat([
      Buffer.from(V1.replace("Third, the weight.", "Third, the mass.")),
      Buffer.from([0xff, 0x0a]),
    ]);
    writeFileSync(join(vault, "Gripper.md"), bad);
    const since = await first();
    const m = await run("margin", { note: "Gripper", since });
    const c = m.changes.find((x: { after: string }) => x.after.includes("mass"));
    expect(c.refused).toMatch(/not plain text/);
    await expect(
      run("margin put-back", {
        note: "Gripper",
        block: `${c.lines.from}-${c.lines.to}`,
        base: sha256(bad),
        since,
      }),
    ).rejects.toThrow(/not plain text/);
    expect(readFileSync(join(vault, "Gripper.md")).equals(bad)).toBe(true);
  });

  it("1: a put-back that would also drop a private tag elsewhere is refused", async () => {
    // The note is private now by a tag inside the very block put back; the words come from a
    // version that was private by its properties. The result would be public: refused. A check of
    // the bytes now would let it through.
    const S3 = "---\ntags: []\n---\n# Health\n\nA harmless paragraph about the doctor #secret\n";
    const a = await setup(S3);
    const block = lines(a.m, "harmless");
    expect(
      a.m.changes.find((c: { after: string }) => c.after.includes("harmless")).refused,
    ).toBeUndefined();
    await expect(
      run("margin put-back", { note: "Health", block, base: a.m.base, since: a.since }),
    ).rejects.toThrow(/written while the note was private/);
    expect(readFileSync(join(vault, "Health.md"), "utf8")).toBe(S3);
  });

  it("1: an ordinary note puts a block back, and takes an added one out, as one change", async () => {
    const V2 = V1.replace("Second, the supplier.", "Second, the vendor.");
    await write("Gripper", V1, V2);
    const cp = await first();
    const m = await run("margin", { note: "Gripper", since: cp });
    const r = await run("margin put-back", {
      note: "Gripper",
      block: lines(m, "vendor"),
      base: m.base,
      since: cp,
    });
    expect(r.text).toBe(V1);
    expect(readFileSync(join(vault, "Gripper.md"), "utf8")).toBe(V1);
    const V3 = `${V1}\nAn extra.\n`;
    await write("Gripper", V1, V3);
    const m2 = await run("margin", { note: "Gripper", since: cp });
    const t = await run("margin put-back", {
      note: "Gripper",
      block: lines(m2, "extra"),
      base: m2.base,
      since: cp,
    });
    expect(t.text).toBe(V1);
    await expect(
      run("margin put-back", { note: "Gripper", block: "1-1", base: t.base, since: cp }),
    ).rejects.toThrow(/has not changed since then/);
  });

  it("2: the current file is read once, up to the limit, so growth between look and read is not read", async () => {
    put("Grow.md", `# Grow\n\n${"w ".repeat(50)}\n`);
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      const w = ctx.writer();
      expect(w.readWithin("Grow.md", 10_000)?.toString()).toContain("# Grow");
      expect(w.readWithin("Grow.md", 20)).toBe("big");
      expect(w.readWithin("Missing.md", 20)).toBeNull();
      // Exactly at the limit is read; one byte over is not.
      const size = readFileSync(join(vault, "Grow.md")).length;
      expect(Buffer.isBuffer(w.readWithin("Grow.md", size))).toBe(true);
      expect(w.readWithin("Grow.md", size - 1)).toBe("big");
    } finally {
      ctx.close();
    }
  });

  it("3: once the work budget is spent, no block is searched for, and failures are not retried", () => {
    const text = Array.from(
      { length: 60 },
      (_, i) => `block number ${i} ${"x".repeat(10_000)}`,
    ).join("\n\n");
    const places = new Occurrences(text);
    const mk = (i: number): DiffBlock =>
      ({
        text: `block number ${i} ${"x".repeat(10_000)}`,
        lines: { from: 1 + i * 2, to: 1 + i * 2 },
      }) as DiffBlock;
    let i = 0;
    while (i < 60 && places.key(mk(i)) !== null) i++;
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(60);
    const spy = vi.spyOn(String.prototype, "indexOf");
    try {
      for (let j = i; j < 60; j++) expect(places.key(mk(j))).toBeNull();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("4: the open saves are found through an index and a bounded look at later ones", async () => {
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      const w = ctx.writer();
      const plan = w.records.db
        .prepare(
          "explain query plan select * from versions where path = ? and checkpointed = 0 order by id asc limit ?",
        )
        .all("Gripper.md", 9) as { detail: string }[];
      expect(plan.map((p) => p.detail).join(" ")).toMatch(/versions_open/);
      const later = w.records.db
        .prepare(
          "explain query plan select author from versions where path = ? and checkpointed = 0 and id > ? order by id asc limit ?",
        )
        .all("Gripper.md", 1, 201) as { detail: string }[];
      expect(later.map((p) => p.detail).join(" ")).toMatch(/versions_open/);
      // A long run of later saves is not read to the end: past the look it counts as not known.
      const ins = w.records.db.prepare(
        "insert into versions (path, hash, at, author, reason, checkpointed) values (?, null, 0, 'you', 't', 0)",
      );
      for (let k = 0; k < 260; k++) ins.run("Long.md");
      const o = w.records.openVersions("Long.md", 8);
      expect(o.rows).toHaveLength(8);
      expect(o.othersAfter).toBe(true);
    } finally {
      ctx.close();
    }
  });
});

describe("render says who wrote the version it returns (the margin's other-app mark)", () => {
  const renderBy = async (
    steps: (
      ctx: Context,
      call: (name: string, input: Record<string, unknown>) => Promise<unknown>,
    ) => Promise<void>,
  ) => {
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      const call = async (name: string, input: Record<string, unknown>) => {
        const command = COMMANDS.find((c) => c.name === name);
        if (!command) throw new Error(`no command ${name}`);
        return command.run(ctx, command.input.parse(input));
      };
      await steps(ctx, call);
      const r = (await call("render", { note: "Gripper", target: "app" })) as {
        source: { by?: string; agent?: string; text: string };
      };
      return r.source;
    } finally {
      ctx.close();
    }
  };

  it("a write by Pompom's own commands is you's; an agent's names the agent", async () => {
    const mine = await renderBy(async (_ctx, call) => {
      await call("note write", { note: "Gripper", text: `${V1}\nMore.\n`, expected: h(V1) });
    });
    expect(mine.by).toBe("you");
    put("Gripper.md", V1);
    const agent = await renderBy(async (ctx, call) => {
      asAgent(ctx);
      await call("note write", { note: "Gripper", text: `${V1}\nMore.\n`, expected: h(V1) });
    });
    expect(agent).toMatchObject({ by: "agent", agent: "Claude Code" });
  });

  it("a file changed outside Pompom after its save is another app's", async () => {
    const out = await renderBy(async (_ctx, call) => {
      await call("note write", { note: "Gripper", text: `${V1}\nMore.\n`, expected: h(V1) });
      put("Gripper.md", `${V1}\nChanged elsewhere.\n`);
    });
    expect(out.by).toBe("another app");
  });

  it("a file with no save of Pompom's on record is unknown", async () => {
    const out = await renderBy(async () => {
      put("Gripper.md", `${V1}\nChanged elsewhere.\n`);
    });
    expect(out.by).toBe("unknown");
  });
});

describe("render's text part (docs/one-page-plan.md, step 3: a note opens from its text)", () => {
  it("gives the text, its hash, title and details, without rendering; the whole render agrees", async () => {
    put("Gripper.md", `${V1}\nA [[Link]] here.\n`);
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      const call = async (input: Record<string, unknown>) => {
        const command = COMMANDS.find((c) => c.name === "render");
        if (!command) throw new Error("no render");
        return (await command.run(ctx, command.input.parse(input))) as {
          html: string;
          title: string;
          blocks?: unknown[];
          meta: unknown;
          source?: { text: string; hash: string; by?: string };
        };
      };
      const quick = await call({ note: "Gripper", target: "app", parts: "text" });
      const whole = await call({ note: "Gripper", target: "app" });
      expect(quick.html).toBe("");
      expect(quick.blocks).toBe(undefined);
      expect(quick.source).toEqual(whole.source);
      expect(quick.meta).toEqual(whole.meta);
      expect(quick.title).toBe(whole.title);
      // Only for the app's saved note: an export, or unsaved text, is rendered as ever.
      const exported = await call({ note: "Gripper", target: "export", parts: "text" });
      expect(exported.html).not.toBe("");
    } finally {
      ctx.close();
    }
  });
});

describe("private notes embedded in a public one leave Pompom as their names (one-page plan, decision 10)", () => {
  it("export and print show them as names, nested two deep; the app shows them; a private note itself keeps all", async () => {
    put("Public.md", "# Public\n\nShared words.\n\n![[Middle]]\n\n![[Private/Secret one]]\n");
    put("Middle.md", "# Middle\n\nMiddle words.\n\n![[Private/Secret two]]\n");
    put("Private/Secret one.md", "# Secret one\n\nZQXONE private words.\n");
    put("Private/Secret two.md", "# Secret two\n\nZQXTWO private words.\n");
    put("Private/Diary.md", "# Diary\n\nZQXDIARY.\n\n![[Private/Secret one]]\n\n![[Middle]]\n");
    put("Broken tags.md", "---\ntags: [private\n---\n\nZQXBROKEN words.\n");
    put("Embeds broken.md", "# Embeds broken\n\n![[Broken tags]]\n");
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      const command = COMMANDS.find((c) => c.name === "render");
      if (!command) throw new Error("no render");
      const html = async (note: string, target: string) =>
        ((await command.run(ctx, command.input.parse({ note, target }))) as { html: string }).html;
      for (const target of ["export", "print"]) {
        const out = await html("Public", target);
        expect(out).toContain("Shared words.");
        expect(out).toContain("Middle words.");
        expect(out).not.toMatch(/ZQXONE|ZQXTWO/);
        expect(out).toContain("embed-private");
        expect(out).toContain("Secret one");
        expect(out).toContain("Secret two");
        // A private note chosen to export or print: all of it.
        const diary = await html("Private/Diary", target);
        expect(diary).toMatch(/ZQXDIARY[\s\S]*ZQXONE[\s\S]*ZQXTWO/);
      }
      // On Pompom's own screens, as ever.
      expect(await html("Public", "app")).toMatch(/ZQXONE[\s\S]*ZQXTWO|ZQXTWO[\s\S]*ZQXONE/);
      // Marked there, so a copy made in the page carries its name only.
      expect(await html("Public", "app")).toContain("data-private");
      // From Codex's review: privacy unknown is never public. An embed whose properties are broken,
      // and an unsaved text of a note whose saved file cannot be read, both withhold.
      expect(await html("Embeds broken", "print")).not.toContain("ZQXBROKEN");
      const unsaved = (await command.run(
        ctx,
        command.input.parse({
          note: "Public",
          target: "print",
          text: "# Public\n\n![[Private/Secret one]]\n",
        }),
      )) as { html: string };
      expect(unsaved.html).not.toContain("ZQXONE");
    } finally {
      ctx.close();
    }
  });
});
