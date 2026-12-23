import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  directionOf,
  kindOf,
  minimumN,
  verdict,
  wilsonLower,
} from "../bench/filing-sure/measure.ts";
import { passageLang } from "../packages/core/src/filing/meaning.ts";
import { passagesOf } from "../packages/core/src/filing/passages.ts";
import { parseNoteAlone } from "../packages/core/src/markdown/parse.ts";

describe("sure-suggestions measurement", () => {
  it("uses the Wilson lower endpoint, not the observed perfect rate", () => {
    expect(wilsonLower(10, 10)).toBeCloseTo(0.787058029, 8);
    expect(wilsonLower(90, 100)).toBeCloseTo(0.839644491, 8);
    expect(wilsonLower(0, 10)).toBeCloseTo(0, 12);
    expect(wilsonLower(0, 0)).toBe(0);
    expect(() => wilsonLower(11, 10)).toThrow();
  });

  it("counts evidence as link before tag before name", () => {
    const name = { kind: "mention", name: "Pump noise", times: 1, early: true } as const;
    const tag = { kind: "tag", tag: "pump-noise" } as const;
    const link = { kind: "link", to: "Pump noise.md" } as const;
    expect(kindOf({ evidence: [name, tag, link] })).toBe("link");
    expect(kindOf({ evidence: [name, tag] })).toBe("tag");
    expect(kindOf({ evidence: [name] })).toBe("name");
    expect(kindOf({ evidence: [{ kind: "heading", heading: "Pump noise" }] })).toBe("name");
    expect(() => kindOf({ evidence: [] })).toThrow();
  });

  it("uses the existing passage and note language rules for all six directions", () => {
    const passages = [
      "The pump is loud again.",
      "今天早上又修了一次气泵，声音还是很大。",
      "今天的 pump is loud again.",
    ];
    expect(
      passages.flatMap((p) => ["The pump.", "气泵选型。"].map((n) => directionOf(p, n))),
    ).toEqual(["en>en", "en>zh", "zh>en", "zh>zh", "mixed>en", "mixed>zh"]);
  });

  it("misses cells until a perfect score could clear the bar", () => {
    expect(minimumN(0.95)).toBe(52);
    expect(minimumN(0.9)).toBe(25);
    expect(verdict("link", 51, 51).status).toBe("too few = missed");
    expect(verdict("link", 52, 52).status).toBe("pass");
    expect(verdict("tag", 24, 24).status).toBe("too few = missed");
    expect(verdict("name", 25, 25).status).toBe("pass");
    expect(verdict("tag", 20, 25).status).toBe("missed");
    expect(verdict("name", 0, 0).rate).toBeNull();
  });

  it("keeps the twenty examples separate and recognises their passages and languages", () => {
    const examples = JSON.parse(readFileSync("bench/filing-sure/examples.json", "utf8"));
    expect(examples).toHaveLength(20);
    for (const c of examples) {
      expect(c.example).toBe(true);
      const parsed = passagesOf(parseNoteAlone("Daily/2030-01-30.md", c.text), c.text);
      expect(parsed.passages, c.id).toHaveLength(1);
      expect(passageLang(parsed.passages[0]?.text ?? ""), c.id).toBe(c.lang);
      for (const label of c.labels)
        expect(
          readFileSync(join("fixtures/realistic-vault", label), "utf8").length,
        ).toBeGreaterThan(0);
    }
  });

  it("keeps exact agreements, sends overlaps to Claude, and refuses incomplete labels", () => {
    const dir = mkdtempSync(join(tmpdir(), "pompom-sure-settle-test-"));
    const put = (name: string, value: unknown) =>
      writeFileSync(join(dir, name), JSON.stringify(value));
    const read = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
    const run = () =>
      execFileSync(
        process.execPath,
        [resolve("bench/filing-sure/settle.cjs"), "--dir", dir, "--vault", dir],
        { stdio: "pipe" },
      );
    try {
      writeFileSync(join(dir, "A.md"), "First fixture note.");
      writeFileSync(join(dir, "B.md"), "Second fixture note.");
      put("to-label.json", [
        { id: "agree", lang: "en", text: "The first passage belongs in both notes." },
        { id: "overlap", lang: "en", text: "The second passage might belong in both notes." },
        { id: "none", lang: "en", text: "A quiet walk and nothing to file." },
      ]);
      put("labels-1.json", [
        { id: "agree", labels: ["A.md", "B.md"] },
        { id: "overlap", labels: ["A.md"] },
        { id: "none", labels: [] },
      ]);
      put("labels-2.json", [
        { id: "none", labels: [] },
        { id: "overlap", labels: ["A.md", "B.md"] },
        { id: "agree", labels: ["B.md", "A.md"] },
      ]);
      put("settled.json", []);
      run();
      expect(read("agreed.json")).toEqual([
        { id: "agree", labels: ["A.md", "B.md"] },
        { id: "none", labels: [] },
      ]);
      expect(read("to-settle.json")).toMatchObject([
        { id: "overlap", labels1: ["A.md"], labels2: ["A.md", "B.md"] },
      ]);
      expect(read("cases.json")).toEqual([]);
      put("settled.json", [
        { id: "overlap", labels: ["A.md"], why: "Only A is about this passage's subject." },
      ]);
      run();
      expect(read("cases.json")).toHaveLength(3);
      expect(read("cases.json")[1].labels).toEqual(["A.md"]);
      expect(read("to-settle.json")).toEqual([]);
      put("labels-2.json", []);
      expect(run).toThrow();
      expect(read("cases.json")).toEqual([]);
      put("labels-2.json", [
        { id: "none", labels: [] },
        { id: "none", labels: [] },
      ]);
      expect(run).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
