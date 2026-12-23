// The chain check over an Ask thread: which turns are private now, and where the next may go.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { captureInput, today } from "../privacy/boundary.ts";
import { noteFacts } from "../privacy/classify.ts";
import { QuoteFingerprints } from "../privacy/quotes.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import type { ThreadTurn } from "../write/ask-threads.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { checkChain, depsOf, routeFor } from "./ask-chain.ts";
import { AskCancelled, callModel, type ModelTransport, useTicket } from "./call.ts";

const VAULT_ID = "ch41nv4c1t0k2zzz";
let dir: string;
let root: string;
let vault: Vault;
let index: SearchIndex;
let writer: VaultWriter;
let fp: QuoteFingerprints | undefined;

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-chain-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put("Gripper.md", "# Gripper\n\nThe gripper friction was halved.\n");
  put("Arm.md", "---\nid: arm1\n---\n# Arm\n\nThe arm reaches far.\n");
  put("Private/Plan.md", "# Plan\n\nSECRET the whole gripper plan is written down here today.\n");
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
  fp?.close();
  index.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A receipt as the boundary makes it: each passage's note, by id where it has one, and its paragraph. */
const receipt = (...paths: string[]) => ({
  items: paths.map((path, i) => {
    const text = readFileSync(join(root, path), "utf8");
    const para = parseNote(path, text).paragraphs[0]?.hash ?? "";
    const id = noteFacts(path, text).id;
    return {
      field: "passages",
      n: i + 1,
      sources: [{ path, hash: sha256(Buffer.from(text)), ...(id ? { id } : {}) }],
      locator: { path, pos: 0, hash: para },
    };
  }),
  sources: [],
});
const turn = (question: string, sent: unknown, extra: Partial<ThreadTurn> = {}): ThreadTurn => ({
  question,
  answer: [],
  sources: [],
  sent,
  private: false,
  screenshotDerived: false,
  at: 0,
  ...extra,
});

describe("the chain check", () => {
  test("a public thread stays public and goes to the cloud", () => {
    const p = checkChain(vault, index, [
      turn("What about the gripper?", receipt("Gripper.md")),
      turn("And the arm?", receipt("Arm.md")),
    ]);
    expect(p).toEqual(["public", "public"]);
    expect(routeFor(p)).toBe("cloud");
  });

  test("a note with no id moved away and replaced by another at its path is not public", () => {
    const sent = receipt("Gripper.md");
    rmSync(join(root, "Gripper.md"));
    put("Private/Gripper.md", "# Gripper\n\nThe gripper friction was halved.\n");
    put("Gripper.md", "# Gripper\n\nThe gripper friction was halved.\n\nAnd more.\n");
    expect(checkChain(vault, index, [turn("one", sent)])).toEqual(["unknown"]);
    expect(routeFor(checkChain(vault, index, [turn("one", sent)]))).toBe("none");
  });

  test("a note gone private makes its turn and every later one private, and the route none", () => {
    const turns = [
      turn("one", receipt("Gripper.md")),
      turn("two", receipt("Arm.md")),
      turn("three", receipt("Gripper.md")),
    ];
    put("Arm.md", "---\nid: arm1\n---\n# Arm\n\nThe arm reaches far. #health\n");
    index.sync();
    const p = checkChain(vault, index, turns);
    expect(p).toEqual(["public", "private", "private"]);
    expect(routeFor(p)).toBe("none");
  });

  test("a mark stays even when the note is public again", () => {
    const p = checkChain(vault, index, [
      turn("one", receipt("Gripper.md"), { private: true }),
      turn("two", receipt("Arm.md")),
    ]);
    expect(p).toEqual(["private", "private"]);
  });

  test("history's notes count: a turn given an answer from a note now private is private", () => {
    const sent = {
      items: [
        {
          field: "history",
          n: 1,
          sources: [],
          deps: [
            {
              path: "Arm.md",
              id: "arm1",
              hash: sha256(readFileSync(join(root, "Arm.md"))),
              para: parseNote("Arm.md", readFileSync(join(root, "Arm.md"), "utf8")).paragraphs[0]
                ?.hash,
            },
          ],
        },
      ],
      sources: [],
    };
    expect(checkChain(vault, index, [turn("two", sent)])).toEqual(["public"]);
    put("Arm.md", "---\nid: arm1\n---\n# Arm\n\nThe arm reaches far. #health\n");
    index.sync();
    expect(checkChain(vault, index, [turn("two", sent)])).toEqual(["private"]);
    rmSync(join(root, "Arm.md"));
    // Gone: not public this time, but not marked either.
    expect(checkChain(vault, index, [turn("two", sent)])).toEqual(["unknown"]);
  });

  test("an origin not public counts only when written out, as unknown; copied words never count; a screenshot or an unreadable receipt: not public", () => {
    put("Origin.md", "# Origin\n\nWords quoted from here.\n");
    const quoted = turn("Is it?", receipt("Gripper.md"), {
      about: "Words quoted",
      origin: { path: "Origin.md", hash: "not the same note" },
    });
    // Written out (Keep, Put, a handover): not public while the origin may not be the same note.
    expect(checkChain(vault, index, [quoted])).toEqual(["unknown"]);
    // On the way to the model: the user's own words, nothing closed (private-strictness card 3).
    expect(checkChain(vault, index, [quoted], "setting")).toEqual(["public"]);
    // An origin gone private is never a mark kept for good: the next turn is not marked private.
    put("Origin.md", "# Origin\n\nWords quoted from here. #health\n");
    index.sync();
    const later = turn("And then?", receipt("Gripper.md"));
    expect(checkChain(vault, index, [quoted, later])).toEqual(["unknown", "unknown"]);
    expect(checkChain(vault, index, [quoted, later], "setting")).toEqual(["public", "public"]);
    // A question repeating a private passage: no longer matched at all (card 1).
    const copied = turn(
      "SECRET the whole gripper plan is written down here today?",
      receipt("Gripper.md"),
    );
    expect(checkChain(vault, index, [copied])).toEqual(["public"]);
    expect(
      checkChain(vault, index, [turn("x", receipt("Gripper.md"), { screenshotDerived: true })]),
    ).toEqual(["unknown"]);
    // With the screenshots setting on, the same turn is public for a cloud call (capture step 5,
    // 2d), and still not for writing or a handover (the default rule).
    put(
      "pompom.yaml",
      `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\nscreenshots_to_cloud: on\n`,
    );
    expect(
      checkChain(
        vault,
        index,
        [turn("x", receipt("Gripper.md"), { screenshotDerived: true })],
        "setting",
      ),
    ).toEqual(["public"]);
    expect(
      checkChain(vault, index, [turn("x", receipt("Gripper.md"), { screenshotDerived: true })]),
    ).toEqual(["unknown"]);
    put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
    expect(checkChain(vault, index, [turn("x", { nonsense: true })])).toEqual(["unknown"]);
    // Malformed receipts are not read as having no notes.
    for (const bad of [
      { items: [{ sources: [{ path: 3 }] }], sources: [] },
      { items: [{}], sources: [] },
      { items: [{ field: "passages", sources: null }], sources: [] },
      { items: [{ field: "history", sources: [] }], sources: [] },
      { items: [], sources: [{ path: "Private/Plan.md" }, 7] },
      { items: [] },
    ])
      expect(depsOf(bad)).toBeNull();
    // The receipt's own list of notes counts too: a private note at its path marks the turn,
    // even if it may not be the same note, since marking more private is never wrong.
    expect(
      checkChain(vault, index, [
        turn("x", { items: [], sources: [{ path: "Private/Plan.md", hash: "x" }] }),
      ]),
    ).toEqual(["private"]);
  });

  test("a call stopped by the user sends nothing, even after the key has been read", async () => {
    let sentCount = 0;
    const transport: ModelTransport = {
      async send() {
        sentCount++;
        return { text: "phrases", tokensIn: 1, tokensOut: 1, stop: "finished" };
      },
    };
    const stop = new AbortController();
    await expect(
      callModel({
        purpose: "ask.searches",
        vault,
        index,
        keychain: {
          get: async () => {
            stop.abort();
            return ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
          },
        },
        transport,
        records: writer.records,
        signal: stop.signal,
        build: () => ({
          question: captureInput("question", "And then?"),
          today: today(0, "UTC"),
        }),
      }),
    ).rejects.toBeInstanceOf(AskCancelled);
    expect(sentCount).toBe(0);
  });

  test("the call log names the notes behind history it sent", async () => {
    const transport: ModelTransport = {
      async send({ ticket }) {
        if (!useTicket(ticket)) throw new Error("no ticket");
        return { text: "phrases", tokensIn: 1, tokensOut: 1, stop: "finished" };
      },
    };
    await callModel({
      purpose: "ask.searches",
      vault,
      index,
      keychain: { get: async () => ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-") },
      transport,
      records: writer.records,
      build: (reads) => ({
        question: captureInput("question", "And then?"),
        today: today(0, "UTC"),
        history: reads.history([
          {
            turn: 1,
            part: "answer",
            text: "The arm reaches far.",
            deps: [
              { path: "Arm.md", id: "arm1", hash: sha256(readFileSync(join(root, "Arm.md"))) },
            ],
          },
        ]),
      }),
    });
    const logged = JSON.stringify(writer.records.calls(1)[0]);
    expect(logged).toContain("Arm.md");
    expect(logged).toContain("arm1");
  });
});
