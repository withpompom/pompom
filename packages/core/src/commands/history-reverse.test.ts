// Putting back what was deleted together, through the commands: Editing now and its bursts, a
// checkpoint compared with the one before it, the hash a put-back is approved on, and the two bugs
// found on the old History (problems 5 and 11 in docs/history-plan.md).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyNote, type PrivacyPolicy } from "../privacy/classify.ts";
import { runForClient } from "../privacy/egress.ts";
import { OVERWRITTEN, sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { historyBursts, historyReverse, wholeEdit } from "./history-commands.ts";

let dir: string;
let vault: string;
const NOW = Date.UTC(2026, 9, 10, 14, 0);
/** Minutes after NOW that are still recent today: saves held by a save point expire after 7 days. */
const LATE = Math.floor((Date.now() - NOW) / 60_000) - 1000;
/** The clock at that many minutes after NOW: a save point takes its own time from it. */
const clock = (minutes: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW + minutes * 60_000);
};

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const h = (s: string) => sha256(Buffer.from(s));
const subjects = () =>
  spawnSync("git", ["log", "--format=%an|%s", "main"], { cwd: vault, encoding: "utf8" })
    .stdout.trim()
    .split("\n");

/**
 * Several commands in one process, as one editing session: nothing is checkpointed until it ends.
 * `save` writes as the editor does, at a time given in minutes after NOW.
 */
async function session<T>(
  fn: (s: {
    run: (name: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
    save: (path: string, from: string, to: string, minutes: number) => void;
  }) => Promise<T>,
  minutes = 0,
): Promise<T> {
  const now = NOW + minutes * 60_000;
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now });
  try {
    const run = async (name: string, input: Record<string, unknown>) => {
      const command = COMMANDS.find((c) => c.name === name);
      if (!command) throw new Error(`no command ${name}`);
      return (await command.run(ctx, command.input.parse(input))) as Record<string, unknown>;
    };
    const save = (path: string, from: string, to: string, minutes: number) => {
      const w = ctx.writer();
      w.write({
        path,
        content: to,
        expected: h(from),
        author: "you",
        reason: "Edited",
        mayOpen: "typed",
        // The editor gives the whole text the person typed.
        whole: true,
      });
      const id = (w.records.db.prepare("select max(id) as n from versions").get() as { n: number })
        .n;
      w.records.db
        .prepare("update versions set at = ? where id = ?")
        .run(NOW + minutes * 60_000, id);
      // What another app wrote over is kept with the save that then replaced it, at its moment.
      w.records.db
        .prepare("update versions set at = ? where id = ? and path = ? and reason = ?")
        .run(NOW + minutes * 60_000, id - 1, path, OVERWRITTEN);
    };
    const out = await fn({ run, save });
    await ctx.finish();
    return out;
  } finally {
    ctx.close();
  }
}

const run = (name: string, input: Record<string, unknown>) => session((s) => s.run(name, input));

/** A restore as the terminal makes it: once to see the base, nothing written, then with it. */
async function approve(name: string, input: Record<string, unknown>) {
  const seen = (await run(name, input)) as { written: boolean; base: string };
  expect(seen.written).toBe(false);
  return run(name, { ...input, base: seen.base });
}

const P1 = "We first blamed the pads, which were worn smooth after a month of trials.";
const P2 = "The second trial used new silicone pads and the slipping stopped at once.";
const P3 = "A third trial, with a heavier cup, slipped again at the same angle.";
const P4 = "So the angle matters more than the pads, and the grip force must follow it.";
const LIST = "- Order new silicone pads\n- Measure the angle\n- Try a lighter cup\n";
const V1 = `# Gripper notes\n\n${P1}\n\n${P2}\n\n${P3}\n\n${P4}\n\n${LIST}\n## Next steps\n\nAsk Sam.\n`;
/** The user's deletion: three paragraphs and the list in one go, and a sentence added above them. */
const V2 = V1.replace(`${P2}\n\n${P3}\n\n${P4}\n\n${LIST}\n`, "").replace(
  P1,
  `${P1} It took a week.`,
);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-history-reverse-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
  put("Gripper.md", V1);
  await run("history checkpoint", {});
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe("history reverse", { timeout: 30000 }, () => {
  it("A reported case: Editing now shows one burst, and its deletions come back together in one change", async () => {
    const out = await session(async ({ run, save }) => {
      save("Gripper.md", V1, V2, 1);
      const b = (await run("history bursts", { note: "Gripper" })) as {
        bursts: Array<{ id: number; deleted: string | null }>;
        base: string;
      };
      expect(b.bursts).toHaveLength(1);
      expect(b.bursts[0]?.deleted).toBe("3 paragraphs and a list");
      expect(b.base).toBe(h(V2));
      return run("history reverse", { note: "Gripper", entry: "now" });
    });
    expect(out.written).toBe(true);
    expect(out.exact).toBe(true);
    expect(out.words).toBe("Put back 3 paragraphs and a list");
    expect(read("Gripper.md")).toBe(V1.replace(P1, `${P1} It took a week.`));
    expect(subjects()[0]).toBe("You|Put back 3 paragraphs and a list");
    // One journalled change: change undo takes it out again.
    await run("change undo", { id: out.change });
    expect(read("Gripper.md")).toBe(V2);
  });

  it("two unrelated deletions in one session are two bursts; putting one back leaves the other out", async () => {
    const Va = V1.replace(`${P2}\n\n`, "");
    const Vb = Va.replace(`${P4}\n\n`, "");
    const out = await session(async ({ run, save }) => {
      save("Gripper.md", V1, Va, 5); // 14:05
      save("Gripper.md", Va, Vb, 11); // 14:11
      const b = (await run("history bursts", { note: "Gripper" })) as {
        bursts: Array<{ id: number; deleted: string | null }>;
      };
      expect(b.bursts.map((x) => x.deleted)).toEqual(["a paragraph", "a paragraph"]);
      const second = b.bursts[1]?.id as number;
      return run("history reverse", { note: "Gripper", entry: "now", bursts: String(second) });
    });
    expect(out.written).toBe(true);
    expect(read("Gripper.md")).toBe(Va);
    expect(read("Gripper.md")).not.toContain(P2);
  });

  it("a burst gone since it was read: or the note gone, since it was read: the History rail's offer (skipGone, preview) says stale; a put-back, or a preview without it, is refused", async () => {
    const Va = V1.replace(`${P2}\n\n`, "");
    await session(async ({ run, save }) => {
      save("Gripper.md", V1, Va, 5);
      const b = (await run("history bursts", { note: "Gripper" })) as {
        bursts: Array<{ id: number }>;
      };
      const gone = String((b.bursts[0]?.id as number) + 1000);
      const ask = { note: "Gripper", entry: "now", bursts: gone };
      const offer = await run("history reverse", { ...ask, preview: true, skipGone: true });
      expect(offer.stale).toBe(true);
      expect(offer.written).toBe(false);
      expect(offer.edits).toEqual([]);
      await expect(run("history reverse", { ...ask, preview: true })).rejects.toThrow(/No burst/);
      // Never for a write: what is written is what was asked for, every burst of it.
      await expect(run("history reverse", { ...ask, skipGone: true })).rejects.toThrow(/No burst/);
      const fresh = await run("history reverse", {
        note: "Gripper",
        entry: "now",
        bursts: String(b.bursts[0]?.id),
        preview: true,
        skipGone: true,
      });
      expect(fresh.stale).toBeUndefined();
      expect(fresh.words).toBe("Put back a paragraph");
      // Some gone, some there: what is there is worked out, and the answer still says stale.
      const some = await run("history reverse", {
        note: "Gripper",
        entry: "now",
        bursts: `${b.bursts[0]?.id},${gone}`,
        preview: true,
        skipGone: true,
      });
      expect(some.stale).toBe(true);
      expect(some.words).toBe("Put back a paragraph");
      // A note renamed or moved since it was read: nothing to offer, not an error.
      const moved = await run("history reverse", {
        note: "Moved away.md",
        entry: "now",
        preview: true,
        skipGone: true,
      });
      expect(moved).toMatchObject({ stale: true, offer: "none", edits: [], written: false });
      await expect(
        run("history reverse", { note: "Moved away.md", entry: "now", preview: true }),
      ).rejects.toThrow();
    });
    expect(read("Gripper.md")).toBe(Va);
  });

  it("saves under 30 seconds apart are one burst", async () => {
    const Va = V1.replace(`${P2}\n\n`, "");
    const Vb = Va.replace(`${P3}\n\n`, "");
    await session(async ({ run, save }) => {
      save("Gripper.md", V1, Va, 0);
      save("Gripper.md", Va, Vb, 0.2);
      const b = (await run("history bursts", { note: "Gripper" })) as {
        bursts: Array<{ deleted: string | null; saves: number }>;
      };
      expect(b.bursts).toEqual([expect.objectContaining({ saves: 2, deleted: "2 paragraphs" })]);
    });
  });

  it("put back A, then B on its own later: B lands next to A", async () => {
    const Va = V1.replace(`${P3}\n\n`, ""); // B deleted first
    const Vb = Va.replace(`${P2}\n\n`, ""); // then A
    // Two sessions, each its own checkpoint.
    await session(async ({ save }) => save("Gripper.md", V1, Va, 5));
    await session(async ({ save }) => save("Gripper.md", Va, Vb, 11));
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const [second, first] = list.checkpoints.map((c) => c.commit);
    await run("history reverse", { note: "Gripper", entry: second as string });
    expect(read("Gripper.md")).toBe(Va);
    const again = (await run("history reverse", { note: "Gripper", entry: first as string })) as {
      written: boolean;
      exact: boolean;
    };
    expect(again.exact).toBe(true);
    expect(read("Gripper.md")).toBe(V1);
  });

  it("a checkpoint compares with the one before it; a paragraph written since stays where it is", async () => {
    await session(async ({ save }) => save("Gripper.md", V1, V2, 1));
    const V3 = V2.replace("Ask Sam.\n", "Ask Sam.\n\nAnd about the wrist.\n");
    await session(async ({ save }) => save("Gripper.md", V2, V3, 30));
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const deletion = list.checkpoints[1]?.commit as string;
    const b = (await run("history bursts", { note: "Gripper", entry: deletion })) as {
      bursts: Array<{ deleted: string | null }>;
      before: string;
    };
    expect(b.before).toBe(list.checkpoints[2]?.commit);
    expect(b.bursts.map((x) => x.deleted)).toEqual(["3 paragraphs and a list"]);
    const out = await run("history reverse", { note: "Gripper", entry: deletion });
    expect(out.written).toBe(true);
    expect(read("Gripper.md")).toBe(
      V1.replace(P1, `${P1} It took a week.`).replace(
        "Ask Sam.\n",
        "Ask Sam.\n\nAnd about the wrist.\n",
      ),
    );
  });

  it("approval is bound to the hash shown: on a changed note nothing is written and the preview comes back", async () => {
    await session(async ({ save }) => save("Gripper.md", V1, V2, 1));
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const deletion = list.checkpoints[0]?.commit as string;
    const preview = (await run("history reverse", {
      note: "Gripper",
      entry: deletion,
      preview: true,
    })) as { written: boolean; base: string; edits: unknown[] };
    expect(preview.written).toBe(false);
    expect(preview.base).toBe(h(V2));
    expect(preview.edits).toHaveLength(1);
    // Another app writes meanwhile.
    const V3 = V2.replace("Ask Sam.", "Ask Sam about the arm.");
    put("Gripper.md", V3);
    const late = (await run("history reverse", {
      note: "Gripper",
      entry: deletion,
      base: preview.base,
    })) as { written: boolean; changed: boolean; base: string; edits: unknown[] };
    expect(late.written).toBe(false);
    expect(late.changed).toBe(true);
    expect(late.base).toBe(h(V3));
    expect(read("Gripper.md")).toBe(V3);
  });

  it("a put-back needing a look is only shown until approved with its base", async () => {
    const Va = V1.replace(`${P3}\n\n`, "");
    await session(async ({ save }) => save("Gripper.md", V1, Va, 1));
    // Later, the paragraph after it was deleted too.
    const Vb = Va.replace(`${P4}\n\n`, "");
    await session(async ({ save }) => save("Gripper.md", Va, Vb, 20));
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const first = list.checkpoints[1]?.commit as string;
    const shown = (await run("history reverse", { note: "Gripper", entry: first })) as {
      written: boolean;
      exact: boolean;
      base: string;
      parts: Array<{ status: string; reason?: string }>;
    };
    expect(shown.written).toBe(false);
    expect(shown.exact).toBe(false);
    expect(shown.parts[0]?.status).toBe("after");
    expect(shown.parts[0]?.reason).toMatch(/deleted or changed later/);
    expect(read("Gripper.md")).toBe(Vb);
    await run("history reverse", { note: "Gripper", entry: first, base: shown.base });
    expect(read("Gripper.md")).toBe(Vb.replace(`${P2}\n\n`, `${P2}\n\n${P3}\n\n`));
  });

  it("undoes a put-back from git with --parts all, byte for byte", async () => {
    await session(async ({ save }) => save("Gripper.md", V1, V2, 1));
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    await run("history reverse", { note: "Gripper", entry: list.checkpoints[0]?.commit as string });
    const after = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string; message: string }>;
    };
    expect(after.checkpoints[0]?.message).toBe("Put back 3 paragraphs and a list");
    const undo = await run("history reverse", {
      note: "Gripper",
      entry: after.checkpoints[0]?.commit as string,
      parts: "all",
    });
    expect(undo.written).toBe(true);
    expect(read("Gripper.md")).toBe(V2);
  });

  it("the note's first version has nothing before it: nothing to put back, and no undo", async () => {
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const start = list.checkpoints.at(-1)?.commit as string;
    const b = (await run("history bursts", { note: "Gripper", entry: start })) as {
      first: boolean;
    };
    expect(b.first).toBe(true);
    const out = await run("history reverse", { note: "Gripper", entry: start });
    expect(out.written).toBe(false);
    await expect(
      run("history reverse", { note: "Gripper", entry: start, parts: "all" }),
    ).rejects.toThrow(/first version/);
  });

  it("Chinese: a cut from the middle of one paragraph to the middle of another comes back", async () => {
    const zh =
      "# 抓手\n\n我们先怪垫子，因为用了一个月后已经磨平了，试验时总是打滑。\n\n第二次试验换了新的硅胶垫，打滑马上就停了。\n\n第三次用了更重的杯子，又在同一个角度打滑。\n";
    put("抓手.md", zh);
    await run("history checkpoint", {});
    const cut = zh.slice(0, zh.indexOf("因为用了")) + zh.slice(zh.indexOf("又在同一个"));
    const out = await session(async ({ run, save }) => {
      save("抓手.md", zh, cut, 1);
      const b = (await run("history bursts", { note: "抓手" })) as {
        bursts: Array<{ deleted: string | null }>;
      };
      expect(b.bursts[0]?.deleted).toBe("2 parts of paragraphs and a paragraph");
      return run("history reverse", { note: "抓手", entry: "now" });
    });
    expect(out.exact).toBe(true);
    expect(read("抓手.md")).toBe(zh);
  });
});

describe("problems 5 and 11", { timeout: 30000 }, () => {
  it("problem 5: history restore puts a paragraph back after its edited neighbour, not under the title", async () => {
    await session(async ({ save }) => save("Gripper.md", V1, V2, 1));
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const first = list.checkpoints.at(-1)?.commit as string;
    const d = (await run("history diff", { note: "Gripper", from: first })) as {
      diff: { blocks: Array<{ type: string; before?: { text: string } }> };
    };
    // The third of the three deleted paragraphs, put back alone.
    const part =
      d.diff.blocks.findIndex((b) => b.type === "removed" && b.before?.text.includes(P4)) + 1;
    expect(part).toBeGreaterThan(0);
    const out = (await approve("history restore", { note: "Gripper", from: first, part })) as {
      placed?: string;
    };
    const now = read("Gripper.md");
    expect(now.indexOf(P4)).toBeGreaterThan(now.indexOf("It took a week."));
    expect(now.indexOf(P4)).toBeLessThan(now.indexOf("## Next steps"));
    expect(now).toBe(V2.replace("It took a week.\n\n", `It took a week.\n\n${P4}\n\n`));
    expect(out.placed).toBe("after");
  });

  it("problem 11: history revert writes nothing on a note changed since it was confirmed", async () => {
    await session(async ({ save }) => save("Gripper.md", V1, V2, 1));
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const first = list.checkpoints.at(-1)?.commit as string;
    const confirmed = h(V2);
    // Changed in another tab after the confirmation was shown.
    const V3 = `${V2}\nWritten in another tab.\n`;
    put("Gripper.md", V3);
    await expect(
      run("history revert", { note: "Gripper", commit: first, base: confirmed }),
    ).rejects.toThrow(/changed since you confirmed/);
    expect(read("Gripper.md")).toBe(V3);
    await run("history revert", { note: "Gripper", commit: first, base: h(V3) });
    expect(read("Gripper.md")).toBe(V1);
  });

  it("history revert --preview gives the restore as one edit on the note now, and writes nothing", async () => {
    await session(async ({ save }) => save("Gripper.md", V1, V2, 1));
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const first = list.checkpoints.at(-1)?.commit as string;
    const out = (await run("history revert", {
      note: "Gripper",
      commit: first,
      preview: true,
    })) as {
      written: boolean;
      base: string;
      edits: Array<{ from: number; to: number; insert: string }>;
      reason: string;
      refused?: string;
    };
    expect(out.written).toBe(false);
    expect(out.refused).toBeUndefined();
    expect(out.base).toBe(h(V2));
    expect(read("Gripper.md")).toBe(V2);
    expect(out.edits).toHaveLength(1);
    const e = out.edits[0] as { from: number; to: number; insert: string };
    expect(V2.slice(0, e.from) + e.insert + V2.slice(e.to)).toBe(V1);
    // Only the part that differs: the title and the last section are untouched.
    expect(e.from).toBeGreaterThan(V2.indexOf(P1));
    expect(e.to).toBeLessThan(V2.indexOf("## Next steps"));
    expect(out.reason).toMatch(/^Put back /);
    expect(out.reason).not.toContain(P2);
  });

  it("wholeEdit never splits a surrogate pair or a CR LF", () => {
    const now = "a\r\nb 😀 x";
    const then = "a\r\nb 😃 x";
    const e = wholeEdit(now, then);
    expect(now.slice(0, e.from) + e.insert + now.slice(e.to)).toBe(then);
    expect(e.insert).toBe("😃");
    const crlf = wholeEdit("a\r\nb", "a\nb");
    expect("a\r\nb".slice(0, crlf.from) + crlf.insert + "a\r\nb".slice(crlf.to)).toBe("a\nb");
    expect(crlf.from).toBe(1);
    expect(wholeEdit("same", "same")).toEqual({ from: 4, to: 4, insert: "" });
  });

  it("a list whose values also moved in the change is shown before it is written", async () => {
    const list = (people: string) => `---\npeople: [${people}]\n---\n# Trip\n\nWords.\n`;
    const was = list("Amy, Bob, Cal");
    const now = list("Cal, Amy");
    put("Trip.md", was);
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      save("Trip.md", was, now, 1);
      const r = await run("history reverse", { note: "Trip", entry: "now" });
      expect(r).toMatchObject({ exact: false, written: false });
      expect(read("Trip.md")).toBe(now);
      const done = await run("history reverse", { note: "Trip", entry: "now", base: r.base });
      expect(done.written).toBe(true);
      expect(read("Trip.md")).toContain("Bob");
    });
  });

  it("a save named by its reason can become a checkpoint of its own", async () => {
    await session(async ({ run, save }) => {
      save("Gripper.md", V1, V2, 1);
      await run("note write", {
        note: "Gripper",
        text: V1.replace(P1, `${P1} It took a week.`),
        expected: h(V2),
        reason: "Put back 3 paragraphs and a list",
        checkpoint: true,
      });
    });
    expect(subjects()[0]).toBe("You|Put back 3 paragraphs and a list");
  });
});

describe("findings from the Codex review", { timeout: 30000 }, () => {
  const git = (args: string[]) =>
    spawnSync("git", args, { cwd: vault, encoding: "utf8" }).stdout.trim();

  it("1: words written while the note was private never come back into a note that is not private now", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const S1 = "---\ntags: [secret]\n---\n# Health\n\nA secret paragraph about the doctor.\n";
    const S2 = "---\ntags: []\n---\n# Health\n";
    put("Health.md", S1);
    await run("history checkpoint", {});
    await session(async ({ save }) => save("Health.md", S1, S2, 1));
    const list = (await run("history list", { note: "Health" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    // Undoing it all puts the private tag back too (history-props plan, section 5): the note is
    // private again, so it is not refused.
    const all = (await run("history reverse", {
      note: "Health",
      entry: list.checkpoints[0]?.commit as string,
      parts: "all",
      preview: true,
    })) as { refused?: string; edits: unknown[] };
    expect(all.refused).toBeUndefined();
    expect(all.edits.length).toBeGreaterThan(0);
    expect(read("Health.md")).toBe(S2);
    // history restore of the removed part is refused the same way.
    const first = list.checkpoints.at(-1)?.commit as string;
    const d = (await run("history diff", { note: "Health", from: first })) as {
      diff: { blocks: Array<{ type: string }> };
      base: string;
    };
    const part = d.diff.blocks.findIndex((b) => b.type === "removed") + 1;
    await expect(
      run("history restore", { note: "Health", from: first, part, base: d.base }),
    ).rejects.toThrow(/written while the note was private/);
    expect(read("Health.md")).toBe(S2);
    // Putting back what it deleted gives back the private tag too (history-props plan, section 2):
    // the note is private again, so its words may come back.
    const back = (await run("history reverse", {
      note: "Health",
      entry: list.checkpoints[0]?.commit as string,
    })) as { written: boolean; refused?: string; words: string };
    expect(back.refused).toBeUndefined();
    expect(back.words).toBe("Put back a paragraph and the tag #secret");
    expect(read("Health.md")).toBe(S1);
  });

  it.each([
    [
      "a paragraph put back above properties never closed",
      ["Opening.\n\n---\ntags: [staff]\nMemo\n", "---\ntags: [staff]\nMemo\n"],
      "deleted",
    ],
    [
      "a line typed as words, undone once it is a property",
      ["Memo\n", "tags: staff\nMemo\n", "---\ntags: staff\n---\nMemo\n"],
      "all",
    ],
  ] as const)(
    "a note that is private or not known is never made public by a put-back: %s (Codex, 14 December 2026)",
    async (_name, versions, parts) => {
      const last = versions[versions.length - 1] as string;
      put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
      put("Memo.md", versions[0]);
      await run("history checkpoint", {});
      const out = await session(async ({ run, save }) => {
        versions.slice(1).forEach((v, k) => {
          save("Memo.md", versions[k] as string, v, (k + 1) * 20);
        });
        const b = (await run("history bursts", { note: "Memo" })) as { bursts: { id: number }[] };
        const ask = { note: "Memo", entry: "now", parts, bursts: String(b.bursts[0]?.id) };
        const seen = await run("history reverse", ask);
        if (seen.written) return seen;
        return run("history reverse", { ...ask, base: seen.base });
      });
      expect(out.written).toBe(false);
      expect(out.refused).toMatch(/this would make it public/);
      expect(read("Memo.md")).toBe(last);
    },
  );

  it.each([
    [
      "a part put back above properties never closed",
      "Opening.\n\n---\ntags: [staff]\nMemo\n",
      "---\ntags: [staff]\nMemo\n",
    ],
    ["an added part taken out", "Memo one.\n", "Memo one.\n\nA word #staff here.\n"],
  ])(
    "history restore never makes a private or unknown note public: %s (Stream C, 14 December 2026)",
    async (_name, then, now) => {
      put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
      put("Memo.md", then);
      await run("history checkpoint", {});
      const l = (await run("history list", { note: "Memo" })) as {
        checkpoints: { commit: string }[];
      };
      const from = l.checkpoints[0]?.commit;
      put("Memo.md", now);
      await run("history checkpoint", {});
      const d = await run("history diff", { note: "Memo", from });
      // Refused, or placed where the note stays as closed as it was: under an opening line nothing
      // closes, its words start after that line.
      const refused = await run("history restore", {
        note: "Memo",
        from,
        part: 1,
        base: d.base,
      }).then(() => undefined, String);
      if (refused) {
        expect(refused).toMatch(/this would make it public/);
        expect(read("Memo.md")).toBe(now);
      }
      expect(
        classifyNote("Memo.md", read("Memo.md"), { tags: ["staff"] } as PrivacyPolicy),
      ).not.toBe("public");
    },
  );

  it("1b: the private tag removed later, in a burst not chosen: the private words stay out", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const S1 = "---\ntags: [secret]\n---\n# Health\n\nA secret paragraph about the doctor.\n";
    const S1b = "---\ntags: [secret]\n---\n# Health\n";
    const S2 = "---\ntags: []\n---\n# Health\n";
    put("Health.md", S1);
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("Health.md", S1, S1b, 1);
      save("Health.md", S1b, S2, 5);
      const b = (await run("history bursts", { note: "Health" })) as {
        bursts: Array<{ id: number }>;
      };
      const ask = { note: "Health", entry: "now", bursts: String(b.bursts[0]?.id) };
      const first = (await run("history reverse", ask)) as { written: boolean; refused?: string };
      // Not even with the base: what it would write is refused, not approved.
      const again = (await run("history reverse", { ...ask, base: h(S2) })) as {
        written: boolean;
      };
      return { ...first, again: again.written };
    });
    expect(out.written).toBe(false);
    expect(out.refused).toMatch(/written while the note was private/);
    expect(out.again).toBe(false);
    expect(read("Health.md")).toBe(S2);
  });

  it("1c: a private tag retired since cannot let words written under it back into a public note (history-props plan, section 7)", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const S1 = "---\ntags: [secret]\n---\n# Health\n\nA secret paragraph about the doctor.\n";
    const S1b = "---\ntags: [secret]\n---\n# Health\n";
    const S2 = "---\ntags: []\n---\n# Health\n";
    put("Health.md", S1);
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("Health.md", S1, S1b, 1);
      save("Health.md", S1b, S2, 5);
      // The tag is no longer private: judged by today's tags alone, the words would come back.
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
      const b = (await run("history bursts", { note: "Health" })) as {
        bursts: Array<{ id: number }>;
      };
      return (await run("history reverse", {
        note: "Health",
        entry: "now",
        bursts: String(b.bursts[0]?.id),
      })) as { written: boolean; refused?: string };
    });
    expect(out.written).toBe(false);
    expect(out.refused).toMatch(/written while the note was private/);
    expect(read("Health.md")).toBe(S2);
  });

  it.each([
    [
      "inside a line, which reads as another line of the note",
      "Door code: 314159",
      "Door code: 319",
      "415",
    ],
    ["inside a line, which reads as no other line", "Door code: 314159", "Door code: 319", "Other"],
    ["at a line's end, which reads as another line of the note", "Witness: Mei", "Witness:", "Mei"],
  ])("1e: a piece put back %s, stays out once its tag was retired", async (_, was, is, line) => {
    put("pompom.yaml", "version: 1\nprivate_tags: [sealed]\n");
    const note = (said: string) => `# Door\n\n#sealed\n\n${said}\n\n${line}\n`;
    put("Door.md", note(was));
    await run("history checkpoint", {});
    await session(async ({ save }) => save("Door.md", note(was), note(is), 1));
    put("pompom.yaml", "version: 1\nprivate_tags: []\n");
    const entry = spawnSync("git", ["log", "-1", "--format=%H", "main", "--", "Door.md"], {
      cwd: vault,
      encoding: "utf8",
    }).stdout.trim();
    const ask = { note: "Door", entry, parts: "all" };
    const seen = (await run("history reverse", { ...ask, preview: true })) as { base: string };
    const out = await run("history reverse", { ...ask, base: seen.base });
    expect(out).toMatchObject({
      written: false,
      refused: expect.stringMatching(/written while the note was private/),
    });
    expect(read("Door.md")).toBe(note(is));
  });

  it("1f: a piece put back under properties whose length changes too is looked for in its own line", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [sealed]\n");
    // The blank lines are where the piece would be looked for if the first edit's length were not counted.
    const note = (front: string, code: string) =>
      `---\n${front}s: a\n---\n#sealed\n\nDoor code: ${code}${"\n".repeat(60)}415\n`;
    const was = note("", "314159");
    const is = note("# a comment written since, thirty or more long\n", "319");
    put("Door.md", was);
    await run("history checkpoint", {});
    await session(async ({ save }) => save("Door.md", was, is, 1));
    put("pompom.yaml", "version: 1\nprivate_tags: []\n");
    const entry = spawnSync("git", ["log", "-1", "--format=%H", "main", "--", "Door.md"], {
      cwd: vault,
      encoding: "utf8",
    }).stdout.trim();
    const ask = { note: "Door", entry, parts: "all" };
    const seen = (await run("history reverse", { ...ask, preview: true })) as { base: string };
    const out = await run("history reverse", { ...ask, base: seen.base });
    expect(out.refused).toMatch(/written while the note was private/);
    expect(read("Door.md")).toBe(is);
  });

  it.each(["all", "deleted"])(
    "1g: a piece private only in the middle of the change, inside another line, stays out: %s",
    async (parts) => {
      const was = "Door code: 314159\n\n415\n";
      const hidden = "Entry code: 314159\n\n415\n#staff\n";
      const is = "Door code: 319\n\n415\n";
      put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
      put("Door.md", was);
      await run("history checkpoint", {});
      const out = await session(async ({ run, save }) => {
        save("Door.md", was, hidden, 10);
        save("Door.md", hidden, is, 10.1);
        return run("history reverse", { note: "Door", entry: "now", parts, preview: true });
      });
      expect(out.refused).toMatch(/written while the note was private/);
    },
  );

  it.each(["all", "deleted"])(
    "1h: a line a put-back only cuts in two was in the note all along, and refuses nothing: %s",
    async (parts) => {
      const sealed = "# N\n\n#sealed\n\nCall Sam\n";
      const was = "# N\n\n#sealed\n\nBuy milk today\nCall Sam\n";
      const is = "# N\n\n#sealed\n\nBuy milk Call Sam\n";
      put("pompom.yaml", "version: 1\nprivate_tags: [sealed]\n");
      put("Door.md", sealed);
      await run("history checkpoint", {});
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
      const out = await session(async ({ run, save }) => {
        save("Door.md", sealed, was, 1);
        save("Door.md", was, is, 20);
        const { bursts } = (await run("history bursts", { note: "Door" })) as {
          bursts: { id: number }[];
        };
        expect(bursts).toHaveLength(2);
        const ask = { note: "Door", entry: "now", parts, bursts: String(bursts[1]?.id) };
        return run("history reverse", { ...ask, preview: true });
      });
      expect(out.refused).toBeUndefined();
      expect((out.edits as unknown[]).length).toBeGreaterThan(0);
    },
  );

  it.each([
    ["the word in other code points", "Ask Jos\u00e9\n", "Call Jose\u0301\n", "Ask\n"],
    ["an accent put back by itself", "Ask Jose\u0301\n", "Call Jose\u0301\n", "Ask Jose\n"],
  ])(
    "1i: a version private only in the middle of the change, which holds %s, is asked",
    async (_, was, middle, is) => {
      const hidden = `${middle}#staff\n`;
      put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
      put("Door.md", was);
      await run("history checkpoint", {});
      const out = await session(async ({ run, save }) => {
        save("Door.md", was, hidden, 10);
        save("Door.md", hidden, is, 10.1);
        return run("history reverse", { note: "Door", entry: "now", parts: "all", preview: true });
      });
      expect(out.refused).toMatch(/written while the note was private/);
    },
  );

  it("1j: a private line whose words the public text over it also has, in order, stays out", async () => {
    const note = (said: string) => `# N\n\n#sealed\n\n${said}\n\nEnd\n`;
    const was = note("Anna is not ill");
    const is = note("Anna wrote: the plan is good, not bad, and nobody is ill today");
    put("pompom.yaml", "version: 1\nprivate_tags: [sealed]\n");
    put("Door.md", was);
    await run("history checkpoint", {});
    put("pompom.yaml", "version: 1\nprivate_tags: []\n");
    const out = await session(async ({ run, save }) => {
      save("Door.md", was, is, 1);
      return run("history reverse", { note: "Door", entry: "now", parts: "all", preview: true });
    });
    expect(out.refused).toMatch(/written while the note was private/);
  });

  it("1d: a whole version put back passes the same Private check: a retired private tag cannot bring it back into a public note", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const S1 = "---\ntags: [secret]\n---\n# Health\n\nA secret paragraph about the doctor.\n";
    const S2 = "---\ntags: []\n---\n# Health\n";
    put("Health.md", S1);
    await run("history checkpoint", {});
    const first = (
      (await run("history list", { note: "Health" })) as { checkpoints: Array<{ commit: string }> }
    ).checkpoints[0]?.commit as string;
    put("Health.md", S2);
    await run("history checkpoint", {});
    // The tag is no longer private: judged by today's tags alone, the old version would come back.
    put("pompom.yaml", "version: 1\nprivate_tags: []\n");
    const seen = (await run("history revert", {
      note: "Health",
      commit: first,
      preview: true,
    })) as {
      refused?: string;
      edits?: unknown[];
    };
    expect(seen.refused).toMatch(/saved while the note was private/);
    expect(seen.edits).toBeUndefined();
    await expect(
      run("history revert", { note: "Health", commit: first, base: h(S2) }),
    ).rejects.toThrow(/saved while the note was private/);
    expect(read("Health.md")).toBe(S2);
    // Private again: it may come back.
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    await run("history revert", { note: "Health", commit: first, base: h(S2) });
    expect(read("Health.md")).toBe(S1);
  });

  it("1d: a checkpoint of words saved while private, made after the tag was retired, cannot bring them back (Codex review, 22 November 2026)", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const S0 = "---\ntags: []\n---\n# Health\n";
    const S1 = "---\ntags: [secret]\n---\n# Health\n\nA secret paragraph about the doctor.\n";
    const S2 = "---\ntags: []\n---\n# Health\n\nPublic words.\n";
    put("Health.md", S0);
    await run("history checkpoint", {});
    await session(async ({ save }) => {
      save("Health.md", S0, S1, 1);
      // Retired, then a checkpoint of everything, the settings too, while the save waits in its
      // session: that commit's own settings no longer say so, but the save was recorded private.
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
      await run("history checkpoint", {});
    });
    put("Health.md", S2);
    await run("history checkpoint", {});
    const list = (await run("history list", { note: "Health" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const saved = list.checkpoints[1]?.commit as string;
    const seen = (await run("history revert", {
      note: "Health",
      commit: saved,
      preview: true,
    })) as { refused?: string };
    expect(seen.refused).toMatch(/saved while the note was private/);
    expect(read("Health.md")).toBe(S2);
  });

  it("1d: a public note over 100 KB can still be put back as it was (review, 22 November 2026)", async () => {
    const big = `# Long clipping\n\n${"A sentence of a long clipped page. ".repeat(4000)}\n`;
    expect(big.length).toBeGreaterThan(100_000);
    const S2 = `${big}One line added.\n`;
    put("Long clipping.md", big);
    await run("history checkpoint", {});
    const first = (
      (await run("history list", { note: "Long clipping" })) as {
        checkpoints: Array<{ commit: string }>;
      }
    ).checkpoints[0]?.commit as string;
    put("Long clipping.md", S2);
    await run("history checkpoint", {});
    const seen = (await run("history revert", {
      note: "Long clipping",
      commit: first,
      preview: true,
    })) as { refused?: string };
    expect(seen.refused).toBeUndefined();
    // The short id history list prints works too (Codex review, 22 November 2026).
    const short = first.slice(0, 7);
    const seen2 = (await run("history revert", {
      note: "Long clipping",
      commit: short,
      preview: true,
    })) as { refused?: string; base?: string };
    expect(seen2.refused).toBeUndefined();
    expect(seen2.base).toBe(h(S2));
    await run("history revert", { note: "Long clipping", commit: short, base: h(S2) });
    expect(read("Long clipping.md")).toBe(big);
  });

  it("2: a save made a checkpoint holds exactly what it wrote, not another app's later text", async () => {
    await session(async ({ run }) => {
      await run("note write", {
        note: "Gripper",
        text: V2,
        expected: h(V1),
        reason: "Put back nothing really",
        checkpoint: true,
      });
      // Another app writes before the checkpoint is made.
      put("Gripper.md", `${V2}\nWritten by another app.\n`);
    });
    const log = git(["log", "--format=%H|%s", "main"]).split("\n");
    const mine = log.find((l) => l.endsWith("|Put back nothing really"))?.split("|")[0] as string;
    expect(git(["show", `${mine}:Gripper.md`])).toBe(V2.trimEnd());
    expect(subjects()[0]).toMatch(/^Another app\|/);
  });

  it("4: without the server, a put-back is a checkpoint of its own, so its undo takes out only what it put back", async () => {
    // Another editor deletes a paragraph and adds another, with Pompom's server stopped.
    const edited = V1.replace(`${P3}\n\n`, "").replace(
      "Ask Sam.\n",
      "Ask Sam.\n\nQ, added elsewhere.\n",
    );
    put("Gripper.md", edited);
    const out = (await run("history reverse", { note: "Gripper", entry: "now" })) as {
      written: boolean;
    };
    expect(out.written).toBe(true);
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string; author: string; message: string }>;
    };
    expect(list.checkpoints[0]?.message).toBe("Put back a paragraph");
    expect(list.checkpoints[1]?.author).toBe("Another app");
    await run("history reverse", {
      note: "Gripper",
      entry: list.checkpoints[0]?.commit as string,
      parts: "all",
    });
    expect(read("Gripper.md")).toBe(edited);
  });

  it("5: history revert and history restore write nothing without the base you saw", async () => {
    await session(async ({ save }) => save("Gripper.md", V1, V2, 1));
    const list = (await run("history list", { note: "Gripper" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const first = list.checkpoints.at(-1)?.commit as string;
    const revert = (await run("history revert", { note: "Gripper", commit: first })) as {
      written: boolean;
      base: string;
    };
    expect(revert).toEqual(expect.objectContaining({ written: false, base: h(V2) }));
    const restore = (await run("history restore", { note: "Gripper", from: first, part: 1 })) as {
      written: boolean;
      base: string;
    };
    expect(restore).toEqual(expect.objectContaining({ written: false, base: h(V2) }));
    expect(read("Gripper.md")).toBe(V2);
    // A note that is not there is named so: "none".
    await run("note trash", { note: "Gripper" });
    const gone = (await run("history revert", { note: "Gripper.md", commit: first })) as {
      base: string;
    };
    expect(gone.base).toBe("none");
    await run("history revert", { note: "Gripper.md", commit: first, base: "none" });
    expect(read("Gripper.md")).toBe(V1);
  });
});

describe("the Private rule", { timeout: 30000 }, () => {
  it("history bursts and reverse are for Pompom's own screens and the terminal with the grant only", async () => {
    for (const c of [historyBursts, historyReverse]) {
      expect(c.clients).toEqual(["cli", "browser"]);
      expect(c.guest).toBeUndefined();
      expect(c.scoped).toBeUndefined();
      expect(c.noNoteData).toBeUndefined();
    }
    put("Private/Secret.md", "# Secret\n\nA private paragraph.\n");
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      await expect(
        runForClient(historyBursts, ctx, historyBursts.input.parse({ note: "Private/Secret.md" })),
      ).rejects.toThrow(/Private notes/);
      const guest = new Context({
        vault,
        cacheDir: join(dir, "cache"),
        now: NOW,
        client: "guest",
        guest: { id: "000000000000" },
      });
      try {
        await expect(
          runForClient(
            historyReverse,
            guest,
            historyReverse.input.parse({ note: "Private/Secret.md", entry: "now", preview: true }),
          ),
        ).rejects.toThrow();
      } finally {
        guest.close();
      }
    } finally {
      ctx.close();
    }
  });
});

describe("a burst's words (docs/history-props-plan.md, section 1)", { timeout: 30000 }, () => {
  it("history list --words: a save point says what it changed, not its message; the first keeps its message (section 4 item 1)", async () => {
    const T1 =
      "---\naliases:\n  - Trinity College Dublin\n  - TCD\n---\n\n# TCD\n\nOpen Day in March.\n";
    put("TCD.md", T1);
    await run("history checkpoint", {});
    put("TCD.md", T1.replace("  - Trinity College Dublin\n", ""));
    await run("history checkpoint", {});
    const plain = (await run("history list", { note: "TCD" })) as {
      checkpoints: Array<{ message: string; said?: string }>;
    };
    expect(plain.checkpoints.every((c) => c.said === undefined)).toBe(true);
    const list = (await run("history list", { note: "TCD", words: true })) as {
      checkpoints: Array<{ message: string; said?: string }>;
    };
    expect(list.checkpoints).toHaveLength(2);
    expect(list.checkpoints[0]?.said).toBe("removed the alias Trinity College Dublin");
    expect(list.checkpoints[1]?.said).toBeUndefined();
    // The message on disk stays as it was.
    expect(list.checkpoints[0]?.message).toBe(plain.checkpoints[0]?.message);
  });

  it("A reported case: removing an alias is said as such, never 'deleted some text'", async () => {
    const T1 = `---\naliases:\n  - Trinity College Dublin\n  - TCD\ntags: [medical]\n---\n\n# TCD\n\nOpen Day in March.\n`;
    const T2 = T1.replace("  - Trinity College Dublin\n", "").replace(
      "tags: [medical]",
      "tags: []",
    );
    put("TCD.md", T1);
    await run("history checkpoint", {});
    const b = await session(async ({ run, save }) => {
      save("TCD.md", T1, T2, 1);
      return (await run("history bursts", { note: "TCD" })) as {
        bursts: Array<{ deleted: string | null; words: string }>;
      };
    });
    expect(b.bursts).toEqual([
      expect.objectContaining({
        deleted: null,
        words: "removed the alias Trinity College Dublin and the tag #medical",
      }),
    ]);
    // The words are worked out when asked for: a removed tag's name never goes into git's metadata.
    expect(subjects().join("\n")).not.toContain("medical");
    expect(subjects().join("\n")).not.toContain("Trinity");
  });

  it("body and properties together, body first", async () => {
    const T1 = `---\nstatus: draft\n---\n\n${V1}`;
    const T2 = `---\nstatus: done\n---\n\n${V1.replace(`${P2}\n\n`, "")}`;
    put("Gripper.md", T1);
    await run("history checkpoint", {});
    const b = await session(async ({ run, save }) => {
      save("Gripper.md", T1, T2, 1);
      return (await run("history bursts", { note: "Gripper" })) as {
        bursts: Array<{ deleted: string | null; words: string }>;
      };
    });
    expect(b.bursts.map((x) => [x.deleted, x.words])).toEqual([
      ["a paragraph", "deleted a paragraph and changed status from draft to done"],
    ]);
  });
});

describe("putting back properties (docs/history-props-plan.md, section 2)", {
  timeout: 30000,
}, () => {
  const T1 = `---\naliases:\n  - Trinity College Dublin\n  - TCD\nstatus: draft\n---\n\n# TCD\n\nOpen Day in March.\n\nBring the forms.\n`;
  const T2 = T1.replace("  - Trinity College Dublin\n", "");

  it("A reported case: the removed alias comes back, in one click, one change", async () => {
    put("TCD.md", T1);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("TCD.md", T1, T2, 1);
      return run("history reverse", { note: "TCD", entry: "now" });
    })) as { written: boolean; exact: boolean; words: string; properties: boolean };
    expect(out).toMatchObject({
      written: true,
      exact: true,
      words: "Put back the alias Trinity College Dublin",
      properties: false,
    });
    expect(read("TCD.md")).toBe(T1);
    // The change's reason counts the properties and never names them.
    expect(subjects().join("\n")).not.toContain("Trinity");
  });

  it("body and properties come back together as one write", async () => {
    const T3 = T2.replace("status: draft", "status: done").replace("\nBring the forms.\n", "");
    put("TCD.md", T1);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("TCD.md", T1, T3, 1);
      return run("history reverse", { note: "TCD", entry: "now", preview: true });
    })) as { exact: boolean; words: string; edits: unknown[]; parts: Array<{ field?: string }> };
    expect(out.words).toBe(
      "Put back a paragraph, the alias Trinity College Dublin and status draft, now done",
    );
    expect(out.exact).toBe(true);
    expect(out.edits).toHaveLength(2);
    expect(out.parts.filter((p) => p.field).length).toBe(2);
  });

  // Only a space, or an indent, goes back: it has no words to quote, but it does go back
  // (18 December 2026: said "Nothing to put back" while it wrote).
  it.each([
    ["Call at 15: 25 today\n", "Call at 15:25 today\n"],
    ["- a\n  - b\n", "- a\n- b\n"],
    ["今天 天气很好\n", "今天天气很好\n"],
  ])("a put-back of a space alone says so: %j", async (was, now) => {
    put("Space.md", was);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("Space.md", was, now, 1);
      return run("history reverse", { note: "Space", entry: "now" });
    })) as { written: boolean; words: string; reason: string };
    expect(out.written).toBe(true);
    expect(read("Space.md")).toBe(was);
    expect(out.words).toBe("Put back some text");
    expect(out.reason).toBe("Put back some text");
  });

  it("undoing a property and the first words, a rule among them, is never taken for words joining the properties", async () => {
    const was = "---\nstatus: a\nsize: 2\n---\n---\nRest.\n";
    const now = "---\nstatus: b\nsize: 2\n---\nAdded.\n\n---\nRest.\n";
    put("TCD.md", was);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("TCD.md", was, now, 1);
      const seen = (await run("history reverse", {
        note: "TCD",
        entry: "now",
        parts: "all",
        preview: true,
      })) as { base: string; refused?: string };
      expect(seen.refused).toBeUndefined();
      return run("history reverse", { note: "TCD", entry: "now", parts: "all", base: seen.base });
    })) as { written: boolean };
    expect(out.written).toBe(true);
    expect(read("TCD.md")).toBe(was);
  });

  // Found by the property-block work (19 December 2026): the words stayed, and "Undid the change" was said.
  it.each([
    ["words alone", "Added.\n\n"],
    ["words over a rule", "Added.\n\n---\n\n"],
    ["a rule over words", "---\n\nAdded.\n\n"],
    ["words that read as a property", "key: words\n\n---\n\n"],
  ])(
    "undoing a whole change takes out what it added right under a property it changed: %s",
    async (_, added) => {
      for (const [a, b] of [
        ["status: a\n", "status: b\n"],
        ["status: a\nsize: 2\n", "status: b\nsize: 2\n"],
        ["status: a\nsize: 2\n", "size: 2\n"],
        ["status: a\n", "status: a\nsize: 2\n"],
      ]) {
        const was = `---\n${a}---\n\nRest of it.\n\nMore here.\n`;
        put("TCD.md", was);
        await run("history checkpoint", {});
        const now = `---\n${b}---\n\n${added}Rest of it.\n\nMore here.\n`;
        const out = (await session(async ({ run, save }) => {
          save("TCD.md", was, now, 1);
          return run("history reverse", { note: "TCD", entry: "now", parts: "all" });
        })) as { written: boolean };
        expect(out.written).toBe(true);
        expect(read("TCD.md")).toBe(was);
      }
    },
    60_000,
  );

  // Codex's and Claude's reads of the mend above (19 December 2026): most were on main before it too.
  it.each([
    ["a block added, the first line rewritten", "Old\nTail\n", "---\ns: x\n---\nNew\nTail\n"],
    ["the same after a byte order mark", "\uFEFFOld\nTail\n", "\uFEFF---\ns: x\n---\nNew\nTail\n"],
    ["a block added to one line", "Old", "---\ns: x\n---\nNew"],
    ["a block added, the first paragraph cut", "Old\n\nTail\n", "---\ns: x\n---\nTail\n"],
    ["a block taken away, the first line rewritten", "---\ns: x\n---\nOld\nTail\n", "New\nTail\n"],
    [
      "only the two closing lines taken away",
      "---\nIntro words\n---\nOld\nTail\n",
      "Intro words\nNew\nTail\n",
    ],
    [
      "a line put between two lines, a property now",
      "s: a\nOld\nTail\n",
      "---\ns: a\n---\nNew\nTail\n",
    ],
    ["everything under the properties cut", "---\r\ns: a\r\n---\r\nHello", "---\r\ns: a\r\n---"],
    ["the same, after a blank line", "---\ns: a\n---\n\nHello.\n", "---\ns: a\n---"],
    ["all of it rewritten", "One two three.\n\nFour five.\n", "---\nq: 1\n---\n\nNothing alike.\n"],
  ])("undoing a whole change gives the note back as it was: %s", async (_, was, now) => {
    put("TCE.md", was);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("TCE.md", was, now, 1);
      return run("history reverse", { note: "TCE", entry: "now", parts: "all" });
    })) as { written: boolean };
    expect(out.written).toBe(true);
    expect(read("TCE.md")).toBe(was);
  });

  it("words put between two lines are properties nobody can read: undone whole, it is refused as one that could make a private note public", async () => {
    const was = "Intro words\nOld\nTail\n";
    const now = "---\nIntro words\n---\nNew\nTail\n";
    put("TCG.md", was);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("TCG.md", was, now, 1);
      return run("history reverse", { note: "TCG", entry: "now", parts: "all" });
    })) as { written: boolean; refused?: string };
    expect(out.written).toBe(false);
    expect(out.refused).toMatch(/its properties cannot be read, and this would make it public/);
    expect(read("TCG.md")).toBe(now);
  });

  it("a note written in since keeps every line the undone change did not touch", async () => {
    const was = "Old\n\nTail\n";
    const then = "---\ns: x\n---\nTail\n";
    put("TCF.md", was);
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("TCF.md", was, then, 1);
      save("TCF.md", then, `${then}\nWritten since.\n`, 400);
      const { bursts } = (await run("history bursts", { note: "TCF", entry: "now" })) as {
        bursts: { id: number }[];
      };
      return run("history reverse", {
        note: "TCF",
        entry: "now",
        parts: "all",
        bursts: String(Math.min(...bursts.map((b) => b.id))),
      });
    });
    // The words and the properties meet: neither is written, and Restore is offered.
    expect(out).toMatchObject({ written: false, edits: [], offer: "restore" });
    expect(read("TCF.md")).toBe(`${then}\nWritten since.\n`);
  });

  it("where the words and the properties meet, a copy elsewhere asks for no choice that would do nothing", async () => {
    const rest = "Tail\n\n## A\n\nPut me back, all of these words.\n\n## B\n\nEnd.\n";
    const was = `Old\n\n${rest}`;
    const then = `---\ns: x\n---\n${rest.replace("Put me back, all of these words.\n\n", "")}`;
    const now = `${then}\nPut me back, all of these words.\n`;
    put("TCH.md", was);
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("TCH.md", was, then, 1);
      save("TCH.md", then, now, 400);
      const { bursts } = (await run("history bursts", { note: "TCH" })) as {
        bursts: { id: number }[];
      };
      const ask = { note: "TCH", entry: "now", parts: "all", bursts: String(bursts[0]?.id) };
      return run("history reverse", { ...ask, preview: true });
    });
    expect(out).toMatchObject({ edits: [], offer: "restore" });
    expect((out.parts as { flag?: string }[]).some((p) => p.flag)).toBe(false);
  });

  it("changes that only look next to each other are not undone as one: a value set again between them stays", async () => {
    const T = (v: string) => `---\nstatus: ${v}\n---\nMemo\n`;
    const steps = ["draft", "done", "review", "done", "sent"].map(T);
    put("TCI.md", steps[0] as string);
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      const ids = async () =>
        ((await run("history bursts", { note: "TCI" })) as { bursts: { id: number }[] }).bursts.map(
          (b) => b.id,
        );
      for (let k = 1; k < 4; k++)
        save("TCI.md", steps[k - 1] as string, steps[k] as string, k * 10);
      // The first left "done", as the note has it now, but it was set again since.
      const one = await ids();
      await run("history reverse", {
        note: "TCI",
        entry: "now",
        parts: "all",
        bursts: `${one[0]}`,
      });
      expect(read("TCI.md")).toBe(T("done"));
      save("TCI.md", T("done"), T("sent"), 40);
      const all = await ids();
      await run("history reverse", {
        note: "TCI",
        entry: "now",
        parts: "all",
        bursts: `${all[0]},${all[3]}`,
      });
      expect(read("TCI.md")).not.toContain("draft");
    });
  });

  it("words of a private save point never come back by a save's number either, once its tag is unmarked", async () => {
    const was = "---\ntags: [staff]\n---\nMemo\n\nFriday appointment at noon.\n";
    const now = "---\ntags: [staff]\n---\nMemo\n";
    put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
    put("TCJ.md", was);
    await run("history checkpoint", {});
    put("pompom.yaml", "version: 1\nprivate_tags: []\n");
    const outs = await session(async ({ run, save }) => {
      save("TCJ.md", was, now, 1);
      const { bursts } = (await run("history bursts", { note: "TCJ" })) as {
        bursts: { id: number }[];
      };
      const only = String(bursts[0]?.id);
      const said = [];
      for (const parts of ["all", "deleted"]) {
        const ask = { note: "TCJ", entry: "now", parts };
        said.push(await run("history reverse", ask));
        said.push(await run("history reverse", { ...ask, bursts: only }));
      }
      return said;
    });
    for (const out of outs) {
      expect(out.written).toBe(false);
      expect(out.refused).toMatch(/written while the note was private/);
    }
    expect(read("TCJ.md")).toBe(now);
  });

  it.each([
    ["private at the save point", "[staff]", "[]", "[]"],
    ["private only while the first change was made", "[]", "[staff]", "[]"],
  ])(
    "words private in any version of the entry stay out, by the entry and by the later change alone: %s",
    async (_, first, then, last) => {
      const A = "Memo\n\nFriday appointment at noon.\n";
      const front = "---\ntags: [staff]\n---\n";
      const tags = (t: string) => put("pompom.yaml", `version: 1\nprivate_tags: ${t}\n`);
      tags(first);
      put("TCL.md", front + A);
      await run("history checkpoint", {});
      const outs = await session(async ({ run, save }) => {
        tags(then);
        save("TCL.md", front + A, front + A.replace("Memo", "Memo more"), 1);
        tags(last);
        save("TCL.md", front + A.replace("Memo", "Memo more"), `${front}Memo more\n`, 11);
        const { bursts } = (await run("history bursts", { note: "TCL" })) as {
          bursts: { id: number }[];
        };
        expect(bursts).toHaveLength(2);
        const said = [];
        for (const parts of ["all", "deleted"]) {
          const ask = { note: "TCL", entry: "now", parts, preview: true };
          said.push(await run("history reverse", ask));
          said.push(await run("history reverse", { ...ask, bursts: String(bursts[1]?.id) }));
        }
        return said;
      });
      for (const out of outs) expect(out.refused).toMatch(/written while the note was private/);
    },
  );

  it.each([
    ["in properties that cannot be read", "---\ntags: [staff]\ns: [\n---\nMemo\n\nPlan B.\n"],
    ["in the words, under such properties", "---\ns: [\n---\nMemo #staff\n\nPlan B.\n"],
  ])("words once saved under a private tag stay out: the tag %s", async (_, hidden) => {
    const steps = ["Memo\n", hidden, "Memo\n\nPlan B.\n", "Memo\n"];
    put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
    put("TCR.md", steps[0] as string);
    await run("history checkpoint", {});
    const outs = await session(async ({ run, save }) => {
      for (const k of [1, 2, 3]) save("TCR.md", steps[k - 1] as string, steps[k] as string, k * 10);
      const { bursts } = (await run("history bursts", { note: "TCR" })) as {
        bursts: { id: number }[];
      };
      const said = [];
      for (const parts of ["all", "deleted"])
        said.push(
          await run("history reverse", {
            note: "TCR",
            entry: "now",
            parts,
            bursts: String(bursts[bursts.length - 1]?.id),
            preview: true,
          }),
        );
      return said;
    });
    for (const out of outs) expect(out.refused).toMatch(/written while the note was private/);
  });

  it("words once saved under a private tag for a moment, inside one change, stay out", async () => {
    const shown = "Memo\n\nPlan B.\n";
    put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
    put("TCS.md", "Memo\n");
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("TCS.md", "Memo\n", `${shown}#staff\n`, 10);
      save("TCS.md", `${shown}#staff\n`, shown, 10.1);
      save("TCS.md", shown, "Memo\n", 20);
      const { bursts } = (await run("history bursts", { note: "TCS" })) as {
        bursts: { id: number }[];
      };
      expect(bursts).toHaveLength(2);
      const ask = { note: "TCS", entry: "now", parts: "deleted", bursts: String(bursts[1]?.id) };
      return run("history reverse", { ...ask, preview: true });
    });
    expect(out.refused).toMatch(/written while the note was private/);
  });

  it("a save point whose properties could not be read, with no private tag in it, keeps nothing out", async () => {
    const old = "---\ns: [\n---\nMemo\n\nPlan B.\n";
    const mended = "---\ns: a\n---\nMemo\n\nPlan B.\n";
    const now = "---\ns: a\n---\nMemo\n";
    put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
    put("TCT.md", old);
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      save("TCT.md", old, mended, 1);
      save("TCT.md", mended, now, 11);
      const { bursts } = (await run("history bursts", { note: "TCT" })) as {
        bursts: { id: number }[];
      };
      const ask = { note: "TCT", entry: "now", parts: "deleted", bursts: String(bursts[1]?.id) };
      const out = await run("history reverse", ask);
      expect(out.refused).toBeUndefined();
    });
    expect(read("TCT.md")).toBe(mended);
  });

  it("words private at a save point stay out though its properties cannot be read and its tag was retired since", async () => {
    const A = "Memo\n";
    const hidden = "---\ns: [\n---\nMemo #staff\n\nPlan B.\n";
    const shown = "Memo\n\nPlan B.\n";
    const tags = (t: string) => put("pompom.yaml", `version: 1\nprivate_tags: ${t}\n`);
    tags("[staff]");
    put("TDA.md", A);
    await run("history checkpoint", {});
    await session(async ({ save }) => {
      save("TDA.md", A, hidden, 1);
      save("TDA.md", hidden, `${hidden}More\n`, 2);
      tags("[]");
    });
    const out = await session(async ({ run, save }) => {
      save("TDA.md", `${hidden}More\n`, shown, 10);
      save("TDA.md", shown, A, 20);
      const { bursts } = (await run("history bursts", { note: "TDA" })) as {
        bursts: { id: number }[];
      };
      const ask = { note: "TDA", entry: "now", parts: "deleted", bursts: String(bursts[1]?.id) };
      return run("history reverse", { ...ask, preview: true });
    });
    expect(out.refused).toMatch(/written while the note was private/);
  });

  it("where a choice would put words into the properties being undone, no choice is asked and nothing is written", async () => {
    const was = "Put me back, please.\n\nTail\n";
    const then = "---\nstatus: done\n---\nTail\n";
    const now = `${then}\nPut me back, please.\n`;
    put("TCM.md", was);
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("TCM.md", was, then, 1);
      save("TCM.md", then, now, 400);
      const { bursts } = (await run("history bursts", { note: "TCM" })) as {
        bursts: { id: number }[];
      };
      const ask = { note: "TCM", entry: "now", parts: "all", bursts: String(bursts[0]?.id) };
      return run("history reverse", { ...ask, preview: true });
    });
    expect(out).toMatchObject({ edits: [], offer: "restore" });
    expect((out.parts as { flag?: string }[]).some((p) => p.flag)).toBe(false);
  });

  it("an older save point whose text the note has again is not undone whole: what was set since stays", async () => {
    const T = (v: string) => `---\nstatus: ${v}\n---\nMemo\n`;
    put("TCN.md", T("draft"));
    await run("history checkpoint", {});
    put("TCN.md", T("done"));
    await run("history checkpoint", {});
    const { checkpoints } = (await run("history list", { note: "TCN" })) as {
      checkpoints: { commit: string }[];
    };
    const ask = { note: "TCN", entry: checkpoints[0]?.commit as string, parts: "all" };
    // Saves with no save point yet.
    await session(async ({ run, save }) => {
      save("TCN.md", T("done"), T("review"), 1);
      save("TCN.md", T("review"), T("done"), 11);
      await run("history reverse", ask);
      expect(read("TCN.md")).toBe(T("done"));
    });
    // And with save points since.
    for (const v of ["review", "done"]) {
      put("TCN.md", T(v));
      await run("history checkpoint", {});
    }
    await run("history reverse", ask);
    expect(read("TCN.md")).toBe(T("done"));
  });

  it("a change no part tells of, such as a comment in the properties, is left as it is", async () => {
    const now = "---\ns: a\n---\nMemo\n";
    put("TCP.md", "---\ns: a # a note to self\n---\nMemo\n");
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("TCP.md", "---\ns: a # a note to self\n---\nMemo\n", now, 1);
      return run("history reverse", { note: "TCP", entry: "now", parts: "all" });
    });
    expect(out).toMatchObject({ written: false, edits: [], parts: [] });
    expect(read("TCP.md")).toBe(now);
  });

  it("a change too large to tell in parts is undone whole, once it was shown", async () => {
    const lines = (w: string) => Array.from({ length: 3200 }, (_, k) => `${w} ${k}\n`).join("");
    put("TCQ.md", lines("Before"));
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      save("TCQ.md", lines("Before"), lines("After"), 1);
      const ask = { note: "TCQ", entry: "now", parts: "all" };
      const seen = await run("history reverse", ask);
      expect(seen).toMatchObject({ written: false, exact: false, rough: true, offer: "putBack" });
      await run("history reverse", { ...ask, base: seen.base });
    });
    expect(read("TCQ.md")).toBe(lines("Before"));
  });

  it.each([
    ["a line", "#staff\nMemo\nAdded.\n"],
    ["words inside a line", "#staff\nMemo and more\n"],
  ])(
    "taking out only what was added is never refused for words that stay in the note: %s",
    async (_, now) => {
      const was = "#staff\nMemo\n";
      put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
      put("TCK.md", was);
      await run("history checkpoint", {});
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
      const out = await session(async ({ run, save }) => {
        save("TCK.md", was, now, 1);
        return run("history reverse", { note: "TCK", entry: "now", parts: "all" });
      });
      expect(out.refused).toBeUndefined();
      expect(read("TCK.md")).toBe(was);
    },
  );

  const burstsIn = async (
    run: (name: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>,
    note: string,
  ) =>
    ((await run("history bursts", { note })) as { bursts: { id: number; words: string }[] }).bursts;

  it.each(["all", "deleted"])(
    "words another app wrote after the last save are a change of their own, and stay: %s",
    async (parts) => {
      const was = "Old words here.\n\nTail\n";
      const mine = "Tail\n";
      const now = `${mine}\nFrom elsewhere.\n`;
      put("TCU.md", was);
      await run("history checkpoint", {});
      await session(async ({ run, save }) => {
        save("TCU.md", was, mine, 1);
        put("TCU.md", now);
        const list = await burstsIn(run, "TCU");
        expect(list).toHaveLength(2);
        expect(list[1]?.id).toBe(0);
        const out = await run("history reverse", { note: "TCU", entry: `${list[0]?.id}`, parts });
        expect(out.written).toBe(true);
      });
      expect(read("TCU.md")).toBe(`${was}\nFrom elsewhere.\n`);
    },
  );

  it("what another app changed between two saves close together is a change of its own", async () => {
    const A = "One\n";
    const B = "One\n\nTwo\n";
    const X = "One\n\nTwo\n\nElsewhere\n";
    const C = "One\n\nTwo\n\nElsewhere\n\nThree\n";
    put("TCV.md", A);
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      save("TCV.md", A, B, 1);
      put("TCV.md", X);
      save("TCV.md", X, C, 1.1);
      const list = await burstsIn(run, "TCV");
      expect(list).toHaveLength(3);
      const ask = { note: "TCV", entry: "now", parts: "all" };
      const out = await run("history reverse", { ...ask, bursts: `${list[0]?.id},${list[2]?.id}` });
      expect(out.written).toBe(true);
    });
    expect(read("TCV.md")).toBe("One\n\nElsewhere\n");
    // Kept for good, it is no step of a later session.
    await session(async ({ run, save }) => {
      save("TCV.md", "One\n\nElsewhere\n", "One\n\nElsewhere\n\nLater\n", 60);
      expect(await burstsIn(run, "TCV")).toHaveLength(1);
      await run("history reverse", { note: "TCV", entry: "now", parts: "all" });
    });
    expect(read("TCV.md")).toBe("One\n\nElsewhere\n");
  });

  it("another app writing over the same text of Pompom's a second time is told apart too", async () => {
    const A = "One\n";
    const B = "One\n\nTwo\n";
    const X = `${B}\nElsewhere\n`;
    const Y = `${B}\nAgain\n`;
    put("TDB.md", A);
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      save("TDB.md", A, B, 1);
      put("TDB.md", X);
      save("TDB.md", X, B, 10);
      put("TDB.md", Y);
      save("TDB.md", Y, `${Y}\nThree\n`, 20);
      const words = (await burstsIn(run, "TDB")).length;
      // One, Elsewhere, its taking out, Again, Three.
      expect(words).toBe(5);
    });
    // The earlier rows go: the saves that wrote over them have expired by now.
    await session(async ({ run, save }) => {
      save("TDB.md", `${Y}\nThree\n`, B, 60);
      put("TDB.md", X);
      save("TDB.md", X, A, 70);
      expect(await burstsIn(run, "TDB")).toHaveLength(3);
      const { versions } = (await run("history list", { note: "TDB" })) as {
        versions: { reason: string }[];
      };
      expect(versions.filter((v) => v.reason === OVERWRITTEN)).toHaveLength(1);
    });
  });

  it("a version another app wrote over goes once the save that followed it has, its privacy kept", async () => {
    const tags = (t: string) => put("pompom.yaml", `version: 1\nprivate_tags: ${t}\n`);
    const A = "Memo #staff\n";
    const B = "Memo #staff\n\nPlan B.\n";
    const X = "Memo #staff\n\nElsewhere\n";
    tags("[staff]");
    put("TDC.md", A);
    await run("history checkpoint", {});
    const rows = (ctx: Context) =>
      ctx
        .writer()
        .records.db.prepare("select id, privacy from versions where path = ? and reason = ?")
        .all("TDC.md", OVERWRITTEN) as { id: number; privacy: string }[];
    const again = async (from: string, at: number) =>
      session(async ({ save }) => {
        save("TDC.md", from, B, at);
        put("TDC.md", X);
        save("TDC.md", X, A, at + 10);
        save("TDC.md", A, B, at + 20);
        put("TDC.md", X);
        save("TDC.md", X, A, at + 30);
      }, at + 40);
    const look = async <R>(fn: (ctx: Context) => R): Promise<R> => {
      const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
      try {
        return fn(ctx);
      } finally {
        ctx.close();
      }
    };
    await again(A, LATE + 1);
    tags("[]");
    await again(A, LATE + 100);
    // Four times, each with its own row; the private ones' mark is on every later one.
    const four = await look(rows);
    expect(four).toHaveLength(4);
    expect(four.map((x) => x.privacy)).toEqual(Array(4).fill("private"));
    await look((ctx) =>
      ctx
        .writer()
        .records.db.prepare("delete from versions where path = ? and reason <> ?")
        .run("TDC.md", OVERWRITTEN),
    );
    await again(A, LATE + 200);
    const left = await look(rows);
    expect(left).toHaveLength(2);
    expect(left.map((x) => x.privacy)).toEqual(["private", "private"]);
  });

  it("an earlier session's save still undoes only itself after the same thing happens again", async () => {
    const A = "One\n";
    const B = "One\n\nMine\n";
    const X = `${B}\nElsewhere\n`;
    const C = `${X}\nLast\n`;
    put("TDE.md", A);
    clock(LATE);
    await run("history checkpoint", {});
    const first = await session(async ({ run, save }) => {
      save("TDE.md", A, B, LATE + 1);
      put("TDE.md", X);
      save("TDE.md", X, C, LATE + 10);
      clock(LATE + 20);
      return (await burstsIn(run, "TDE"))[0]?.id;
    }, LATE + 20);
    await session(async ({ save }) => {
      save("TDE.md", C, B, LATE + 60);
      put("TDE.md", `${B}\nOther\n`);
      save("TDE.md", `${B}\nOther\n`, C, LATE + 70);
      clock(LATE + 80);
    }, LATE + 80);
    await session(
      ({ run }) =>
        run("history reverse", { note: "TDE", entry: `${first}`, parts: "all", base: h(C) }),
      LATE + 90,
    );
    expect(read("TDE.md")).toBe("One\n\nElsewhere\n\nLast\n");
  });

  it("an approval writes only what was shown, though the note reads the same again", async () => {
    const was = "Heading\n";
    put("TDF.md", was);
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      const ask = { note: "TDF", entry: "now", bursts: "0" };
      save("TDF.md", was, `${was}\nAlice\n`, 1);
      put("TDF.md", was);
      const seen = await run("history reverse", { ...ask, preview: true });
      expect(JSON.stringify(seen.edits)).toContain("Alice");
      save("TDF.md", was, `${was}\nBob\n`, 10);
      put("TDF.md", was);
      const out = await run("history reverse", { ...ask, base: seen.base, shown: seen.shown });
      expect(out).toMatchObject({ written: false, changed: true });
      expect(read("TDF.md")).toBe(was);
      const yes = await run("history reverse", { ...ask, base: out.base, shown: out.shown });
      expect(yes.written).toBe(true);
    });
    expect(read("TDF.md")).toBe(`${was}\nBob\n`);
  });

  it("words in a public save point and in a private last save come back by the last save", async () => {
    const tags = (t: string) => put("pompom.yaml", `version: 1\nprivate_tags: ${t}\n`);
    const full = "Memo #staff\n\nPlan B.\n";
    const now = "Memo #staff\n";
    tags("[]");
    put("TDG.md", full);
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("TDG.md", full, now, 1);
      tags("[staff]");
      save("TDG.md", now, full, 1.1);
      tags("[]");
      put("TDG.md", now);
      return run("history reverse", { note: "TDG", entry: "now", bursts: "0", preview: true });
    });
    expect(out.refused).toMatch(/written while the note was private/);
  });

  it("a tag marked private while a put-back waits: versions left out before are asked too", async () => {
    const tags = (t: string) => put("pompom.yaml", `version: 1\nprivate_tags: ${t}\n`);
    const broken = "---\ntags: [staff]\ns: [\n---\nMemo\n\nPlan B.\n";
    const mended = "---\ns: a\n---\nMemo\n\nPlan B.\n";
    const now = "---\ns: a\n---\nMemo\n";
    tags("[]");
    put("TDH.md", broken);
    await run("history checkpoint", {});
    const settle = Context.prototype.settleHistory;
    const spy = vi.spyOn(Context.prototype, "settleHistory").mockImplementation(async function (
      this: Context,
      paths: string[],
    ) {
      await settle.call(this, paths);
      tags("[staff]");
    });
    try {
      const out = await session(async ({ run, save }) => {
        save("TDH.md", broken, mended, LATE + 1);
        save("TDH.md", mended, now, LATE + 11);
        const last = (await burstsIn(run, "TDH"))[1]?.id;
        return run("history reverse", { note: "TDH", entry: "now", bursts: `${last}` });
      }, LATE + 20);
      expect(spy).toHaveBeenCalled();
      expect(out.written).toBe(false);
      expect(out.refused).toMatch(/written while the note was private/);
    } finally {
      spy.mockRestore();
    }
    expect(read("TDH.md")).toBe(now);
  });

  it("a save whose reason reads as another app's change is a save like any other", async () => {
    put("TDI.md", "One\n");
    await run("history checkpoint", {});
    await session(async ({ run }) => {
      const ask = { note: "TDI", text: "One\n\nTwo\n", expected: h("One\n") };
      await run("note write", { ...ask, reason: OVERWRITTEN });
      const list = await burstsIn(run, "TDI");
      expect(list).toHaveLength(1);
      await run("history reverse", { note: "TDI", entry: `${list[0]?.id}`, parts: "all" });
    });
    expect(read("TDI.md")).toBe("One\n");
  });

  it.each(["\n", "\r\n"])(
    "undoing words at a note's end leaves another app's line under them its own (%j)",
    async (eol) => {
      const mine = `Header${eol}Mine${eol}`;
      put("TDJ.md", "Header");
      await run("history checkpoint", {});
      await session(async ({ run, save }) => {
        save("TDJ.md", "Header", mine, 1);
        put("TDJ.md", `${mine}Theirs${eol}`);
        const entry = `${(await burstsIn(run, "TDJ"))[0]?.id}`;
        const ask = { note: "TDJ", entry, parts: "all" };
        const seen = await run("history reverse", { ...ask, preview: true });
        await run("history reverse", { ...ask, base: seen.base, shown: seen.shown });
      });
      expect(read("TDJ.md")).toBe(`Header${eol}Theirs${eol}`);
    },
  );

  it("undoing a rewritten last line leaves another app's line under it its own", async () => {
    put("TDM.md", "Old header");
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      save("TDM.md", "Old header", "New title\n", 1);
      put("TDM.md", "New title\nTheirs\n");
      const entry = `${(await burstsIn(run, "TDM"))[0]?.id}`;
      const ask = { note: "TDM", entry, parts: "all" };
      const seen = await run("history reverse", { ...ask, preview: true });
      await run("history reverse", { ...ask, base: seen.base, shown: seen.shown });
    });
    expect(read("TDM.md")).toBe("Old header\nTheirs\n");
  });

  it("the terminal says to run it again with what was shown", () => {
    const o = {
      words: "Put back a paragraph",
      base: h("a"),
      shown: h("b"),
      edits: [{}],
      parts: [],
    };
    expect(historyReverse.format?.(o as never)).toContain(`--base ${h("a")} --shown ${h("b")}`);
  });

  it("a recent save made public offers no Restore for a last save that was private", async () => {
    const tags = (t: string) => put("pompom.yaml", `version: 1\nprivate_tags: ${t}\n`);
    const A = "One #staff\n";
    const B = `${A}\nTwo\n`;
    const C = `${B}\nThree\n`;
    tags("[]");
    put("TDN.md", A);
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      save("TDN.md", A, B, 1);
      save("TDN.md", B, C, 11);
      tags("[staff]");
      save("TDN.md", C, B, 21);
      tags("[]");
      put("TDN.md", `${B}\nElsewhere\n`);
      const ask = { note: "TDN", entry: "now", bursts: "0", preview: true };
      expect((await run("history reverse", ask)).restore).toBeUndefined();
    });
  });

  it("another app's change that deleted nothing offers the last save, from a recent save of the same words", async () => {
    const [A, B, C] = ["One\n", "One\n\nTwo\n", "One\n\nTwo\n\nThree\n"];
    put("TDK.md", A);
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("TDK.md", A, B, 1);
      save("TDK.md", B, C, 11);
      save("TDK.md", C, B, 21);
      put("TDK.md", `${B}\nElsewhere\n`);
      const held = (await burstsIn(run, "TDK"))[1]?.id;
      const r = await run("history reverse", {
        note: "TDK",
        entry: "now",
        bursts: "0",
        preview: true,
      });
      expect(r.restore).toEqual({ id: held });
      return r;
    });
    expect(out.offer).toBe("restore");
  });

  it("a save after coming back early to what the save point ends with is still undone", async () => {
    const [A, B, X] = ["One\n", "One\n\nTwo\n", "One\n\nTwo\n\nElsewhere\n"];
    put("TDL.md", A);
    clock(LATE);
    await run("history checkpoint", {});
    const last = await session(async ({ run, save }) => {
      save("TDL.md", A, B, LATE + 1);
      put("TDL.md", X);
      save("TDL.md", X, B, LATE + 10);
      clock(LATE + 20);
      return (await burstsIn(run, "TDL")).at(-1)?.id;
    }, LATE + 20);
    await session(
      ({ run }) =>
        run("history reverse", { note: "TDL", entry: `${last}`, parts: "all", base: h(B) }),
      LATE + 30,
    );
    expect(read("TDL.md")).toBe(X);
  });

  it("a save of Pompom's alone that comes back to the save point's end early is undone too", async () => {
    const A = "One\n";
    const B = `${A}\nTwo\n`;
    const C = `${B}\nThree\n`;
    clock(LATE);
    put("TDO.md", A);
    await run("history checkpoint", {});
    const last = await session(async ({ run, save }) => {
      save("TDO.md", A, B, LATE + 1);
      save("TDO.md", B, C, LATE + 5);
      save("TDO.md", C, B, LATE + 10);
      clock(LATE + 20);
      return (await burstsIn(run, "TDO")).at(-1)?.id;
    }, LATE + 20);
    await session(
      ({ run }) =>
        run("history reverse", { note: "TDO", entry: `${last}`, parts: "all", base: h(B) }),
      LATE + 30,
    );
    expect(read("TDO.md")).toBe(C);
  });

  it.each([
    ["public", "[]", undefined],
    ["private", "[staff]", /written while the note was private/],
  ])(
    "words another app took out after the last save come back by that save's privacy: %s",
    async (_, then, refused) => {
      const now = "---\ntags: [staff]\n---\nMemo\n";
      const tags = (t: string) => put("pompom.yaml", `version: 1\nprivate_tags: ${t}\n`);
      tags(then);
      put("TCW.md", now);
      await run("history checkpoint", {});
      const out = await session(async ({ run, save }) => {
        save("TCW.md", now, `${now}\nPlan B.\n`, 1);
        tags("[]");
        put("TCW.md", now);
        return run("history reverse", { note: "TCW", entry: "now", bursts: "0", preview: true });
      });
      if (refused) expect(out.refused).toMatch(refused);
      else {
        expect(out.refused).toBeUndefined();
        expect(out).toMatchObject({ offer: "putBack", parts: [{ text: "\nPlan B.\n" }] });
      }
    },
  );

  it("a tag unmarked private while a put-back waits for history: refused, not written", async () => {
    const was = "---\ntags: [staff]\n---\nMemo\n\nPlan B.\n";
    const now = "---\ntags: [staff]\n---\nMemo\n";
    put("pompom.yaml", "version: 1\nprivate_tags: [staff]\n");
    put("TCX.md", was);
    await run("history checkpoint", {});
    const settle = Context.prototype.settleHistory;
    const spy = vi.spyOn(Context.prototype, "settleHistory").mockImplementation(async function (
      this: Context,
      paths: string[],
    ) {
      await settle.call(this, paths);
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
    });
    try {
      const out = await session(async ({ run, save }) => {
        save("TCX.md", was, now, 1);
        return run("history reverse", { note: "TCX", entry: "now" });
      });
      expect(spy).toHaveBeenCalled();
      expect(out.written).toBe(false);
      expect(out.refused).toMatch(/written while the note was private/);
    } finally {
      spy.mockRestore();
    }
    expect(read("TCX.md")).toBe(now);
  });

  it("a note emptied and written again is not its first version: each change is undone", async () => {
    put("TCY.md", "A\n");
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      save("TCY.md", "A\n", "", 1);
      save("TCY.md", "", "B\n", 11);
      const list = await burstsIn(run, "TCY");
      expect(list).toHaveLength(2);
      const ask = { note: "TCY", entry: "now", parts: "all", preview: true };
      const last = await run("history reverse", { ...ask, bursts: `${list[1]?.id}` });
      expect(last).toMatchObject({ exact: true, edits: [{ from: 0, to: 2, insert: "" }] });
      await run("history reverse", {
        ...ask,
        preview: false,
        bursts: list.map((b) => b.id).join(),
      });
    });
    expect(read("TCY.md")).toBe("A\n");
  });

  it("a note's making, properties and all, is said to be its first version", async () => {
    put("TCZ.md", "---\ns: x\n---\nBody\n");
    await run("history checkpoint", {});
    const { checkpoints } = (await run("history list", { note: "TCZ" })) as {
      checkpoints: { commit: string }[];
    };
    await expect(
      run("history reverse", { note: "TCZ", entry: checkpoints[0]?.commit, parts: "all" }),
    ).rejects.toThrow(/first version/);
  });

  it("a value set again since is left, and said; nothing is written", async () => {
    put("TCD.md", T1);
    await run("history checkpoint", {});
    const Ta = T1.replace("status: draft", "status: done");
    const Tb = Ta.replace("status: done", "status: review");
    const out = (await session(async ({ run, save }) => {
      save("TCD.md", T1, Ta, 1);
      save("TCD.md", Ta, Tb, 10);
      const b = (await run("history bursts", { note: "TCD" })) as { bursts: Array<{ id: number }> };
      return run("history reverse", { note: "TCD", entry: "now", bursts: String(b.bursts[0]?.id) });
    })) as {
      written: boolean;
      words: string;
      properties: boolean;
      parts: Array<{ status: string; reason?: string }>;
      offer: string;
    };
    expect(out.written).toBe(false);
    expect(out.words).toBe("Nothing to put back");
    expect(out.properties).toBe(true);
    // No Put back: one line why, and Restore the version before this (section 3).
    expect(out).toMatchObject({
      offer: "restore",
      why: "Status was set again since: status is now review.",
      restore: { id: expect.any(Number) },
    });
    expect(out.parts).toEqual([
      expect.objectContaining({
        status: "left",
        reason: "status was set again since: status is now review.",
      }),
    ]);
    expect(read("TCD.md")).toBe(Tb);
  });

  it("a save point's put-back reads the save points after it for 'set again since'", async () => {
    put("TCD.md", T1);
    await run("history checkpoint", {});
    await session(async ({ save }) => save("TCD.md", T1, T2, 1));
    const T4 = T2.replace("  - TCD\n", "  - TCD\n  - Trinity College Dublin\n");
    await session(async ({ save }) => save("TCD.md", T2, T4, 30));
    const T5 = T4.replace("  - Trinity College Dublin\n", "");
    await session(async ({ save }) => save("TCD.md", T4, T5, 60));
    const list = (await run("history list", { note: "TCD" })) as {
      checkpoints: Array<{ commit: string }>;
    };
    const out = (await run("history reverse", {
      note: "TCD",
      entry: list.checkpoints[2]?.commit as string,
    })) as { written: boolean; parts: Array<{ status: string; reason?: string }> };
    expect(out.written).toBe(false);
    expect(out.parts).toEqual([
      expect.objectContaining({
        status: "left",
        reason: "the alias Trinity College Dublin was removed again since.",
      }),
    ]);
  });

  it("everything back already: no Put back, says so, offers the version before", async () => {
    put("TCD.md", T1);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("TCD.md", T1, T2, 1);
      save("TCD.md", T2, T1, 10);
      const b = (await run("history bursts", { note: "TCD" })) as { bursts: Array<{ id: number }> };
      return run("history reverse", { note: "TCD", entry: "now", bursts: String(b.bursts[0]?.id) });
    })) as { written: boolean; offer: string; why?: string };
    expect(out).toMatchObject({
      written: false,
      offer: "restore",
      why: "Everything this deleted is in the note again.",
    });
  });

  it("something to put back: the offer is Put back", async () => {
    put("TCD.md", T1);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("TCD.md", T1, T2, 1);
      return run("history reverse", { note: "TCD", entry: "now", preview: true });
    })) as { offer: string; why?: string };
    expect(out.offer).toBe("putBack");
    expect(out.why).toBeUndefined();
  });

  it("Undo this change after putting back an alias takes the alias out again (section 5)", async () => {
    put("TCD.md", T1);
    await run("history checkpoint", {});
    await session(async ({ run, save }) => {
      save("TCD.md", T1, T2, 1);
      await run("history reverse", { note: "TCD", entry: "now" });
    });
    expect(read("TCD.md")).toBe(T1);
    const list = (await run("history list", { note: "TCD" })) as {
      checkpoints: Array<{ commit: string; message: string }>;
    };
    const putBack = list.checkpoints[0] as { commit: string; message: string };
    expect(putBack.message).toBe("Put back a property");
    const out = (await run("history reverse", {
      note: "TCD",
      entry: putBack.commit,
      parts: "all",
    })) as { written: boolean };
    expect(out.written).toBe(true);
    expect(read("TCD.md")).toBe(T2);
  });
});

describe("plan section 6, the rest", { timeout: 30000 }, () => {
  type Edit = { from: number; to: number; insert: string };
  const apply = (text: string, edits: Edit[]) => {
    let out = text;
    for (const e of [...edits].sort((a, b) => b.from - a.from))
      out = out.slice(0, e.from) + e.insert + out.slice(e.to);
    return out;
  };
  const OPEN =
    "We opened the note with a long first paragraph about the gripper trials and the pads.";
  const REST = "The second paragraph stays where it is, whatever happens above it.";

  it("a note with no front matter gets its properties and its opening paragraph back: properties first, and the preview's bytes are the written bytes", async () => {
    const N1 = `---\nstatus: draft\naliases: [Grip]\n---\n\n${OPEN}\n\n${REST}\n`;
    const N2 = `${REST}\n`;
    put("Grip.md", N1);
    await run("history checkpoint", {});
    const { seen, written, previewed } = await session(async ({ run, save }) => {
      save("Grip.md", N1, N2, 1);
      const seen = (await run("history reverse", {
        note: "Grip",
        entry: "now",
        preview: true,
      })) as {
        edits: Edit[];
        written: boolean;
        base: string;
      };
      const previewed = apply(read("Grip.md"), seen.edits);
      // Approved on the version previewed: what is written is what was shown.
      const written = (await run("history reverse", {
        note: "Grip",
        entry: "now",
        base: seen.base,
      })) as { written: boolean };
      return { seen, written, previewed };
    });
    expect(seen.written).toBe(false);
    // Properties first, the paragraph after: the note as it was.
    expect(previewed).toBe(N1);
    expect(written.written).toBe(true);
    expect(read("Grip.md")).toBe(previewed);
  });

  it("Private: a property value from a private recent save is refused, and nothing is written", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    const S1 =
      "---\ntags: [secret]\nstatus: draft\n---\n# Health\n\nA paragraph about the doctor.\n";
    const S1b = S1.replace("\nA paragraph about the doctor.\n", "");
    const S2 = "---\ntags: []\n---\n# Health\n";
    put("Health.md", S1);
    await run("history checkpoint", {});
    const out = await session(async ({ run, save }) => {
      save("Health.md", S1, S1b, 1);
      save("Health.md", S1b, S2, 5);
      put("pompom.yaml", "version: 1\nprivate_tags: []\n");
      const b = (await run("history bursts", { note: "Health" })) as {
        bursts: Array<{ id: number }>;
      };
      return (await run("history reverse", {
        note: "Health",
        entry: "now",
        bursts: String(b.bursts[0]?.id),
      })) as { written: boolean; refused?: string };
    });
    expect(out.written).toBe(false);
    expect(out.refused).toBeTruthy();
    expect(read("Health.md")).toBe(S2);
  });

  it("front matter that is not a map: the body part goes ahead, the property part says why", async () => {
    const L1 = `---\n- one\n- two\n---\n# List\n\n${OPEN}\n\n${REST}\n`;
    const L2 = L1.replace(`${OPEN}\n\n`, "");
    put("List.md", L1);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("List.md", L1, L2, 1);
      return run("history reverse", { note: "List", entry: "now" });
    })) as { written: boolean; parts: Array<{ status?: string; field?: string; reason?: string }> };
    // The body comes back, the front matter is as it was.
    expect(out.written).toBe(true);
    expect(read("List.md")).toBe(L1);
    for (const p of out.parts.filter((x) => x.field)) expect(p.status).toBe("left");
  });

  it("a value removed in one burst and set again since is not put back", async () => {
    const T1 = `---\nstatus: draft\ntitle: Grip\n---\n# Grip\n\n${REST}\n`;
    const T2 = T1.replace("status: draft\n", "");
    const T3 = T2.replace("title: Grip\n", "title: Grip\nstatus: done\n");
    put("Grip.md", T1);
    await run("history checkpoint", {});
    const out = (await session(async ({ run, save }) => {
      save("Grip.md", T1, T2, 1);
      save("Grip.md", T2, T3, 10);
      const b = (await run("history bursts", { note: "Grip" })) as {
        bursts: Array<{ id: number }>;
      };
      return run("history reverse", {
        note: "Grip",
        entry: "now",
        bursts: String(b.bursts[0]?.id),
      });
    })) as { written: boolean; parts: Array<{ status: string; reason?: string }> };
    expect(out.written).toBe(false);
    expect(out.parts).toEqual([
      expect.objectContaining({
        status: "left",
        reason: "status was set again since: status is now done.",
      }),
    ]);
    expect(read("Grip.md")).toBe(T3);
  });
});
