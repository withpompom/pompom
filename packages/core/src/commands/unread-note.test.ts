// Opening a note the index has not read yet (docs/save-wait-step3-plan.md, Part D): during a whole
// check, above all a big vault's first build, Pompom's own screens open a note from its file.
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let root: string;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-unread-note-"));
  root = join(dir, "vault");
  mkdirSync(root);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = async (ctx: Context, name: string, input: Record<string, unknown>) => {
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no ${name} command`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, unknown> & {
    html: string;
    unread?: boolean;
    meta: { folder: string; modified: number; private: boolean };
    backlinks: unknown[];
    outgoing: unknown[];
  };
};

test("during a first build, a note not read yet opens from its file, and says so; a missing one is still no note", async () => {
  put("A/a.md", "# a\n\nFirst, see [[b]].\n");
  put("B/b.md", "# b\n\nThe words of b, not read yet.\n");
  put(".hidden/c.md", "# c\n");
  put("A/Zebra.md", "# Zebra\n\nThe namesake's words.\n");
  put("Zebra.md", "# Zebra\n\nThe top's own words.\n");
  put("Private/p.md", "# p\n\nSecret words.\n");
  put("Tagged/t.md", "---\ntags: [private]\n---\nSecret words.\n");
  let linked = false;
  try {
    symlinkSync(join(root, "B"), join(root, "Linked"), "dir");
    linked = true;
  } catch {}
  const index = new SearchIndex(new Vault(root), join(dir, "cache"));
  const sync = index.syncBegin();
  // One note a slice: after two, A/Zebra.md and A/a.md are read and the rest are not.
  expect(index.syncSlice(sync, 0)).toBe(true);
  expect(index.syncSlice(sync, 0)).toBe(true);
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), index });
  try {
    const known = await run(ctx, "render", { note: "A/a.md", target: "app" });
    expect(known.unread).toBeUndefined();

    const b = await run(ctx, "render", { note: "B/b.md", target: "app" });
    expect(b.unread).toBe(true);
    expect(b.html).toContain("The words of b, not read yet.");
    expect(b.meta.folder).toBe("B");
    expect(b.meta.modified).toBeGreaterThan(0);
    expect(b.meta.private).toBe(false);
    // Private by its folder or its tag, judged from the file as for any note.
    expect((await run(ctx, "render", { note: "Private/p.md", target: "app" })).meta.private).toBe(
      true,
    );
    const t = await run(ctx, "render", { note: "Tagged/t.md", target: "app" });
    expect(t.unread).toBe(true);
    expect(t.meta.private).toBe(true);
    // Its words first, as a page opening it asks.
    const quick = await run(ctx, "render", { note: "B/b.md", target: "app", parts: "text" });
    expect(quick.unread).toBe(true);
    // A path not read yet is opened, never a namesake the index has read (Codex review).
    const top = await run(ctx, "render", { note: "Zebra.md", target: "app" });
    expect(top.unread).toBe(true);
    expect(top.html).toContain("The top's own words.");
    // Renamed by case alone on a disk that ignores case: the same file, its row kept (recheck).
    if (process.platform !== "linux") {
      renameSync(join(root, "A/a.md"), join(root, "A/A.md"));
      const same = await run(ctx, "render", { note: "A/A.md", target: "app" });
      expect(same.unread).toBeUndefined();
      renameSync(join(root, "A/A.md"), join(root, "A/a.md"));
    }
    // Without its extension, as a page's address may give it.
    expect((await run(ctx, "render", { note: "B/b", target: "app" })).unread).toBe(true);
    const links = await run(ctx, "links", { note: "B/b.md", mentions: false });
    expect(links.outgoing).toEqual([]);
    expect(links.backlinks).toEqual([]);

    // Not there, hidden, or not in that spelling: still no note.
    await expect(run(ctx, "render", { note: "B/gone.md", target: "app" })).rejects.toThrow(
      /No note called/,
    );
    await expect(run(ctx, "render", { note: ".hidden/c.md", target: "app" })).rejects.toThrow(
      /No note called/,
    );
    await expect(run(ctx, "render", { note: "b/B.md", target: "app" })).rejects.toThrow(
      /No note called/,
    );
    await expect(run(ctx, "render", { note: "B//b.md", target: "app" })).rejects.toThrow(
      /No note called/,
    );
    if (linked)
      await expect(run(ctx, "render", { note: "Linked/b.md", target: "app" })).rejects.toThrow(
        /No note called/,
      );

    // Once the build has read it, it is an ordinary note again.
    while (index.syncSlice(sync, 0)) {}
    index.syncEnd(sync);
    expect((await run(ctx, "render", { note: "B/b.md", target: "app" })).unread).toBeUndefined();
    // A note added after a complete build (nothing failed to index), before the watcher's next
    // read, is no note yet: the index has read the whole vault, so nothing is on its way.
    put("B/new.md", "# new\n");
    await expect(run(ctx, "render", { note: "B/new.md", target: "app" })).rejects.toThrow(
      /No note called/,
    );
  } finally {
    ctx.close();
    index.close();
  }
});
