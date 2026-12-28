// What may happen while a version's folder is being removed: a file saved meanwhile, a link in
// place of a folder, a list the disk will not give. Each leaves what is yours where it is.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Called with each path as it is about to be removed by the code under test. */
const hook = vi.hoisted(() => ({ before: undefined as ((path: string) => void) | undefined }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const rm: typeof fs.rmSync = (path, o) => {
    hook.before?.(String(path));
    fs.rmSync(path, o);
  };
  return { ...fs, rmSync: rm };
});

import type { Install } from "./stage.ts";

// Loaded afresh, behind the mock: on Windows the tests' own set-up (test/worker-acl.ts) has loaded
// stage.ts already, with the disk's own calls.
vi.resetModules();
const { isStagingFolder, removeVersion } = await import("./stage.ts");

const V = "0.0.1";
let data: string;
let folder: string;
const install = () => ({ data }) as Install;
const put = (root: string, file: string, words = "shipped\n") => {
  mkdirSync(join(root, file, ".."), { recursive: true });
  writeFileSync(join(root, file), words);
};
/** The list staging writes: each file with its size and time. */
const list = (root: string, files: string[]) =>
  writeFileSync(
    join(root, ".shipped.json"),
    JSON.stringify(
      files.map((f) => {
        const st = lstatSync(join(root, f));
        return [f, `${st.size}:${Math.trunc(st.mtimeMs)}`];
      }),
    ),
  );

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "pompom-remove-"));
  folder = join(data, "versions", V);
  for (const f of ["bin/pompom", "lib/main.js", "share/Guide.md"]) put(folder, f);
  list(folder, ["bin/pompom", "lib/main.js", "share/Guide.md"]);
});
afterEach(() => {
  hook.before = undefined;
  rmSync(data, { recursive: true, force: true });
});

describe("removing a version while something changes in it", () => {
  it("takes its program first and its list last", () => {
    const order: string[] = [];
    hook.before = (p) => order.push(p.slice(folder.length + 1).replaceAll("\\", "/"));
    expect(removeVersion(install(), V)).toBe("gone");
    expect(order[0]).toBe("lib/main.js");
    expect(order.at(-1)).toBe(".shipped.json");
    expect(existsSync(folder)).toBe(false);
  });

  it("leaves a picture saved meanwhile, beside its files or in one of its folders, then and the next time", () => {
    for (const mine of ["cat.png", "share/cat.png"]) {
      hook.before = (p) => {
        if (p.endsWith("main.js")) put(folder, mine, "mine\n");
      };
      expect(removeVersion(install(), V)).toBe("late");
      hook.before = undefined;
      expect(removeVersion(install(), V)).toBe("notes");
      expect(readFileSync(join(folder, mine), "utf8")).toBe("mine\n");
      rmSync(join(folder, mine));
      expect(removeVersion(install(), V)).toBe("gone");
      put(folder, "lib/main.js");
      list(folder, ["lib/main.js"]);
    }
  });

  it("leaves one saved as the list goes, and puts the list back", () => {
    hook.before = (p) => {
      if (p.endsWith(".shipped.json")) put(folder, "cat.png", "mine\n");
    };
    expect(removeVersion(install(), V)).toBe("late");
    expect(readdirSync(folder).sort()).toEqual([".shipped.json", "cat.png"]);
    hook.before = undefined;
    expect(removeVersion(install(), V)).toBe("notes");
  });

  it("leaves a shipped file saved over meanwhile", () => {
    hook.before = (p) => {
      if (p.endsWith("main.js")) put(folder, "share/Guide.md", "my own guide\n");
    };
    expect(removeVersion(install(), V)).toBe("late");
    expect(readFileSync(join(folder, "share/Guide.md"), "utf8")).toBe("my own guide\n");
  });

  it("takes one whose own program a power cut damaged, and leaves a note written over a shipped one", () => {
    put(folder, "bin/pompom", "half\n");
    put(folder, "lib/node_modules/zod/README.md");
    list(folder, ["lib/main.js", "share/Guide.md", "lib/node_modules/zod/README.md"]);
    const path = join(folder, ".shipped.json");
    const now = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify([...now, ["bin/pompom", "1:1"]]));
    put(folder, "lib/node_modules/zod/README.md", "my own words\n");
    expect(removeVersion(install(), V)).toBe("notes");
    expect(existsSync(join(folder, "lib/main.js"))).toBe(true);
    put(folder, "lib/node_modules/zod/README.md");
    list(folder, ["lib/main.js", "share/Guide.md", "lib/node_modules/zod/README.md"]);
    const again = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify([...again, ["bin/pompom", "1:1"]]));
    expect(removeVersion(install(), V)).toBe("gone");
  });

  it("never removes through a link: the program of a folder elsewhere stays", () => {
    const other = join(data, "other");
    put(other, "main.js", "mine\n");
    for (const d of ["lib", "share"]) rmSync(join(folder, d), { recursive: true });
    rmSync(join(folder, ".shipped.json"));
    symlinkSync(other, join(folder, "lib"), "junction");
    expect(removeVersion(install(), V)).toBe("gone");
    expect(readFileSync(join(other, "main.js"), "utf8")).toBe("mine\n");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "leaves everything when its list cannot be read",
    () => {
      put(folder, "cat.png", "mine\n");
      chmodSync(join(folder, ".shipped.json"), 0);
      expect(removeVersion(install(), V)).toBe("unread");
      expect(existsSync(join(folder, "cat.png"))).toBe(true);
      expect(existsSync(join(folder, "lib/main.js"))).toBe(true);
    },
  );
});

describe("a staging folder left over", () => {
  const top = () => join(data, ".update-abc123", "out", "pompom-0.0.2");
  it("is staging's own with only a package's files in it, with their list or cut off before it", () => {
    put(top(), "lib/node_modules/zod/README.md");
    expect(isStagingFolder(join(data, ".update-abc123"))).toBe(true);
    list(top(), ["lib/node_modules/zod/README.md"]);
    expect(isStagingFolder(join(data, ".update-abc123"))).toBe(true);
  });

  it("is not with something of yours in what was unpacked, or a file beside it", () => {
    put(top(), "lib/main.js");
    put(top(), "Today.md", "mine\n");
    expect(isStagingFolder(join(data, ".update-abc123"))).toBe(false);
    rmSync(join(top(), "Today.md"));
    list(top(), ["lib/main.js"]);
    put(top(), "cat.png", "mine\n");
    expect(isStagingFolder(join(data, ".update-abc123"))).toBe(false);
    rmSync(join(top(), "cat.png"));
    expect(isStagingFolder(join(data, ".update-abc123"))).toBe(true);
    put(join(data, ".update-abc123", "out"), "pompom-ideas.md", "mine\n");
    expect(isStagingFolder(join(data, ".update-abc123"))).toBe(false);
  });
});
