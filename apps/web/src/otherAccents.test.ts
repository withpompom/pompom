import { describe, expect, test } from "vitest";
import { CommandFailed } from "./api.ts";
import { noteInUsualAccents } from "./otherAccents.ts";
import { atNote, parseRoute } from "./route.ts";

const usual = "Shelf/Café list.md".normalize("NFC");
const apart = usual.normalize("NFD");

const none = () => new CommandFailed({ code: "not_found", message: "There is no note" });

/** A disk that tells the two spellings apart, holding these notes, and what it was asked. */
const disk = (...notes: string[]) => {
  const asked: string[] = [];
  return {
    asked,
    notes,
    ask: async (p: string) => {
      asked.push(p);
      if (!notes.includes(p)) throw none();
      return p;
    },
  };
};

describe("an address with its note's accents written apart", () => {
  test("goes to the note's own address when the note is there under the usual spelling", async () => {
    expect(await noteInUsualAccents(apart, disk(usual).ask)).toBe(usual);
  });

  test("stays when there is none under the usual spelling either", async () => {
    expect(await noteInUsualAccents(apart, disk().ask)).toBeUndefined();
  });

  test("never goes from the usual spelling, so it cannot go round", async () => {
    const d = disk(usual, apart);
    expect(await noteInUsualAccents(usual, d.ask)).toBeUndefined();
    expect(d.asked).toEqual([]);
  });

  test("never goes from a sign that is not an accent apart", async () => {
    expect(await noteInUsualAccents("\u212a.md", disk("K.md").ask)).toBeUndefined();
    const marked = disk("K\u0304 Caf\u00e9.md", "\u212a\u0304 Caf\u00e9.md");
    expect(await noteInUsualAccents("\u212a\u0304 Cafe\u0301.md", marked.ask)).toBe(
      "\u212a\u0304 Caf\u00e9.md",
    );
    const both = disk("K Caf\u00e9.md", "\u212a Caf\u00e9.md");
    expect(await noteInUsualAccents("\u212a Cafe\u0301.md", both.ask)).toBe("\u212a Caf\u00e9.md");
  });

  test("puts Korean and Japanese names together too", async () => {
    for (const name of ["회의록.md", "ガイド.md"])
      expect(await noteInUsualAccents(name.normalize("NFD"), disk(name).ask)).toBe(name);
  });

  test("never goes to another note that answers", async () => {
    expect(await noteInUsualAccents(apart, async () => "Elsewhere/Café list.md")).toBeUndefined();
  });

  test("opens the note asked for when it has come meanwhile", async () => {
    const d = disk(usual);
    const ask = async (p: string) => {
      const answer = await d.ask(p);
      d.notes.push(apart);
      return answer;
    };
    expect(await noteInUsualAccents(apart, ask)).toBe(apart);
  });

  test("never goes to another folder, told apart by its accents alone", async () => {
    const plan = "Café/Plan.md".normalize("NFC");
    expect(await noteInUsualAccents(plan.normalize("NFD"), disk(plan).ask)).toBeUndefined();
  });

  test("a question that fails in passing is not taken for no note", async () => {
    const down = async () => {
      throw new Error("Pompom is restarting");
    };
    await expect(noteInUsualAccents(apart, down)).rejects.toThrow("restarting");
  });

  test("the address keeps its place, its preview and its marks", () => {
    const hash = `#/note/${encodeURIComponent("x.md")}?at=L4&peek=Other.md&hl=beans`;
    expect(parseRoute(atNote(usual, hash))).toEqual({ ...parseRoute(hash), path: usual });
    expect(parseRoute(atNote(usual, "#/live/x.md"))).toEqual({ screen: "note", path: usual });
  });
});
