// Search by meaning's commands (docs/search-by-meaning-plan.md, section 9): the meaning half of a
// search leaves out what text search found and notes the index no longer has, marks private notes,
// is never asked for too short a search or one with operators, and is closed to guests, MCP and the
// scoped form; status says totals only; with no server, it says what is missing.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MeaningAnswer, MeaningService, MeaningStatus } from "../meaning/service.ts";
import { runForClient } from "../privacy/egress.ts";
import { setGrant } from "../privacy/grants.ts";
import { BGE_M3, declinedAt, isWanted, markDeclined } from "../related/model.ts";
import { textHash } from "../related/read.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import {
  ASK_FLOOR,
  askableByMeaning,
  closeCutOff,
  MEANING_COMMANDS,
  meaningFor,
  OFFER_AGAIN_MS,
} from "./meaning-commands.ts";
import { allows, CommandError } from "./registry.ts";
import { search } from "./search-command.ts";

let dir: string;
let vault: string;
let vaultId = "";
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-meaning-commands-"));
  vault = join(dir, "vault");
  const init = COMMANDS.find((c) => c.name === "init");
  const ctx = new Context({ cacheDir: join(dir, "init") });
  await init?.run(ctx, { path: vault });
  ctx.close();
  vaultId = /^id: (\S+)$/m.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1] ?? "";
  put("Tea.md", "# Tea\n\nOolong leaves steep in the teapot.\n");
  put("Bread.md", "# Bread\n\nSourdough starter needs flour.\n");
  put("Private/Diary.md", "# Diary\n\nA cup of tea at dawn.\n");
  put("茶.md", "# 茶\n\n乌龙茶在茶壶里泡。\n");
  put("Soup.md", SOUP);
});
const SOUP = "# Soup\n\nMiso broth simmers slowly.\n";
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HERE: MeaningStatus = {
  model: "here",
  got: 0,
  size: 0,
  wanted: false,
  warm: true,
  reading: false,
  read: 0,
  total: 0,
  pieces: 12,
  complete: true,
  unreadable: 0,
};

/** A stand-in for the server's host: every note, best first, and a note since deleted. */
function service(o: Partial<MeaningStatus> = {}, answer?: () => MeaningAnswer) {
  const asked: {
    tab: string;
    text: string;
    limit: number | undefined;
    skip: string[] | undefined;
  }[] = [];
  const s: MeaningService & { asked: typeof asked } = {
    asked,
    async search(tab, text, opts = {}) {
      asked.push({ tab, text, limit: opts.limit, skip: opts.skip });
      if (answer) return answer();
      return {
        state: "ready" as const,
        found: ["Tea.md", "Gone.md", "Private/Diary.md", "茶.md", "Bread.md"].map((path, i) => ({
          path,
          score: 0.8 - i / 10,
          line: 3,
          words: `words of ${path}`,
        })),
      };
    },
    status: () => ({ ...HERE, ...o }),
    get() {},
    stop() {},
    async remove() {},
  };
  return s;
}

async function run(name: string, input: Record<string, unknown>, meaning?: MeaningService) {
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), ...(meaning ? { meaning } : {}) });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    // biome-ignore lint/suspicious/noExplicitAny: a command's answer, read by field name
    return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
  } finally {
    ctx.close();
  }
}

describe("which searches are asked by meaning (section 3)", () => {
  it("at least 3 letters, or 2 Chinese characters, and no operators", () => {
    expect(askableByMeaning("tea")).toBe(true);
    expect(askableByMeaning("te")).toBe(false);
    expect(askableByMeaning("茶壶")).toBe(true);
    expect(askableByMeaning("茶")).toBe(false);
    expect(askableByMeaning("茶 ab")).toBe(false);
    for (const q of ['"green tea"', "tea -green", "path:Notes tea", "type:pdf tea", "#drink tea"])
      expect(askableByMeaning(q), q).toBe(false);
    // A hyphen inside a word and a hash inside one are words, not operators.
    expect(askableByMeaning("well-known tea")).toBe(true);
    expect(askableByMeaning("C# notes")).toBe(true);
  });
});

describe("search-meaning (section 9)", () => {
  it("leaves out what text search found and notes since gone, marks private ones, best first", async () => {
    const s = service();
    const out = await run(
      "search-meaning",
      { query: "oolong teapot", found: ["Tea.md"], limit: 3, tab: "t1" },
      s,
    );
    // Room asked for the one left out.
    // Text search's notes go to the finder, to be left out before its first pass.
    expect(s.asked[0]).toEqual({ tab: "t1", text: "oolong teapot", limit: 8, skip: ["Tea.md"] });
    expect(out.state).toBe("ready");
    expect(out.results.map((r: { path: string }) => r.path)).toEqual([
      "Private/Diary.md",
      "茶.md",
      "Bread.md",
    ]);
    expect(out.results[0]).toMatchObject({
      title: "Diary",
      private: true,
      line: 3,
      words: "words of Private/Diary.md",
      why: "meaning",
    });
    expect(out.results[1]).toMatchObject({ title: "茶", private: false });
  });

  it("a note changed since keeps a piece whose words it still has, at its line now (Codex recheck)", async () => {
    const found = (words: string): MeaningAnswer => ({
      state: "ready",
      found: [{ path: "Soup.md", score: 0.9, line: 3, words, noteHash: textHash(SOUP) }],
    });
    const ask = (words: string) =>
      run(
        "search-meaning",
        { query: "miso broth" },
        service({}, () => found(words)),
      );
    try {
      expect((await ask("Miso broth simmers slowly.")).results[0]).toMatchObject({ line: 3 });
      // An edit elsewhere in the note: the piece is still there, two lines down.
      put("Soup.md", `Ladle first.\n\n${SOUP}`);
      expect((await ask("Miso broth simmers slowly.")).results[0]).toMatchObject({
        path: "Soup.md",
        line: 5,
      });
      // Its words edited away: left out, never shown with words the note no longer has.
      put("Soup.md", "# Soup\n\nMiso broth boils fast.\n");
      expect((await ask("Miso broth simmers slowly.")).results).toEqual([]);
    } finally {
      put("Soup.md", SOUP);
    }
  });

  it("min leaves out results below a score", async () => {
    const out = await run("search-meaning", { query: "oolong teapot", min: 0.55 }, service());
    expect(out.results.map((r: { path: string }) => r.path)).toEqual([
      "Tea.md",
      "Private/Diary.md",
    ]);
  });

  it("public leaves private notes out before the limit, so they take no public note's place", async () => {
    const out = await run(
      "search-meaning",
      { query: "oolong teapot", limit: 2, public: true },
      service(),
    );
    expect(out.results.map((r: { path: string }) => r.path)).toEqual(["Tea.md", "茶.md"]);
    const all = await run("search-meaning", { query: "oolong teapot", limit: 2 }, service());
    expect(all.results.map((r: { path: string }) => r.path)).toEqual([
      "Tea.md",
      "Private/Diary.md",
    ]);
  });

  it("close keeps only what clears the bar's cut-off for the search's language (card 7)", async () => {
    const between = () => ({
      state: "ready" as const,
      found: [
        { path: "Tea.md", score: 0.7, line: 3, words: "words of Tea.md" },
        // Between the two cut-offs: close for an English search, not for a Chinese one.
        { path: "Bread.md", score: 0.59, line: 3, words: "words of Bread.md" },
        { path: "Soup.md", score: 0.5, line: 3, words: "words of Soup.md" },
      ],
    });
    const paths = (o: Record<string, unknown>) =>
      run("search-meaning", o, service({}, between)).then((r) =>
        r.results.map((x: { path: string }) => x.path),
      );
    expect(closeCutOff("oolong teapot")).toBeCloseTo(0.5874);
    expect(closeCutOff("乌龙 teapot")).toBeCloseTo(0.592);
    expect(await paths({ query: "oolong teapot", close: true })).toEqual(["Tea.md", "Bread.md"]);
    expect(await paths({ query: "乌龙茶壶", close: true })).toEqual(["Tea.md"]);
    // Without it, the command has no cut-off of its own; a min above it still holds.
    expect(await paths({ query: "oolong teapot" })).toEqual(["Tea.md", "Bread.md", "Soup.md"]);
    expect(await paths({ query: "oolong teapot", close: true, min: 0.65 })).toEqual(["Tea.md"]);
  });

  it("fill takes the next best down to the floor when too few clear the cut-off (Ask, cross-language)", async () => {
    // An English question of Chinese notes: every note under the cut-off of 0.5874.
    const under = () => ({
      state: "ready" as const,
      found: [
        { path: "茶.md", score: 0.55, line: 3, words: "words of 茶.md" },
        { path: "Private/Diary.md", score: 0.54, line: 3, words: "words of Diary" },
        { path: "Tea.md", score: 0.52, line: 3, words: "words of Tea.md" },
        { path: "Bread.md", score: 0.49, line: 3, words: "words of Bread.md" },
      ],
    });
    const ask = async (o: { query: string; fill?: number; limit?: number }) => {
      const ctx = new Context({ vault, cacheDir: join(dir, "cache"), meaning: service({}, under) });
      try {
        const out = await meaningFor(ctx, {
          query: o.query,
          found: [],
          limit: o.limit ?? 8,
          tab: "t",
          close: true,
          publicOnly: true,
          ...(o.fill !== undefined ? { fill: o.fill } : {}),
        });
        return out.results.map((r) => r.path);
      } finally {
        ctx.close();
      }
    };
    expect(await ask({ query: "oolong teapot" })).toEqual([]);
    // Public notes only, never under the floor (Bread.md, 0.49), at most `fill`.
    expect(ASK_FLOOR).toBe(0.5);
    expect(await ask({ query: "oolong teapot", fill: 5 })).toEqual(["茶.md", "Tea.md"]);
    expect(await ask({ query: "oolong teapot", fill: 1 })).toEqual(["茶.md"]);
    expect(await ask({ query: "oolong teapot", fill: 5, limit: 1 })).toEqual(["茶.md"]);
    // Some clear the cut-off: they come first, then the next best from below it, once each.
    const some = () => ({
      state: "ready" as const,
      found: [
        { path: "Tea.md", score: 0.7, line: 3, words: "words of Tea.md" },
        { path: "茶.md", score: 0.55, line: 3, words: "words of 茶.md" },
        { path: "Soup.md", score: 0.51, line: 3, words: "words of Soup.md" },
        { path: "Bread.md", score: 0.45, line: 3, words: "words of Bread.md" },
      ],
    });
    const mixed = new Context({ vault, cacheDir: join(dir, "cache"), meaning: service({}, some) });
    try {
      const base = { query: "oolong teapot", found: [], limit: 8, tab: "t", fill: 5 };
      const withClose = await meaningFor(mixed, { ...base, close: true });
      expect(withClose.results.map((r) => r.path)).toEqual(["Tea.md", "茶.md", "Soup.md"]);
      // Without close there is no cut-off to fill below: fill does nothing.
      const without = await meaningFor(mixed, { ...base, min: 0.6 });
      expect(without.results.map((r) => r.path)).toEqual(["Tea.md"]);
    } finally {
      mixed.close();
    }
    // Enough clear the cut-off: nothing under it is added.
    const over = () => ({
      state: "ready" as const,
      found: [
        { path: "Tea.md", score: 0.7, line: 3, words: "words of Tea.md" },
        { path: "茶.md", score: 0.55, line: 3, words: "words of 茶.md" },
      ],
    });
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), meaning: service({}, over) });
    try {
      const out = await meaningFor(ctx, {
        query: "oolong teapot",
        found: [],
        limit: 8,
        tab: "t",
        close: true,
        fill: 1,
      });
      expect(out.results.map((r) => r.path)).toEqual(["Tea.md"]);
    } finally {
      ctx.close();
    }
  });

  it("is not asked for too short a search or one with operators", async () => {
    const s = service();
    expect((await run("search-meaning", { query: "te" }, s)).state).toBe("skipped");
    expect((await run("search-meaning", { query: '"oolong tea"' }, s)).state).toBe("skipped");
    expect(s.asked).toEqual([]);
  });

  it("says when the file is not here, and when a newer search replaced this one", async () => {
    const none = service({ model: "missing" });
    expect((await run("search-meaning", { query: "oolong" }, none)).state).toBe("no model");
    expect(none.asked).toEqual([]);
    const replaced = service({}, () => ({ state: "stale" }));
    expect((await run("search-meaning", { query: "oolong" }, replaced)).state).toBe("stale");
    const down = service({}, () => ({ state: "unavailable" }));
    expect((await run("search-meaning", { query: "oolong" }, down)).state).toBe("unavailable");
  });

  it("with no server and no file, says how to get it", async () => {
    const out = await run("search-meaning", { query: "oolong" });
    expect(out).toMatchObject({ state: "no model", results: [] });
  });

  it("search --meaning gives both halves, the meaning half leaving out the words' notes", async () => {
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), meaning: service() });
    try {
      const out = await search.run(ctx, search.input.parse({ query: "oolong", meaning: true }));
      expect(out.results.map((r) => r.path)).toEqual(["Tea.md"]);
      expect(out.meaning?.results.map((r) => r.path)).not.toContain("Tea.md");
      expect(out.meaning?.results.length).toBeGreaterThan(0);
      expect(search.format?.(out as never)).toMatch(/Close in meaning:\n/);
    } finally {
      ctx.close();
    }
  });

  it("search --meaning is refused when the piece is off", async () => {
    const ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      meaning: service(),
      features: { "search-meaning": false } as never,
    });
    try {
      await expect(
        search.run(ctx, search.input.parse({ query: "oolong", meaning: true })),
      ).rejects.toThrow(/off on this computer/);
    } finally {
      ctx.close();
    }
  });
});

describe("the Private rule (section 9, rule 8)", () => {
  it("never a guest or MCP, no scoped form, and the scoped search refuses --meaning", async () => {
    for (const c of MEANING_COMMANDS) {
      expect(c.guest, c.name).toBeUndefined();
      expect(allows(c, "guest"), c.name).toBe(false);
      expect(c.feature, c.name).toBe("search-meaning");
      expect(c.scoped, c.name).toBeUndefined();
    }
    const byName = Object.fromEntries(MEANING_COMMANDS.map((c) => [c.name, c]));
    expect(byName["search-meaning"]?.clients).toEqual(["cli", "browser"]);
    expect(byName["search-meaning"]?.noNoteData).toBeUndefined();
    expect(byName["search-meaning"]?.forAgents).toBe("ask");
    for (const n of [
      "meaning status",
      "meaning get",
      "meaning stop",
      "meaning offer",
      "meaning remove",
    ])
      expect(byName[n]?.noNoteData, n).toBe(true);
    expect(byName["meaning build"]?.clients).toEqual(["cli"]);
    expect(byName["meaning build"]?.local).toBe(true);
    const scoped = search.scoped;
    if (!scoped) throw new Error("search has a scoped form");
    await expect(
      Promise.resolve().then(() =>
        scoped({ scope: {} } as never, search.input.parse({ query: "oolong", meaning: true })),
      ),
    ).rejects.toBeInstanceOf(CommandError);
  });

  it("a grant taken back while the search runs: nothing is answered", async () => {
    setGrant(vaultId, "cli", true);
    const s = service();
    const inner = s.search.bind(s);
    s.search = async (tab, text, o) => {
      setGrant(vaultId, "cli", false);
      return inner(tab, text, o);
    };
    const cmd = COMMANDS.find((c) => c.name === "search-meaning");
    if (!cmd) throw new Error("no search-meaning");
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "cli", meaning: s });
    let told: unknown;
    try {
      const err = await runForClient(cmd, ctx, cmd.input.parse({ query: "oolong teapot" }), (o) => {
        told = o;
      }).catch((e) => e);
      expect(err).toBeInstanceOf(CommandError);
      expect((err as Error).message).toMatch(/changed while this ran/);
      expect(told).toBeUndefined();
    } finally {
      ctx.close();
    }
  });

  it("status says only totals, never a note's name", async () => {
    setGrant(vaultId, "cli", true);
    const out = await run("meaning status", {}, service({ reading: true, read: 2, total: 5 }));
    expect(out).toMatchObject({ model: "here", reading: true, read: 2, total: 5, counted: true });
    expect(JSON.stringify(out)).not.toMatch(/Tea|Diary|\.md/);
    // Without the grant, the counts (which cover private notes) are left out.
    setGrant(vaultId, "cli", false);
    const plain = await run("meaning status", {}, service({ reading: true, read: 2, total: 5 }));
    expect(plain).toMatchObject({ model: "here", read: 0, total: 0, pieces: 0, counted: false });
  });
});

describe("the offer of the file (section 3 and 4, step 8)", () => {
  it("the install asks once; a no keeps the offer away a week, on this computer; a yes is kept for the server", async () => {
    const was = process.env.POMPOM_HOME;
    const home = mkdtempSync(join(tmpdir(), "pompom-meaning-offer-"));
    process.env.POMPOM_HOME = home;
    try {
      // Never answered, the file not here: the install asks, in the file's real size.
      const first = await run("meaning offer", {});
      expect(first).toMatchObject({ ask: true, offer: true });
      expect(first.question).toMatch(
        /^Search by meaning: let Pompom understand what your notes mean, not just their words, in any language\. One-time download of a \d+ MB model file; it runs on this computer\. Download it\? \(suggested\)$/,
      );
      // No (at the install, or Not now): not asked again, and not offered for a week.
      expect(await run("meaning offer", { answer: "no" })).toMatchObject({
        ask: false,
        offer: false,
      });
      expect(await run("meaning status", {}, service({ model: "missing" }))).toMatchObject({
        offer: false,
      });
      // A week later the offer comes back, still never asked at the install.
      markDeclined(BGE_M3, home, new Date(Date.now() - OFFER_AGAIN_MS - 1000));
      expect(await run("meaning offer", {})).toMatchObject({ ask: false, offer: true });
      // A damaged file is offered whatever was said.
      markDeclined(BGE_M3, home);
      expect(await run("meaning status", {}, service({ model: "damaged" }))).toMatchObject({
        offer: true,
      });
      // Yes with no server: the yes is kept for the server's next start, the no let go, nothing
      // fetched here; neither asked nor offered while it is wanted.
      expect(await run("meaning offer", { answer: "yes" })).toMatchObject({
        ask: false,
        offer: false,
      });
      expect(isWanted(BGE_M3, home)).toBe(true);
      expect(declinedAt(BGE_M3, home)).toBeUndefined();
      // Yes with the server: Get it.
      let got = 0;
      const s = service({ model: "missing" });
      s.get = () => {
        got++;
      };
      await run("meaning offer", { answer: "yes" }, s);
      expect(got).toBe(1);
      // The file here: nothing offered.
      expect(await run("meaning status", {}, service())).toMatchObject({ offer: false });
    } finally {
      if (was === undefined) delete process.env.POMPOM_HOME;
      else process.env.POMPOM_HOME = was;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("a download that failed is offered again, for the retry; one still wanted is not (Codex finding 5)", async () => {
    const was = process.env.POMPOM_HOME;
    const home = mkdtempSync(join(tmpdir(), "pompom-meaning-offer-"));
    process.env.POMPOM_HOME = home;
    try {
      const failed = service({ model: "missing", wanted: true, failed: "The network dropped." });
      expect(await run("meaning status", {}, failed)).toMatchObject({ offer: true });
      expect(await run("meaning offer", {}, failed)).toMatchObject({ ask: false, offer: true });
      // Even after a no: it was asked for, and failed.
      markDeclined(BGE_M3, home);
      expect(await run("meaning status", {}, failed)).toMatchObject({ offer: true });
      // Wanted and not failed: coming, so not offered.
      expect(
        await run("meaning status", {}, service({ model: "missing", wanted: true })),
      ).toMatchObject({ offer: false });
    } finally {
      if (was === undefined) delete process.env.POMPOM_HOME;
      else process.env.POMPOM_HOME = was;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("a status without offer, from the server before an update's restart, still reads (Codex finding 7)", () => {
    const status = COMMANDS.find((c) => c.name === "meaning status");
    if (!status) throw new Error("no meaning status");
    const read = status.output.safeParse({ ...HERE, counted: true });
    expect(read.success).toBe(true);
    expect((read.data as { offer: boolean }).offer).toBe(false);
  });

  it("an unreadable no is still a no, never asked again at once", () => {
    const home = mkdtempSync(join(tmpdir(), "pompom-meaning-offer-"));
    try {
      mkdirSync(join(home, "models"), { recursive: true });
      writeFileSync(join(home, "models", `${BGE_M3.name}.declined`), "{not json");
      const at = declinedAt(BGE_M3, home);
      expect(at && Date.now() - at.getTime()).toBeLessThan(5000);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
