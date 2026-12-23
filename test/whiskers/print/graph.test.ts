// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// The Graph printed as a person prints it, in Chromium (two bugs a friend found on Windows, 22
// November 2026): the names the user gave topics print whatever the private-notes switch, and the page
// prints no extra sheet holding only the font's licence (">Typeface"). Printed to a PDF, its pages
// counted against the sheets the page holds.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { COMMANDS } from "../../../packages/core/src/commands/all.ts";
import { Context } from "../../../packages/core/src/commands/context.ts";

let dir: string;
let vault: string;
let browser: Browser;
const NOW = Date.UTC(2026, 10, 22, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const note = (id: string, title: string, links: string[], tags: string[] = []) =>
  `---\nid: ${id}\n${tags.length ? `tags: [${tags.join(", ")}]\n` : ""}---\n\n# ${title}\n\n${links.map((l) => `[[${l}]]`).join(" ")}\n`;

async function screen(name: string, input: Record<string, unknown> = {}): Promise<any> {
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
  try {
    const c = COMMANDS.find((x) => x.name === name);
    if (!c) throw new Error(`no command ${name}`);
    return await c.run(ctx, c.input.parse(input));
  } finally {
    ctx.close();
  }
}

/** The page printed by Chromium, as Print does: its count of pages. */
async function pdfPages(html: string): Promise<number> {
  const page = await browser.newPage();
  try {
    await page.setContent(html);
    const pdf = (await page.pdf({ preferCSSPageSize: true })).toString("latin1");
    return (pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  } finally {
    await page.close();
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "whiskers-graph-print-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
  const brew = Array.from({ length: 6 }, (_, i) => `Brew ${i + 1}`);
  for (const [i, t] of brew.entries())
    put(
      `Coffee/${t}.md`,
      note(
        `b${i}`,
        t,
        brew.filter((x) => x !== t),
        ["coffee"],
      ),
    );
  const film = Array.from({ length: 6 }, (_, i) => `Film ${i + 1}`);
  for (const [i, t] of film.entries())
    put(
      `Cameras/${t}.md`,
      note(
        `f${i}`,
        t,
        film.filter((x) => x !== t),
        ["film"],
      ),
    );
  put("Private/Plan.md", note("p", "Plan", ["Film 1", "Film 2", "Film 3"], ["film"]));
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the Graph printed (a friend, 22 November 2026)", () => {
  test("the names the user gave topics print with private notes left off, the private note does not", async () => {
    const map = await screen("graph map");
    const holding = map.topics.find((t: any) => t.has_private && t.kind === "topic");
    const other = map.topics.find((t: any) => !t.has_private && t.kind === "topic");
    expect(holding && other).toBeTruthy();
    await screen("graph topic rename", { topic: holding.id, name: "Darkroom" });
    await screen("graph topic rename", { topic: other.id, name: "Morning cups" });
    const r = await screen("graph print", { list: true });
    expect(r.html).toContain("DARKROOM");
    expect(r.html).toContain("MORNING CUPS");
    expect(r.html).not.toContain(">Plan<");
  }, 60_000);

  test("no extra page: Chromium prints exactly the page's sheets", async () => {
    for (const list of [false, true]) {
      const r = await screen("graph print", { list });
      const sheets = (r.html.match(/class="(sheet|list)"/g) ?? []).length;
      expect(sheets).toBeGreaterThan(0);
      expect(await pdfPages(r.html)).toBe(sheets);
    }
  }, 60_000);
});
