// The names an opened folder's wikilinks resolve among: kept a few seconds, for a bounded number of
// folders, and dropped when a grant closes (Codex review 2, finding 5).
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeGrant } from "./grants.ts";
import type { OwnPlaces } from "./places.ts";
import { forgetOpenedNames, openedNamesKept, renderOpened } from "./render.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT = "0123456789abcdef";
let dir: string;
let own: OwnPlaces;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-render-")));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  own = {
    home: realpathSync.native(userInfo().homedir),
    vault: join(dir, "vault"),
    cache: join(dir, "cache"),
    machine: join(dir, "machine"),
    backups: join(dir, "Pompom Backups"),
    drop: join(dir, "drop"),
  };
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

describe("an opened folder's names for wikilinks", () => {
  it("keeps at most sixteen folders' names, and forgets a closed grant's", () => {
    const guard = { own, terminal: false };
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const folder = join(dir, `project-${i}`);
      mkdirSync(folder);
      writeFileSync(join(folder, "Other.md"), "# Other\n");
      const g = makeGrant(VAULT, { kind: "folder", path: folder, by: "cli" }).grant;
      ids.push(g.id);
      const r = renderOpened(g, "A.md", "# A\n\nSee [[Other]].\n", guard, { now: 1_000 });
      expect(r.html).toContain(`#/opened/${g.id}/Other.md`);
    }
    expect(openedNamesKept()).toBe(16);
    for (const id of ids) forgetOpenedNames(id);
    expect(openedNamesKept()).toBe(0);
  });
});

describe("links and pictures leading outside what was opened (step 3, part 3)", () => {
  const outs = (html: string) =>
    [...html.matchAll(/<span class="[^"]*\boutside\b[^"]*"[^>]*data-out="([^"]*)"/g)].map(
      (m) => m[1],
    );

  it("a folder's link to Markdown outside it offers the panel there, from the folder's place", () => {
    const folder = join(dir, "project");
    mkdirSync(join(folder, "docs"), { recursive: true });
    const g = makeGrant(VAULT, { kind: "folder", path: folder, by: "cli" }).grant;
    const r = renderOpened(
      g,
      "docs/Guide.md",
      "# Guide\n\n[Up](../../Other.md), [abs](/tmp/x.md), [code](../../a.ts), ![pic](../../p.png)\n",
      { own, terminal: false },
    );
    // From the folder's place, not the file's: the server resolves it against the grant.
    expect(outs(r.html)).toEqual(["../Other.md", "/tmp/x.md"]);
    expect(r.links?.filter((l) => l.kind === "outside").map((l) => l.out)).toEqual([
      "../Other.md",
      "/tmp/x.md",
    ]);
    // Code and a picture outside a folder stay as they are.
    expect(r.html).toContain('class="link blocked" title="outside what you opened"');
    expect(r.html).not.toContain("Show pictures from this folder");
  });

  it("a file opened alone: its pictures offer their folder, its links the files they name", () => {
    mkdirSync(join(dir, "solo"));
    writeFileSync(join(dir, "solo", "README.md"), "# Solo\n");
    const g = makeGrant(VAULT, {
      kind: "file",
      path: join(dir, "solo", "README.md"),
      by: "cli",
    }).grant;
    const r = renderOpened(
      g,
      "README.md",
      "# Solo\n\n![A chart](chart.png) ![[photo.jpg]] [Guide](Guide.md) [[Other]] [[photo.png]] ![Encoded](pic%2Epng) [[sheet.numbers]] [[Release.v1]]\n",
      { own, terminal: false },
      { codeAndPictures: true },
    );
    // A wikilink to a file of another kind stays as it is; a picture's address is read decoded.
    expect(outs(r.html)).toEqual(["", "", "Guide.md", "Other.md", "", "Release.v1.md"]);
    expect(r.html.match(/Show pictures from this folder/g)).toHaveLength(3);
    expect(r.html).toContain('role="button"');
    expect(r.links?.filter((l) => l.kind === "outside")).toHaveLength(6);
  });

  it("a file's own HTML cannot make a panel's button", () => {
    const folder = join(dir, "html");
    mkdirSync(folder);
    const g = makeGrant(VAULT, { kind: "folder", path: folder, by: "cli" }).grant;
    const r = renderOpened(
      g,
      "A.md",
      '# A\n\n<span class="outside" data-out="/etc/passwd" role="button">x</span>\n',
      { own, terminal: false },
    );
    expect(r.html).not.toContain("data-out");
  });
});
