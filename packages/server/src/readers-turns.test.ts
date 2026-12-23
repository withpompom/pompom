// Related notes' reader and search by meaning's model take turns (docs/search-by-meaning-plan.md,
// section 5, step 7): never both up, a search ahead of reading, Related's reading ahead of reading
// by meaning, a worker lingering idle giving way at once; and the two real hosts with their fake
// models through one set of turns.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BGE_M3 } from "@pompom/core";
import { afterAll, describe, expect, it } from "vitest";
import { MeaningHost } from "./meaning-host.ts";
import { RANK, ReadersTurns, type Turn, type TurnTaker } from "./readers-turns.ts";
import { RelatedHost } from "./related-host.ts";

/** A taker whose worker is a flag: up while it holds a turn it has not let go. */
class Fake {
  rank: number = RANK.idle;
  up: Turn | null = null;
  gaveWay = 0;
  constructor(
    readonly turns: ReadersTurns,
    readonly who: TurnTaker,
    readonly log: string[],
  ) {
    turns.join(who, {
      rank: () => this.rank,
      giveWay: () => {
        // With no worker yet (granted, still starting one) it cannot, as the hosts cannot.
        if (!this.up) return false;
        this.gaveWay++;
        // Its worker ends a moment later, as a thread does.
        setTimeout(() => this.end(), 5);
        return true;
      },
    });
  }
  async start() {
    const t = await this.turns.take(this.who);
    if (!t) return;
    this.up = t;
    this.log.push(`${this.who} up`);
    // As the hosts do once their worker is up: a give-way asked meanwhile is asked again.
    this.turns.poke();
  }
  end() {
    const t = this.up;
    this.up = null;
    this.log.push(`${this.who} down`);
    this.turns.release(t);
  }
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe("the two readers' turns", () => {
  it("a search ends Related notes' reading first, and Related reads again after", async () => {
    const turns = new ReadersTurns();
    const log: string[] = [];
    const related = new Fake(turns, "related", log);
    const meaning = new Fake(turns, "meaning", log);
    related.rank = RANK.relatedReading;
    await related.start();
    meaning.rank = RANK.search;
    const searching = meaning.start();
    await searching;
    expect(log).toEqual(["related up", "related down", "meaning up"]);
    expect(related.gaveWay).toBe(1);
    // Related still has its reading: it waits while the search holds, and goes once it ends.
    const back = related.start();
    await tick();
    expect(related.up).toBeNull();
    meaning.rank = RANK.idle;
    turns.poke();
    await back;
    expect(log.slice(-2)).toEqual(["meaning down", "related up"]);
  });

  it("Related notes' reading ends reading by meaning first; reading by meaning waits for Related's", async () => {
    const turns = new ReadersTurns();
    const log: string[] = [];
    const related = new Fake(turns, "related", log);
    const meaning = new Fake(turns, "meaning", log);
    meaning.rank = RANK.meaningReading;
    await meaning.start();
    related.rank = RANK.relatedReading;
    await related.start();
    expect(log).toEqual(["meaning up", "meaning down", "related up"]);
    // Meaning's reading waits: it ranks below what Related is doing.
    const waiting = meaning.start();
    await tick();
    expect(meaning.up).toBeNull();
    expect(related.gaveWay).toBe(0);
    // Related has read everything: lingering idle, it gives way at once.
    related.rank = RANK.idle;
    turns.poke();
    await waiting;
    expect(log.slice(-2)).toEqual(["related down", "meaning up"]);
  });

  it("a search waits for no reader of its own: Related waits while a search holds the turn", async () => {
    const turns = new ReadersTurns();
    const log: string[] = [];
    const related = new Fake(turns, "related", log);
    const meaning = new Fake(turns, "meaning", log);
    meaning.rank = RANK.search;
    await meaning.start();
    related.rank = RANK.relatedReading;
    const waiting = related.start();
    await tick();
    expect(meaning.gaveWay).toBe(0);
    expect(related.up).toBeNull();
    meaning.end();
    await waiting;
    expect(log).toEqual(["meaning up", "meaning down", "related up"]);
  });

  it("is never held by both, whatever the order of asks, ends and pokes", async () => {
    const turns = new ReadersTurns();
    const log: string[] = [];
    const takers = [new Fake(turns, "related", log), new Fake(turns, "meaning", log)];
    const ranks = [RANK.idle, RANK.meaningReading, RANK.relatedReading, RANK.search];
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    const going: Promise<void>[] = [];
    for (let i = 0; i < 400; i++) {
      const f = takers[rand(2)] as Fake;
      const r = rand(4);
      if (r === 0) going.push(f.start());
      else if (r === 1 && f.up) f.end();
      else {
        f.rank = ranks[rand(ranks.length)] as number;
        turns.poke();
      }
      await tick(rand(3));
      expect(takers.filter((t) => t.up).length).toBeLessThanOrEqual(1);
    }
    for (const t of takers) t.rank = RANK.idle;
    for (const t of takers) if (t.up) t.end();
    turns.leave("related");
    turns.leave("meaning");
    await Promise.all(going);
  });

  it("asked to give way before its worker is up, it is asked again once it is (Claude review)", async () => {
    const turns = new ReadersTurns();
    const log: string[] = [];
    const related = new Fake(turns, "related", log);
    const meaning = new Fake(turns, "meaning", log);
    related.rank = RANK.relatedReading;
    await related.start();
    // Meaning waits to read, below Related's reading.
    meaning.rank = RANK.meaningReading;
    const reading = meaning.start();
    await tick();
    expect(meaning.up).toBeNull();
    // Related's reader ends and, in the same moment (a note saved meanwhile), Related asks again:
    // the turn has just gone to meaning, whose worker is not up yet.
    const t = related.up;
    related.up = null;
    log.push("related down");
    turns.release(t);
    const back = related.start();
    await reading;
    await back;
    expect(log).toEqual(["related up", "related down", "meaning up", "meaning down", "related up"]);
  });

  it("a taker that leaves gets nothing for what it waited on", async () => {
    const turns = new ReadersTurns();
    const log: string[] = [];
    const meaning = new Fake(turns, "meaning", log);
    const related = new Fake(turns, "related", log);
    meaning.rank = RANK.search;
    await meaning.start();
    const waiting = turns.take("related");
    turns.leave("related");
    expect(await waiting).toBeNull();
    expect(related.up).toBeNull();
  });
});

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const tmp = (n: string) => {
  const d = mkdtempSync(join(tmpdir(), `pompom-turns-${n}-`));
  temps.push(d);
  return d;
};
const until = async (ok: () => boolean, ms = 20_000) => {
  const t = Date.now();
  while (!ok()) {
    if (Date.now() - t > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("the two hosts through one set of turns", () => {
  it("both read the vault in turn, a search goes first, and both workers are never up together", async () => {
    const vault = tmp("vault");
    mkdirSync(join(vault, "Notes"), { recursive: true });
    for (let i = 0; i < 40; i++)
      writeFileSync(
        join(vault, `Notes/Tea ${i}.md`),
        `# Tea ${i}\n\nOolong leaves steep in the teapot, brew ${i}.\n`,
      );
    writeFileSync(join(vault, "Notes/Bread.md"), "# Bread\n\nSourdough starter needs flour.\n");
    const cache = tmp("cache");
    const machineRoot = tmp("machine");
    const turns = new ReadersTurns();
    // Who holds the turn, and how many workers of each host are alive (ending ones included),
    // looked at every few milliseconds.
    const holders: (TurnTaker | null)[] = [];
    let together = 0;
    const look = setInterval(() => {
      if (holders.at(-1) !== turns.holder) holders.push(turns.holder);
      if (related.testLive > 0 && meaning.testLive > 0) together++;
    }, 2);
    const related = new RelatedHost({
      vaultRoot: vault,
      cacheDir: cache,
      modelDir: join(machineRoot, "models", "e5-small-q8"),
      writing: () => false,
      testModel: true,
      turns,
    });
    const meaning = new MeaningHost({
      vaultRoot: vault,
      cacheDir: cache,
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: true,
      idleMs: 60_000,
      holdMs: 200,
      turns,
    });
    try {
      related.changed("all");
      await until(() => turns.holder === "related");
      // Meaning's reading waits for Related's.
      meaning.changed("all");
      // A search goes ahead of Related's reading: Related gives way, the search is answered.
      const found = await meaning.search("tab", "sourdough flour");
      expect(found.state).toBe("ready");
      // Both finish reading the whole vault, taking turns.
      await until(
        () =>
          meaning.status().complete &&
          !meaning.status().reading &&
          related.status().total > 0 &&
          related.status().read === related.status().total,
        30_000,
      );
      const answer = await meaning.search("tab", "sourdough flour");
      expect(answer.state === "ready" && answer.found[0]?.path).toBe("Notes/Bread.md");
      expect(holders).toContain("related");
      expect(holders).toContain("meaning");
      expect(together).toBe(0);
    } finally {
      clearInterval(look);
      await meaning.close();
      await related.close();
    }
  }, 60_000);
});
