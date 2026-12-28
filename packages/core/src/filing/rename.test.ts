import { describe, expect, it } from "vitest";
import { sha256 } from "../write/records.ts";
import { WriteConflict } from "../write/writer.ts";
import { renameOldSections } from "./rename.ts";
import { OLD_SECTIONS, SECTION } from "./section.ts";

const OLD_SECTION = OLD_SECTIONS[1];

const old = (name: string) =>
  `---\ndays_section: ${OLD_SECTION}\n---\n\n# ${name}\n\n## ${OLD_SECTION}\n\n![[Daily/x#^a]]\n`;
const renamed = (name: string) => old(name).replaceAll(OLD_SECTION, SECTION);

function disk(files: Record<string, string>) {
  const changes: { ops: { path: string; content: string; expected: string }[] }[] = [];
  const writer = {
    opens: (p: string) => p.startsWith("Opens"),
    read: (p: string) => (files[p] === undefined ? null : Buffer.from(files[p] as string)),
    change: (r: { ops: { path: string; content: string; expected: string }[] }) => {
      changes.push(r);
      for (const op of r.ops) files[op.path] = op.content;
      return { id: 1, durable: true };
    },
  };
  return { writer: writer as never, changes, files };
}

describe("renaming the old sections", () => {
  it("is one change for every note, and only notes with Pompom's old section", () => {
    const d = disk({ "A.md": old("A"), "B.md": old("B"), "C.md": "# C\n\n## From your days\n" });
    expect(renameOldSections(["A.md", "B.md", "C.md"], d.writer, "Pompom")).toBe(2);
    expect(d.changes).toHaveLength(1);
    expect(d.files["A.md"]).toBe(renamed("A"));
    expect(d.files["C.md"]).toBe("# C\n\n## From your days\n");
    expect(d.changes[0]?.ops[0]?.expected).toBe(sha256(Buffer.from(old("A"))));
  });
  it("renames sections under either earlier name in the same change", () => {
    const prev = old("B").replaceAll(OLD_SECTION, OLD_SECTIONS[0]);
    const d = disk({ "A.md": old("A"), "B.md": prev });
    expect(renameOldSections(["A.md", "B.md"], d.writer, "Pompom")).toBe(2);
    expect(d.changes).toHaveLength(1);
    expect(d.files["B.md"]).toBe(renamed("B"));
  });
  it("leaves a note a tab holds unsaved typing in", () => {
    const d = disk({ "A.md": old("A"), "B.md": old("B") });
    expect(renameOldSections(["A.md", "B.md"], d.writer, "Pompom", () => ["A.md"])).toBe(1);
    expect(d.files["A.md"]).toBe(old("A"));
    expect(d.files["B.md"]).toBe(renamed("B"));
  });
  it("leaves a note the rename would make public as it is, says so, and renames the rest", () => {
    const d = disk({ "A.md": old("A"), "Opens.md": old("O") });
    const left: string[] = [];
    expect(
      renameOldSections(["Opens.md", "A.md"], d.writer, "Pompom", undefined, (p) => left.push(p)),
    ).toBe(1);
    expect(left).toEqual(["Opens.md"]);
    expect(d.files["Opens.md"]).toBe(old("O"));
    expect(d.files["A.md"]).toBe(renamed("A"));
  });
  it("leaves a note not saved as UTF-8 as it is, and renames the rest (18 December 2026)", () => {
    const d = disk({ "A.md": old("A") });
    const look = (d.writer as { read: (p: string) => Buffer | null }).read;
    const others: Record<string, Buffer> = {
      "Old.md": Buffer.from(old("Caf\u00e9"), "latin1"),
      "Wide.md": Buffer.from(old("Wide"), "utf16le"),
    };
    (d.writer as { read: (p: string) => Buffer | null }).read = (p) => others[p] ?? look(p);
    expect(renameOldSections(["Old.md", "Wide.md", "A.md"], d.writer, "Pompom")).toBe(1);
    expect(d.changes[0]?.ops.map((op) => op.path)).toEqual(["A.md"]);
  });
  it("looks again when a note changed between the look and the write", () => {
    const d = disk({ "A.md": old("A") });
    const change = (d.writer as { change: (r: never) => unknown }).change;
    let first = true;
    (d.writer as { change: (r: never) => unknown }).change = (r) => {
      if (first) {
        first = false;
        throw new WriteConflict("A.md", null);
      }
      return change(r);
    };
    expect(renameOldSections(["A.md"], d.writer, "Pompom")).toBe(1);
    expect(d.files["A.md"]).toBe(renamed("A"));
  });
});
