import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mayReceive } from "./audience.ts";
import { grantStillStands, grantsDir, readGrant, setGrant, useScriptGrantsDir } from "./grants.ts";

const home = mkdtempSync(join(tmpdir(), "pompom-grants-"));
const saved = process.env.POMPOM_GRANTS_DIR;
beforeAll(() => {
  // Never this Mac's real grants: only the test runner may move them.
  process.env.POMPOM_GRANTS_DIR = home;
});
afterAll(() => {
  if (saved === undefined) delete process.env.POMPOM_GRANTS_DIR;
  else process.env.POMPOM_GRANTS_DIR = saved;
  rmSync(home, { recursive: true, force: true });
});

const VAULT = "abcdefghjkmnpqrs";

describe("grants to see Private notes", () => {
  it("start as none, and a grant and its revocation each raise the revision", () => {
    expect(readGrant(VAULT, "cli")).toEqual({ granted: false, revision: 0 });
    const g = setGrant(VAULT, "cli", true, 1);
    expect(g).toEqual({ granted: true, revision: 1, at: 1 });
    expect(readGrant(VAULT, "cli").granted).toBe(true);
    const r = setGrant(VAULT, "cli", false, 2);
    expect(r.revision).toBe(2);
    expect(readGrant(VAULT, "cli").granted).toBe(false);
  });

  it("go to a script's own folder when its code says so, as the screens set does, outside the test runner too (21 October 2026)", () => {
    const own = mkdtempSync(join(tmpdir(), "pompom-script-grants-"));
    const vitest = process.env.VITEST;
    const variable = process.env.POMPOM_GRANTS_DIR;
    try {
      // Outside the test runner the variable moves nothing; the script's own call does.
      delete process.env.VITEST;
      process.env.POMPOM_GRANTS_DIR = home;
      useScriptGrantsDir(own);
      expect(grantsDir()).toBe(realpathSync(own));
      setGrant(VAULT, "screens", true, 1);
      expect(readdirSync(own)).toContain(`${VAULT}.json`);
      // Set once for the process: the same folder again is fine, another is refused.
      useScriptGrantsDir(own);
      expect(() => useScriptGrantsDir(home)).toThrow(/another folder/);
      expect(grantsDir()).toBe(realpathSync(own));
    } finally {
      if (vitest !== undefined) process.env.VITEST = vitest;
      useScriptGrantsDir(undefined);
      if (variable === undefined) delete process.env.POMPOM_GRANTS_DIR;
      else process.env.POMPOM_GRANTS_DIR = variable;
      rmSync(own, { recursive: true, force: true });
    }
    expect(grantsDir()).toBe(realpathSync(home));
  });

  it("are moved by a script's code in one place only: the server, told so when a script starts it (review, 21 October 2026)", () => {
    const root = join(import.meta.dirname, "../../../..");
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        const rel = join(dir, e.name);
        if (e.isDirectory()) {
          if (!["node_modules", "dist"].includes(e.name)) walk(rel);
        } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
          if (readFileSync(join(root, rel), "utf8").includes("useScriptGrantsDir("))
            callers.push(rel);
      }
    };
    for (const dir of ["packages", "apps"]) walk(dir);
    expect(callers.sort()).toEqual([
      join("packages", "core", "src", "privacy", "grants.ts"),
      join("packages", "server", "src", "server.ts"),
    ]);
  });

  it("stay in one place whatever POMPOM_HOME says (Codex, 13B review, finding 11)", () => {
    const before = grantsDir();
    const was = process.env.POMPOM_HOME;
    process.env.POMPOM_HOME = mkdtempSync(join(tmpdir(), "pompom-other-home-"));
    try {
      expect(grantsDir()).toBe(before);
    } finally {
      if (was === undefined) delete process.env.POMPOM_HOME;
      else process.env.POMPOM_HOME = was;
    }
  });

  // These mode bits are POSIX permissions; Windows uses access lists.
  it.skipIf(process.platform === "win32")(
    "are kept owner-only, outside the vault and the cache",
    () => {
      const file = join(grantsDir(), `${VAULT}.json`);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(grantsDir()).mode & 0o777).toBe(0o700);
    },
  );

  it("a revocation and a new grant in between are noticed at send", () => {
    const at = setGrant(VAULT, "cli", true);
    expect(grantStillStands(VAULT, "cli", at)).toBe(true);
    setGrant(VAULT, "cli", false);
    setGrant(VAULT, "cli", true);
    expect(grantStillStands(VAULT, "cli", at)).toBe(false);
  });

  it("an unreadable or nonsensical file, or a bad vault id, means no grant", () => {
    setGrant(VAULT, "cli", true);
    writeFileSync(join(grantsDir(), `${VAULT}.json`), "{ not json");
    expect(readGrant(VAULT, "cli").granted).toBe(false);
    writeFileSync(
      join(grantsDir(), `${VAULT}.json`),
      JSON.stringify({ v: 1, clients: { cli: { granted: "yes" } } }),
    );
    expect(readGrant(VAULT, "cli").granted).toBe(false);
    expect(readGrant("../../etc", "cli").granted).toBe(false);
    expect(readGrant(undefined, "cli").granted).toBe(false);
    expect(() => setGrant("../x", "cli", true)).toThrow();
  });

  it("a stale write cannot undo a revocation: revisions only go up", () => {
    setGrant(VAULT, "cli", true);
    const revoked = setGrant(VAULT, "cli", false);
    const raw = JSON.parse(readFileSync(join(grantsDir(), `${VAULT}.json`), "utf8"));
    expect(raw.clients.cli.revision).toBe(revoked.revision);
    expect(setGrant(VAULT, "cli", true).revision).toBeGreaterThan(revoked.revision);
  });
});

describe("the audience table", () => {
  it("lets each audience have only what the Private rule allows", () => {
    expect(mayReceive({ kind: "browser" }, "private")).toBe(true);
    expect(mayReceive({ kind: "cli", granted: false }, "private")).toBe(false);
    expect(mayReceive({ kind: "cli", granted: false }, "unknown")).toBe(false);
    expect(mayReceive({ kind: "cli", granted: false }, "public")).toBe(true);
    expect(mayReceive({ kind: "cli", granted: true }, "private")).toBe(true);
    for (const kind of ["cloud-model", "notification", "reminders"] as const) {
      expect(mayReceive({ kind }, "private")).toBe(false);
      expect(mayReceive({ kind }, "unknown")).toBe(false);
      expect(mayReceive({ kind }, "public")).toBe(true);
    }
    expect(mayReceive({ kind: "local-model" }, "public")).toBe(false);
    expect(mayReceive({ kind: "log" }, "public")).toBe(false);
    expect(mayReceive({ kind: "backup", encrypted: false }, "public")).toBe(false);
    expect(mayReceive({ kind: "backup", encrypted: true }, "private")).toBe(true);
  });
});
