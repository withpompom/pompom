// Answers beyond File: "Also into" ticked, a question between two notes answered, "Another note…"
// (`file to`), and `file list` (docs/night-filing-plan.md, sections 5, 14 and 17).
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context, type ContextOptions } from "../commands/context.ts";
import { readFeatures } from "../features.ts";
import type { MeaningService } from "../meaning/service.ts";
import { MeaningStore } from "../meaning/store.ts";
import { BGE_M3, modelDirOf } from "../related/model.ts";
import { textHash } from "../related/read.ts";
import { fakeModel } from "../related/testing.ts";
import { FilingStore } from "./store.ts";

let dir: string;
let vault: string;
let ctx: Context;
const NOW = Date.UTC(2026, 9, 16, 12, 0);
/** Night filing's piece on, whatever this machine says. */
// Meaning off unless a test turns it on (on by default from alpha.30).
const ON = { ...readFeatures({}), "night-filing": true, "filing-meaning": false };

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");

// biome-ignore lint/suspicious/noExplicitAny: command outputs vary
type Out = any;
async function run(
  name: string,
  input: Record<string, unknown> = {},
  o: Partial<ContextOptions> = {},
): Promise<Out> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, features: ON, ...o });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input));
}
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("it went ahead");
    },
    (e: { code: string; message: string }) => e,
  );

const GRIPPER = "---\nid: g1\n---\n\n# Gripper\n\nThe soft gripper project.\n";
const ARM = "---\nid: r1\n---\n\nNotes on building the arm.\n";
const WORKSHOP = "# Workshop\n\nWhat the workshop has.\n";
const DAY = "Daily/2026-10-16.md";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-filing-answers-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  put("Gripper.md", GRIPPER);
  put("Robot arm build.md", ARM);
  put("Workshop.md", WORKSHOP);
});
afterEach(() => {
  ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Also into", () => {
  it("is offered unticked, left out of File all, and filed with the passage when ticked", async () => {
    const day = "Fitted [[Gripper]] onto the arm today and it held the cup #robot-arm-build\n";
    put(DAY, day);
    const shown = await run("file run");
    expect(shown.suggestions).toHaveLength(1);
    const s = shown.suggestions[0];
    expect(s.to).toBe("Gripper.md");
    expect(s.also.map((a: { to: string }) => a.to)).toEqual(["Robot arm build.md"]);
    expect(s.also[0].id).not.toBe(s.id);
    // File all answers the suggestion only: the unticked note is not written.
    const all = await run("file accept", { all: true });
    expect(all.filed.map((f: { to: string }) => f.to)).toEqual(["Gripper.md"]);
    expect(read("Robot arm build.md")).toBe(ARM);
    // Ticked afterwards, it is still bound to what was shown and goes in as well.
    const also = await run("file accept", { ids: [s.also[0].id] });
    expect(also.filed.map((f: { to: string }) => f.to)).toEqual(["Robot arm build.md"]);
    const id = s.anchor.id;
    expect(read("Robot arm build.md")).toContain(`![[Daily/2026-10-16#^${id}]]`);
    // One anchor in the day for both notes.
    expect(read(DAY)).toBe(`${day.trimEnd()} ^${id}\n`);
    // Undoing one filing keeps the anchor the other still uses.
    await run("file undo", { change: all.change });
    expect(read("Gripper.md")).toBe(GRIPPER);
    expect(read(DAY)).toBe(`${day.trimEnd()} ^${id}\n`);
    await run("file undo", { change: also.change });
    expect(read(DAY)).toBe(day);
    expect(read("Robot arm build.md")).toBe(ARM);
  });

  it("files the passage and a ticked note together as one change, undone as one", async () => {
    const day = "Fitted [[Gripper]] onto the arm today and it held the cup #robot-arm-build\n";
    put(DAY, day);
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id, s.also[0].id] });
    expect(r.filed).toHaveLength(2);
    expect(r.lapsed).toEqual([]);
    expect(read(DAY)).toBe(`${day.trimEnd()} ^${s.anchor.id}\n`);
    await run("file undo", { change: r.change });
    expect(read(DAY)).toBe(day);
    expect(read("Gripper.md")).toBe(GRIPPER);
    expect(read("Robot arm build.md")).toBe(ARM);
  });
});

describe("a question between two notes", () => {
  it("is answered by a choice's id, filing into that note only", async () => {
    put(DAY, "Talked about [[Gripper]] and [[Robot arm build]] over lunch with the team.\n");
    const shown = await run("file run");
    expect(shown.suggestions).toEqual([]);
    expect(shown.questions).toHaveLength(1);
    const choice = shown.questions[0].choices.find(
      (c: { to: string }) => c.to === "Robot arm build.md",
    );
    // Not part of File all: Pompom does not guess.
    expect((await run("file accept", { all: true })).filed).toEqual([]);
    const r = await run("file accept", { ids: [choice.id] });
    expect(r.filed.map((f: { to: string }) => f.to)).toEqual(["Robot arm build.md"]);
    expect(read("Gripper.md")).toBe(GRIPPER);
  });
});

describe("file to (Another note…)", () => {
  it("files a shown passage into a note the user names instead", async () => {
    const day = "Tried the new fingers on [[Gripper]] today and they held the cup.\n";
    put(DAY, day);
    const s = (await run("file run")).suggestions[0];
    const r = await run("file to", { id: s.id, note: "Workshop" });
    expect(r.filed.map((f: { to: string }) => f.to)).toEqual(["Workshop.md"]);
    expect(read("Workshop.md")).toContain(`![[Daily/2026-10-16#^${s.anchor.id}]]`);
    expect(read("Gripper.md")).toBe(GRIPPER);
    // The suggestion it answered is gone from the card.
    expect((await run("file accept", { ids: [s.id] })).lapsed[0].why).toBe("not shown");
    await run("file undo", { change: r.change });
    expect(read("Workshop.md")).toBe(WORKSHOP);
    expect(read(DAY)).toBe(day);
  });

  it("lapses when the passage's words changed since it was shown", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today and they held the cup.\n");
    const s = (await run("file run")).suggestions[0];
    put(DAY, "Tried the new fingers on [[Gripper]] today and they dropped the cup.\n");
    const r = await run("file to", { id: s.id, note: "Workshop" });
    expect(r.filed).toEqual([]);
    expect(r.lapsed[0].why).toBe("changed");
    expect(read("Workshop.md")).toBe(WORKSHOP);
  });

  it("binds an answer that waited on typing to the note as it was when chosen", async () => {
    const day = "Tried the new fingers on [[Gripper]] today and they held the cup.\n";
    put(DAY, day);
    const s = (await run("file run")).suggestions[0];
    const typing = { typingIn: (p: string[]) => p.filter((x) => x === "Workshop.md") };
    expect((await run("file to", { id: s.id, note: "Workshop" }, typing)).waiting).toEqual([
      "Workshop.md",
    ]);
    // The note changes while it waits; the card asks again, as it does when typing is saved.
    const owned =
      "---\ndays_section: Echoes from your daily notes\n---\n\n# Workshop\n\n## Echoes from your daily notes\n\n### Thursday, 15 October 2026\n\n![[Daily/2026-10-15#^x1]]\n";
    put("Workshop.md", owned);
    const again = await run("file to", { id: s.id, note: "Workshop" });
    expect(again.filed).toEqual([]);
    expect(again.lapsed[0].why).toBe("section");
    expect(read("Workshop.md")).toBe(owned);
  });

  it("never files into the note it suggested once that note's section changed, asked by name", async () => {
    const day = "Tried the new fingers on [[Gripper]] today and they held the cup.\n";
    put(DAY, day);
    const s = (await run("file run")).suggestions[0];
    const owned =
      "---\nid: g1\ndays_section: Echoes from your daily notes\n---\n\n# Gripper\n\n## Echoes from your daily notes\n\n### Thursday, 15 October 2026\n\n![[Daily/2026-10-15#^x1]]\n";
    put("Gripper.md", owned);
    // `file accept` lapses; so does naming the same note.
    const r = await run("file to", { id: s.id, note: "Gripper" });
    expect(r.filed).toEqual([]);
    expect(r.lapsed[0].why).toBe("section");
    expect(read("Gripper.md")).toBe(owned);
  });

  it("from a page, files into the note at that path or none, never another of its name (13 December 2026)", async () => {
    put(DAY, "Fitted [[Gripper]] onto the arm today and it held the cup.\n");
    put("Old/Workshop.md", WORKSHOP);
    const page = { client: "browser" } as const;
    const s = (await run("file run")).suggestions[0];
    rmSync(join(vault, "Workshop.md"));
    const e = await refusal(run("file to", { id: s.id, note: "Workshop.md" }, page));
    expect(e.code).toBe("not_found");
    expect(read("Old/Workshop.md")).toBe(WORKSHOP);
    put("Workshop.md", WORKSHOP);
    const r = await run("file to", { id: s.id, note: "Workshop.md" }, page);
    expect(r.filed.map((f: { to: string }) => f.to)).toEqual(["Workshop.md"]);
    expect(read("Old/Workshop.md")).toBe(WORKSHOP);
  });

  it("never puts a private day's passage into a public note, nor into a daily note", async () => {
    put("Private/Lab.md", "Private lab notes.\n");
    put(DAY, "#secret Tried the new fingers on [[Private/Lab]] today and they held the cup.\n");
    const s = (await run("file run")).suggestions[0];
    expect(s.to).toBe("Private/Lab.md");
    const e = await refusal(run("file to", { id: s.id, note: "Workshop" }));
    expect(e.code).toBe("refused");
    expect(e.message).toContain("private");
    expect(read("Workshop.md")).toBe(WORKSHOP);
    put("Daily/2026-10-15.md", "Yesterday.\n");
    expect((await refusal(run("file to", { id: s.id, note: "Daily/2026-10-15" }))).code).toBe(
      "refused",
    );
    expect((await refusal(run("file to", { id: s.id, note: "Nowhere" }))).code).toBe("not_found");
  });
});

describe("an answer's note", () => {
  it("is the note shown, by its identity: another note put at its path lapses the answer", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today and they held the cup.\n");
    const s = (await run("file run")).suggestions[0];
    // The same path, now another note: same words, no days section in either.
    const other = "---\nid: g2\n---\n\n# Gripper\n\nA different gripper.\n";
    put("Gripper.md", other);
    const r = await run("file accept", { ids: [s.id] });
    expect(r.filed).toEqual([]);
    expect(r.lapsed[0].why).toBe("changed");
    expect(read("Gripper.md")).toBe(other);
  });
});

describe("a filed task", () => {
  it("is filed like a list item, and its entry follows it when it moves to another day", async () => {
    put(DAY, "- [ ] Order the softer fingers for the [[Gripper]] from the usual shop\n");
    const s = (await run("file run")).suggestions[0];
    expect(s.task).toBe(true);
    await run("file accept", { ids: [s.id] });
    const entry = `![[Daily/2026-10-16#^${s.anchor.id}]]`;
    expect(read("Gripper.md")).toContain(entry);
    const hash = createHash("sha256")
      .update(readFileSync(join(vault, DAY)))
      .digest("hex");
    await run("task move", { path: DAY, line: 1, hash, to: "2026-10-19" });
    expect(read("Daily/2026-10-19.md")).toContain(`^${s.anchor.id}`);
    // Under its own date heading still, showing the task where it is now.
    expect(read("Gripper.md")).toContain("### Friday, 16 October 2026");
    expect(read("Gripper.md")).toContain(`![[Daily/2026-10-19#^${s.anchor.id}]]`);
  });
});

describe("Also in, in search", () => {
  it("finds a filed passage once, in its day, with the note it is also in under it", async () => {
    put(DAY, "Tried the marmalade fingers on [[Gripper]] today and they held the cup.\n");
    const s = (await run("file run")).suggestions[0];
    await run("file accept", { ids: [s.id] });
    // A hand-made embed elsewhere is not a filing.
    put("Hand.md", `# Hand\n\n![[Daily/2026-10-16#^${s.anchor.id}]]\n`);
    const found = (await run("search", { query: "marmalade fingers" })).results;
    expect(found.map((r: { path: string }) => r.path)).toEqual([DAY]);
    expect(found[0].alsoIn).toEqual([{ path: "Gripper.md", title: "Gripper", private: false }]);
    // Asked again with nothing changed, a day is not read or parsed again, a block too short to be
    // a passage included (search's 100 ms): the search above read it.
    put("Daily/2026-10-14.md", "Cup. ^s1\n");
    put(
      "Workshop.md",
      "---\ndays_section: Echoes from your daily notes\n---\n\n# Workshop\n\n## Echoes from your daily notes\n\n### Wednesday, 14 October 2026\n\n![[Daily/2026-10-14#^s1]]\n",
    );
    await run("search", { query: "cup" });
    const { filedFrom } = await import("./covered.ts");
    let reads = 0;
    const counted = (p: string) => {
      if (p === "Daily/2026-10-14.md") reads++;
      return read(p);
    };
    expect(filedFrom(ctx.index(), counted, "Daily/2026-10-14.md")[0]?.lines).toEqual([1, 1]);
    filedFrom(ctx.index(), counted, "Daily/2026-10-14.md");
    expect(reads).toBe(0);
    // A result that is not a daily note has none.
    expect(
      (await run("search", { query: "soft gripper project" })).results[0].alsoIn,
    ).toBeUndefined();
  });
});

describe("file list", () => {
  it("names what is waiting and what was filed in the last 7 days", async () => {
    put(
      DAY,
      "Tried the new fingers on [[Gripper]] today.\n\nThe [[Robot arm build]] got its base.\n",
    );
    const shown = await run("file run");
    const first = await run("file list");
    expect(first.run).toBe(shown.run);
    expect(first.waiting.map((w: { to: string }) => w.to).sort()).toEqual([
      "Gripper.md",
      "Robot arm build.md",
    ]);
    const r = await run("file accept", { ids: [shown.suggestions[0].id] });
    const after = await run("file list");
    expect(after.waiting).toHaveLength(1);
    expect(after.filed).toEqual([
      {
        change: r.change,
        at: NOW,
        days: [DAY],
        notes: [r.filed[0].to],
        paragraphs: 1,
        first:
          r.filed[0].to === "Gripper.md"
            ? "Tried the new fingers on Gripper…"
            : "The Robot arm build got its…",
        private: false,
      },
    ]);
  });

  it("counts a change's paragraphs, and gives a single one's first words, never a private one's (plan item 5)", async () => {
    put(
      DAY,
      "Tried the new fingers on [[Gripper]] today and they held.\n\n[[Gripper]] needs a softer tip.\n\n给[[Gripper]]换了更软的指尖，效果好多了，明天再试一次。\n",
    );
    const shown = await run("file run");
    const all = await run("file accept", { all: true, run: shown.run });
    const list = await run("file list");
    const row = list.filed.find((f: { change: number }) => f.change === all.change);
    expect(row.paragraphs).toBe(3);
    expect(row.first).toBeUndefined();
    // One Chinese paragraph alone: its first characters, not the whole line.
    put("Daily/2026-10-15.md", "给[[Gripper]]换了更软的指尖，效果好多了，明天再试一次看看。\n");
    const zh = await run("file run");
    const one = await run("file accept", { ids: [zh.suggestions[0].id] });
    const zrow = (await run("file list")).filed.find(
      (f: { change: number }) => f.change === one.change,
    );
    expect(zrow.paragraphs).toBe(1);
    expect(zrow.first).toBe("给Gripper换了更软的指尖…");
    // A private day: counted, its words never given.
    // A private passage goes only into a private note.
    put("Private/Diary.md", "---\nid: dy1\n---\n\nMy diary.\n");
    put("Daily/2026-10-14.md", "#secret Wrote in [[Diary]] about the secret rig today.\n");
    const pv = await run("file run");
    const pid = pv.suggestions.find((s: { day: string }) => s.day === "2026-10-14")?.id;
    expect(pid).toBeDefined();
    const p1 = await run("file accept", { ids: [pid] });
    const prow = (await run("file list")).filed.find(
      (f: { change: number }) => f.change === p1.change,
    );
    expect(prow.private).toBe(true);
    expect(prow.first).toBeUndefined();
    expect(JSON.stringify(prow)).not.toContain("secret rig");
  });
});

describe("filing's records", () => {
  it("keep showings from a cache made before options were shown", () => {
    const db = new Database(":memory:");
    db.exec(
      "create table filing_shown (id text primary key, run text not null, key text not null, day text not null, day_hash text not null, pos integer not null, passage_hash text not null, block_id text, new_id text, dest text not null, dest_hash text not null, section_hash text not null, at integer not null) without rowid",
    );
    db.prepare(
      "insert into filing_shown values ('a', 'r', 'k', 'd', 'h', 0, 'p', null, 'f-1', 'Gripper.md', 'x', 's', 1)",
    ).run();
    const store = new FilingStore(db);
    expect(store.allShown("r").map((s) => s.id)).toEqual(["a"]);
    expect(store.shown("a")?.option).toBeUndefined();
    // Without the note's identity it was shown with, it can only lapse.
    expect(store.shown("a")?.destId).toBe("");
    expect(store.shown("a")?.byMeaning).toBeUndefined();
    db.close();
  });

  it("keep a Maybe found by meaning out of File all, whoever asks (docs/filing-meaning-plan.md, 2.8)", () => {
    const db = new Database(":memory:");
    const store = new FilingStore(db);
    const one = (id: string, extra: object) => ({
      id,
      run: "r",
      key: `k-${id}`,
      day: "Daily/2026-11-14.md",
      dayHash: "h",
      pos: 0,
      passageHash: "p",
      dest: "Gripper.md",
      destId: "g",
      destHash: "x",
      sectionHash: "s",
      at: 1,
      ...extra,
    });
    store.show([one("link", {}), one("maybe", { byMeaning: true })]);
    expect(store.allShown("r").map((s) => s.id)).toEqual(["link"]);
    expect(store.shownOf("r").map((s) => s.id)).toEqual(["link", "maybe"]);
    expect(store.shown("maybe")?.byMeaning).toBe(true);
    expect(store.shown("link")?.byMeaning).toBeUndefined();
    db.close();
  });
});

describe("a Maybe found by meaning (docs/filing-meaning-plan.md, section 2)", () => {
  const LONG =
    "Spent the afternoon working out why the left finger keeps sliding off the glass jar even with more pressure; the surface may just be too smooth for the silicone we cast.";
  const WITH = { ...ON, "filing-meaning": true };
  const had = BGE_M3.filing;
  beforeEach(() => {
    BGE_M3.filing = { version: "t", directions: { "en>en": { cutoff: 0.5, margin: 0.05 } } };
  });
  afterEach(() => {
    BGE_M3.filing = had;
  });
  const service = (calls: string[][]): MeaningService =>
    ({
      findStored: async (_v: Float32Array, model: string, o?: { skip?: string[] }) => {
        calls.push([model, ...(o?.skip ?? [])]);
        return {
          state: "ready" as const,
          found: [
            { path: "Gripper.md", score: 0.7, line: 1, words: "" },
            { path: "Robot arm build.md", score: 0.4, line: 1, words: "" },
          ],
        };
      },
    }) as unknown as MeaningService;
  /** Every note that may receive, read as it is now, each piece with its vector. */
  const coverNotes = (
    m: MeaningStore,
    gen: number,
    paths = ["Gripper.md", "Robot arm build.md", "Workshop.md"],
  ) => {
    for (const [i, path] of paths.entries()) {
      const hash = `cover-${i}`;
      m.putNote(gen, path, textHash(read(path)), [{ hash, line: 1, words: path }]);
      m.putVec("m/1", hash, Float32Array.of(0, 0, 0, 0, 0, 0, 0, 1));
    }
  };
  const readMeaningOf = (text: string) => {
    const m = new MeaningStore(join(dir, "cache"));
    const gen = m.readingGen("m/1");
    m.complete(gen);
    coverNotes(m, gen);
    m.putPassage("m/1", textHash(text), [Float32Array.of(0.5, 0.5, 0, 0)]);
    m.close();
  };
  const readMeaning = () => readMeaningOf(LONG);
  // The server has the model but no finder to ask: only kept answers, and the count.
  const modelOnly = { status: () => ({ model: "here" }) } as unknown as MeaningService;

  it("says why meaning could not look, never a silent nothing (condition 5, 24 November 2026)", async () => {
    put(DAY, `${LONG}\n`);
    const model = (m: string) => ({ status: () => ({ model: m }) }) as unknown as MeaningService;
    const missing = async (m: string, features = WITH) =>
      (await run("file plan", {}, { features, meaning: model(m) })).meaningMissing;
    expect(await missing("missing")).toBe("file");
    expect(await missing("getting")).toBe("getting");
    expect(await missing("damaged")).toBe("damaged");
    // The model here but nothing read for meaning yet.
    expect(await missing("here")).toBe("reading");
    // Switched off: nothing said.
    expect(await missing("missing", { ...ON, "filing-meaning": false })).toBeUndefined();
    // No setting turns Maybes off (25 November 2026: the Settings row dropped): a key left in
    // pompom.yaml from before changes nothing.
    put("pompom.yaml", "version: 1\nechoes_by_meaning: off\n");
    expect(await missing("missing")).toBe("file");
    // Search by meaning switched off by the user: nothing reads the notes, and nothing is said,
    // since Get it would fail and the screen has no way back (Claude review, rounds 1 and 2).
    expect(await missing("missing", { ...WITH, "search-meaning": false })).toBeUndefined();
    // Read, but the server's finder not ready and no answer kept: meaning could not decide, so the
    // card says it is still reading, never a silent nothing (Codex review, round 3).
    readMeaning();
    expect(await missing("here")).toBe("reading");
    // Read and the finder answering: meaning looked, so nothing is missing.
    const found = await run("file plan", {}, { features: WITH, meaning: service([]) });
    expect(found.meaningMissing).toBeUndefined();
    expect(found.byMeaning).toBe(true);
    // Meaning's store unreadable: not "still reading", which would never end (Claude review).
    writeFileSync(join(dir, "cache", "meaning.db"), "not a database");
    expect(await missing("here")).toBe("unreadable");
  });

  it("says meaning is still reading while a note that may receive is not read as it is now (Codex review, round 3)", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly }); // indexes the vault, makes the cache
    readMeaning();
    // Gripper changed since meaning read it: the verdict waits until it is read again.
    put("Gripper.md", `${read("Gripper.md")}\nA line added since meaning read it.\n`);
    const p = await run("file plan", {}, { features: WITH, meaning: service([]) });
    expect(p.suggestions).toEqual([]);
    expect(p.meaningUnread ?? 0).toBe(0);
    expect(p.meaningMissing).toBe("reading");
  });

  it("says meaning is still reading when it found nothing while a note that may receive is not read as it is now (Codex recheck, round 3)", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly }); // indexes the vault, makes the cache
    readMeaning();
    const none = {
      findStored: async () => ({ state: "ready" as const, found: [] }),
    } as unknown as MeaningService;
    // Every note read: nothing found is meaning's verdict, and nothing is missing.
    expect((await run("file plan", {}, { features: WITH, meaning: none })).meaningMissing).toBe(
      undefined,
    );
    // Gripper changed since meaning read it: nothing found is not a verdict yet.
    put("Gripper.md", `${read("Gripper.md")}\nA line added since meaning read it.\n`);
    const p = await run("file plan", {}, { features: WITH, meaning: none });
    expect(p.suggestions).toEqual([]);
    expect(p.meaningMissing).toBe("reading");
  });

  it("is offered from the passage's stored vector, kept out of File all, and filed when answered", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly }); // indexes the vault, makes the cache
    readMeaning();
    const calls: string[][] = [];
    const shown = await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(shown.suggestions.map((x: Out) => [x.to, x.maybe])).toEqual([["Gripper.md", true]]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("m/1");
    expect(calls[0]).toContain(DAY);
    // A second look answers from what was kept: no finder asked.
    await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(calls).toHaveLength(1);
    // File all takes no Maybe, the terminal included.
    const all = await run("file accept", { all: true }, { features: WITH, meaning: modelOnly });
    expect(all.filed).toEqual([]);
    expect(read("Gripper.md")).not.toContain("Daily/2026-10-16");
    // Answered on its own, it is filed, checked against the verdict kept when it was shown.
    const again = await run("file run", {}, { features: WITH, meaning: modelOnly });
    // With no finder to work the verdict out again, a Maybe is not filed on an old answer.
    const blind = await run(
      "file accept",
      { ids: [again.suggestions[0].id] },
      { features: WITH, meaning: modelOnly },
    );
    expect(blind.filed).toEqual([]);
    const shownAgain = await run("file run", {}, { features: WITH, meaning: service(calls) });
    const one = await run(
      "file accept",
      { ids: [shownAgain.suggestions[0].id] },
      { features: WITH, meaning: service(calls) },
    );
    expect(one.filed.map((x: Out) => x.to)).toEqual(["Gripper.md"]);
    expect(read("Gripper.md")).toContain("Daily/2026-10-16");
  });

  it("offers nothing with the switch off, or with no vector read for the passage", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    const calls: string[][] = [];
    const none = await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(none.suggestions).toEqual([]);
    readMeaning();
    const off = await run("file run", {}, { features: ON, meaning: service(calls) });
    expect(off.suggestions).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("counts apart the passages the model failed on, until they are read (the card's 'could not read')", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaningOf("Some other passage entirely, read so that the meaning index exists here.");
    const m = new MeaningStore(join(dir, "cache"));
    m.failPassage("m/1", textHash(LONG));
    m.close();
    const failed = await run("file plan", {}, { features: WITH, meaning: modelOnly });
    expect(failed.meaningFailed).toBe(1);
    expect(failed.meaningUnread).toBeUndefined();
    const plan = COMMANDS.find((c) => c.name === "file plan");
    expect(plan?.format?.(failed)).toContain("Meaning could not read 1 passage: ");
    // Read since: neither count.
    readMeaning();
    const after = await run("file plan", {}, { features: WITH, meaning: modelOnly });
    expect(after.meaningFailed).toBeUndefined();
    expect(after.meaningUnread).toBeUndefined();
  });

  it("counts the passages still to be read for meaning, with or without the finder, never their words", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    // The vault's meaning is read but not this passage: one still to be read.
    readMeaningOf("Some other passage entirely, read so that the meaning index exists here.");
    const calls: string[][] = [];
    const before = await run("file plan", {}, { features: WITH, meaning: service(calls) });
    expect(before.meaningUnread).toBe(1);
    expect(before.suggestions).toEqual([]);
    expect(calls).toEqual([]);
    // From the terminal with no server, the same count.
    expect((await run("file plan", {}, { features: WITH, meaning: modelOnly })).meaningUnread).toBe(
      1,
    );
    // Once read, nothing is left to read and the Maybe is offered.
    readMeaning();
    const after = await run("file plan", {}, { features: WITH, meaning: service(calls) });
    expect(after.meaningUnread).toBeUndefined();
    expect(after.suggestions.map((x: Out) => x.to)).toEqual(["Gripper.md"]);
    // Switched off, no count.
    expect((await run("file plan", {}, { features: ON })).meaningUnread).toBeUndefined();
  });

  it("answered after the vault's meaning moved on (another note read, a Maybe beside it filed), it is worked out again, not lapsed", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaning();
    const calls: string[][] = [];
    const shown = await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(shown.suggestions).toHaveLength(1);
    // The reader reads another note: the meaning index's revision moves.
    const m = new MeaningStore(join(dir, "cache"));
    m.putVec("m/1", "any", Float32Array.of(1, 0, 0, 0));
    m.close();
    const one = await run(
      "file accept",
      { ids: [shown.suggestions[0].id] },
      { features: WITH, meaning: service(calls) },
    );
    expect(one.lapsed).toEqual([]);
    expect(one.filed.map((x: Out) => x.to)).toEqual(["Gripper.md"]);
  });

  it("leaving one here, undoing or listing asks meaning nothing; answering asks only for the days answered", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaning();
    const calls: string[][] = [];
    const shown = await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(calls).toHaveLength(1);
    await run("file list", {}, { features: WITH, meaning: service(calls) });
    await run(
      "file keep",
      { id: shown.suggestions[0].id },
      { features: WITH, meaning: service(calls) },
    );
    expect(calls).toHaveLength(1);
  });

  it("a note added or changed since the meaning index completed, not read as it is now, makes the margin unsure: no Maybe (Codex recheck, #2)", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaning();
    const calls: string[][] = [];
    const ready = await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(ready.suggestions.map((x: Out) => x.maybe)).toEqual([true]);
    // Changed in the vault, the reader not caught up yet (on battery, say): not in the store as it is.
    put("Workshop.md", `${WORKSHOP}\nA new shelf of glass jars.\n`);
    const changed = await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(changed.suggestions).toEqual([]);
    // Read again, but a piece's vector not yet.
    const m = new MeaningStore(join(dir, "cache"));
    const gen = m.answeringGen()?.gen as number;
    m.putNote(gen, "Workshop.md", textHash(read("Workshop.md")), [
      { hash: "unread-piece", line: 1, words: "jars" },
    ]);
    m.close();
    expect(
      (await run("file run", {}, { features: WITH, meaning: service(calls) })).suggestions,
    ).toEqual([]);
  });

  it("a note that can never receive, not read yet, does not hold back a Maybe (Codex recheck, new 1)", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaning();
    put("AGENTS.md", "# Guidelines\n\nHow agents work here.\n");
    put("Agent note.md", "---\ncreated_by: Sapphire\n---\n\nAn agent wrote this.\n");
    // Read into meaning's store, their vectors not yet (the model failing on them, say).
    const m = new MeaningStore(join(dir, "cache"));
    const gen = m.answeringGen()?.gen as number;
    for (const path of ["AGENTS.md", "Agent note.md"])
      m.putNote(gen, path, textHash(read(path)), [{ hash: `unread-${path}`, line: 1, words: "x" }]);
    m.close();
    const calls: string[][] = [];
    const shown = await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(shown.suggestions.map((x: Out) => [x.to, x.maybe])).toEqual([["Gripper.md", true]]);
  });

  it("waits in file list after the vault's meaning moved on, not counted changed (Codex recheck, #7)", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaning();
    const shown = await run("file run", {}, { features: WITH, meaning: service([]) });
    expect(shown.suggestions).toHaveLength(1);
    // Another note read: the store's revision moves on; nothing about this Maybe changed.
    const m = new MeaningStore(join(dir, "cache"));
    m.putVec("m/1", "elsewhere", Float32Array.of(0, 0, 0, 0, 0, 0, 1, 0));
    m.close();
    const list = await run("file list", {}, { features: WITH, meaning: modelOnly });
    expect(list.waiting.map((x: Out) => [x.to, x.maybe])).toEqual([["Gripper.md", true]]);
    expect(list.changed ?? 0).toBe(0);
  });

  it("waits in file list as a Maybe with its evidence; named by its own note in file to, it is filed as shown", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaning();
    const calls: string[][] = [];
    const shown = await run("file run", {}, { features: WITH, meaning: service(calls) });
    const listed = await run("file list", {}, { features: WITH, meaning: modelOnly });
    expect(listed.waiting.map((x: Out) => [x.to, x.maybe, x.evidence])).toEqual([
      ["Gripper.md", true, "The soft gripper project."],
    ]);
    expect(listed.changed).toBe(0);
    const out = await run(
      "file to",
      { id: shown.suggestions[0].id, note: "Gripper" },
      { features: WITH, meaning: service(calls) },
    );
    expect(out.filed.map((x: Out) => x.to)).toEqual(["Gripper.md"]);
  });

  it("two passages with the same words still to be read count as two", async () => {
    put(DAY, `${LONG}\n\n${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaningOf("Some other passage entirely, read so that the meaning index exists here.");
    expect((await run("file plan", {}, { features: WITH, meaning: modelOnly })).meaningUnread).toBe(
      2,
    );
  });

  it("an answer from a finder not yet caught up with the store is never served as current", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH });
    readMeaning();
    const m = new MeaningStore(join(dir, "cache"));
    const now = m.revision();
    m.close();
    const at = (rev: number): MeaningService =>
      ({
        findStored: async () => ({
          state: "ready" as const,
          rev,
          found: [
            { path: "Gripper.md", score: 0.7, line: 1, words: "" },
            { path: "Robot arm build.md", score: 0.4, line: 1, words: "" },
          ],
        }),
      }) as unknown as MeaningService;
    expect(
      (await run("file run", {}, { features: WITH, meaning: at(now - 1) })).suggestions,
    ).toEqual([]);
    const caught = await run("file run", {}, { features: WITH, meaning: at(now) });
    expect(caught.suggestions.map((x: Out) => x.to)).toEqual(["Gripper.md"]);
  });

  it("is bound to its evidence as shown: the quoted line changed since, the answer lapses", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaning();
    const calls: string[][] = [];
    const shown = await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(shown.suggestions[0].evidence).toBe("The soft gripper project.");
    put("Gripper.md", GRIPPER.replace("The soft gripper project.", "Something else entirely."));
    const one = await run(
      "file accept",
      { ids: [shown.suggestions[0].id] },
      { features: WITH, meaning: service(calls) },
    );
    expect(one.filed).toEqual([]);
    expect(one.lapsed.map((x: Out) => x.why)).toEqual(["changed"]);
  });

  it("keeps no word of the quoted line: after a forget, neither the records nor the fresh backup holds it (12 December 2026)", async () => {
    const secret = "The appointment is at four.";
    const held = new Map<string, Buffer>();
    const keychain = {
      get: async (a: string) => held.get(a)?.toString("utf8") ?? null,
      getBytes: async (a: string) => held.get(a) ?? null,
      set: async (a: string, v: string | Buffer) => void held.set(a, Buffer.from(v)),
      setBytes: async (a: string, v: Buffer) => void held.set(a, Buffer.from(v)),
      delete: async (a: string) => held.delete(a),
    } as unknown as NonNullable<ContextOptions["keychain"]>;
    const o = { features: WITH, meaning: modelOnly, keychain };
    /** Every file in the cache whose raw bytes hold the words: free pages and the log too. */
    const holding = (from = join(dir, "cache")): string[] =>
      readdirSync(from, { withFileTypes: true, recursive: true })
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name))
        .filter((f) => readFileSync(f).includes(secret));
    const forgotten = async () => {
      const done = await run("forget", { text: secret }, o);
      expect(done.left).toBe(0);
      expect(done.backups).toBeGreaterThan(0);
      expect(holding()).toEqual([]); // with the records still open, so their log is there
      const { backupKey, readBackup } = await import("../backup/backup.ts");
      const id = /^id: (\w+)$/m.exec(read("pompom.yaml"))?.[1] as string;
      const key = (await backupKey(keychain, id, false)) as Buffer;
      const { copies } = await run("backup list", {}, o);
      expect(copies).toHaveLength(1);
      expect(readBackup(key, id, copies[0].file).records.includes(secret)).toBe(false);
    };
    put("Gripper.md", GRIPPER.replace("The soft gripper project.", secret));
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, o);
    readMeaning();
    const shown = await run("file run", {}, { ...o, meaning: service([]) });
    expect(shown.suggestions[0].evidence).toBe(secret);
    // Shown on the card, and never in the records at all.
    expect(holding().filter((f) => basename(f).startsWith("records.db"))).toEqual([]);
    await run("backup", {}, o);
    await run("backup", { kept: true }, o);
    put("Gripper.md", GRIPPER);
    await forgotten();

    // Showings kept in words by an earlier Pompom are blanked once, by whatever opens the records.
    ctx.close();
    const file = join(dir, "cache", "records.db");
    const before = new Database(file);
    const put1 = before.prepare("update filing_shown set evidence = ?");
    expect(put1.run(`7\n${secret}`).changes).toBe(1);
    // Its records have no mark that this was done.
    before.exec("delete from meta where key = 'filing-evidence-cleared'");
    before.close();
    expect(holding()).not.toEqual([]);
    await forgotten();
    ctx.close();
    const after = new Database(file);
    expect(after.prepare("select evidence from filing_shown").all()).toEqual([{ evidence: null }]);
    after.close();
  });

  it("a Maybe whose kept evidence was cleared lapses, though the same note is a direct suggestion now (Codex, 12 December 2026)", async () => {
    const said = `${LONG} It is for the [[Glass jar]].`;
    put(DAY, `${said}\n`);
    const o = { features: WITH, meaning: modelOnly };
    await run("file plan", {}, o);
    readMeaningOf(said.replace("[[Glass jar]]", "Glass jar"));
    const shown = await run("file run", {}, { ...o, meaning: service([]) });
    expect(shown.suggestions.map((x: Out) => [x.to, x.maybe])).toEqual([["Gripper.md", true]]);
    ctx.writer().records.db.exec("update filing_shown set evidence = null");
    put(
      "Gripper.md",
      GRIPPER.replace("id: g1", "id: g1\naliases: [Glass jar]").replace("The soft", "Another"),
    );
    const out = await run("file accept", { ids: [shown.suggestions[0].id] }, o);
    expect(out.filed).toEqual([]);
    expect(out.lapsed.map((x: Out) => x.why)).toEqual(["changed"]);
  });

  it("old showings are cleared once: opening the records does not look through them again (Codex, 12 December 2026)", async () => {
    await run("file plan");
    const db = () => ctx.writer().records.db;
    const old = () => db().prepare("select evidence from filing_shown").all();
    new FilingStore(db()).show([
      {
        id: "a",
        run: "r",
        key: "a",
        day: DAY,
        dayHash: "",
        pos: 0,
        passageHash: "",
        dest: "Gripper.md",
        destId: "id:g1",
        destHash: "",
        sectionHash: "",
        at: NOW,
        evidence: "7\nOld words.",
      },
    ]);
    await run("file list");
    expect(old()).toEqual([{ evidence: "7\nOld words." }]);
    // Without the marker, as records an earlier Pompom made have none, it is cleared and marked.
    expect(
      db().prepare("delete from meta where key = 'filing-evidence-cleared'").run().changes,
    ).toBe(1);
    await run("file list");
    expect(old()).toEqual([{ evidence: null }]);
    expect(ctx.writer().records.meta("filing-evidence-cleared")).toBe("1");
  });

  it("forget --text takes out a block id kept in filing's records, and counts what is left (Codex, 12 December 2026)", async () => {
    put(
      DAY,
      "Tried the new fingers on [[Gripper]] today. ^violet-cactus\n\nAnd [[Workshop]] too.\n",
    );
    const shown = await run("file run");
    expect(shown.suggestions).toHaveLength(2);
    const one = shown.suggestions.find((x: Out) => x.to === "Gripper.md");
    await run("file accept", { ids: [one.id] });
    await run("file run");
    const other = shown.suggestions.find((x: Out) => x.to === "Workshop.md");
    const store = () => new FilingStore(ctx.writer().records.db);
    const kept = store().shown(other.id) as NonNullable<ReturnType<FilingStore["shown"]>>;
    store().show([{ ...kept, id: "b", blockId: "violet-cactus" }]);
    store().keepMeaningAnswer("k", [{ path: "violet-cactus.md", score: 1 }], NOW);
    store().setPair({
      day: DAY,
      passage: "^other",
      dest: "id:r1",
      state: "kept",
      at: 1,
      shape: [],
    });
    put("Gripper.md", GRIPPER);
    put(DAY, "Nothing.\n");
    await run("history checkpoint");
    const done = await run("forget", { text: "violet-cactus" });
    expect(done.left).toBe(0);
    const db = ctx.writer().records.db;
    for (const table of ["filing_pairs", "filing_shown", "filing_meaning"])
      expect
        .soft(JSON.stringify(db.prepare(`select * from ${table}`).all()), table)
        .not.toContain("violet-cactus");
    expect(readFileSync(join(dir, "cache", "records.db")).includes("violet-cactus")).toBe(false);
    // Others stay.
    expect(
      store()
        .pairsOf(DAY)
        .map((p) => p.passage),
    ).toContain("^other");
    expect(store().shown(other.id)).toBeDefined();
  });

  it("forget takes a forgotten note's path out of filing's records (Gemini, 12 December 2026)", async () => {
    put("Plain.md", "No id here.\n");
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n\nAnd [[Plain]] too.\n");
    const shown = await run("file run");
    const of = (to: string) => shown.suggestions.find((x: Out) => x.to === to).id as string;
    await run("file accept", { ids: [of("Plain.md")] });
    await run("file keep", { id: of("Gripper.md") });
    await run("file run");
    const store = () => new FilingStore(ctx.writer().records.db);
    store().keepMeaningAnswer("k", [{ path: "Plain.md", score: 1 }], NOW);
    store().keepMeaningAnswer("l", [{ path: "Not Plain.md", score: 1 }], NOW);
    const held = () =>
      ["filing_pairs", "filing_shown", "filing_meaning"]
        .map((t) => JSON.stringify(ctx.writer().records.db.prepare(`select * from ${t}`).all()))
        .join("\n");
    expect(held()).toContain('"path:Plain.md"');
    const pairs = () =>
      store()
        .pairsOf(DAY)
        .map((p) => p.dest);
    await run("note trash", { note: "Plain.md" });
    expect((await run("forget", { path: "Plain.md" })).left).toBe(0);
    expect(held().replace("Not Plain.md", "")).not.toContain("Plain.md");
    expect(held()).toContain("Not Plain.md");
    expect(pairs()).toEqual(["id:g1"]);
  });

  it("forget --text leaves filing's records for other notes alone, works on an older table, and clears a line quoted since (Codex, 12 December 2026)", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n\nAnd [[Workshop]] too.\n");
    const shown = await run("file run");
    const one = shown.suggestions.find((x: Out) => x.to === "Gripper.md");
    await run("file accept", { ids: [one.id] });
    // Asked for each time: a Forget writes the file anew and opens it again.
    const db = () => ctx.writer().records.db;
    const store = new FilingStore(db());
    const pair = { day: DAY, passage: "#k", state: "kept", at: 1, shape: [] } as const;
    store.setPair({ ...pair, dest: "~meaning" });
    store.setPair({ ...pair, dest: "path:Gripper.md" });
    const pairs = () => db().prepare("select count(*) as n from filing_pairs").get();
    const before = pairs();
    for (const text of ["path:G", "meaning", "~meaning"]) {
      put("Other.md", `Holds ${text} once.\n`);
      await run("history checkpoint");
      put("Other.md", "Nothing.\n");
      await run("history checkpoint");
      await run("forget", { text });
      expect(pairs(), text).toEqual(before);
    }
    // A card still waiting: its note's path is words as it stands, its key is not.
    const shownOf = () => db().prepare("select id from filing_shown order by id").pluck().all();
    const waiting = new FilingStore(db()).shown(
      shown.suggestions.find((x: Out) => x.to === "Workshop.md").id,
    ) as NonNullable<ReturnType<FilingStore["shown"]>>;
    new FilingStore(db()).show([
      { ...waiting, id: "one", dest: "~HiddenName.md", destId: "id:n1" },
      { ...waiting, id: "two", dest: "Gripper.md", destId: "path:Gripper.md" },
    ]);
    for (const text of ["path:G", "HiddenName"]) {
      put("Other.md", `Holds ${text} once.\n`);
      await run("history checkpoint");
      put("Other.md", "Nothing.\n");
      await run("history checkpoint");
      expect((await run("forget", { text })).left).toBe(0);
      expect(shownOf().includes("one"), text).toBe(text === "path:G");
      expect(shownOf(), text).toContain("two");
    }
    // Quoted by an older Pompom after the records were cleared once.
    await run("file run");
    db().exec("update filing_shown set evidence = '7' || char(10) || 'The violet secret.'");
    db().exec("alter table filing_shown drop column dest_id");
    put("Other.md", "The violet secret.\n");
    await run("history checkpoint");
    put("Other.md", "Nothing.\n");
    await run("history checkpoint");
    expect((await run("forget", { text: "The violet secret." })).left).toBe(0);
    expect(readFileSync(join(dir, "cache", "records.db")).includes("violet secret")).toBe(false);
  });

  it("an older meaning cache with no passages' table yet, opened by the terminal alone, reads nothing and fails nothing", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaningOf("Some other passage entirely, read so that the meaning index exists here.");
    const db = new Database(join(dir, "cache", "meaning.db"));
    db.exec("drop table passage_vecs");
    db.close();
    const p = await run("file plan", {}, { features: WITH, meaning: modelOnly });
    expect(p.suggestions).toEqual([]);
    expect(p.meaningUnread).toBe(1);
  });

  it("with no meaning file on this computer, a terminal alone shows no Maybe and no count (section 1)", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH });
    readMeaning();
    const p = await run("file plan", {}, { features: WITH });
    expect(p.suggestions).toEqual([]);
    expect(p.meaningUnread).toBeUndefined();
    const gone = {
      status: () => ({ model: "missing" }),
      findStored: service([]).findStored,
    } as unknown as MeaningService;
    expect((await run("file run", {}, { features: WITH, meaning: gone })).suggestions).toEqual([]);
  });

  /** The meaning model's files on this computer (empty, at their sizes), in a home of the test's own. */
  const withModelHere = async (body: () => Promise<void>) => {
    const was = process.env.POMPOM_HOME;
    const home = join(dir, "home");
    process.env.POMPOM_HOME = home;
    try {
      const at = modelDirOf(BGE_M3, home);
      for (const [name, f] of Object.entries(BGE_M3.files)) {
        mkdirSync(dirname(join(at, name)), { recursive: true });
        writeFileSync(join(at, name), "");
        truncateSync(join(at, name), f.size);
      }
      await body();
    } finally {
      if (was === undefined) delete process.env.POMPOM_HOME;
      else process.env.POMPOM_HOME = was;
    }
  };

  it("a terminal alone, no server, finds a Maybe from the stored vectors itself, and accepts it (Codex #9)", async () => {
    put(DAY, `${LONG}\n`);
    await withModelHere(async () => {
      await run("file plan", {}, { features: WITH }); // indexes the vault, makes the cache
      const m = new MeaningStore(join(dir, "cache"));
      const gen = m.readingGen("m/1");
      m.complete(gen);
      const v = (...x: number[]) => Float32Array.of(...x, 0, 0, 0, 0);
      m.putPassage("m/1", textHash(LONG), [v(0.5, 0.5, 0, 0)]);
      coverNotes(m, gen, ["Workshop.md"]);
      m.putNote(gen, "Gripper.md", textHash(GRIPPER), [{ hash: "g", line: 1, words: "gripper" }]);
      m.putNote(gen, "Robot arm build.md", textHash(ARM), [{ hash: "a", line: 1, words: "arm" }]);
      m.putVec("m/1", "g", v(0.5, 0.5, 0, 0));
      m.putVec("m/1", "a", v(0, 0, 1, 0));
      m.close();
      const shown = await run("file run", {}, { features: WITH });
      expect(shown.suggestions.map((x: Out) => [x.to, x.maybe])).toEqual([["Gripper.md", true]]);
      // Fresh at accept: the terminal's own finder works the verdict out again, so it is filed.
      const one = await run("file accept", { ids: [shown.suggestions[0].id] }, { features: WITH });
      expect(one.filed.map((x: Out) => x.to)).toEqual(["Gripper.md"]);
      expect(read("Gripper.md")).toContain("Daily/2026-10-16");
    });
  });

  it("headless meaning build reads a day's long passages too while the switch is on (Codex #9)", async () => {
    put(DAY, `${LONG}\n`);
    await withModelHere(async () => {
      const embedder = () => Promise.resolve(Object.assign(fakeModel(BGE_M3.dim), { close() {} }));
      const vecsOf = () => {
        const m = new MeaningStore(join(dir, "cache"), { readonly: true });
        try {
          const model = m.answeringGen()?.model as string;
          return m.passageVecs(model, textHash(LONG));
        } finally {
          m.close();
        }
      };
      await run("file plan", {}, { features: ON }); // indexes the vault, makes the cache
      await run("meaning build", {}, { features: ON, makeMeaningEmbedder: embedder });
      expect(vecsOf()).toBeUndefined();
      await run("meaning build", {}, { features: WITH, makeMeaningEmbedder: embedder });
      expect(vecsOf()?.length).toBeGreaterThan(0);
    });
  });

  it("adds no route: filing's commands reach the terminal and Pompom's screens only (section 3)", () => {
    const filing = COMMANDS.filter((c) => c.name === "file" || c.name.startsWith("file "));
    expect(filing.length).toBeGreaterThan(5);
    for (const c of filing) expect([...c.clients].sort()).toEqual(["browser", "cli"]);
  });

  it("left in the day, it puts away every meaning offer for that passage (decision 5)", async () => {
    put(DAY, `${LONG}\n`);
    await run("file plan", {}, { features: WITH, meaning: modelOnly });
    readMeaning();
    const calls: string[][] = [];
    const shown = await run("file run", {}, { features: WITH, meaning: service(calls) });
    expect(shown.suggestions).toHaveLength(1);
    expect(
      (
        await run(
          "file keep",
          { id: shown.suggestions[0].id },
          { features: WITH, meaning: modelOnly },
        )
      ).kept,
    ).toBe(true);
    // The vault's meaning changes and now offers another note: put away all the same.
    const m = new MeaningStore(join(dir, "cache"));
    m.putVec("m/1", "any", Float32Array.of(1, 0, 0, 0));
    m.close();
    const other = {
      findStored: async () => ({
        state: "ready" as const,
        found: [
          { path: "Robot arm build.md", score: 0.7, line: 1, words: "" },
          { path: "Gripper.md", score: 0.4, line: 1, words: "" },
        ],
      }),
    } as unknown as MeaningService;
    const again = await run("file run", {}, { features: WITH, meaning: other });
    expect(again.suggestions).toEqual([]);
    // Words changed by more than a third: meaning offers again, here the other note.
    const NEW =
      "Rewired the shoulder joint's encoder cable this morning because the readings kept jumping whenever the elbow moved past ninety degrees, and the jitter is finally gone.";
    put(DAY, `${NEW}\n`);
    readMeaningOf(NEW);
    const fresh = await run("file run", {}, { features: WITH, meaning: other });
    expect(fresh.suggestions.map((x: Out) => x.to)).toEqual(["Robot arm build.md"]);
  });
});

describe("file run says where each paragraph will appear (plan item 2)", () => {
  it("a new section first, then the top of it for a later day, and never says it looked by meaning when it did not", async () => {
    put("Daily/2026-10-14.md", "Tried the new fingers on [[Gripper]] today.\n");
    const first = await run("file run");
    const s = first.suggestions.find((x: { to: string }) => x.to === "Gripper.md");
    expect(s.place).toEqual({
      where: "new section",
      heading: "Wednesday, 14 October 2026",
      newHeading: true,
    });
    expect(first.byMeaning).toBeUndefined();
    await run("file accept", { ids: [s.id] });
    put(DAY, "The [[Gripper]] needs a softer tip.\n");
    const next = (await run("file run")).suggestions.find(
      (x: { to: string }) => x.to === "Gripper.md",
    );
    expect(next.place.where).toBe("top");
    expect(next.place.newHeading).toBe(true);
  });
});

describe("first words and entry lines (Claude's review of plan item 5)", () => {
  it("gives a paragraph's first words from its first line, and caps a mixed line led by a short Latin word", async () => {
    const { firstWords } = await import("../commands/filing-commands.ts");
    // The id ends the paragraph's last line; the first words are on its first.
    expect(
      firstWords(
        "# Day\n\nTried the new fingers on the gripper\nand they held well. ^f-ab12\n",
        "^f-ab12",
      ),
    ).toBe("Tried the new fingers on the…");
    // A list item is its own paragraph, never the item above it.
    expect(firstWords("- One thing\n- Second thing here ^f-cd34\n", "^f-cd34")).toBe(
      "Second thing here",
    );
    // A short Latin word, then a long unspaced run: the first characters, not the whole line.
    expect(
      firstWords(
        "Robot 机械臂的夹爪设计需要重新考虑，因为上次的测试结果并不理想。 ^f-ef56\n",
        "^f-ef56",
      ),
    ).toBe("Robot 机械臂的夹爪设计需要…");
  });

  it("finds an entry by its whole id, so f-abcd never finds f-abcd2", async () => {
    const { entryLine } = await import("./accept.ts");
    const text = "# Gripper\n\n![[Daily/2026-10-14#^f-abcd2]]\n\n![[Daily/2026-10-14#^f-abcd]]\n";
    expect(entryLine(text, "Daily/2026-10-14.md", "f-abcd")).toBe(5);
    expect(entryLine(text, "Daily/2026-10-14.md", "f-abcd2")).toBe(3);
  });
});
