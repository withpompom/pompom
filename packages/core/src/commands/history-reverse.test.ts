// Putting back what was deleted together, through the commands: Editing now and its bursts, a
// checkpoint compared with the one before it, the hash a put-back is approved on, and the two bugs
// found on the old History (problems 5 and 11 in docs/history-plan.md).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyNote, type PrivacyPolicy } from "../privacy/classify.ts";
import { runForClient } from "../privacy/egress.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { historyBursts, historyReverse, wholeEdit } from "./history-commands.ts";

let dir: string;
let vault: string;
const NOW = Date.UTC(2026, 9, 10, 14, 0);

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
): Promise<T> {
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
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
      });
      const id = (w.records.db.prepare("select max(id) as n from versions").get() as { n: number })
        .n;
      w.records.db
        .prepare("update versions set at = ? where id = ?")
        .run(NOW + minutes * 60_000, id);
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
afterEach(() => rmSync(dir, { recursive: true, force: true }));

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
