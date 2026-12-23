import type { Dirent } from "node:fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { expectations, SAMPLE_VAULT } from "../../test/sample.ts";
import { PathError } from "./paths.ts";
import { entryKind, Vault, vaultRootOf } from "./vault.ts";

const vault = new Vault(SAMPLE_VAULT);

test("lists every note and leaves out what is not part of the vault", () => {
  const notes = vault.notes().map((f) => f.path);
  expect(notes.sort()).toEqual(Object.keys(expectations.notes).sort());
  for (const p of expectations.excluded) expect(vault.files().map((f) => f.path)).not.toContain(p);
});

test("reads notes with Chinese names", () => {
  expect(vault.read("茶.md")).toContain("乌龙茶");
  expect(vault.readBytes("Attachments/流程图.png").length).toBeGreaterThan(0);
});

describe("the path policy", () => {
  const escapes = [
    "../README.md",
    "../../package.json",
    "Hostile/../../../README.md",
    "/etc/hosts",
    "Attachments/outside-link.md",
    "a\0b.md",
  ];
  for (const p of escapes) {
    test(`refuses ${JSON.stringify(p)}`, () => {
      expect(() => vault.resolve(p)).toThrow(PathError);
      expect(() => vault.read(p)).toThrow(PathError);
    });
  }
  test("file names are taken literally, never decoded", () => {
    // `%2e%2e` is a folder called `%2e%2e`, which does not exist: it cannot climb out.
    expect(() => vault.read("%2e%2e/%2e%2e/README.md")).toThrow(/ENOENT/);
    expect(() => vault.read("World%20models.md")).toThrow(/ENOENT/);
    expect(vault.read("World models.md")).toContain("learned simulator");
  });
  test("hidden files are refused even when asked for directly", () => {
    for (const p of [".git/HEAD", ".obsidian/app.json", ".pompom/index.db", "Projects/.secret.md"])
      expect(() => vault.resolve(p)).toThrow(PathError);
  });
  test("a backslash or a climb through a folder is refused", () => {
    expect(() => vault.resolve("Projects\\..\\..\\x")).toThrow(PathError);
    expect(() => vault.resolve("Projects/../../x")).toThrow(PathError);
  });
});

describe("Windows' own ways with folders", () => {
  const entry = (name: string, kind: "link" | "folder" | "file") =>
    ({
      name,
      isSymbolicLink: () => kind === "link",
      isDirectory: () => kind === "folder",
      isFile: () => kind === "file",
    }) as unknown as Dirent;
  const stat = (kind: "link" | "folder" | "file") => ({
    isSymbolicLink: () => kind === "link",
    isDirectory: () => kind === "folder",
    isFile: () => kind === "file",
  });

  test("an entry Node lists as a link is looked at again on Windows: OneDrive's files on demand are notes", () => {
    // A OneDrive file kept on demand: a reparse point listed as a link, which lstat says is a file.
    const onDemand = entry("Note.md", "link");
    expect(entryKind("C:\\v", onDemand, { windows: true, lstat: () => stat("file") })).toBe("file");
    expect(
      entryKind("C:\\v", entry("Folder", "link"), { windows: true, lstat: () => stat("folder") }),
    ).toBe("folder");
    // A real link or junction stays a link, and so does one that cannot be looked at.
    expect(
      entryKind("C:\\v", entry("l", "link"), { windows: true, lstat: () => stat("link") }),
    ).toBe("link");
    expect(
      entryKind("C:\\v", entry("l", "link"), {
        windows: true,
        lstat: () => {
          throw new Error("gone");
        },
      }),
    ).toBe("link");
    // Elsewhere a link is a link, never looked into.
    expect(entryKind("/v", onDemand, { windows: false, lstat: () => stat("file") })).toBe("link");
    expect(entryKind("/v", entry("a.md", "file"))).toBe("file");
  });

  test("a vault's real path falls back to Node's own where Windows' cannot be had (a virtual drive)", () => {
    const refused = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    const plain = (p: string) => `plain:${p}`;
    expect(vaultRootOf("g:\\notes", { windows: true, native: (p) => p.toUpperCase(), plain })).toBe(
      "G:\\NOTES",
    );
    for (const code of ["EISDIR", "EPERM", "EINVAL"])
      expect(vaultRootOf("g:\\notes", { windows: true, native: refused(code), plain })).toBe(
        "plain:g:\\notes",
      );
    expect(() =>
      vaultRootOf("g:\\x", { windows: true, native: refused("ENOENT"), plain }),
    ).toThrow();
    expect(vaultRootOf("/v", { windows: false, native: refused("EISDIR"), plain })).toBe(
      "plain:/v",
    );
  });
});

describe("opening a file", () => {
  test.skipIf(process.platform === "win32")(
    "never waits on a pipe put where a file was (audit, Codex)",
    async () => {
      const { mkdtempSync, rmSync } = await import("node:fs");
      const { execFileSync } = await import("node:child_process");
      const { join } = await import("node:path");
      const { tmpdir } = await import("node:os");
      const root = mkdtempSync(join(tmpdir(), "pompom-fifo-"));
      try {
        execFileSync("mkfifo", [join(root, "pipe.png")]);
        const start = Date.now();
        expect(() => new Vault(root).open("pipe.png")).toThrow();
        expect(Date.now() - start).toBeLessThan(2000);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

// On Windows the path policy itself needs the disk's long names (paths.ts, sameLongName), so a disk
// that cannot give them refuses the path before its spelling is asked: nothing to walk as told.
test.skipIf(process.platform === "win32")(
  "walks a folder as told where the disk cannot give its own spelling (a virtual drive, Codex)",
  () => {
    const root = mkdtempSync(join(tmpdir(), "pompom-spelt-"));
    mkdirSync(join(root, "Notes"));
    writeFileSync(join(root, "Notes", "a.md"), "words");
    const v = new Vault(root);
    const native = vi.spyOn(realpathSync, "native").mockImplementation(() => {
      throw Object.assign(new Error("not supported"), { code: "EISDIR" });
    });
    try {
      expect(v.scan("Notes").files.map((f) => f.path)).toEqual(["Notes/a.md"]);
      expect(v.statAsSpelt("Notes/a.md")?.path).toBe("Notes/a.md");
    } finally {
      native.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
