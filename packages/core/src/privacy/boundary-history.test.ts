// An Ask thread's earlier turns carried through the boundary (docs/ask-followups-plan.md, 4.9(1)):
// each item names the notes it came from, every one is checked when the history is made and again
// at handoff. An earlier question or answer goes again as it went, even one repeating a private
// passage: those words were the user's, already sent (docs/private-strictness-plan.md, card 1).
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parseNote, parseNoteKept, withParseCache } from "../markdown/parse.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import type { Audience } from "./audience.ts";
import {
  captureInput,
  type Fields,
  HISTORY_CHANGED,
  type HistoryItem,
  type Receipt,
  type SourcedReads,
  send,
  today,
} from "./boundary.ts";
import { QuoteFingerprints } from "./quotes.ts";

const VAULT_ID = "h1st0ryv4c1t0k2z";
const cloud: Audience = { kind: "cloud-model" };
let dir: string;
let root: string;
let vault: Vault;
let index: SearchIndex;
let writer: VaultWriter;
let fp: QuoteFingerprints;

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-history-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put("Gripper.md", "---\nid: grip1\n---\n# Gripper\n\nThe gripper friction was halved.\n");
  put("Arm.md", "# Arm\n\nThe arm reaches far.\n");
  put("Private/Plan.md", "# Plan\n\nSECRET the whole gripper plan is written down here today.\n");
  put("Shot.md", "---\ncaptured: screenshot\n---\n# Shot\n\nGripper words from a screen.\n");
  vault = new Vault(root);
  writer = new VaultWriter(vault, join(dir, "cache"));
  index = new SearchIndex(vault, join(dir, "cache"));
  index.sync();
  const store = new Map<string, string>();
  fp = await QuoteFingerprints.open({
    vault,
    vaultId: VAULT_ID,
    cacheDir: join(dir, "cache"),
    keychain: {
      get: async (a) => store.get(a) ?? null,
      set: async (a, v) => void store.set(a, String(v)),
    },
  });
  await fp.update({ vault, index, records: writer.records });
});

afterEach(() => {
  fp.close();
  index.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A note as an earlier turn read it: its path, its id if given, and the hash of its bytes now. */
const at = (path: string, id?: string) => ({
  path,
  ...(id ? { id } : {}),
  hash: sha256(readFileSync(join(root, path))),
});

const item = (text: string, deps: HistoryItem["deps"], part: HistoryItem["part"] = "answer") => ({
  turn: 1,
  part,
  text,
  deps,
});

async function followUp(build: (reads: SourcedReads) => Fields) {
  // The check covers the index as it is now, as the server's update after each change does.
  await fp.update({ vault, index, records: writer.records });
  const got: { bytes: string; receipt: Receipt }[] = [];
  await send({
    audience: cloud,
    vault,
    index,
    request: "ask.searches",
    build,
    sink: (b, receipt) => got.push({ bytes: b.toString("utf8"), receipt }),
  });
  return got;
}

const fields = (reads: SourcedReads, items: HistoryItem[]): Fields => ({
  question: captureInput("question", "And then?"),
  today: today(Date.UTC(2026, 9, 31), "UTC"),
  history: reads.history(items),
});

describe("history through the boundary", () => {
  test("public history is sent, labelled by turn and part, its notes in the receipt", async () => {
    const [sent] = await followUp((r) =>
      fields(r, [
        item("What changed?", [], "question"),
        item("Friction was halved.", [at("Gripper.md", "grip1")]),
      ]),
    );
    expect(JSON.parse(sent?.bytes ?? "{}").history).toEqual([
      { turn: 1, part: "question", text: "What changed?" },
      { turn: 1, part: "answer", text: "Friction was halved." },
    ]);
    expect(sent?.receipt.items.find((i) => i.field === "history" && i.n === 2)?.deps).toEqual([
      at("Gripper.md", "grip1"),
    ]);
  });

  test("history from a note private now, gone or a screenshot is refused before anything is sent", async () => {
    put("Tagged.md", "---\ntags: [health]\n---\n# Tagged\n\nA tagged note's words.\n");
    index.sync();
    // With the bytes each gave, so the privacy and screenshot checks are what refuse them.
    for (const dep of [
      at("Private/Plan.md"),
      at("Tagged.md"),
      { path: "Nowhere.md" },
      at("Shot.md"),
    ]) {
      const got: string[] = [];
      await expect(
        send({
          audience: cloud,
          vault,
          index,
          request: "ask.searches",
          build: (r) => fields(r, [item("An answer.", [dep])]),
          sink: (b) => got.push(b.toString("utf8")),
        }),
      ).rejects.toThrow(HISTORY_CHANGED);
      expect(got).toEqual([]);
    }
  });

  test("a note made private after the history was made is caught at handoff", async () => {
    const got: string[] = [];
    await expect(
      send({
        audience: cloud,
        vault,
        index,
        request: "ask.searches",
        build: (r) => {
          const f = fields(r, [item("The arm reaches far.", [at("Arm.md")])]);
          // Between the history being made and the bytes going: the note becomes private.
          put("Arm.md", "# Arm\n\nThe arm reaches far. #health\n");
          return f;
        },
        sink: (b) => got.push(b.toString("utf8")),
      }),
    ).rejects.toThrow(HISTORY_CHANGED);
    expect(got).toEqual([]);
  });

  test("a note shared by several items, made private after building, is still caught at handoff", async () => {
    // Building checks each note once for all its items; the handoff reads and checks it again,
    // never trusting what building found (bench/ask.ts made both passes share their parses).
    const got: string[] = [];
    await expect(
      send({
        audience: cloud,
        vault,
        index,
        request: "ask.searches",
        build: (r) => {
          const arm = at("Arm.md");
          const f = fields(r, [
            item("Where does it reach?", [arm], "question"),
            item("The arm reaches far.", [arm]),
            item("Earlier: far.", [arm], "short"),
          ]);
          put("Arm.md", "---\ntags: [health]\n---\n# Arm\n\nThe arm reaches far.\n");
          return f;
        },
        sink: (b) => got.push(b.toString("utf8")),
      }),
    ).rejects.toThrow(HISTORY_CHANGED);
    expect(got).toEqual([]);
  });

  test("checking each note once never skips a different one", async () => {
    const got: string[] = [];
    await expect(
      send({
        audience: cloud,
        vault,
        index,
        request: "ask.searches",
        build: (r) =>
          fields(r, [
            item("The arm reaches far.", [at("Arm.md"), at("Arm.md")]),
            item("And the plan.", [at("Arm.md"), { path: "Private/Plan.md" }]),
          ]),
        sink: (b) => got.push(b.toString("utf8")),
      }),
    ).rejects.toThrow(HISTORY_CHANGED);
    expect(got).toEqual([]);
  });

  test("a note moved since is followed by its id; another note at its old path is not it", async () => {
    const was = at("Gripper.md", "grip1");
    rmSync(join(root, "Gripper.md"));
    put("Moved/Gripper.md", "---\nid: grip1\n---\n# Gripper\n\nThe gripper friction was halved.\n");
    put("Gripper.md", "# Impostor\n\nSomething else.\n");
    index.sync();
    const [sent] = await followUp((r) => fields(r, [item("Friction was halved.", [was])]));
    expect(sent).toBeDefined();
    // Moved into Private/: the id finds it there, and it may not go.
    rmSync(join(root, "Moved/Gripper.md"));
    put(
      "Private/Gripper.md",
      "---\nid: grip1\n---\n# Gripper\n\nThe gripper friction was halved.\n",
    );
    index.sync();
    await expect(followUp((r) => fields(r, [item("Friction.", [was])]))).rejects.toThrow(
      HISTORY_CHANGED,
    );
  });

  test("an earlier answer that repeats a private passage goes again: only its notes are checked (card 1)", async () => {
    const words = "SECRET the whole gripper plan is written down here today";
    const [sent] = await followUp((r) => fields(r, [item(words, [at("Arm.md")])]));
    expect(JSON.parse(sent?.bytes ?? "{}").history[0].text).toBe(words);
  });

  describe("a short form's sources (the titles of the notes it cited)", () => {
    const LONG = "How the soft gripper learned to hold an egg without cracking it";
    const CN = "句子窗户墨水的故事和它的来历";
    beforeEach(async () => {
      // A note's title is its file name. A private note that links both by their titles: the
      // titles are in a private passage.
      put(`${LONG}.md`, "---\nid: egg1\n---\nThe gripper holds an egg.\n");
      put(`${CN}.md`, "A story of ink.\n");
      put("Private/Links.md", `# Links\n\nSee [[${LONG}]] and [[${CN}]] for later.\n`);
      index.sync();
      await fp.update({ vault, index, records: writer.records });
    });
    const deps = () => [at(`${LONG}.md`, "egg1"), at(`${CN}.md`)];
    const short = (cited?: string[], d = deps()) => ({
      turn: 1,
      part: "short" as const,
      text: "Q: What holds an egg?\nA: The gripper does.",
      deps: d,
      ...(cited ? { cited } : {}),
    });
    const historyOf = (sent: { bytes: string } | undefined) =>
      JSON.parse(sent?.bytes ?? "{}").history;

    test("titles a private note links are still sent, after the words, written by the boundary", async () => {
      const [sent] = await followUp((r) => fields(r, [short([`${LONG}.md`, `${CN}.md`])]));
      expect(historyOf(sent)).toEqual([
        {
          turn: 1,
          part: "short",
          text: `Q: What holds an egg?\nA: The gripper does.\nSources: ${LONG}; ${CN}`,
        },
      ]);
    });

    test("the same titles inside the words go as they went (card 1)", async () => {
      const [sent] = await followUp((r) =>
        fields(r, [{ ...short(), text: `Q: What holds an egg?\nA: See ${LONG}.` }]),
      );
      expect(historyOf(sent)[0].text).toBe(`Q: What holds an egg?\nA: See ${LONG}.`);
    });

    test("a note renamed since keeps its thread, and is named by no title", async () => {
      const d = deps();
      renameSync(join(root, `${LONG}.md`), join(root, "Egg holding.md"));
      index.sync();
      await fp.update({ vault, index, records: writer.records });
      const [sent] = await followUp((r) => fields(r, [short([`${LONG}.md`, `${CN}.md`], d)]));
      expect(historyOf(sent)[0].text).toBe(
        `Q: What holds an egg?\nA: The gripper does.\nSources: ${CN}`,
      );
    });

    test("a title is the file name, never a parse a caller could have changed", async () => {
      const [sent] = await followUp((r) =>
        withParseCache(() => {
          const text = readFileSync(join(root, `${CN}.md`), "utf8");
          (parseNote(`${CN}.md`, text) as { title: string }).title =
            "SECRET the whole gripper plan is written down here today";
          return fields(r, [short([`${CN}.md`])]);
        }),
      );
      expect(historyOf(sent)[0].text).toBe(
        `Q: What holds an egg?\nA: The gripper does.\nSources: ${CN}`,
      );
    });

    test("a list of notes with forged methods is read element by element", async () => {
      const forged = Object.assign([...deps()], {
        find: () => at("Private/Plan.md"),
        map: () => [at("Private/Plan.md")],
        flatMap: () => [at("Private/Plan.md")],
      });
      const [sent] = await followUp((r) => fields(r, [short([`${LONG}.md`], forged)]));
      expect(historyOf(sent)[0].text).toBe(
        `Q: What holds an egg?\nA: The gripper does.\nSources: ${LONG}`,
      );
      expect(sent?.bytes).not.toContain("Plan");
    });

    test("a source that is not one of its notes is refused, a private one above all", async () => {
      for (const path of ["Private/Plan.md", "Private/Links.md", "Arm.md", "Nowhere.md"])
        await expect(followUp((r) => fields(r, [short([path])]))).rejects.toThrow(HISTORY_CHANGED);
    });

    test("a title's note moved into Private after building is not named at handoff", async () => {
      const SENSITIVE = "Sensitive plans for the move kept in a title here";
      const bytes = "---\nid: tw1n\n---\nTwin words.\n";
      // The index knows the id only at a public copy; the titled note is read at its own path.
      put("Copy.md", bytes);
      index.sync();
      put(`${SENSITIVE}.md`, bytes);
      await fp.update({ vault, index, records: writer.records });
      const d = [at(`${SENSITIVE}.md`, "tw1n")];
      let moved = false;
      const [sent] = await followUp((r) => {
        const f = fields(r, [short([`${SENSITIVE}.md`], d)]);
        if (!moved) {
          moved = true;
          mkdirSync(join(root, "Private"), { recursive: true });
          renameSync(join(root, `${SENSITIVE}.md`), join(root, `Private/${SENSITIVE}.md`));
        }
        return f;
      });
      expect(historyOf(sent)[0].text).toBe("Q: What holds an egg?\nA: The gripper does.");
      expect(sent?.bytes).not.toContain("Sensitive");
    });

    test("a cited source private, tagged or a screenshot is refused, with the bytes it gave", async () => {
      put("Tagged.md", "---\ntags: [health]\n---\n# Tagged\n\nA tagged note's words.\n");
      index.sync();
      for (const path of ["Private/Plan.md", "Tagged.md", "Shot.md"]) {
        const got: string[] = [];
        await expect(
          send({
            audience: cloud,
            vault,
            index,
            request: "ask.searches",
            build: (r) => fields(r, [short([path], [...deps(), at(path)])]),
            sink: (b) => got.push(b.toString("utf8")),
          }),
        ).rejects.toThrow(HISTORY_CHANGED);
        expect(got).toEqual([]);
      }
    });

    test("only the first eight sources are named: one left out is never replaced by a later one", async () => {
      const many = Array.from({ length: 10 }, (_, i) => `Note ${i}.md`);
      // With ids, so a renamed one is still found.
      for (const [k, m] of many.entries()) put(m, `---\nid: note${k}x\n---\nWords of note ${k}.\n`);
      index.sync();
      await fp.update({ vault, index, records: writer.records });
      const d = many.map((m, k) => at(m, `note${k}x`));
      // The first is renamed since: named by no title, and the ninth does not take its place.
      renameSync(join(root, "Note 0.md"), join(root, "Renamed.md"));
      index.sync();
      const [sent] = await followUp((r) => fields(r, [short(many, d)]));
      expect(historyOf(sent)[0].text.split("Sources: ")[1]).toBe(
        many
          .slice(1, 8)
          .map((m) => m.replace(/\.md$/, ""))
          .join("; "),
      );
    });

    test("titles are written once each, two notes of the same name included", async () => {
      put("One/Same.md", "First of the name.\n");
      put("Two/Same.md", "Second of the name.\n");
      index.sync();
      await fp.update({ vault, index, records: writer.records });
      const d = [at("One/Same.md"), at("Two/Same.md"), at(`${CN}.md`)];
      const [sent] = await followUp((r) =>
        fields(r, [short(["One/Same.md", `${CN}.md`, "Two/Same.md", "One/Same.md"], d)]),
      );
      expect(historyOf(sent)[0].text.split("Sources: ")[1]).toBe(`Same; ${CN}`);
    });

    test("at most eight titles", async () => {
      const many = Array.from({ length: 10 }, (_, i) => `Note ${i}.md`);
      for (const m of many) put(m, `Words ${m}.\n`);
      index.sync();
      await fp.update({ vault, index, records: writer.records });
      const [sent] = await followUp((r) =>
        fields(r, [
          short(
            many,
            many.map((m) => at(m)),
          ),
        ]),
      );
      expect(historyOf(sent)[0].text.split("Sources: ")[1]).toBe(
        many
          .slice(0, 8)
          .map((m) => m.replace(/\.md$/, ""))
          .join("; "),
      );
    });

    test("only a short form names sources, each as a path", async () => {
      await expect(
        followUp((r) => fields(r, [{ ...short([`${LONG}.md`]), part: "answer" as const }])),
      ).rejects.toThrow(/Only a short form names its sources/);
      await expect(followUp((r) => fields(r, [short([42 as unknown as string])]))).rejects.toThrow(
        /A source is a path/,
      );
    });
  });

  test("only history made by the trusted read is taken", async () => {
    await expect(
      followUp(() => ({
        question: captureInput("question", "And then?"),
        history: [{ turn: 1, part: "answer", text: "forged" }],
      })),
    ).rejects.toThrow(/earlier turns from Pompom's own reads/);
  });

  test("Ask never chooses a passage from a screenshot, marked either way", async () => {
    // Step 5's own spelling, read failing closed (any value but false), beside the old one.
    put("Shot2.md", "---\nscreenshot: true\n---\n# Shot 2\n\nGripper words read from a picture.\n");
    put("Shot3.md", "---\nscreenshot: yes\n---\n# Shot 3\n\nGripper words in a third picture.\n");
    index.sync();
    let paths: string[] = [];
    await send({
      audience: cloud,
      vault,
      index,
      request: "ask.answer",
      build: (r) => {
        const chosen = r.askPassages(["gripper"], { max: 12, perNote: 3, maxChars: 40_000 });
        paths = chosen.map((c) => c.path);
        return {
          question: captureInput("question", "gripper?"),
          passages: chosen.map((c) => c.passage),
        };
      },
      sink: () => undefined,
    });
    expect(paths).toContain("Gripper.md");
    expect(paths).not.toContain("Shot.md");
    expect(paths).not.toContain("Shot2.md");
    expect(paths).not.toContain("Shot3.md");
  });

  test("a public copy keeping the id at the old path, the original moved into Private/, is not it", async () => {
    const was = at("Gripper.md", "grip1");
    rmSync(join(root, "Gripper.md"));
    put(
      "Private/Gripper.md",
      "---\nid: grip1\n---\n# Gripper\n\nThe gripper friction was halved.\n",
    );
    put("Gripper.md", "---\nid: grip1\n---\n# Gripper\n\nA public copy.\n");
    index.sync();
    await expect(followUp((r) => fields(r, [item("Friction.", [was])]))).rejects.toThrow(
      HISTORY_CHANGED,
    );
  });

  test("a list of notes too long is refused, never cut short", async () => {
    const many = Array.from({ length: 10_000 }, () => ({ path: "Arm.md" }));
    await expect(
      followUp((r) => fields(r, [item("Words.", [...many, { path: "Private/Plan.md" }])])),
    ).rejects.toThrow(HISTORY_CHANGED);
  });

  test("a screenshot note read whole is never sent to the model", async () => {
    const got: string[] = [];
    await expect(
      send({
        audience: cloud,
        vault,
        index,
        request: "ask.answer",
        build: (r) => ({
          question: captureInput("question", "What?"),
          passages: [r.note("Shot.md")],
        }),
        sink: (b) => got.push(b.toString("utf8")),
      }),
    ).rejects.toThrow();
    expect(got).toEqual([]);
  });

  test("a note known only by a paragraph or an id, without the bytes it gave, is not taken", async () => {
    await expect(
      followUp((r) => fields(r, [item("Reaches far.", [{ path: "Arm.md", para: "anything" }])])),
    ).rejects.toThrow(HISTORY_CHANGED);
    await expect(
      followUp((r) => fields(r, [item("Friction.", [{ path: "Gripper.md", id: "grip1" }])])),
    ).rejects.toThrow(HISTORY_CHANGED);
  });

  test("an edited note is not taken for the one read, even keeping its id and staying public", async () => {
    const was = at("Gripper.md", "grip1");
    put("Gripper.md", "---\nid: grip1\n---\n# Gripper\n\nThe gripper friction was halved again.\n");
    index.sync();
    await expect(followUp((r) => fields(r, [item("Friction.", [was])]))).rejects.toThrow(
      HISTORY_CHANGED,
    );
  });

  test("the original moved into Private and a public copy at its path, with only the copy indexed, is not it", async () => {
    const was = at("Gripper.md", "grip1");
    put("Gripper.md", "---\nid: grip1\n---\n# Gripper\n\nA public copy.\n");
    index.sync();
    put(
      "Private/Gripper.md",
      "---\nid: grip1\n---\n# Gripper\n\nThe gripper friction was halved.\n",
    );
    // The index has read the copy as it is now, but not the original in Private/.
    await expect(followUp((r) => fields(r, [item("Friction.", [was])]))).rejects.toThrow(
      HISTORY_CHANGED,
    );
  });

  test("the original moved into Private and a copy with the same bytes left at its path is not it", async () => {
    const was = at("Gripper.md", "grip1");
    put(
      "Private/Gripper.md",
      "---\nid: grip1\n---\n# Gripper\n\nThe gripper friction was halved.\n",
    );
    index.sync();
    await expect(followUp((r) => fields(r, [item("Friction.", [was])]))).rejects.toThrow(
      HISTORY_CHANGED,
    );
  });

  test("before the index sees it, a copy keeping the id at the old path is not taken for the original", async () => {
    const was = at("Gripper.md", "grip1");
    rmSync(join(root, "Gripper.md"));
    put(
      "Private/Gripper.md",
      "---\nid: grip1\n---\n# Gripper\n\nThe gripper friction was halved.\n",
    );
    put("Gripper.md", "---\nid: grip1\n---\n# Gripper\n\nA public copy.\n");
    // No index.sync: the index still knows only the original, at the old path.
    await expect(followUp((r) => fields(r, [item("Friction.", [was])]))).rejects.toThrow(
      HISTORY_CHANGED,
    );
  });

  describe("earlier passages carried (askPassagesAt)", () => {
    const para = (path: string) => {
      const text = readFileSync(join(root, path), "utf8");
      return (
        parseNote(path, text).paragraphs.find(
          (p) => p.text.includes("friction") || p.text.includes("reaches"),
        )?.hash ?? ""
      );
    };
    const carry = async (
      want: { path: string; hash: string; para: string }[],
      maxChars = 40_000,
    ) => {
      let got: (string | null)[] = [];
      const [sent] = await (async () => {
        const out: { bytes: string }[] = [];
        await send({
          audience: cloud,
          vault,
          index,
          request: "ask.answer",
          build: (r) => {
            const list = r.askPassagesAt(want, { maxChars });
            got = list.map((p) => p?.path ?? null);
            return {
              question: captureInput("question", "And then?"),
              passages: list.flatMap((p) => (p ? [p.passage] : [])),
            };
          },
          sink: (b) => out.push({ bytes: b.toString("utf8") }),
        });
        return out;
      })();
      return { got, bytes: sent?.bytes ?? "" };
    };

    test("a public paragraph is carried, with its note's words and locator", async () => {
      const r = await carry([{ ...at("Gripper.md"), para: para("Gripper.md") }]);
      expect(r.got).toEqual(["Gripper.md"]);
      expect(r.bytes).toContain("The gripper friction was halved.");
    });

    test("with its links to private notes hidden, in a paragraph and in a table's row (security card S2)", async () => {
      put("Private/Old Harbour.md", "# Old Harbour\n");
      put(
        "Moor.md",
        "# Moor\n\nThe friction at [[Old Harbour]] and [my berth](Private/Old%20Harbour.md) was low.\n\n| Rope | Berth |\n| --- | --- |\n| Long | [[Old Harbour\\|the slip]] |\n",
      );
      index.sync();
      const { tables } = parseNoteKept("Moor.md", readFileSync(join(root, "Moor.md"), "utf8"));
      const t = tables[0];
      const row = t?.rows[0];
      const tablePara = parseNote(
        "Moor.md",
        readFileSync(join(root, "Moor.md"), "utf8"),
      ).paragraphs.find((p) => p.pos === t?.pos)?.hash;
      const r = await carry([
        { ...at("Moor.md"), para: para("Moor.md") },
        {
          ...at("Moor.md"),
          para: tablePara ?? "",
          row: { table: t?.table, hash: row?.hash, line: row?.line },
        } as never,
      ]);
      expect(r.got).toEqual(["Moor.md", "Moor.md"]);
      expect(r.bytes).toContain("The friction at (a note left out) and (a note left out) was low.");
      expect(r.bytes).toContain("Long");
      expect(r.bytes).not.toMatch(/Harbour|my berth|the slip/);
    });

    test("(a) a note made private since the earlier turn is skipped", async () => {
      const was = { ...at("Arm.md"), para: para("Arm.md") };
      put("Arm.md", "# Arm\n\nThe arm reaches far. #health\n");
      const r = await carry([was]);
      expect(r.got).toEqual([null]);
      expect(r.bytes).not.toContain("reaches far");
      // Even had its bytes been the same: in Private/ it is never read for the model.
      put("Private/Arm.md", "# Arm\n\nThe arm reaches far.\n");
      const moved = { path: "Private/Arm.md", hash: at("Private/Arm.md").hash, para: was.para };
      expect((await carry([moved])).got).toEqual([null]);
    });

    test("(b) a paragraph whose hash no longer matches, or a changed note, is skipped, not guessed", async () => {
      const was = { ...at("Gripper.md"), para: "not that paragraph" };
      expect((await carry([was])).got).toEqual([null]);
      const before = { ...at("Gripper.md"), para: para("Gripper.md") };
      put(
        "Gripper.md",
        "---\nid: grip1\n---\n# Gripper\n\nThe gripper friction was halved.\n\nMore.\n",
      );
      const r = await carry([before]);
      expect(r.got).toEqual([null]);
      expect(r.bytes).not.toContain("friction");
    });

    test("(c) maxChars is honoured: a passage that would not fit is skipped, never cut", async () => {
      const one = { ...at("Gripper.md"), para: para("Gripper.md") };
      const two = { ...at("Arm.md"), para: para("Arm.md") };
      // Each is budgeted as it will be sent: its text inside the request's JSON, with its frame.
      const text = JSON.parse((await carry([one])).bytes).passages[0].text as string;
      const gripper = JSON.stringify(text).length + 16;
      expect((await carry([one, two], gripper)).got).toEqual(["Gripper.md", null]);
      expect((await carry([one, two], gripper - 1)).got).toEqual([null, "Arm.md"]);
      expect((await carry([one, two], 10)).got).toEqual([null, null]);
    });
  });
});
