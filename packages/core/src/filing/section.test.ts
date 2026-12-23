import { describe, expect, it } from "vitest";
import { SECTION, sectionOf, withEntries, withoutEntries, withSectionRenamed } from "./section.ts";

const OWNED = (body: string) =>
  `---\ndays_section: Echoes from your daily notes\n---\n\n# Gripper\n\nMy notes.\n\n## Echoes from your daily notes\n\n${body}\n`;
const days = (text: string) => [...text.matchAll(/^### (.+)$/gm)].map((m) => m[1]);

describe("the section's new name (8 November 2026)", () => {
  const old = (eol: string) =>
    [
      "---",
      "id: a1",
      "days_section: From your days",
      "---",
      "",
      "# Topic",
      "",
      "Mine.",
      "",
      "## From your days",
      "",
      "### Thursday, 5 November 2026",
      "",
      "![[Daily/2026-11-05#^abc]]",
      "",
    ].join(eol);

  it("renames the property and the heading, and every other byte stays", () => {
    for (const eol of ["\n", "\r\n"]) {
      const out = withSectionRenamed("T.md", old(eol));
      expect(out).toBe(old(eol).replaceAll("From your days", SECTION));
      expect(sectionOf("T.md", out as string).kind).toBe("owned");
    }
  });
  it("leaves a section that is not Pompom's, and one already renamed", () => {
    const yours = old("\n").replace("days_section: From your days\n", "");
    expect(withSectionRenamed("T.md", yours)).toBeUndefined();
    expect(
      withSectionRenamed("T.md", old("\n").replaceAll("From your days", SECTION)),
    ).toBeUndefined();
  });
  it("leaves a note where which heading is Pompom's would be a guess", () => {
    const two = old("\n").replace("Mine.", "## From your days\n\nMine.");
    expect(withSectionRenamed("T.md", two)).toBeUndefined();
    const taken = old("\n").replace("Mine.", `## ${SECTION}\n\nMine.`);
    expect(withSectionRenamed("T.md", taken)).toBeUndefined();
  });
  it("a sentence of yours with the old name is not touched", () => {
    const text = old("\n").replace("Mine.", "From your days is a nice phrase.");
    const out = withSectionRenamed("T.md", text) as string;
    expect(out).toContain("From your days is a nice phrase.");
    expect(out.match(/From your days/g)).toHaveLength(1);
  });
});

describe("Echoes, the section's name from 20 November 2026", () => {
  const PREV = "From your daily notes";
  const prev = OWNED("### Thursday, 5 November 2026\n\n![[Daily/2026-11-05#^abc]]").replaceAll(
    SECTION,
    PREV,
  );
  it("a section under either earlier name is still Pompom's, by its record", () => {
    const s = sectionOf("T.md", prev);
    expect(s.kind).toBe("owned");
    expect(s.kind === "owned" && s.entries).toEqual(["Daily/2026-11-05#^abc"]);
    expect(sectionOf("T.md", prev.replaceAll(PREV, "From your days")).kind).toBe("owned");
    // A heading with the earlier name that the record does not give is yours.
    const yours = prev.replace(`days_section: ${PREV}`, "kind: note");
    expect(sectionOf("T.md", yours).kind).toBe("none");
  });
  it("renames From your daily notes, property and heading, every other byte kept", () => {
    expect(withSectionRenamed("T.md", prev)).toBe(prev.replaceAll(PREV, SECTION));
  });
  it("renames inside the change that adds to it, so it is one change", () => {
    const out = withEntries("T.md", prev, [
      { day: "2026-11-06", line: "![[Daily/2026-11-06#^def]]" },
    ]) as string;
    expect(out).toContain(`days_section: ${SECTION}\n`);
    expect(out).toContain(`## ${SECTION}\n`);
    expect(out).not.toContain(PREV);
    expect(days(out)).toEqual(["Friday, 6 November 2026", "Thursday, 5 November 2026"]);
  });
  it("takes the record away with the last entry under an earlier name", () => {
    const back = withoutEntries("T.md", prev, ["Daily/2026-11-05#^abc"]);
    expect(back.removed).toEqual(["Daily/2026-11-05#^abc"]);
    expect(back.text).not.toContain("days_section");
    expect(back.text).not.toContain(PREV);
  });
});

describe("a date heading the user put something on (12 December 2026)", () => {
  const entry = "Daily/2026-10-15#^a";
  const DATE = "Thursday, 15 October 2026";
  it("is not Pompom's: undo keeps it, whatever stands on its line", () => {
    for (const heading of [
      `[${DATE}](https://example.com "a thought of mine")`,
      `${DATE} <!-- a thought of mine -->`,
      `${DATE} ![](mine.png)`,
      `![](mine.png) ${DATE}`,
      `[${DATE}](<a thought of mine.md>)`,
    ]) {
      const text = OWNED(`### ${heading}\n\n![[${entry}]]`);
      expect.soft(withoutEntries("Gripper.md", text, [entry]), heading).toEqual({
        text,
        removed: [],
        left: [entry],
      });
    }
  });
  it("as filing writes it, it goes with its last entry", () => {
    const out = withoutEntries("Gripper.md", OWNED(`### ${DATE}\n\n![[${entry}]]`), [entry]);
    expect(out.removed).toEqual([entry]);
    expect(out.text).not.toContain(DATE);
  });
});

describe("what the user added to the section stays when its last entry is undone (Codex, 12 December 2026)", () => {
  const entry = "Daily/2026-10-15#^a";
  const DATE = "### Thursday, 15 October 2026";
  const ONE = OWNED(`${DATE}\n\n![[${entry}]]`);
  const undone = (text: string) => withoutEntries("Gripper.md", text, [entry]);

  it("words on the section's own heading, or a block id under it: the heading stays", () => {
    for (const heading of [
      `## ${SECTION} <!-- my annotation -->`,
      `## [${SECTION}](<my note.md>)`,
      `## ${SECTION}\n\n^my-section`,
    ]) {
      const text = ONE.replace(`## ${SECTION}`, heading);
      for (const after of ["", "\n## Mine\n\nMy words.\n"]) {
        const out = undone(text + after);
        expect.soft(out.removed, heading).toEqual([entry]);
        expect
          .soft(out.text, heading)
          .toBe((text + after).replace(`\n\n${DATE}\n\n![[${entry}]]`, ""));
        // Still Pompom's to file into.
        expect.soft(sectionOf("Gripper.md", out.text).kind, heading).toBe("owned");
      }
    }
  });

  it("a block id on an entry: the entry stays, and is named", () => {
    for (const id of ["\n\n^my-writeup", "\n^my-writeup", " ^my-writeup"]) {
      const text = ONE.replace(`![[${entry}]]`, `![[${entry}]]${id}`);
      expect.soft(undone(text), id).toEqual({ text, removed: [], left: [entry] });
    }
  });

  it("a block id on a date heading: the heading stays, its entry goes", () => {
    const text = ONE.replace(DATE, `${DATE}\n\n^my-day`);
    const out = undone(text);
    expect(out.removed).toEqual([entry]);
    expect(out.text).toBe(text.replace(`\n\n![[${entry}]]`, ""));
  });
});

describe("the Echoes from your daily notes section, latest day first (25 October 2026)", () => {
  it("starts a new section with its days latest first, a day's entries in the order written", () => {
    const out = withEntries("Gripper.md", "# Gripper\n\nMy notes.\n", [
      { day: "2026-10-14", line: "![[Daily/2026-10-14#^a]]" },
      { day: "2026-10-16", line: "![[Daily/2026-10-16#^b]]" },
      { day: "2026-10-16", line: "![[Daily/2026-10-16#^c]]" },
    ]) as string;
    expect(days(out)).toEqual(["Friday, 16 October 2026", "Wednesday, 14 October 2026"]);
    expect(out.indexOf("#^b")).toBeLessThan(out.indexOf("#^c"));
    expect(sectionOf("Gripper.md", out).kind).toBe("owned");
  });

  it("puts a newer day at the top, an older one below, and a day's new entry after its others", () => {
    const text = OWNED(
      "### Thursday, 15 October 2026\n\n![[Daily/2026-10-15#^a]]\n\n### Tuesday, 13 October 2026\n\n![[Daily/2026-10-13#^b]]",
    );
    const out = withEntries("Gripper.md", text, [
      { day: "2026-10-16", line: "![[Daily/2026-10-16#^c]]" },
      { day: "2026-10-14", line: "![[Daily/2026-10-14#^d]]" },
      { day: "2026-10-15", line: "![[Daily/2026-10-15#^e]]" },
    ]) as string;
    expect(days(out)).toEqual([
      "Friday, 16 October 2026",
      "Thursday, 15 October 2026",
      "Wednesday, 14 October 2026",
      "Tuesday, 13 October 2026",
    ]);
    expect(out.indexOf("#^a")).toBeLessThan(out.indexOf("#^e"));
    // The user's words before the section keep their bytes.
    expect(out.startsWith(text.slice(0, text.indexOf("## Echoes from your daily notes")))).toBe(
      true,
    );
  });

  it("brings a section written oldest first, as before, into the new order the next time", () => {
    const text = OWNED(
      "### Tuesday, 13 October 2026\n\n![[Daily/2026-10-13#^b]]\n\n### Thursday, 15 October 2026\n\n![[Daily/2026-10-15#^a]]",
    );
    const out = withEntries("Gripper.md", text, [
      { day: "2026-10-16", line: "![[Daily/2026-10-16#^c]]" },
    ]) as string;
    expect(days(out)).toEqual([
      "Friday, 16 October 2026",
      "Thursday, 15 October 2026",
      "Tuesday, 13 October 2026",
    ]);
    // Undoing that filing takes its entry out and leaves the rest latest first: the order is
    // Pompom's scaffolding, every entry and every word of the user's kept.
    const back = withoutEntries("Gripper.md", out, ["Daily/2026-10-16#^c"]);
    expect(back.removed).toEqual(["Daily/2026-10-16#^c"]);
    expect(days(back.text)).toEqual(["Thursday, 15 October 2026", "Tuesday, 13 October 2026"]);
    expect(
      back.text.startsWith(text.slice(0, text.indexOf("## Echoes from your daily notes"))),
    ).toBe(true);
  });

  it("keeps a heading of the user's after the section, and the file's own line endings", () => {
    const text = OWNED(
      "### Tuesday, 13 October 2026\n\n![[Daily/2026-10-13#^b]]\n\n## Later, mine\n\nWords.",
    ).replace(/\n/g, "\r\n");
    const out = withEntries("Gripper.md", text, [
      { day: "2026-10-16", line: "![[Daily/2026-10-16#^c]]" },
    ]) as string;
    expect(out).not.toMatch(/[^\r]\n/);
    expect(out.indexOf("Friday, 16 October")).toBeLessThan(out.indexOf("Tuesday, 13 October"));
    expect(out.endsWith("## Later, mine\r\n\r\nWords.\r\n")).toBe(true);
    // Undo takes the new entry out again, leaving the rest in order.
    const back = withoutEntries("Gripper.md", out, ["Daily/2026-10-16#^c"]).text;
    expect(days(back)).toEqual(["Tuesday, 13 October 2026"]);
    expect(back).toBe(text);
  });

  it("keeps a block id written on its own line after a heading or an entry (Codex)", () => {
    const text = OWNED(
      "### Tuesday, 13 October 2026\n\n^day-link\n\n![[Daily/2026-10-13#^b]]\n\n^entry-link",
    );
    expect(sectionOf("Gripper.md", text).kind).toBe("owned");
    const out = withEntries("Gripper.md", text, [
      { day: "2026-10-16", line: "![[Daily/2026-10-16#^c]]" },
    ]) as string;
    expect(out).toContain("^day-link");
    expect(out).toContain("^entry-link");
    expect(out.indexOf("Friday, 16 October")).toBeLessThan(out.indexOf("Tuesday, 13 October"));
    // And undo gives the whole text back.
    expect(withoutEntries("Gripper.md", out, ["Daily/2026-10-16#^c"]).text).toBe(text);
  });

  it("keeps a block id after the section's last entry with that entry, at the end of the note (Codex)", () => {
    const text = OWNED("### Tuesday, 13 October 2026\n\n![[Daily/2026-10-13#^b]]\n\n^entry-link");
    const out = withEntries("Gripper.md", text, [
      { day: "2026-10-13", line: "![[Daily/2026-10-13#^c]]" },
    ]) as string;
    // The id stays on the entry it was written after, not the new one below it.
    expect(out.indexOf("#^b]]")).toBeLessThan(out.indexOf("^entry-link"));
    expect(out.indexOf("^entry-link")).toBeLessThan(out.indexOf("#^c]]"));
    expect(out.endsWith("![[Daily/2026-10-13#^c]]\n")).toBe(true);
    expect(withoutEntries("Gripper.md", out, ["Daily/2026-10-13#^c"]).text).toBe(text);
  });
});

describe("where a paragraph will appear (docs/where-it-belongs-plan.md, item 2)", () => {
  it("a new section, the top for the latest day, below for an earlier one, and whether its heading is new", async () => {
    const { placeOf } = await import("./plan.ts");
    expect(placeOf(sectionOf("Gripper.md", "# Gripper\n\nMine.\n"), "2026-10-16")).toEqual({
      where: "new section",
      heading: "Friday, 16 October 2026",
      newHeading: true,
    });
    const owned = sectionOf(
      "Gripper.md",
      OWNED(
        "### Thursday, 15 October 2026\n\n![[Daily/2026-10-15#^a]]\n\n### Tuesday, 13 October 2026\n\n![[Daily/2026-10-13#^b]]",
      ),
    );
    expect(placeOf(owned, "2026-10-16")).toEqual({
      where: "top",
      heading: "Friday, 16 October 2026",
      newHeading: true,
      below: "Thursday, 15 October 2026",
    });
    expect(placeOf(owned, "2026-10-15")).toEqual({
      where: "top",
      heading: "Thursday, 15 October 2026",
      newHeading: false,
      below: "Tuesday, 13 October 2026",
    });
    expect(placeOf(owned, "2026-10-14")).toEqual({
      where: "below",
      heading: "Wednesday, 14 October 2026",
      newHeading: true,
      above: "Thursday, 15 October 2026",
      below: "Tuesday, 13 October 2026",
    });
    expect(placeOf(owned, "2026-10-13").where).toBe("below");
    // Written oldest first, as before 25 October 2026: the latest day still goes to the top.
    const old = sectionOf(
      "Gripper.md",
      OWNED(
        "### Tuesday, 13 October 2026\n\n![[Daily/2026-10-13#^b]]\n\n### Thursday, 15 October 2026\n\n![[Daily/2026-10-15#^a]]",
      ),
    );
    expect(placeOf(old, "2026-10-15").where).toBe("top");
    expect(placeOf(old, "2026-10-13").where).toBe("below");
  });
});

describe("notes other tools wrote (Codex's recheck of a-bom-private, 12 December 2026)", () => {
  const add = [{ day: "2026-12-02", line: "![[Daily/2026-12-02#^e1]]" }];
  it.each(["Body.\r", "One.\rTwo.\r\r", "Body.\r\n"])(
    "an echo added and taken away leaves every byte: %j",
    (text) => {
      const out = withEntries("Gripper.md", text, add) as string;
      expect(sectionOf("Gripper.md", out).kind).toBe("owned");
      expect(withoutEntries("Gripper.md", out, ["Daily/2026-12-02#^e1"]).text).toBe(text);
    },
  );
  it.each(["{title: Hello, color: blue}", "&root {title: Hello, tags: [health]}", "null", "~"])(
    "properties a line cannot be put into: the note is left, with no error: %s",
    (yaml) => {
      expect(withEntries("Gripper.md", `---\n${yaml}\n---\nBody.\n`, add)).toBeUndefined();
    },
  );
});

describe("a note that starts with a byte order mark (Codex's review of e-bom-offsets)", () => {
  const add = [{ day: "2026-12-02", line: "![[Daily/2026-12-02#^e1]]" }];
  it("a first section puts the record after the mark, where the parser reads properties", () => {
    const out = withEntries("Gripper.md", "\uFEFFMy gripper notes.\n", add) ?? "";
    expect(
      out.startsWith(
        "\uFEFF---\ndays_section: Echoes from your daily notes\n---\n\nMy gripper notes.\n",
      ),
    ).toBe(true);
    expect(out.indexOf("\uFEFF", 1)).toBe(-1);
    expect(sectionOf("Gripper.md", out).kind).toBe("owned");
  });
  it("properties already there take the record inside their block, the mark kept", () => {
    const out =
      withEntries("Gripper.md", "\uFEFF---\ntags: [arm]\n---\nMy gripper notes.\n", add) ?? "";
    expect(
      out.startsWith(
        "\uFEFF---\ntags: [arm]\ndays_section: Echoes from your daily notes\n---\nMy gripper notes.\n",
      ),
    ).toBe(true);
    expect(out.indexOf("\uFEFF", 1)).toBe(-1);
  });
  it("taking the last entry away takes the record away and keeps the mark", () => {
    const text = "\uFEFF---\ntags: [arm]\n---\nMy gripper notes.\n";
    const out = withEntries("Gripper.md", text, add) ?? "";
    expect(withoutEntries("Gripper.md", out, ["Daily/2026-12-02#^e1"]).text).toBe(text);
  });
});
