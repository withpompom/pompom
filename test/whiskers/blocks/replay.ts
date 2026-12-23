// The replay of a jump on its fix's parent (private run notes): the parent's
// web app, packed as `git archive <parent> apps/web packages/core/src packages/emoji/src` into a
// tarball named for the parent, is built here with today's tools and served by today's server
// (startHarness's webRoot), so one run can replay every row without a checkout or install per parent.
// The old sources sit under apps/web/node_modules/.cache/replay/<parent>/, keeping their own layout
// (the web app's relative imports into packages/core/src), and a bare import from them resolves as if
// made from the same place in today's tree, where today's node_modules are. A parent whose web app
// does not build so is "not replayed", never a pass (Stream A, 7 December 2026).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import type { BrowserContext, Page } from "playwright";
import { MOVE_FAULT } from "../shared/painted.ts";

const ROOT = join(import.meta.dirname, "../../..");
export const REPLAY_WEBS = join(import.meta.dirname, "replay-webs");
const CACHE = join(ROOT, "apps/web/node_modules/.cache/replay");

/**
 * The parents packed for the replay, by row: files named `<row>-<parent>.tgz`, each with its fix
 * packed beside it as `<row>-<parent>.after-<fix>.tgz` (the recheck's finding 6: only the fix's own
 * build shows that the fix made the difference).
 */
export function replayWebs(): {
  row: number;
  parent: string;
  tgz: string;
  after?: { fix: string; tgz: string };
}[] {
  if (!existsSync(REPLAY_WEBS)) return [];
  const files = readdirSync(REPLAY_WEBS);
  return files
    .filter((f) => /^\d+-[0-9a-f]{7,40}\.tgz$/.test(f))
    .map((f) => {
      const [row, parent] = basename(f, ".tgz").split("-") as [string, string];
      const a = files
        .map((g) => new RegExp(`^${row}-${parent}\\.after-([0-9a-f]{7,40})\\.tgz$`).exec(g))
        .find((m) => m !== null);
      return {
        row: Number(row),
        parent,
        tgz: join(REPLAY_WEBS, f),
        ...(a ? { after: { fix: a[1] as string, tgz: join(REPLAY_WEBS, a[0]) } } : {}),
      };
    })
    .sort((a, b) => a.row - b.row);
}

/** Builds a parent's web app; its dist folder, or the reason it did not build. */
export async function buildReplayWeb(
  tgz: string,
  parent: string,
): Promise<{ dist: string } | { failed: string }> {
  const at = join(CACHE, parent);
  rmSync(at, { recursive: true, force: true });
  mkdirSync(at, { recursive: true });
  execFileSync("tar", ["-xzf", tgz, "-C", at]);
  const web = join(at, "apps/web");
  const dist = join(at, "dist");
  // Today's Vite, from today's web app.
  const need = createRequire(join(ROOT, "apps/web/package.json"));
  // Typed by hand: the tests do not depend on Vite themselves.
  const vite = (await import(pathToFileURL(need.resolve("vite")).href)) as {
    build(config: object): Promise<unknown>;
  };
  try {
    await vite.build({
      configFile: join(ROOT, "apps/web/vite.config.ts"),
      root: web,
      logLevel: "error",
      build: { outDir: dist, emptyOutDir: true },
      plugins: [
        {
          name: "replay-bare-imports",
          enforce: "pre",
          async resolveId(
            this: { resolve(s: string, i: string, o: object): Promise<unknown> },
            source: string,
            importer: string | undefined,
            options: object,
          ) {
            if (!importer || !importer.startsWith(at) || /^[./\0]/.test(source)) return null;
            // As if imported from the same file in today's tree.
            const here = join(ROOT, relative(at, importer));
            return this.resolve(source, here, { ...options, skipSelf: true });
          },
        },
      ],
    });
  } catch (e) {
    return { failed: (e as Error).message.split("\n").slice(0, 3).join(" ") };
  }
  return { dist };
}

/** Takes the built parents away again. */
export function clearReplayWebs(): void {
  rmSync(CACHE, { recursive: true, force: true });
}

/**
 * A stand-in for the page's own settle signal, for a parent built before it (d941298ad, 19 November
 * 2026): fonts ready, the pictures in the page loaded, and the page unchanged for 200 ms. Installed
 * before the page's own scripts run, so a parent that has the signal puts its own in its place; the
 * stand-in is marked, so the report says which judged the row.
 */
export async function installSettleStandIn(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const standIn = async (ms = 10_000) => {
      const end = performance.now() + ms;
      const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
      await document.fonts?.ready;
      let last = performance.now();
      let what = "";
      // The caret's blink, the selection's layers and the frame reader's own tick (painted.ts) change
      // on their own: not the page moving.
      const own = (n: Node) =>
        (n instanceof Element ? n : n.parentElement)?.closest(
          ".cm-cursorLayer, .cm-selectionLayer, .cm-cursor, [data-whiskers-tick]",
        );
      const seen = new MutationObserver((records) => {
        for (const r of records) {
          if (own(r.target)) continue;
          last = performance.now();
          const el = r.target instanceof Element ? r.target : r.target.parentElement;
          what = `${r.type}${r.attributeName ? ` ${r.attributeName}` : ""} on ${el?.tagName.toLowerCase() ?? "?"}${el?.className ? `.${String(el.className).split(" ").join(".")}` : ""}`;
        }
      });
      seen.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      try {
        for (;;) {
          await frame();
          const loading = [...document.images].some((i) => !i.complete);
          if (!loading && performance.now() - last >= 200) return;
          if (performance.now() > end)
            throw new Error(`the stand-in settle: not quiet within ${ms} ms (last: ${what})`);
        }
      } finally {
        seen.disconnect();
      }
    };
    (standIn as unknown as { standIn: boolean }).standIn = true;
    (window as unknown as { pompomSettled: unknown }).pompomSettled = standIn;
  });
}

/** Whether the page settles by the stand-in (the parent has no settle signal of its own). */
export const usesStandIn = (page: Page): Promise<boolean> =>
  page.evaluate(
    () =>
      (window as unknown as { pompomSettled?: { standIn?: boolean } }).pompomSettled?.standIn ===
      true,
  );

/** A failure's case and step, "<case> (<width>): step N (<name>)" or "...: opening", or null. */
export function stepOf(f: string): string | null {
  return /^(.*? \(\d+\): (?:step \d+ \(.*?\)|opening)):/.exec(f)?.[1] ?? null;
}

/** One build's run of a row's cases: its faults, and the steps it judged ("<case> (<width>): step N (name)"). */
export interface Judged {
  failures: string[];
  judged: string[];
}

/**
 * What a parent's replay judged on. A move seen on the parent is a catch only where the fix's own
 * build and main both judged the same case and step and saw nothing there (Codex's finding 1): the fix made that difference (the recheck's finding 6; two rows with the same case,
 * or a parent holding another row's bug, no longer count for each other). A move the fix or main
 * shows too is no catch; a move on a step the fix's build never judged (it did not build, a case threw
 * or stopped early, a filter left it out) is unproven, as is one the step's frames could not measure
 * (a caret line not drawn, on an older page). A failed request or a console line is the old web app
 * meeting today's server, never a catch; a step that did not finish or settle leaves the row
 * unproven; no catch with every step settled is a miss.
 */
export function parentVerdict(
  parent: string[],
  after: Judged | null,
  main: Judged | null,
): {
  verdict: "CAUGHT" | "NOT CAUGHT" | "UNPROVEN";
  moves: string[];
  alsoAfter: string[];
  notJudged: string[];
  unsettled: string[];
  noise: string[];
} {
  const failing = (j: Judged | null) => new Set(j?.failures.map(stepOf).filter((x) => x !== null));
  const afterFails = failing(after);
  const mainFails = failing(main);
  const afterJudged = new Set(after?.judged ?? []);
  const mainJudged = new Set(main?.judged ?? []);
  const noise = parent.filter((f) => /\): (status \d+|console|error): /.test(f));
  const rest = parent.filter((f) => !noise.includes(f));
  const step = (f: string) => stepOf(f) ?? "";
  // A move by the judge's own words just after the step's name, never by a word anywhere in the line
  // ("node was removed" is an exception, not a move; Codex's review, finding 2).
  const moved = rest.filter((f) => {
    const s = stepOf(f);
    return s !== null && MOVE_FAULT.test(f.slice(s.length + 2));
  });
  const alsoAfter = moved.filter((f) => afterFails.has(step(f)) || mainFails.has(step(f)));
  // Judged on both the fix and main, or no catch (Codex's review, finding 1).
  const notJudged = moved.filter(
    (f) => !alsoAfter.includes(f) && !(afterJudged.has(step(f)) && mainJudged.has(step(f))),
  );
  const moves = moved.filter((f) => !alsoAfter.includes(f) && !notJudged.includes(f));
  const unsettled = rest.filter((f) => !moved.includes(f));
  return {
    verdict: moves.length
      ? "CAUGHT"
      : unsettled.length || notJudged.length
        ? "UNPROVEN"
        : "NOT CAUGHT",
    moves,
    alsoAfter,
    notJudged,
    unsettled,
    noise,
  };
}
