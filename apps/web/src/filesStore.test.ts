import { describe, expect, test, vi } from "vitest";
import { call } from "./api.ts";
import { ROOT } from "./filesModel.ts";
import { FilesStore } from "./filesStore.ts";

vi.mock("./api.ts", () => ({
  call: vi.fn(),
  CommandFailed: class extends Error {},
}));

const note = (path: string) => ({
  kind: "note" as const,
  path,
  title: path.replace(/\.md$/, ""),
  fileName: path,
  aliases: [],
  modified: 0,
  openTasks: 0,
  changedToday: false,
  agentMade: false,
  pinned: false,
  embeds: [],
});
const listing = (paths: string[]) => ({
  folder: ROOT,
  rows: paths.map(note),
  noteCount: paths.length,
  otherFiles: { count: 0, groups: [], summary: "" },
  own: [],
});

describe("the Files panel's store", () => {
  test("a folder read again twice keeps the later read, even when the earlier one answers last (two rows of a note moved and undone)", async () => {
    const answers: ((v: unknown) => void)[] = [];
    vi.mocked(call).mockImplementation(async (name: string) => {
      if (name === "pins") return { pins: [] };
      if (answers.length === 0 && !started) return listing(["Before.md"]);
      return new Promise((r) => answers.push(r));
    });
    let started = false;
    const store = new FilesStore();
    await store.start();
    started = true;
    // Two reads of the top of the vault on their way: the first from before an Undo, the second after.
    const first = store.refresh([ROOT]);
    const second = store.refresh([ROOT]);
    await vi.waitFor(() => expect(answers.length).toBe(2));
    (answers[1] as (v: unknown) => void)(listing(["After.md"]));
    await second;
    (answers[0] as (v: unknown) => void)(listing(["Before.md"]));
    await first;
    const rows = store
      .get()
      .listings.get(ROOT)
      ?.rows.map((r) => r.path);
    expect(rows).toEqual(["After.md"]);
  });

  test("revealing a note past its folder's first page reads on until its row is there (Linux, 24 November 2026)", async () => {
    const pages: Record<string, ReturnType<typeof listing> & { next?: string }> = {
      first: { ...listing(["A.md", "B.md"]), next: "B.md" },
      "B.md": { ...listing(["C.md", "D.md"]), next: "D.md" },
      "D.md": listing(["E.md"]),
    };
    vi.mocked(call).mockImplementation(async (name: string, input: unknown) => {
      if (name === "pins") return { pins: [] };
      const after = (input as { after?: string }).after;
      return pages[after ?? "first"];
    });
    const store = new FilesStore();
    await store.start();
    store.reveal("C.md");
    await vi.waitFor(() =>
      expect(
        store
          .get()
          .listings.get(ROOT)
          ?.rows.map((r) => r.path),
      ).toContain("C.md"),
    );
    // Only as far as the note: the last page is left for scrolling.
    expect(
      store
        .get()
        .listings.get(ROOT)
        ?.rows.map((r) => r.path),
    ).not.toContain("E.md");
  });

  test("revealing a note in a folder whose own row is past its parent's first page reads on at every level (Claude review)", async () => {
    const folder = (path: string) => ({
      kind: "folder" as const,
      path,
      name: path,
      notes: 2,
      openTasks: 0,
      lastChange: null,
      changedToday: false,
      madeByPompom: false,
      locked: false,
      folded: false,
    });
    const pages: Record<string, unknown> = {
      [`${ROOT}|`]: { ...listing(["A.md", "B.md"]), next: "B.md" },
      [`${ROOT}|B.md`]: { ...listing([]), rows: [folder("Big")] },
      "Big|": { ...listing(["Big/a.md"]), folder: "Big", next: "Big/a.md" },
      "Big|Big/a.md": { ...listing(["Big/x.md"]), folder: "Big" },
    };
    vi.mocked(call).mockImplementation(async (name: string, input: unknown) => {
      if (name === "pins") return { pins: [] };
      const i = input as { folder: string; after?: string };
      return pages[`${i.folder}|${i.after ?? ""}`] ?? listing([]);
    });
    const store = new FilesStore();
    await store.start();
    store.reveal("Big/x.md");
    const paths = (f: string) =>
      store
        .get()
        .listings.get(f)
        ?.rows.map((r) => r.path);
    await vi.waitFor(() => expect(paths(ROOT)).toContain("Big"));
    await vi.waitFor(() => expect(paths("Big")).toContain("Big/x.md"));
  });

  test("a later reveal stops an earlier one's paging, and a Unicode form apart still finds the row (Claude review)", async () => {
    const asked: string[] = [];
    vi.mocked(call).mockImplementation(async (name: string, input: unknown) => {
      if (name === "pins") return { pins: [] };
      const after = (input as { after?: string }).after ?? "";
      asked.push(after);
      // A folder that never ends: each page names the next.
      const n = after ? Number(after.replace(/\D/g, "")) + 1 : 0;
      // The note, its name in the decomposed form, on the second page.
      const rows = n === 1 ? ["Cafe\u0301.md"] : [`p${n}.md`];
      return { ...listing(rows), next: `p${n}.md` };
    });
    const store = new FilesStore();
    await store.start();
    // Written in the composed form: found on the second page all the same, and no further.
    store.reveal("Caf\u00e9.md");
    await vi.waitFor(() => expect(asked.length).toBe(2));
    await new Promise((r) => setTimeout(r, 100));
    expect(asked.length).toBe(2);
    // A reveal of a note that is not there pages on, until another reveal stops it.
    store.reveal("Gone.md");
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(4));
    store.reveal("p0.md");
    await new Promise((r) => setTimeout(r, 50));
    const stopped = asked.length;
    await new Promise((r) => setTimeout(r, 150));
    expect(asked.length).toBe(stopped);
  });

  test("a page read on for the old order is dropped when the folder is read anew meanwhile (Claude review)", async () => {
    const held: ((v: unknown) => void)[] = [];
    vi.mocked(call).mockImplementation(async (name: string, input: unknown) => {
      if (name === "pins") return { pins: [] };
      const i = input as { after?: string; sort?: string };
      if (i.after) return new Promise((r) => held.push(r));
      return i.sort === "recent"
        ? { ...listing(["New.md", "Old.md"]), next: "Old.md" }
        : { ...listing(["A.md"]), next: "A.md" };
    });
    const store = new FilesStore();
    await store.start();
    const paths = () =>
      store
        .get()
        .listings.get(ROOT)
        ?.rows.map((r) => r.path);
    const more = store.more(ROOT);
    await vi.waitFor(() => expect(held.length).toBe(1));
    // The order changes: the folder is read anew, and answers first.
    store.setSort("recent");
    await vi.waitFor(() => expect(paths()).toEqual(["New.md", "Old.md"]));
    (held[0] as (v: unknown) => void)({ ...listing(["B.md"]), next: undefined });
    await more;
    expect(paths()).toEqual(["New.md", "Old.md"]);
    expect(store.get().listings.get(ROOT)?.next).toBe("Old.md");
  });

  test("a change made while a page is being read on is read after it, not lost (Claude review)", async () => {
    const held: ((v: unknown) => void)[] = [];
    let reads = 0;
    vi.mocked(call).mockImplementation(async (name: string, input: unknown) => {
      if (name === "pins") return { pins: [] };
      const i = input as { after?: string };
      if (i.after) return new Promise((r) => held.push(r));
      reads++;
      return { ...listing(["A.md"]), next: "A.md" };
    });
    const store = new FilesStore();
    await store.start();
    const more = store.more(ROOT);
    await vi.waitFor(() => expect(held.length).toBe(1));
    store.changed(["Changed.md"]);
    // The batched read comes while the page is still out.
    await new Promise((r) => setTimeout(r, 900));
    const before = reads;
    (held[0] as (v: unknown) => void)({ ...listing(["B.md"]) });
    await more;
    await vi.waitFor(() => expect(reads).toBeGreaterThan(before), { timeout: 3000 });
  });
});
