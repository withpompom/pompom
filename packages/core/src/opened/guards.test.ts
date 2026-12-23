// Codex's review of d-embed-cap, two findings left for after it (28 November 2026): an opened file's name swapped for a FIFO never holds the open, and a cloud file not
// downloaded yet is never read for an embed, since either would hold the server.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const cloud = vi.hoisted(() => ({
  state: new Map<string, "away" | "unknown">(),
  during: undefined as ((real: string) => void) | undefined,
}));
vi.mock("./volumes.ts", async (original) => {
  const v = await original<typeof import("./volumes.ts")>();
  return {
    ...v,
    cloudState: (...a: Parameters<typeof v.cloudState>) => {
      cloud.during?.(a[0]);
      return cloud.state.get(a[0]) ?? v.cloudState(...a);
    },
  };
});

const { makeGrant } = await import("./grants.ts");
const { renderOpened } = await import("./render.ts");

const VAULT = "0123456789abcdef";
let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-guards-")));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
});
afterEach(() => {
  cloud.state.clear();
  cloud.during = undefined;
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

describe("reads that would hold the server", () => {
  it.skipIf(process.platform === "win32")(
    "a FIFO in a file's place is refused at once, not waited on",
    () => {
      const fifo = join(dir, "Note.md");
      expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
      // In a child of its own: an open that blocks would hold this test's thread for good.
      const reach = fileURLToPath(new URL("./reach.ts", import.meta.url));
      const code = `import(${JSON.stringify(reach)}).then((m) => { try { m.readReached(${JSON.stringify(fifo)}); console.log("read"); } catch (e) { console.log(e.constructor.name); } });`;
      const run = spawnSync(
        process.execPath,
        ["--conditions=source", "--import", "tsx", "-e", code],
        {
          encoding: "utf8",
          timeout: 15_000,
        },
      );
      expect(run.signal).toBeNull();
      expect(run.stdout.trim(), run.stderr).toBe("ReachMoved");
    },
    30_000,
  );

  it("an embed of a cloud file not downloaded, or not known, is a link to it; one beside it is read", () => {
    const folder = join(dir, "project");
    mkdirSync(folder);
    writeFileSync(join(folder, "Local.md"), "local words here\n");
    writeFileSync(join(folder, "Cloud.md"), "cloud words here\n");
    writeFileSync(join(folder, "Unsure.md"), "unsure words here\n");
    writeFileSync(join(folder, "Big.md"), Buffer.alloc(2 * 1024 * 1024 + 1, 0x62));
    cloud.state.set(join(folder, "Cloud.md"), "away");
    cloud.state.set(join(folder, "Unsure.md"), "unknown");
    const g = makeGrant(VAULT, { kind: "folder", path: folder, by: "cli" }).grant;
    const own = {
      home: realpathSync.native(userInfo().homedir),
      vault: join(dir, "vault"),
      cache: join(dir, "cache"),
      machine: join(dir, "machine"),
      backups: join(dir, "Pompom Backups"),
      drop: join(dir, "drop"),
    };
    const r = renderOpened(
      g,
      "A.md",
      "# A\n\n![[Local]]\n\n![[Cloud]]\n\n![[Unsure]]\n\n![[Big]]\n",
      {
        own,
        terminal: false,
      },
    );
    expect(r.html).toContain("local words here");
    expect(r.html).not.toContain("cloud words here");
    expect(r.html).not.toContain("unsure words here");
    expect(r.html).not.toContain("Missing");
    expect(r.html).toMatch(
      new RegExp(
        `href="#/opened/${g.id}/Cloud.md"[^>]*>[^<]*</a> is not downloaded yet, so it is shown as a link.`,
      ),
    );
    expect(r.html).toMatch(
      new RegExp(
        `href="#/opened/${g.id}/Unsure.md"[^>]*>[^<]*</a> could not be checked, so it is shown as a link.`,
      ),
    );
    expect(r.html).toMatch(
      new RegExp(
        `href="#/opened/${g.id}/Big.md"[^>]*>[^<]*</a> is over 2 MB, so it is shown as a link.`,
      ),
    );
  });

  it("an embed whose name is swapped while its cloud state is looked at is a link, not read", () => {
    const folder = join(dir, "project");
    mkdirSync(folder);
    const name = join(folder, "Swapped.md");
    writeFileSync(name, "first file's words\n");
    // The flags are read by name: another file put at the name in that moment must not vouch for
    // the one already opened.
    cloud.during = (real) => {
      if (real !== name) return;
      renameSync(name, join(folder, "Aside.txt"));
      writeFileSync(name, "second file's words\n");
    };
    const g = makeGrant(VAULT, { kind: "folder", path: folder, by: "cli" }).grant;
    const own = {
      home: realpathSync.native(userInfo().homedir),
      vault: join(dir, "vault"),
      cache: join(dir, "cache"),
      machine: join(dir, "machine"),
      backups: join(dir, "Pompom Backups"),
      drop: join(dir, "drop"),
    };
    const r = renderOpened(g, "A.md", "# A\n\n![[Swapped]]\n", { own, terminal: false });
    expect(r.html).not.toContain("first file's words");
    expect(r.html).toContain("could not be checked, so it is shown as a link.");
  });
});
