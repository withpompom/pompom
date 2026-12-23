// Echoes' look reads who made each note from its property block alone, never by parsing the whole
// note (28 November 2026: "why is first time Pompom note open so slow?": Today's card asked
// `file list`, whose skip list for meaning's finder parsed every note in the vault, 5 s on the development Mac, and the note opened next waited behind it).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const parsed: string[] = [];
vi.mock("../markdown/parse.ts", async (original) => {
  const real = await original<typeof import("../markdown/parse.ts")>();
  return {
    ...real,
    parseNote: (path: string, source: string) => {
      parsed.push(path);
      return real.parseNote(path, source);
    },
  };
});

const { COMMANDS } = await import("../commands/all.ts");
const { Context } = await import("../commands/context.ts");
const { filingStore } = await import("../commands/filing-commands.ts");
const { readPolicy } = await import("../privacy/classify.ts");
const { planFiling } = await import("./plan.ts");
type FilingMeaning = import("./plan.ts").FilingMeaning;

let dir: string;
let vault: string;
let ctx: InstanceType<typeof Context>;
const NOW = Date.UTC(2026, 9, 16, 12, 0);
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-filing-speed-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => {
  ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

it("meaning's skip list reads each note's property block, never parses the vault's notes whole", async () => {
  const LONG =
    "Spent the afternoon working out why the left finger keeps sliding off the glass jar even with more pressure; the surface may just be too smooth for the silicone we cast.";
  for (let i = 0; i < 40; i++)
    put(
      `Topic ${i}.md`,
      `---\nid: t${i}\n---\n\n# Topic ${i}\n\n${"Some words of a note. ".repeat(50)}\n`,
    );
  // An agent's note never takes a filing: its property block says so, and the skip list holds it.
  put("By Claude.md", "---\ncreated_by: Claude\n---\n\nWritten by an agent.\n");
  put("Daily/2026-10-16.md", `${LONG}\n`);
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  const command = COMMANDS.find((c) => c.name === "file plan");
  if (!command) throw new Error("no file plan");
  await command.run(ctx, command.input.parse({})); // indexes the vault
  const seen: string[][] = [];
  const meaning: FilingMeaning = {
    candidates: (_text, skip) => {
      seen.push([...skip]);
      return [{ path: "Topic 1.md", score: 0.7, line: 1 }];
    },
    on: (lang) => lang === "en",
    cut: (lang) => (lang === "en" ? { version: "t", cutoff: 0.5, margin: 0.05 } : undefined),
    complete: () => true,
  };
  parsed.length = 0;
  planFiling(
    {
      index: ctx.index(),
      writer: ctx.writer(),
      policy: readPolicy(ctx.vault()),
      store: filingStore(ctx),
      meaning,
    },
    { today: "2026-10-16", now: NOW, lookBack: 7 },
  );
  expect(seen[0]).toContain("By Claude.md");
  expect(seen[0]).not.toContain("Topic 2.md");
  // Only the day is parsed whole (and at most the one note offered, for its evidence).
  const topics = parsed.filter((p) => p.startsWith("Topic ") && p !== "Topic 1.md");
  expect(topics).toEqual([]);
});
