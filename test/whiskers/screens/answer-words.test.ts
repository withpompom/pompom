// K5, from ask-facts and bar-question. The 23 November decision bounds fact insertion:
// verified, unsaid, <=40 characters, inside a sentence, no ellipsis or sentence-spanning quote.
// Node reads the exported word builders and React's actual output. Only ink spacing and the
// live bar need a browser. Run the Node slice with -t 'K5 node'; Claude runs 'K5 browser'.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { Page, Request } from "playwright";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createElement } from "../../../apps/web/node_modules/react/index.js";
import { renderToStaticMarkup } from "../../../apps/web/node_modules/react-dom/server.node.js";
import { type AskState, AskView } from "../../../apps/web/src/AskView.tsx";
import type { SearchResult } from "../../../apps/web/src/api.ts";
import { Passage } from "../../../apps/web/src/Passage.tsx";
import { Quoted } from "../../../apps/web/src/Quoted.tsx";
import type {
  Element,
  Root,
  RootContent,
} from "../../../packages/core/node_modules/@types/hast/index.d.ts";
import { fromHtml } from "../../../packages/core/node_modules/hast-util-from-html/index.js";
import {
  answerMarkdown,
  ask,
  draftOf,
  forgetAnswers,
  phrasesOf,
  type Segment,
  segmentsOf,
} from "../../../packages/core/src/models/ask.ts";
import {
  type ModelTransport,
  PURPOSES,
  useTicket,
} from "../../../packages/core/src/models/call.ts";
import { QuoteFingerprints } from "../../../packages/core/src/privacy/quotes.ts";
import { SearchIndex } from "../../../packages/core/src/search/store.ts";
import { Vault } from "../../../packages/core/src/vault/vault.ts";
import { VaultWriter } from "../../../packages/core/src/write/writer.ts";
import { fetched, fulfilled } from "../../shared/route-guard.ts";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const ROOT = join(import.meta.dirname, "../../..");
const cases = [
  {
    language: "English",
    question: "When does broadband renew?",
    fact: "3 March 2027",
    before: "Broadband renews on ",
    after: " each year.",
    partial: "3 March ",
    phrases: ["Broadband renewal", "broadband  RENEWAL", "renewal date"],
  },
  {
    language: "Chinese",
    question: "宽带什么时候续？",
    fact: "2027年3月1日",
    before: "宽带将在",
    after: "自动续约。",
    partial: "2027年",
    phrases: ["宽带 续约", "宽带续约", "宽带 到期"],
  },
  {
    language: "mixed",
    question: "Broadband 宽带什么时候续？！",
    fact: "March 2027年",
    before: "Broadband 将在 ",
    after: " 自动续约。",
    partial: "March ",
    phrases: ["Broadband 续约", "broadband续约", "宽带 renewal"],
  },
];
const notes = Object.fromEntries(
  cases.map((c) => [
    `${c.language}.md`,
    `# ${c.language}\n\n| Service 项目 | Renewal 续约 |\n| --- | --- |\n| Broadband 宽带 | ${c.fact} |\n`,
  ]),
);
const textOf = (segments: Segment[]) => segments.map((s) => ("text" in s ? s.text : "")).join("");
const normal = (s: string) => s.replace(/\s+/gu, "").toLowerCase();
const readable = (s: string) => s.replace(/\s+/gu, " ").trim();
function text(n: Root | RootContent): string {
  return n.type === "text" ? n.value : "children" in n ? n.children.map(text).join("") : "";
}
function elements(n: Root | RootContent, className: string): Element[] {
  const own =
    n.type === "element" && (n.properties.className as string[] | undefined)?.includes(className)
      ? [n]
      : [];
  return [...own, ...("children" in n ? n.children.flatMap((c) => elements(c, className)) : [])];
}
function view(state: AskState) {
  return fromHtml(
    renderToStaticMarkup(
      createElement(AskView, { state, active: -1, onOpen() {}, onPeek() {}, onOpenNote() {} }),
    ),
    { fragment: true },
  );
}

/** Discover every Quoted use from the product, using its enclosing class as the location.
 * No hand-kept selector list. A new use without a class fails here; an unreached use fails the
 * browser's coverage assertion with its source line. All existing uses belong to the bar. */
function quotePlaces() {
  const api = new API({ cwd: ROOT });
  const config = join(ROOT, "apps/web/tsconfig.json");
  const snapshot = api.updateSnapshot({ openProjects: [config] });
  try {
    const program = snapshot.getProject(config)?.program;
    if (!program) throw new Error("K5 could not open the web source project");
    const places: { at: string; selector: string }[] = [];
    const walkFiles = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          walkFiles(path);
          continue;
        }
        if (!entry.name.endsWith(".tsx") || entry.name.includes(".test.")) continue;
        const sf = program.getSourceFile(path);
        if (!sf) throw new Error(`K5 could not parse ${path}`);
        const walk = (n: ts.Node) => {
          if (ts.isJsxSelfClosingElement(n) && n.tagName.getText() === "Quoted") {
            const at = `${relative(ROOT, path)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
            let selector = "";
            for (let p = n.parent; p; p = p.parent) {
              if (!ts.isJsxElement(p)) continue;
              const attr = p.openingElement.attributes.properties.find(
                (a) => ts.isJsxAttribute(a) && a.name.getText() === "className",
              );
              if (
                attr &&
                ts.isJsxAttribute(attr) &&
                attr.initializer &&
                ts.isStringLiteral(attr.initializer)
              ) {
                selector = `.${attr.initializer.text.trim().split(/\s+/).join(".")}`;
                break;
              }
            }
            if (!selector) throw new Error(`K5 quotation needs an enumerable class: ${at}`);
            places.push({ at, selector });
          }
          n.forEachChild(walk);
        };
        walk(sf);
      }
    };
    walkFiles(join(ROOT, "apps/web/src"));
    return places;
  } finally {
    snapshot.dispose();
    api.close();
  }
}
const places = quotePlaces();

// Like the source check: the transport returns deterministic search phrases and an answer whose
// citation number is found in the actual request. It cannot reach a model or a system keychain.
function fake(c: (typeof cases)[number], seen: string[] = []): ModelTransport {
  return {
    async send({ purpose, bytes, ticket }) {
      if (!useTicket(ticket)) throw new Error("K5 fake: no ticket");
      seen.push(purpose);
      let reply = c.phrases.join("\n");
      if (purpose !== "ask.searches") {
        expect(purpose, "K5 fake only answers Ask purposes").toMatch(/^ask\.(answer|open)$/);
        const sent = JSON.parse(bytes.toString("utf8")).passages as { text: string }[];
        const n = sent.findIndex((p) => p.text.includes(c.fact)) + 1;
        expect(n, `${c.language}: the fact reached the fake provider`).toBeGreaterThan(0);
        reply = `${c.before}[${n} "${c.fact}"]${c.after}`;
      }
      return { text: reply, tokensIn: 100, tokensOut: 20, stop: "finished" };
    },
  };
}

describe("K5 node", () => {
  test("discovers the product's quote places and exported answer purposes", () => {
    expect(places.length).toBeGreaterThan(0);
    expect(
      new Set(places.map((p) => p.selector)).size,
      "quote locations need distinct enclosing classes",
    ).toBe(places.length);
    console.info(
      `K5 quote places: ${places.length}: ${places.map((p) => `${p.selector} (${p.at})`).join(", ")}`,
    );
    console.info(
      `K5 answer purposes: ${Object.keys(PURPOSES)
        .filter((p) => p.startsWith("ask.") && p !== "ask.searches")
        .join(", ")}`,
    );
  });

  test("every citation spelling, draft and finished answer keeps each short fact once", () => {
    for (const c of cases)
      for (const [open, close] of [
        ['"', '"'],
        ["“", "”"],
        ["「", "」"],
      ]) {
        for (const said of ["", c.partial, c.fact])
          for (const draft of [true, false]) {
            const at = `segmentsOf/${c.language}/${open}${close}/${draft ? "draft" : "finished"}/said=${JSON.stringify(said)}`;
            const raw = `${c.before}${said}[1 ${open}${c.fact}${close}]${c.after}`;
            const result = segmentsOf(
              // A Latin full stop becomes a sentence end once the next space arrives.
              draft ? draftOf(`${raw} `) : raw,
              new Set([1]),
              () => c.fact,
              draft,
            );
            expect(readable(textOf(result.segments)), `${at}: fact in sentence`).toBe(
              readable(`${c.before}${c.fact}${c.after}`),
            );
            expect(
              result.segments.filter((s) => "cite" in s),
              at,
            ).toHaveLength(1);
            expect(result.dropped + result.removed, at).toBe(0);
            // Both actual page renderers: all answer paragraphs, never a tooltip's text.
            const answer = {
              found: true,
              question: c.question,
              segments: result.segments,
              sources: [],
              phrases: phrasesOf(c.phrases.join("\n")),
              notesSent: 1,
              removed: 0,
            };
            const tree = view(
              draft
                ? { status: "working", question: c.question, draft: result.segments }
                : { status: "done", answer },
            );
            const paragraphs = elements(tree, "ask-answer");
            expect(paragraphs.length, `${at}: rendered answer`).toBeGreaterThan(0);
            expect(
              // The mark is not the fact: [1] when finished, [·] while written (a draft is unnumbered,
              // since its number could change once every source is known; Codex, 7 December 2026).
              readable(
                paragraphs
                  .map(text)
                  .join(" ")
                  .replace(/\[(?:1|·)\]/g, ""),
              ),
              `${at}: visible fact`,
            ).toBe(readable(`${c.before}${c.fact}${c.after}`));
            expect(
              readable(answerMarkdown(result.segments, []).body),
              `${at}: saved/copied Markdown`,
            ).toBe(readable(`${c.before}${c.fact}${c.after}`));
          }
      }
  });

  test("the decision's exceptions never expand a quotation into the sentence", () => {
    for (const c of cases) {
      // Exactly at the bound (40 characters) the quotation is still inserted.
      const atBound = `${c.fact}${"x".repeat(40 - [...c.fact].length)}`;
      expect(
        textOf(
          segmentsOf(`${c.before}[1 "${atBound}"]${c.after}`, new Set([1]), () => atBound).segments,
        ),
        `${c.language}: a 40-character quotation is inserted`,
      ).toBe(`${c.before}${atBound}${c.after}`);
      const quotes = [
        "x".repeat(41),
        `${c.fact}。另一句`,
        `${c.fact}\nnext line`,
        `${c.fact}…later`,
        `${c.fact}...later`,
      ];
      for (const quote of quotes) {
        const raw = `${c.before}[1 "${quote}"]${c.after}`;
        const result = segmentsOf(raw, new Set([1]), () => quote);
        // Not inserted, and nothing else in its place: the sentence reads as it was written. A
        // citation never reaches past its line (a growing draft), so what follows the break stays.
        if (quote.includes("\n"))
          expect(
            textOf(result.segments),
            `${c.language}/${JSON.stringify(quote)}: bounded insertion`,
          ).not.toContain(quote);
        else
          expect(
            textOf(result.segments),
            `${c.language}/${JSON.stringify(quote)}: bounded insertion`,
          ).toBe(`${c.before}${c.after}`);
      }
      for (const raw of [
        `${c.before}${c.fact}. [1 "${c.fact}"] Next.`,
        `${c.before}[1 "${c.fact}"], later.`,
      ]) {
        const result = segmentsOf(raw, new Set([1]), () => c.fact);
        expect(textOf(result.segments), `${c.language}: end of clause or sentence`).toBe(
          raw.replace(/\[1 "[^"]+"\]/, ""),
        );
      }
      const rejected = segmentsOf(`${c.before}[1 "${c.fact}"]${c.after}`, new Set([1]), () => null);
      expect(textOf(rejected.segments), `${c.language}: unverified fact`).not.toContain(c.fact);
      expect(rejected.dropped).toBe(1);
    }
  });

  test("every rendered search line names each phrase once, and shared row builders keep words tight", () => {
    for (const c of cases) {
      const phrases = phrasesOf(c.phrases.join("\n"));
      expect(phrases, `${c.language}: distinct phrases retained`).toEqual([
        c.phrases[0],
        c.phrases[2],
      ]);
      for (const found of [false, true]) {
        const tree = view({
          status: "done",
          answer: {
            found,
            question: c.question,
            phrases,
            segments: [{ text: c.fact }],
            sources: [],
            notesSent: 0,
            removed: 0,
          },
        });
        const lines = elements(tree, "ask-hint")
          .map(text)
          .filter((s) => s.startsWith("Searched for:"));
        expect(lines, `${c.language}/${found}: search line present once`).toHaveLength(1);
        for (const line of lines) {
          const listed = line.replace(/^Searched for:\s*/, "").split(" · ");
          expect(listed, `${c.language}/${found}: search names intact`).toEqual(phrases);
          expect(new Set(listed.map(normal)).size, `${c.language}/${found}: repeated search`).toBe(
            listed.length,
          );
        }
      }
      const quoted = fromHtml(
        renderToStaticMarkup(createElement(Quoted, { text: `${c.question}   ` })),
        { fragment: true },
      );
      expect(text(quoted), `Quoted/${c.language}`).toBe(`“${c.question}”`);
      const sentence = `${c.before}${c.fact}${c.after}`;
      const start = sentence.indexOf(c.fact);
      for (const highlights of [
        [],
        [[start, start + c.fact.length]],
        [
          [0, 3],
          [start, start + c.fact.length],
        ],
      ] as [number, number][][]) {
        const passage = fromHtml(
          renderToStaticMarkup(createElement(Passage, { text: sentence, highlights })),
          { fragment: true },
        );
        expect(text(passage), `Passage/${c.language}: highlighting lost words`).toBe(sentence);
      }
    }
  });

  test("the fake provider through every Ask answer purpose keeps facts and search names", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pompom-k5-"));
    const root = join(dir, "vault"),
      cache = join(dir, "cache");
    mkdirSync(root);
    const id = "k5answerwords0001";
    writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${id}\n`);
    for (const [path, content] of Object.entries(notes)) writeFileSync(join(root, path), content);
    const vault = new Vault(root),
      writer = new VaultWriter(vault, cache),
      index = new SearchIndex(vault, cache);
    let fp: QuoteFingerprints | undefined;
    try {
      index.sync();
      const store = new Map<string, string>();
      fp = await QuoteFingerprints.open({
        vault,
        vaultId: id,
        cacheDir: cache,
        keychain: {
          get: async (a) => store.get(a) ?? null,
          set: async (a, v) => void store.set(a, String(v)),
        },
      });
      await fp.update({ vault, index, records: writer.records });
      for (const purpose of Object.keys(PURPOSES).filter(
        (p) => p.startsWith("ask.") && p !== "ask.searches",
      )) {
        // A newly registered answer mode must acquire a real driver, never silently reuse one.
        expect(["ask.answer", "ask.open"], `K5 needs a driver for ${purpose}`).toContain(purpose);
        for (const c of cases) {
          const seen: string[] = [];
          const answer = await ask({
            question: c.question,
            vault,
            index,
            records: writer.records,
            keychain: {
              get: async () => ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-"),
            },
            transport: fake(c, seen),
            withModelKnowledge: purpose === "ask.open",
          });
          expect(seen, `${purpose}/${c.language}`).toEqual(["ask.searches", purpose]);
          expect(
            readable(textOf(answer.segments)),
            `${purpose}/${c.language}: fact in sentence`,
          ).toBe(readable(`${c.before}${c.fact}${c.after}`));
          expect(answer.phrases, `${purpose}/${c.language}: search names once`).toEqual([
            c.phrases[0],
            c.phrases[2],
          ]);
          expect(
            answer.sources.length,
            `${purpose}/${c.language}: verified source`,
          ).toBeGreaterThan(0);
          const rendered = view({ status: "done", answer: { ...answer, found: true } });
          expect(
            elements(rendered, "ask-answer").map(text).join(" "),
            `${purpose}/${c.language}: source-backed visible answer`,
          ).toContain(c.fact);
          expect(
            answerMarkdown(answer.segments, answer.sources).body.split(c.fact),
            `${purpose}/${c.language}: source-backed saved answer keeps the fact once`,
          ).toHaveLength(2);
        }
      }
    } finally {
      forgetAnswers(root);
      fp?.close();
      index.close();
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Each POST is awaited once, per document, with a named bound (K1/K2 lessons). */
function pendingReads(page: Page) {
  const pending = new Set<Request>();
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/api/")) pending.add(r);
  });
  page.on("requestfinished", (r) => pending.delete(r));
  page.on("requestfailed", (r) => pending.delete(r));
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) pending.clear();
  });
  return async () => {
    await settled(page);
    while (pending.size) {
      const now = [...pending];
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(
          now.map(async (r) => {
            await (await r.response())?.finished();
            pending.delete(r);
          }),
        ),
        new Promise<never>((_, fail) => {
          timer = setTimeout(
            () =>
              fail(
                new Error(
                  `K5 reads stuck 20 s: ${now.map((r) => new URL(r.url()).pathname).join(", ")}`,
                ),
              ),
            20_000,
          );
        }),
      ]).finally(() => clearTimeout(timer));
      await settled(page);
    }
  };
}

describe("K5 browser", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ notes, transport: fake(cases[0]) });
  }, 180_000);
  afterAll(async () => {
    await h?.close();
  });

  test("all discovered quote places and all question result rows read tightly", async () => {
    const { page, problems } = await watchedPage(h);
    const ready = pendingReads(page);
    // Each answer's words, kept as they pass: read from the browser afterwards, they were gone twice
    // on the cloud Mac ("No data found for resource", 17 and 20 December 2026).
    const bodies = new Map<Request, Promise<string | undefined>>();
    await page.route("**/api/search", async (route) => {
      const words = fetched(route).then(async (response) => {
        const body = await response?.text().catch(() => undefined);
        return response && body !== undefined ? { response, body } : undefined;
      });
      bodies.set(
        route.request(),
        words.then((w) => w?.body),
      );
      // Nothing of a search the page has let go of since, or the page closed: no one waits for it.
      const found = await words;
      if (found) await fulfilled(route, found);
    });
    const reached = new Set<string>(),
      rows = new Set<string>();
    try {
      // Same screen, all three languages. The unknown words expose the no-results sentence;
      // Ask-about-this exposes the fourth quotation without making a model request.
      for (const c of cases) {
        await page.evaluate(
          (about) => window.dispatchEvent(new CustomEvent("pompom-ask", { detail: { about } })),
          c.question,
        );
        await page.locator(".bar-input").waitFor();
        // A whole question finds no passage by words alone (every word must match); the fact is
        // read from a search in the note's own words, and the question still exercises the quotes.
        const search = c.phrases[0] as string;
        for (const question of [c.question, search, `zqxj ${c.question}`]) {
          const [response] = await Promise.all([
            page.waitForResponse(
              (r) =>
                new URL(r.url()).pathname === "/api/search" &&
                r.request().postDataJSON()?.query === question &&
                !r.request().postDataJSON()?.inside,
              { timeout: 20_000 },
            ),
            page.locator(".bar-input").fill(question),
          ]);
          expect(response.ok(), `${c.language}: search response`).toBe(true);
          const body = await bodies.get(response.request());
          const answer = JSON.parse(body ?? "") as { results: SearchResult[] };
          await page.locator(".bar-results[data-ready]").waitFor({ timeout: 20_000 });
          await ready();
          await page.evaluate(() => document.fonts.ready);
          // Enumerate the page's result elements, not a maintained list of result row kinds.
          const resultRows = await page
            .locator(".bar-results .bar-result, .bar-empty")
            .evaluateAll((els) =>
              els.map((el) => ({
                kind: el.className.replace(/\bactive\b/g, "").trim(),
                words: el.textContent ?? "",
              })),
            );
          expect(resultRows.length, `${c.language}: result rows reached`).toBeGreaterThan(0);
          for (const row of resultRows) {
            rows.add(row.kind);
            expect(row.words, `${c.language}/${row.kind}: words present`).not.toBe("");
            expect(row.words, `${c.language}/${row.kind}: blank inside closing quote`).not.toMatch(
              /\s+”/u,
            );
          }
          const passages = await page.locator(".bar-results .bar-passage").allTextContents();
          expect(
            passages,
            `${c.language}/${question}: every returned passage keeps its words`,
          ).toEqual(
            answer.results
              .filter((r) => r.passage.text)
              .map((r) => (r.passage.shown ?? r.passage).text),
          );
          if (question === search) {
            expect(
              passages.some((p) => p.includes(c.fact)),
              `${c.language}: result passage keeps ${c.fact}; read ${JSON.stringify(passages)}`,
            ).toBe(true);
          } else if (question !== c.question)
            await page.locator(".bar-empty").waitFor({ timeout: 20_000 });
          for (const place of places) {
            const found = page.locator(place.selector);
            for (let i = 0; i < (await found.count()); i++) {
              const el = found.nth(i);
              if (!(await el.isVisible())) continue;
              reached.add(`${c.language}:${place.at}`);
              const expected = place.selector === ".bar-about-text" ? c.question : question;
              expect(
                await el.textContent(),
                `${place.at}/${c.language}: quoted words intact`,
              ).toContain(`“${expected}”`);
              // Ink, not the full-width punctuation's advance box. Same oracle as bar-question.
              const gaps = await el.locator(".quoted-end").evaluateAll((ends) =>
                ends.map((end) => {
                  const close = end.nextSibling;
                  if (!close || close.nodeType !== Node.TEXT_NODE)
                    throw new Error("K5 closing quote is missing");
                  const range = document.createRange();
                  range.setStart(close, 0);
                  range.setEnd(close, 1);
                  const style = getComputedStyle(end),
                    canvas = document.createElement("canvas").getContext("2d");
                  if (!canvas) throw new Error("K5 could not measure quote ink");
                  canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                  const metrics = canvas.measureText(end.textContent ?? "");
                  return (
                    (range.getBoundingClientRect().left -
                      end.getBoundingClientRect().left -
                      metrics.actualBoundingBoxRight) /
                    Number.parseFloat(style.fontSize)
                  );
                }),
              );
              for (const gap of gaps) {
                expect(gap, `${place.at}/${c.language}: quote touches ink`).toBeGreaterThanOrEqual(
                  -0.02, // sub-pixel measuring, and another fallback font on another computer
                );
                expect(gap, `${place.at}/${c.language}: quote gap`).toBeLessThan(0.25);
              }
            }
          }
        }
        await page.keyboard.press("Escape");
        await page.locator(".bar-input").waitFor({ state: "hidden" });
      }
      for (const c of cases)
        for (const place of places)
          expect(
            reached.has(`${c.language}:${place.at}`),
            `${place.at} (${place.selector}) never read in ${c.language}`,
          ).toBe(true);
      console.info(
        `K5 browser: ${places.length} quote places × ${cases.length} languages; ${rows.size} result row classes: ${[...rows].join(", ")}`,
      );
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
