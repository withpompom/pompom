import { cpSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { expectations, SAMPLE_VAULT } from "../../test/sample.ts";
import { Vault } from "../vault/vault.ts";
import { search } from "./search.ts";
import { SearchIndex } from "./store.ts";

const NOW = Date.UTC(2026, 9, 6);
const temps: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `pompom-${name}-`));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const index = new SearchIndex(new Vault(SAMPLE_VAULT), temp("index"));
index.sync();
const paths = (q: string, limit = 20) => search(index, q, { now: NOW, limit }).map((r) => r.path);
const titleOf = (p: string) => p.slice(p.lastIndexOf("/") + 1, -3);
const shared = new Set(
  (expectations as unknown as { sharedTitles: { paths: string[] }[] }).sharedTitles.flatMap(
    (s) => s.paths,
  ),
);

describe("gate check 1: every note is found", () => {
  for (const [path, n] of Object.entries(expectations.notes)) {
    if (!shared.has(path))
      test(`title of ${path} comes first`, () => expect(paths(titleOf(path))[0]).toBe(path));
    test(`phrase from ${path} is on the first page`, () => expect(paths(n.phrase)).toContain(path));
    if (n.typo)
      test(`misspelt title "${n.typo}" finds ${path}`, () =>
        expect(paths(n.typo as string)[0]).toBe(path));
  }
  for (const s of (
    expectations as unknown as {
      sharedTitles: { title: string; paths: string[]; qualified: Record<string, string> }[];
    }
  ).sharedTitles) {
    test(`notes sharing the title "${s.title}"`, () => {
      const r = paths(s.title);
      for (const p of s.paths) expect(r).toContain(p);
      for (const [q, p] of Object.entries(s.qualified)) expect(paths(q)[0]).toBe(p);
    });
  }
});

describe("expected searches", () => {
  const list = (
    expectations as unknown as {
      searches: {
        query: string;
        first?: string;
        firstPage?: string[];
        rankAbove?: [string, string];
      }[];
    }
  ).searches;
  for (const s of list) {
    test(s.query, () => {
      const r = paths(s.query);
      if (s.first) expect(r[0]).toBe(s.first);
      for (const p of s.firstPage ?? []) expect(r).toContain(p);
      if (s.rankAbove) {
        expect(r).toContain(s.rankAbove[0]);
        const below = r.indexOf(s.rankAbove[1]);
        if (below !== -1) expect(r.indexOf(s.rankAbove[0])).toBeLessThan(below);
      }
    });
  }
});

describe("Chinese and mixed queries", () => {
  const cases: [string, string][] = [
    ["世界模型", "World models.md"],
    ["世界", "世界模型综述.md"],
    ["模型预测", "模型预测控制.md"],
    ["机器人", "机器人.md"],
    ["茶", "茶.md"],
    ["泡茶", "Inbox/随手记.md"],
    ["强化学习", "模型预测控制.md"],
    ["重新规划", "模型预测控制.md"],
    ["误差", "模型预测控制.md"],
    ["潜空间", "世界模型综述.md"],
    ["摩擦力", "机器人.md"],
    ["日记", "Private/日记.md"],
    ["公园", "Private/日记.md"],
    ["绿茶", "茶.md"],
    ["水温", "茶.md"],
    ["国庆", "Daily/2026-10-01.md"],
    ["随手记", "Inbox/随手记.md"],
    ["预测控制", "模型预测控制.md"],
    ["打碎", "机器人.md"],
    ["world model 训练", "Mixed 中英 notes.md"],
    ["PyTorch 训练", "Mixed 中英 notes.md"],
    ["机器人 logs", "Mixed 中英 notes.md"],
  ];
  for (const [q, want] of cases) test(`${q} → ${want}`, () => expect(paths(q, 3)).toContain(want));
  test("one Chinese character also finds it in note text", () => {
    expect(paths("茶")).toEqual(expect.arrayContaining(["茶.md", "Inbox/随手记.md"]));
    expect(paths("茶")[0]).toBe("茶.md");
  });
  test("English words in a mixed query still have to match", () => {
    expect(paths("机器人 zzzz")).toEqual([]);
  });
});

test("results carry a passage with highlights, a match count and a reason", () => {
  const [r] = search(index, "compounding error", { now: NOW });
  expect(r?.path).toBe("World models.md");
  const hl = r?.passage.highlights ?? [];
  expect(hl.length).toBeGreaterThan(0);
  const [s, e] = hl[0] as [number, number];
  expect(r?.passage.text.slice(s, e).toLowerCase()).toBe("compounding");
  expect(r?.passage.headingPath).toEqual(["World models", "Why they matter", "Open problems"]);
  expect(search(index, "World models", { now: NOW })[0]?.why).toBe("title");
  expect(search(index, "Wrold models", { now: NOW })[0]?.why).toBe("title");
});

test("quoted phrases must appear as written", () => {
  expect(paths('"white lighthouse"')).toEqual(["Proximity.md"]);
  expect(paths('"lighthouse white"')).toEqual([]);
});

// What a note's HTML draws is stored beside its links, so privacy counts the note among those that
// show a file (hunt P); the hostile note's <img src="x"> is one, to no file.
const SHOWN: Record<string, string[]> = { "Hostile/Script tags.md": ["!x broken "] };

test("gate check 2: links stored in the index resolve as expected", () => {
  const rows = index.db
    .prepare(
      "select n.path src, l.raw, l.embed, l.status, l.dest from links l join notes n on n.id = l.src",
    )
    .all() as { src: string; raw: string; embed: number; status: string; dest: string | null }[];
  for (const [path, n] of Object.entries(expectations.notes)) {
    const got = rows
      .filter((r) => r.src === path)
      .map((r) => `${r.embed ? "!" : ""}${r.raw} ${r.status} ${r.status === "ok" ? r.dest : ""}`)
      .sort();
    const want = [
      ...n.links.map(
        (l) => `${l.embed ? "!" : ""}${l.raw} ${l.status} ${l.status === "ok" ? l.target : ""}`,
      ),
      ...(SHOWN[path] ?? []),
    ].sort();
    expect(got, path).toEqual(want);
  }
});

test("gate check 6: a deleted cache rebuilds to the same results", () => {
  const dir = temp("rebuild");
  const queries = [
    ...Object.values(expectations.notes).map((n) => n.phrase),
    ...Object.keys(expectations.notes).map(titleOf),
    "茶",
    "lighthouse marmalade",
    "Wrold models",
  ];
  const run = (i: SearchIndex) =>
    queries.map((q) => search(i, q, { now: NOW }).map((r) => [r.path, r.score, r.passage.text]));
  const first = new SearchIndex(new Vault(SAMPLE_VAULT), dir);
  first.sync();
  const before = run(first);
  first.close();
  rmSync(dir, { recursive: true, force: true });
  const second = new SearchIndex(new Vault(SAMPLE_VAULT), dir);
  second.sync();
  expect(run(second)).toEqual(before);
  second.close();
});

describe("keeping up with changes", () => {
  const vaultDir = temp("vault");
  cpSync(SAMPLE_VAULT, vaultDir, { recursive: true, verbatimSymlinks: true });
  const live = new SearchIndex(new Vault(vaultDir), temp("live"));
  live.sync();
  const statusOf = (raw: string) =>
    (live.db.prepare("select status from links where raw = ?").get(raw) as { status: string })
      .status;

  test("a new note is found, and links to its name start working", () => {
    expect(statusOf("Missing note")).toBe("broken");
    writeFileSync(
      join(vaultDir, "Missing note.md"),
      "# Missing note\n\nNow it exists, about quokkas.\n",
    );
    live.syncFile("Missing note.md");
    expect(search(live, "quokkas", { now: NOW })[0]?.path).toBe("Missing note.md");
    expect(statusOf("Missing note")).toBe("ok");
  });

  test("a new heading fixes a heading link; deleting the note breaks links again", () => {
    writeFileSync(
      join(vaultDir, "World models.md"),
      `${live.vault.read("World models.md")}\n## No such heading\n\nAdded.\n`,
    );
    live.syncFile("World models.md");
    expect(statusOf("World models#No such heading")).toBe("ok");
    unlinkSync(join(vaultDir, "Missing note.md"));
    live.syncFile("Missing note.md");
    expect(statusOf("Missing note")).toBe("broken");
    expect(search(live, "quokkas", { now: NOW })).toEqual([]);
  });

  test("a full sync after changes matches a fresh build", () => {
    writeFileSync(join(vaultDir, "Inbox/new.md"), "A new capture about [[茶]] and kettles.\n");
    const r = live.sync();
    expect(r.added).toBe(1);
    const fresh = new SearchIndex(new Vault(vaultDir), temp("fresh"));
    fresh.sync();
    for (const q of ["kettles", "茶", "World models", "No such heading"]) {
      expect(search(live, q, { now: NOW }).map((x) => [x.path, x.score])).toEqual(
        search(fresh, q, { now: NOW }).map((x) => [x.path, x.score]),
      );
    }
    fresh.close();
  });
});

describe("review: queries split and fold as the index does", () => {
  test("PyTorch训练 with no space, and kana with voicing marks next to Chinese, find their notes", () => {
    const dir = mkdtempSync(join(tmpdir(), "pompom-split-"));
    const root = join(dir, "vault");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "version: 1\n");
    writeFileSync(join(root, "Train.md"), "# Train\n\n用 PyTorch训练 模型。\n");
    writeFileSync(join(root, "Voiced.md"), "# Voiced\n\nガ漢字 の 例。\n");
    writeFileSync(join(root, "Plain.md"), "# Plain\n\nカ漢字 の 例。\n");
    const index = new SearchIndex(new Vault(root), join(dir, "cache"));
    index.sync();
    try {
      expect(search(index, "PyTorch训练")[0]?.path).toBe("Train.md");
      expect(search(index, "ガ漢字")[0]?.path).toBe("Voiced.md");
    } finally {
      index.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
