// The Dock menu's list on the server's side (docs/dock-steps4-6-plan.md, 5.1, 5.3, 5.4), with a
// channel stood in for: what is pushed and when, the wait for the copy's answer, and choices
// resolved against the list sent.
import { type DockPlace, MENU_LIST_FIELDS, type WindowChannel } from "@pompom/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DockMenu, MENU_ACK_MS, MENU_GAP_MS, MENU_RETRY_MS } from "./dock-menu.ts";

interface Pushed {
  list: number;
  items: { id: string; kind: string; title: string }[];
}

/** A channel as far as the menu uses it: requests recorded, answered or not by `answer`. */
function channel(answer: (p: Pushed) => "ok" | "never" = () => "ok") {
  const sent: Pushed[] = [];
  let close: (why: string) => void = () => {};
  const closed = new Promise<string>((r) => {
    close = r;
  });
  const c = {
    closed,
    request: (op: string, fields: Pushed, o: { timeoutMs?: number }) => {
      expect(op).toBe("menu-list");
      // Every list sent is one the frame's own check takes.
      expect(MENU_LIST_FIELDS.safeParse(fields).success).toBe(true);
      sent.push(fields);
      if (answer(fields) === "ok") return Promise.resolve({});
      return new Promise((_, reject) =>
        setTimeout(() => reject(new Error("timed out")), o.timeoutMs ?? 0),
      );
    },
  };
  return { c: c as unknown as WindowChannel, sent, close: (why = "closed") => close(why) };
}

let places: DockPlace[];
const logs: string[] = [];
const menu = () => new DockMenu({ places: () => places, log: (l) => logs.push(l) });
const shown = (p: Pushed | undefined) => p?.items.map((i) => `${i.kind}:${i.title}`);
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  places = [
    { kind: "note", target: "Plans/Garden.md", title: "Garden" },
    { kind: "outside", target: "grant0000001", title: "Reading list" },
  ];
  logs.length = 0;
});
afterEach(() => vi.useRealTimers());

describe("the Dock menu's list", () => {
  test("pushed on attach: New note and Today first, then the places, under ids made for it", async () => {
    const m = menu();
    const { c, sent } = channel();
    m.attach(c, 1);
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.list).toBe(1);
    expect(shown(sent[0])).toEqual([
      "new-note:New note",
      "today:Today",
      "note:Garden",
      "outside:Reading list",
    ]);
    // Never a path or a grant's id: the copy is given ids of the list's own.
    expect(JSON.stringify(sent[0])).not.toContain("Plans/");
    expect(JSON.stringify(sent[0])).not.toContain("grant0000001");
    expect(new Set(sent[0]?.items.map((i) => i.id)).size).toBe(4);
  });

  test("places that cannot be read leave New note and Today", async () => {
    const m = new DockMenu({
      places: () => {
        throw new Error("index closed");
      },
      log: (l) => logs.push(l),
    });
    const { c, sent } = channel();
    m.attach(c, 1);
    await flush();
    expect(shown(sent[0])).toEqual(["new-note:New note", "today:Today"]);
    expect(logs.join("\n")).toMatch(/could not be read/);
  });

  test("an ordinary change is pushed at most once a second, and not at all when nothing moved", async () => {
    const m = menu();
    const { c, sent } = channel();
    m.attach(c, 1);
    await flush();
    m.changed();
    await vi.advanceTimersByTimeAsync(MENU_GAP_MS);
    // Nothing moved: nothing sent.
    expect(sent).toHaveLength(1);
    places = [{ kind: "note", target: "New.md", title: "New" }, ...places];
    m.changed();
    m.changed();
    m.changed();
    // A second past the last push: sent at once, three changes in one push.
    await flush();
    expect(sent).toHaveLength(2);
    // Another change just after a push waits out the second.
    places = [{ kind: "note", target: "Newer.md", title: "Newer" }, ...places];
    m.changed();
    await vi.advanceTimersByTimeAsync(MENU_GAP_MS - 1);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(3);
    expect(shown(sent[1])?.[2]).toBe("note:New");
    expect(shown(sent[2])?.[2]).toBe("note:Newer");
  });

  test("a recheck that takes a title away pushes at once and waits for the copy's answer", async () => {
    const m = menu();
    const { c, sent } = channel();
    m.attach(c, 1);
    await flush();
    places = places.slice(1);
    expect(await m.recheck()).toBe(true);
    expect(sent).toHaveLength(2);
    expect(shown(sent[1])).toEqual(["new-note:New note", "today:Today", "outside:Reading list"]);
    expect(m.pending).toBe(false);
  });

  test("a changed title counts as taken away; a place only gained waits for the second's limit", async () => {
    const m = menu();
    const { c, sent } = channel();
    m.attach(c, 1);
    await flush();
    places = [{ ...(places[0] as DockPlace), title: "Garden 2" }, places[1] as DockPlace];
    await m.recheck();
    expect(sent).toHaveLength(2);
    places = [...places, { kind: "note", target: "More.md", title: "More" }];
    expect(await m.recheck()).toBe(true);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(MENU_GAP_MS);
    expect(sent).toHaveLength(3);
  });

  test("not answered in time: the change goes on, the menu's part stays pending and is sent again, the channel kept", async () => {
    const m = menu();
    let answering = true;
    const { c, sent } = channel(() => (answering ? "ok" : "never"));
    m.attach(c, 1);
    await flush();
    answering = false;
    places = [];
    const told = m.recheck();
    await vi.advanceTimersByTimeAsync(MENU_ACK_MS);
    expect(await told).toBe(false);
    expect(m.pending).toBe(true);
    expect(logs.join("\n")).toMatch(/did not acknowledge the Dock menu/);
    // Sent again while it does not answer.
    await vi.advanceTimersByTimeAsync(MENU_RETRY_MS + MENU_ACK_MS);
    expect(sent.length).toBe(3);
    answering = true;
    await vi.advanceTimersByTimeAsync(MENU_RETRY_MS);
    expect(m.pending).toBe(false);
    const count = sent.length;
    await vi.advanceTimersByTimeAsync(MENU_RETRY_MS * 3);
    expect(sent.length).toBe(count);
    expect(shown(sent.at(-1))).toEqual(["new-note:New note", "today:Today"]);
  });

  test("Forget or the switch turned off (every place gone) is pushed at once, never held by the second's limit", async () => {
    const m = menu();
    const { c, sent } = channel();
    m.attach(c, 1);
    await flush();
    places = [];
    expect(await m.recheck()).toBe(true);
    expect(sent).toHaveLength(2);
    expect(shown(sent[1])).toEqual(["new-note:New note", "today:Today"]);
  });

  test("a choice is resolved against the latest list sent to that copy, and nothing else", async () => {
    const m = menu();
    const { c, sent } = channel();
    m.attach(c, 7);
    await flush();
    const first = sent[0] as Pushed;
    const garden = first.items.find((i) => i.title === "Garden");
    const today = first.items.find((i) => i.kind === "today");
    expect(m.chosen({ list: first.list, id: garden?.id }, 7)).toEqual({
      kind: "note",
      title: "Garden",
      target: "Plans/Garden.md",
    });
    expect(m.chosen({ list: first.list, id: today?.id }, 7)).toEqual({
      kind: "today",
      title: "Today",
    });
    // Another generation, an id not in the list, anything malformed: nothing.
    expect(m.chosen({ list: first.list, id: garden?.id }, 8)).toBeUndefined();
    expect(m.chosen({ list: first.list, id: "zzzzzzzzzz" }, 7)).toBeUndefined();
    expect(m.chosen({ list: first.list, id: "Plans/Garden.md" }, 7)).toBeUndefined();
    expect(m.chosen({ list: first.list, id: garden?.id, path: "x" }, 7)).toBeUndefined();
    // A list replaced: its ids are stale.
    places = [];
    await m.recheck();
    expect(m.chosen({ list: first.list, id: garden?.id }, 7)).toBeUndefined();
  });

  test("a held push that already took a title away, not yet answered, still makes a recheck wait (Claude's review)", async () => {
    const m = menu();
    let answering = true;
    const { c, sent } = channel(() => (answering ? "ok" : "never"));
    m.attach(c, 1);
    await flush();
    answering = false;
    // An open moves the list; the held push drops Garden and is not answered.
    places = [{ kind: "outside", target: "grant0000001", title: "Reading list" }];
    m.changed();
    await vi.advanceTimersByTimeAsync(MENU_GAP_MS);
    expect(shown(sent.at(-1))).toEqual([
      "new-note:New note",
      "today:Today",
      "outside:Reading list",
    ]);
    // The privacy change's recheck: Garden may still be on screen, so it is pushed and waited for.
    const told = m.recheck();
    await vi.advanceTimersByTimeAsync(MENU_ACK_MS);
    expect(await told).toBe(false);
    expect(m.pending).toBe(true);
  });

  test("every list sent since the last answered counts as on screen, not only the latest (Codex's review)", async () => {
    const m = menu();
    let answering = true;
    const { c, sent } = channel(() => (answering ? "ok" : "never"));
    places = [];
    m.attach(c, 1);
    await flush();
    answering = false;
    // B adds Garden and is not answered; C, held, drops it again before B times out.
    places = [{ kind: "note", target: "Plans/Garden.md", title: "Garden" }];
    m.changed();
    await vi.advanceTimersByTimeAsync(MENU_GAP_MS);
    places = [];
    m.changed();
    await vi.advanceTimersByTimeAsync(MENU_GAP_MS);
    expect(sent.map(shown).map((s) => s?.length)).toEqual([2, 3, 2]);
    // Garden made Private: B may still be on screen, so the recheck pushes and waits.
    places = [{ kind: "note", target: "Plans/Pond.md", title: "Pond" }];
    let settled = false;
    const told = m.recheck().then((v) => {
      settled = true;
      return v;
    });
    await flush();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(MENU_ACK_MS);
    expect(await told).toBe(false);
  });

  test("while the menu is pending, a recheck sends the new list and does not wait again (rule 15)", async () => {
    const m = menu();
    let answering = true;
    const { c, sent } = channel(() => (answering ? "ok" : "never"));
    m.attach(c, 1);
    await flush();
    answering = false;
    places = [];
    const first = m.recheck();
    await vi.advanceTimersByTimeAsync(MENU_ACK_MS);
    expect(await first).toBe(false);
    const before = sent.length;
    places = [{ kind: "note", target: "Plans/New.md", title: "New" }];
    let settled = false;
    const again = m.recheck().then((v) => {
      settled = true;
      return v;
    });
    await flush();
    expect(settled).toBe(true);
    expect(await again).toBe(false);
    expect(sent.length).toBe(before + 1);
    expect(shown(sent.at(-1))).toContain("note:New");
  });

  test("a place the copy would refuse is left out, never sent to have the whole list refused", async () => {
    const m = menu();
    const { c, sent } = channel();
    places = [
      { kind: "note", target: "A.md", title: "x".repeat(121) },
      { kind: "note", target: "B.md", title: "bell\u0007" },
      { kind: "note", target: "C.md", title: "字".repeat(120) },
    ];
    m.attach(c, 1);
    await flush();
    expect(shown(sent[0])).toEqual([
      "new-note:New note",
      "today:Today",
      `note:${"字".repeat(120)}`,
    ]);
  });

  test("an entry kept from one list to the next keeps its id, so a choice made just before a resend resolves", async () => {
    const m = menu();
    const { c, sent } = channel();
    m.attach(c, 1);
    await flush();
    const garden = (sent[0] as Pushed).items.find((i) => i.title === "Garden");
    places = [...places, { kind: "note", target: "Plans/Pond.md", title: "Pond" }];
    m.changed();
    await vi.advanceTimersByTimeAsync(MENU_GAP_MS);
    expect(sent).toHaveLength(2);
    expect((sent[1] as Pushed).items.find((i) => i.title === "Garden")?.id).toBe(garden?.id);
    expect(m.chosen({ list: 1, id: garden?.id }, 1)).toMatchObject({ target: "Plans/Garden.md" });
    // A list never sent is nothing.
    expect(m.chosen({ list: 3, id: garden?.id }, 1)).toBeUndefined();
  });

  test("its channel closed, nothing is sent and nothing is chosen", async () => {
    const m = menu();
    const { c, sent, close } = channel();
    m.attach(c, 1);
    await flush();
    const first = sent[0] as Pushed;
    close();
    await flush();
    places = [];
    m.changed();
    expect(await m.recheck()).toBe(true);
    await vi.advanceTimersByTimeAsync(MENU_GAP_MS * 2);
    expect(sent).toHaveLength(1);
    expect(m.chosen({ list: first.list, id: first.items[0]?.id }, 1)).toBeUndefined();
  });
});

describe("Capture the screen in the Dock menu (capture-step5-plan, C.2)", () => {
  test("after Today while Capture runs, chosen as itself; the places cut to fit the list", async () => {
    places = Array.from({ length: 8 }, (_, i) => ({
      kind: "note" as const,
      target: `N${i}.md`,
      title: `Note ${i}`,
    }));
    let running = true;
    const m = new DockMenu({ places: () => places, capture: () => running, log: () => {} });
    const { c, sent } = channel();
    m.attach(c, 1);
    await flush();
    const first = sent[0] as Pushed;
    expect(shown(first)?.slice(0, 3)).toEqual([
      "new-note:New note",
      "today:Today",
      "capture-screen:Capture the screen",
    ]);
    // Ten at most, as the copy takes: one place fewer.
    expect(first.items).toHaveLength(10);
    const capture = first.items.find((i) => i.kind === "capture-screen");
    expect(m.chosen({ list: first.list, id: capture?.id }, 1)).toEqual({
      kind: "capture-screen",
      title: "Capture the screen",
    });
    // Capture gone: the entry goes, and the eighth place comes back.
    running = false;
    await m.recheck();
    const last = sent.at(-1) as Pushed;
    expect(last.items.some((i) => i.kind === "capture-screen")).toBe(false);
    expect(last.items).toHaveLength(10);
  });
});
