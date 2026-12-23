import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MESSY_NAMES } from "../messy.ts";
import {
  CATALOGUE,
  classesOf,
  DIMENSIONS,
  edgeById,
  edgesOf,
  isScenario,
  LIMIT_NAMES,
  type Limits,
  RETIRED,
  resolve,
  sizeId,
  type TimeValue,
} from "./catalogue.ts";

/** The real limits, from where the code exports them (the list at the top of catalogue.ts). */
export async function codeLimits(): Promise<Limits> {
  const core = "../../../core/src";
  const migrate = await import(`${core}/migrate/limits.ts`);
  const title = await import(`${core}/capture/page-title.ts`);
  const queue = await import(`${core}/capture/queue.ts`);
  const other = await import(`${core}/capture/other-files.ts`);
  const folder = await import(`${core}/files/folder.ts`);
  const tree = await import(`${core}/files/tree.ts`);
  const tasks = await import(`${core}/tasks/task-writes.ts`);
  const watcher = await import("../../../server/src/watcher.ts");
  return {
    noteBytes: migrate.LIMITS.note,
    importDepth: migrate.LIMITS.depth,
    titleDepth: title.MOST_DEPTH,
    titleChars: title.TITLE_MOST,
    attachmentBytes: queue.CONTENT_LIMIT,
    textBodyBytes: other.TEXT_BODY_MOST,
    folderNotes: folder.LIMITS.notes,
    treePage: tree.MAX_PAGE,
    moveBatch: tasks.MOVE_LIMIT,
    outsideJob: watcher.OUTSIDE_JOB_SIZE,
  };
}

const PREFIX: Record<string, string> = { md: "markdown" };

describe("the edge catalogue", () => {
  it("has unique ids, each named after its dimension", () => {
    const ids = CATALOGUE.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of CATALOGUE) {
      const head = e.id.split(".")[0] as string;
      expect(PREFIX[head] ?? head, e.id).toBe(e.dim);
      expect(e.id).toMatch(/^[a-z]+(\.[a-z0-9-]+)+$/);
    }
  });

  it("keeps every id it ever used: recorded in ids.txt with the same dimension, or retired", () => {
    const seen = readFileSync(new URL("./ids.txt", import.meta.url), "utf8")
      .split("\n")
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => l.split(" ") as [string, string]);
    const known = new Map(seen);
    expect(known.size).toBe(seen.length);
    for (const e of CATALOGUE) expect(known.get(e.id), `${e.id} is not in ids.txt`).toBe(e.dim);
    for (const [id] of seen)
      expect(edgeById(id) !== undefined || RETIRED.includes(id), `${id} vanished`).toBe(true);
    for (const id of RETIRED) expect(edgeById(id), `${id} is retired but used`).toBeUndefined();
  });

  it("has entries and classes in every dimension, each with a reason", () => {
    for (const d of DIMENSIONS) {
      expect(edgesOf(d).length, d).toBeGreaterThan(0);
      expect(classesOf(d).length, d).toBeGreaterThan(0);
    }
    for (const e of CATALOGUE) {
      expect(e.why.trim().length, e.id).toBeGreaterThan(0);
      expect(e.class).toMatch(/^[A-Za-z-]+$/);
      for (const p of e.platforms ?? []) expect(["mac", "linux", "windows"]).toContain(p);
      if (e.expect !== undefined) expect(e.expect).toMatch(/docs\/|8\.\d/);
    }
  });

  it("takes messy.ts's names from messy.ts", () => {
    const names = edgesOf("name")
      .filter((e) => e.class === "messy")
      .map((e) => e.value);
    expect(names).toEqual(MESSY_NAMES);
  });

  it("works its sizes out from the code's own limits", async () => {
    const at = await codeLimits();
    for (const name of LIMIT_NAMES) {
      expect(at[name], name).toBeGreaterThan(1);
      const n = (where: string) => resolve(edgeById(sizeId(name, where as never)) as never, at);
      expect([n("below"), n("at"), n("above")]).toEqual([at[name] - 1, at[name], at[name] + 1]);
    }
    const long = resolve(edgeById("input.long-list") as never, at) as { json: string };
    expect(JSON.parse(long.json)).toHaveLength(at.moveBatch + 1);
  });

  it("resolves every value, and its scenario builders say what they need", async () => {
    const at = await codeLimits();
    for (const e of CATALOGUE) {
      const v = resolve(e as never, at);
      expect(v, e.id).not.toBeUndefined();
      if (isScenario(v)) {
        expect(v.needs.length, e.id).toBeGreaterThan(0);
        await expect(v.build("/nowhere", at)).rejects.toThrow(/TODO\(C\)/);
      }
    }
    expect((resolve(edgeById("text.typing-budget") as never, at) as string).length).toBe(
      100 * 1024,
    );
    expect(
      new TextEncoder().encode(resolve(edgeById("name.255-bytes") as never, at) as string).length,
    ).toBe(255);
    expect((resolve(edgeById("name.path-over-260") as never, at) as string).length).toBeGreaterThan(
      260,
    );
    expect(resolve(edgeById("text.nfc") as never, at)).not.toBe(
      resolve(edgeById("text.nfd") as never, at),
    );
  });

  it("has clock-change times that are really missing or doubled in their zones", () => {
    // How many UTC minutes show this local minute in the zone: 0 missing, 2 doubled.
    const shows = ({ local, zone }: TimeValue) => {
      const f = new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
      const want = local.slice(0, 16);
      const base = Date.parse(`${want}:00Z`);
      let n = 0;
      for (let t = base - 16 * 3600e3; t <= base + 16 * 3600e3; t += 15 * 60e3) {
        const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, x.value]));
        if (`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}` === want) n++;
      }
      return n;
    };
    for (const e of edgesOf("time")) {
      const v = e.value as TimeValue;
      if (isScenario(v)) continue;
      const n = shows(v);
      if (e.id.startsWith("time.dst-missing")) expect(n, e.id).toBe(0);
      else if (e.id.startsWith("time.dst-overlap")) expect(n, e.id).toBe(2);
      else if (v.local.length >= 16 && v.local.slice(14, 16) !== "59") expect(n, e.id).toBe(1);
    }
  });
});
