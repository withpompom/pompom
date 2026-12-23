// Pictures and PDFs an opened file shows, as the server streams them (markdown-reader-plan, Reading).
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeGrant } from "./grants.ts";
import type { OwnPlaces } from "./places.ts";
import { openOpenedFile } from "./serve.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT = "0123456789abcdef";
let dir: string;
let own: OwnPlaces;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-serve-")));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  mkdirSync(join(dir, "project", "docs"), { recursive: true });
  writeFileSync(join(dir, "project", "docs", "shot.png"), "png bytes");
  writeFileSync(join(dir, "project", "docs", "Guide.md"), "# Guide\n");
  writeFileSync(join(dir, "secret.png"), "not yours");
  symlinkSync(join(dir, "secret.png"), join(dir, "project", "docs", "out.png"));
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

describe("serving an opened folder's pictures", () => {
  it("serves a picture inside the grant, and nothing else", () => {
    const g = makeGrant(VAULT, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    const got = openOpenedFile(VAULT, own, g.id, "docs/shot.png");
    if (!got.ok) throw new Error(`refused ${got.status}`);
    expect(got).toMatchObject({ size: 9, ext: ".png" });
    expect(readFileSync(got.fd, "utf8")).toBe("png bytes");
    closeSync(got.fd);
    // Markdown is the page's to read as text, not to stream; a link out is never opened.
    expect(openOpenedFile(VAULT, own, g.id, "docs/Guide.md")).toEqual({ ok: false, status: 403 });
    expect(openOpenedFile(VAULT, own, g.id, "docs/out.png")).toEqual({ ok: false, status: 403 });
    expect(openOpenedFile(VAULT, own, g.id, "../secret.png")).toEqual({ ok: false, status: 403 });
    expect(openOpenedFile(VAULT, own, g.id, "docs/none.png")).toEqual({ ok: false, status: 404 });
    expect(openOpenedFile(VAULT, own, "zzzzzzzzzzzz", "docs/shot.png")).toEqual({
      ok: false,
      status: 404,
    });
    expect(openOpenedFile(VAULT, own, "bad id", "docs/shot.png")).toEqual({
      ok: false,
      status: 400,
    });
  });

  it("a file grant shows no pictures beside it; a grant that now holds the vault serves nothing", () => {
    const f = makeGrant(VAULT, {
      kind: "file",
      path: join(dir, "project", "docs", "Guide.md"),
      by: "cli",
    }).grant;
    expect(openOpenedFile(VAULT, own, f.id, "shot.png")).toEqual({ ok: false, status: 404 });
    const g = makeGrant(VAULT, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    expect(
      openOpenedFile(VAULT, { ...own, vault: join(dir, "project", "docs") }, g.id, "docs/shot.png"),
    ).toEqual({ ok: false, status: 403 });
  });
});
