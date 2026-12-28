import { describe, expect, test } from "vitest";
import { GUIDELINES_TRASH as CORE_TRASH } from "../../../packages/core/src/vault/guidelines.ts";
import { inPrivateFolder } from "../../../packages/core/src/vault/private.ts";
import {
  distinct,
  groupName,
  inPrivate,
  type Picked,
  pickedGroup,
  samePath,
} from "./filesGroup.ts";
import { GUIDELINES_TRASH } from "./guidelines.ts";

const note = (path: string): Picked => ({
  path,
  folder: false,
  title: path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, ""),
});
const folder = (path: string, more: Partial<Picked> = {}): Picked => ({
  path,
  folder: true,
  title: path.slice(path.lastIndexOf("/") + 1),
  ...more,
});

test("two paths are the same one in any letter case or Unicode form", () => {
  expect(samePath("Trips/Café.md", "trips/Cafe\u0301.md")).toBe(true);
  expect(samePath("Trips/Café.md", "Café.md")).toBe(false);
});

test("a folder is in Private on the screen exactly where core judges it so", () => {
  const names = [
    "Private",
    "PRIVATE",
    "Pr\u0131vate",
    "Pr\u0130vate",
    "Pri\u200dvate",
    "\ufeffprivate",
  ];
  for (const name of [...names, "Privateer", "Privat", "Work", "", "可以"])
    for (const path of [name, `${name}/Deep/A.md`, `Work/${name}`])
      expect(inPrivate(path), JSON.stringify(path)).toBe(inPrivateFolder(path));
  for (const name of names.filter((n) => n !== "Pr\u0130vate")) expect(inPrivate(name)).toBe(true);
});

describe("several picked in Files (docs/files-many-plan.md, The group)", () => {
  test("names: a number and a noun for each kind", () => {
    expect(groupName([note("a.md"), note("b.md"), folder("X")])).toBe("2 notes and 1 folder");
    expect(groupName([note("a.md"), folder("X")])).toBe("1 note and 1 folder");
    expect(groupName([folder("X"), folder("Y")])).toBe("2 folders");
    expect(groupName([note("a.md")])).toBe("1 note");
  });

  test("a note inside a picked folder counts once, as the folder, folded or not; twins in case or form once", () => {
    const rows = [folder("Work"), note("Work/Deep/Plan.md"), note("Other.md"), note("other.md")];
    expect(distinct(rows).map((r) => r.path)).toEqual(["Work", "Other.md"]);
    expect(distinct([note("Café.md"), note("Café.md")])).toHaveLength(1);
    // A folder whose name only starts the same is not the folder.
    expect(distinct([folder("Work"), note("Workshop.md")])).toHaveLength(2);
  });

  test("Pompom's own folders and the AGENTS note stay, each with a line saying why", () => {
    const rows = [folder("Daily", { own: true }), note("AGENTS.md"), note("Plan.md")];
    const move = pickedGroup(rows, "move");
    expect(move.name).toBe("1 note");
    expect(move.stays).toEqual([
      "Daily stays: Pompom uses it.",
      "AGENTS stays at the top, where AI tools look.",
    ]);
    // The AGENTS note can still go to the trash, after its own question.
    const bin = pickedGroup(rows, "trash");
    expect(bin.name).toBe("2 notes");
    expect(bin.stays).toEqual(["Daily stays: Pompom uses it."]);
    const two = pickedGroup(
      [folder("Daily", { own: true }), folder("Inbox", { own: true })],
      "move",
    );
    expect(two.roots).toEqual([]);
    expect(two.stays).toEqual(["Daily and Inbox stay: Pompom uses them."]);
  });

  test("Make private leaves what is private already: in Private, or a private folder", () => {
    const rows = [note("Private/Work/a.md"), folder("Locked", { locked: true }), note("Open.md")];
    const g = pickedGroup(rows, "private");
    expect(g.roots.map((r) => r.path)).toEqual(["Open.md"]);
    expect(g.already).toBe(2);
    expect(g.stays).toEqual(["2 are private already."]);
    // Moved, a private folder goes like any other.
    expect(pickedGroup(rows, "move").roots).toHaveLength(3);
  });

  test("the AGENTS note's trash question is core's own words", () => {
    expect(GUIDELINES_TRASH).toBe(CORE_TRASH);
  });
});
