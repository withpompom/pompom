// The editor never scrolls sideways at phone width; a wide thing scrolls in its own box (the whole
// kind of a bug found 30 November 2026: an embedded note's display maths, drawn among words in a list
// item, widened the whole editor at 390 px and cut its words off; Desk asked for the kind). Every
// wide kind at 390 px: display maths at the top level, in a quote, a callout, a list item and a
// table; a wide table; a long address and a long run of Chinese with no spaces; a wide picture; a
// Mermaid diagram; long inline maths; a long line of code; an embedded note among words; a long word
// in a heading; then every note of the sample vault and the untidy notes of a messy vault. For each:
// the editor's content is no wider than its scroller, the scroller does not scroll sideways, the
// page does not, and the words stay inside the card. Rules 13, 14 and 17.
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { generateMessyVault } from "../../../packages/testkit/src/messy.ts";
import { type Harness, openNote, settled, startHarness } from "../shared/harness.ts";

const LONG_SUM = Array.from({ length: 40 }, (_, i) => `x_{${i}}^{2}`).join(" + ");
const URL = `https://example.com/${"a-very-long-path-segment-".repeat(12)}end`;
const CHINESE = "世界模型的注意力机制让每个词都能看到其他所有的词".repeat(8);

const CASES: Array<[string, string]> = [
  ["display maths", `Before.\n\n$$\n${LONG_SUM}\n$$\n\nAfter.\n`],
  ["display maths in a quote", `> $$\n> ${LONG_SUM}\n> $$\n\nAfter.\n`],
  ["display maths in a callout", `> [!note] Sum\n> $$\n> ${LONG_SUM}\n> $$\n\nAfter.\n`],
  ["display maths in a list item", `- A sum:\n\n  $$\n  ${LONG_SUM}\n  $$\n\nAfter.\n`],
  [
    "display maths in a table",
    `| Name | Formula |\n| --- | --- |\n| Sum | $${LONG_SUM}$ |\n\nAfter.\n`,
  ],
  [
    "a wide table",
    `| ${Array.from({ length: 12 }, (_, i) => `Column ${i + 1}`).join(" | ")} |\n| ${Array.from({ length: 12 }, () => "---").join(" | ")} |\n| ${Array.from({ length: 12 }, (_, i) => `value ${i}`).join(" | ")} |\n\nAfter.\n`,
  ],
  ["a long address", `See ${URL} for more.\n\nAnd <${URL}>.\n`],
  ["a long run of Chinese", `${CHINESE}\n\n- ${CHINESE}\n`],
  ["a wide picture", "![[Wide.png]]\n\n- ![[Wide.png]]\n\nAfter.\n"],
  [
    "a Mermaid diagram",
    `\`\`\`mermaid\nflowchart LR\n${Array.from({ length: 14 }, (_, i) => `  N${i}[Step number ${i}] --> N${i + 1}[Step number ${i + 1}]`).join("\n")}\n\`\`\`\n\nAfter.\n`,
  ],
  ["long inline maths", `Words then $${LONG_SUM}$ and more words.\n`],
  [
    "a long line of code",
    `\`\`\`js\nconst a = [${"1, ".repeat(80)}1];\n\`\`\`\n\n- \`\`\`js\n  const b = "${"x".repeat(200)}";\n  \`\`\`\n`,
  ],
  ["an embedded note among words", "Words before ![[Attention]] and after.\n\n- ![[Attention]]\n"],
  ["a long word in a heading", `# ${"Supercalifragilistic".repeat(6)}\n\nAfter.\n`],
];

/** What widens the editor: its content against its scroller, the page, and the widest culprit. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".live-editor .cm-scroller");
    const content = document.querySelector<HTMLElement>(".live-editor .cm-content");
    const card = document.querySelector<HTMLElement>(".note-card") ?? scroller;
    if (!scroller || !content || !card) return { problems: ["no editor"] };
    const problems: string[] = [];
    const s = scroller.getBoundingClientRect();
    const c = content.getBoundingClientRect();
    if (c.width > scroller.clientWidth + 1)
      problems.push(
        `the editor's content is ${Math.round(c.width - scroller.clientWidth)} px wider than the editor`,
      );
    if (scroller.scrollWidth > scroller.clientWidth + 1)
      problems.push(
        `the editor scrolls sideways by ${scroller.scrollWidth - scroller.clientWidth} px`,
      );
    const doc = document.scrollingElement;
    if (doc && doc.scrollWidth > doc.clientWidth + 1)
      problems.push(`the page scrolls sideways by ${doc.scrollWidth - doc.clientWidth} px`);
    // The culprit: an element past the editor's right edge that no box of its own scrolls or clips.
    const right = Math.min(s.right, card.getBoundingClientRect().right);
    const owned = (e: Element) => {
      for (let a: Element | null = e; a && a !== content; a = a.parentElement) {
        const o = getComputedStyle(a).overflowX;
        if (o !== "visible" && a !== e) return true;
      }
      return false;
    };
    const past = [...content.querySelectorAll("*")]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        // A line's last space hangs past the edge by design (pre-wrap, as Reading's lines break),
        // so an inline piece of words may reach a space's width past it; nothing else may.
        const slack = getComputedStyle(e).display === "inline" ? 8 : 1;
        return r.width > 0 && r.right > right + slack && !owned(e) && !e.closest(".katex-mathml");
      })
      .slice(0, 3)
      .map(
        (e) =>
          `${e.tagName.toLowerCase()}.${String(e.className).split(" ")[0]} ${Math.round(e.getBoundingClientRect().right - right)} px past`,
      );
    if (past.length) problems.push(`past the editor's edge: ${past.join("; ")}`);
    return { problems };
  });

let h: Harness;
let messyDir = "";
beforeAll(async () => {
  messyDir = mkdtempSync(join(tmpdir(), "pompom-sideways-messy-"));
  const messy = generateMessyVault({ out: join(messyDir, "vault"), scale: 0.02 });
  const untidy: Record<string, string> = {};
  for (const folder of ["Untidy", "Names", "Emoji"])
    for (const name of readdirSync(join(messy.out, folder)))
      untidy[`Messy ${folder}/${name}`] = readFileSync(join(messy.out, folder, name), "utf8");
  h = await startHarness({ notes: untidy });
}, 180_000);
afterAll(async () => {
  await h?.close();
  if (messyDir) rmSync(messyDir, { recursive: true, force: true });
});

const notesOf = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const full = join(dir, n);
    if (n.startsWith(".") || lstatSync(full).isSymbolicLink()) return [];
    if (lstatSync(full).isDirectory()) return notesOf(full);
    return n.endsWith(".md") ? [full] : [];
  });

async function phone(): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await h.browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    try {
      localStorage.setItem("pompom.left.open", "0");
    } catch {
      // No storage.
    }
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`error: ${e.message}`));
  await page.goto(h.server.signInUrl());
  await page.waitForFunction(() => "pompomSettled" in window, null, { timeout: 60_000 });
  await settled(page, 30_000);
  return { context, page, errors };
}

describe("at 390 px the editor never scrolls sideways; a wide thing scrolls in its own box (30 November 2026)", () => {
  test("every wide kind", async () => {
    const { context, page, errors } = await phone();
    try {
      const failures: string[] = [];
      let n = 0;
      for (const [name, text] of CASES) {
        await openNote(h, page, `Sideways ${++n}.md`, text);
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(300);
        await settled(page);
        for (const p of (await measure(page)).problems) failures.push(`${name}: ${p}`);
      }
      expect(failures).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 240_000);

  test("every note of the sample vault and a messy vault's untidy notes", async () => {
    const { context, page, errors } = await phone();
    try {
      const failures: string[] = [];
      // A note's path has "/" everywhere; relative() gives "\\" on Windows, where no such note opens.
      const paths = notesOf(h.vault).map((p) => relative(h.vault, p).split(sep).join("/"));
      for (const path of paths.filter((p) => !/(?:^|\/)Sideways \d+\.md$/.test(p))) {
        await page.evaluate((p) => {
          location.hash = `#/note/${p.split("/").map(encodeURIComponent).join("/")}`;
        }, path);
        // As long as the page's own load: on a busy runner a note can take over 10 s to open, which is not a sideways scroll.
        await page.waitForFunction(
          (p) => document.body.dataset.noteShown?.normalize("NFC") === p.normalize("NFC"),
          path,
          { timeout: 60_000 },
        );
        await page.locator(".live-editor .cm-content").first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(400);
        await settled(page);
        for (const p of (await measure(page)).problems) failures.push(`${path}: ${p}`);
      }
      expect(failures).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 600_000);
});
