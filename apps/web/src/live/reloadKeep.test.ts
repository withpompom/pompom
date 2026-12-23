// What an update reload keeps (docs/update-reload-plan.md): the open note's editor for the route it
// was on and Back's list, private notes included (2 November 2026), read once and deleted at the
// start; the open note alone when the rest does not fit.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Kept } from "./kept.ts";

class Store {
  items = new Map<string, string>();
  full = false;
  getItem(k: string) {
    return this.items.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.full) throw new DOMException("full", "QuotaExceededError");
    this.items.set(k, v);
  }
  removeItem(k: string) {
    this.items.delete(k);
  }
}
let store: Store;

const kept = (text: string, priv = false): Kept => ({
  json: { doc: text, selection: { ranges: [{ anchor: 1, head: 1 }], main: 0 } },
  text,
  hash: `h-${text}`,
  writing: true,
  place: { from: 0, to: 4, line: 0, offset: 12 },
  private: priv,
});

/** A fresh page: its modules loaded anew, as after a reload. */
async function page() {
  vi.resetModules();
  const k = await import("./kept.ts");
  const r = await import("./reloadKeep.ts");
  return { ...k, ...r };
}

beforeEach(() => {
  store = new Store();
  vi.stubGlobal("sessionStorage", store);
});

describe("an update reload's record", () => {
  it("brings the open note back on its route and Back's list for the rest, read once", async () => {
    const before = await page();
    before.keepState("Earlier.md", kept("earlier"), before.now());
    expect(
      before.writeReload([{ path: "Open.md", route: "#/note/Open.md", kept: kept("open") }]),
    ).toBe(true);
    const after = await page();
    after.takeReloadRecord("#/note/Open.md");
    // Read and deleted at the start, whether or not an editor takes it.
    expect(store.items.size).toBe(0);
    expect(after.cameFromReload()).toBe(true);
    expect(after.takeReloaded("Open.md", "#/note/Open.md")?.text).toBe("open");
    // Taken once.
    expect(after.takeReloaded("Open.md", "#/note/Open.md")).toBeUndefined();
    // Back's list came over: Back to the earlier note brings its editor back.
    expect(after.takeKept("Earlier.md")?.text).toBe("earlier");
  });

  it("an open entry the first editor does not take goes to Back's list, not to a later visit", async () => {
    const before = await page();
    before.writeReload([{ path: "Daily/2026-11-02.md", route: "#/today", kept: kept("day") }]);
    const after = await page();
    after.takeReloadRecord("#/today");
    // The day turned over: Today opens another note.
    expect(after.takeReloaded("Daily/2026-11-03.md", "#/today")).toBeUndefined();
    expect(after.takeReloaded("Daily/2026-11-02.md", "#/today")).toBeUndefined();
    expect(after.takeKept("Daily/2026-11-02.md")?.text).toBe("day");
  });

  it("come back to another place before the first drawing: the open note is on Back's list, for Forward", async () => {
    const before = await page();
    before.writeReload([{ path: "Open.md", route: "#/note/Open.md", kept: kept("open") }]);
    const after = await page();
    after.takeReloadRecord("#/note/Open.md");
    after.openToBack();
    expect(after.takeReloaded("Open.md", "#/note/Open.md")).toBeUndefined();
    expect(after.takeKept("Open.md")?.text).toBe("open");
    after.openToBack();
    expect(after.takeKept("Open.md")).toBeUndefined();
  });

  it("on another route, the open note goes to Back's list instead", async () => {
    const before = await page();
    before.writeReload([{ path: "Open.md", route: "#/note/Open.md", kept: kept("open") }]);
    const after = await page();
    after.takeReloadRecord("#/today");
    expect(after.takeReloaded("Open.md", "#/today")).toBeUndefined();
    expect(after.takeKept("Open.md")?.text).toBe("open");
  });

  it("carries a private note too, its privacy kept with it (2 November 2026)", async () => {
    const before = await page();
    before.keepState("Secret.md", kept("secret words", true), before.now());
    before.writeReload([{ path: "Also.md", route: "#/note/Also.md", kept: kept("more", true) }]);
    const after = await page();
    after.takeReloadRecord("#/note/Also.md");
    expect(after.takeReloaded("Also.md", "#/note/Also.md")?.private).toBe(true);
    expect(after.takeKept("Secret.md")?.private).toBe(true);
  });

  it("when Back's list does not fit, the open note alone", async () => {
    const before = await page();
    before.keepState("Big.md", kept("x".repeat(1000)), before.now());
    const set = store.setItem.bind(store);
    store.setItem = (k: string, v: string) => {
      if (v.length > 800) throw new DOMException("full", "QuotaExceededError");
      set(k, v);
    };
    expect(before.writeReload([{ path: "Open.md", route: "#/o", kept: kept("open") }])).toBe(true);
    const after = await page();
    after.takeReloadRecord("#/o");
    expect(after.takeReloaded("Open.md", "#/o")?.text).toBe("open");
    expect(after.takeKept("Big.md")).toBeUndefined();
  });

  it("leaves Back's oldest notes out first when the record does not fit", async () => {
    const before = await page();
    before.keepState("Old.md", kept("o".repeat(600)), before.now());
    before.keepState("Recent.md", kept("recent"), before.now());
    const set = store.setItem.bind(store);
    store.setItem = (k: string, v: string) => {
      if (v.length > 900) throw new DOMException("full", "QuotaExceededError");
      set(k, v);
    };
    expect(before.writeReload([{ path: "Open.md", route: "#/o", kept: kept("open") }])).toBe(true);
    const after = await page();
    after.takeReloadRecord("#/o");
    expect(after.takeKept("Old.md")).toBeUndefined();
    expect(after.takeKept("Recent.md")?.text).toBe("recent");
  });

  it("carries a selection and place onto a file changed meanwhile, with nothing to resume", async () => {
    const r = await page();
    const was = "# Title\n\nFirst words here.\n";
    const now = "# Title\n\nA new paragraph.\n\nFirst words here.\n";
    const k: Kept = {
      ...kept(was),
      json: { doc: was, selection: { ranges: [{ anchor: 20, head: 15 }], main: 0 } },
      place: { from: 9, to: 26, line: 0, offset: 4 },
    };
    const moved = r.carriedOnto(k, now);
    const shift = now.length - was.length;
    expect(moved.json).toEqual({
      selection: { ranges: [{ anchor: 20 + shift, head: 15 + shift }], main: 0 },
    });
    // The place's start was where the paragraph went in: it stays at the change's start.
    expect(moved.place).toMatchObject({ from: 9, to: 26 + shift });
    // Its text and hash stay the old ones: the undo history is never laid over the new text.
    expect(moved.text).toBe(was);
    // Offsets inside a changed stretch go to its start; past the end of a shorter text, its end.
    expect(r.mapOffset("abcXYZdef", "abcQdef", 4)).toBe(3);
    expect(r.mapOffset("abcdef", "abc", 6)).toBe(3);
  });

  it("drops anything of the wrong shape, and a storage that is full says so", async () => {
    store.setItem(
      "pompom.reload",
      JSON.stringify({
        v: 1,
        entries: [
          { path: "A.md", route: "#/a", kept: { ...kept("a"), text: 3 } },
          { path: "B.md", route: "#/a", kept: { ...kept("b"), place: { from: "x" } } },
          null,
        ],
      }),
    );
    let r = await page();
    r.takeReloadRecord("#/a");
    expect(r.cameFromReload()).toBe(false);
    store.setItem("pompom.reload", "null");
    r = await page();
    expect(() => r.takeReloadRecord("#/a")).not.toThrow();
    store.setItem("pompom.reload", "{not json");
    r = await page();
    r.takeReloadRecord("#/a");
    expect(store.items.size).toBe(0);
    store.full = true;
    r = await page();
    expect(r.writeReload([{ path: "A.md", route: "#/a", kept: kept("a") }])).toBe(false);
    expect(store.items.size).toBe(0);
  });
});

describe("a page left by navigation (docs/stale-page-plan.md, 11; Codex recheck)", () => {
  /** The page's pagehide, as the browser fires it on leaving. */
  const leave = (r: { keepOnLeave: (m: () => object, w: () => boolean) => void }) => {
    let hide: ((e: { persisted: boolean }) => void) | undefined;
    vi.stubGlobal("window", {
      addEventListener: (kind: string, f: (e: { persisted: boolean }) => void) => {
        if (kind === "pagehide") hide = f;
      },
    });
    r.keepOnLeave(
      () => ({}),
      () => true,
    );
    // No window again, so the next page's modules do not take the record by themselves.
    vi.stubGlobal("window", undefined);
    return () => hide?.({ persisted: false });
  };
  const comeBack = (how: "back_forward" | "navigate") =>
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: how }] });

  it("the editor open as the page is left comes over, and a page come back to by Back takes it as Back keeps it", async () => {
    const before = await page();
    const hide = leave(before);
    const openedAt = before.now();
    before.keepOpenOnLeave("e1", () => ({
      openedAt,
      entry: { path: "Second.md", route: "#/note/Second.md", kept: kept("second") },
    }));
    hide();
    comeBack("back_forward");
    const after = await page();
    after.takeReloadRecord("#/note/Second.md");
    // Not the reload's own entry (the editor come back to reads Back's list), but Back's.
    expect(after.takeReloaded("Second.md", "#/note/Second.md")).toBeUndefined();
    expect(after.takeKept("Second.md")?.text).toBe("second");
  });

  it("an open editor whose note was renamed, moved or binned since it opened leaves nothing, as closing it would", async () => {
    const before = await page();
    const hide = leave(before);
    const openedAt = before.now();
    before.keepOpenOnLeave("e1", () => ({
      openedAt,
      entry: { path: "A.md", route: "#/note/A.md", kept: kept("a") },
    }));
    before.forgetKept("A.md");
    hide();
    expect(store.items.size).toBe(0);
    // A folder above it forgotten: the same.
    const again = await page();
    const hide2 = leave(again);
    const at2 = again.now();
    again.keepOpenOnLeave("e1", () => ({
      openedAt: at2,
      entry: { path: "Folder/B.md", route: "#/note/Folder/B.md", kept: kept("b") },
    }));
    again.forgetUnder("Folder");
    hide2();
    expect(store.items.size).toBe(0);
  });
});
