// K6, from mentions.test.ts (23 November 2026). Node only: one invented vault feeds
// the exported passage producers. Discover exports before dispatching adapters, so a new
// producer cannot silently miss the check. No command sweep, real model or browser.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Context } from "../../../packages/core/src/commands/context.ts";
import { links, unlinkedOf } from "../../../packages/core/src/commands/links-command.ts";
import { passagesOf as filingPassages } from "../../../packages/core/src/filing/passages.ts";
import { planFiling } from "../../../packages/core/src/filing/plan.ts";
import { FilingStore } from "../../../packages/core/src/filing/store.ts";
import { mentionPassages } from "../../../packages/core/src/links/mention-passages.ts";
import { parseNote } from "../../../packages/core/src/markdown/parse.ts";
import { readPolicy } from "../../../packages/core/src/privacy/classify.ts";
import { findRelated } from "../../../packages/core/src/related/find.ts";
import { DIM, NoteTable } from "../../../packages/core/src/related/maths.ts";
import { passagesOf as relatedPassages } from "../../../packages/core/src/related/passages.ts";
import { readNote } from "../../../packages/core/src/related/read.ts";
import { type NoteRow, type Stats, VectorStore } from "../../../packages/core/src/related/store.ts";
import { fakeModel, words } from "../../../packages/core/src/related/testing.ts";
import {
  around,
  matchesInNote,
  search,
  sentenceAround,
} from "../../../packages/core/src/search/search.ts";
import {
  backlinkRow,
  backlinkRowForms,
  backlinkRows,
  backlinkRowWords,
} from "../../../packages/core/src/tables/backlink-row.ts";
import { tableLineWords } from "../../../packages/core/src/tables/row-words.ts";
import { sha256 } from "../../../packages/core/src/write/records.ts";

const ROOT = join(import.meta.dirname, "../../..");
const CORE = join(ROOT, "packages/core/src");
const NOW = Date.UTC(2026, 10, 30, 12);
const DAY = "Daily/2026-11-30.md";
const target = parseNote("Elena.md", "# Elena\n");
const cases = [
  {
    lang: "English",
    title: "Dentist",
    parent: "Health",
    heading: "Visits",
    columns: ["Who", "When", "Where"],
    when: "Tuesday",
    where: "Old Town",
    prose: "Elena asked for a careful check before the holidays.",
  },
  {
    lang: "Chinese",
    title: "牙医",
    parent: "健康",
    heading: "就诊",
    columns: ["姓名", "时间", "地点"],
    when: "星期二",
    where: "老城区",
    prose: "Elena希望在假期之前仔细检查一下牙齿。",
  },
  {
    lang: "mixed",
    title: "Dentist 牙医",
    parent: "Health 健康",
    heading: "Visits 就诊",
    columns: ["Who 姓名", "When 时间", "Where 地点"],
    when: "Tuesday 星期二",
    where: "Old Town 老城",
    prose: "Elena asked for 检查 before the holidays 假期。",
  },
];
const notes = cases.flatMap((c) =>
  ["Family", "Work"].map((folder) => {
    const path = `${folder}/${c.title}.md`;
    const text = [
      `# ${c.title}`,
      "",
      `## ${c.parent}`,
      "",
      `### ${c.heading}`,
      "",
      `| ${c.columns.join(" | ")} |`,
      "| --- | --- | --- |",
      `| Elena | ${c.when} | ${c.where} |`,
      "| Sam | Friday | Elsewhere |",
      "",
      `#### Prose`,
      "",
      c.prose,
      "",
      "#### Linked row",
      "",
      `| ${c.columns.join(" | ")} |`,
      "| --- | --- | --- |",
      `| [[Elena]] | ${c.when} | ${c.where} |`,
      "",
    ].join("\n");
    return {
      ...c,
      path,
      text,
      linkLine: text.split("\n").findIndex((line) => line.startsWith("| [[Elena]]")) + 1,
      parsed: parseNote(path, text),
    };
  }),
);
type Fixture = (typeof notes)[number];

// These return contracts belong to the five lists, including their module exports that are
// not re-exported by core's barrel. String cutters are found by their highlight return shape;
// row-to-words helpers by their row argument. Never import arbitrary discovered code to run it.
function discover() {
  const api = new API({ cwd: ROOT });
  const config = join(ROOT, "packages/core/tsconfig.json");
  try {
    const snapshot = api.updateSnapshot({ openProjects: [config] });
    try {
      const project = snapshot.getProject(config);
      if (!project) throw new Error("K6: core source project not found");
      const found: string[] = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const file = join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(file);
            continue;
          }
          if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
          const source = project.program.getSourceFile(file);
          if (!source) throw new Error(`K6: cannot read exports of ${file}`);
          for (const node of source.statements) {
            if (
              !ts.isFunctionDeclaration(node) ||
              !node.name ||
              !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
            )
              continue;
            const result = node.type?.getText() ?? "";
            const args = node.parameters.map((p) => p.type?.getText() ?? "").join(" ");
            if (
              /\b(?:MentionPassage|Mention|BacklinkRow|RowOfBacklink|SearchResult|NoteMatch|DayPassages|Passage|Related|FilingPlan)\b/.test(
                result,
              ) ||
              (/\btext\s*:\s*string/.test(result) && /\bhighlights\s*:/.test(result)) ||
              (/\bBacklinkRow\b/.test(args) && result === "string")
            )
              found.push(`${relative(CORE, file).replaceAll("\\", "/")}#${node.name.text}`);
          }
        }
      };
      walk(CORE);
      return found.sort();
    } finally {
      snapshot.dispose();
    }
  } finally {
    api.close();
  }
}
const inventory = discover();
// Not quoting functions: these exported orchestration wrappers return their producer's words
// unchanged. Settings' unrelated SearchResult type holds setting names, never note passages.
const delegated: Record<string, string> = {
  "search/search-thread.ts#searchOffThread": "worker transport of search()",
  "search/search-thread.ts#searchInBarLane": "worker transport of search()",
  "related/service.ts#findHere": "cache/model orchestration of findRelated()",
  "settings/match.ts#searchSettings": "Settings entries, not quoted notes",
  // Decided (30 November 2026): the gate check's finder of which
  // notes mention a name; its paragraph text is never shown. mentionPassages quotes (adapter above).
  "links/mentions.ts#unlinkedMentions": "gate check's finder; mentionPassages quotes its passages",
};

let dir: string;
let ctx: Context;
let vectors: VectorStore;
let gen: number;
const model = fakeModel();
const rows = new Map<string, NoteRow>();
const table = new NoteTable();
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-k6-"));
  const vault = join(dir, "vault");
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), text);
  };
  put("pompom.yaml", "version: 1\nprivate_tags: []\n");
  put(target.path, "# Elena\n");
  put("Sam.md", "# Sam\n");
  for (const n of notes) put(n.path, n.text);
  put(
    DAY,
    notes
      .map((n) => n.text.replace(n.prose, `[[${n.path.slice(0, -3)}]]: ${n.prose}`))
      .join("\n\n"),
  );
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "browser", now: NOW });
  ctx.index().sync();
  vectors = new VectorStore(ctx.cacheDir());
  gen = vectors.readingGen(model.reader);
  for (const n of notes) {
    const row = await readNote(vectors, gen, model, n.path, n.text);
    if (!row) throw new Error(`K6: no Related fixture for ${n.path}`);
    rows.set(n.path, row);
    table.set(n.path, row.q, row.scale);
  }
});
afterAll(() => {
  vectors?.close();
  ctx?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function readable(text: string, at: string) {
  expect
    .soft(text, `${at}: raw Markdown in quoted words`)
    .not.toMatch(/\||\[\[|\]\]|\*\*|^#{1,6}\s/m);
}
function pairs(text: string, n: Fixture, at: string, linked = false) {
  readable(text, at);
  for (const [i, value] of ["Elena", n.when, n.where].entries()) {
    if (linked && i === 0) continue; // Backlinks omits the cell holding only the target link.
    expect
      .soft(text, `${at}: row lost its ${n.columns[i]} / ${value} pair`)
      .toContain(`${n.columns[i]} ${value}`);
  }
  expect
    .soft(text, `${at}: another row leaked into this passage`)
    .not.toMatch(/Sam|Friday|Elsewhere/);
}
const trail = (n: Fixture) => [n.title, n.parent, n.heading];
const idOf = (path: string) =>
  (ctx.index().db.prepare("select id from notes where path = ?").get(path) as { id: number }).id;
const read = (path: string) => ctx.vault().read(path);

type Check = (at: string) => void | Promise<void>;
const adapters: Record<string, Check> = {
  "tables/backlink-row.ts#backlinkRow": (at) => {
    for (const n of notes) {
      const row = backlinkRow(n.text, n.linkLine, "Elena");
      expect(row, `${at}/${n.path}: linked row exists`).toBeDefined();
      expect.soft(row?.heading, `${at}/${n.path}: row heading`).toBe("Linked row");
      expect.soft(row?.cells, `${at}/${n.path}: labelled cells`).toEqual([
        { header: n.columns[1], value: n.when },
        { header: n.columns[2], value: n.where },
      ]);
    }
  },
  "tables/backlink-row.ts#backlinkRowWords": (at) => {
    for (const n of notes) {
      const row = backlinkRow(n.text, n.linkLine, "Elena");
      expect(row, `${at}/${n.path}: linked row exists`).toBeDefined();
      if (row) pairs(backlinkRowWords(row), n, `${at}/${n.path}`, true);
    }
  },
  "tables/backlink-row.ts#backlinkRows": (at) => {
    const quote = backlinkRows(ctx.index(), read);
    for (const n of notes) {
      const row = quote({
        id: idOf(n.path),
        path: n.path,
        raw: "Elena",
        line: n.linkLine,
        source: "body",
        embed: 0,
      });
      expect(row, `${at}/${n.path}: indexed row exists`).toBeDefined();
      if (row) pairs(row.text, n, `${at}/${n.path}`, true);
    }
  },
  "links/mention-passages.ts#mentionPassages": (at) => {
    for (const n of notes) {
      const out = mentionPassages(n.path, n.title, n.parsed.paragraphs, ["Elena"], {
        text: n.text,
        hash: sha256(Buffer.from(n.text)),
      });
      const row = out.find((p) => p.row?.in === n.heading);
      expect(row, `${at}/${n.path}: matching row exists`).toBeDefined();
      if (row) pairs(row.text, n, `${at}/${n.path}`);
      for (const p of out) expect.soft(p.from, `${at}: source identity`).toBe(n.path);
    }
  },
  "tables/row-words.ts#tableLineWords": (at) => {
    for (const n of notes) {
      const para = n.parsed.paragraphs.find((p) => p.headingPath.at(-1) === n.heading);
      expect(para, `${at}/${n.path}: table paragraph exists`).toBeDefined();
      if (!para) continue;
      const first = para.text.indexOf(n.where);
      const out = tableLineWords(para.text, first, [[first, first + n.where.length]]);
      pairs(out.text, n, `${at}/${n.path}`);
      const [s, e] = out.highlights[0] ?? [0, 0];
      expect.soft(out.text.slice(s, e), `${at}/${n.path}: highlight moved`).toBe(n.where);
    }
  },
  "commands/links-command.ts#unlinkedOf": (at) => {
    // These sources link Elena, so use the other row's genuinely unlinked name here.
    const out = unlinkedOf(
      ctx.index(),
      { id: idOf("Sam.md"), path: "Sam.md", title: "Sam", aliases: [] },
      read,
    );
    expect(out.length, `${at}: unlinked table candidates`).toBeGreaterThan(0);
    for (const n of notes) {
      const row = out.find((p) => p.from === n.path);
      expect(row, `${at}/${n.path}: namesake retained`).toBeDefined();
      expect
        .soft(row?.text, `${at}/${n.path}: matching row as pairs`)
        .toBe(`${n.columns[0]} Sam · ${n.columns[1]} Friday · ${n.columns[2]} Elsewhere`);
      expect.soft(row?.row?.in, `${at}/${n.path}: heading retained`).toBe(n.heading);
    }
    for (const p of out) {
      readable(p.text, `${at}/${p.from}`);
      expect.soft(p.row?.cells, `${at}/${p.from}: row cells`).toBeDefined();
      expect.soft(p.text, `${at}/${p.from}: only matching row`).not.toContain("Elena");
    }
  },
  "search/search.ts#search": (at) => {
    for (const c of cases) {
      const out = search(ctx.index(), c.where, { now: NOW, limit: 20 });
      for (const n of notes.filter((n) => n.lang === c.lang)) {
        const hit = out.find((r) => r.path === n.path);
        expect(hit, `${at}/${n.path}: same-title result exists`).toBeDefined();
        if (!hit) continue;
        expect.soft(hit.title, `${at}/${n.path}: title`).toBe(n.title);
        expect.soft(hit.folder, `${at}/${n.path}: distinguishing folder`).toBe(dirname(n.path));
        expect.soft(hit.passage.headingPath, `${at}/${n.path}: heading path`).toEqual(trail(n));
        pairs((hit.passage.shown ?? hit.passage).text, n, `${at}/${n.path}`);
      }
    }
  },
  "search/search.ts#matchesInNote": (at) => {
    for (const n of notes) {
      const out = matchesInNote(ctx.index(), n.where, n.path);
      expect(out.matches.length, `${at}/${n.path}: table matches`).toBeGreaterThan(0);
      const row = out.matches[0];
      if (!row) throw new Error(`${at}/${n.path}: no table match`);
      expect.soft(row.headingPath, `${at}/${n.path}: heading path`).toEqual(trail(n));
      pairs((row.shown ?? row).text, n, `${at}/${n.path}`);
    }
  },
  "search/search.ts#around": (at) => {
    for (const n of notes) {
      const out = around(n.prose, 0, [[0, 5]]);
      expect.soft(out.text, `${at}/${n.path}: prose intact`).toBe(n.prose);
      expect.soft(out.highlights, `${at}/${n.path}: highlight still names Elena`).toEqual([[0, 5]]);
    }
  },
  "search/search.ts#sentenceAround": (at) => {
    for (const n of notes) {
      const out = sentenceAround(`Earlier. ${n.prose} Later.`, [[9, 14]]);
      expect.soft(out.text, `${at}/${n.path}: sentence intact`).toBe(n.prose);
      expect.soft(out.highlights, `${at}/${n.path}: highlight still names Elena`).toEqual([[0, 5]]);
    }
  },
  "related/passages.ts#passagesOf": (at) => {
    for (const n of notes) {
      const out = relatedPassages(n.parsed, (s) => words(s).length);
      const row = out.find((p) => p.heading === n.heading);
      expect(row, `${at}/${n.path}: table preview exists`).toBeDefined();
      if (row) pairs(row.first, n, `${at}/${n.path}`);
      const prose = out.find((p) => p.heading === "Prose");
      expect.soft(prose?.first, `${at}/${n.path}: prose preview intact`).toBe(n.prose);
    }
  },
  "related/find.ts#findRelated": (at) => {
    // Fixed vectors from core's fake, a fixed permissive threshold: this checks the words
    // chosen and the identity carried, not the model's quality or calibrated ranking.
    const stats: Stats = {
      version: 1,
      mu: [new Float32Array(DIM), new Float32Array(DIM)],
      muPassage: [new Float32Array(DIM), new Float32Array(DIM)],
      mean: -1,
      sd: 0,
      notes: notes.length,
    };
    for (const n of notes) {
      const twin = notes.find((p) => p.title === n.title && p.path !== n.path);
      const own = rows.get(n.path);
      if (!twin || !own) throw new Error(`${at}/${n.path}: missing Related fixture`);
      const out = findRelated(
        own,
        table,
        (p) => rows.get(p),
        (hashes) => vectors.passages(model.reader, hashes),
        stats,
        (p) => p !== twin.path,
        0,
      );
      expect(
        out.map((p) => p.path),
        `${at}/${n.path}: namesake stays distinct`,
      ).toEqual([twin.path]);
      for (const p of out) {
        expect.soft(p.line, `${at}/${p.path}: passage location`).toBeGreaterThan(0);
        readable(p.preview, `${at}/${p.path}`);
        if (p.preview.includes(n.where)) pairs(p.preview, n, `${at}/${p.path}`);
        else expect.soft(p.preview, `${at}/${p.path}: prose preview intact`).toBe(n.prose);
      }
    }
  },
  "filing/passages.ts#passagesOf": (at) => {
    // Night-filing plan section 4 excludes tables. Requiring a table quote here would
    // contradict that decision; headings and the prose still have to survive.
    for (const n of notes) {
      const out = filingPassages(n.parsed, n.text).passages;
      expect(out, `${at}/${n.path}: only prose eligible`).toHaveLength(1);
      expect.soft(out[0]?.text, `${at}/${n.path}: prose words`).toBe(n.prose);
      expect
        .soft(out[0]?.headingPath, `${at}/${n.path}: full heading path`)
        .toEqual([...trail(n), "Prose"]);
    }
  },
  "filing/plan.ts#planFiling": (at) => {
    const out = planFiling(
      {
        index: ctx.index(),
        writer: ctx.writer(),
        policy: readPolicy(ctx.vault()),
        store: new FilingStore(ctx.writer().records.db),
      },
      { today: "2026-11-30", now: NOW, lookBack: 1 },
    );
    // Explicit links in the fixture's prose make a deterministic offer for each
    // namesake. The tables in the same day must not become offers.
    for (const s of [...out.suggestions, ...out.questions]) readable(s.text, `${at}/${s.from}`);
    expect
      .soft(
        [...out.suggestions, ...out.questions].some((s) => /Sam|Elsewhere/.test(s.text)),
        `${at}: table excluded`,
      )
      .toBe(false);
    for (const n of notes) {
      const offered =
        out.suggestions.find((s) => s.to === n.path) ??
        out.questions.find((q) => q.choices.some((c) => c.to === n.path));
      expect(offered, `${at}/${n.path}: namesake offered by its own path`).toBeDefined();
      expect.soft(offered?.text, `${at}/${n.path}: prose intact`).toContain(n.prose);
    }
  },
};

describe("K6: every exported quoted-passage producer", () => {
  test("discovers producers from core exports; every one has an adapter or a named delegation", () => {
    expect(inventory.length).toBeGreaterThan(0);
    for (const name of inventory)
      expect(
        name in adapters || name in delegated,
        `K6: new quoting export needs this fixture: ${name}`,
      ).toBe(true);
    for (const name of Object.keys(adapters))
      expect(inventory, `K6: stale adapter ${name}`).toContain(name);
    console.info(
      `K6: ${inventory.filter((n) => n in adapters).length} producers; ${inventory.filter((n) => n in delegated).length} delegations: ${inventory.join(", ")}`,
    );
  });
  for (const name of inventory.filter((n) => !(n in delegated)))
    test(name, async () => {
      const check = adapters[name];
      expect(check, `K6: no fixture adapter for ${name}`).toBeDefined();
      await check?.(name);
    });

  test("Backlinks command keeps both namesakes and their row pairs", async () => {
    const out = await links.run(ctx, links.input.parse({ note: target.path, mentions: false }));
    for (const n of notes) {
      const row = out.backlinks.find((b) => b.from === n.path);
      expect(row, `Backlinks/${n.path}: source path survives same title`).toBeDefined();
      if (row) pairs(row.text, n, `Backlinks/${n.path}`, true);
    }
  });

  test("Backlinks row forms used by the private-copy check keep the same pairs", () => {
    for (const n of notes) {
      const forms = backlinkRowForms(n.text);
      expect(forms, `backlinkRowForms/${n.path}: one linked row`).toHaveLength(1);
      for (const form of forms) pairs(form, n, `backlinkRowForms/${n.path}`, true);
    }
  });
});
