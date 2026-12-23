// The Dock app's window titles on the server's side (docs/dock-step3-plan.md, 3.3), with a channel
// stood in for: what is sent for each `title-for`, what a change sends again, and the revisions.
import type { WindowChannel } from "@pompom/core";
import { describe, expect, test } from "vitest";
import { MOST_TITLED, WindowTitles } from "./window-titles.ts";

interface Sent {
  window: number;
  title: string;
  revision: number;
}

/** A channel as far as the titles use it: requests recorded and answered by `answer`. */
function channel(answer: (s: Sent) => Promise<void> = async () => {}) {
  const sent: Sent[] = [];
  let close: (why: string) => void = () => {};
  const closed = new Promise<string>((r) => {
    close = r;
  });
  const c = {
    closed,
    request: async (op: string, fields: Sent) => {
      expect(op).toBe("title");
      sent.push(fields);
      await answer(fields);
      return {};
    },
  };
  return { c: c as unknown as WindowChannel, sent, close: (why = "closed") => close(why) };
}

const PRIVATE = new Set<string>();
const judge = (path: string) =>
  path.endsWith(".md") && !path.startsWith("Private/") && !PRIVATE.has(path)
    ? (path.split("/").pop() ?? "").replace(/\.md$/, "")
    : "Pompom";

describe("window titles", () => {
  test("each note a page names is answered with the title core allows, under rising revisions", () => {
    const t = new WindowTitles({ judge, log: () => {} });
    const { c, sent } = channel();
    t.attach(c);
    t.asked({ window: 1, path: "Plans/Garden.md" });
    t.asked({ window: 2, path: "Private/Letters.md" });
    t.asked({ window: 3, path: "" });
    expect(sent).toEqual([
      { window: 1, title: "Garden", revision: 1 },
      { window: 2, title: "Pompom", revision: 2 },
      { window: 3, title: "Pompom", revision: 3 },
    ]);
  });

  test("anything not in order is never answered", () => {
    const t = new WindowTitles({ judge, log: () => {} });
    const { c, sent } = channel();
    t.asked({ window: 1, path: "Plans/Garden.md" });
    t.attach(c);
    for (const bad of [
      { window: 0, path: "A.md" },
      { window: 1.5, path: "A.md" },
      { window: 1, path: 7 },
      { window: 1, path: "A.md", title: "Mine" },
      { window: 1, path: "a".repeat(1025) },
    ])
      t.asked(bad as Record<string, unknown>);
    expect(sent).toEqual([]);
  });

  test("a change sends again only the titles that differ, and waits for each acknowledgement", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const t = new WindowTitles({ judge, log: () => {} });
    const { c, sent } = channel(async (s) => {
      if (s.revision > 2) await held;
    });
    t.attach(c);
    t.asked({ window: 1, path: "Plans/Garden.md" });
    t.asked({ window: 2, path: "Plans/Beans.md" });
    PRIVATE.add("Plans/Garden.md");
    let finished = false;
    const done = t.recheck().then(() => {
      finished = true;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.slice(2)).toEqual([{ window: 1, title: "Pompom", revision: 3 }]);
    // Not finished before the copy says it shows "Pompom".
    expect(finished).toBe(false);
    release();
    await done;
    expect(finished).toBe(true);
    // Nothing differs now: nothing is sent.
    await t.recheck();
    expect(sent).toHaveLength(3);
    PRIVATE.delete("Plans/Garden.md");
    await t.recheck();
    expect(sent.at(-1)).toEqual({ window: 1, title: "Garden", revision: 4 });
  });

  test("with no acknowledgement in time the change goes on, and the title is sent again at the next change", async () => {
    const lines: string[] = [];
    const t = new WindowTitles({ judge, log: (l) => lines.push(l), ackMs: 50 });
    const { c, sent } = channel(() => new Promise(() => {}));
    // A channel that never answers: its request times out as a real one does.
    const timing = {
      closed: c.closed,
      request: (op: string, f: Sent, o: { timeoutMs: number }) =>
        Promise.race([
          (c as unknown as { request: (op: string, f: Sent) => Promise<unknown> }).request(op, f),
          new Promise((_, no) => setTimeout(() => no(new Error("timed out")), o.timeoutMs)),
        ]),
    } as unknown as WindowChannel;
    t.attach(timing);
    t.asked({ window: 1, path: "Plans/Turning.md" });
    PRIVATE.add("Plans/Turning.md");
    const start = Date.now();
    await t.recheck();
    expect(Date.now() - start).toBeLessThan(1_000);
    expect(lines.join()).toContain("did not acknowledge");
    // Kept, not forgotten (Claude review of 3.3, finding 3): the next change sends "Pompom" again,
    // though the title did not change, since the copy never acknowledged it.
    const before = sent.length;
    await t.recheck();
    expect(sent.slice(before)).toEqual([
      { window: 1, title: "Pompom", revision: sent[before]?.revision },
    ]);
    PRIVATE.delete("Plans/Turning.md");
  });

  test("an acknowledged title is not sent again; a hidden window is still judged", async () => {
    const t = new WindowTitles({ judge, log: () => {} });
    const { c, sent } = channel();
    t.attach(c);
    t.asked({ window: 1, path: "Plans/Hidden.md" });
    await new Promise((r) => setTimeout(r, 0));
    await t.recheck();
    expect(sent).toHaveLength(1);
    // The last window hides with its page (finding 2): told as closed, but hidden, so still judged.
    t.closed({ window: 1, slot: 0, hidden: true });
    PRIVATE.add("Plans/Hidden.md");
    await t.recheck();
    expect(sent.slice(1)).toEqual([{ window: 1, title: "Pompom", revision: 2 }]);
    PRIVATE.delete("Plans/Hidden.md");
  });

  test("a window closed is sent nothing more; a channel closed forgets every title", async () => {
    const t = new WindowTitles({ judge, log: () => {} });
    const first = channel();
    t.attach(first.c);
    t.asked({ window: 1, path: "Plans/A.md" });
    t.asked({ window: 2, path: "Plans/B.md" });
    t.closed({ window: 1, slot: 0 });
    PRIVATE.add("Plans/A.md");
    PRIVATE.add("Plans/B.md");
    await t.recheck();
    expect(first.sent.slice(2).map((s) => s.window)).toEqual([2]);
    first.close();
    await new Promise((r) => setTimeout(r, 0));
    PRIVATE.delete("Plans/B.md");
    await t.recheck();
    expect(first.sent).toHaveLength(3);
    // A new copy names its notes again and is answered afresh.
    const next = channel();
    t.attach(next.c);
    t.asked({ window: 2, path: "Plans/B.md" });
    expect(next.sent).toEqual([{ window: 2, title: "B", revision: 4 }]);
    PRIVATE.delete("Plans/A.md");
  });

  // Codex xhigh, finding 1: a title only sent is not yet shown. The copy shows A; its page names B,
  // whose answer has not reached it; A becomes Private: the change must not finish while A may
  // still be shown.
  test("a title sent but not acknowledged is not counted as shown: the one before it is still judged", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const t = new WindowTitles({ judge, log: () => {} });
    const { c, sent } = channel(async (s) => {
      if (s.revision > 1) await held;
    });
    t.attach(c);
    t.asked({ window: 1, path: "Plans/Shown.md" });
    await new Promise((r) => setTimeout(r, 0));
    t.asked({ window: 1, path: "Plans/Next.md" });
    PRIVATE.add("Plans/Shown.md");
    let finished = false;
    const done = t.recheck().then(() => {
      finished = true;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.slice(2)).toEqual([{ window: 1, title: "Next", revision: 3 }]);
    expect(finished).toBe(false);
    release();
    await done;
    // Acknowledged: nothing older can be showing, so nothing more is sent.
    await t.recheck();
    expect(sent).toHaveLength(3);
    PRIVATE.delete("Plans/Shown.md");
  });

  // Codex xhigh, finding 2: a "Pompom" not acknowledged is sent again on a timer, with no change.
  test("a title not acknowledged is sent again on its own while the copy stays attached", async () => {
    let answering = false;
    const t = new WindowTitles({ judge, log: () => {}, ackMs: 20, retryMs: 30 });
    const { c, sent } = channel();
    const timing = {
      closed: c.closed,
      request: (op: string, f: Sent, o: { timeoutMs: number }) => {
        const asked = (c as unknown as { request: (op: string, f: Sent) => Promise<unknown> })
          .request;
        return answering
          ? asked(op, f)
          : Promise.race([
              asked(op, f).then(() => new Promise(() => {})),
              new Promise((_, no) => setTimeout(() => no(new Error("timed out")), o.timeoutMs)),
            ]);
      },
    } as unknown as WindowChannel;
    t.attach(timing);
    answering = true;
    t.asked({ window: 1, path: "Plans/Stalled.md" });
    await new Promise((r) => setTimeout(r, 0));
    answering = false;
    PRIVATE.add("Plans/Stalled.md");
    await t.recheck();
    const after = sent.length;
    await new Promise((r) => setTimeout(r, 80));
    expect(sent.length).toBeGreaterThan(after);
    expect(sent.at(-1)?.title).toBe("Pompom");
    // Once the copy answers, the retries stop.
    answering = true;
    await new Promise((r) => setTimeout(r, 200));
    const settled = sent.length;
    await new Promise((r) => setTimeout(r, 200));
    expect(sent.length).toBe(settled);
    PRIVATE.delete("Plans/Stalled.md");
  });

  // Codex xhigh, finding 2: a window forgotten past MOST_TITLED is kept until its "Pompom" is
  // acknowledged, so its old title is still judged meanwhile.
  test('a window forgotten past MOST_TITLED stays judged until its "Pompom" is acknowledged', async () => {
    let failPompom = true;
    const t = new WindowTitles({ judge, log: () => {}, ackMs: 20, retryMs: 60_000 });
    const { c, sent } = channel();
    const timing = {
      closed: c.closed,
      request: (op: string, f: Sent) => {
        const asked = (c as unknown as { request: (op: string, f: Sent) => Promise<unknown> })
          .request;
        return failPompom && f.title === "Pompom"
          ? asked(op, f).then(() => Promise.reject(new Error("timed out")))
          : asked(op, f);
      },
    } as unknown as WindowChannel;
    t.attach(timing);
    for (let w = 1; w <= MOST_TITLED + 1; w++) t.asked({ window: w, path: `Plans/M${w}.md` });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.filter((s) => s.window === 1).map((s) => s.title)).toEqual(["M1", "Pompom"]);
    failPompom = false;
    await t.recheck();
    expect(sent.filter((s) => s.window === 1).map((s) => s.title)).toEqual([
      "M1",
      "Pompom",
      "Pompom",
    ]);
    // Acknowledged now: forgotten for good, so a later change sends it nothing.
    PRIVATE.add("Plans/M1.md");
    await t.recheck();
    expect(sent.filter((s) => s.window === 1)).toHaveLength(3);
    PRIVATE.delete("Plans/M1.md");
  });

  test("at most MOST_TITLED windows are remembered, the oldest forgotten first", async () => {
    const t = new WindowTitles({ judge, log: () => {} });
    const { c, sent } = channel();
    t.attach(c);
    for (let w = 1; w <= MOST_TITLED + 5; w++) t.asked({ window: w, path: `Plans/N${w}.md` });
    // Once the copy acknowledged the forgotten windows' "Pompom" (before it, they are still judged).
    await new Promise((r) => setTimeout(r, 0));
    for (let w = 1; w <= MOST_TITLED + 5; w++) PRIVATE.add(`Plans/N${w}.md`);
    const before = sent.length;
    await t.recheck();
    const again = sent.slice(before).map((s) => s.window);
    expect(again).toHaveLength(MOST_TITLED);
    expect(again).not.toContain(1);
    expect(again).toContain(MOST_TITLED + 5);
    // Each window forgotten was sent "Pompom" as it went, never left with its note's title.
    for (let w = 1; w <= 5; w++)
      expect(sent.some((s) => s.window === w && s.title === "Pompom")).toBe(true);
    for (let w = 1; w <= MOST_TITLED + 5; w++) PRIVATE.delete(`Plans/N${w}.md`);
  });
});

// A click in a window's note text (docs/dock-step3-plan.md, 3.2, option b): `open-link-ok` only
// for the note that window last named, only when it links to the address, and never otherwise.
describe("links asked", () => {
  const LINKS: Record<string, string[]> = { "Plans/Garden.md": ["https://example.com/garden"] };
  const holds = (path: string, url: string) => LINKS[path]?.includes(url) ?? false;
  function recorder() {
    const sent: [string, unknown][] = [];
    const c = {
      closed: new Promise<string>(() => {}),
      request: async (op: string, fields: unknown) => {
        sent.push([op, fields]);
        return {};
      },
    };
    return { c: c as unknown as WindowChannel, oked: () => sent.filter(([op]) => op !== "title") };
  }

  test("cleared only for a link in the note the window names now", () => {
    const t = new WindowTitles({ judge, log: () => {} });
    const { c, oked } = recorder();
    t.attach(c);
    t.asked({ window: 1, path: "Plans/Garden.md" });
    t.asked({ window: 2, path: "Plans/Other.md" });
    t.linkAsked({ window: 1, url: "https://example.com/garden", ask: 1 }, holds);
    t.linkAsked({ window: 1, url: "https://example.com/elsewhere", ask: 1 }, holds);
    t.linkAsked({ window: 2, url: "https://example.com/garden", ask: 1 }, holds);
    t.linkAsked({ window: 3, url: "https://example.com/garden", ask: 1 }, holds);
    t.linkAsked({ window: 1, url: "https://example.com/garden", ask: 1, extra: 1 }, holds);
    t.linkAsked({ window: 1, url: "https://example.com/garden", ask: 1 }, () => {
      throw new Error("gone");
    });
    expect(oked()).toEqual([
      ["open-link-ok", { window: 1, url: "https://example.com/garden", ask: 1 }],
    ]);
    // The window moved to another note: its old note's links no longer count.
    t.asked({ window: 1, path: "Plans/Other.md" });
    t.linkAsked({ window: 1, url: "https://example.com/garden", ask: 1 }, holds);
    expect(oked()).toHaveLength(1);
  });

  test("nothing before a copy attached, and nothing after its channel closed", async () => {
    const t = new WindowTitles({ judge, log: () => {} });
    t.linkAsked({ window: 1, url: "https://example.com/garden", ask: 1 }, holds);
    let close: (why: string) => void = () => {};
    const sent: string[] = [];
    const c = {
      closed: new Promise<string>((r) => {
        close = r;
      }),
      request: async (op: string) => {
        sent.push(op);
        return {};
      },
    } as unknown as WindowChannel;
    t.attach(c);
    t.asked({ window: 1, path: "Plans/Garden.md" });
    close("closed");
    await new Promise((r) => setTimeout(r, 0));
    t.linkAsked({ window: 1, url: "https://example.com/garden", ask: 1 }, holds);
    expect(sent.filter((op) => op === "open-link-ok")).toEqual([]);
  });
});
