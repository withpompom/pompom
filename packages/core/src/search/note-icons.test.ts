import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { NoteLookup } from "../athand/notes.ts";
import { listFolder, viewFolder } from "../files/tree.ts";
import { Hidden, OwnerSource } from "../graph/owner.ts";
import { ensureMap } from "../graph/service.ts";
import { ownerInput } from "../graph/source.ts";
import { GraphStore } from "../graph/store.ts";
import { aroundView, everythingView, mapView, topicsView } from "../graph/view.ts";
import { Vault } from "../vault/vault.ts";
import { filterNotes, search } from "./search.ts";
import { SearchIndex } from "./store.ts";

const clean: (() => void)[] = [];
afterEach(() => {
  for (const f of clean.splice(0).reverse()) f();
});
function fixture(emoji = true) {
  const dir = mkdtempSync(join(tmpdir(), "pompom-note-icons-"));
  const root = join(dir, "vault");
  mkdirSync(root);
  clean.push(() => rmSync(dir, { recursive: true, force: true }));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put("Launch.md", "---\nicon: 🚀\n---\nLaunch words.");
  put("Heart.md", "---\nicon: ❤\n---\nHeart words.");
  put("Other.md", "Other words.");
  const vault = new Vault(root);
  const index = new SearchIndex(vault, join(dir, "cache"), { emoji });
  clean.push(() => index.close());
  expect(index.sync().failed).toEqual([]);
  return { dir, vault, index, put };
}

test("icons follow their note rows through search, Files, folder views, Graph input and At hand lookup", () => {
  const { vault, index } = fixture();
  expect(search(index, "Launch")[0]).toMatchObject({ title: "Launch", icon: "🚀" });
  expect(
    listFolder(index, vault, "full", Date.now(), { folder: "", sort: "name", limit: 20 }).rows,
  ).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Launch", icon: "🚀" })]));
  expect(viewFolder(index, vault, "full", { path: "", limit: 20 })?.notes).toEqual(
    expect.arrayContaining([expect.objectContaining({ title: "Launch", icon: "🚀" })]),
  );
  expect(ownerInput(index).input.nodes).toEqual(
    expect.arrayContaining([expect.objectContaining({ title: "Launch", icon: "🚀" })]),
  );
  expect(new NoteLookup(index.db).find("Launch.md")).toMatchObject({ title: "Launch", icon: "🚀" });
});

test("icon names and characters find the note, including a heart without a selector", () => {
  const { index } = fixture();
  for (const q of ["🚀", "rocket", "火箭", "火", '"rocket"']) {
    expect(search(index, q).map((n) => n.path)).toContain("Launch.md");
    expect(filterNotes(index, q, { limit: 20 }).paths).toContain("Launch.md");
  }
  expect(search(index, "❤️").map((n) => n.path)).toContain("Heart.md");
  expect(filterNotes(index, '"red heart"', { limit: 20 }).paths).toContain("Heart.md");
  expect(search(index, "火箭")[0]?.passage.text).not.toContain("emo");
});

test("changing or clearing one icon touches one note and removes the old search names", () => {
  const { index, put } = fixture();
  const other = index.db.prepare("select * from notes where path = 'Other.md'").get();
  put("Launch.md", "---\nicon: 🐧\n---\nLaunch words.");
  expect(index.sync().changed).toBe(1);
  expect(search(index, "rocket")).toEqual([]);
  expect(search(index, "penguin")[0]).toMatchObject({ path: "Launch.md", icon: "🐧" });
  put("Launch.md", "Launch words. Cleared.");
  index.sync();
  expect(search(index, "penguin")).toEqual([]);
  expect(index.db.prepare("select icon from notes where path = 'Launch.md'").get()).toEqual({
    icon: null,
  });
  expect(index.db.prepare("select * from notes where path = 'Other.md'").get()).toEqual(other);
});

test("icons are stored while the piece is off, but its names are indexed only after switching on", () => {
  const { dir, vault, index } = fixture(false);
  expect(index.db.prepare("select icon from notes where path = 'Launch.md'").get()).toEqual({
    icon: "🚀",
  });
  expect(search(index, "rocket")).toEqual([]);
  const on = new SearchIndex(vault, join(dir, "cache"), { emoji: true });
  clean.push(() => on.close());
  on.sync();
  expect(search(on, "rocket")[0]).toMatchObject({ path: "Launch.md", icon: "🚀" });
  expect(search(on, "❤️")[0]).toMatchObject({ path: "Heart.md", icon: "❤" });
});

test("the Graph reads an icon with its title through all existing views", () => {
  const { index } = fixture();
  const store = new GraphStore(index.cacheDir);
  clean.push(() => store.close());
  ensureMap({ index, store });
  const source = new OwnerSource(store, index, new Hidden(index, store), []);
  expect(source.info(["Launch.md"]).get("Launch.md")).toMatchObject({
    title: "Launch",
    icon: "🚀",
  });
  expect(everythingView(source, () => undefined)?.notes).toEqual(
    expect.arrayContaining([expect.objectContaining({ path: "Launch.md", icon: "🚀" })]),
  );
  const topic = source.placeOf("Launch.md")?.topic;
  expect(topic).toBeDefined();
  expect(mapView(source, { topic }).shown?.notes).toEqual(
    expect.arrayContaining([expect.objectContaining({ path: "Launch.md", icon: "🚀" })]),
  );
  expect(topicsView(source).topics.flatMap((t) => t.key_notes)).toEqual(
    expect.arrayContaining([expect.objectContaining({ path: "Launch.md", icon: "🚀" })]),
  );
  expect(aroundView(source, "Launch.md", 1).note).toMatchObject({ title: "Launch", icon: "🚀" });
});

test("daily search and a folder's own note carry their icons", () => {
  const { index, vault, put } = fixture();
  put("Daily/2026-11-12.md", "---\nicon: ☕\n---\nToday.");
  put("Projects/index.md", "---\nicon: 📁\n---\nProjects.");
  index.sync();
  expect(search(index, "2026-11-12")[0]).toMatchObject({ path: "Daily/2026-11-12.md", icon: "☕" });
  expect(viewFolder(index, vault, "full", { path: "Projects", limit: 20 })?.note).toMatchObject({
    title: "index",
    icon: "📁",
  });
});
