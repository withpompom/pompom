// Ask's follow-ups end to end with a fake model that records every call (docs/ask-followups-plan.md,
// section 7): the route is chosen before the phrase call, no call carries a private note's words,
// earlier turns travel as labelled history with their notes, an old [1] is never a fresh [1],
// threads belong to their client, and a turn is written only at the revision it began from.
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { BoundaryError, HISTORY_CHANGED } from "../privacy/boundary.ts";
import { QuoteFingerprints } from "../privacy/quotes.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import type { ThreadOwner } from "../write/ask-threads.ts";
import { VaultWriter } from "../write/writer.ts";
import { AskChanged, AskNothingFound, saveAnswer } from "./ask.ts";
import { depsOf } from "./ask-chain.ts";
import { exportThread, keepThread, threadParts } from "./ask-keep.ts";
import {
  askInThread,
  THREAD_CHANGED,
  THREAD_PRIVATE,
  ThreadBusy,
  ThreadClosed,
  ThreadMoved,
  ThreadNotFound,
} from "./ask-thread.ts";
import { type ModelTransport, useTicket } from "./call.ts";

const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
const VAULT_ID = "thr34dv4c1t0k2zz";
let dir: string;
let root: string;
let writer: VaultWriter;
let index: SearchIndex;
let fp: QuoteFingerprints;
const keys = { get: async () => KEY };
const browser = (): ThreadOwner => ({ vault: root, client: "browser" });
const terminal = (): ThreadOwner => ({ vault: root, client: "terminal" });

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-thread-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put(
    "World models.md",
    "---\nid: wm1\n---\n# World models\n\nA world model is a learned simulator that predicts what happens next.\n\n## Uses\n\nPlanning with a world model lets an agent imagine futures.\n",
  );
  put("Gripper.md", "# Gripper\n\nThe gripper friction was halved in the robot hand.\n");
  put("Private/Diary.md", "# Diary\n\nSECRET world model doubts in my diary, kept apart.\n");
  writer = new VaultWriter(new Vault(root), join(dir, "cache"));
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
  const store = new Map<string, string>();
  fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: VAULT_ID,
    cacheDir: join(dir, "cache"),
    keychain: {
      get: async (a) => store.get(a) ?? null,
      set: async (a, v) => void store.set(a, String(v)),
    },
  });
  await fp.update({ vault: new Vault(root), index, records: writer.records });
});

afterEach(() => {
  fp.close();
  index.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A fake model: phrases for searches, an answer for the answer call; every call recorded. */
function model(answer: string | ((bytes: string) => string), phrases = "world model\nsimulator") {
  const seen: { purpose: string; bytes: string }[] = [];
  const t: ModelTransport = {
    async send({ purpose, bytes, ticket }) {
      if (!useTicket(ticket)) throw new Error("no ticket");
      const b = bytes.toString("utf8");
      seen.push({ purpose, bytes: b });
      const text =
        purpose === "ask.searches" ? phrases : typeof answer === "string" ? answer : answer(b);
      return { text, tokensIn: 10, tokensOut: 5, stop: "finished" };
    },
  };
  return { seen, t };
}

const run = (
  t: ModelTransport,
  question: string,
  o: {
    thread?: string;
    owner?: ThreadOwner;
    withModelKnowledge?: boolean;
    signal?: AbortSignal;
  } = {},
) =>
  askInThread({
    ...(o.signal ? { signal: o.signal } : {}),
    threads: writer.records.threads,
    owner: o.owner ?? browser(),
    ...(o.thread ? { thread: o.thread } : {}),
    ...(o.withModelKnowledge ? { withModelKnowledge: true } : {}),
    question,
    vault: new Vault(root),
    index,
    keychain: keys,
    transport: t,
    records: writer.records,
  });

const history = (bytes: string) =>
  (JSON.parse(bytes) as { history?: { turn: number; part: string; text: string }[] }).history ?? [];
const passages = (bytes: string) =>
  (JSON.parse(bytes) as { passages?: { text: string }[] }).passages ?? [];

describe("a thread across turns", () => {
  test("the first answer starts a thread; a follow-up carries the earlier turn as history", async () => {
    const { t, seen } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    expect(first.thread).toBeTruthy();
    expect(first.turn).toBe(1);
    const second = await run(t, "What is it used for?", { thread: first.thread as string });
    expect(second.thread).toBe(first.thread);
    expect(second.turn).toBe(2);
    // The phrase call of the follow-up carries the earlier question and a short form, no more.
    const phrases = seen[2];
    expect(phrases?.purpose).toBe("ask.searches");
    expect(history(phrases?.bytes ?? "{}").map((h) => h.part)).toEqual(["question", "short"]);
    // The answer call carries the earlier question and answer in full.
    const answer = seen[3];
    const h = history(answer?.bytes ?? "{}");
    expect(h.map((x) => [x.turn, x.part])).toEqual([
      [1, "question"],
      [1, "answer"],
    ]);
    expect(h[0]?.text).toBe("What is a world model?");
    // The thread keeps both turns, each with its receipt.
    const kept = writer.records.threads.get(first.thread as string, browser(), Date.now());
    expect(kept?.turns.map((x) => x.question)).toEqual([
      "What is a world model?",
      "What is it used for?",
    ]);
  });

  test("a cited note whose title a private note links still goes on, its title in the short form", async () => {
    const LONG = "How a world model learns to predict what happens next in a scene";
    put(`${LONG}.md`, "Prediction of the next frame is how the world model learns.\n");
    // A private note links it by its title (its file name): the title is in a private passage.
    put("Private/Reading.md", `# Reading\n\nRead [[${LONG}]] again before the talk.\n`);
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { t, seen } = model(
      "It learns by predicting the next frame [1].",
      "next frame\nprediction",
    );
    const first = await run(t, "How does it learn?");
    expect(first.sources?.map((x) => x.title)).toContain(LONG);
    await run(t, "And what does it predict?", { thread: first.thread as string });
    const short = history(seen[2]?.bytes ?? "{}").find((h) => h.part === "short");
    expect(short?.text.endsWith(`Sources: ${LONG}`)).toBe(true);
  });

  test("an old [1] is never a fresh [1]: it is this request's number for the same passage", async () => {
    const { t, seen } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    expect(first.segments.some((s) => "cite" in s && s.cite === 1)).toBe(true);
    const cited = passages(seen[1]?.bytes ?? "{}")[0]?.text;
    await run(t, "And planning?", { thread: first.thread as string });
    const req = seen[3]?.bytes ?? "{}";
    const p = passages(req);
    const earlier = history(req).find((x) => x.part === "answer")?.text ?? "";
    const k = Number(/\[(\d+)\]/.exec(earlier)?.[1]);
    // Whatever its number now, it is the passage cited then (fresh again, or carried after them).
    expect(k).toBeGreaterThan(0);
    expect(p[k - 1]?.text).toBe(cited);
  });

  test("a source gone private marks the thread and no model call is made, the phrase call included", async () => {
    const { t, seen } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    const calls = seen.length;
    // The note becomes private: moved into Private/, same bytes.
    const text =
      "---\nid: wm1\n---\n# World models\n\nA world model is a learned simulator that predicts what happens next.\n\n## Uses\n\nPlanning with a world model lets an agent imagine futures.\n";
    rmSync(join(root, "World models.md"));
    put("Private/World models.md", text);
    index.sync();
    const e = await run(t, "And then?", { thread: first.thread as string }).catch((x) => x);
    expect(e).toBeInstanceOf(ThreadClosed);
    expect(e.message).toBe(THREAD_PRIVATE);
    expect(seen.length).toBe(calls);
    // The mark is kept for good, even once the note is public again.
    rmSync(join(root, "Private/World models.md"));
    put("World models.md", text);
    index.sync();
    const again = await run(t, "And then?", { thread: first.thread as string }).catch((x) => x);
    expect(again).toBeInstanceOf(ThreadClosed);
    expect(seen.length).toBe(calls);
    expect(
      writer.records.threads.get(first.thread as string, browser(), Date.now())?.turns[0]?.private,
    ).toBe(true);
  });

  test("a turn answered from a screenshot is marked; with the setting off again, no follow-up call (capture step 5, 2d)", async () => {
    const yaml = (extra = "") =>
      put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n${extra}`);
    yaml("screenshots_to_cloud: on\n");
    put(
      "Shot.md",
      "---\nscreenshot: true\n---\n# Shot\n\nA world model screen: the simulator predicts the next frame.\n",
    );
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { t, seen } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    const kept = writer.records.threads.get(first.thread as string, browser(), Date.now());
    expect(seen.some((c) => c.bytes.includes("predicts the next frame"))).toBe(true);
    expect(kept?.turns[0]?.screenshotDerived).toBe(true);
    // Turned off: the thread cannot carry the screenshot's words on.
    yaml();
    const calls = seen.length;
    const e = await run(t, "And then?", { thread: first.thread as string }).catch((x) => x);
    expect(e).toBeInstanceOf(ThreadClosed);
    expect(seen.length).toBe(calls);
  });

  test("Keep cites every note any turn was sent, and keeps anew a note kept before it did (docs/answer-privacy-plan.md)", async () => {
    put(
      "Simulators.md",
      "# Simulators\n\nA world model is a learned simulator of what comes next.\n",
    );
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { t, seen } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    expect(seen.map((s) => s.bytes).join("\n")).toContain("what comes next");
    const deps = {
      threads: writer.records.threads,
      owner: browser(),
      vault: new Vault(root),
      index,
      writer,
      now: Date.now(),
    };
    const kept = keepThread(deps, first.thread as string);
    const text = readFileSync(join(root, kept.path), "utf8");
    const props = parseYaml(text.split("---")[1] as string) as {
      cites: string[];
      cites_version: number;
    };
    expect(props.cites_version).toBe(2);
    expect(props.cites).toContain("[[World models]]");
    // Sent but not cited by the answer: its words may still be in it.
    expect(props.cites).toContain("[[Simulators]]");
    // Kept again unchanged: the same note.
    expect(keepThread(deps, first.thread as string).path).toBe(kept.path);
    // A note kept before Keep wrote every cite (no cites_version) is not handed back.
    writeFileSync(
      join(root, kept.path),
      text
        .replace("cites_version: 2\n", "")
        .replace(/cites:\n(?: {2}- .*\n)+/, 'cites:\n  - "[[World models]]"\n'),
    );
    index.sync();
    expect(keepThread(deps, first.thread as string).path).not.toBe(kept.path);
  });

  test("Keep cites a sent note where it is now, never the note that took its old path (Codex review)", async () => {
    put(
      "Simulators.md",
      "---\nid: sim-1\n---\n\n# Simulators\n\nA world model is a learned simulator of what comes next.\n",
    );
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { t } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    // Moved, and a different note made at its old path.
    mkdirSync(join(root, "Archive"), { recursive: true });
    renameSync(join(root, "Simulators.md"), join(root, "Archive/Simulators.md"));
    put("Simulators.md", "# Simulators\n\nAnother note now.\n");
    index.sync();
    const kept = keepThread(
      {
        threads: writer.records.threads,
        owner: browser(),
        vault: new Vault(root),
        index,
        writer,
        now: Date.now(),
      },
      first.thread as string,
    );
    const props = parseYaml(
      readFileSync(join(root, kept.path), "utf8").split("---")[1] as string,
    ) as {
      cites: string[];
    };
    expect(props.cites).toContain("[[Archive/Simulators]]");
    expect(props.cites).not.toContain("[[Simulators]]");
  });

  test("Save cites an earlier turn's note where it moved, though a fresh passage came from the note at its old path (Codex recheck #4)", async () => {
    put(
      "Simulators.md",
      "---\nid: sim-1\n---\n\n# Simulators\n\nA world model is a learned simulator of what comes next.\n",
    );
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { t } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    mkdirSync(join(root, "Archive"), { recursive: true });
    renameSync(join(root, "Simulators.md"), join(root, "Archive/Simulators.md"));
    put("Simulators.md", "# Simulators\n\nA world model simulator, said again in another note.\n");
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    // The follow-up's answer cites nothing: what it holds is known from what was sent alone.
    const { t: t2 } = model("A world model simulator, as the notes say.");
    const second = await run(t2, "And a world model simulator?", {
      thread: first.thread as string,
    });
    const saved = saveAnswer({ id: second.id as string, vault: new Vault(root), index, writer });
    const props = parseYaml(
      readFileSync(join(root, saved.path), "utf8").split("---")[1] as string,
    ) as { cites: string[] };
    expect(props.cites).toContain("[[Archive/Simulators]]");
  });

  test("with the setting on, a screenshot turn is saved, kept and put only privately, and never handed over (Codex review)", async () => {
    put(
      "pompom.yaml",
      `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\nscreenshots_to_cloud: on\n`,
    );
    put(
      "Shot.md",
      "---\nscreenshot: true\n---\n# Shot\n\nA world model screen: the simulator predicts the next frame.\n",
    );
    put("Plain.md", "# Plain\n\nA public note.\n");
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { t } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    const saved = saveAnswer({ id: first.id as string, vault: new Vault(root), index, writer });
    expect(saved.path.startsWith("Private/Answers/")).toBe(true);
    const deps = {
      threads: writer.records.threads,
      owner: browser(),
      vault: new Vault(root),
      index,
      writer,
      now: Date.now(),
    };
    expect(keepThread(deps, first.thread as string).path.startsWith("Private/Answers/")).toBe(true);
    expect(exportThread(deps, first.thread as string).left).toEqual([1]);
    expect(threadParts(deps, first.thread as string).left).toEqual([1]);
    // A follow-up about something else is marked too, as its history carries the first answer.
    const other = model("The gripper friction was halved [1].", "gripper\nfriction");
    const second = await run(other.t, "What about the gripper?", {
      thread: first.thread as string,
    });
    const kept = writer.records.threads.get(first.thread as string, browser(), Date.now());
    expect(second.turn).toBe(2);
    expect(kept?.turns[1]?.screenshotDerived).toBe(true);
  });

  test("a turn answered from plain notes is not marked", async () => {
    const { t } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    const kept = writer.records.threads.get(first.thread as string, browser(), Date.now());
    expect(kept?.turns[0]?.screenshotDerived).toBe(false);
  });

  describe("a note an earlier turn's words linked to", () => {
    const MOORING = "---\nid: mo1\n---\n# Mooring\n\nRopes and a buoy.\n";
    beforeEach(() => {
      put("Harbour/Mooring.md", MOORING);
      put(
        "World models.md",
        "---\nid: wm1\n---\n# World models\n\nA world model is a learned simulator, see [[Mooring]] and [the plan](Harbour/Mooring.md).\n",
      );
      index.sync();
    });

    test("made private since: no call carries its name again, and the thread opens once it is public", async () => {
      const { t, seen } = model("A learned simulator, see Mooring [1].");
      const first = await run(t, "What is a world model?");
      const thread = first.thread as string;
      expect(seen.at(-1)?.bytes).toContain("see Mooring and the plan");
      const calls = seen.length;
      const closed = async () => {
        const e = await run(t, "And then?", { thread }).catch((x) => x);
        expect(e).toBeInstanceOf(ThreadClosed);
        expect(e.message).toBe(THREAD_CHANGED);
        expect(seen.length).toBe(calls);
      };
      // Marked private where it is; then moved into Private.
      put("Harbour/Mooring.md", `${MOORING}\n#health\n`);
      index.sync();
      await closed();
      rmSync(join(root, "Harbour/Mooring.md"));
      put("Private/Mooring.md", MOORING);
      index.sync();
      await closed();
      // No mark: the turn's own notes were never private.
      expect(writer.records.threads.get(thread, browser(), Date.now())?.turns[0]?.private).toBe(
        false,
      );
      rmSync(join(root, "Private/Mooring.md"));
      put("Harbour/Mooring.md", MOORING);
      index.sync();
      expect((await run(t, "And then?", { thread })).turn).toBe(2);
    });

    test("made private after the chain check and before the request is built: refused, nothing sent", async () => {
      const { t, seen } = model("A learned simulator, see Mooring [1].");
      const first = await run(t, "What is a world model?");
      const calls = seen.length;
      let reads = 0;
      const e = await askInThread({
        threads: writer.records.threads,
        owner: browser(),
        thread: first.thread as string,
        question: "And then?",
        vault: new Vault(root),
        index,
        keychain: {
          get: async () => {
            if (reads++ === 0) put("Harbour/Mooring.md", `${MOORING}\n#health\n`);
            return KEY;
          },
        },
        transport: t,
        records: writer.records,
      }).catch((x) => x);
      expect(e).toBeInstanceOf(BoundaryError);
      expect(e.message).toBe(HISTORY_CHANGED);
      expect(seen.length).toBe(calls);
    });

    /** An answer from a note with these words, then the named note made private: no further call. */
    const closesAfter = async (body: string, answer: string, hide: () => void): Promise<void> => {
      put("World models.md", `---\nid: wm1\n---\n# World models\n\n${body}\n`);
      index.sync();
      const { t, seen } = model(answer);
      const thread = (await run(t, "What is a world model?")).thread as string;
      const calls = seen.length;
      hide();
      index.sync();
      const e = await run(t, "And then?", { thread }).catch((x) => x);
      expect(e).toBeInstanceOf(ThreadClosed);
      expect(seen.length).toBe(calls);
    };
    const tagged = () => put("Harbour/Mooring.md", `${MOORING}\n#health\n`);

    test("named by a citation standing in it, or by the first of two labels: closed too", async () => {
      put("Harbour/North Star.md", "# North Star\n\nBright.\n");
      await closesAfter(
        "A world model is a simulator, see [[North Star]].",
        "Meet at North [1] Star.",
        () => put("Harbour/North Star.md", "# North Star\n\nBright. #health\n"),
      );
      await closesAfter(
        "A world model is a simulator: [[Mooring|North Berth]], then [[Mooring|the pier]].",
        "Meet at North Berth [1].",
        tagged,
      );
      put("Harbour/Mooring.md", MOORING);
      await closesAfter(
        "A world model is a simulator, see [[Mooring|North, Berth]].",
        "Meet at North [1], Berth.",
        tagged,
      );
    });

    test("a later turn that repeats the name carries the link on", async () => {
      put("Harbour/Mooring.md", MOORING);
      index.sync();
      // Uncited, so the second turn is not sent the first one's passage again.
      const { t } = model("A simulator, see Mooring.");
      const thread = (await run(t, "What is a world model?")).thread as string;
      // The second turn reads another note, with no such link: the name comes from the first answer.
      put("Kettles.md", "# Kettles\n\nA kettle boils water for tea.\n");
      index.sync();
      const { t: t2, seen } = model("Boil it by the Mooring [1].", "kettle");
      await run(t2, "How does a kettle boil?", { thread });
      expect(JSON.stringify(JSON.parse(seen.at(-1)?.bytes ?? "{}").passages)).not.toContain(
        "Mooring",
      );
      const links = writer.records.threads
        .get(thread, browser(), Date.now())
        ?.turns.map((x) => (x.sent as { links?: { to: string }[] }).links?.map((l) => l.to));
      expect(links?.[1]).toContain("Mooring");
      expect(links?.[1]).toEqual(links?.[0]);
    });

    test("another note of its name does not answer for it", async () => {
      put("World.md", "# World\n");
      await closesAfter(
        "A world model is a simulator, see [[Mooring|North Berth]].",
        "Meet at North Berth [1].",
        () => {
          rmSync(join(root, "Harbour/Mooring.md"));
          put("Private/Mooring.md", MOORING);
          put("Mooring.md", "---\nid: mo2\n---\n# Mooring\n\nAnother.\n");
        },
      );
      // With no id to tell them apart, and the other at the very same path.
      rmSync(join(root, "Mooring.md"));
      rmSync(join(root, "Private/Mooring.md"));
      put("Harbour/Mooring.md", "# Mooring\n\nRopes.\n");
      await closesAfter(
        "A world model is a simulator, see [[Mooring|North Berth]].",
        "Meet at North Berth [1].",
        () => {
          put("Private/Mooring.md", "# Mooring\n\nRopes.\n");
          put("Harbour/Mooring.md", "# Mooring\n\nAnother.\n");
        },
      );
    });

    test("a receipt whose link leads nowhere is not taken as public", () => {
      const sent = (links: unknown) => ({ items: [], sources: [], links });
      const good = { from: "Guide.md", to: "Mooring", words: "Mooring" };
      expect(depsOf(sent([good]))).toHaveLength(1);
      for (const bad of [
        { to: "" },
        { to: " " },
        { to: "%20" },
        { from: "" },
        { words: 1 },
        { at: 1 },
        { id: "" },
      ])
        expect(depsOf(sent([{ ...good, ...bad }])), JSON.stringify(bad)).toBeNull();
    });

    test("an answer kept or saved is private once the note it names is", async () => {
      const { t } = model("A learned simulator, see Mooring [1].");
      const first = await run(t, "What is a world model?");
      await fp.update({ vault: new Vault(root), index, records: writer.records });
      const saved = saveAnswer({ id: first.id as string, vault: new Vault(root), index, writer });
      const kept = keepThread(
        {
          threads: writer.records.threads,
          owner: browser(),
          vault: new Vault(root),
          index,
          writer,
          now: Date.now(),
        },
        first.thread as string,
      );
      for (const { path } of [saved, kept]) {
        expect(path).not.toMatch(/^Private/);
        expect(readFileSync(join(root, path), "utf8")).toMatch(/cites:[\s\S]*Mooring\]\]/);
      }
      tagged();
      index.sync();
      const { t: t2, seen } = model("Nothing.");
      await run(t2, "What is a learned simulator, see Mooring?").catch(() => undefined);
      for (const { path } of [saved, kept])
        expect(JSON.stringify(seen.map((s) => JSON.parse(s.bytes).passages ?? []))).not.toContain(
          path.replace(/^.*\//, "").replace(/\.md$/, ""),
        );
      expect(JSON.stringify(seen.map((s) => JSON.parse(s.bytes).passages ?? []))).not.toContain(
        "Mooring",
      );
    });

    test("renamed before Keep, it is cited where it is now; a file that is no note is not cited", async () => {
      put("Harbour/Fern.csv", "a,b\n");
      put(
        "World models.md",
        "---\nid: wm1\n---\n# World models\n\nA world model is a learned simulator, see [[Mooring]] and [[Fern.csv]].\n",
      );
      index.sync();
      const { t } = model("A learned simulator, see Mooring and Fern.csv [1].");
      const first = await run(t, "What is a world model?");
      rmSync(join(root, "Harbour/Mooring.md"));
      put("West/Wren.md", MOORING);
      index.sync();
      await fp.update({ vault: new Vault(root), index, records: writer.records });
      const saved = saveAnswer({ id: first.id as string, vault: new Vault(root), index, writer });
      const props = readFileSync(join(root, saved.path), "utf8").split("---")[1] as string;
      const cites = (parseYaml(props) as { cites: string[] }).cites.join(" ");
      expect(cites).toContain("Wren");
      expect(cites).not.toContain("Fern");
    });

    test("edited or removed: the thread goes on, and Keep does not cite it", async () => {
      const { t } = model("A learned simulator, see Mooring [1].");
      const first = await run(t, "What is a world model?");
      const thread = first.thread as string;
      put("Harbour/Mooring.md", `${MOORING}\nEdited since.\n`);
      index.sync();
      expect((await run(t, "And then?", { thread })).turn).toBe(2);
      rmSync(join(root, "Harbour/Mooring.md"));
      index.sync();
      expect((await run(t, "And after that?", { thread })).turn).toBe(3);
      await fp.update({ vault: new Vault(root), index, records: writer.records });
      const deps = {
        threads: writer.records.threads,
        owner: browser(),
        vault: new Vault(root),
        index,
        writer,
        now: Date.now(),
      };
      const kept = keepThread(deps, thread);
      expect(kept.path).not.toMatch(/^Private/);
      const props = readFileSync(join(root, kept.path), "utf8").split("---")[1] as string;
      expect((parseYaml(props) as { cites: string[] }).cites).toEqual(["[[World models]]"]);
    });

    test("a cited note that holds a link is still named by its title in the short form", async () => {
      const { t, seen } = model("A learned simulator, see Mooring [1].");
      const first = await run(t, "What is a world model?");
      await run(t, "And then?", { thread: first.thread as string });
      const short = history(seen[2]?.bytes ?? "{}").find((h) => h.part === "short");
      expect(short?.text).toContain("Sources: World models");
    });

    test("one the answer does not name closes nothing, however many links its table holds", async () => {
      const rows = Array.from({ length: 300 }, (_, n) => `| [[Person ${n}]] | crew |`);
      put(
        "People.md",
        `# People\n\n| Who | What |\n| --- | --- |\n${rows.join("\n")}\n| Zebra | simulator |\n`,
      );
      put("Person 7.md", "# Person 7\n\nHello.\n");
      index.sync();
      const { t } = model("A learned simulator.");
      const first = await run(t, "What is the Zebra simulator?", {});
      const thread = first.thread as string;
      const kept = writer.records.threads.get(thread, browser(), Date.now())?.turns[0]?.sent;
      expect((kept as { links?: unknown[] }).links).toBeUndefined();
      put("Person 7.md", "# Person 7\n\nHello. #health\n");
      put("Harbour/Mooring.md", `${MOORING}\n#health\n`);
      index.sync();
      expect((await run(t, "And then?", { thread })).turn).toBe(2);
    });

    test("made private once the answer is there: Keep puts the thread in Private", async () => {
      const { t } = model("A learned simulator, see Mooring [1].");
      const first = await run(t, "What is a world model?");
      put("Harbour/Mooring.md", `${MOORING}\n#health\n`);
      index.sync();
      await fp.update({ vault: new Vault(root), index, records: writer.records });
      const kept = keepThread(
        {
          threads: writer.records.threads,
          owner: browser(),
          vault: new Vault(root),
          index,
          writer,
          now: Date.now(),
        },
        first.thread as string,
      );
      expect(kept.path).toMatch(/^Private\/Answers\//);
    });
  });

  test("an edited source closes the thread without a mark, and no call is made", async () => {
    const { t, seen } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    const calls = seen.length;
    put(
      "World models.md",
      "---\nid: wm1\n---\n# World models\n\nA world model is a learned simulator. Edited.\n",
    );
    index.sync();
    const e = await run(t, "And then?", { thread: first.thread as string }).catch((x) => x);
    expect(e).toBeInstanceOf(ThreadClosed);
    expect(e.message).toBe(THREAD_CHANGED);
    expect(seen.length).toBe(calls);
    expect(
      writer.records.threads.get(first.thread as string, browser(), Date.now())?.turns[0]?.private,
    ).toBe(false);
  });

  test("a note changed after the chain check and before the history is built: refused, nothing sent", async () => {
    const { t, seen } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    const calls = seen.length;
    // The key is read after the chain check and before the request is built: the note changes then.
    let reads = 0;
    const changing = {
      get: async () => {
        if (reads++ === 0)
          put("World models.md", "---\nid: wm1\n---\n# World models\n\nChanged meanwhile.\n");
        return KEY;
      },
    };
    const e = await askInThread({
      threads: writer.records.threads,
      owner: browser(),
      thread: first.thread as string,
      question: "And then?",
      vault: new Vault(root),
      index,
      keychain: changing,
      transport: t,
      records: writer.records,
    }).catch((x) => x);
    expect(e).toBeInstanceOf(BoundaryError);
    expect(e.message).toBe(HISTORY_CHANGED);
    expect(seen.length).toBe(calls);
  });

  test("a passage found afresh and carried too is sent once, cited by its fresh number", async () => {
    const { t, seen } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    await run(t, "What is a world model really?", { thread: first.thread as string });
    const p = passages(seen[3]?.bytes ?? "{}").map((x) => x.text);
    expect(new Set(p).size).toBe(p.length);
    const earlier = history(seen[3]?.bytes ?? "{}").find((x) => x.part === "answer")?.text ?? "";
    expect(earlier).toContain("[1]");
  });

  test("an answer made from earlier turns is not saved once a note behind them is private", async () => {
    const { t } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    // A follow-up whose own passages come from another note: the earlier turn reaches it as history.
    const { t: t2 } = model("The gripper friction was halved [1].", "gripper friction");
    await run(t2, "And the gripper?", { thread: first.thread as string });
    await run(t2, "Why the gripper?", { thread: first.thread as string });
    // A fourth turn: the first reaches it only as a short form, its passages not carried.
    const second = await run(t2, "More on the gripper friction?", {
      thread: first.thread as string,
    });
    rmSync(join(root, "World models.md"));
    put(
      "Private/World models.md",
      "---\nid: wm1\n---\n# World models\n\nA world model is a learned simulator that predicts what happens next.\n\n## Uses\n\nPlanning with a world model lets an agent imagine futures.\n",
    );
    index.sync();
    expect(second.sources.map((x) => x.path)).not.toContain("World models.md");
    expect(() => saveAnswer({ id: second.id, vault: new Vault(root), index, writer })).toThrow(
      AskChanged,
    );
  });

  test("an answer of a thread marked private saves to Private/Answers/, even once its note is public again", async () => {
    const { t } = model("A world model is a learned simulator [1].");
    const first = await run(t, "What is a world model?");
    const text =
      "---\nid: wm1\n---\n# World models\n\nA world model is a learned simulator that predicts what happens next.\n\n## Uses\n\nPlanning with a world model lets an agent imagine futures.\n";
    rmSync(join(root, "World models.md"));
    put("Private/World models.md", text);
    index.sync();
    writer.records.threads.markPrivate(first.thread as string, browser(), [0], Date.now());
    rmSync(join(root, "Private/World models.md"));
    put("World models.md", text);
    index.sync();
    const saved = saveAnswer({ id: first.id, vault: new Vault(root), index, writer });
    expect(saved.private).toBe(true);
    expect(saved.path.startsWith("Private/Answers/")).toBe(true);
  });

  test("a saved answer sent in the first turn carries into a follow-up (the full browser file's refusal)", async () => {
    const { t, seen } = model("A world model is a learned simulator [1].");
    const before = await run(t, "What is a world model?");
    const saved = saveAnswer({ id: before.id as string, vault: new Vault(root), index, writer });
    expect(saved.path.startsWith("Answers/")).toBe(true);
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const first = await run(t, "What is a world model?");
    // The saved answer is one of the notes the first turn sent.
    const sent = depsOf(
      writer.records.threads.get(first.thread as string, browser(), Date.now())?.turns[0]?.sent,
    );
    expect(sent?.map((d) => d.path)).toContain(saved.path);
    const second = await run(t, "What is it used for?", { thread: first.thread as string });
    expect(second.turn).toBe(2);
    expect(history(seen[seen.length - 1]?.bytes ?? "{}").length).toBeGreaterThan(0);
  });

  test("a saved answer rewritten by Pompom's rename does not refuse a later follow-up repeating it", async () => {
    const { t } = model("A world model is a learned simulator [1].");
    const before = await run(t, "What is a world model?");
    const saved = saveAnswer({ id: before.id as string, vault: new Vault(root), index, writer });
    expect(saved.path.startsWith("Answers/")).toBe(true);
    // Pompom renames a note the answer cites: the answer is rewritten (a change recent undo keeps,
    // both sides), then the note is named back.
    const target = "World models.md";
    const ctx: Context = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      settle: async () => void ctx.index().sync(),
    });
    try {
      const rename = COMMANDS.find((c) => c.name === "note rename");
      if (!rename) throw new Error("no rename");
      await rename.run(ctx, rename.input.parse({ note: target, name: "Renamed note" }));
      await rename.run(ctx, rename.input.parse({ note: "Renamed note.md", name: "World models" }));
    } finally {
      ctx.close();
    }
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const first = await run(t, "What is a world model?");
    const second = await run(t, "What is it used for?", { thread: first.thread as string });
    expect(second.turn).toBe(2);
  });

  test("dependencies are kept once each, however many turns carry them", async () => {
    const { t, seen } = model("A world model is a learned simulator [1].");
    let id = (await run(t, "What is a world model?")).thread as string;
    for (let i = 0; i < 6; i++) id = (await run(t, `And ${i}?`, { thread: id })).thread as string;
    const thread = writer.records.threads.get(id, browser(), Date.now());
    const deps = depsOf(thread?.turns.at(-1)?.sent) ?? [];
    expect(deps.length).toBeLessThan(20);
    expect(seen.length).toBe(14);
  });

  test("no call ever carries a private note's words, across turns", async () => {
    const { t, seen } = model("Yes [1].");
    const first = await run(t, "What is a world model?");
    await run(t, "What doubts are there about world models?", { thread: first.thread as string });
    for (const s of seen) expect(s.bytes).not.toContain("SECRET");
  });

  test("a follow-up repeating a private passage goes on, and its answer can be kept public (private-strictness card 1)", async () => {
    const { t, seen } = model("Yes [1].");
    const first = await run(t, "What is a world model?");
    const calls = seen.length;
    const f = await run(t, "SECRET world model doubts in my diary, kept apart?", {
      thread: first.thread as string,
    });
    expect(seen.length).toBeGreaterThan(calls);
    expect(seen.some((s) => s.bytes.includes("SECRET world model doubts"))).toBe(true);
    const thread = writer.records.threads.get(first.thread as string, browser(), Date.now());
    expect(thread?.turns.map((x) => x.private)).toEqual([false, false]);
    expect(saveAnswer({ id: f.id as string, vault: new Vault(root), index, writer }).private).toBe(
      false,
    );
  });

  test("a thread belongs to its client: the terminal cannot follow up the browser's", async () => {
    const { t, seen } = model("Yes [1].");
    const first = await run(t, "What is a world model?");
    const calls = seen.length;
    await expect(
      run(t, "And then?", { thread: first.thread as string, owner: terminal() }),
    ).rejects.toBeInstanceOf(ThreadNotFound);
    await expect(run(t, "And then?", { thread: "nonexistent" })).rejects.toBeInstanceOf(
      ThreadNotFound,
    );
    expect(seen.length).toBe(calls);
  });

  test("one turn at a time: a second follow-up while one runs waits", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { t } = model("Yes [1].");
    const first = await run(t, "What is a world model?");
    const slow: ModelTransport = {
      async send(x) {
        await gate;
        return t.send(x);
      },
    };
    const a = run(slow, "And then?", { thread: first.thread as string });
    await expect(run(t, "And more?", { thread: first.thread as string })).rejects.toBeInstanceOf(
      ThreadBusy,
    );
    release();
    await a;
  });

  test("a thread forgotten while the answer is written is not brought back", async () => {
    const { t } = model("Yes [1].");
    const first = await run(t, "What is a world model?");
    const forgetting: ModelTransport = {
      async send(x) {
        if (x.purpose === "ask.answer")
          writer.records.threads.forget(first.thread as string, browser());
        return t.send(x);
      },
    };
    await expect(
      run(forgetting, "And then?", { thread: first.thread as string }),
    ).rejects.toBeInstanceOf(ThreadMoved);
    expect(writer.records.threads.get(first.thread as string, browser(), Date.now())).toBeNull();
  });

  test("also what the model knows: with nothing found it answers alone; off, nothing is sent", async () => {
    const { t, seen } = model("From what I know, zebras are striped.", "zebra stripes");
    await expect(run(t, "Why are zebras striped?")).rejects.toBeInstanceOf(AskNothingFound);
    expect(seen.map((s) => s.purpose)).toEqual(["ask.searches"]);
    const a = await run(t, "Why are zebras striped?", { withModelKnowledge: true });
    expect(a.withModelKnowledge).toBe(true);
    expect(seen.at(-1)?.purpose).toBe("ask.open");
    expect(passages(seen.at(-1)?.bytes ?? "{}")).toEqual([]);
    // Citing nothing, it is marked as having no source (part B); the screen labels it the model's.
    expect(a.segments).toEqual([{ text: "From what I know, zebras are striped.", noSource: true }]);
  });
});

describe("a first question repeating a private passage (docs/private-strictness-plan.md, card 1)", () => {
  const COPIED = "SECRET world model doubts in my diary, kept apart: what are they about?";

  test("sent at once, with no wait, no refusal and no mark; the thread carries on", async () => {
    // The old copy check's fingerprints are not ready: nothing waits for them any more.
    fp.invalidate();
    const { t, seen } = model("A learned simulator [1].");
    const a = await run(t, COPIED);
    expect(seen.map((x) => x.purpose)).toEqual(["ask.searches", "ask.answer"]);
    const logged = writer.records.calls(2);
    for (const c of logged) expect(c.receipt).not.toHaveProperty("sentAnyway");
    const thread = writer.records.threads.get(a.thread as string, browser(), Date.now());
    expect(thread?.turns[0]?.private).toBe(false);
    expect(thread?.turns[0]).not.toHaveProperty("copied", true);
    await run(t, "And then?", { thread: a.thread as string });
    expect(saveAnswer({ id: a.id as string, vault: new Vault(root), index, writer }).private).toBe(
      false,
    );
  });
});

describe("no question is refused, held or kept waiting for its words (private-strictness plan, section 6)", () => {
  // Pieces a question may be made of: private passages whole and in part, public words, Chinese,
  // mixed text, punctuation and emoji, joined to any length the bar takes (2,000 characters).
  const PRIVATE = "SECRET world model doubts in my diary, kept apart";
  const piece = fc.oneof(
    fc.constant(PRIVATE),
    fc.constant(PRIVATE.split(" ").slice(2, 10).join(" ")),
    fc.constant("世界模型的疑问写在日记里"),
    fc.constant("The gripper friction was halved in the robot hand"),
    fc.constant("🐹 —「」, ?"),
    fc.string({ unit: "grapheme", minLength: 1, maxLength: 40 }),
  );
  const question = fc
    .array(piece, { minLength: 1, maxLength: 60 })
    .map((xs) => xs.join(" ").trim().slice(0, 2000))
    .filter((q) => q.length > 0);

  test("each goes to the model at once, first question or follow-up, and the thread stays public", async () => {
    // One question first, untimed: a cold first run (modules, the index) took 2.6 s on the Windows
    // runner (29 November 2026), which is loading, not a wait for a check.
    await run(model("A learned simulator [1].").t, "What is a world model?");
    await fc.assert(
      fc.asyncProperty(question, fc.boolean(), async (q, follow) => {
        const { t, seen } = model("A learned simulator [1].");
        const first = follow ? await run(t, "What is a world model?") : undefined;
        const before = seen.length;
        const started = performance.now();
        const a = await run(t, q, first ? { thread: first.thread as string } : {});
        // No wait for a check: under the old wait (ASK_CHECK_WAIT_MS was 5 s), with room for a slow
        // Windows runner.
        expect(performance.now() - started).toBeLessThan(4000);
        expect(seen.length).toBeGreaterThan(before);
        const thread = writer.records.threads.get(a.thread as string, browser(), Date.now());
        for (const turn of thread?.turns ?? []) expect(turn.private).toBe(false);
      }),
      { numRuns: 30 },
    );
  });
});

describe("a follow-up never sends more than its passages' places (Codex, Ask part B0)", () => {
  test("with 24 fresh passages, at most six earlier ones are carried", async () => {
    // Twelve notes for each question, each a hit and its short note's other paragraphs.
    for (const word of ["beta", "gamma"])
      for (let i = 0; i < 12; i++)
        put(
          `${word}/${word} ${i}.md`,
          `# ${word} ${i}\n\nThe ${word}zz reading number ${i}.\n\nA plain line ${i}a.\n\nAnother plain line ${i}b.\n`,
        );
    index.sync();
    const cites = Array.from({ length: 24 }, (_, i) => `[${i + 1}]`).join(" ");
    const { t, seen } = model(`Readings ${cites}.`, "betazz");
    const first = await run(t, "What are the betazz readings?");
    expect(passages(seen[1]?.bytes ?? "{}").length).toBeGreaterThan(18);
    const { t: t2, seen: seen2 } = model(`More ${cites}.`, "gammazz");
    await run(t2, "And the gammazz readings?", { thread: first.thread as string });
    const sent = passages(seen2[1]?.bytes ?? "{}");
    expect(sent.length).toBeLessThanOrEqual(30);
    expect(sent.filter((p) => p.text.includes("beta")).length).toBeGreaterThan(0);
  });
});
