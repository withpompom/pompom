// The note's text at 18px / 1.65, Chinese in it in Songti (30 November 2026) with each system's
// own sans after it, as the interface's Chinese (25 November 2026, through Desk;
// docs/decisions.md): the stack names the system's font before the bundled Pompom CJK, which only a
// machine with no Chinese font of its own loads; Chinese in *emphasis* is upright with dots,
// English beside it italic, no dots.
import { execFileSync } from "node:child_process";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** The Chinese fonts the stack names before Pompom CJK (styles.css, --zh). */
const OWN = [
  "PingFang SC",
  "Microsoft YaHei",
  "Noto Sans CJK SC",
  "Source Han Sans SC",
  "Noto Sans SC",
  "WenQuanYi Micro Hei",
  "WenQuanYi Zen Hei",
];

/** Whether this machine has one of them (Linux: fontconfig's answer, by name, Claude review). */
function hasOwnChinese(): boolean {
  if (process.platform !== "linux") return true;
  try {
    const all = execFileSync("fc-list", [":", "family"], { encoding: "utf8" });
    return OWN.some((f) => all.split(/[\n,]/).some((x) => x.trim() === f));
  } catch {
    return false;
  }
}

const NOTE = [
  "# 中文笔记",
  "",
  "前面的话 *重要的事情，and English 再说一次* 后面的话。",
  "",
  "代码 *看 `代码中文` 这里* 完。",
  "",
  "| 列 | 说明 |",
  "| - | - |",
  "| *表格里的强调* | plain |",
  "",
  "最后一段。",
  "",
].join("\n");

/** How the page draws an element's text: its style, emphasis marks, size and family. */
const look = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const s = getComputedStyle(el) as CSSStyleDeclaration & { webkitTextEmphasisStyle?: string };
    return {
      text: el.textContent,
      style: s.fontStyle,
      marks: s.textEmphasisStyle || s.webkitTextEmphasisStyle || "",
      size: s.fontSize,
      lineHeight: s.lineHeight,
      family: s.fontFamily,
    };
  }, selector);

describe("Chinese in Songti in a note, the system's sans after it, with emphasis dots", () => {
  test("the stack, the size, and the bundled font only where nothing else draws Chinese", async () => {
    const { page, problems } = await watchedPage(h);
    const fetched: string[] = [];
    page.on("request", (r) => {
      if (/pompom-cjk-\d+.*\.woff2/.test(r.url())) fetched.push(r.url());
    });
    await openNote(h, page, "中文笔记.md", NOTE);
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const body = await look(page, ".live-editor .cm-content");
    expect(body?.size).toBe("18px");
    expect(Number.parseFloat(body?.lineHeight ?? "0")).toBeCloseTo(18 * 1.65, 1);
    // Each system's own font first, then the bundled one, before any generic family.
    const family = (body?.family ?? "").replace(/"/g, "");
    const at = (name: string) => family.indexOf(name);
    for (const name of OWN) {
      expect(at(name), name).toBeGreaterThan(at("Newsreader"));
      expect(at("Pompom CJK"), name).toBeGreaterThan(at(name));
    }
    // In a note, Songti first among the Chinese fonts, the system's sans after it (30 November
    // 2026: Songti kept, its bold Songti SC Black), so a machine with no Chinese serif still has one.
    expect(at("Pompom Song")).toBeGreaterThan(at("Newsreader"));
    expect(at("Songti SC")).toBeGreaterThan(at("Pompom Song"));
    for (const name of OWN) expect(at(name), name).toBeGreaterThan(at("Songti SC"));
    // Linux's serif before any sans, and Georgia before the sans so Greek and Cyrillic stay serif.
    expect(at("Noto Serif CJK SC")).toBeLessThan(at("PingFang SC"));
    expect(at("Georgia")).toBeLessThan(at("PingFang SC"));
    // A Mac and Windows always have their own; Linux only when fontconfig names one.
    if (hasOwnChinese()) expect(fetched).toEqual([]);
    else expect(fetched.length).toBeGreaterThan(0);
    expect(problems).toEqual([]);
    await page.close();
  }, 60_000);

  test("Chinese in emphasis is upright with dots, English in it italic with none, in the editor and a drawn table", async () => {
    const { page, problems } = await watchedPage(h);
    await openNote(h, page, "强调.md", NOTE);
    // Away from the emphasis, so its marks are hidden and it is drawn at rest.
    await page.evaluate(() => {
      const v = (
        document.querySelector(".live-editor") as unknown as {
          liveView: { dispatch(t: unknown): void; state: { doc: { length: number } } };
        }
      ).liveView;
      v.dispatch({ selection: { anchor: v.state.doc.length } });
    });
    await settled(page);
    const runs = await page.$$eval(".live-editor .cm-content .cm-lp-zh-em", (els) =>
      els.map((e) => e.textContent),
    );
    // Chinese in code inside the emphasis is code's, as in the render.
    expect(runs).toEqual(["重要的事情，", "再说一次", "看", "这里"]);
    const zh = await look(page, ".live-editor .cm-content .cm-lp-zh-em");
    expect(zh?.style).toBe("normal");
    expect(zh?.marks).toMatch(/^(filled dot|dot|•)$/);
    // The English between them: italic, no marks.
    const latin = await page.evaluate(() => {
      const em = document.querySelector(".live-editor .cm-content .cm-lp-em");
      if (!em) return null;
      const walker = document.createTreeWalker(em, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!/English/.test(n.textContent ?? "")) continue;
        const s = getComputedStyle(n.parentElement as Element) as CSSStyleDeclaration & {
          webkitTextEmphasisStyle?: string;
        };
        return { style: s.fontStyle, marks: s.textEmphasisStyle || s.webkitTextEmphasisStyle };
      }
      return null;
    });
    // The dots sit in the line's own room: a line with them is no taller than one without.
    const heights = await page.evaluate(() => {
      const lines = [...document.querySelectorAll(".live-editor .cm-content .cm-line")];
      const h = (l: Element | undefined) => (l ? l.getBoundingClientRect().height : 0);
      return {
        dotted: h(lines.find((l) => l.querySelector(".cm-lp-zh-em"))),
        plain: h(lines.find((l) => l.textContent === "最后一段。")),
      };
    });
    expect(heights.plain).toBeGreaterThan(0);
    expect(heights.dotted).toBeCloseTo(heights.plain, 0);
    expect(latin?.style).toBe("italic");
    expect(latin?.marks).toBe("none");
    // The table is drawn from the note's render: the same there.
    const cell = await look(page, ".live-editor .cm-lp-drawn .zh-em");
    expect(cell?.text).toBe("表格里的强调");
    expect(cell?.style).toBe("normal");
    expect(cell?.marks).toMatch(/^(filled dot|dot|•)$/);
    expect(problems).toEqual([]);
    await page.close();
  }, 60_000);
  test("Chinese at the English 18 px, in plain text and in bold (30 November 2026: Songti kept, as in the pictures chosen from; 26 November's 17 px was for the system sans)", async () => {
    const { page, problems } = await watchedPage(h);
    await openNote(
      h,
      page,
      "字号.md",
      "# 字号\n\n最后一段 English words 中文。\n\n前面 **加粗的字** 后面。\n",
    );
    await page.evaluate(() => document.fonts.ready);
    // Away from the bold, so its marks are hidden and it is drawn at rest.
    await page.evaluate(() => {
      const v = (
        document.querySelector(".live-editor") as unknown as {
          liveView: { dispatch(t: unknown): void; state: { doc: { length: number } } };
        }
      ).liveView;
      v.dispatch({ selection: { anchor: v.state.doc.length } });
    });
    await settled(page);
    // The width the page draws a run of text in, found in the editor's lines.
    const width = (text: string) =>
      page.evaluate((text) => {
        const walker = document.createTreeWalker(
          document.querySelector(".live-editor .cm-content") as Element,
          NodeFilter.SHOW_TEXT,
        );
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = (n.textContent ?? "").indexOf(text);
          if (at < 0) continue;
          const r = document.createRange();
          r.setStart(n, at);
          r.setEnd(n, at + text.length);
          return r.getBoundingClientRect().width;
        }
        return -1;
      }, text);
    // A Chinese character is one em wide: four of them 72 px at 18 px (68 at the old 17 px, which
    // this range leaves out).
    for (const text of ["最后一段", "加粗的字"]) {
      const w = await width(text);
      expect(w, text).toBeGreaterThan(70.5);
      expect(w, text).toBeLessThan(73.5);
    }
    // The English keeps its 18 px: as wide as the same words set at 18 px in Newsreader.
    const english = await width("English words");
    const at18 = await page.evaluate(() => {
      const c = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
      c.font = '400 18px "Newsreader"';
      return c.measureText("English words").width;
    });
    expect(english).toBeCloseTo(at18, 0);
    // The line keeps its height: 18 px at 1.65.
    const line = await look(page, ".live-editor .cm-content");
    expect(line?.size).toBe("18px");
    expect(problems).toEqual([]);
    await page.close();
  }, 60_000);
});
