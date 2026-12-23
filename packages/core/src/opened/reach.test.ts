import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeGrant, grantById, listGrants, makeGrant, type OpenedGrant } from "./grants.ts";
import { behindMount, checkRel, reach, readReached } from "./reach.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT = "0123456789abcdef";
let dir: string;
let outside: string;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-opened-")));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  mkdirSync(join(dir, "docs", "guide"), { recursive: true });
  mkdirSync(join(dir, "docs", ".git"));
  mkdirSync(join(dir, "docs", "node_modules"));
  mkdirSync(join(dir, "elsewhere"));
  writeFileSync(join(dir, "docs", "README.md"), "# Read me\n");
  writeFileSync(join(dir, "docs", "guide", "Start.md"), "# Start\n");
  writeFileSync(join(dir, "docs", "guide", "shot.png"), "png");
  writeFileSync(join(dir, "docs", "config.json"), "{}");
  writeFileSync(join(dir, "docs", ".git", "HEAD.md"), "secret");
  writeFileSync(join(dir, "docs", "node_modules", "x.md"), "x");
  outside = join(dir, "elsewhere", "Secret.md");
  writeFileSync(outside, "# Not granted\n");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

const guard = {
  own: {
    home: "/Users/nobody",
    vault: "/Users/nobody/Pompom",
    cache: "/Users/nobody/cache",
    machine: "/Users/nobody/machine",
    backups: "/Users/nobody/Pompom Backups",
    drop: "/Users/nobody/drop",
  },
  terminal: false,
};
const folder = (): OpenedGrant =>
  makeGrant(VAULT, { kind: "folder", path: join(dir, "docs"), by: "cli" }).grant;

describe("what each grant reaches (markdown-reader-plan, Grants)", () => {
  it("keeps grants on this machine, reopens the same place, and closes them", () => {
    const a = makeGrant(VAULT, { kind: "folder", path: join(dir, "docs"), by: "cli" });
    expect(a.made).toBe(true);
    expect(a.grant.id).toMatch(/^[0-9a-hjkmnp-tv-z]{12}$/);
    const b = makeGrant(
      VAULT,
      { kind: "folder", path: join(dir, "docs"), by: "panel" },
      a.grant.at + 1,
    );
    expect(b.made).toBe(false);
    expect(b.grant.id).toBe(a.grant.id);
    expect(grantById(VAULT, a.grant.id)?.by).toBe("panel");
    expect(listGrants(VAULT)).toHaveLength(1);
    // Real paths are compared exactly (Codex): on a disk that tells case apart, DOCS is another
    // folder with its own grant (the caller gives the real path, so on the Mac it is "docs").
    const c = makeGrant(VAULT, { kind: "folder", path: join(dir, "DOCS"), by: "cli" });
    expect(c.made).toBe(true);
    expect(c.grant.id).not.toBe(a.grant.id);
    expect(closeGrant(VAULT, c.grant.id)).toBe(true);
    expect(closeGrant(VAULT, a.grant.id)).toBe(true);
    expect(closeGrant(VAULT, a.grant.id)).toBe(false);
    expect(grantById(VAULT, a.grant.id)).toBeUndefined();
  });

  it("drops a record Pompom did not write, never trusting it", () => {
    const g = folder();
    const file = join(dir, "grants", `${VAULT}.opened.json`);
    writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        revision: 9,
        grants: [g, { id: "zzzzzzzzzzzz", kind: "folder", path: "relative", by: "cli", at: 1 }],
      }),
    );
    expect(listGrants(VAULT).map((x) => x.id)).toEqual([g.id]);
    writeFileSync(file, "not json");
    expect(listGrants(VAULT)).toEqual([]);
  });

  it("reaches Markdown, and pictures and PDFs to read, inside a folder grant", () => {
    const g = folder();
    expect(reach(g, "README.md", "read", guard)).toMatchObject({
      ok: true,
      rel: "README.md",
      kind: "markdown",
    });
    expect(reach(g, "guide/Start.md", "write", guard)).toMatchObject({
      ok: true,
      kind: "markdown",
    });
    expect(reach(g, "guide/shot.png", "read", guard)).toMatchObject({ ok: true, kind: "picture" });
    expect(reach(g, "guide/shot.png", "write", guard)).toMatchObject({
      ok: false,
      code: "refused",
    });
    expect(reach(g, "config.json", "read", guard)).toMatchObject({ ok: false, code: "refused" });
    expect(reach(g, "Missing.md", "read", guard)).toEqual({ ok: false, code: "not_found" });
    expect(reach(g, "guide/New.md", "create", guard)).toMatchObject({
      ok: true,
      rel: "guide/New.md",
    });
    expect(reach(g, "README.md", "create", guard)).toMatchObject({ ok: false, code: "refused" });
  });

  it("never reaches hidden files, node_modules, `..` or absolute names", () => {
    const g = folder();
    for (const rel of [
      ".git/HEAD.md",
      "node_modules/x.md",
      "../elsewhere/Secret.md",
      "guide/../../elsewhere/Secret.md",
      outside,
      "guide//Start.md",
      "./README.md",
    ])
      expect(reach(g, rel, "read", guard), rel).toMatchObject({ ok: false, code: "refused" });
    expect(checkRel("a\\b.md")).toBeDefined();
    // node_modules in any case (Codex).
    expect(checkRel("lib/NODE_MODULES/x.md", "linux")).toBe("Pompom does not open node_modules.");
    expect(checkRel("Node_Modules/x.md", "win32")).toBe("Pompom does not open node_modules.");
  });

  it("does not read a link leading outside the grant, and reads one leading inside at its target", () => {
    const g = folder();
    symlinkSync(outside, join(dir, "docs", "Out.md"));
    symlinkSync(join(dir, "elsewhere"), join(dir, "docs", "linked"));
    symlinkSync(join(dir, "docs", "guide", "Start.md"), join(dir, "docs", "In.md"));
    expect(reach(g, "Out.md", "read", guard)).toEqual({
      ok: false,
      code: "outside",
      target: outside,
    });
    expect(reach(g, "linked/Secret.md", "read", guard)).toMatchObject({
      ok: false,
      code: "outside",
    });
    expect(reach(g, "linked/New.md", "create", guard)).toMatchObject({
      ok: false,
      code: "outside",
    });
    expect(reach(g, "In.md", "write", guard)).toMatchObject({ ok: true, rel: "guide/Start.md" });
  });

  it("refuses a link inside the grant leading into its hidden folder, or to another kind of file", () => {
    const g = folder();
    symlinkSync(join(dir, "docs", ".git", "HEAD.md"), join(dir, "docs", "Head.md"));
    symlinkSync(join(dir, "docs", "config.json"), join(dir, "docs", "Config.md"));
    expect(reach(g, "Head.md", "read", guard)).toMatchObject({ ok: false, code: "refused" });
    expect(reach(g, "Config.md", "read", guard)).toMatchObject({ ok: false, code: "refused" });
  });

  it("reaches nothing once the granted folder is swapped for a link elsewhere", () => {
    const g = folder();
    rmSync(join(dir, "docs"), { recursive: true });
    expect(reach(g, "README.md", "read", guard)).toEqual({ ok: false, code: "not_found" });
    symlinkSync(join(dir, "elsewhere"), join(dir, "docs"));
    expect(reach(g, "Secret.md", "read", guard)).toMatchObject({ ok: false, code: "outside" });
  });

  it("reaches only its own file in a file grant", () => {
    const g = makeGrant(VAULT, {
      kind: "file",
      path: join(dir, "docs", "README.md"),
      by: "cli",
    }).grant;
    expect(reach(g, "", "write", guard)).toMatchObject({ ok: true, rel: "README.md" });
    expect(reach(g, "guide/Start.md", "read", guard)).toMatchObject({ ok: false, code: "refused" });
    expect(reach(g, "", "create", guard)).toMatchObject({ ok: false, code: "refused" });
    rmSync(join(dir, "docs", "README.md"));
    symlinkSync(outside, join(dir, "docs", "README.md"));
    expect(reach(g, "", "read", guard)).toMatchObject({ ok: false, code: "outside" });
  });

  it("judges a forged or outgrown grant again: Pompom's own places and guarded places never reached", () => {
    // A grant whose folder came to hold the vault: the vault is not reached through it.
    const vaultInside = { ...guard, own: { ...guard.own, vault: join(dir, "docs", "guide") } };
    expect(reach(folder(), "guide/Start.md", "read", vaultInside)).toMatchObject({
      ok: false,
      code: "refused",
    });
    // The terminal reaches no guarded place through a grant, wherever the grant points (a Mac's
    // rule: off a Mac nothing is guarded, so the rules are a Mac's here on every runner).
    const home = {
      ...guard,
      own: { ...guard.own, home: dir },
      terminal: true,
      system: "darwin" as const,
    };
    mkdirSync(join(dir, "Documents"));
    writeFileSync(join(dir, "Documents", "x.md"), "x");
    const forged = makeGrant(VAULT, { kind: "folder", path: dir, by: "cli" }).grant;
    expect(reach(forged, "Documents/x.md", "read", home)).toMatchObject({
      ok: false,
      code: "refused",
    });
    expect(reach(forged, "Documents/x.md", "read", { ...home, terminal: false })).toMatchObject({
      ok: true,
    });
  });

  // Needs a disk that ignores case, as the Mac's does; on Linux the other case is simply another path.
  it.skipIf(process.platform !== "darwin")(
    "compares real paths exactly: a differently cased root is not the grant's",
    () => {
      const g = { ...folder(), path: join(dir, "DOCS") };
      // On the Mac's disk the name resolves to its real case, which differs from the record.
      expect(reach(g, "README.md", "read", guard)).toMatchObject({ ok: false, code: "outside" });
    },
  );
});

describe("no way out through a mount (markdown-reader-step4-plan, part 1)", () => {
  it("never reaches at or below a mount point inside the grant, a folder's or a file's", () => {
    const g = folder();
    const docs = join(dir, "docs");
    // A bind mount of a folder from elsewhere, and of one file, on the same disk.
    const mounts = () => ["/", join(docs, "guide"), join(docs, "README.md")];
    const at = { ...guard, mounts };
    expect(reach(g, "guide/Start.md", "read", at)).toMatchObject({ ok: false, code: "outside" });
    expect(reach(g, "guide/Start.md", "write", at)).toMatchObject({ ok: false, code: "outside" });
    expect(reach(g, "guide/New.md", "create", at)).toMatchObject({ ok: false, code: "outside" });
    expect(reach(g, "README.md", "read", at)).toMatchObject({ ok: false, code: "outside" });
    // A mount made after the grant counts at the next use: nothing is remembered from before.
    let later: string[] = ["/"];
    const now = { ...guard, mounts: () => later };
    expect(reach(g, "guide/Start.md", "read", now)).toMatchObject({ ok: true });
    later = ["/", join(docs, "guide")];
    expect(reach(g, "guide/Start.md", "read", now)).toMatchObject({ ok: false, code: "outside" });
  });

  it("reaches nothing below the root when no mount is known (the list unreadable)", () => {
    const g = folder();
    expect(reach(g, "README.md", "read", { ...guard, mounts: () => [] })).toMatchObject({
      ok: false,
      code: "refused",
    });
  });

  it("counts only mounts strictly inside the grant", () => {
    expect(behindMount("/g/a/b.md", "/g", ["/", "/g"])).toBe(false);
    expect(behindMount("/g/a/b.md", "/g", ["/g/a"])).toBe(true);
    expect(behindMount("/g/ab/c.md", "/g", ["/g/a"])).toBe(false);
    expect(behindMount("/g/a", "/g", ["/g/a"])).toBe(true);
  });
});

describe("a capped read (S7: an embed outside Markdown read capped at its limit + 1)", () => {
  it("reads at most limit + 1 bytes, so a file over the limit is told without reading it all", () => {
    const big = join(dir, "docs", "big.md");
    writeFileSync(big, Buffer.alloc(5000, 0x61));
    expect(readReached(big, 100).length).toBe(101);
    expect(readReached(big, 4999).length).toBe(5000);
    expect(readReached(big, 5000).length).toBe(5000);
    expect(readReached(big, 9000).length).toBe(5000);
    expect(readReached(big).length).toBe(5000);
    // Read across more than one part: the bytes come back in order.
    const mixed = Buffer.from(Array.from({ length: 200_000 }, (_, i) => 97 + (i % 26)));
    writeFileSync(big, mixed);
    expect(readReached(big, 150_000).equals(mixed.subarray(0, 150_001))).toBe(true);
    expect(readReached(big, 300_000).equals(mixed)).toBe(true);
    writeFileSync(big, "");
    expect(readReached(big, 10).length).toBe(0);
  });
});
