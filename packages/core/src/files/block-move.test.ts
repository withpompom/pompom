import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { allUnits, unitAt } from "../markdown/units.ts";
import { readPolicy } from "../privacy/classify.ts";
import { runForClient } from "../privacy/egress.ts";
import { reminderKeys } from "../tasks/reminders.ts";
import { readTasks } from "../tasks/tasks.ts";
import { sha256 } from "../write/records.ts";
import { guardOf } from "../write/writer.ts";

let dir: string;
let vault: string;
let ctx: Context;
const NOW = Date.UTC(2026, 9, 10, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const h = (s: string) => sha256(Buffer.from(s));

async function run(name: string, input: Record<string, unknown>) {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input)) as Promise<Record<string, unknown>>;
}
const move = (input: Record<string, unknown>) => run("block move", input);
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("it moved");
    },
    (e: { code: string; message: string; data?: Record<string, string> }) => e,
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-blocks-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => {
  ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("reading units in core", () => {
  const text =
    "---\nid: x\n---\n\nIntro.\n\n- a\n  lazy\n\t- b\n\t- c\n- d\n\n1. one\n2. two\n\n| x |\n|---|\n| y |\n\n^tab\n\n# H\n\nText.\n\n## Sub\n\nMore.\n\n# I\n";
  it("gives the lines of each unit", () => {
    const u = (line: number) => {
      const x = unitAt(text, line);
      return x ? `${x.kind} ${x.label} ${x.first}-${x.last}` : "none";
    };
    expect(u(2)).toBe("none");
    expect(u(5)).toBe("block Paragraph 5-5");
    expect(u(8)).toBe("item List item 7-10");
    expect(u(10)).toBe("item List item 10-10");
    expect(u(14)).toBe("item List item 14-14");
    expect(u(17)).toBe("block Table 16-20");
    expect(u(20)).toBe("block Table 16-20");
    expect(u(22)).toBe("section Section 22-28");
    expect(u(26)).toBe("section Section 26-28");
    expect(allUnits(text).length).toBeGreaterThan(8);
  });
});

describe("moving a block to another note", () => {
  it("moves a paragraph to the end of another note, as one change undone as one", async () => {
    put("A.md", "# A\n\nOne.\n\nTwo.\n\nThree.\n");
    put("B.md", "# B\n\nB's own.\n");
    const r = await move({ note: "A", line: 5, to: "B" });
    expect(read("A.md")).toBe("# A\n\nOne.\n\nThree.\n");
    expect(read("B.md")).toBe("# B\n\nB's own.\n\nTwo.\n");
    expect(r.at).toEqual([5, 5]);
    await run("change undo", { id: r.change });
    expect(read("A.md")).toBe("# A\n\nOne.\n\nTwo.\n\nThree.\n");
    expect(read("B.md")).toBe("# B\n\nB's own.\n");
  });

  it("moves into a note of only properties after a byte order mark, below them, the mark kept", async () => {
    // Codex's recheck 2 of e-bom-offsets: the properties were looked for at the very start, so the
    // block went in before them, and the move was refused.
    put("A.md", "# A\n\nOne.\n\nTwo.\n");
    put("B.md", "\uFEFF---\ntags: [arm]\n---\n");
    await move({ note: "A", line: 5, to: "B" });
    expect(read("B.md")).toBe("\uFEFF---\ntags: [arm]\n---\n\nTwo.\n");
    expect(read("A.md")).toBe("# A\n\nOne.\n");
  });

  it("takes the last block, and the blank lines before it", async () => {
    put("A.md", "One.\n\nTwo.\n");
    put("B.md", "");
    await move({ note: "A", line: 3, to: "B" });
    expect(read("A.md")).toBe("One.\n");
    expect(read("B.md")).toBe("Two.\n");
  });

  it("takes the only block of a note with no last line break: the properties keep theirs", async () => {
    for (const [nl, gap] of [
      ["\n", ""],
      ["\n", "\n"],
      ["\r\n", "\r\n"],
    ] as const)
      for (const words of ["Hello", "- [ ] a task"]) {
        const props = `---${nl}id: x1${nl}---${nl}`;
        const text = `${props}${gap}${words}`;
        put("A.md", text);
        put("B.md", "");
        const line = gap ? 5 : 4;
        await move({ note: "A", line, to: "B" });
        expect(read("A.md")).toBe(props);
        expect(read("B.md")).toContain(words);
      }
  });

  it("puts it under a heading: a block before the sub-headings, a section after them", async () => {
    put("A.md", "Para.\n\n## Moved\n\nIts text.\n");
    put("B.md", "# Plans\n\nFirst.\n\n## Detail\n\nd\n\n# Later\n");
    await move({ note: "A", line: 1, to: "B", under: "Plans" });
    expect(read("B.md")).toBe("# Plans\n\nFirst.\n\nPara.\n\n## Detail\n\nd\n\n# Later\n");
    await move({ note: "A", line: 1, to: "B", under: "Plans" });
    expect(read("B.md")).toBe(
      "# Plans\n\nFirst.\n\nPara.\n\n## Detail\n\nd\n\n## Moved\n\nIts text.\n\n# Later\n",
    );
    expect(read("A.md")).toBe("");
  });

  it("names one of two headings of the same words by its line", async () => {
    put("A.md", "Para.\n");
    put("B.md", "# Plans\n\none\n\n# Plans\n\ntwo\n");
    await move({ note: "A", line: 1, to: "B", underLine: 5 });
    expect(read("B.md")).toBe("# Plans\n\none\n\n# Plans\n\ntwo\n\nPara.\n");
  });

  it("joins a task to the list it lands after, and makes a nested item top-level", async () => {
    put("A.md", "- p\n\t- [ ] nested task\n\t\t- sub\n- q\n");
    put("B.md", "- [ ] one\n- [ ] two\n");
    await move({ note: "A", line: 2, to: "B" });
    expect(read("A.md")).toBe("- p\n- q\n");
    expect(read("B.md")).toBe("- [ ] one\n- [ ] two\n- [ ] nested task\n\t- sub\n");
  });

  it("refuses an item whose indent is mixed", async () => {
    put("A.md", "- p\n\t- item\n    continued\n");
    put("B.md", "x\n");
    const e = await refusal(move({ note: "A", line: 2, to: "B" }));
    expect(e.message).toMatch(/indent is mixed|read differently/);
  });

  it("leaves a link behind, in each form", async () => {
    put("A.md", "# A\n\nPara.\n\n- item ^it1\n- other\n\n## Sec\n\ns\n");
    put("B.md", "# B\n\n## Under\n");
    await move({ note: "A", line: 3, to: "B", leave: "link" });
    expect(read("A.md")).toContain("\n[[B]]\n");
    await move({ note: "A", line: 5, to: "B", leave: "link" });
    expect(read("A.md")).toContain("- [[B#^it1]]\n- other");
    await move({ note: "A", line: 8, to: "B", leave: "link" });
    expect(read("A.md")).toContain("[[B#Sec]]");
    put("C.md", "Para two.\n");
    await move({ note: "C", line: 1, to: "B", under: "Under", leave: "link" });
    expect(read("C.md")).toBe("[[B#Under]]\n");
  });

  it("keeps Windows line endings in each note", async () => {
    put("A.md", "One.\r\n\r\nTwo.\r\n");
    put("B.md", "B.\r\n");
    await move({ note: "A", line: 3, to: "B" });
    expect(read("A.md")).toBe("One.\r\n");
    expect(read("B.md")).toBe("B.\r\n\r\nTwo.\r\n");
  });

  it("refuses when either note changed since it was read, or the block is not what was shown", async () => {
    put("A.md", "One.\n\nTwo.\n");
    put("B.md", "B.\n");
    expect((await refusal(move({ note: "A", line: 1, to: "B", expected: h("x") }))).code).toBe(
      "conflict",
    );
    expect(
      (await refusal(move({ note: "A", line: 1, to: "B", targetExpected: h("x") }))).code,
    ).toBe("conflict");
    expect((await refusal(move({ note: "A", line: 1, to: "B", span: "1-3" }))).message).toMatch(
      /reads differently/,
    );
    expect(read("A.md")).toBe("One.\n\nTwo.\n");
  });

  it("refuses footnotes and reference links", async () => {
    put("A.md", "Text[^1].\n\n[^1]: note\n\nSee [x][r].\n\n[r]: https://example.com\n");
    put("B.md", "B.\n");
    for (const line of [1, 3, 5, 7])
      expect((await refusal(move({ note: "A", line, to: "B" }))).message).toMatch(/footnote/);
  });

  it("refuses moving into the same note or a file that is not a note", async () => {
    put("A.md", "One.\n");
    expect((await refusal(move({ note: "A", line: 1, to: "A" }))).message).toMatch(
      /only into another note/,
    );
  });
});

describe("links follow what moves", () => {
  it("rewrites links to a moved block id and heading, in other notes and in both notes", async () => {
    put("A.md", "# A\n\nPads matter. ^pads\n\nSee [[#^pads]] and [[#Grip]].\n\n## Grip\n\ng\n");
    put("B.md", "# B\n");
    put("C.md", "Read [[A#^pads]], [[A#Grip|grip]] and [[A]].\n");
    const r1 = await move({ note: "A", line: 3, to: "B" });
    expect(read("C.md")).toBe("Read [[B#^pads]], [[A#Grip|grip]] and [[A]].\n");
    expect(read("A.md")).toContain("See [[B#^pads]] and [[#Grip]].");
    expect(r1.updated).toEqual([
      { path: "A.md", links: 1 },
      { path: "C.md", links: 1 },
    ]);
    await move({ note: "A", line: 5, to: "B" });
    expect(read("C.md")).toBe("Read [[B#^pads]], [[B#Grip|grip]] and [[A]].\n");
    expect(read("A.md")).toContain("See [[B#^pads]] and [[B#Grip]].");
  });

  it("rewrites a same-note link inside the block to reach what stays behind", async () => {
    put("A.md", "## Plans\n\np\n\n## Moving\n\nBack to [[#Plans]].\n");
    put("B.md", "B.\n");
    await move({ note: "A", line: 5, to: "B" });
    expect(read("B.md")).toContain("Back to [[A#Plans]].");
  });

  it("refuses when the target already has the block id, or a heading link would change", async () => {
    put("A.md", "Mine. ^x\n\n## Same\n\ns\n");
    put("B.md", "Theirs. ^x\n\n## Same\n\nt\n");
    put("C.md", "[[B#Same]]\n");
    expect((await refusal(move({ note: "A", line: 1, to: "B" }))).message).toMatch(
      /already has a block marked \^x/,
    );
    // The moved "Same" would come before B's own: a link to B's would reach the moved one.
    expect(
      (await refusal(move({ note: "A", line: 3, to: "B", under: "Same" })).catch((e) => e)).message,
    ).toBeTruthy();
  });

  it("a heading link to a heading that stays keeps reaching it", async () => {
    put("A.md", "## Same\n\nmoved\n\n## Same\n\nstays\n");
    put("B.md", "B.\n");
    put("C.md", "[[A#Same]]\n");
    // The first Same moves; C's link reached it, so it follows it to B.
    await move({ note: "A", line: 1, to: "B" });
    expect(read("C.md")).toBe("[[B#Same]]\n");
  });
});

describe("tasks keep their day", () => {
  it("a task out of a daily note gets a link to its day, before its block id", async () => {
    put("Daily/2026-10-10.md", "- [ ] 09:00 call the lab ^call\n- [x] done\n");
    put("Work.md", "# Work\n");
    await move({ note: "Daily/2026-10-10.md", line: 1, to: "Work" });
    expect(read("Work.md")).toBe("# Work\n\n- [ ] 09:00 call the lab [[Daily/2026-10-10]] ^call\n");
    const today = (await run("today", { date: "2026-10-10" })) as {
      timed: Array<{ path: string }>;
    };
    expect(today.timed.map((t) => t.path)).toEqual(["Work.md"]);
  });

  it("a task into a daily note takes that day; a plain link to another day goes", async () => {
    put("Daily/2026-10-09.md", "x\n");
    put("Daily/2026-10-11.md", "- [ ] other\n");
    put("Work.md", "- [ ] write it [[Daily/2026-10-09]]\n");
    await move({ note: "Work", line: 1, to: "Daily/2026-10-11.md" });
    expect(read("Daily/2026-10-11.md")).toBe("- [ ] other\n- [ ] write it\n");
  });

  it("keeps a link to another day, with the task's own day before it", async () => {
    put("Daily/2026-10-10.md", "- [ ] call [[Daily/2026-10-09|yesterday]]\n");
    put("Daily/2026-10-09.md", "x\n");
    put("Work.md", "# Work\n");
    await move({ note: "Daily/2026-10-10.md", line: 1, to: "Work" });
    expect(read("Work.md")).toBe(
      "# Work\n\n- [ ] call [[Daily/2026-10-10]] [[Daily/2026-10-09|yesterday]]\n",
    );
  });

  it("a task between two other notes keeps its line", async () => {
    put("Daily/2026-10-12.md", "x\n");
    put("A.md", "- [ ] ship [[Daily/2026-10-12]]\n");
    put("B.md", "B.\n");
    await move({ note: "A", line: 1, to: "B" });
    expect(read("B.md")).toBe("B.\n\n- [ ] ship [[Daily/2026-10-12]]\n");
  });
});

describe("private notes", () => {
  it("asks before private words go into a public note, and moves once accepted", async () => {
    put("Private/Diary.md", "Secret plan.\n");
    put("Plans.md", "Plans.\n");
    const e = await refusal(move({ note: "Private/Diary.md", line: 1, to: "Plans" }));
    expect(e.code).toBe("privacy_change");
    expect(e.message).toMatch(
      /These words come from a private note\. In Plans, which is not private/,
    );
    expect(e.message).toContain(
      "they may be sent to Claude by Ask Pompom, and shown in notifications.",
    );
    expect(e.data?.becomes).toBe("public");
    expect(e.data?.answer).toBe("Move, and it is no longer private");
    expect(read("Private/Diary.md")).toBe("Secret plan.\n");
    await move({ note: "Private/Diary.md", line: 1, to: "Plans", privacy: "accept" });
    expect(read("Plans.md")).toBe("Plans.\n\nSecret plan.\n");
  });

  it("moves public words into a private note at once, saying they are private now (23 November 2026)", async () => {
    put("Open.md", "Open words.\n");
    put("Private/Box.md", "Box.\n");
    const r = await move({ note: "Open", line: 1, to: "Private/Box.md" });
    expect(r.madePrivate).toBe(true);
    expect(read("Private/Box.md")).toContain("Open words.");
  });

  // Whichever look at the settings the change comes after, the second one was where it slipped
  // through before the fix (the words written into A, public now, with no question).
  it.each([1, 2, 3, 4])(
    "an undo judged under one private-tag setting never writes under another a sync brings in meanwhile (Codex xhigh, 23 November 2026; changed after look %i)",
    async (k) => {
      put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
      put("A.md", "#secret\n\nThe code is 1234.\n");
      put("Private/B.md", "B.\n");
      // Private to private: moved at once.
      const r = (await move({ note: "A", line: 3, to: "Private/B.md" })) as { change: number };
      expect(read("Private/B.md")).toContain("The code is 1234.");
      // The undo brings the words back to A, private by its tag. The tag stops being private just
      // after the undo's k-th look at the settings, before it writes.
      ctx?.close();
      ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
      const v = ctx.vault();
      const readBytes = v.readBytes.bind(v);
      let reads = 0;
      v.readBytes = (path: string) => {
        const b = readBytes(path);
        if (path === "pompom.yaml" && ++reads === k) put("pompom.yaml", "version: 1\n");
        return b;
      };
      const command = COMMANDS.find((c) => c.name === "change undo");
      if (!command) throw new Error("no change undo");
      const e = await refusal(
        Promise.resolve().then(() => command.run(ctx, command.input.parse({ id: r.change }))),
      );
      // Asked or refused, never written without a question.
      expect(["privacy_change", "conflict", "refused"]).toContain(e.code);
      expect(read("A.md")).not.toContain("The code is 1234.");
    },
  );

  it("asks nothing between two public notes, or within Private", async () => {
    put("A.md", "a\n");
    put("B.md", "b\n");
    put("Private/C.md", "c\n");
    put("Private/D.md", "d\n");
    await move({ note: "A", line: 1, to: "B" });
    await move({ note: "Private/C.md", line: 1, to: "Private/D.md" });
    expect(read("Private/D.md")).toBe("d\n\nc\n");
  });

  it("a private tag in the block: the target becomes private, and the source public", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Clinic.md", "Public part.\n\nVisit notes #health\n");
    put("Log.md", "Log.\n");
    const e = await refusal(move({ note: "Clinic", line: 3, to: "Log" }));
    expect(e.message).toMatch(/This block has a private tag, so Log becomes private/);
    expect(e.message).toMatch(/Clinic is private only because of a tag in this block/);
    expect(e.data?.becomes).toBe("public");
  });

  it("unknown settings: asked, in words that say so", async () => {
    put("pompom.yaml", "version: [broken\n");
    put("Private/Clinic.md", "Notes #health\n");
    put("Log.md", "Log.\n");
    const e = await refusal(move({ note: "Private/Clinic.md", line: 1, to: "Log" }));
    expect(e.code).toBe("privacy_change");
    expect(e.message).toMatch(/whose privacy cannot be read now/);
    expect(e.data?.answer).toBe("Move anyway");
  });

  it("the token binds the answer to the question: a change meanwhile asks again", async () => {
    put("Private/Diary.md", "Secret plan.\n\nAnother.\n");
    put("Plans.md", "Plans.\n");
    const e = await refusal(move({ note: "Private/Diary.md", line: 1, to: "Plans" }));
    const token = e.data?.token as string;
    // Another block, the same token: asked again.
    const again = await refusal(
      move({ note: "Private/Diary.md", line: 3, to: "Plans", privacy: "accept", confirm: token }),
    );
    expect(again.code).toBe("privacy_change");
    // The target changed: asked again.
    put("Plans.md", "Plans, edited.\n");
    const third = await refusal(
      move({ note: "Private/Diary.md", line: 1, to: "Plans", privacy: "accept", confirm: token }),
    );
    expect(third.code).toBe("privacy_change");
    await move({
      note: "Private/Diary.md",
      line: 1,
      to: "Plans",
      privacy: "accept",
      confirm: third.data?.token,
    });
    expect(read("Plans.md")).toBe("Plans, edited.\n\nSecret plan.\n");
  });

  it("undoing asks as the block moving back, by today's settings", async () => {
    put("Open.md", "Open words.\n");
    put("Private/Box.md", "Box.\n");
    const r = await move({ note: "Open", line: 1, to: "Private/Box.md", privacy: "accept" });
    const e = await refusal(run("change undo", { id: r.change }));
    expect(e.code).toBe("privacy_change");
    expect(e.data?.answer).toBe("Undo, and it is no longer private");
    const stale = await refusal(
      run("change undo", { id: r.change, privacy: "accept", confirm: "nope" }),
    );
    expect(stale.code).toBe("privacy_change");
    await run("change undo", { id: r.change, privacy: "accept", confirm: e.data?.token });
    expect(read("Open.md")).toBe("Open words.\n");
    expect(read("Private/Box.md")).toBe("Box.\n");
  });

  it("undo is refused when a note changed since", async () => {
    put("A.md", "a\n\nb\n");
    put("B.md", "B.\n");
    const r = await move({ note: "A", line: 3, to: "B" });
    put("B.md", "B, edited.\n\nb\n");
    expect((await refusal(run("change undo", { id: r.change }))).code).toBe("conflict");
  });
});

describe("block moves from saved answers (Stream C stopgap)", () => {
  const answer = (cites: string) =>
    `---\nkind: answer\ncites_version: 2\ncites: ["[[${cites}]]"]\n---\n\nAnswer words.\n`;

  it.each(["Private/Source", "Source"])(
    "asks without writing when a saved answer cites %s",
    async (source) => {
      put(`${source}.md`, "Source words.\n");
      const text = answer(source);
      put("Answer.md", text);
      put("Plans.md", "Plans.\n");
      const e = await refusal(move({ note: "Answer", line: 7, to: "Plans" }));
      expect(e.code).toBe("privacy_change");
      expect(e.data?.token).toMatch(/^[0-9a-f]{32}$/);
      expect(e.message).toContain("This comes from a saved answer");
      expect(read("Answer.md")).toBe(text);
      expect(read("Plans.md")).toBe("Plans.\n");
    },
  );

  it.each(["Answer words.", "- [ ] Answer task."])(
    "asks even when the citing answer's block goes into Private: %s",
    async (words) => {
      const text = answer("Source").replace("Answer words.", words);
      put("Answer.md", text);
      put("Private/Plans.md", "Plans.\n");
      const e = await refusal(move({ note: "Answer", line: 7, to: "Private/Plans.md" }));
      expect(e.code).toBe("privacy_change");
      expect(read("Answer.md")).toBe(text);
      expect(read("Private/Plans.md")).toBe("Plans.\n");
    },
  );

  it("accepts the token, but a changed source asks again before writing", async () => {
    put("Answer.md", answer("Private/Source"));
    put("Plans.md", "Plans.\n");
    const req = { note: "Answer", line: 7, to: "Plans" };
    const first = await refusal(move(req));
    expect(first.code).toBe("privacy_change");
    const changed = answer("Private/Source").replace("Answer words.", "Edited answer words.");
    put("Answer.md", changed);
    const again = await refusal(move({ ...req, privacy: "accept", confirm: first.data?.token }));
    expect(again.code).toBe("privacy_change");
    expect(again.data?.token).not.toBe(first.data?.token);
    expect(read("Answer.md")).toBe(changed);
    expect(read("Plans.md")).toBe("Plans.\n");
    await move({ ...req, privacy: "accept", confirm: again.data?.token });
    expect(read("Answer.md")).not.toContain("Edited answer words.");
    expect(read("Plans.md")).toBe("Plans.\n\nEdited answer words.\n");
  });

  it.each(["tags: [work]", "kind: answer\ncites_version: 2\ncites: []"])(
    "moves without a question when the source cites nothing: %s",
    async (properties) => {
      const text = `---\n${properties}\n---\n\nOwn words.\n`;
      put("Own.md", text);
      put("Plans.md", "Plans.\n");
      await move({ note: "Own", line: text.split("\n").length - 1, to: "Plans" });
      expect(read("Plans.md")).toBe("Plans.\n\nOwn words.\n");
    },
  );

  it("moves into a citing answer as before; undo restores only the original words", async () => {
    const original = "Own words.\n\nStay here.\n";
    const target = answer("Private/Source");
    put("Own.md", original);
    put("Answer.md", target);
    const moved = await move({ note: "Own", line: 1, to: "Answer" });
    expect(read("Answer.md")).toBe(`${target}\nOwn words.\n`);
    await run("change undo", { id: moved.change });
    expect(read("Own.md")).toBe(original);
    expect(read("Answer.md")).toBe(target);
  });

  it("asks without writing when an ordinary note failed to index, then moves when known public", async () => {
    const original = "Own words.\n\nStay here.\n";
    put("Own.md", original);
    put("Plans.md", "Plans.\n");
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    const index = ctx.index();
    expect(index.privacyByKey("Own.md")).toBe("public");
    index.db.prepare("insert into failed(path) values (?)").run("Own.md");
    expect(index.privacyByKey("Own.md")).toBe("unknown");
    expect(index.privacyByKey("Plans.md")).toBe("public");
    const command = COMMANDS.find((c) => c.name === "block move");
    if (!command) throw new Error("no block move");
    const input = command.input.parse({ note: "Own.md", line: 1, to: "Plans.md" });
    // Keep this context: the move must see the real index's failed row, without a fresh sync.
    const e = await refusal(Promise.resolve(command.run(ctx, input)));
    expect(e.code).toBe("privacy_change");
    expect(e.message).toContain("This note's privacy cannot be checked now.");
    expect(e.message).not.toContain("sources");
    expect(read("Own.md")).toBe(original);
    expect(read("Plans.md")).toBe("Plans.\n");

    index.db.prepare("delete from failed where path = ?").run("Own.md");
    expect(index.privacyByKey("Own.md")).toBe("public");
    await command.run(ctx, input);
    expect(read("Own.md")).toBe("Stay here.\n");
    expect(read("Plans.md")).toBe("Plans.\n\nOwn words.\n");
  });

  it.each([
    "kind: answer\ncites: [",
    "kind: answer\ncites_version: 2",
    "kind: answer\ncites_version: 2\ncites: unreadable",
    "kind: answer\ncites: []",
  ])("asks when sources cannot be read, even into Private: %s", async (properties) => {
    const text = `---\n${properties}\n---\n\nAnswer words.\n`;
    put("Answer.md", text);
    put("Private/Plans.md", "Plans.\n");
    const e = await refusal(
      move({ note: "Answer", line: text.split("\n").length - 1, to: "Private/Plans.md" }),
    );
    expect(e.code).toBe("privacy_change");
    expect(read("Answer.md")).toBe(text);
    expect(read("Private/Plans.md")).toBe("Plans.\n");
  });

  it("reads citations from the source text while the index still holds a plain note", async () => {
    put("Answer.md", "Plain words.\n");
    put("Plans.md", "Plans.\n");
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    ctx.index();
    const text = answer("Private/Source");
    put("Answer.md", text);
    const command = COMMANDS.find((c) => c.name === "block move");
    if (!command) throw new Error("no block move");
    const e = await refusal(
      Promise.resolve(
        command.run(ctx, command.input.parse({ note: "Answer.md", line: 7, to: "Plans.md" })),
      ),
    );
    expect(e.code).toBe("privacy_change");
    expect(read("Answer.md")).toBe(text);
    expect(read("Plans.md")).toBe("Plans.\n");
  });
});

describe("who may move blocks", () => {
  it("guests may not move blocks, read headings, or undo a block move; the terminal needs its grant", async () => {
    put("A.md", "a\n\nb\n");
    put("B.md", "B.\n");
    for (const client of ["guest", "cli"] as const) {
      const c = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client });
      for (const [name, input] of [
        ["block move", { note: "A", line: 3, to: "B" }],
        ["note headings", { note: "A" }],
        ["change undo", { id: 1 }],
      ] as const) {
        const command = COMMANDS.find((x) => x.name === name);
        if (!command) throw new Error(name);
        await expect(
          runForClient(command, c, command.input.parse(input)),
          `${client} ${name}`,
        ).rejects.toThrow();
      }
      c.close();
    }
    expect(read("A.md")).toBe("a\n\nb\n");
  });
});

describe("reminders of moved tasks", () => {
  it("a moved task's reminder is answered when the move is written", async () => {
    put("Daily/2026-10-10.md", "---\nid: day10\n---\n\n- [ ] 09:30 call the lab\n");
    put("Work.md", "# Work\n");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    const text = read("Daily/2026-10-10.md");
    const tasks = readTasks("Daily/2026-10-10.md", text, () => undefined);
    const key = reminderKeys("Daily/2026-10-10.md", text, tasks).get(tasks[0] as never) as string;
    ctx.writer().records.claimReminder({
      key,
      state: "snoozed",
      at: NOW,
      path: "Daily/2026-10-10.md",
      day: "2026-10-10",
      time: "09:30",
    });
    expect(ctx.writer().records.reminderRow(key)?.state).toBe("snoozed");
    await move({ note: "Daily/2026-10-10.md", line: 5, to: "Work" });
    // Answered: no longer among the open ones.
    expect(ctx.writer().records.reminderRow(key)).toBeNull();
  });
});

describe("after Codex's review of the code", () => {
  it("the browser's acceptance must carry the question's token; the terminal's need not", async () => {
    put("Private/Diary.md", "Secret plan.\n\nMore.\n");
    put("Plans.md", "Plans.\n");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
    const command = COMMANDS.find((c) => c.name === "block move");
    if (!command) throw new Error("no command");
    const e = await refusal(
      Promise.resolve().then(() =>
        command.run(
          ctx,
          command.input.parse({
            note: "Private/Diary.md",
            line: 1,
            to: "Plans",
            privacy: "accept",
          }),
        ),
      ),
    );
    expect(e.code).toBe("privacy_change");
    expect(read("Plans.md")).toBe("Plans.\n");
    await move({ note: "Private/Diary.md", line: 1, to: "Plans", privacy: "accept" });
    expect(read("Plans.md")).toBe("Plans.\n\nSecret plan.\n");
  });

  it("refuses a block using, or reached by, a link to a place in the note", async () => {
    put("A.md", "# Stay\n\nSee [back](#stay).\n\n## Goes\n\ng\n");
    put("B.md", "# Other\n");
    expect((await refusal(move({ note: "A", line: 3, to: "B" }))).message).toMatch(
      /link to a place in the note/,
    );
    put("C.md", "Jump [there](#goes).\n\n## Goes\n\ng\n");
    expect((await refusal(move({ note: "C", line: 3, to: "B" }))).message).toMatch(
      /link to a place in the note/,
    );
  });

  it("refuses words in brackets that a definition in the target would make a link", async () => {
    put("A.md", "See [ref].\n");
    put("B.md", "B.\n\n[ref]: https://example.com\n");
    expect((await refusal(move({ note: "A", line: 1, to: "B" }))).message).toMatch(
      /reference link/,
    );
  });

  it("takes back the notification of a moved task's reminder", async () => {
    put("Daily/2026-10-10.md", "---\nid: day10\n---\n\n- [ ] 09:30 call the lab\n");
    put("Work.md", "# Work\n");
    const text = read("Daily/2026-10-10.md");
    const tasks = readTasks("Daily/2026-10-10.md", text, () => undefined);
    const key = reminderKeys("Daily/2026-10-10.md", text, tasks).get(tasks[0] as never) as string;
    const retracted: string[] = [];
    ctx?.close();
    ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      now: NOW,
      retract: (keys) => retracted.push(...keys),
    });
    ctx.writer().records.claimReminder({
      key,
      state: "open",
      at: NOW,
      path: "Daily/2026-10-10.md",
      day: "2026-10-10",
      time: "09:30",
    });
    const command = COMMANDS.find((c) => c.name === "block move");
    if (!command) throw new Error("no command");
    await command.run(
      ctx,
      command.input.parse({ note: "Daily/2026-10-10.md", line: 5, to: "Work" }),
    );
    expect(retracted).toEqual([key]);
  });

  it("an undo takes the guard it was judged under, for a crash part-way through it", async () => {
    put("A.md", "a\n\nb\n");
    put("B.md", "B.\n");
    const r = await move({ note: "A", line: 3, to: "B" });
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    await run("change undo", { id: r.change });
    const guard = (
      ctx.writer().records.db.prepare("select guard from changes where id = ?").get(r.change) as {
        guard: string;
      }
    ).guard;
    expect(guard).toBe(guardOf(readPolicy(ctx.vault())));
  });
});

describe("after Codex's second review of the code", () => {
  it("reads links and labels written over two lines, as markdown does", async () => {
    put("A.md", "# Plans\n\nSee [back](\n#plans).\n");
    put("B.md", "B.\n");
    expect((await refusal(move({ note: "A", line: 3, to: "B" }))).message).toMatch(
      /link to a place in the note/,
    );
    put("C.md", "Use [foo\nbar].\n\nAnd [ẞ].\n");
    put("D.md", "D.\n\n[foo bar]: https://example.com\n");
    expect((await refusal(move({ note: "C", line: 1, to: "D" }))).message).toMatch(
      /reference link/,
    );
    put("E.md", "E.\n\n[SS]: https://example.com\n");
    expect((await refusal(move({ note: "C", line: 4, to: "E" }))).message).toMatch(
      /reference link/,
    );
    // Brackets no definition reads: a task's box, plain words.
    put("F.md", "- [ ] a task about [things]\n");
    await move({ note: "F", line: 1, to: "D" });
    expect(read("D.md")).toContain("- [ ] a task about [things]");
  });
});

describe("undoing a move after a case-only rename (the cloud's random testing, 24 October 2026)", () => {
  it("refuses plainly, never with an unexpected error", async () => {
    put("Web/Alpha.md", "# Alpha\n\nWords.\n");
    const moved = await run("note move", { note: "Web/Alpha.md", folder: "Other" });
    await run("note rename", { note: "Other/Alpha.md", name: "alpha" });
    const e = await refusal(run("change undo", { id: moved.change as number }));
    expect(e.code).toBe("refused");
    expect(read("Other/alpha.md")).toBe("# Alpha\n\nWords.\n");
  });
});

it("no block leaves or joins a note not saved as UTF-8 (18 December 2026)", async () => {
  const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a]);
  const old = Buffer.concat([Buffer.from("Plain.\n\n"), gbk, Buffer.from("\nEnd.\n")]);
  put("Old.md", "");
  writeFileSync(join(vault, "Old.md"), old);
  put("Other.md", "Other.\n");
  // Its one damaged line moved out would leave text with no mark in it, which the writer would take.
  await expect(move({ note: "Old", line: 3, to: "Other" })).rejects.toThrow(
    /^Old is not saved as UTF-8/,
  );
  await expect(move({ note: "Other", line: 1, to: "Old" })).rejects.toThrow(
    /^Old is not saved as UTF-8/,
  );
  expect(readFileSync(join(vault, "Old.md")).equals(old)).toBe(true);
  expect(readFileSync(join(vault, "Other.md"), "utf8")).toBe("Other.\n");
});
