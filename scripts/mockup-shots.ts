// Pictures of an HTML mockup in design/mockups/source/, one per frame, into design/mockups/.
//
//   pnpm exec tsx scripts/mockup-shots.ts graph-column
// Each frame is a query string the mockup reads (theme, tab, panel), pictured at each width.
import { join } from "node:path";
import { chromium } from "playwright";

const ROOT = join(import.meta.dirname, "..");
const name = process.argv[2] ?? "graph-column";
const FRAMES: Record<
  string,
  { tag: string; query: string; widths: number[]; height?: number; full?: boolean }[]
> = {
  "graph-column": [
    { tag: "files", query: "tab=files&panel=1", widths: [1280, 1440] },
    { tag: "map", query: "tab=map&panel=1", widths: [1280, 1440] },
    { tag: "contents", query: "tab=contents&panel=1", widths: [1440] },
  ],
  "find-replace": [
    { tag: "replace", query: "state=replace", widths: [1280, 390] },
    { tag: "pattern", query: "state=pattern", widths: [1280, 390] },
    { tag: "done", query: "state=done", widths: [1280] },
  ],
  // docs/outside-files-plan.md: taller frames, the reversal card pictured whole.
  "outside-files": [
    { tag: "files", query: "frame=files", widths: [1280, 390], height: 820 },
    { tag: "reversal", query: "frame=reversal", widths: [1280, 390], height: 820, full: true },
    { tag: "editing", query: "frame=editing", widths: [1280, 390], height: 820 },
    { tag: "entry", query: "frame=entry", widths: [1280, 390], height: 820 },
    { tag: "states", query: "frame=states", widths: [1280, 390], height: 820, full: true },
    { tag: "findkept", query: "frame=findkept", widths: [1280, 390], height: 820, full: true },
    { tag: "vaults", query: "frame=vaults", widths: [1280, 390], height: 820, full: true },
  ],
  "trash-sheet": [
    { tag: "list", query: "state=list", widths: [1280, 390], height: 760 },
    { tag: "search", query: "state=search", widths: [1280], height: 760 },
    { tag: "empty", query: "state=empty", widths: [1280], height: 640 },
  ],
};
// The app's own faces (apps/web's @fontsource packages), so a mockup is pictured in Plex and
// Newsreader whether or not this computer has them installed.
const FONTS = join(ROOT, "apps/web/node_modules/@fontsource");
const face = (family: string, file: string, weight: number) =>
  `@font-face{font-family:"${family}";font-weight:${weight};src:url("file://${join(FONTS, file)}") format("woff2");}`;
const FACES = [
  face("IBM Plex Sans", "ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2", 400),
  face("IBM Plex Sans", "ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2", 500),
  face("IBM Plex Sans", "ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2", 600),
  face("IBM Plex Mono", "ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2", 400),
  face("IBM Plex Mono", "ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2", 500),
  face("Newsreader", "newsreader/files/newsreader-latin-400-normal.woff2", 400),
  face("Newsreader", "newsreader/files/newsreader-latin-600-normal.woff2", 600),
].join("\n");
const browser = await chromium.launch();
try {
  for (const theme of ["light", "dark"])
    for (const f of FRAMES[name] ?? [])
      for (const width of f.widths) {
        const page = await browser.newPage({
          viewport: { width, height: f.height ?? (width < 600 ? 640 : 520) },
        });
        await page.goto(
          `file://${join(ROOT, "design/mockups/source", `${name}.html`)}?theme=${theme}&${f.query}`,
        );
        await page.addStyleTag({ content: FACES });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(400);
        await page.screenshot({
          path: join(ROOT, "design/mockups", `${name}-${f.tag}-${theme}-${width}.png`),
          fullPage: f.full ?? false,
        });
        await page.close();
      }
} finally {
  await browser.close();
}
