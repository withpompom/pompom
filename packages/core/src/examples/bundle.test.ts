// The shipped example notes (docs/examples-day0-plan.md, option 3a): their list made from the files,
// their names safe everywhere, their links kept inside `Examples/`, and writing them never replacing
// a file.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LinkResolver } from "../links/resolve.ts";
import { parseNote } from "../markdown/parse.ts";
import { badWindowsName } from "../opened/places.ts";
import { sha256 } from "../write/records.ts";
import {
  badExamplePath,
  EXAMPLES_FOLDER,
  examplesRoot,
  LIST_FILE,
  listFromFiles,
  listText,
  shippedList,
  writeExamples,
} from "./bundle.ts";

const root = examplesRoot();
const list = shippedList();
const notes = list.filter((f) => f.path.endsWith(".md"));
const text = (path: string) => readFileSync(join(root, ...path.split("/")), "utf8");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-examples-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the shipped list", () => {
  it("is the list the files make, path for path and hash for hash (run scripts/examples-list.ts after changing an example)", () => {
    expect(readFileSync(join(root, LIST_FILE), "utf8")).toBe(listText(listFromFiles()));
    expect(notes.length).toBeGreaterThanOrEqual(25);
    expect(list.every((f) => f.path.startsWith(`${EXAMPLES_FOLDER}/`))).toBe(true);
  });

  it("leaves out a file that is not there, such as a picture not drawn yet, without an error", () => {
    const src = join(dir, "src");
    mkdirSync(join(src, "Examples/Pictures"), { recursive: true });
    writeFileSync(join(src, "Examples/A.md"), "An example from Pompom.\n");
    expect(listFromFiles(src).map((f) => f.path)).toEqual(["Examples/A.md"]);
    expect(listFromFiles(join(dir, "nowhere"))).toEqual([]);
  });

  it("names nothing Windows or a disk that ignores case would read as another name", () => {
    const seen = new Map<string, string>();
    for (const f of list) {
      for (const part of f.path.split("/")) expect(badWindowsName(part), part).toBeUndefined();
      const folded = f.path.normalize("NFC").toLowerCase();
      expect(seen.get(folded), `${f.path} and ${seen.get(folded)} differ only in case`).toBe(
        undefined,
      );
      seen.set(folded, f.path);
      expect(f.path).toBe(f.path.normalize("NFC"));
    }
  });

  it("opens every note with the line that says it is an example", () => {
    for (const f of notes) {
      const body = text(f.path).replace(/^---\n[\s\S]*?\n---\n/, "");
      expect(body.trimStart(), f.path).toMatch(/^An example from Pompom/);
    }
  });
});

describe("the examples' links", () => {
  const resolver = new LinkResolver(
    list.map((f) => f.path),
    notes.map((f) => parseNote(f.path, text(f.path))),
  );
  /** Pictures an example embeds that are still being drawn, so not shipped yet. */
  const notDrawn: string[] = [];

  it("reach a note or file inside Examples/, every one", () => {
    const broken: string[] = [];
    let count = 0;
    for (const f of notes)
      for (const link of parseNote(f.path, text(f.path)).links) {
        if (link.source === "markdown" && /^[a-z]+:/i.test(link.target)) continue;
        const r = resolver.resolve(link, f.path);
        if (r.to === null && link.embed && link.target.startsWith(`${EXAMPLES_FOLDER}/Pictures/`)) {
          notDrawn.push(link.target);
          continue;
        }
        count++;
        if (r.status !== "ok" || !r.to?.startsWith(`${EXAMPLES_FOLDER}/`))
          broken.push(`${f.path}: ${link.raw} (${r.reason ?? r.to})`);
      }
    expect(broken).toEqual([]);
    expect(count).toBeGreaterThan(50);
  });

  it("embed only pictures that are shipped, and every shipped picture is embedded", () => {
    expect(notDrawn).toEqual([]);
    const pictures = list.filter((f) => f.path.startsWith(`${EXAMPLES_FOLDER}/Pictures/`));
    expect(pictures.length).toBeGreaterThanOrEqual(4);
    const embedded = new Set(
      notes.flatMap((f) =>
        parseNote(f.path, text(f.path))
          .links.filter((l) => l.embed)
          .map((l) => resolver.resolve(l, f.path).to),
      ),
    );
    for (const p of pictures) expect(embedded.has(p.path), p.path).toBe(true);
  });
});

describe("reading the list", () => {
  const withList = (body: string) => {
    const src = join(dir, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, LIST_FILE), body);
    return src;
  };
  const hash = "a".repeat(64);

  it("says plainly when the list is missing or not JSON", () => {
    expect(() => shippedList(join(dir, "nowhere"))).toThrow(/cannot be read/);
    expect(() => shippedList(withList("[{"))).toThrow(/not JSON/);
  });

  it("refuses anything but a list of safe paths under Examples/ with their hashes", () => {
    for (const bad of [
      {},
      [{ path: "Examples/A.md" }],
      [{ path: "Examples/A.md", hash: "nothex" }],
      [{ path: "Examples/A.md", hash, extra: 1 }],
      ...[
        "A.md",
        "Examples",
        "/Examples/A.md",
        "Examples/../A.md",
        "Examples/./A.md",
        "Examples//A.md",
        "Examples/A\\..\\..\\B.md",
        "Examples/C:A.md",
        "Examples/con.md",
        "Examples/A.md.",
        "Notes/A.md",
      ].map((path) => [{ path, hash }]),
    ])
      expect(() => shippedList(withList(JSON.stringify(bad))), JSON.stringify(bad)).toThrow(
        /not a list of safe example paths/,
      );
    expect(
      shippedList(withList(JSON.stringify([{ path: "Examples/Pictures/a.png", hash }]))),
    ).toEqual([{ path: "Examples/Pictures/a.png", hash }]);
    expect(badExamplePath("Examples/The Lighthouse Keeper's Year.md")).toBeUndefined();
  });
});

describe("writing the examples", () => {
  it("writes every listed file, byte for byte", () => {
    const vault = join(dir, "vault");
    mkdirSync(vault);
    expect(writeExamples(vault)?.sort()).toEqual(list.map((f) => f.path).sort());
    for (const f of list)
      expect(sha256(readFileSync(join(vault, ...f.path.split("/")))), f.path).toBe(f.hash);
  });

  it("never replaces a file already there, and finishes only what is absent", () => {
    const vault = join(dir, "vault");
    const first = list[0]?.path as string;
    const second = list[1]?.path as string;
    mkdirSync(join(vault, EXAMPLES_FOLDER), { recursive: true });
    writeFileSync(join(vault, ...first.split("/")), "Mine now.\n");
    // As a crash would leave it: one example already written as shipped.
    writeFileSync(join(vault, ...second.split("/")), readFileSync(join(root, second)));
    const written = writeExamples(vault);
    expect(written).not.toContain(first);
    expect(written).not.toContain(second);
    expect(written).toHaveLength(list.length - 2);
    expect(readFileSync(join(vault, ...first.split("/")), "utf8")).toBe("Mine now.\n");
    // Nothing of the writer's own is left behind.
    expect(
      readdirSync(join(vault, EXAMPLES_FOLDER), { recursive: true }).filter((n) =>
        String(n).endsWith(".tmp"),
      ),
    ).toEqual([]);
  });

  it("writes no file whose bytes no longer match the list", () => {
    const src = join(dir, "src");
    mkdirSync(join(src, "Examples"), { recursive: true });
    writeFileSync(join(src, "Examples/A.md"), "An example from Pompom.\n");
    writeFileSync(join(src, "Examples/B.md"), "An example from Pompom.\n");
    writeFileSync(join(src, LIST_FILE), listText(listFromFiles(src)));
    writeFileSync(join(src, "Examples/B.md"), "Changed after listing.\n");
    const vault = join(dir, "vault");
    mkdirSync(vault);
    expect(writeExamples(vault, src)).toEqual(["Examples/A.md"]);
  });
});
