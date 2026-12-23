/**
 * The hard-sites harness, its automated half (docs/clip-bookmark-plan.md, section 8): Chromium,
 * Firefox and WebKit against the fixture pages, each outcome written down before the run.
 *
 *   pnpm exec tsx --conditions source test/clip-harness/run.ts [results.md] [engine,...]
 *
 * Not part of `pnpm test`: it is the go or no-go's evidence, rerun against the real window once built.
 */
import { writeFileSync } from "node:fs";
import {
  type Browser,
  type BrowserContext,
  chromium,
  firefox,
  type Page,
  webkit,
} from "playwright";
import { bookmarkBytes } from "./bookmark.ts";
import { MARKER } from "./fixtures.ts";
import { type Harness, INSTALLATION, type Received, startHarness } from "./server.ts";

const PICK = "Selected words in English, 中文的选中文字, and mixed 混合 text.";
const MB = 1024 * 1024;

interface Outcome {
  actual: string;
  pass: boolean;
}
interface Case {
  name: string;
  expected: string;
  run(t: Tools): Promise<Outcome>;
}
interface ClipState {
  state: string;
  log: string[];
  reloaded: boolean;
  firstStatus?: boolean;
  closedByHash?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Tools {
  contexts: BrowserContext[] = [];
  start: number;
  constructor(
    readonly browser: Browser,
    readonly h: Harness,
  ) {
    this.start = h.received.length;
  }
  async context(signedIn = true): Promise<BrowserContext> {
    const ctx = await this.browser.newContext();
    this.contexts.push(ctx);
    if (signedIn) {
      const p = await ctx.newPage();
      await p.goto(`${this.h.pompom}/login`);
      await p.close();
    }
    return ctx;
  }
  /** New clips since the case began. */
  get clips(): Received[] {
    return this.h.received.slice(this.start);
  }
  async open(ctx: BrowserContext, path: string, origin = this.h.site): Promise<Page> {
    const page = await ctx.newPage();
    await page.goto(`${origin}/fx/${path}`, { waitUntil: "load" });
    return page;
  }
  /** Focus the button (in a frame if asked), select `select` if given, and press Enter: a real activation. */
  async press(
    page: Page,
    opts: { frame?: RegExp; select?: { frame?: RegExp; css: string } } = {},
  ): Promise<void> {
    const frame = opts.frame
      ? page.frames().find((f) => opts.frame?.test(f.url()))
      : page.mainFrame();
    if (!frame) throw new Error("no frame");
    await frame.evaluate(() => document.getElementById("clip")?.focus());
    if (opts.select) {
      const sf = opts.select.frame
        ? page.frames().find((f) => opts.select?.frame?.test(f.url()))
        : frame;
      if (!sf) throw new Error("no selection frame");
      await sf.evaluate((css) => {
        const r = document.createRange();
        const el = document.querySelector(css);
        if (!el) throw new Error(`no ${css}`);
        r.selectNodeContents(el);
        const s = getSelection();
        s?.removeAllRanges();
        s?.addRange(r);
      }, opts.select.css);
    }
    await page.keyboard.press("Enter");
  }
  async popup(
    ctx: BrowserContext,
    action: () => Promise<void>,
    timeout = 5000,
  ): Promise<Page | null> {
    const waiting = ctx.waitForEvent("page", { timeout }).catch(() => null);
    await action();
    const p = await waiting;
    // A window that cannot load (Pompom not running) may never fire load in Firefox: wait briefly.
    if (p) await p.waitForLoadState("load", { timeout: 3000 }).catch(() => {});
    return p;
  }
  async state(p: Page | null): Promise<ClipState | null> {
    if (!p || p.isClosed()) return null;
    return (await p
      .evaluate(() => (window as unknown as { __clip?: ClipState }).__clip ?? null)
      .catch(() => null)) as ClipState | null;
  }
  async until(check: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return true;
      await sleep(250);
    }
    return check();
  }
  async waitClips(n: number, ms = 30000): Promise<boolean> {
    return this.until(() => this.clips.length >= n, ms);
  }
  async windowSays(p: Page | null, words: string, ms: number): Promise<boolean> {
    return this.until(
      async () => ((await this.state(p))?.log ?? []).some((l) => l.includes(words)),
      ms,
    );
  }
  async note(page: Page, words: string, ms: number): Promise<boolean> {
    return this.until(async () => {
      const texts = await page
        .locator("[data-pompom-note] div")
        .allTextContents()
        .catch(() => [] as string[]);
      return texts.some((t) => t.includes(words));
    }, ms);
  }
  describe(c: Received): string {
    return `url ${c.url.replace(this.h.site, "SITE")}, ${c.part ? "part page" : `${(c.htmlBytes / MB).toFixed(2)} MB`}, article ${c.article.ok ? `${c.article.chars} chars, marker ${c.article.marker}` : `not read (${c.article.message})`}, selection ${JSON.stringify(c.selection.slice(0, 30))}`;
  }
  async close(): Promise<void> {
    for (const c of this.contexts) await c.close().catch(() => {});
  }
}

function clipped(t: Tools, expect: (c: Received) => boolean): Outcome {
  const cs = t.clips;
  if (cs.length !== 1) return { actual: `${cs.length} clips staged`, pass: false };
  return { actual: t.describe(cs[0] as Received), pass: expect(cs[0] as Received) };
}

/** One click on a fixture, signed in; waits for one clip. */
async function one(t: Tools, path: string, opts: Parameters<Tools["press"]>[1] = {}, ms = 30000) {
  const ctx = await t.context();
  const page = await t.open(ctx, path);
  const popup = await t.popup(ctx, () => t.press(page, opts));
  await t.waitClips(1, ms);
  await sleep(300);
  return { ctx, page, popup };
}

const COOP_WORDS = "This site does not let Pompom receive the page";

const CASES: Case[] = [
  {
    name: "plain article",
    expected: "kept whole: one clip, article read with the marker, not a part page",
    async run(t) {
      await one(t, "plain");
      return clipped(t, (c) => !c.part && c.article.marker && c.url === `${t.h.site}/fx/plain`);
    },
  },
  {
    name: "signed in on the first load (SameSite=Strict)",
    expected:
      "the window's first /api/status answers signed in, no reload; a reload once is the fallback if not",
    async run(t) {
      const { popup } = await one(t, "plain");
      const s = await t.state(popup);
      const first = t.h.statusCalls.at(-1);
      const ok = s ? !s.reloaded : false;
      return {
        actual: s
          ? `reloaded ${s.reloaded}; clip staged ${t.clips.length === 1}; last status call cookie ${first?.cookie}`
          : `window closed; clip staged ${t.clips.length === 1}`,
        pass: t.clips.length === 1 && (ok || s === null),
      };
    },
  },
  {
    name: "Cross-Origin-Opener-Policy: same-origin",
    expected:
      "nothing staged; the window says at once that the site does not let Pompom receive the page",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "coop");
      const popup = await t.popup(ctx, () => t.press(page));
      const says = await t.windowSays(popup, COOP_WORDS, 5000);
      const pageNote = await t.note(page, "Pompom has not answered yet", 10000);
      return {
        actual: `window says it ${says}; page's 8-second note ${pageNote}; ${t.clips.length} clips`,
        pass: says && t.clips.length === 0,
      };
    },
  },
  {
    name: "single-page app (pushState after load)",
    expected: "kept whole with the address and title the page shows now (route two)",
    async run(t) {
      await one(t, "spa");
      return clipped(
        t,
        (c) =>
          c.url === `${t.h.site}/fx/spa-route-two` && c.title === "Route two" && c.article.marker,
      );
    },
  },
  {
    name: "8 MB page",
    expected: "kept whole (HTML sent, about 8 MB), article read",
    async run(t) {
      await one(t, "big-8", {}, 60000);
      return clipped(t, (c) => !c.part && c.htmlBytes > 7.9 * MB && c.article.marker);
    },
  },
  {
    name: "12 MB page",
    expected: "a part page: no HTML, title, address and selection kept",
    async run(t) {
      await one(t, "big-12", {}, 60000);
      return clipped(t, (c) => c.part && c.htmlBytes === 0 && c.title === "Twelve megabytes");
    },
  },
  {
    name: "9.9 MB of quotes and line breaks (JSON over 15 MB)",
    expected: "a part page: the window measures the JSON body and drops the HTML",
    async run(t) {
      await one(t, "quotes", {}, 60000);
      return clipped(t, (c) => c.part && c.title === "Quotes and line breaks");
    },
  },
  {
    name: "Chinese page at the 10 MB limit in UTF-8 bytes",
    expected: "kept whole (just under 10 MB in bytes, about 3.5 million characters)",
    async run(t) {
      await one(t, "zh-limit", {}, 60000);
      return clipped(t, (c) => !c.part && c.htmlBytes > 10 * MB - 8192 && c.htmlBytes <= 10 * MB);
    },
  },
  {
    name: "Chinese page just over 10 MB in bytes (under 10 million characters)",
    expected: "a part page: the limit is counted in bytes, not characters",
    async run(t) {
      await one(t, "zh-over", {}, 60000);
      return clipped(t, (c) => c.part);
    },
  },
  {
    name: "two quick clicks on one page",
    expected: "two windows, two clips, each its own",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "plain");
      const pages: Page[] = [];
      ctx.on("page", (p) => pages.push(p));
      // The bookmark runs at once on a click; the fixture's button loads it as a file, so the second
      // press waits for the first window, or Firefox gives both loads one activation.
      await page.evaluate(() => document.getElementById("clip")?.focus());
      await page.keyboard.press("Enter");
      await t.until(() => pages.length >= 1, 3000);
      // The first window takes the focus; a second click on a bookmark is on the page's own tab.
      await page.bringToFront();
      await page.evaluate(() => document.getElementById("clip")?.focus());
      await page.keyboard.press("Enter");
      await t.waitClips(2);
      await sleep(500);
      return {
        actual: `${pages.length} windows, ${t.clips.length} clips`,
        pass: pages.length === 2 && t.clips.length === 2,
      };
    },
  },
  {
    name: "clicks in two tabs at once",
    expected: "two windows, two clips, each with its own tab's address",
    async run(t) {
      const ctx = await t.context();
      const a = await t.open(ctx, "plain");
      const b = await t.open(ctx, "spa");
      await Promise.all([t.press(a), t.press(b)]);
      await t.waitClips(2);
      const urls = t.clips.map((c) => c.url.replace(t.h.site, "")).sort();
      return {
        actual: `${t.clips.length} clips: ${urls.join(", ")}`,
        pass: t.clips.length === 2 && urls.join() === "/fx/plain,/fx/spa-route-two",
      };
    },
  },
  {
    name: "page navigates away within a second of the click",
    expected:
      "nothing mislabelled: no clip, or a clip only with the address it truly came from; the window says so after 20 seconds",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "navigate-away");
      const popup = await t.popup(ctx, () => t.press(page));
      const says = await t.windowSays(popup, COOP_WORDS, 24000);
      const wrong = t.clips.filter((c) => !c.url.startsWith(`${t.h.site}/fx/navigate-away`));
      return {
        actual: `${t.clips.length} clips (${wrong.length} with another address); window's 20-second line ${says}`,
        pass: wrong.length === 0,
      };
    },
  },
  {
    name: "page replaces window.open",
    expected: "no window; the page's blocked note shows; nothing staged",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "no-open");
      const popup = await t.popup(ctx, () => t.press(page), 2000);
      const note = await t.note(page, "Your browser blocked Pompom's window", 3000);
      return {
        actual: `window ${popup !== null}; note ${note}; ${t.clips.length} clips`,
        pass: !popup && note && t.clips.length === 0,
      };
    },
  },
  {
    name: "page forges a message with another address",
    expected:
      "the forged message is refused (origin is not the claimed address); the real one is kept",
    async run(t) {
      const { popup } = await one(t, "forger");
      const s = await t.state(popup);
      const refused = s?.log.some((l) => l.startsWith("refused: origin")) ?? "window closed";
      return {
        actual: `${t.clips.map((c) => c.url.replace(t.h.site, "SITE")).join(", ")}; forged refused ${refused}`,
        pass:
          t.clips.length === 1 &&
          t.clips[0]?.url === `${t.h.site}/fx/forger` &&
          !t.clips.some((c) => c.url.includes("bank")),
      };
    },
  },
  {
    name: "page in a frame of another site",
    expected: "kept whole as the framed page itself (its own address)",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "framed", t.h.other);
      await t.until(() => page.frames().some((f) => /framed=1/.test(f.url())), 5000);
      await t.popup(ctx, () => t.press(page, { frame: /framed=1/ }));
      await t.waitClips(1);
      return clipped(t, (c) => c.url === `${t.h.site}/fx/plain?framed=1` && c.article.marker);
    },
  },
  {
    name: "sandboxed frame (origin null), popups escape the sandbox",
    expected: 'nothing staged; the window says "Pompom cannot tell where this page came from"',
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "sandboxed", t.h.other);
      await t.until(() => page.frames().some((f) => /sandboxed=1/.test(f.url())), 5000);
      const popup = await t.popup(ctx, () => t.press(page, { frame: /sandboxed=1/ }));
      const says = await t.windowSays(popup, "Pompom cannot tell where this page came from", 8000);
      return {
        actual: `window says it ${says}; ${t.clips.length} clips; log ${JSON.stringify((await t.state(popup))?.log ?? "closed")}`,
        pass: says && t.clips.length === 0,
      };
    },
  },
  {
    name: "sandboxed frame, popups sandboxed too",
    expected: "nothing staged (the window is itself sandboxed: record what it shows)",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "sandboxed-strict", t.h.other);
      await t.until(() => page.frames().some((f) => /sandboxed=2/.test(f.url())), 5000);
      const popup = await t.popup(ctx, () => t.press(page, { frame: /sandboxed=2/ }));
      await sleep(12000);
      return {
        actual: `${t.clips.length} clips; window log ${JSON.stringify((await t.state(popup))?.log ?? "none or closed")}`,
        pass: t.clips.length === 0,
      };
    },
  },
  {
    name: "page on Pompom's own origin",
    expected: 'nothing staged; the window says "This is Pompom already."',
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "own", t.h.pompom);
      const popup = await t.popup(ctx, () => t.press(page));
      const says = await t.windowSays(popup, "This is Pompom already.", 8000);
      return {
        actual: `window says it ${says}; ${t.clips.length} clips`,
        pass: says && t.clips.length === 0,
      };
    },
  },
  {
    name: "bookmark for another installation (an old port now another person's)",
    expected:
      "nothing staged, no ready sent; the window says the bookmark is for another person's Pompom",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "other-installation");
      const popup = await t.popup(ctx, () => t.press(page));
      const says = await t.windowSays(popup, "another person's Pompom", 5000);
      const pageNote = await t.note(page, "Pompom has not answered yet", 10000);
      return {
        actual: `window says it ${says}; page's 8-second note ${pageNote}; ${t.clips.length} clips`,
        pass: says && t.clips.length === 0,
      };
    },
  },
  {
    name: "Pompom not running",
    expected: "the page's second note after 8 seconds; nothing staged",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "dead");
      // Timed from the press, not from the window's load (Firefox's error page can take seconds).
      const pressed = Date.now();
      await t.press(page);
      const early = await t.note(
        page,
        "Pompom has not answered yet",
        7000 - (Date.now() - pressed),
      );
      const note = await t.note(
        page,
        "Pompom has not answered yet",
        12000 - (Date.now() - pressed),
      );
      const notes = await page
        .locator("[data-pompom-note] div")
        .allTextContents()
        .catch(() => []);
      return {
        actual: `note before 6 s ${early}; note by 12 s ${note}; notes ${JSON.stringify(notes)}`,
        pass: !early && note && t.clips.length === 0,
      };
    },
  },
  {
    name: "selection in English, Chinese and mixed text",
    expected: "kept whole; the selection arrives exactly as selected",
    async run(t) {
      await one(t, "plain", { select: { css: "#pick" } });
      return clipped(t, (c) => c.selection.trim() === PICK && c.article.marker);
    },
  },
  {
    name: "text only in shadow DOM",
    expected: "the article is not read (no marker); title and selection kept",
    async run(t) {
      await one(t, "shadow", { select: { css: "#pick" } });
      return clipped(
        t,
        (c) => !c.article.marker && c.title === "Shadow DOM only" && c.selection.trim() === PICK,
      );
    },
  },
  {
    name: "text only in a canvas",
    expected: "the article is not read (no marker); title and selection kept",
    async run(t) {
      await one(t, "canvas", { select: { css: "#pick" } });
      return clipped(
        t,
        (c) => !c.article.marker && c.title === "Canvas only" && c.selection.trim() === PICK,
      );
    },
  },
  {
    name: "selection inside a frame",
    expected: "kept whole; the selection is not carried (frames' contents are not read, step 2)",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "frame-selection");
      await t.until(() => page.frames().some((f) => /inner=1/.test(f.url())), 5000);
      await t.popup(ctx, () => t.press(page, { select: { frame: /inner=1/, css: "#pick" } }));
      await t.waitClips(1);
      return clipped(t, (c) => c.selection === "" && c.article.marker);
    },
  },
  {
    name: "page with <base href>",
    expected: "base is the page's document.baseURI, kept apart from the address",
    async run(t) {
      await one(t, "base");
      return clipped(
        t,
        (c) => c.base === `${t.h.site}/fx/elsewhere/` && c.url === `${t.h.site}/fx/base`,
      );
    },
  },
  {
    name: "browser not signed in (a private window, another browser)",
    expected:
      "nothing staged; the window reloads once, shows signed out, and after 10 seconds the private-window line; the page's 8-second note",
    async run(t) {
      const ctx = await t.context(false);
      const page = await t.open(ctx, "plain");
      const popup = await t.popup(ctx, () => t.press(page));
      const out = await t.windowSays(popup, "You are signed out", 5000);
      const priv = await t.windowSays(popup, "If this is a private window", 13000);
      const note = await t.note(page, "Pompom has not answered yet", 1000);
      const s = await t.state(popup);
      return {
        actual: `signed out ${out}; private line ${priv}; page note ${note}; reloaded ${s?.reloaded}; ${t.clips.length} clips`,
        pass: out && priv && t.clips.length === 0,
      };
    },
  },
  {
    name: "signing in while the window waits",
    expected: "the window hears the sign-in from the other tab and carries on; one clip",
    async run(t) {
      const ctx = await t.context(false);
      const page = await t.open(ctx, "plain");
      const popup = await t.popup(ctx, () => t.press(page));
      await t.windowSays(popup, "You are signed out", 5000);
      const login = await ctx.newPage();
      await login.goto(`${t.h.pompom}/login`);
      await t.waitClips(1, 10000);
      const o = clipped(t, (c) => c.url === `${t.h.site}/fx/plain`);
      const s = await t.state(popup);
      return {
        ...o,
        actual: `${o.actual}; window ${JSON.stringify(s?.log ?? "closed")} state ${s?.state}`,
      };
    },
  },
  {
    name: "the opener changes the window's hash",
    expected: "the window closes itself; nothing staged",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "opener-hash");
      const popup = await t.popup(ctx, () => t.press(page));
      await sleep(3000);
      const closed = !popup || popup.isClosed();
      const s = await t.state(popup);
      return {
        actual: `window closed ${closed}; closedByHash ${s?.closedByHash ?? (closed ? "(gone)" : "no")}; ${t.clips.length} clips`,
        pass: (closed || s?.closedByHash === true) && t.clips.length === 0,
      };
    },
  },
  {
    name: "the opener moves the window to another of Pompom's paths",
    expected: "nothing written, nothing sent",
    async run(t) {
      const ctx = await t.context();
      const page = await t.open(ctx, "opener-path");
      const popup = await t.popup(ctx, () => t.press(page));
      await sleep(7000);
      const s = await t.state(popup);
      return {
        actual: `${t.clips.length} clips; window ${JSON.stringify(s?.log ?? "closed")}`,
        pass: t.clips.length === 0,
      };
    },
  },
];

async function main(): Promise<void> {
  const out = process.argv[2] ?? "clip-harness-results.md";
  const only = (process.argv[3] ?? "chromium,firefox,webkit").split(",");
  const h = await startHarness();
  const lines: string[] = [
    `# Clip bookmark harness, automated half (${new Date().toISOString()})`,
    "",
    "docs/clip-bookmark-plan.md section 8. Throwaway servers: a stand-in for Pompom on localhost, fixtures on 127.0.0.1 and [::1] (another site). Prototype window, not Pompom's code.",
    "",
    `Bookmark script as a javascript: address: ${bookmarkBytes(h.pompom, INSTALLATION).minimal} bytes encoded where needed, ${bookmarkBytes(h.pompom, INSTALLATION).full} fully percent-encoded (plan: under 2 KB). Marker: "${MARKER}".`,
    "",
  ];
  const engines = { chromium, firefox, webkit } as const;
  let all = true;
  for (const name of only) {
    const engine = engines[name as keyof typeof engines];
    const browser = await engine.launch();
    lines.push(
      `## ${name} ${browser.version()}`,
      "",
      "| Case | Expected | Actual | Pass |",
      "| --- | --- | --- | --- |",
    );
    const filter = process.argv[4];
    for (const c of CASES.filter(
      (x) => !filter || filter.split("|").some((f) => x.name.includes(f)),
    )) {
      const t = new Tools(browser, h);
      let o: Outcome;
      try {
        o = await c.run(t);
      } catch (e) {
        o = { actual: `error: ${String(e).split("\n")[0]}`, pass: false };
      }
      await t.close();
      all &&= o.pass;
      const cell = (s: string) => s.replaceAll("|", "\\|");
      lines.push(
        `| ${cell(c.name)} | ${cell(c.expected)} | ${cell(o.actual)} | ${o.pass ? "yes" : "**NO**"} |`,
      );
      console.log(`${name}\t${o.pass ? "pass" : "FAIL"}\t${c.name}\t${o.actual}`);
      writeFileSync(out, `${lines.join("\n")}\n`);
    }
    lines.push("");
    await browser.close();
  }
  lines.push(
    `**Automated half: ${all ? "every case as expected" : "some cases not as expected (see NO above)"}.**`,
  );
  writeFileSync(out, `${lines.join("\n")}\n`);
  await h.close();
  process.exit(all ? 0 : 1);
}

void main();
