import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listFolder } from "./files.ts";

let root: string;
const put = (rel: string, text = "x\n") => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-list-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("an opened folder's files (markdown-reader-plan, Folders)", () => {
  it("lists Markdown only, never hidden files or node_modules, and respects each .gitignore", () => {
    put("README.md");
    put("docs/Guide.markdown");
    put("docs/notes.txt");
    put("docs/shot.png");
    put(".github/CONTRIBUTING.md");
    put("docs/.drafts/x.md");
    put("node_modules/pkg/README.md");
    // In any case (Codex): the disk may ignore case, and the refusal folds as reach's does.
    put("Lib/NODE_MODULES/pkg/README.md");
    put("build/out.md");
    put("docs/generated/api.md");
    put("docs/keep.md");
    put(".gitignore", "build/\n*.tmp.md\n");
    put("docs/.gitignore", "generated/\n");
    put("scratch.tmp.md");
    symlinkSync(join(root, "docs"), join(root, "linked"));
    expect(listFolder(root)).toEqual({
      files: ["README.md", "docs/Guide.markdown", "docs/keep.md"],
      capped: false,
      incomplete: false,
    });
  });

  it("leaves out every mount point below the grant, a folder's or a file's (step 4 plan, part 1)", () => {
    put("README.md");
    put("bound/Secret.md");
    put("docs/keep.md");
    put("docs/bound.md");
    const mounts = () => ["/", root, join(root, "bound"), join(root, "docs", "bound.md")];
    expect(listFolder(root, undefined, { mounts })).toEqual({
      files: ["README.md", "docs/keep.md"],
      capped: false,
      incomplete: false,
    });
  });

  it("lists nothing, and says it is incomplete, when no mount is known", () => {
    put("README.md");
    expect(listFolder(root, undefined, { mounts: () => [] })).toEqual({
      files: [],
      capped: false,
      incomplete: true,
    });
  });

  it("stops at the cap and says so", () => {
    for (let i = 0; i < 5; i++) put(`n${i}.md`);
    expect(listFolder(root, 3)).toEqual({
      files: ["n0.md", "n1.md", "n2.md"],
      capped: true,
      incomplete: false,
    });
    expect(listFolder(root, 5).capped).toBe(false);
  });

  it.skipIf(process.platform !== "darwin")(
    "leaves a .gitignore unread while its words may be in the cloud, and reads one only compressed",
    () => {
      const home = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-cloud-rules-")));
      try {
        const root = join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "Notes");
        mkdirSync(join(root, "build"), { recursive: true });
        writeFileSync(join(root, ".gitignore"), "build/\n");
        writeFileSync(join(root, "build", "out.md"), "made\n");
        writeFileSync(join(root, "kept.md"), "kept\n");
        const rules = join(root, ".gitignore");
        const listedWith = (blocks: number, flag?: number) => {
          const asked: string[] = [];
          const { files } = listFolder(root, 100, {
            cloud: {
              home,
              lstat: (p) => Object.assign(lstatSync(p), { blocks }),
              flagsOfMany: (reals) => {
                asked.push(...reals);
                return new Map(flag === undefined ? [] : reals.map((r) => [r, flag]));
              },
            },
          });
          return { files, asked };
        };
        const all = ["build/out.md", "kept.md"];
        // In the cloud, or macOS will not say: not read, so its rules do not apply yet.
        expect(listedWith(0, 0x40000000)).toEqual({ files: all, asked: [rules] });
        expect(listedWith(0)).toEqual({ files: all, asked: [rules] });
        // Compressed, and here: read, as one with blocks is, with no question.
        expect(listedWith(0, 0x20)).toEqual({ files: ["kept.md"], asked: [rules] });
        expect(listedWith(8)).toEqual({ files: ["kept.md"], asked: [] });
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it("never follows a .gitignore that is a link, nor walks a folder that is not where it was asked (Codex 3)", () => {
    put("README.md");
    put("docs/a.md");
    const outside = mkdtempSync(join(tmpdir(), "pompom-ignore-"));
    try {
      writeFileSync(join(outside, "rules"), "*.md\n");
      symlinkSync(join(outside, "rules"), join(root, ".gitignore"));
      expect(listFolder(root).files).toEqual(["README.md", "docs/a.md"]);
      // The root itself given through a link is not walked.
      symlinkSync(root, join(outside, "via"));
      expect(listFolder(join(outside, "via")).files).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  // Permission bits: Windows keeps folders readable whatever chmod says (its access lists differ).
  it.skipIf(process.platform === "win32")(
    "says a listing is not whole when a folder's names cannot be read (Codex review 2, 3)",
    () => {
      put("README.md");
      put("names-hidden/a.md");
      put("shut/b.md");
      // Names unreadable but files reachable by name: the listing is not all the grant holds.
      chmodSync(join(root, "names-hidden"), 0o300);
      // No way in at all: nothing below can be opened, so the listing is still whole.
      chmodSync(join(root, "shut"), 0o000);
      try {
        expect(listFolder(root)).toEqual({ files: ["README.md"], capped: false, incomplete: true });
        chmodSync(join(root, "names-hidden"), 0o700);
        expect(listFolder(root)).toEqual({
          files: ["README.md", "names-hidden/a.md"],
          capped: false,
          incomplete: false,
        });
      } finally {
        chmodSync(join(root, "names-hidden"), 0o700);
        chmodSync(join(root, "shut"), 0o700);
      }
    },
  );
});
