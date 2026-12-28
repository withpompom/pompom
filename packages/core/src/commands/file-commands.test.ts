import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VaultHistory } from "../history/history.ts";
import { PROBLEM_HIDDEN } from "../settings/show.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let ctx: Context;
const NOW = Date.UTC(2026, 9, 6, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const has = (path: string) => existsSync(join(vault, path));
const h = (s: string) => sha256(Buffer.from(s));

/** Run a command as the CLI would, in a fresh context so the index is current. */
async function run(name: string, input: Record<string, unknown>, o: { client?: "browser" } = {}) {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, ...o });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input)) as Promise<Record<string, unknown>>;
}

/** A restore as the terminal makes it: once to see the base, nothing written, then with it. */
async function approve(name: string, input: Record<string, unknown>) {
  const seen = (await run(name, input)) as { written: boolean; base: string };
  expect(seen.written).toBe(false);
  return run(name, { ...input, base: seen.base });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-files-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => {
  ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("creating and writing", () => {
  it("creates a note with an id, and never over one that exists", async () => {
    const r = await run("note new", { name: "Robot arm", folder: "Projects", text: "Grippers." });
    expect(r.path).toBe("Projects/Robot arm.md");
    expect(read("Projects/Robot arm.md")).toMatch(/^---\nid: [0-9a-z]{10}\n---\n\nGrippers\.$/);
    await expect(run("note new", { name: "Robot arm", folder: "Projects" })).rejects.toThrow(
      /There is already a note called "Robot arm"/,
    );
  });

  // Spelt the same a folder is refused as not a plain file; a disk that ignores case comes here.
  it.skipIf(process.platform === "linux")(
    "says a folder is there when one differs only in capitals, and gives no note to open",
    async () => {
      mkdirSync(join(vault, "ARCHIVE.md"));
      const refused = await run("note new", { name: "Archive" }).catch((e) => e);
      expect(refused.message).toMatch(/There is already a folder called "ARCHIVE\.md"/);
      expect(refused.data?.path).toBeUndefined();
    },
  );

  it("writes into a folder typed in another case as the disk spells it (3 November 2026)", async () => {
    await run("note new", { name: "First", folder: "Project/RBN" });
    const r = await run("note new", { name: "Second", folder: "project/rbn/New part" });
    expect(r.path).toBe("Project/RBN/New part/Second.md");
    expect(read("Project/RBN/New part/Second.md")).toContain("id:");
    // A folder named on disk in another Unicode form (decomposed, as some Macs and syncs write).
    mkdirSync(join(vault, "Cafe\u0301"));
    put("Cafe\u0301/a.md", "a\n");
    const u = await run("note new", { name: "Third", folder: "Caf\u00e9" });
    expect(u.path).toBe("Cafe\u0301/Third.md");
  });

  // Look-alikes (Codex, 4 and 9 December 2026): a folder is spelt as on disk only across case and
  // Unicode form, never across a look-alike such as a dotless ı; the look-alike is refused as a clash.
  it("never writes into a public look-alike of Private, a dotless Prıvate", async () => {
    mkdirSync(join(vault, "Pr\u0131vate"));
    put("Pr\u0131vate/open.md", "open\n");
    await expect(
      run("note new", { name: "Secret", folder: "Private", text: "Mine." }),
    ).rejects.toThrow(/Pr\u0131vate/);
    expect(existsSync(join(vault, "Pr\u0131vate", "Secret.md"))).toBe(false);
  });

  it("never writes words typed for a look-alike into the real Private folder", async () => {
    put("Private/old.md", "old\n");
    await expect(run("note new", { name: "Open", folder: "pr\u0131vate" })).rejects.toThrow(
      /Private/,
    );
    expect(existsSync(join(vault, "Private", "Open.md"))).toBe(false);
  });

  it("refuses a look-alike of any folder rather than writing into it", async () => {
    // No Private folder involved, so only the spelling as on disk is judged, not the Private guard.
    mkdirSync(join(vault, "Tr\u0131p"));
    put("Tr\u0131p/a.md", "a\n");
    await expect(run("note new", { name: "Plan", folder: "Trip" })).rejects.toThrow(/Tr\u0131p/);
    expect(existsSync(join(vault, "Tr\u0131p", "Plan.md"))).toBe(false);
  });

  it("refuses names links cannot carry, and hidden folders", async () => {
    for (const name of ["a/b", "a#b", "a|b", "[x]", ".hidden", ""])
      await expect(run("note new", { name }), name).rejects.toThrow();
    await expect(run("note new", { name: "x", folder: ".git" })).rejects.toThrow();
  });

  it("gives new notes, folders and attachments names every system can open (D7)", async () => {
    for (const name of ["CON", "nul", "Draft."])
      await expect(run("note new", { name }), name).rejects.toThrow(/Windows keeps|end with a dot/);
    await expect(run("note new", { name: "x", folder: "Projects/Aux" })).rejects.toThrow(
      process.platform === "win32"
        ? /A folder name cannot be "Aux"|Windows cannot open/
        : /A folder name cannot be "Aux"/,
    );
    expect(has("Projects")).toBe(false);
    // A folder already there with such a name is left alone, and can be written in.
    // Windows cannot represent a folder ending in a dot as that name.
    if (process.platform !== "win32") {
      mkdirSync(join(vault, "Old."));
      expect((await run("note new", { name: "Kept", folder: "Old." })).path).toBe("Old./Kept.md");
    }
    const data = Buffer.from([1]).toString("base64");
    expect((await run("attach", { name: "con.png", data })).path).toBe("Attachments/_con.png");
    expect((await run("attach", { name: ".hidden?.png", data })).path).toBe(
      "Attachments/hidden-.png",
    );
    await expect(run("attach", { name: "a.png", data, folder: "LPT1" })).rejects.toThrow(
      process.platform === "win32" ? /Windows cannot open/ : /cannot be "LPT1"/,
    );
    put("A.md", "a\n");
    await expect(run("note rename", { note: "A", name: "aux" })).rejects.toThrow(/Windows keeps/);
    await expect(run("note move", { note: "A", folder: "New/Prn" })).rejects.toThrow(
      process.platform === "win32" ? /Windows cannot open/ : /cannot be "Prn"/,
    );
    expect(has("A.md")).toBe(true);
    // A folder differing only in case is not made beside one that is there, on any disk: the note
    // goes in the one there, as the disk spells it (3 November 2026).
    put("Projects/a.md", "a\n");
    expect((await run("note new", { name: "x", folder: "projects" })).path).toBe("Projects/x.md");
    expect(readdirSync(vault).filter((n) => n.toLowerCase() === "projects")).toEqual(["Projects"]);
  });

  // Windows cannot create the reserved device names this Unix compatibility case preserves.
  it.skipIf(process.platform === "win32")(
    "leaves names other systems cannot take usable when they are already there (D7)",
    async () => {
      put("CON.md", "c\n");
      put("Old./x.md", "x\n");
      await run("note rename", { note: "CON.md", name: "Console" });
      expect(read("Console.md")).toBe("c\n");
      await run("note move", { note: "Old./x.md", folder: "" });
      expect(read("x.md")).toBe("x\n");
      await run("note move", { note: "x.md", folder: "Old." });
      expect(read("Old./x.md")).toBe("x\n");
    },
  );

  it("writes only over the version the caller read", async () => {
    put("A.md", "one\n");
    await run("note write", { note: "A", text: "two\n", expected: h("one\n") });
    expect(read("A.md")).toBe("two\n");
    await expect(run("note write", { note: "A", text: "x", expected: h("one\n") })).rejects.toThrow(
      /changed since/,
    );
  });

  it("goes on from its own save tried before, its answer lost, and never from another's of the same words", async () => {
    const mine = "0".repeat(32);
    const other = "1".repeat(32);
    let attempt = 0;
    const write = (text: string, over: string, save?: string) =>
      run("note write", {
        note: "A",
        text,
        expected: h(over),
        ...(save ? { save, attempt: ++attempt } : {}),
      });
    put("A.md", "one\n");
    await write("two\n", "one\n", mine);
    // The answer lost: the same save again, with the words as they are by now.
    await write("three\n", "one\n", mine);
    expect(read("A.md")).toBe("three\n");
    // Typed back to the version it was read at.
    await write("one\n", "one\n", mine);
    expect(read("A.md")).toBe("one\n");
    // Another window saved the very words of a try of mine that never came.
    await write("two\n", "one\n", other);
    await expect(write("one\n", "one\n", mine)).rejects.toThrow(/changed since/);
    expect(read("A.md")).toBe("two\n");
    // Another app wrote over mine; so did a command of Pompom's, back to my very words.
    await write("four\n", "two\n", mine);
    put("A.md", "elsewhere\n");
    await expect(write("five\n", "two\n", mine)).rejects.toThrow(/changed since/);
    await write("six\n", "elsewhere\n", mine);
    await write("seven\n", "six\n");
    await write("six\n", "seven\n");
    await expect(write("eight\n", "elsewhere\n", mine)).rejects.toThrow(/changed since/);
    expect(read("A.md")).toBe("six\n");
  });

  it("a named save tried again never goes over another file, a later try, or the same words written by another app", async () => {
    const save = "0".repeat(32);
    const write = (note: string, text: string, over: string, attempt: number) =>
      run("note write", { note, text, expected: h(over), save, attempt });
    put("One.md", "a\n");
    put("Two.md", "a\n");
    await write("One", "b\n", "a\n", 1);
    // The same name, and another file that came to hold the same words.
    put("Two.md", "b\n");
    await expect(write("Two", "c\n", "a\n", 2)).rejects.toThrow(/changed since/);
    // An earlier try, held up on its way, after a later one was made: also back at the first words.
    await write("One", "c\n", "a\n", 3);
    await expect(write("One", "b\n", "a\n", 2)).rejects.toThrow(/changed since/);
    await write("One", "a\n", "a\n", 4);
    await expect(write("One", "b\n", "a\n", 2)).rejects.toThrow(/changed since/);
    // Two tries under one number: which came first cannot be told, so nothing is written over.
    await expect(write("One", "b\n", "a\n", 4)).rejects.toThrow(/changed since/);
    expect(read("One.md")).toBe("a\n");
    // Another app wrote over it and then put the very same words back: its file, not this save's.
    await write("One", "d\n", "a\n", 5);
    put("One.md", "elsewhere\n");
    put("One.md", "d\n");
    // Windows may date two writes this close the same: theirs is a later one.
    const later = new Date(Date.now() + 5000);
    utimesSync(join(vault, "One.md"), later, later);
    await expect(write("One", "e\n", "a\n", 6)).rejects.toThrow(/changed since/);
    expect(read("One.md")).toBe("d\n");
    expect(read("Two.md")).toBe("b\n");
  });

  it("appends a paragraph, and to today's daily note, creating it", async () => {
    put("A.md", "first\n\n\n");
    await run("note append", { note: "A.md", text: "second" });
    expect(read("A.md")).toBe("first\n\n\nsecond\n"); // the note's own blank lines stay
    await run("daily append", { text: "A thought" });
    expect(read("Daily/2026-10-06.md")).toMatch(/^---\nid: \w+\n---\n\nA thought\n$/);
    await run("daily append", { text: "Another" });
    expect(read("Daily/2026-10-06.md")).toMatch(/A thought\n\nAnother\n$/);
  });

  it("a paragraph asked for twice under one name is in the day once", async () => {
    const once = "0b0e1f2a-1111-4222-8333-444455556666";
    await run("daily append", { text: "Left behind", date: "2026-10-06", once });
    await run("daily append", { text: "Left behind", date: "2026-10-06", once });
    const day = "Daily/2026-10-06.md";
    expect(read(day)).toMatch(/^---\nid: \w+\n---\n\nLeft behind\n$/);
    const second = "0b0e1f2a-1111-4222-8333-444455557777";
    const r = await run("daily append", { text: "Left behind", date: "2026-10-06", once: second });
    expect(read(day)).toMatch(/Left behind\n\nLeft behind\n$/);
    // Changed since, by anyone: still not added again.
    put(day, `${read(day)}\nMore\n`);
    const again = await run("daily append", {
      text: "Left behind",
      date: "2026-10-06",
      once: second,
    });
    expect(again.path).toBe(r.path);
    expect(read(day).match(/Left behind/g)).toHaveLength(2);
  });

  describe("a paragraph asked for again under its name", () => {
    const day = "Daily/2026-10-06.md";
    const once = "0b0e1f2a-1111-4222-8333-444455558888";
    const ask = (more: Record<string, unknown> = {}) =>
      run("daily append", { text: "Left behind", date: "2026-10-06", once, ...more });
    /** Asked with something happening at a step of the write. */
    const askWith = async (at: (step: string, path: string) => void, client?: "browser") => {
      ctx?.close();
      const cacheDir = join(dir, "cache");
      const writer = new VaultWriter(new Vault(vault), cacheDir, { at });
      ctx = new Context({ vault, cacheDir, now: NOW, writer, ...(client ? { client } : {}) });
      const command = COMMANDS.find((c) => c.name === "daily append");
      return command?.run(
        ctx,
        command.input.parse({ text: "Left behind", date: "2026-10-06", once }),
      );
    };
    const times = () => read(day).split("Left behind").length - 1;
    const set = (state: string) =>
      ctx.writer().records.db.prepare("update changes set state = ?").run(state);

    it("is added after a write that failed and was taken back", async () => {
      put(day, "Words\n");
      await expect(
        askWith((step, path) => {
          if (step === "before-rename" && path === day) throw new Error("The disk is full");
        }),
      ).rejects.toThrow(/disk is full/);
      expect(read(day)).toBe("Words\n");
      expect(
        ctx
          .writer()
          .changesKeyed("daily-append:")
          .map((c) => c.state),
      ).toEqual(["reversed"]);
      await ask();
      expect(read(day)).toBe("Words\n\nLeft behind\n");
    });

    it("is finished, and not added beside, when its write stopped once it was recorded", async () => {
      put(day, "Words\n");
      let stopped = 0;
      await askWith((step) => {
        if (step === "journal-recorded" && stopped++ === 0) throw new Error("stopped");
      });
      expect(stopped).toBeGreaterThan(0);
      expect(read(day)).toBe("Words\n\nLeft behind\n");
      await ask();
      expect(times()).toBe(1);
    });

    it("is added again after an undo, since it is not in the day", async () => {
      await ask();
      const id = ctx.writer().changesKeyed("daily-append:")[0]?.id as number;
      ctx.writer().undoChange(id, "you");
      expect(has(day)).toBe(false);
      await ask();
      await ask();
      expect(times()).toBe(1);
    });

    it("is said to be in when the disk had not confirmed it, and not added twice", async () => {
      await ask();
      set("open");
      await ask();
      expect(times()).toBe(1);
    });

    it("is in, or refused, as the note itself says when another app wrote it in the same moment", async () => {
      put(day, "Words\n");
      const theirs = (text: string) => (step: string, path: string) => {
        if (step === "renamed" && path === day) put(day, text);
      };
      const r = await askWith(theirs("Words\n\nLeft behind\n\nTheirs\n"));
      expect(r).toMatchObject({ changedAfter: true });
      expect(await ask()).toMatchObject({ changedAfter: true });
      expect(times()).toBe(1);
      // Gone from the note: refused, so whoever asked keeps the words.
      put(day, "Words\n\nTheirs\n");
      await expect(ask()).rejects.toThrow(/so they were not/);
    });

    it("is judged by whole lines, never by part of another app's words", async () => {
      put(day, "Words\n");
      await expect(
        askWith((step, path) => {
          if (step === "renamed" && path === day) put(day, "Words\n\nNot Left behindhand\n");
        }),
      ).rejects.toThrow();
      await expect(ask()).rejects.toThrow(/so they were not/);
    });

    it("is added again after an undo, also beside a copy another app kept: twice, never lost", async () => {
      put(day, "Words\n");
      await askWith((step, path) => {
        if (step === "renamed" && path === day) put(day, "Words\n\nLeft behind\n\nTheirs\n");
      });
      set("reversed");
      await ask();
      await ask();
      expect(times()).toBe(2);
    });

    it("is said to be in though the note cannot be read just now", async () => {
      await ask();
      const words = read(day);
      rmSync(join(vault, day));
      mkdirSync(join(vault, day));
      expect((await ask()).path).toBe(day);
      rmSync(join(vault, day), { recursive: true });
      put(day, words);
      expect(times()).toBe(1);
    });

    /** Its first ask failed before the note was written, and was taken back. */
    const failsFirst = () =>
      expect(
        askWith((step, path) => {
          if (step === "before-rename" && path === day) throw new Error("The disk is full");
        }),
      ).rejects.toThrow(/disk is full/);

    it("counts words that stand twice in a row, so a line put between them is not the new ones", async () => {
      put(day, "Left behind\nLeft behind\n");
      await failsFirst();
      put(day, "Left behind\n\nLeft behind\n");
      await ask();
      expect(times()).toBe(3);
    });

    it("never takes the same words, added in a longer paragraph under another name, for its own", async () => {
      put(day, "Words\n");
      await failsFirst();
      await ask({ once: "0b0e1f2a-1111-4222-8333-000000000002", text: "Left behind\nAnd more\n" });
      await ask();
      await ask();
      expect(read(day)).toBe("Words\n\nLeft behind\nAnd more\n\nLeft behind\n");
    });

    it("is refused, never said to be in, when the note is not saved as UTF-8 since", async () => {
      put(day, "Words\n");
      const text = "caf\ufffd";
      ctx?.close();
      const cacheDir = join(dir, "cache");
      const at = (step: string) => {
        if (step === "before-rename") throw new Error("The disk is full");
      };
      ctx = new Context({
        vault,
        cacheDir,
        now: NOW,
        writer: new VaultWriter(new Vault(vault), cacheDir, { at }),
      });
      const command = COMMANDS.find((c) => c.name === "daily append");
      const input = command?.input.parse({ text, date: "2026-10-06", once });
      expect(() => command?.run(ctx, input)).toThrow(/disk is full/);
      writeFileSync(join(vault, day), Buffer.from("Words\ncaf\u00e9\n", "latin1"));
      await expect(ask({ text })).rejects.toThrow(/UTF-8/);
    });

    it("is asked for again later, not refused, while only the note can say and it cannot be read", async () => {
      put(day, "Words\n");
      await askWith((step, path) => {
        if (step === "renamed" && path === day) put(day, "Words\n\nLeft behind\n\nTheirs\n");
      });
      const now = read(day);
      rmSync(join(vault, day));
      mkdirSync(join(vault, day));
      await expect(ask()).rejects.toMatchObject({ code: "failed", data: { ask: "again" } });
      rmSync(join(vault, day), { recursive: true });
      put(day, now);
      await ask();
      expect(times()).toBe(1);
    });

    it("is not written beside itself when the note changes between the look and the write", async () => {
      put(day, "Words\n");
      await failsFirst();
      ctx?.close();
      ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
      const writer = ctx.writer();
      const look = writer.read.bind(writer);
      let reads = 0;
      // Another app brings back the version that has them, once the command has read the other.
      vi.spyOn(writer, "read").mockImplementation((p) => {
        const bytes = look(p);
        if (reads++ === 0) put(day, "Words\n\nLeft behind\n");
        return bytes;
      });
      const command = COMMANDS.find((c) => c.name === "daily append");
      await Promise.resolve()
        .then(() =>
          command?.run(ctx, command.input.parse({ text: "Left behind", date: "2026-10-06", once })),
        )
        .catch(() => {});
      expect(times()).toBe(1);
    });

    it("needs its day, so one asked again past midnight is not in two", async () => {
      await expect(run("daily append", { text: "Left behind", once })).rejects.toThrow(/--date/);
      expect(has(day)).toBe(false);
    });

    it("keeps a first line's indentation in a day it makes", async () => {
      await ask({ text: "\n    code\n" });
      await run("daily append", { text: "    code", date: "2026-10-08" });
      expect(read(day)).toMatch(/\n\n {4}code\n$/);
      expect(read("Daily/2026-10-08.md")).toMatch(/\n\n {4}code\n$/);
    });

    it("a name stands for one day and one text", async () => {
      await ask();
      await ask({ text: "Other words" });
      await ask({ date: "2026-10-07" });
      expect(read(day)).toMatch(/Left behind\n\nOther words\n$/);
      expect(read("Daily/2026-10-07.md")).toContain("Left behind");
    });
  });

  it("attaches bytes, never over an existing file", async () => {
    const data = Buffer.from([1, 2, 3]).toString("base64");
    expect((await run("attach", { name: "a.png", data })).path).toBe("Attachments/a.png");
    expect((await run("attach", { name: "a.png", data })).path).toBe("Attachments/a 2.png");
    expect(readFileSync(join(vault, "Attachments/a 2.png"))).toEqual(Buffer.from([1, 2, 3]));
  });
});

describe("a note whose bytes are not UTF-8 (18 December 2026)", () => {
  const NOT_UTF8: [string, Buffer][] = [
    ["GBK", Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a])],
    ["Latin-1", Buffer.from("Un caf\u00e9 cr\u00e8me\n", "latin1")],
    ["UTF-16", Buffer.from("\ufeffHello\r\n", "utf16le")],
    ["UTF-16 with no mark", Buffer.from("# Hello\r\n", "utf16le")],
  ];
  const bytesOf = (path: string) => readFileSync(join(vault, path));

  it.each(NOT_UTF8)("is never written over by note write: %s", async (_, bytes) => {
    writeFileSync(join(vault, "Old.md"), bytes);
    await expect(
      run("note write", {
        note: "Old.md",
        text: `${bytes.toString("utf8")}x`,
        expected: sha256(bytes),
      }),
    ).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("UTF-8") });
    expect(bytesOf("Old.md").equals(bytes)).toBe(true);
  });

  it.each(NOT_UTF8)("is never added to by note append or daily append: %s", async (_, bytes) => {
    mkdirSync(join(vault, "Daily"));
    for (const path of ["Old.md", "Daily/2026-10-06.md"]) writeFileSync(join(vault, path), bytes);
    await expect(run("note append", { note: "Old.md", text: "More." })).rejects.toMatchObject({
      code: "refused",
    });
    await expect(run("daily append", { date: "2026-10-06", text: "More." })).rejects.toMatchObject({
      code: "refused",
    });
    // Under a name, as Today asks for words left behind (19 December 2026).
    const once = "0b0e1f2a-1111-4222-8333-444455558888";
    await expect(
      run("daily append", { date: "2026-10-06", text: "More.", once }),
    ).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("UTF-8") });
    expect(bytesOf("Old.md").equals(bytes)).toBe(true);
    expect(bytesOf("Daily/2026-10-06.md").equals(bytes)).toBe(true);
  });

  it("is looked at again after the checkpoint note write waits for", async () => {
    const [, gbk] = NOT_UTF8[0] as [string, Buffer];
    put("Old.md", "Words.\n");
    // Another app puts the bytes the caller read back while the checkpoint before is made.
    const history = { flushDue: async () => writeFileSync(join(vault, "Old.md"), gbk) };
    ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      history: history as unknown as VaultHistory,
    });
    const command = COMMANDS.find((c) => c.name === "note write");
    const input = { note: "Old.md", text: "New.\n", expected: sha256(gbk), checkpoint: true };
    const answer = await Promise.resolve(command?.run(ctx, command.input.parse(input))).catch(
      (e) => e,
    );
    expect(bytesOf("Old.md").equals(gbk)).toBe(true);
    expect(answer).toMatchObject({ code: "refused" });
  });

  it("is not written over when its bytes come back after the command's last look", async () => {
    const [, gbk] = NOT_UTF8[0] as [string, Buffer];
    put("Old.md", "Words.\n");
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    const writer = ctx.writer();
    const look = writer.read.bind(writer);
    // Another app puts the bytes the caller read back once the command has seen the good ones.
    vi.spyOn(writer, "read").mockImplementation((p) => {
      const bytes = look(p);
      writeFileSync(join(vault, "Old.md"), gbk);
      return bytes;
    });
    const command = COMMANDS.find((c) => c.name === "note write");
    const input = { note: "Old.md", text: `${gbk.toString("utf8")}x`, expected: sha256(gbk) };
    const answer = await Promise.resolve()
      .then(() => command?.run(ctx, command.input.parse(input)))
      .catch((e) => e);
    expect(bytesOf("Old.md").equals(gbk)).toBe(true);
    expect(answer).toMatchObject({ code: "refused", message: expect.stringContaining("UTF-8") });
  });

  it("a byte order mark, Windows line endings and Chinese in UTF-8 are written as ever", async () => {
    const text = "\ufeff# \u4f60\u597d\r\n\r\nCaf\u00e9\r\n";
    put("Fine.md", text);
    await run("note write", { note: "Fine.md", text: `${text}x\r\n`, expected: h(text) });
    await run("note append", { note: "Fine.md", text: "More." });
    expect(bytesOf("Fine.md").equals(Buffer.from(`${text}x\r\n\r\nMore.\r\n`))).toBe(true);
  });
});

describe("renaming and moving", () => {
  it("updates every kind of link to the note, and nothing in code", async () => {
    put("Old.md", "# Old\n\n## Part\n\nText. ^b1\n");
    put(
      "A.md",
      [
        "---",
        'related: "[[Old]]"',
        "---",
        "See [[Old]], [[Old#Part]], [[Old#^b1]], [[Old|the old one]] and ![[Old]].",
        'And [a link](Old.md) and [another](<Old.md> "title").',
        "",
        "```",
        "[[Old]] in code stays",
        "```",
        "",
      ].join("\n"),
    );
    const r = await run("note rename", { note: "Old", name: "New name" });
    expect(r.to).toBe("New name.md");
    expect(has("Old.md")).toBe(false);
    expect(read("New name.md")).toBe("# Old\n\n## Part\n\nText. ^b1\n");
    expect(read("A.md")).toBe(
      [
        "---",
        'related: "[[New name]]"',
        "---",
        "See [[New name]], [[New name#Part]], [[New name#^b1]], [[New name|the old one]] and ![[New name]].",
        'And [a link](New%20name.md) and [another](<New%20name.md> "title").',
        "",
        "```",
        "[[Old]] in code stays",
        "```",
        "",
      ].join("\n"),
    );
  });

  it("keeps a link pointing where it did when the new name would capture it", async () => {
    put("Elsewhere/Topic.md", "The other topic.\n");
    put("Top.md", "About [[Topic]].\n");
    put("Draft.md", "My draft.\n");
    // Renaming Draft to Topic, at the top, would make [[Topic]] in Top.md reach it instead.
    const r = await run("note rename", { note: "Draft", name: "Topic" });
    expect(read("Top.md")).toBe("About [[Elsewhere/Topic]].\n");
    expect(r.updated).toEqual([{ path: "Top.md", links: 1 }]);
  });

  it("moves a note to another folder, fixing its own relative links", async () => {
    put("Sub/Thing.md", "A thing.\n");
    put("Note.md", "See [the thing](./Sub/Thing.md) and [[Thing]].\n");
    put("Other.md", "Links to [[Note]].\n");
    await run("note move", { note: "Note", folder: "Deep/Er" });
    expect(read("Deep/Er/Note.md")).toBe("See [the thing](../../Sub/Thing.md) and [[Thing]].\n");
    expect(read("Other.md")).toBe("Links to [[Note]].\n");
  });

  it("renaming keeps inner full-width, double and non-breaking spaces and trims the edges", async () => {
    put("Before.md", "Words kept.\n");
    const name = "World\u3000models  and\u00a0robots";
    const r = await run("note rename", {
      note: "Before.md",
      name: ` \u3000\u00a0${name}\u00a0\u3000 `,
    });
    expect(r.to).toBe(`${name}.md`);
    expect(readdirSync(vault)).toContain(`${name}.md`);
    expect(read(`${name}.md`)).toBe("Words kept.\n");
    expect(has("Before.md")).toBe(false);
  });

  it("renames Chinese names, and leaves links by alias alone", async () => {
    put("世界模型.md", "---\naliases: [world model]\n---\n内容\n");
    put("B.md", "见 [[世界模型]] 和 [[world model]]。\n");
    await run("note rename", { note: "世界模型", name: "世界模型综述" });
    expect(read("B.md")).toBe("见 [[世界模型综述]] 和 [[world model]]。\n");
    expect(has("世界模型综述.md")).toBe(true);
  });

  it("refuses a name that is taken, and changes nothing", async () => {
    put("A.md", "a\n");
    put("B.md", "b and [[A]]\n");
    await expect(run("note rename", { note: "A", name: "B" })).rejects.toThrow(/already exists/);
    expect(read("A.md")).toBe("a\n");
    expect(read("B.md")).toBe("b and [[A]]\n");
  });

  it("renames an attachment and the embeds of it", async () => {
    put("Attachments/pic.png", "png");
    put("N.md", "![[pic.png]] and ![alt](Attachments/pic.png)\n");
    await run("note rename", { note: "Attachments/pic.png", name: "diagram.png" });
    expect(read("N.md")).toBe("![[diagram.png]] and ![alt](Attachments/diagram.png)\n");
  });
});

describe("the trash", () => {
  it("moves a file to the trash, lists it, and puts it back", async () => {
    put("Gone.md", "bye\n");
    const t = await run("note trash", { note: "Gone" });
    expect(has("Gone.md")).toBe(false);
    expect((await run("trash list", {})).deletions).toEqual([
      {
        id: t.id,
        path: "Gone.md",
        deletedAt: NOW,
        private: false,
        folder: false,
        picked: false,
        files: 1,
        notes: 1,
        leaves: NOW + 30 * 86400000,
        kept: 0,
        missing: 0,
        future: false,
        // A single note's title and first words, from the trash's index (trash plan, step 2).
        title: "Gone",
        first: "bye",
      },
    ]);
    await run("trash restore", { id: t.id });
    expect(read("Gone.md")).toBe("bye\n");
    expect(existsSync(join(vault, ".trash", String(t.id)))).toBe(false);
    expect((await run("trash list", {})).deletions).toEqual([]);
  });

  it("remembers a private note as private, by folder or by tag", async () => {
    put("Private/Diary.md", "dear diary\n");
    put("Health.md", "---\ntags: [health/clinic]\n---\nnotes\n");
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    expect((await run("note trash", { note: "Private/Diary" })).private).toBe(true);
    expect((await run("note trash", { note: "Health" })).private).toBe(true);
  });

  it("asks before putting back a note that was private and would be public now (audit, Codex)", async () => {
    put("Health.md", "---\ntags: [health]\n---\nThe result came back high.\n");
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    const t = await run("note trash", { note: "Health" });
    put("pompom.yaml", "version: 1\n");
    await expect(run("trash restore", { id: t.id })).rejects.toThrow(
      /would no longer be kept private/,
    );
    expect(existsSync(join(vault, "Health.md"))).toBe(false);
  });

  it("refuses to put back a trashed note whose saved copy changed (audit, Codex)", async () => {
    put("Kept.md", "as it was\n");
    const t = await run("note trash", { note: "Kept" });
    writeFileSync(join(vault, ".trash", String(t.id), "files", "Kept.md"), "altered\n");
    await expect(run("trash restore", { id: t.id })).rejects.toThrow(/not what was saved/);
  });

  it("refuses to put a file back over one that now exists", async () => {
    put("X.md", "old\n");
    const t = await run("note trash", { note: "X" });
    put("X.md", "new\n");
    await expect(run("trash restore", { id: t.id })).rejects.toThrow(/exists again/);
    expect(read("X.md")).toBe("new\n");
  });

  it("removes deletions older than 30 days, and keeps newer ones", async () => {
    put("Old.md", "o\n");
    put("New.md", "n\n");
    const old = await run("note trash", { note: "Old" });
    // As the CLI does after a command: its change becomes a checkpoint, which history then holds.
    await ctx.finish();
    ctx.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW + 20 * 86400000 });
    const trashNew = COMMANDS.find((c) => c.name === "note trash");
    await trashNew?.run(ctx, { note: "New" });
    await ctx.finish();
    ctx.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW + 31 * 86400000 });
    const purge = COMMANDS.find((c) => c.name === "trash purge");
    expect(await purge?.run(ctx, {})).toEqual({ removed: 1, kept: [], failed: 0 });
    expect(existsSync(join(vault, ".trash", String(old.id)))).toBe(false);
    const list = COMMANDS.find((c) => c.name === "trash list");
    if (!list) throw new Error("no trash list");
    expect(((await list.run(ctx, {})) as { deletions: unknown[] }).deletions).toHaveLength(1);
  });

  it("is never reachable through the ordinary commands", async () => {
    put("Y.md", "y\n");
    const t = await run("note trash", { note: "Y" });
    const inTrash = `.trash/${t.id}/files/Y.md`;
    await expect(
      run("note write", { note: inTrash, text: "x", expected: h("y\n") }),
    ).rejects.toThrow();
    await expect(run("note new", { name: "z", folder: `.trash/${t.id}` })).rejects.toThrow();
  });
});

describe("history", () => {
  it("lists versions, shows one, and puts it back keeping the current one", async () => {
    put("A.md", "one\n");
    await run("note write", { note: "A", text: "two\n", expected: h("one\n") });
    const list = (await run("history list", { note: "A" })) as {
      versions: { id: number; hash: string }[];
    };
    expect(list.versions[0]?.hash).toBe(h("one\n"));
    const id = list.versions[0]?.id as number;
    expect((await run("history show", { id })).text).toBe("one\n");
    await approve("history revert", { note: "A", id });
    expect(read("A.md")).toBe("one\n");
    const after = (await run("history list", { note: "A" })) as { versions: { hash: string }[] };
    expect(after.versions[0]?.hash).toBe(h("two\n"));
  });
});

describe("settings", () => {
  it("shows problems and sets private tags, keeping comments", async () => {
    put("pompom.yaml", "# mine\nversion: 1\ncolour: blue\n");
    expect(((await run("settings show", {})) as { problems: string[] }).problems).toHaveLength(1);
    await run("settings set", { name: "private_tags", value: "#health, money" });
    expect(read("pompom.yaml")).toBe(
      "# mine\nversion: 1\ncolour: blue\nprivate_tags:\n  - health\n  - money\n",
    );
  });
});

describe("settings show <words> (docs/settings-plan.md, section 7)", () => {
  type Shown = {
    settings: Record<string, unknown>;
    problems: string[];
    matches?: { id: string; value?: string; change?: string; address: string; where: string }[];
  };
  const show = async (words?: string) =>
    (await run("settings show", words === undefined ? {} : { words })) as Shown;

  it("answers as before with no words", async () => {
    const r = await show();
    // The terminal without the grant is also told the private tags are hidden from it; where the
    // AGENTS note is comes with every answer (agent guidelines plan, section 6).
    expect(Object.keys(r).sort()).toEqual([
      "guidelines",
      "private_tags_hidden",
      "problems",
      "settings",
    ]);
    expect(Object.keys(await show("  ")).sort()).toEqual([
      "guidelines",
      "private_tags_hidden",
      "problems",
      "settings",
    ]);
  });

  it("lists the rows the words name, with each value and the terminal's command", async () => {
    put("pompom.yaml", "version: 1\ntheme: dark\nenglish: american\n");
    const dark = await show("dark");
    expect(dark.matches?.[0]).toMatchObject({
      id: "theme",
      value: "dark",
      where: "Writing · Appearance",
      change: "pompom settings set theme system|light|dark",
      address: "http://pompom.localhost:4747/#/settings/theme",
    });
    // Its value is matched too, and Chinese finds it.
    expect((await show("american"))?.matches?.map((m) => m.id)).toContain("english");
    expect((await show("深色模式"))?.matches?.map((m) => m.id)).toContain("theme");
    // A row the terminal deliberately cannot change says to change it in Settings.
    const terminal = (await show("terminal private"))?.matches?.find(
      (m) => m.id === "terminal-private",
    );
    expect(terminal?.change).toBe(
      "change it in Settings: http://pompom.localhost:4747/#/settings/terminal-private",
    );
    expect(terminal?.value).toBeUndefined();
    expect((await show("gpu")).matches).toEqual([]);
  });

  it("never matches or shows a word from your dictionary", async () => {
    put("Private/dictionary.txt", "quokka\nzettelkasten\n");
    expect((await show("quokka")).matches).toEqual([]);
    expect(JSON.stringify(await show("dictionary"))).not.toMatch(/quokka|zettelkasten/);
  });

  it("hides the private tags' names from the terminal without the Private grant (1 November 2026)", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health, quincefund]\n");
    const plain = (await show()) as Shown & { private_tags_hidden?: boolean };
    expect(plain.settings.private_tags).toEqual([]);
    expect(plain.private_tags_hidden).toBe(true);
    // Neither matched by name nor shown as a value, and not in the words printed.
    expect((await show("quincefund")).matches).toEqual([]);
    const tags = (await show("private tags")).matches?.find((m) => m.id === "private-tag-list");
    expect(tags?.value).toMatch(/^hidden from the terminal/);
    const command = COMMANDS.find((c) => c.name === "settings show");
    const printed = command?.format?.(plain as never) ?? "";
    expect(printed).toMatch(/private tags: hidden from the terminal/);
    expect(JSON.stringify(await show("private tags"))).not.toMatch(/health|quincefund/);
    // Problems can quote the file (a stray line named like a tag, a parser's message): told in
    // fixed words only, once.
    put("pompom.yaml", "version: 1\nprivate_tags: [health, quincefund]\nquincefund: yes\n");
    expect((await show()).problems).toEqual([PROBLEM_HIDDEN]);
    expect(JSON.stringify(await show("private tags"))).not.toMatch(/quincefund/);
    put("pompom.yaml", "version: 1\nprivate_tags: [quincefund]\nstray: !quincefund!x value\n");
    expect(JSON.stringify(await show())).not.toMatch(/quincefund/);
    put("pompom.yaml", "version: 1\nprivate_tags: [health, quincefund]\n");
    // Pompom's own page sees them.
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
    const page = (await command?.run(ctx, command.input.parse({}))) as Shown;
    expect(page.settings.private_tags).toEqual(["health", "quincefund"]);
  });

  it("is for the terminal and Pompom's own pages only: never a guest, so never an MCP tool", () => {
    const c = COMMANDS.find((x) => x.name === "settings show");
    expect(c?.clients.sort()).toEqual(["browser", "cli"]);
    expect(c?.guest).toBeUndefined();
  });
});

describe("settings: dim_the_rest", () => {
  const shown = async () =>
    (await run("settings show", {})) as { settings: { dim_the_rest: string }; problems: string[] };
  it("is off until set, is written to pompom.yaml by settings set, and is shown", async () => {
    put("pompom.yaml", "# mine\nversion: 1\n");
    expect((await shown()).settings.dim_the_rest).toBe("off");
    await run("settings set", { name: "dim_the_rest", value: "on" });
    expect(read("pompom.yaml")).toBe("# mine\nversion: 1\ndim_the_rest: on\n");
    expect((await shown()).settings.dim_the_rest).toBe("on");
    await run("settings set", { name: "dim_the_rest", value: "off" });
    expect(read("pompom.yaml")).toBe("# mine\nversion: 1\ndim_the_rest: off\n");
    expect((await shown()).settings.dim_the_rest).toBe("off");
  });
  it("reads a hand-edited value, and refuses a value that makes no sense", async () => {
    put("pompom.yaml", "version: 1\ndim_the_rest: on\n");
    expect((await shown()).settings.dim_the_rest).toBe("on");
    await expect(run("settings set", { name: "dim_the_rest", value: "maybe" })).rejects.toThrow(
      /dim_the_rest/,
    );
    expect(read("pompom.yaml")).toBe("version: 1\ndim_the_rest: on\n");
  });
});

describe("settings: emoji_skin_tone (docs/emoji-plan.md, section 4)", () => {
  const shown = async () =>
    (await run("settings show", {})) as { settings: { emoji_skin_tone: string } };
  it("is the default yellow until chosen, written by settings set, and a wrong value falls back", async () => {
    put("pompom.yaml", "version: 1\n");
    expect((await shown()).settings.emoji_skin_tone).toBe("none");
    await run("settings set", { name: "emoji_skin_tone", value: "medium-dark" });
    expect(read("pompom.yaml")).toBe("version: 1\nemoji_skin_tone: medium-dark\n");
    expect((await shown()).settings.emoji_skin_tone).toBe("medium-dark");
    await expect(run("settings set", { name: "emoji_skin_tone", value: "purple" })).rejects.toThrow(
      /emoji_skin_tone/,
    );
    put("pompom.yaml", "version: 1\nemoji_skin_tone: purple\n");
    expect((await shown()).settings.emoji_skin_tone).toBe("none");
  });
});

describe("renaming: the cases Codex found", () => {
  it("rewrites the right link in a note with Windows line endings", async () => {
    put("Old.md", "o\n");
    put("A.md", `${"x\r\n".repeat(9)}\`[[Old]]\` [[Old]]\r\n`);
    await run("note rename", { note: "Old", name: "New" });
    expect(read("A.md")).toBe(`${"x\r\n".repeat(9)}\`[[Old]]\` [[New]]\r\n`);
  });

  it("rewrites a link inside another link's text, and the outer one, each in its place", async () => {
    put("Old.md", "o\n");
    put("A.md", "[![x](Old.md)](Old.md)\n");
    await run("note rename", { note: "Old", name: "LongerName" });
    expect(read("A.md")).toBe("[![x](LongerName.md)](LongerName.md)\n");
  });

  it("works out every property link from the original, so one rewrite never captures another", async () => {
    put("Elsewhere/Topic.md", "t\n");
    put("Old.md", "o\n");
    put("A.md", '---\nrelated: ["[[Old]]", "[[Topic]]"]\n---\nbody\n');
    await run("note rename", { note: "Old", name: "Topic" });
    expect(read("A.md")).toBe('---\nrelated: ["[[Topic]]", "[[Elsewhere/Topic]]"]\n---\nbody\n');
  });

  it("keeps YAML valid whatever the new name, and never reads $ patterns", async () => {
    put("Old.md", "o\n");
    // `other: [[Old]]` without quotes is a list in a list to YAML, not a link, so it stays.
    put("A.md", "---\nrelated: '[[Old]]'\nplain: see [[Old]]\nother: [[Old]]\n---\n");
    await run("note rename", { note: "Old", name: "Bob's" });
    expect(read("A.md")).toBe(
      "---\nrelated: '[[Bob''s]]'\nplain: see [[Bob's]]\nother: [[Old]]\n---\n",
    );
    await run("note rename", { note: "Bob's", name: "$&" });
    expect(read("A.md")).toBe("---\nrelated: '[[$&]]'\nplain: see [[$&]]\nother: [[Old]]\n---\n");
  });

  it("leaves comments, aliases and tags in the properties alone", async () => {
    put("Old.md", "o\n");
    put("A.md", '---\n# see [[Old]]\naliases: ["[[Old]]"]\nrelated: "[[Old]]"\n---\n');
    await run("note rename", { note: "Old", name: "New" });
    expect(read("A.md")).toBe(
      '---\n# see [[Old]]\naliases: ["[[Old]]"]\nrelated: "[[New]]"\n---\n',
    );
  });

  it("keeps links that reach another note by a shared alias reaching it", async () => {
    put("Deep/A.md", "---\naliases: [Topic]\n---\na\n");
    put("Other/B.md", "---\naliases: [Topic]\n---\nb\n");
    put("Other/N.md", "About [[Topic]].\n");
    await run("note move", { note: "Deep/A.md", folder: "Other" });
    expect(read("Other/N.md")).toBe("About [[B]].\n");
  });

  it("changes only the case of a name", async () => {
    put("Notes.md", "n\n");
    put("A.md", "[[Notes]]\n");
    await run("note rename", { note: "Notes", name: "notes" });
    expect(readdirSync(vault).filter((f) => f.toLowerCase() === "notes.md")).toEqual(["notes.md"]);
    expect(read("notes.md")).toBe("n\n");
    expect(read("A.md")).toBe("[[Notes]]\n");
  });

  it("undoes a whole rename as one, and refuses if a file changed since", async () => {
    put("Old.md", "o\n");
    put("A.md", "[[Old]]\n");
    put("B.md", "[[Old]] too\n");
    const r = await run("note rename", { note: "Old", name: "New" });
    await run("change undo", { id: r.change });
    expect(read("Old.md")).toBe("o\n");
    expect(has("New.md")).toBe(false);
    expect(read("A.md")).toBe("[[Old]]\n");
    expect(read("B.md")).toBe("[[Old]] too\n");
    const again = await run("note rename", { note: "Old", name: "New" });
    put("B.md", "changed by hand\n");
    await expect(run("change undo", { id: again.change })).rejects.toThrow(/changed since/);
    expect(read("New.md")).toBe("o\n");
  });

  it("reports what the writer noticed", async () => {
    const r = await run("note new", { name: "Fresh" });
    expect(r.changedAfter).toBe(false);
    expect(r.durable).toBe(true);
  });
});

describe("renaming: Codex's second review", () => {
  it("writes a new name with & so it parses back to that name", async () => {
    put("Old.md", "o\n");
    put("A.md", "[x](Old.md)\n");
    await run("note rename", { note: "Old", name: "A&copy;" });
    expect(read("A.md")).toBe("[x](A%26copy;.md)\n");
    const links = (await run("links", { note: "A&copy;", mentions: false })) as {
      backlinks: { from: string }[];
    };
    expect(links.backlinks.map((b) => b.from)).toEqual(["A.md"]);
  });

  it("rewrites values in nested mappings, never keys", async () => {
    put("Old.md", "o\n");
    put("A.md", '---\nrelated: { "[[Old]]": "[[Old]]" }\n---\n');
    await run("note rename", { note: "Old", name: "New" });
    expect(read("A.md")).toBe('---\nrelated: { "[[Old]]": "[[New]]" }\n---\n');
  });

  it("refuses rather than guess when a link sits in a value YAML shares", async () => {
    put("Old.md", "o\n");
    const text = '---\nsource: &a "[[Old]]"\nrelated: *a\n---\n';
    put("A.md", text);
    await expect(run("note rename", { note: "Old", name: "New" })).rejects.toThrow(
      /could not be updated safely/,
    );
    expect(read("A.md")).toBe(text);
    expect(has("Old.md")).toBe(true);
  });

  it("rewrites property links in a note starting with a byte order mark, the mark kept", async () => {
    // Codex's recheck 2 of e-bom-offsets: the properties were looked for at the very start, so
    // after the mark their links were missed and the whole rename refused.
    put("Old.md", "o\n");
    put("A.md", '\uFEFF---\nrelated: "[[Old]]"\n---\nSee [[Old]].\n');
    await run("note rename", { note: "Old", name: "New" });
    expect(read("A.md")).toBe('\uFEFF---\nrelated: "[[New]]"\n---\nSee [[New]].\n');
  });

  it("rewrites property links after old Mac line endings, every other byte kept", async () => {
    put("Old.md", "o\n");
    put("A.md", '---\rrelated: "[[Old]]"\r---\rbody\r');
    await run("note rename", { note: "Old", name: "New" });
    expect(read("A.md")).toBe('---\rrelated: "[[New]]"\r---\rbody\r');
  });
});

describe("a note starting with a byte order mark keeps its properties, a private tag among them (Codex's recheck 2 of e-bom-offsets, rule 8)", () => {
  it("given an id, the id goes inside its properties after the mark, and it stays private", async () => {
    const { withNoteId } = await import("../vault/settings.ts");
    const { parseNote } = await import("../markdown/parse.ts");
    const marked = "\uFEFF---\ntags: [health]\n---\nMy own words.\n";
    const r = withNoteId(marked, "abc1234567");
    expect(r.text).toBe("\uFEFF---\nid: abc1234567\ntags: [health]\n---\nMy own words.\n");
    expect(parseNote("N.md", r.text).tags).toContain("health");
    // Without properties: the block after the mark, once.
    expect(withNoteId("\uFEFFWords.\n", "abc1234567").text).toBe(
      "\uFEFF---\nid: abc1234567\n---\n\nWords.\n",
    );
  });

  it("given an alias, the alias goes inside its properties after the mark, and it stays private", async () => {
    const { editAliases } = await import("../files/aliases.ts");
    const { parseNote } = await import("../markdown/parse.ts");
    const r = editAliases("\uFEFF---\ntags: [health]\n---\nMy own words.\n", { add: "Mine" });
    expect(r.text).toMatch(
      /^\uFEFF---\ntags: \[ ?health ?\]\naliases:\n {2}- Mine\n---\nMy own words\.\n$/,
    );
    expect(r.text.indexOf("\uFEFF", 1)).toBe(-1);
    expect(r.aliases).toEqual(["Mine"]);
    const parsed = parseNote("N.md", r.text);
    expect(parsed.tags).toContain("health");
    expect(parsed.aliases).toEqual(["Mine"]);
  });
});

describe("appending a paragraph", async () => {
  const { appended } = await import("./file-commands.ts");
  it("keeps the note's text exactly, adding only the breaks it needs", () => {
    expect(appended("", "First.")).toBe("First.\n");
    expect(appended("One.", "Two.")).toBe("One.\n\nTwo.\n");
    expect(appended("One.\n", "Two.")).toBe("One.\n\nTwo.\n");
    expect(appended("One.\n\n", "Two.")).toBe("One.\n\nTwo.\n");
    // A hard break at the end of the note, and trailing blank lines, are not the command's to remove.
    expect(appended("Line with a break  \n\n\n", "Two.")).toBe("Line with a break  \n\n\nTwo.\n");
  });
  it("keeps the new text's indentation, dropping only blank lines around it", () => {
    expect(appended("One.\n", "\n\n    code line\n    more\n\n")).toBe(
      "One.\n\n    code line\n    more\n",
    );
  });
  it("uses the note's own line ending", () => {
    expect(appended("One.\r\n", "Two.")).toBe("One.\r\n\r\nTwo.\r\n");
    expect(appended("One.\r", "Two.")).toBe("One.\r\rTwo.\r");
  });
});

describe("keeping a version without saving it", () => {
  it("puts it in recent saves, leaves the note as it is, and never lets it expire with the rest", async () => {
    put("Kept.md", "On disk.\n");
    const r = (await run("note keep", { note: "Kept.md", text: "Set aside.\n" })) as {
      version: number;
    };
    expect(read("Kept.md")).toBe("On disk.\n");
    const { allows } = await import("./registry.ts");
    const { noteKeep } = await import("./file-commands.ts");
    expect(allows(noteKeep, "browser")).toBe(true);
    expect(r.version).toBeGreaterThan(0);
  });
});

describe("the days with a daily note", () => {
  it("lists a month's days that have a note, in order, and nothing else", async () => {
    put("Daily/2026-10-08.md", "x\n");
    put("Daily/2026-10-01.md", "x\n");
    put("Daily/2026-09-30.md", "x\n");
    put("Daily/2026-10-02 copy.md", "x\n");
    const r = (await run("daily list", { month: "2026-10" })) as { days: string[] };
    expect(r.days).toEqual(["2026-10-01", "2026-10-08"]);
  });

  it("says which of them have no words yet: opened, and nothing written", async () => {
    put("Daily/2026-10-01.md", "---\nid: a\n---\n\n");
    put("Daily/2026-10-02.md", "");
    put("Daily/2026-10-03.md", "\uFEFF---\r\nid: a\r\n---\r\n \r\n");
    put("Daily/2026-10-04.md", "---\nid: a\n---\n\nWords.\n");
    // Properties no line closes, a rule, and a long note are no empty day.
    put("Daily/2026-10-05.md", "---\nid: a\n");
    put("Daily/2026-10-06.md", "---\n");
    put("Daily/2026-10-07.md", `${" ".repeat(3000)}\n`);
    const r = (await run("daily list", { month: "2026-10" })) as {
      days: string[];
      blank: string[];
    };
    expect(r.days).toHaveLength(7);
    expect(r.blank).toEqual(["2026-10-01", "2026-10-02", "2026-10-03"]);
  });
});

describe("moving: what it asks first", () => {
  /** The error a run threw, with its code, message and data. */
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => {
        throw new Error("it moved");
      },
      (e: { code: string; message: string; data?: Record<string, string> }) => e,
    );

  it("asks before a move makes a private note public, and moves once accepted", async () => {
    put("Private/Diary.md", "dear diary\n");
    const e = await refusal(run("note move", { note: "Private/Diary.md", folder: "Journal" }));
    expect(e.code).toBe("privacy_change");
    expect(e.message).toMatch(/out of Private, this note will no longer be private/);
    // Where its words may go is named: Claude, through Ask Pompom (29 November 2026).
    expect(e.message).toContain(
      "its words may then be sent to Claude by Ask Pompom, and shown in notifications.",
    );
    expect(e.data?.becomes).toBe("public");
    expect(has("Private/Diary.md")).toBe(true);
    const r = await run("note move", {
      note: "Private/Diary.md",
      folder: "Journal",
      privacy: "accept",
    });
    expect(r.to).toBe("Journal/Diary.md");
    expect(read("Journal/Diary.md")).toBe("dear diary\n");
  });

  it("moves a public note into Private at once, asking nothing, whatever the folder's case (23 November 2026)", async () => {
    put("Plan.md", "a plan\n");
    const r = await run("note move", { note: "Plan", folder: "private/Work" });
    expect(r.to).toBe("private/Work/Plan.md");
    expect(has(r.to)).toBe(true);
    // Moving it back out of Private still asks.
    const e = await refusal(run("note move", { note: r.to, folder: "" }));
    expect(e.code).toBe("privacy_change");
    expect(e.data?.becomes).toBe("public");
    expect(has(r.to)).toBe(true);
  });

  it("asks when a moved private note no longer shows a file of the name its Markdown link has", async () => {
    // The link keeps its own file; the HTML, never rewritten, no longer reaches the one in `Sub`.
    const cases = [
      ["p.png", '[a](./p.png)\n\n<img src="./Sub/p.png">'],
      ["p.png", '![](./p.png)\n\n<a href="./Sub/p.png">b</a>'],
      ["p.csv", '[a](./p.csv)\n\n<a href="./Sub/p.csv">b</a>'],
      ["p.csv", '[a](<./p.csv>)\r\n\r\n<a href="./Sub/p.csv">b</a>'],
      ["p.csv", "[a](./p.csv) [b][r]\n\n[r]: ./Sub/p.csv"],
    ];
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    for (const [i, [file, shown]] of cases.entries()) {
      put(`T${i}/K${i}.md`, `Kept #health\n\n${shown}\n`);
      put(`T${i}/${file}`, "x");
      put(`T${i}/Sub/${file}`, `y${i}`);
      const e = await refusal(run("note move", { note: `T${i}/K${i}.md`, folder: `T${i}/Sub` }));
      expect([shown, e.code]).toEqual([shown, "privacy_change"]);
      expect(has(`T${i}/K${i}.md`)).toBe(true);
    }
    // HTML with the very address the link has reaches the file there: nothing stops being private.
    const both = '<a href="./Sub/q.csv">b</a>\n\n<a href="./q.csv">c</a>';
    put("U/L.md", `Kept #health\n\n[a](./q.csv)\n\n${both}\n`);
    put("U/q.csv", "x");
    put("U/Sub/q.csv", "y");
    await run("note move", { note: "U/L.md", folder: "U/Sub" });
    expect(has("U/Sub/L.md")).toBe(true);
  });

  it("asks when a file moved with a private note takes over the name its picture is shown by", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    for (const [i, shown] of [
      '<img src="p.png">',
      '<img src="./p.png">\n\n<img src="p.png">',
    ].entries()) {
      put(`T${i}/A/K${i}.md`, `Kept #health\n\n${shown.replaceAll("p.png", `p${i}.png`)}\n`);
      put(`T${i}/A/p${i}.png`, `x${i}`);
      put(`T${i}/X/p${i}.png`, `y${i}`);
      const from = [`T${i}/A/K${i}.md`, `T${i}/X/p${i}.png`];
      const e = await refusal(run("files move", { from, to: `T${i}/B` }));
      expect([shown, e.code]).toEqual([shown, "privacy_change"]);
      expect(has(`T${i}/A/K${i}.md`)).toBe(true);
    }
  });

  it("asks when a public note's link, read from its new place, may show a private file", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    // The page reads the whole name; the move reads the link as `chart`, and leaves it as it is.
    put("A/chart#1.png", "x");
    put("B/chart#1.png", "y");
    put("chart.md", "A chart.\n");
    put("A/K.md", "![](chart#1.png)\n\n<a></a>\n");
    put("Kept.md", 'Kept #health\n\n<img src="B/chart%231.png">\n');
    const e = await refusal(run("note move", { note: "A/K.md", folder: "B" }));
    expect(e.code).toBe("privacy_change");
    expect(has("A/K.md")).toBe(true);
    // Undoing a move puts the link back as written, where it now reaches another file.
    put("C/L.md", "[data](./p.csv)\n\n<a></a>\n");
    put("D/p.csv", "x");
    const moved = await run("note move", { note: "C/L.md", folder: "D" });
    put("C/p.csv", "y");
    put("Kept.md", "Kept #health\n\n[data](C/p.csv)\n");
    const back = await refusal(run("change undo", { id: moved.change }));
    expect(back.code).toBe("privacy_change");
    expect(has("D/L.md")).toBe(true);
  });

  it("moves only the version that was seen, when told its hash", async () => {
    put("Papers.md", "passport table\n");
    const seen = h("passport table\n");
    // Replaced since it was shown (another app, a sync): nothing moves, even accepted.
    put("Papers.md", "something else\n");
    const e = await refusal(
      run("note move", { note: "Papers", folder: "Private", privacy: "accept", expected: seen }),
    );
    expect(e.code).toBe("conflict");
    expect(e.message).toMatch(/changed since it was shown/);
    expect(has("Papers.md")).toBe(true);
    // As seen: moved at once, nothing asked going into Private.
    await run("note move", { note: "Papers", folder: "Private", expected: h("something else\n") });
    expect(has("Private/Papers.md")).toBe(true);
  });

  it("asks nothing when a private tag keeps the note private either way", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Clinic.md", "---\ntags: [health/clinic]\n---\nvisit\n");
    await run("note move", { note: "Clinic", folder: "Private" });
    expect(has("Private/Clinic.md")).toBe(true);
    await run("note move", { note: "Private/Clinic.md", folder: "Health" });
    expect(has("Health/Clinic.md")).toBe(true);
  });

  it("asks nothing for a move between public folders, or within Private", async () => {
    put("A.md", "a\n");
    put("Private/B.md", "b\n");
    await run("note move", { note: "A", folder: "Projects" });
    await run("note move", { note: "Private/B.md", folder: "Private/Old" });
    expect(has("Projects/A.md")).toBe(true);
    expect(has("Private/Old/B.md")).toBe(true);
  });

  it("asks before a daily note leaves Daily, and moves once accepted", async () => {
    put("Daily/2026-10-06.md", "- [ ] call the lab\n");
    const e = await refusal(run("note move", { note: "Daily/2026-10-06.md", folder: "Archive" }));
    expect(e.code).toBe("daily_change");
    expect(e.message).toMatch(/no longer that day's note, and its tasks lose their day/);
    expect(has("Daily/2026-10-06.md")).toBe(true);
    await run("note move", { note: "Daily/2026-10-06.md", folder: "Archive", daily: "accept" });
    expect(has("Archive/2026-10-06.md")).toBe(true);
  });

  it("asks only about leaving Daily for a daily note moved into Private", async () => {
    put("Daily/2026-10-07.md", "today\n");
    const first = await refusal(
      run("note move", { note: "Daily/2026-10-07.md", folder: "Private" }),
    );
    expect(first.code).toBe("daily_change");
    await run("note move", { note: "Daily/2026-10-07.md", folder: "Private", daily: "accept" });
    expect(has("Private/2026-10-07.md")).toBe(true);
  });

  it("offers the next free name when the name is taken there, and moves under it", async () => {
    put("Kick-off.md", "mine\n");
    put("Projects/Gripper/Kick-off.md", "theirs\n");
    put("Projects/Gripper/Kick-off 2.md", "also there\n");
    put("Links.md", "See [[Kick-off.md]].\n");
    const e = await refusal(run("note move", { note: "Kick-off.md", folder: "Projects/Gripper" }));
    expect(e.code).toBe("name_taken");
    expect(e.data?.name).toBe("Kick-off 3");
    expect(e.message).toBe(
      "There is already a Kick-off in Projects/Gripper. The next free name is Kick-off 3.",
    );
    const r = await run("note move", {
      note: "Kick-off.md",
      folder: "Projects/Gripper",
      name: "Kick-off 3",
    });
    expect(r.to).toBe("Projects/Gripper/Kick-off 3.md");
    expect(read("Projects/Gripper/Kick-off 3.md")).toBe("mine\n");
    expect(read("Projects/Gripper/Kick-off.md")).toBe("theirs\n");
    expect(read("Links.md")).toBe("See [[Kick-off 3]].\n");
  });

  it("undoes a move as one change", async () => {
    put("Note.md", "n\n");
    put("Other.md", "[[Note]]\n");
    const r = await run("note move", { note: "Note", folder: "Projects/Gripper" });
    expect(has("Projects/Gripper/Note.md")).toBe(true);
    await run("change undo", { id: r.change });
    expect(read("Note.md")).toBe("n\n");
    expect(has("Projects/Gripper/Note.md")).toBe(false);
  });
});

describe("folders to move a note to", () => {
  it("counts the notes in each folder and below, the top included", async () => {
    put("Top.md", "t\n");
    put("Projects/A.md", "a\n");
    put("Projects/Gripper/B.md", "b\n");
    put("Projects/Gripper/C.md", "c\n");
    const r = (await run("folders", {})) as { folders: { path: string; notes: number }[] };
    expect(r.folders).toEqual([
      { path: "", notes: 4 },
      { path: "Projects", notes: 3 },
      { path: "Projects/Gripper", notes: 2 },
    ]);
  });

  it("suggests where linked notes live, and where notes were recently moved", async () => {
    put("Idea.md", "[[Spec]] and [[Parts]]\n");
    put("Lab/Spec.md", "s\n");
    put("Lab/Parts.md", "p and [[Idea]]\n");
    put("Reading/Paper.md", "[[Idea]]\n");
    put("Daily/2026-10-06.md", "[[Idea]] [[Idea]]\n");
    put("Loose.md", "l\n");
    await run("note move", { note: "Loose", folder: "Archive" });
    const r = (await run("folders", { note: "Idea" })) as { recent: string[]; related: string[] };
    expect(r.related).toEqual(["Lab", "Reading"]);
    expect(r.recent[0]).toBe("Archive");
    expect(r.recent).not.toContain("Daily");
  });
});

describe("moving: Codex's review of the questions", () => {
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => {
        throw new Error("it moved");
      },
      (e: { code: string; message: string }) => e,
    );
  /** As run, with a hook that runs while the move waits for the index. */
  async function runWaiting(name: string, input: Record<string, unknown>, meanwhile: () => void) {
    ctx?.close();
    ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      now: NOW,
      settle: async () => meanwhile(),
    });
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    return command.run(ctx, command.input.parse(input));
  }

  it("judges the note as it is after the wait: a private tag removed meanwhile is asked about", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Private/Clinic.md", "Notes #health\n");
    const e = await refusal(
      runWaiting("note move", { note: "Private/Clinic.md", folder: "Journal" }, () =>
        put("Private/Clinic.md", "Notes, untagged\n"),
      ),
    );
    expect(e.code).toBe("privacy_change");
    expect(has("Private/Clinic.md")).toBe(true);
  });

  it("settings that cannot be read: a tagged note leaving Private is asked about, not let through", async () => {
    put("pompom.yaml", "version: [this is not right\n");
    put("Private/Clinic.md", "Notes #health\n");
    const e = await refusal(run("note move", { note: "Private/Clinic.md", folder: "Journal" }));
    expect(e.code).toBe("privacy_change");
    expect(has("Private/Clinic.md")).toBe(true);
  });

  it("a note whose own links change as it moves (deleted here, made there) is judged the same way, and undone the same way", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Private/Other.md", "other\n");
    // A second Other where it goes: its own link must be rewritten to keep its meaning.
    put("Journal/Other.md", "another\n");
    put("Private/Clinic.md", "Notes #health, see [it](Other.md)\n");
    const e = await refusal(
      runWaiting("note move", { note: "Private/Clinic.md", folder: "Journal" }, () =>
        put("Private/Clinic.md", "Notes, untagged, see [it](Other.md)\n"),
      ),
    );
    expect(e.code).toBe("privacy_change");
    expect(has("Private/Clinic.md")).toBe(true);
    // Moved out with its tag (private wherever it goes), then the tag stops being private:
    // undoing would move it back into Private, and that is asked about too.
    put("Private/Clinic.md", "Notes #health, see [it](Other.md)\n");
    const r = (await run("note move", { note: "Private/Clinic.md", folder: "Journal" })) as {
      change: number;
    };
    expect(has("Journal/Clinic.md")).toBe(true);
    // Its own link was rewritten for the new place: the move was a delete and a create.
    expect(readFileSync(join(vault, "Journal/Clinic.md"), "utf8")).toMatch(/Private\/Other/);
    put("pompom.yaml", "version: 1\n");
    // Undoing now makes it private again: done at once, and said (23 November 2026).
    const u = (await run("change undo", { id: r.change })) as { madePrivate?: number };
    expect(u.madePrivate).toBe(1);
    expect(has("Private/Clinic.md")).toBe(true);
  });

  it("undoing a move asks when, by today's settings, moving back makes the note public", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Clinic.md", "Notes #health\n");
    // Already private by its tag: moving into Private asks nothing.
    const r = (await run("note move", { note: "Clinic.md", folder: "Private" })) as {
      change: number;
    };
    // The tag is no longer private; moving back out would make it public.
    put("pompom.yaml", "version: 1\n");
    const e = await refusal(run("change undo", { id: r.change }));
    expect(e.code).toBe("privacy_change");
    expect(has("Private/Clinic.md")).toBe(true);
    await run("change undo", { id: r.change, privacy: "accept" });
    expect(has("Clinic.md")).toBe(true);
  });
});

describe("a note gone while Pompom's own page has it open, and another of its name (12 December 2026)", () => {
  // Both fresh from one template, so the hash the page read is the other note's too.
  const SAME = "# Meeting\n\n## Notes\n";
  const THEIRS = "# Another meeting\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";
  const onScreen = (name: string, input: Record<string, unknown>) =>
    run(name, input, { client: "browser" });
  const codeOf = (p: Promise<unknown>) =>
    p.then(
      () => "it went ahead",
      (e: { code?: string }) => e.code,
    );
  const CASES = [
    ["Meeting.md", "Work/Meeting.md"],
    ["A/Meeting.md", "Old/A/Meeting.md"],
  ] as const;

  for (const [open, other] of CASES) {
    it(`a save to ${open} never goes into ${other}, though its text is the same`, async () => {
      for (const text of [SAME, ""]) {
        put(open, text);
        put(other, text);
        const was = (await onScreen("render", { note: open, target: "app" })) as {
          source: { hash: string };
        };
        rmSync(join(vault, open));
        // The page reads its path again, as it does when it hears the note went.
        expect
          .soft(await codeOf(onScreen("render", { note: open, target: "app" })))
          .toBe("not_found");
        const save = { note: open, text: `${text}My words.\n`, expected: was.source.hash };
        expect(await codeOf(onScreen("note write", save))).toBe("not_found");
        expect(read(other)).toBe(text);
      }
    });

    // Whatever the other note holds: the first five never compared it. The rest are asked as a page
    // whose note held the same text would ask.
    it.each([
      ["note trash", {}],
      ["note rename", { name: "Monday" }],
      ["note move", { folder: "Elsewhere" }],
      ["note append", { text: "My words." }],
      ["note alias", { add: "Standup" }],
      ["table row delete", { line: 3, row: 1, expected: h(THEIRS) }],
      ["margin put-back", { block: "1-1", base: h("x"), since: "a".repeat(40) }],
      ["margin put-back-properties", { fields: ["a"], base: h("x"), since: "a".repeat(40) }],
      ["history restore", { from: "now", part: 1 }],
      ["history reverse", { entry: "now", parts: "all" }],
    ] as const)(`%s for ${open} never reaches ${other}`, async (name, input) => {
      put(open, SAME);
      put(other, THEIRS);
      await onScreen("render", { note: open, target: "app" });
      rmSync(join(vault, open));
      expect.soft(await codeOf(onScreen(name, { note: open, ...input }))).toBe("not_found");
      expect(has(other) && read(other)).toBe(THEIRS);
    });
  }

  it("a note of the same name with one more .md never answers for it", async () => {
    put("Meeting.md.md", SAME);
    const save = { note: "Meeting.md", text: "My words.\n", expected: h(SAME) };
    expect(await codeOf(onScreen("note write", save))).toBe("not_found");
    expect(await codeOf(onScreen("note rename", { note: "Meeting.md", name: "Monday" }))).toBe(
      "not_found",
    );
    expect(read("Meeting.md.md")).toBe(SAME);
  });

  it("a note made this moment, which the index has not read, opens from its file beside its namesake", async () => {
    const path = "Meeting.md";
    put(`Work/${path}`, SAME);
    expect((await onScreen("render", { note: `Work/${path}`, target: "app" })).path).toBe(
      `Work/${path}`,
    );
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "browser" });
    try {
      ctx.index().sync();
      put(path, "Mine.\n");
      const c = COMMANDS.find((x) => x.name === "render") as (typeof COMMANDS)[number];
      const out = (await c.run(ctx, c.input.parse({ note: path, target: "app" }))) as {
        path: string;
        source: { text: string };
      };
      expect([out.path, out.source.text]).toEqual([path, "Mine.\n"]);
    } finally {
      ctx.close();
    }
  });

  it("a title or an alias asked for by a page still finds its note, and says its path", async () => {
    put("Work/Meeting.md", "---\naliases: [Standup]\n---\n\nWords.\n");
    for (const note of ["Meeting", "Standup"])
      expect((await onScreen("render", { note, target: "app" })).path).toBe("Work/Meeting.md");
  });

  // A disk that tells the spellings apart has no such file.
  it.skipIf(process.platform === "linux")(
    "a path spelt in other capitals is the same file, so it is there",
    async () => {
      put("Café.md", SAME);
      const there = read("Café.md") === SAME && has("CAFÉ.md");
      expect(there).toBe(true);
      expect((await onScreen("render", { note: "CAFÉ.md", target: "app" })).path).toBe("Café.md");
    },
  );

  it("a name typed in the terminal is still looked up, with its .md or without", async () => {
    put("Work/Meeting.md", SAME);
    for (const note of ["Meeting", "Meeting.md"]) {
      const was = read("Work/Meeting.md");
      const r = await run("note write", { note, text: `${was}More.\n`, expected: h(was) });
      expect(r.path).toBe("Work/Meeting.md");
    }
  });

  it("a note written a moment ago, not in the index yet, is still found at its path", async () => {
    await onScreen("render", { note: "None.md", target: "app" }).catch(() => undefined);
    put("New.md", SAME);
    const r = await onScreen("note write", { note: "New.md", text: "Mine.\n", expected: h(SAME) });
    expect(r.path).toBe("New.md");
  });
});

describe("undoing a change that made a note private (Desk, 12 December 2026)", () => {
  it("asks for a note moved and rewritten in one change, by the words it goes back to", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("A.md", "Visit.\n");
    put("Other.md", "One.\n");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    const hash = (p: string) => sha256(readFileSync(join(vault, p)));
    const { id } = ctx.writer().change({
      kind: "move",
      author: "you",
      reason: "Move",
      ops: [
        { op: "create", path: "B.md", content: "Visit #health.\n" },
        { op: "delete", path: "A.md", expected: hash("A.md") },
        { op: "write", path: "Other.md", content: "Two.\n", expected: hash("Other.md") },
      ],
    });
    const e = await run("change undo", { id }).then(
      () => undefined,
      (x: { code: string; data?: { token: string } }) => x,
    );
    expect(e?.code).toBe("privacy_change");
    expect(read("B.md")).toBe("Visit #health.\n");
    await run("change undo", { id, privacy: "accept", confirm: e?.data?.token });
    expect(read("A.md")).toBe("Visit.\n");
    expect(read("Other.md")).toBe("One.\n");
  });

  it("asks first, since the note would be public again, and goes ahead once accepted", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Plan.md", "Public words.\n");
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    const { id } = ctx.writer().change({
      kind: "task set",
      author: "pompom",
      reason: "Set",
      ops: [
        {
          op: "write",
          path: "Plan.md",
          content: "Public words.\n\n- [ ] Call #health\n",
          expected: sha256(readFileSync(join(vault, "Plan.md"))),
        },
      ],
    });
    const e = await run("change undo", { id, privacy: "accept", confirm: "not it" }).then(
      () => undefined,
      (x: { code: string; message: string; data?: { token: string } }) => x,
    );
    expect(e?.code).toBe("privacy_change");
    expect(e?.message).toContain("Plan is no longer private");
    expect(read("Plan.md")).toContain("#health");
    await run("change undo", { id, privacy: "accept", confirm: e?.data?.token });
    expect(read("Plan.md")).toBe("Public words.\n");
  });
});
