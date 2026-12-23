// Every request Pompom makes to a cloud model, checked as one list (security card S2): none holds
// the words of a link to a private note. The list is the purposes themselves: a new kind of request
// fails here until it is run below, and a new field of one fails until it is looked at too.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseNoteKept } from "../markdown/parse.ts";
import { constant } from "../privacy/boundary.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { askInThread } from "./ask-thread.ts";
import { callModel, type ModelTransport, PURPOSES, type Purpose, useTicket } from "./call.ts";

// Watched, never changed: how many times a note is read.
vi.mock("../markdown/parse.ts", { spy: true });

let dir: string;
let root: string;
let writer: VaultWriter;
let index: SearchIndex;
const keys = { get: async () => ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-") };

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-cloud-requests-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", "version: 1\nid: c1oudv4c1t0k2zzz\nprivate_tags: [health]\n");
  put("Private/Old Harbour.md", "# Old Harbour\n\nNothing here.\n");
  put(
    "World models.md",
    '---\ncreated_by: "[[Old Harbour]]"\n---\n# World models and [[Old Harbour]]\n\n## Near [[Private/Old Harbour]]\n\nA world model is a learned simulator, see [[Old Harbour|the blue boat]] and [my berth](Private/Old%20Harbour.md), that predicts what happens next.\n\n| Model | Berth |\n| --- | --- |\n| World model | [[Old Harbour]] |\n',
  );
  writer = new VaultWriter(new Vault(root), join(dir, "cache"));
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
});

afterEach(() => {
  index.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** What each request may hold. A field added to one belongs here only once its words are checked. */
const FIELDS: Record<Purpose, string[]> = {
  check: ["prompt"],
  "ask.searches": ["history", "question", "today"],
  "ask.answer": ["history", "passages", "question", "today"],
  "ask.open": ["history", "passages", "question", "today"],
};

/** The same for each record of a request's two lists. */
const ITEMS = {
  passages: ["text", "from", "agent", "untrusted", "inferred"],
  history: ["turn", "part", "text"],
};

test("no request to a cloud model holds the words of a link to a private note, first or following", async () => {
  const seen: { purpose: Purpose; bytes: string }[] = [];
  const transport: ModelTransport = {
    async send({ purpose, bytes, ticket }) {
      if (!useTicket(ticket)) throw new Error("no ticket");
      seen.push({ purpose, bytes: bytes.toString("utf8") });
      // The answer repeats all it was given, so whatever one request holds the next would carry.
      const text =
        purpose === "ask.searches"
          ? "world model"
          : purpose === "check"
            ? "ok"
            : (JSON.parse(bytes.toString("utf8")) as { passages: { text: string }[] }).passages
                .map((p, i) => `${p.text.replace(/\s+/g, " ")} [${i + 1}].`)
                .join(" ");
      return { text, tokensIn: 1, tokensOut: 1, stop: "finished" };
    },
  };
  const common = {
    vault: new Vault(root),
    index,
    keychain: keys,
    transport,
    records: writer.records,
  };
  await callModel({
    ...common,
    purpose: "check",
    build: () => ({ prompt: constant("check.prompt") }),
  });
  for (const withModelKnowledge of [false, true]) {
    const turn = {
      ...common,
      threads: writer.records.threads,
      owner: { vault: root, client: "browser" as const },
      ...(withModelKnowledge ? { withModelKnowledge: true } : {}),
    };
    const first = await askInThread({ ...turn, question: "What is a world model?" });
    await askInThread({
      ...turn,
      question: "And what does a world model predict?",
      thread: first.thread as string,
    });
  }

  // Every purpose there is was sent, and each with nothing but the fields looked at.
  expect([...new Set(seen.map((s) => s.purpose))].sort()).toEqual(Object.keys(PURPOSES).sort());
  const held = new Map<Purpose, Set<string>>();
  for (const s of seen) {
    const keysOf = held.get(s.purpose) ?? new Set();
    for (const k of Object.keys(JSON.parse(s.bytes))) keysOf.add(k);
    held.set(s.purpose, keysOf);
  }
  expect(Object.fromEntries([...held].map(([p, k]) => [p, [...k].sort()]))).toEqual(FIELDS);
  // And each passage and earlier turn in them, the same.
  for (const [list, allowed] of Object.entries(ITEMS)) {
    const records = seen.flatMap((s) => JSON.parse(s.bytes)[list] ?? []);
    expect(records.length, list).toBeGreaterThan(0);
    for (const r of records)
      expect(
        Object.keys(r).filter((k) => !allowed.includes(k)),
        list,
      ).toEqual([]);
  }
  for (const s of seen) {
    expect(s.bytes, s.purpose).not.toMatch(/Harbour|blue boat|my berth/);
  }
  // Not empty for a wrong reason: the passages did go, with the links hidden.
  for (const p of ["ask.answer", "ask.open"])
    expect(seen.find((s) => s.purpose === p)?.bytes).toContain("(a note left out)");
});

test("a note is read again once with its links into Private hidden, however many of its paragraphs go", async () => {
  for (let i = 0; i < 4; i++) put(`Private/Berth ${i}.md`, `# Berth ${i}\n`);
  put(
    "World models.md",
    `# World models\n\n${[0, 1, 2, 3].map((i) => `A world model is a learned simulator ${i}, see [[Berth ${i}]].`).join("\n\n")}\n`,
  );
  index.sync();
  let sent = "";
  const transport: ModelTransport = {
    async send({ purpose, bytes, ticket }) {
      if (!useTicket(ticket)) throw new Error("no ticket");
      if (purpose === "ask.answer") sent = bytes.toString("utf8");
      const text = purpose === "ask.searches" ? "world model" : "A learned simulator [1].";
      return { text, tokensIn: 1, tokensOut: 1, stop: "finished" };
    },
  };
  vi.mocked(parseNoteKept).mockClear();
  await askInThread({
    vault: new Vault(root),
    index,
    keychain: keys,
    transport,
    records: writer.records,
    threads: writer.records.threads,
    owner: { vault: root, client: "browser" as const },
    question: "What is a world model?",
  });
  expect(sent.match(/\(a note left out\)/g)?.length).toBeGreaterThan(1);
  expect(sent).not.toContain("Berth");
  const hidden = vi
    .mocked(parseNoteKept)
    .mock.calls.map((c) => c[1])
    .filter((text) => text.includes("(a note left out)"));
  expect(new Set(hidden).size).toBe(1);
});

test("a paragraph is not sent when its note, read with the links hidden, does not match place for place", async () => {
  put(
    "World models.md",
    "# World models\n\nA world model is a learned simulator, see [[Old Harbour]].\n\nAnother world model stays.\n",
  );
  index.sync();
  const real = vi.mocked(parseNoteKept).getMockImplementation();
  const { parseNoteKept: read } =
    await vi.importActual<typeof import("../markdown/parse.ts")>("../markdown/parse.ts");
  let moved = 0;
  vi.mocked(parseNoteKept).mockImplementation((path, text) => {
    if (!text.includes("(a note left out)")) return read(path, text);
    moved++;
    return read(path, `\n${text}`);
  });
  let sent = "";
  const transport: ModelTransport = {
    async send({ purpose, bytes, ticket }) {
      if (!useTicket(ticket)) throw new Error("no ticket");
      if (purpose === "ask.answer") sent = bytes.toString("utf8");
      const text = purpose === "ask.searches" ? "world model" : "It stays [1].";
      return { text, tokensIn: 1, tokensOut: 1, stop: "finished" };
    },
  };
  try {
    await askInThread({
      vault: new Vault(root),
      index,
      keychain: keys,
      transport,
      records: writer.records,
      threads: writer.records.threads,
      owner: { vault: root, client: "browser" as const },
      question: "What is a world model?",
    });
  } finally {
    vi.mocked(parseNoteKept).mockImplementation(real ?? read);
  }
  expect(moved).toBeGreaterThan(0);
  expect(sent).toContain("Another world model stays.");
  expect(sent).not.toMatch(/learned simulator|Harbour/);
});
