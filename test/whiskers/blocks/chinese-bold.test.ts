// Bold Chinese reads as bold (30 November 2026, through Desk, from side-by-side pictures:
// "C, Songti Black for all bold"). Songti SC's own Bold is a light bold that read as regular beside
// Newsreader's SemiBold; every bold and heading in the note's serif now draws its Chinese in
// Songti SC Black, the words around it in Songti SC Regular, the English in Newsreader. The whole
// kind, each specimen asserted on its own: bold in a line, in a list item and in a quote; Headings
// 1 to 4; the plain words beside each; the bold English beside them stays Newsreader; Traditional
// characters, which Songti SC Black lacks, in Songti SC's real Bold, never Regular; a drawn table,
// set in the interface's sans, keeps PingFang SC Semibold. The face drawn is
// the system's own report (Chromium's), not a guess from CSS. On the Mac only, where Songti ships;
// elsewhere the faces are printed for the record.
import type { CDPSession, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const NOTE = [
  "# 一级标题 Heading",
  "",
  "## 二级标题 Heading",
  "",
  "### 三级标题 Heading",
  "",
  "#### 四级标题 Heading",
  "",
  "正文里有**加粗的中文**，也有 **bold English**，还有普通文字。",
  "",
  "普通的一行字，没有粗体。",
  "",
  "- 列表里的**重点**和普通字",
  "",
  "> 引用里的**粗体**和普通字",
  "",
  "繁體裡的**漢龍與鳳**和普通字",
  "",
  "混合的**中華民國**和普通字",
  "",
  "| 模块 | 状态 |",
  "| --- | --- |",
  "| **索引** | 完成 |",
  "",
].join("\n");

/** Each line marked by the words that start it (each found once), so a specimen is found on its own. */
const SPECIMENS = {
  h1: "一级标题",
  h2: "二级标题",
  h3: "三级标题",
  h4: "四级标题",
  line: "正文里有",
  plain: "普通的一行",
  list: "列表里的",
  quote: "引用里的",
  trad: "繁體裡的",
  mixed: "混合的",
} as const;
type Spec = keyof typeof SPECIMENS;

/** Each face the system drew for the text inside the elements a selector finds (the browser's own
 * report, descendants included): PostScript name -> glyphs. Latin faces left out unless asked for. */
async function faces(
  cdp: CDPSession,
  selector: string,
  latin = false,
): Promise<Record<string, number>> {
  // The editor may draw a line afresh at any moment, and the mark goes with the old one (13 of about
  // 450 runs on the three systems, found 12 December 2026): marked again before each look, and
  // looked for again when a redraw came between.
  for (let tries = 1; ; tries++) {
    try {
      if (tries > 1) await mark(cdp);
      return await facesNow(cdp, selector, latin);
    } catch (error) {
      // Said on a pass too: a line drawn afresh with nothing typed is worth knowing about.
      const reason = await why(cdp, selector);
      console.log(`chinese-bold: look ${tries} at ${selector}: ${reason}`);
      if (tries === 10) throw new Error(`${reason}: ${selector}`, { cause: error });
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

/** Why a selector finds nothing: its line lost the test's mark (drawn afresh), or has no bold in it. */
async function why(cdp: CDPSession, selector: string): Promise<string> {
  const line = selector.split(" .cm-lp-strong")[0] as string;
  const { result } = await cdp.send("Runtime.evaluate", {
    expression: `(() => {
      if (document.querySelector(${JSON.stringify(selector)})) return "there";
      return document.querySelector(${JSON.stringify(line)}) ? "the bold is missing" : "the line was drawn afresh";
    })()`,
    returnByValue: true,
  });
  return String(result.value);
}

/** Marks each specimen's line as it is drawn now; the specimens found. */
async function mark(cdp: CDPSession): Promise<string[]> {
  const { result } = await cdp.send("Runtime.evaluate", {
    expression: `(() => {
      const out = [];
      for (const line of document.querySelectorAll(".live-editor .cm-line"))
        for (const [k, start] of Object.entries(${JSON.stringify(SPECIMENS)}))
          if ((line.textContent ?? "").includes(start)) {
            line.dataset.spec = k;
            out.push(k);
          }
      return out;
    })()`,
    returnByValue: true,
  });
  return (result.value ?? []) as string[];
}

async function facesNow(
  cdp: CDPSession,
  selector: string,
  latin: boolean,
): Promise<Record<string, number>> {
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector });
  expect(nodeIds.length, `found: ${selector}`).toBeGreaterThan(0);
  const out: Record<string, number> = {};
  for (const id of nodeIds) {
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId: id });
    for (const f of fonts) {
      const name = (f as { postScriptName?: string }).postScriptName || f.familyName;
      if (!latin && /Newsreader|Plex/i.test(name)) continue;
      out[name] = (out[name] ?? 0) + f.glyphCount;
    }
  }
  return out;
}

const only = (found: Record<string, number>) => Object.keys(found).sort();
/** A line's glyphs less its bold's: the faces of the plain words beside the bold. */
const minus = (line: Record<string, number>, bold: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(line)
      .map(([k, n]) => [k, n - (bold[k] ?? 0)] as const)
      .filter(([, n]) => n > 0),
  );
const BLACK = "STSongti-SC-Black";
const BOLD = "STSongti-SC-Bold";
const REGULAR = "STSongti-SC-Regular";

describe("bold Chinese reads as bold", () => {
  test("each bold and heading draws Songti SC Black; the words beside it Regular", async () => {
    const w = await watchedPage(h);
    const page: Page = w.page;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${h.server.url}/#/`);
    await openNote(h, page, "粗体检查.md", NOTE);
    await page.mouse.move(5, 890);
    await settled(page);
    await page.evaluate(() => document.fonts.ready);
    const cdp = await page.context().newCDPSession(page);
    await expect
      .poll(async () => (await mark(cdp)).sort(), { message: "every specimen line found" })
      .toEqual(Object.keys(SPECIMENS).sort());
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const at = (k: Spec) => `.live-editor .cm-line[data-spec="${k}"]`;
    const drawn = {
      h1: await faces(cdp, at("h1")),
      h2: await faces(cdp, at("h2")),
      h3: await faces(cdp, at("h3")),
      h4: await faces(cdp, at("h4")),
      lineBold: await faces(cdp, `${at("line")} .cm-lp-strong`),
      lineWords: minus(
        await faces(cdp, at("line")),
        await faces(cdp, `${at("line")} .cm-lp-strong`),
      ),
      lineEnglish: await faces(cdp, `${at("line")} .cm-lp-strong`, true),
      plain: await faces(cdp, at("plain")),
      listBold: await faces(cdp, `${at("list")} .cm-lp-strong`),
      listWords: minus(
        await faces(cdp, at("list")),
        await faces(cdp, `${at("list")} .cm-lp-strong`),
      ),
      quoteBold: await faces(cdp, `${at("quote")} .cm-lp-strong`),
      quoteWords: minus(
        await faces(cdp, at("quote")),
        await faces(cdp, `${at("quote")} .cm-lp-strong`),
      ),
      tradBold: await faces(cdp, `${at("trad")} .cm-lp-strong`),
      tradWords: minus(
        await faces(cdp, at("trad")),
        await faces(cdp, `${at("trad")} .cm-lp-strong`),
      ),
      mixedBold: await faces(cdp, `${at("mixed")} .cm-lp-strong`),
      tableBold: await faces(cdp, ".live-editor .cm-lp-drawn strong"),
    };
    console.log(`Chinese faces drawn (${process.platform}): ${JSON.stringify(drawn)}`);
    if (process.platform === "darwin") {
      for (const k of ["h1", "h2", "h3", "h4", "lineBold", "listBold", "quoteBold"] as const)
        expect(only(drawn[k]), k).toEqual([BLACK]);
      for (const k of ["lineWords", "plain", "listWords", "quoteWords", "tradWords"] as const)
        expect(only(drawn[k]), k).toEqual([REGULAR]);
      // The bold English beside the Chinese stays Newsreader, not the Chinese face.
      expect(only(drawn.lineEnglish).join(" "), "lineEnglish").toMatch(
        /Newsreader\S*(SemiBold|Bold)/,
      );
      // Songti SC Black has no Traditional characters: 漢 龍 與 鳳 fall to the next family, Songti
      // SC, in its real Bold, never in Regular made bold.
      expect(only(drawn.tradBold), "tradBold").toEqual([BOLD]);
      // A word of characters in and out of GB 2312 mixes the two: 中 民 in Black, 華 國 in Bold.
      expect(drawn.mixedBold, "mixedBold").toEqual({ [BLACK]: 2, [BOLD]: 2 });
      // A drawn table is set in the interface's sans, as designed: its bold stays PingFang SC
      // Semibold, a clear bold already.
      expect(only(drawn.tableBold), "tableBold").toEqual(["PingFangSC-Semibold"]);
    }
    expect(w.problems).toEqual([]);
    await page.close();
  }, 60_000);
});
