import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearOutbound,
  OUTBOUND_MONTH_LIMIT,
  pruneOutbound,
  readOutbound,
  recordOutbound,
} from "./log.ts";

const AT = Date.UTC(2026, 10, 9, 12);
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-outbound-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the log of what Pompom sends out", () => {
  it("a month past keeping leaves the disk when the list is read, with nothing more recorded", () => {
    recordOutbound(dir, { kind: "clip", site: "old.example" }, Date.UTC(2026, 7, 9));
    expect(readdirSync(dir)).toEqual(["outbound-2026-08.log"]);
    expect(readOutbound(dir, Date.UTC(2026, 10, 9)).rows).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("the housekeeping removes it too, and keeps what is still in time", () => {
    recordOutbound(dir, { kind: "clip", site: "old.example" }, Date.UTC(2026, 7, 9));
    recordOutbound(dir, { kind: "clip", site: "new.example" }, Date.UTC(2026, 8, 9), 3);
    pruneOutbound(dir, 3, Date.UTC(2026, 10, 9));
    expect(readdirSync(dir)).toEqual(["outbound-2026-09.log"]);
  });

  it("a line a crash cut short does not swallow the next one", () => {
    recordOutbound(dir, { kind: "clip", site: "a.example" }, AT);
    appendFileSync(join(dir, "outbound-2026-11.log"), '\n{"t":123,"k":"clip","s":"torn.example');
    recordOutbound(dir, { kind: "clip", site: "b.example" }, AT + 1);
    expect(readOutbound(dir, AT).rows.map((r) => r.site)).toEqual(["b.example", "a.example"]);
  });

  it("a file with nothing listable in it can still be cleared", () => {
    writeFileSync(join(dir, "outbound-2026-11.log"), '{"t":123,"k":"clip","s":"torn.example');
    const read = readOutbound(dir, AT);
    expect(read.rows).toEqual([]);
    expect(read.present).toBe(true);
  });

  it("a folder that cannot be read is not reported as empty or cleared", () => {
    const file = join(dir, "not-a-folder");
    writeFileSync(file, "");
    expect(readOutbound(file, AT).incomplete).toBe(true);
    expect(() => clearOutbound(file)).toThrow();
    expect(readOutbound(join(dir, "nothing-here"), AT).incomplete).toBe(false);
    expect(() => clearOutbound(join(dir, "nothing-here"))).not.toThrow();
  });

  it("a line whose time no Date can hold is skipped and does not stop the list", () => {
    recordOutbound(dir, { kind: "clip", site: "a.example" }, AT);
    appendFileSync(
      join(dir, "outbound-2026-11.log"),
      `\n{"t":9e15,"k":"clip","s":"b.example"}\n{"t":1e400,"k":"clip","s":"c.example"}`,
    );
    expect(readOutbound(dir, AT).rows.map((r) => r.site)).toEqual(["a.example"]);
  });

  it("keeps one row per clip and site, with its requests counted", () => {
    for (let i = 0; i < 40; i++)
      recordOutbound(dir, { kind: "clip", site: "a.example", group: "clip1" }, AT + i);
    recordOutbound(dir, { kind: "clip", site: "cdn.example", group: "clip1" }, AT + 50);
    recordOutbound(dir, { kind: "clip", site: "a.example", group: "clip2" }, AT + 60);
    const { rows } = readOutbound(dir, AT);
    expect(rows.map((r) => [r.site, r.requests])).toEqual([
      ["a.example", 1],
      ["cdn.example", 1],
      ["a.example", 40],
    ]);
  });

  it("groups calls with no clip by day, kind and site", () => {
    recordOutbound(dir, { kind: "update-check", site: "github.com" }, AT);
    recordOutbound(dir, { kind: "update-check", site: "github.com" }, AT + 1000);
    recordOutbound(dir, { kind: "update-check", site: "github.com" }, AT + 86_400_000);
    expect(readOutbound(dir, AT + 86_400_000).rows.map((r) => r.requests)).toEqual([1, 2]);
  });

  it("holds the site alone: an address with a path, query or fragment never reaches the file", () => {
    recordOutbound(dir, { kind: "clip", site: "https://a.example/secret?token=x#y" }, AT);
    recordOutbound(dir, { kind: "clip", site: "a.example/secret" }, AT);
    recordOutbound(dir, { kind: "clip", site: "user:pw@a.example" }, AT);
    const text = readFileSync(join(dir, readdirSync(dir)[0] as string), "utf8");
    expect(text).not.toMatch(/secret|token|pw/);
    expect(readOutbound(dir, AT).rows.map((r) => r.site)).toEqual(["unknown"]);
  });

  it("accepts only a kind from the list", () => {
    expect(() => recordOutbound(dir, { kind: "note" as "clip", site: "a.example" }, AT)).toThrow();
  });

  it("skips a line cut short by a crash", () => {
    recordOutbound(dir, { kind: "clip", site: "a.example" }, AT);
    appendFileSync(join(dir, "outbound-2026-11.log"), '\n{"t":123,"k":"cl');
    expect(readOutbound(dir, AT).rows).toHaveLength(1);
  });

  it("stops a month at its limit, and the list says so", () => {
    writeFileSync(join(dir, "outbound-2026-11.log"), "x".repeat(OUTBOUND_MONTH_LIMIT));
    recordOutbound(dir, { kind: "clip", site: "a.example" }, AT);
    const r = readOutbound(dir, AT);
    expect(r.rows).toEqual([]);
    expect(r.incomplete).toBe(true);
  });

  it("removes a month past its keep, leaving the ones still kept", () => {
    recordOutbound(dir, { kind: "clip", site: "old.example" }, Date.UTC(2026, 7, 1));
    recordOutbound(dir, { kind: "clip", site: "kept.example" }, Date.UTC(2026, 8, 1));
    expect(existsSync(join(dir, "outbound-2026-08.log"))).toBe(true);
    recordOutbound(dir, { kind: "clip", site: "new.example" }, AT, 3);
    expect(existsSync(join(dir, "outbound-2026-08.log"))).toBe(false);
    expect(existsSync(join(dir, "outbound-2026-09.log"))).toBe(true);
    expect(readOutbound(dir, AT, 3).rows.map((r) => r.site)).toEqual([
      "new.example",
      "kept.example",
    ]);
  });

  it("a record that cannot be written does not throw, and the list says so", () => {
    const file = join(dir, "blocked");
    writeFileSync(file, "");
    expect(() => recordOutbound(file, { kind: "clip", site: "a.example" }, AT)).not.toThrow();
    expect(readOutbound(file, AT).incomplete).toBe(true);
  });

  it("Clear removes this log's months and nothing else", () => {
    recordOutbound(dir, { kind: "clip", site: "a.example" }, AT);
    writeFileSync(join(dir, "records.db"), "x");
    clearOutbound(dir);
    expect(readdirSync(dir)).toEqual(["records.db"]);
  });

  it("two processes appending at once give whole lines", async () => {
    const script = `
      const { recordOutbound } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "log.ts")).href)});
      for (let i = 0; i < 300; i++) recordOutbound(${JSON.stringify(dir)}, { kind: "clip", site: "a.example", group: process.argv[2] }, ${AT});
    `;
    const run = (g: string) =>
      new Promise<number>((resolve) => {
        spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, g], {
          stdio: "ignore",
        }).on("exit", (c) => resolve(c ?? 1));
      });
    expect(await Promise.all([run("a"), run("b")])).toEqual([0, 0]);
    const lines = readFileSync(join(dir, "outbound-2026-11.log"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(600);
    for (const l of lines) expect(() => JSON.parse(l)).not.toThrow();
  });
});
