// Ask understands tables (docs/ask-tables-plan.md, step 1), end to end with a fake model: a table's
// rows are chosen by their values and sent as records, a citation binds to its row and is withheld
// when that row changes, quotations map to cells, and a follow-up carries the row, not the table.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { QuoteFingerprints } from "../privacy/quotes.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import type { ThreadOwner } from "../write/ask-threads.ts";
import { VaultWriter } from "../write/writer.ts";
import { AskChanged, AskNothingFound, ask } from "./ask.ts";
import { askInThread } from "./ask-thread.ts";
import { type ModelTransport, useTicket } from "./call.ts";

const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
const VAULT_ID = "t4bl3sv4c1t0k2zz";
let dir: string;
let root: string;
let writer: VaultWriter;
let index: SearchIndex;
let fp: QuoteFingerprints;
const keys = { get: async () => KEY };

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

const ROWS = [
  "| Pet insurance | 2026.09.14 | Insurance |",
  "| Home insurance | 2027.01.02 | Insurance |",
  "| Phone plan | 2026.12.01 | Contract |",
  "| Gym | 2026.11.30 | Membership |",
  "| Broadband | 2027.03.10 | Contract |",
];
const renewals = (rows = ROWS, header = "| Name | Renewal date | Type |") =>
  `---\nid: ren1\n---\n# Renewals\n\n## Insurance\n\n${header}\n| --- | --- | --- |\n${rows.join("\n")}\n\nKept up to date by hand.\n`;
/** The car row's line in `renewals()`: three of properties, heading, blank, heading, blank, header, rule. */
const CAR_LINE = 10;
const CAR = "Name: Pet insurance; Renewal date: 2026.09.14; Type: Insurance";

async function sync() {
  index.sync();
  await fp.update({ vault: new Vault(root), index, records: writer.records });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-ask-tables-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put("Renewals.md", renewals());
  put("World models.md", "# World models\n\nA world model is a learned simulator.\n");
  writer = new VaultWriter(new Vault(root), join(dir, "cache"));
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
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
  await sync();
});

afterEach(() => {
  fp.close();
  index.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A fake model: phrases for searches, an answer made from the passages sent; every call recorded. */
function model(answer: (passages: string[]) => string, phrases = "pet insurance renewal") {
  const seen: { purpose: string; bytes: string }[] = [];
  const t: ModelTransport = {
    async send({ purpose, bytes, ticket }) {
      if (!useTicket(ticket)) throw new Error("no ticket");
      const b = bytes.toString("utf8");
      seen.push({ purpose, bytes: b });
      const text = purpose === "ask.searches" ? phrases : answer(passagesOf(b));
      return { text, tokensIn: 10, tokensOut: 5, stop: "finished" };
    },
  };
  return { seen, t };
}

const passagesOf = (bytes: string) =>
  ((JSON.parse(bytes) as { passages?: { text: string }[] }).passages ?? []).map((p) => p.text);
/** The number of the passage holding `words`, from 1. */
const numberOf = (passages: string[], words: string) =>
  passages.findIndex((p) => p.includes(words)) + 1;
const sentOf = (seen: { purpose: string; bytes: string }[]) =>
  passagesOf(seen.find((s) => s.purpose === "ask.answer")?.bytes ?? "{}");

/** Cites the car row with a quotation. */
const citeCar =
  (quote = "Renewal date: 2026.09.14") =>
  (p: string[]) =>
    `It renews on 14 September 2026 [${numberOf(p, "Pet insurance;")} "${quote}"].`;

const run = (t: ModelTransport, question = "When does the pet insurance renew?") =>
  ask({
    question,
    vault: new Vault(root),
    index,
    keychain: keys,
    transport: t,
    records: writer.records,
  });

describe("a table's rows, sent as records", () => {
  test("the pet insurance question sends the row as a record, never the whole table", async () => {
    const { seen, t } = model(citeCar());
    const a = await run(t);
    const sent = sentOf(seen);
    expect(sent.some((p) => p.endsWith(`Renewals › Insurance\n\n${CAR}`))).toBe(true);
    // No passage is the table as one paragraph, its cells joined by pipes.
    expect(sent.join("\n")).not.toContain(" | ");
    // Rows holding none of the words are not hits; the gym row is no one's neighbour.
    expect(sent.join("\n")).not.toContain("Gym");
    expect(a.sources).toHaveLength(1);
    expect(a.sources[0]?.line).toBe(CAR_LINE);
    expect(a.sources[0]?.row).toEqual({
      line: CAR_LINE,
      tableLine: CAR_LINE - 2,
      text: ROWS[0],
    });
    expect(a.sources[0]?.status).toBe("verified");
  });

  test("the best row by its values, though every row shares the column names", async () => {
    // "renewal" and "type" are column names: they make no row better than another.
    const { seen, t } = model(citeCar(), "renewal date type\nbroadband");
    await run(t, "What type is the broadband renewal?");
    const sent = sentOf(seen);
    const rows = sent.filter((p) => p.includes("Name: "));
    // Sent in the note's order: the broadband row, and the gym row as its neighbour.
    expect(rows.some((p) => p.includes("Name: Broadband;"))).toBe(true);
    expect(rows.some((p) => p.includes("Pet insurance"))).toBe(false);
  });

  test("a table hit sends at most three rows", async () => {
    put(
      "Renewals.md",
      renewals(
        Array.from(
          { length: 8 },
          (_, i) => `| Insurance ${i + 1} | 2026.0${i + 1}.01 | Insurance |`,
        ),
      ),
    );
    await sync();
    const { seen, t } = model((p) => `Many [${numberOf(p, "Insurance 1;")}].`, "insurance");
    await run(t, "Which insurance renews?");
    const rows = sentOf(seen).filter((p) => p.includes("Name: Insurance"));
    // Three hits, and the last one's neighbouring row.
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.length).toBeLessThanOrEqual(4);
    expect(rows.some((p) => p.includes("Insurance 8;"))).toBe(false);
  });

  /** What each passage of the answer's request says of its table's rows, by the passage's text. */
  const rowsSaid = (seen: { purpose: string; bytes: string }[], last = false) => {
    const all = seen.filter((s) => s.purpose === "ask.answer");
    const bytes = (last ? all.at(-1) : all[0])?.bytes ?? "{}";
    return (
      JSON.parse(bytes) as { passages: { text: string; rows?: { given: number; of: number } }[] }
    ).passages;
  };

  test("each row sent says how many of its table's rows go, beside its text and never in it, so a total is not made from some of them (14 December 2026; fails without: a total of three rows of ten, given as the whole)", async () => {
    const { seen, t } = model(citeCar());
    await run(t);
    const sent = rowsSaid(seen);
    const rows = sent.filter((p) => p.text.includes("Name: "));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(ROWS.length);
    for (const r of rows) {
      expect(r.rows).toEqual({ given: rows.length, of: ROWS.length });
      expect(r.text).not.toMatch(/rows|given/);
    }
    // A passage that is no row says nothing of rows.
    for (const p of sent.filter((x) => !x.text.includes("Name: "))) expect(p.rows).toBeUndefined();
  });

  test("a table whose rows all go says nothing of them; two tables in a note are counted apart", async () => {
    const three = (a: string) =>
      `| Sample | Result |\n| --- | --- |\n| ${a}1 | sudden failure |\n| ${a}2 | fine |\n| ${a}3 | fine |\n`;
    const five = `| Part | State |\n| --- | --- |\n${[1, 2, 3, 4, 5].map((i) => `| P${i} | ${i === 1 ? "sudden failure" : "good"} |`).join("\n")}\n`;
    put("Burst.md", `# Burst\n\n## One\n\n${three("F")}\n## Two\n\n${five}`);
    await sync();
    const { seen, t } = model((p) => `Failed [${numberOf(p, "Sample: F1;")}].`, "sudden failure");
    await run(t, "Which had a sudden failure?");
    const sent = rowsSaid(seen);
    const one = sent.filter((p) => p.text.includes("Sample: F"));
    const two = sent.filter((p) => p.text.includes("Part: P"));
    expect(one).toHaveLength(3);
    for (const r of one) expect(r.rows).toBeUndefined();
    expect(two.length).toBeGreaterThan(0);
    for (const r of two) expect(r.rows).toEqual({ given: two.length, of: 5 });
  });

  test("a table of three rows goes as all of them, the one without the words too", async () => {
    // The standing questions, 16 November 2026: a burst test's F1 row, holding none of the words
    // searched for, was left out, and the answer said the notes had no F1.
    put(
      "Burst.md",
      "# Burst test\n\n## Results\n\n| Sample | Burst pressure | Notes |\n| --- | --- | --- |\n| F1 | 108 kPa | Clean rupture |\n| F2 | 112 kPa | Slow leak first |\n| F3 | 109 kPa | Sudden failure |\n",
    );
    await sync();
    const { seen, t } = model((p) => `Failed [${numberOf(p, "Sample: F3;")}].`, "sudden failure");
    await run(t, "Which sample had a sudden failure?");
    const rows = sentOf(seen).filter((p) => p.includes("Sample: F"));
    expect(rows.map((p) => /Sample: (F\d)/.exec(p)?.[1])).toEqual(["F1", "F2", "F3"]);
  });

  test("a table's rows count once against the note's limit, leaving room for its other passages", async () => {
    // The standing questions, 16 November 2026: four rows of a recipe's table took the note's
    // places, and the paragraph further down with the answer was not sent.
    const filler = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => `Unrelated words about the kitchen, line ${i + 1}, padding the note out.`,
      ).join("\n\n");
    put(
      "Recipe.md",
      `# Recipe\n\n## Sauce\n\n| Item | Amount | Notes |\n| --- | --- | --- |\n| Vinegar | 2 tbsp | Corrected vinegar amount |\n| Sugar | 1.5 tbsp | Balances the vinegar |\n| Pork | 400 g | Vinegar marinade |\n| Chilli | 4 | Key |\n| Ginger | 1 piece | Fresh |\n\n## Before\n\n${filler(30)}\n\n## Notes\n\n${filler(10)}\n\nNext time cut the pork thinner for the vinegar sauce, about 3 to 4 mm wide.\n\n${filler(10)}\n`,
    );
    await sync();
    const { seen, t } = model((p) => `Two [${numberOf(p, "Item: Vinegar;")}].`, "vinegar");
    await run(t, "How much vinegar, and how wide the pork?");
    const sent = sentOf(seen);
    expect(sent.filter((p) => p.includes("Item: ")).length).toBeGreaterThanOrEqual(3);
    expect(sent.some((p) => p.includes("about 3 to 4 mm wide"))).toBe(true);
  });

  test("a table beside a hit gives every row holding the words, not only its best", async () => {
    // The standing questions, 16 November 2026: a poem table beside the hits gave its one best row,
    // and the second of two poems by the poet asked about was lost.
    put(
      "Poems.md",
      "# Poems\n\n## Known by heart\n\nDu Fu, Du Fu, Du Fu, Du Fu: Du Fu above all.\n\nDu Fu, Du Fu, Du Fu: the Du Fu poems are the ones I keep coming back to.\n\n| Poem | Poet | Notes |\n| --- | --- | --- |\n| Quatrain | Du Fu | Two orioles |\n| Quiet night | Li Bai | Moonlight |\n| Spring dawn | Meng Haoran | Birds |\n| Climbing high | Du Fu | Hard rhymes |\n| Deer park | Wang Wei | Empty hills |\n\nMore Du Fu next month, Du Fu again, Du Fu, Du Fu.\n\nDu Fu wrote at the thatched cottage, Du Fu said Mum, Du Fu.\n",
    );
    await sync();
    const { seen, t } = model((p) => `Two [${numberOf(p, "Du Fu")}].`, "Du Fu");
    await run(t, "Which Du Fu poems do I know by heart?");
    const rows = sentOf(seen).filter((p) => p.includes("Poet: Du Fu"));
    expect(rows.some((p) => p.includes("Poem: Quatrain;"))).toBe(true);
    expect(rows.some((p) => p.includes("Poem: Climbing high;"))).toBe(true);
  });

  test("a table with no row holding the words goes whole, as before", async () => {
    const { seen, t } = model((p) => `See [${numberOf(p, "Renewal date")}].`, "renewal date");
    await run(t, "Renewal date?");
    expect(sentOf(seen).some((p) => p.includes("Pet insurance | 2026.09.14"))).toBe(true);
  });

  test("a list item mixing words and a table is sent whole; a table in a quote by rows", async () => {
    put(
      "Lists.md",
      "# Lists\n\n- Bike insurance list:\n\n  | Name | Renewal date |\n  | --- | --- |\n  | Bike insurance | 2026.05.05 |\n\n> | Name | Renewal date |\n> | --- | --- |\n> | Boat insurance | 2026.06.06 |\n",
    );
    await sync();
    const { seen, t } = model(
      (p) => `Bike [${numberOf(p, "Bike")}].`,
      "bike insurance\nboat insurance",
    );
    await run(t, "When do the bike and boat insurance renew?");
    const sent = sentOf(seen).join("\n\n");
    expect(sent).toContain("Bike insurance list:");
    expect(sent).toContain("Bike insurance | 2026.05.05");
    expect(sent).toContain("Name: Boat insurance; Renewal date: 2026.06.06");
  });

  test("Chinese cells", async () => {
    put(
      "续保.md",
      "# 续保\n\n| 名称 | 续保日期 |\n| --- | --- |\n| 宠物险 | 2026年9月14日 |\n| 手机套餐 | 2026年12月1日 |\n",
    );
    await sync();
    const { seen, t } = model(
      (p) => `九月 [${numberOf(p, "宠物险")} "续保日期: 2026年9月14日"]。`,
      "宠物险",
    );
    const a = await run(t, "宠物险什么时候续保？");
    expect(
      sentOf(seen).some((p) => p.endsWith("续保\n\n名称: 宠物险; 续保日期: 2026年9月14日")),
    ).toBe(true);
    const cite = a.segments.find((s) => "cite" in s);
    expect(cite).toMatchObject({ cells: [{ column: 2, from: 0, to: 10 }] });
  });

  test("a private renewal table sends nothing", async () => {
    put("Renewals.md", renewals().replace("id: ren1", "id: ren1\ntags: [health]"));
    await sync();
    const { seen, t } = model(citeCar());
    await run(t).catch((e) => expect(e).toBeInstanceOf(AskNothingFound));
    expect(seen.map((s) => s.bytes).join("\n")).not.toContain("Pet insurance");
  });
});

describe("the cited cells", () => {
  test("a row's fact said only in a mid-sentence quotation stays in it, signs and all (Ask; Codex, 23 November 2026)", async () => {
    put(
      "冷库.md",
      "# 冷库\n\n| 名称 | 温度 | 续约 |\n| --- | --- | --- |\n| 一号库 | −12 °C | 2027年3月1日 |\n| 二号库 | 4 °C | 2027年5月9日 |\n",
    );
    await sync();
    const { t } = model(
      (p) =>
        `一号库保持在 [${numberOf(p, "一号库")} "−12 °C"] 左右，将在 [${numberOf(p, "一号库")} "2027年3月1日"] 续约。`,
      "一号库",
    );
    const a = await run(t, "一号库多冷，什么时候续约？");
    const shown = a.segments.map((s) => ("text" in s ? s.text : `[${s.cite}]`)).join("");
    expect(shown).toMatch(/一号库保持在 −12 °C\[\d+\] 左右，将在 2027年3月1日\[\d+\] 续约。/);
  });

  test("a quotation spanning a column name lights only the value", async () => {
    const { t } = model(citeCar("Renewal date: 2026.09.14"));
    const a = await run(t);
    const cite = a.segments.find((s) => "cite" in s);
    expect(cite).toMatchObject({
      words: "Renewal date: 2026.09.14",
      cells: [{ column: 2, from: 0, to: 10 }],
    });
  });

  test("a quotation across two cells lights both, each by its range", async () => {
    const { t } = model(citeCar("Pet insurance; Renewal date: 2026.09"));
    const a = await run(t);
    const cite = a.segments.find((s) => "cite" in s);
    expect(cite).toMatchObject({
      cells: [
        { column: 1, from: 0, to: 13, text: "Pet insurance" },
        { column: 2, from: 0, to: 7, text: "2026.09" },
      ],
    });
  });

  test("a value also in the heading above the row lights its cell (Claude review)", async () => {
    // The passage begins "Renewals › Insurance": the quotation is looked for in the record first.
    const { t } = model(citeCar("Insurance"));
    const a = await run(t);
    const cite = a.segments.find((s) => "cite" in s);
    // Its first place in the record, "Pet insurance", never the heading's, which is no cell.
    expect(cite).toMatchObject({ cells: [{ column: 1, from: 4, to: 13, text: "insurance" }] });
  });

  test("a quotation of column names only lights nothing", async () => {
    const { t } = model(citeCar("Renewal date"));
    const a = await run(t);
    const cite = a.segments.find((s) => "cite" in s);
    expect(cite).toMatchObject({ words: "Renewal date" });
    expect(cite && "cells" in cite ? cite.cells : undefined).toBeUndefined();
  });
});

describe("a citation bound to its row", () => {
  /** Answers citing the car row, after changing the note to `next` (as if edited meanwhile). */
  const changedTo = (next: string) => (p: string[]) => {
    const text = citeCar()(p);
    put("Renewals.md", next);
    return text;
  };

  test("a changed cell withholds the answer", async () => {
    const { t } = model(
      changedTo(renewals([ROWS[0]?.replace("09.14", "09.15") ?? "", ...ROWS.slice(1)])),
    );
    await expect(run(t)).rejects.toBeInstanceOf(AskChanged);
  });

  test("a renamed column withholds the answer", async () => {
    const { t } = model(changedTo(renewals(ROWS, "| Name | Renews | Type |")));
    await expect(run(t)).rejects.toBeInstanceOf(AskChanged);
  });

  test("another row changed: still verified", async () => {
    const { t } = model(
      changedTo(
        renewals([...ROWS.slice(0, 3), "| Gym | 2027.11.30 | Membership |", ROWS[4] ?? ""]),
      ),
    );
    const a = await run(t);
    expect(a.sources[0]?.status).toBe("verified");
    expect(a.sources[0]?.line).toBe(CAR_LINE);
  });

  test("a row added above: the row is found where it moved", async () => {
    const { t } = model(changedTo(renewals(["| Bike | 2026.01.01 | Insurance |", ...ROWS])));
    const a = await run(t);
    expect(a.sources[0]?.status).toBe("moved");
    expect(a.sources[0]?.line).toBe(CAR_LINE + 1);
  });

  test("two identical rows: the one at its line, and withheld when the lines moved", async () => {
    const twins = [ROWS[0] ?? "", ROWS[0] ?? "", ...ROWS.slice(1)];
    put("Renewals.md", renewals(twins));
    await sync();
    // The second twin cited; nothing changes: found at its own line.
    const second = (p: string[]) =>
      `It renews [${p.findLastIndex((x) => x.includes("Pet insurance;")) + 1} "2026.09.14"].`;
    const a = await run(model(second).t);
    expect(a.sources[0]?.line).toBe(CAR_LINE + 1);
    expect(a.sources[0]?.status).toBe("verified");
    // A row added above both: either twin could be it, so it is withheld, never guessed.
    const moved = (p: string[]) => {
      const text = second(p);
      put("Renewals.md", renewals(["| Bike | 2026.01.01 | Insurance |", ...twins]));
      return text;
    };
    await expect(run(model(moved).t)).rejects.toBeInstanceOf(AskChanged);
  });

  test("two tables with the same columns and an equal row, the cited one deleted: withheld", async () => {
    put(
      "Renewals.md",
      `${renewals()}\n## Again\n\n| Name | Renewal date | Type |\n| --- | --- | --- |\n${ROWS[0]}\n`,
    );
    await sync();
    const deleted = (p: string[]) => {
      const text = citeCar()(p);
      put(
        "Renewals.md",
        `${renewals(ROWS.slice(1))}\n## Again\n\n| Name | Renewal date | Type |\n| --- | --- | --- |\n${ROWS[0]}\n`,
      );
      return text;
    };
    await expect(run(model(deleted).t)).rejects.toBeInstanceOf(AskChanged);
  });
});

describe("threads", () => {
  const owner = (): ThreadOwner => ({ vault: root, client: "browser" });
  const inThread = (t: ModelTransport, question: string, thread?: string) =>
    askInThread({
      threads: writer.records.threads,
      owner: owner(),
      ...(thread ? { thread } : {}),
      question,
      vault: new Vault(root),
      index,
      keychain: keys,
      transport: t,
      records: writer.records,
    });

  test("a follow-up carries the cited row, not its table", async () => {
    const first = await inThread(model(citeCar()).t, "When does the pet insurance renew?");
    const { seen, t } = model(() => "Nothing more.", "world model");
    await inThread(t, "What is a world model?", first.thread);
    const sent = sentOf(seen);
    expect(sent.some((p) => p.endsWith(CAR))).toBe(true);
    expect(sent.join("\n")).not.toContain(" | ");
  });

  test("a row carried into a follow-up is counted with the table's fresh rows, or alone when there are none", async () => {
    const carried = async (question: string, phrases: string) => {
      const first = await inThread(model(citeCar()).t, "When does the pet insurance renew?");
      const { seen, t } = model(() => "Nothing more.", phrases);
      await inThread(t, question, first.thread);
      const bytes = seen.find((s) => s.purpose === "ask.answer")?.bytes ?? "{}";
      return (
        JSON.parse(bytes) as { passages: { text: string; rows?: { given: number; of: number } }[] }
      ).passages.filter((p) => p.text.includes("Name: "));
    };
    const alone = await carried("What is a world model?", "world model");
    expect(alone.map((p) => p.rows)).toEqual([{ given: 1, of: 5 }]);
    const more = await carried(
      "What type is the broadband renewal?",
      "renewal date type\nbroadband",
    );
    const lines = new Set(more.map((p) => p.text));
    expect(lines.size).toBeGreaterThan(1);
    for (const p of more) expect(p.rows).toEqual({ given: lines.size, of: 5 });
  });

  test("rows beside their whole table, carried from an earlier turn, say nothing of missing rows (Codex review, 14 December 2026; fails without: a table all there was called part)", async () => {
    const whole = (p: string[]) => `The columns [${numberOf(p, " | ")}].`;
    const first = await inThread(model(whole, "renewal date type").t, "What are the columns?");
    const { seen, t } = model(() => "Nothing more.", "renewal date type\nbroadband");
    await inThread(t, "What type is the broadband renewal?", first.thread);
    const bytes = seen.find((s) => s.purpose === "ask.answer")?.bytes ?? "{}";
    const sent = (JSON.parse(bytes) as { passages: { text: string; rows?: unknown }[] }).passages;
    expect(sent.some((p) => p.text.includes(" | "))).toBe(true);
    const rows = sent.filter((p) => p.text.includes("Name: "));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(ROWS.length);
    for (const r of rows) expect(r.rows).toBeUndefined();
  });

  test("a row of the second of two identical tables is carried (Codex review)", async () => {
    const table = `| Name | Renewal date | Type |\n| --- | --- | --- |\n${ROWS.join("\n")}\n`;
    put("Renewals.md", `# Renewals\n\n## This year\n\n${table}\n## Next year\n\n${table}`);
    await sync();
    // Heading, blank, heading, blank, five rows under two lines, blank, heading, blank, two lines.
    const secondCar = 17;
    const lastCar = (p: string[]) => {
      const n = p.map((x, i) => (x.includes("Pet insurance;") ? i + 1 : 0)).filter(Boolean);
      return `It renews on 14 September 2026 [${n.at(-1)}].`;
    };
    const first = await inThread(model(lastCar).t, "When does the pet insurance renew?");
    const kept = writer.records.threads.get(first.thread as string, owner(), Date.now());
    const map = (kept?.turns[0]?.citationMap ?? []) as { row?: { line: number } }[];
    expect(map.filter((c) => c.row).map((c) => c.row?.line)).toContain(secondCar);
    const { seen, t } = model(() => "Nothing more.", "world model");
    await inThread(t, "What is a world model?", first.thread);
    expect(sentOf(seen).some((p) => p.endsWith(CAR))).toBe(true);
  });

  test("two rows of one table cited in one turn stay two", async () => {
    const both = (p: string[]) =>
      `Car [${numberOf(p, "Pet insurance;")}], home [${numberOf(p, "Home insurance;")}].`;
    const first = await inThread(model(both).t, "When do the car and home insurance renew?");
    const kept = writer.records.threads.get(first.thread as string, owner(), Date.now());
    const map = (kept?.turns[0]?.citationMap ?? []) as { row?: { line: number } }[];
    expect(map.filter((c) => c.row).map((c) => c.row?.line)).toEqual(
      expect.arrayContaining([CAR_LINE, CAR_LINE + 1]),
    );
    const { seen, t } = model(() => "Nothing more.", "world model");
    await inThread(t, "What is a world model?", first.thread);
    const sent = sentOf(seen);
    expect(sent.filter((p) => p.endsWith(CAR) || p.includes("Name: Home insurance;"))).toHaveLength(
      2,
    );
  });
});
