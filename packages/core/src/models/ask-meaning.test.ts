// Ask's meaning half and one hop of links (docs/ask-signature-plan.md, part D2), end to end with a
// fake model and a fake finder: hints are read again through the boundary, public notes only.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import type { MeaningFinder, MeaningHint } from "../privacy/boundary.ts";
import { QuoteFingerprints } from "../privacy/quotes.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { ask, saveAnswer } from "./ask.ts";
import { type ModelTransport, useTicket } from "./call.ts";

const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
const VAULT_ID = "a5kv4c1t0k2zzzzz";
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

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-ask-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put(
    "World models.md",
    "# World models\n\nA world model is a learned simulator that predicts what happens next.\n\n## Uses\n\nPlanning with a world model lets an agent imagine futures.\n",
  );
  put(
    "Clip.md",
    "---\nsource: https://example.com/a\n---\n# Clip\n\nWorld models need lots of video to learn from.\n",
  );
  put("Private/Diary.md", "# Diary\n\nSECRET world model doubts in my diary.\n");
  put("Sleep.md", "# Sleep\n\nSECRET-TAG world model dreams. #health\n");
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

/** A fake model: phrases for searches, a chosen answer for the answer call; records both. */
function model(answer: string | ((bytes: string) => string), phrases = "world model\nsimulator") {
  const seen: { purpose: string; bytes: string }[] = [];
  const t: ModelTransport = {
    async send({ purpose, bytes, ticket }) {
      if (!useTicket(ticket)) throw new Error("no ticket");
      const b = bytes.toString("utf8");
      seen.push({ purpose, bytes: b });
      const text =
        purpose === "ask.searches" ? phrases : typeof answer === "string" ? answer : answer(b);
      return { text, tokensIn: 100, tokensOut: 20, stop: "finished" };
    },
  };
  return { seen, t };
}

const run = (t: ModelTransport, meaning?: MeaningFinder, question = "What is a world model?") =>
  ask({
    question,
    vault: new Vault(root),
    index,
    keychain: keys,
    transport: t,
    records: writer.records,
    ...(meaning ? { meaning } : {}),
  });

/** A finder that names these notes with these words, as the meaning service would. */
const finder =
  (...hints: MeaningHint[]): MeaningFinder =>
  async () =>
    hints;

/** The text of the answer call: what was sent of the notes. */
const sent = (seen: { purpose: string; bytes: string }[]) =>
  seen.find((s) => s.purpose === "ask.answer")?.bytes ?? "";

const ZH = "世界模型是一种学到的模拟器，用来预测接下来会发生什么。ZH-MARK";

describe("Ask by meaning (part D2)", () => {
  beforeEach(async () => {
    put(
      "中文/世界模型.md",
      `# 世界模型\n\n${ZH}\n\n## 别的\n\n今天天气很好，和这个问题无关。OTHER-PARA\n`,
    );
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
  });

  test("a note close in meaning is sent as its paragraphs, read again, and cited and saved like any passage", async () => {
    const { seen, t } = model((b) => {
      const n = JSON.parse(b).passages.findIndex((p: { text: string }) =>
        p.text.includes("ZH-MARK"),
      );
      return `A learned simulator [${n + 1}].`;
    });
    const a = await run(t, finder({ path: "中文/世界模型.md", words: ZH }));
    expect(sent(seen)).toContain("ZH-MARK");
    expect(a.sources.find((s) => s.path === "中文/世界模型.md")?.status).toBe("verified");
    const saved = saveAnswer({ id: a.id, vault: new Vault(root), index, writer });
    const props = parseYaml(
      readFileSync(join(root, saved.path), "utf8").split("---")[1] as string,
    ) as {
      cites: string[];
    };
    expect(props.cites).toContain("[[中文/世界模型]]");
  });

  test("only the paragraphs the piece is in, in a long note, and never a paragraph far from it", async () => {
    const filler = Array.from(
      { length: 30 },
      (_, i) => `第${i}段：${"无关的内容。".repeat(12)}FAR-${i}`,
    );
    put(
      "中文/长笔记.md",
      `# 长笔记\n\n${filler.slice(0, 15).join("\n\n")}\n\n## 中间\n\n${ZH}\n\n${filler.slice(15).join("\n\n")}\n`,
    );
    index.sync();
    const { seen, t } = model("A learned simulator [1].");
    await run(t, finder({ path: "中文/长笔记.md", words: ZH }));
    expect(sent(seen)).toContain("ZH-MARK");
    expect(sent(seen)).not.toContain("FAR-0");
    expect(sent(seen)).not.toContain("FAR-29");
  });

  test("a piece spanning prose around a code block gives the prose paragraphs, never the code (Codex)", async () => {
    const before = "第一段说世界模型能预测未来的画面。PROSE-ONE";
    const after = "第二段说世界模型也能用来做规划。PROSE-TWO";
    put(
      "中文/代码.md",
      // A long block, which B0 never brings as a neighbour: only a hit could send it.
      `# 代码\n\n${before}\n\n\`\`\`python\nCODE_MARK = predict(frame)\n${"x = 1\n".repeat(300)}\`\`\`\n\n${after}\n`,
    );
    index.sync();
    const { seen, t } = model("A learned simulator [1].");
    await run(t, finder({ path: "中文/代码.md", words: `${before} ${after}` }));
    expect(sent(seen)).toContain("PROSE-ONE");
    expect(sent(seen)).toContain("PROSE-TWO");
    expect(sent(seen)).not.toContain("CODE_MARK");
  });

  test("a finder that throws at once, or answers with no list, or names a file that is not a note, gives nothing", async () => {
    for (const bad of [
      (() => {
        throw new Error("at once");
      }) as unknown as MeaningFinder,
      (async () => ({ path: "中文/世界模型.md" })) as unknown as MeaningFinder,
      finder({ path: "中文/picture.png", words: ZH }),
    ]) {
      const { seen, t } = model("A learned simulator [1].");
      const a = await run(t, bad);
      expect(a.sources.length).toBeGreaterThan(0);
      expect(sent(seen)).not.toContain("ZH-MARK");
    }
  });

  test("without a finder, Ask is text only", async () => {
    const { seen, t } = model("A learned simulator [1].");
    await run(t);
    expect(sent(seen)).not.toContain("ZH-MARK");
  });

  test("a private note named by meaning is never sent, and Ask goes on", async () => {
    const { seen, t } = model("A learned simulator [1].");
    await run(
      t,
      finder(
        { path: "Private/Diary.md", words: "SECRET world model doubts in my diary." },
        { path: "Sleep.md", words: "SECRET-TAG world model dreams. #health" },
      ),
    );
    expect(sent(seen)).not.toMatch(/SECRET/);
  });

  test("a note made private since it was read by meaning is never sent", async () => {
    put("中文/世界模型.md", `# 世界模型\n\n${ZH} #health\n`);
    const { seen, t } = model("A learned simulator [1].");
    await run(t, finder({ path: "中文/世界模型.md", words: ZH }));
    expect(sent(seen)).not.toContain("ZH-MARK");
  });

  test("a piece whose words are gone from the note gives nothing", async () => {
    const { seen, t } = model("A learned simulator [1].");
    await run(
      t,
      finder({ path: "中文/世界模型.md", words: "完全不同的一段话，已经被删掉了，再也找不到。" }),
    );
    expect(sent(seen)).not.toContain("ZH-MARK");
  });

  test("a finder that fails or answers late leaves Ask text only", async () => {
    const { seen, t } = model("A learned simulator [1].");
    const a = await run(t, async () => {
      throw new Error("the model worker stopped");
    });
    expect(a.sources.length).toBeGreaterThan(0);
    expect(sent(seen)).not.toContain("ZH-MARK");
    const late = model("A learned simulator [1].");
    const started = Date.now();
    await run(late.t, (_q, signal) => {
      return new Promise((done) => {
        const timer = setTimeout(() => done([{ path: "中文/世界模型.md", words: ZH }]), 5_000);
        signal.addEventListener("abort", () => clearTimeout(timer));
      });
    });
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(sent(late.seen)).not.toContain("ZH-MARK");
  });
});

describe("one hop of links (part D2)", () => {
  test("a public note a found note links to is sent, in another language too; a linked private note never is", async () => {
    put(
      "World models.md",
      "# World models\n\nA world model is a learned simulator that predicts what happens next. See [[视频]], [[Private/Diary]] and [[Sleep]].\n",
    );
    put("视频.md", "# 视频\n\nLINK-MARK 模拟器从视频帧里学会世界。\n");
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { seen, t } = model("A learned simulator [1].", "world model");
    await run(t, finder());
    expect(sent(seen)).toContain("LINK-MARK");
    expect(sent(seen)).not.toMatch(/SECRET/);
  });

  test("with part D2 off (no finder: search by meaning's switch off or no service), no link is followed (Codex)", async () => {
    put(
      "World models.md",
      "# World models\n\nA world model is a learned simulator that predicts what happens next. See [[视频]].\n",
    );
    put("视频.md", "# 视频\n\nLINK-MARK 模拟器从视频帧里学会世界。\n");
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { seen, t } = model("A learned simulator [1].", "world model");
    await run(t);
    expect(sent(seen)).toContain("learned simulator");
    expect(sent(seen)).not.toContain("LINK-MARK");
  });

  test("a linked note brings only its one passage, never its neighbours (Codex)", async () => {
    put(
      "World models.md",
      "# World models\n\nA world model is a learned simulator that predicts what happens next. See [[视频]].\n",
    );
    put(
      "视频.md",
      `# 视频\n\nLINK-MARK 模拟器从视频帧里学会世界。\n\n${["NEAR-1", "NEAR-2", "NEAR-3"].map((m) => `${m} 关于视频的另一段。`).join("\n\n")}\n`,
    );
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { seen, t } = model("A learned simulator [1].", "world model");
    await run(t, finder());
    expect(sent(seen)).toContain("LINK-MARK");
    expect(sent(seen)).not.toMatch(/NEAR-/);
  });

  test("at most three passages come by links", async () => {
    const names = ["一", "二", "三", "四", "五"];
    put(
      "World models.md",
      `# World models\n\nA world model is a learned simulator. See ${names.map((n) => `[[${n}]]`).join(", ")}.\n`,
    );
    for (const n of names) put(`${n}.md`, `# ${n}\n\nHOP-${n} 这是一条链接过去的笔记。\n`);
    index.sync();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const { seen, t } = model("A learned simulator [1].", "world model");
    await run(t, finder());
    expect(sent(seen).match(/HOP-/g)?.length).toBe(3);
  });
});
