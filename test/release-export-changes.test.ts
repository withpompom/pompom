// The page of what changed between two exports (scripts/release/export-changes.ts): every
// difference is on it, and it is only ever of the snapshots it names.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { changesBetween, main, readSnapshot, shown } from "../scripts/release/export-changes.ts";

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
let dir: string;
let said: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-export-changes-"));
  said = [];
  const say = (...a: unknown[]) => void said.push(a.join(" "));
  vi.spyOn(console, "log").mockImplementation(say);
  vi.spyOn(console, "error").mockImplementation(say);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** An export as `release:export` leaves it: the files, their hashes beside them, its result. */
function made(name: string, files: Record<string, string | Buffer>, publishable = true): string {
  const out = join(dir, name);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(out, f)), { recursive: true });
    writeFileSync(join(out, f), text);
  }
  record(out, Object.keys(files));
  mkdirSync(`${out}.export-check`);
  writeFileSync(
    join(`${out}.export-check`, "results.json"),
    JSON.stringify({ publishable, commit: `commit-${name}` }),
  );
  return out;
}
function record(out: string, files: string[]): void {
  const list = files.sort().map((f) => `${sha256(readFileSync(join(out, f)))}  ${f}`);
  writeFileSync(`${out}.sha256`, `${list.join("\n")}\n`);
}
function page(before: string, after: string): string {
  const at = join(dir, "page.html");
  expect(main([before, after, at]), said.join("\n")).toBe(0);
  return readFileSync(at, "utf8");
}

test("every difference is on the page, and what is the same is not", () => {
  const before = made("a", {
    "README.md": "One\nTwo\n",
    "same.ts": "same\n",
    "old.ts": "goes away\n",
    "src/here.ts": "moves\n",
  });
  const after = made("b", {
    "README.md": "One\nThree\n",
    "same.ts": "same\n",
    "new.ts": "comes in\n",
    "src/there.ts": "moves\n",
  });
  expect(changesBetween(readSnapshot(before), readSnapshot(after))).toEqual([
    { path: "README.md", kind: "changed" },
    { path: "new.ts", kind: "added" },
    { path: "old.ts", kind: "removed" },
    { path: "src/there.ts", kind: "moved", from: "src/here.ts" },
  ]);
  const html = page(before, after);
  for (const part of [
    "-Two",
    "+Three",
    "+comes in",
    "-goes away",
    "Was src/here.ts",
    "4 files differ; the new export has 4.",
    "commit-a",
    "commit-b",
  ])
    expect(html).toContain(part);
  expect(html).not.toContain("same.ts");
  expect(html).toContain(sha256(readFileSync(`${before}.sha256`)));
  expect(html).toContain(sha256(readFileSync(`${after}.sha256`)));
});

test("a long change is shown whole", () => {
  const text = Array.from({ length: 30_000 }, (_, i) => `line ${i}`).join("\n");
  const html = page(made("a", { "x.ts": "" }), made("b", { "x.ts": `${text}\n` }));
  expect(html.match(/class="new"/g)).toHaveLength(30_000);
});

test("a picture is shown before and now, and a file that is not text says so", () => {
  const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, n]);
  const html = page(
    made("a", { "site/p.png": png(1), "x.bin": png(1) }),
    made("b", { "site/p.png": png(2), "x.bin": png(2) }),
  );
  for (const n of [1, 2]) {
    expect(html).toContain(`base64,${png(n).toString("base64")}`);
    expect(html).toContain(`6 bytes, <code>${sha256(png(n)).slice(0, 12)}</code>`);
  }
  expect(html).toContain("This picture cannot be drawn here");
  // A file the page cannot show is named at the top, and its place is open.
  expect(html).toContain("<li>x.bin</li>");
  expect(html).toMatch(
    /<details open><summary><b>changed<\/b> x\.bin<\/summary><p class="note">Not text/,
  );
});

test("public words are open and code is closed", () => {
  const files = (n: string) => ({ "README.md": n, "src/x.ts": n });
  const html = page(made("a", files("a\n")), made("b", files("b\n")));
  expect(html).toContain("<details open><summary><b>changed</b> README.md");
  expect(html).toContain("<details><summary><b>changed</b> src/x.ts");
});

test("what a file says is shown, never run, and hidden characters are named", () => {
  const html = page(
    made("a", { "x.md": "a\n" }),
    made("b", { "x.md": "<script>alert(1)</script>\nab\u202Ecd\u200B\n" }),
  );
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("U+202E");
  expect(html).toContain("U+200B");
  expect(shown("a\tb 中\u3000文 é")).toBe("a\tb 中\u3000文 é");
  for (const c of ["\u00A0", "\u3164", "\uFE0F", "\u{E0100}", "\r"])
    expect(shown(c)).toContain("U+");
});

test("the settings of the repository it is run from change nothing", () => {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "config", "core.autocrlf", "input"]);
  const before = made("repo/a", { "x.ts": "a\n" });
  const after = made("repo/b", { "x.ts": "a\r\n" });
  const here = process.cwd();
  try {
    process.chdir(repo);
    expect(page(before, after)).toContain("U+000D");
  } finally {
    process.chdir(here);
  }
});

test("only the line ends changed, or only the last one: still shown", () => {
  const html = page(
    made("a", { "x.ts": "a\n", "y.ts": "b\n" }),
    made("b", { "x.ts": "a\r\n", "y.ts": "b" }),
  );
  expect(html).toContain("U+000D");
  expect(html).toContain("No newline at end of file");
});

test.skipIf(process.platform === "win32")(
  "a file that becomes a program, or a link, is a change though its bytes are the same",
  () => {
    const files = { "run.sh": "echo\n", "a.txt": "same\n", "b.txt": "same\n" };
    const before = made("a", files);
    const after = made("b", files);
    chmodSync(join(after, "run.sh"), 0o755);
    rmSync(join(after, "b.txt"));
    symlinkSync("a.txt", join(after, "b.txt"));
    const html = page(before, after);
    expect(html).toContain("It was a plain file and is now a program.");
    expect(html).toContain("It was a plain file and is now a link to a.txt.");
  },
);

test.skipIf(process.platform === "win32")(
  "a link is shown by where it leads, and a change to the file there does not stop the page",
  () => {
    const build = (name: string, readme: string, to: string) => {
      const out = made(name, { "README.md": readme, "other.md": "other\n" });
      mkdirSync(join(out, "notes"));
      symlinkSync("../README.md", join(out, "notes/same.md"));
      symlinkSync(to, join(out, "notes/turned.md"));
      record(out, ["README.md", "other.md", "notes/same.md", "notes/turned.md"]);
      return out;
    };
    const html = page(build("a", "one\n", "../README.md"), build("b", "two\n", "../other.md"));
    expect(html).toContain("The link is the same; README.md, where it leads, changed");
    expect(html).toContain("is now a link to ../other.md.");
    expect(html).toContain("+two");
  },
);

test.skipIf(process.platform === "win32")(
  "a link or a program that is gone says what it was, and no page goes in by another way",
  () => {
    const files = { "run.sh": "echo\n", "a.txt": "a\n" };
    const before = made("a", files);
    chmodSync(join(before, "run.sh"), 0o755);
    symlinkSync("a.txt", join(before, "b.txt"));
    record(before, ["run.sh", "a.txt", "b.txt"]);
    const after = made("b", { "a.txt": "a\n" });
    symlinkSync(after, join(dir, "way"));
    for (const p of [join(dir, "way/page.html"), join(after, "pa:ge.html")])
      expect(main([before, after, p])).toBe(1);
    expect(said.join("\n")).toContain("outside both exports");
    const html = page(before, after);
    expect(html).toContain("It was a program.");
    expect(html).toContain("It was a link to a.txt.");
  },
);

test.each([
  ["changed", (d: string) => writeFileSync(join(d, "x.ts"), "other\n"), "x.ts (changed since)"],
  ["added", (d: string) => writeFileSync(join(d, "y.ts"), "more\n"), "y.ts (added since)"],
  ["gone", (d: string) => rmSync(join(d, "x.ts")), "x.ts (gone)"],
  ["no list", (d: string) => rmSync(`${d}.sha256`), "is not a finished export"],
] as const)("a folder not as it was exported is refused: %s", (_, spoil, words) => {
  const before = made("a", { "x.ts": "a\n", "z.ts": "z\n" });
  const after = made("b", { "x.ts": "b\n", "z.ts": "z\n" });
  for (const d of [before, after]) {
    spoil(d);
    expect(main([before, after, join(dir, "page.html")])).toBe(1);
    expect(said.join("\n")).toContain(words);
    rmSync(d, { recursive: true });
    for (const side of [`${d}.sha256`, `${d}.export-check`])
      rmSync(side, { recursive: true, force: true });
    made(d === before ? "a" : "b", { "x.ts": "a\n", "z.ts": "z\n" });
    said.length = 0;
  }
  expect(existsSync(join(dir, "page.html"))).toBe(false);
});

test.each([
  [true, false],
  [false, true],
])("an export that did not pass its checks has no page (%s, %s)", (first, second) => {
  const before = made("a", { "x.ts": "a\n" }, first);
  const after = made("b", { "x.ts": "b\n" }, second);
  expect(main([before, after, join(dir, "page.html")])).toBe(1);
  expect(said.join("\n")).toContain("did not pass its export's own checks");
});

test("the page goes outside both exports, and never over a file", () => {
  const before = made("a", { "x.ts": "a\n" });
  const after = made("b", { "x.ts": "b\n" });
  expect(main([before, after, join(after, "page.html")])).toBe(1);
  writeFileSync(join(dir, "page.html"), "mine");
  expect(main([before, after, join(dir, "page.html")])).toBe(1);
  expect(readFileSync(join(dir, "page.html"), "utf8")).toBe("mine");
});
