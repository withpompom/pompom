// K2: discover set-up/help copy in the web source, and read every Settings row from its
// catalogue on each platform. Browser-only answers exercise other systems without installing
// anything or opening a system dialog. The optional CLI reference behind a row's i is not a
// set-up instruction; neither are sign-in's optional launch command or a terminal's access grant.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Page, Request } from "playwright";
import * as ts from "typescript/unstable/ast";
import { API, type Program } from "typescript/unstable/sync";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { restoredLine } from "../../../apps/web/src/defaultAppWords.ts";
import { keysHere } from "../../../apps/web/src/keysHere.ts";
import { pictureNotReadWords } from "../../../packages/core/src/capture/read/picture-capture.ts";
import { noReaderWords } from "../../../packages/core/src/capture/read/picture-reader.ts";
import { setUpStep } from "../../../packages/core/src/commands/set-up-step.ts";
import { readFeatures } from "../../../packages/core/src/features.ts";
import { type Here, namesFor } from "../../../packages/core/src/platform/names.ts";
import { CATALOGUE, lineOf, present } from "../../../packages/core/src/settings/catalogue.ts";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const ROOT = join(import.meta.dirname, "../../..");
const systems = [
  { here: "mac", browser: "MacIntel", node: "darwin" },
  { here: "linux", browser: "Linux x86_64", node: "linux" },
  { here: "windows", browser: "Win32", node: "win32" },
] as const;
const SETUP =
  /set[ -]?up|setting (?:it|up)|install|to (?:choose|connect|enable)|(?:allow|open|choose|turn on).*(?:settings|finder|file manager|explorer)|safe address/i;
const TERMINAL_STEP =
  /\bterminal\b|\bpowershell\b|\bxcode-select\b|\bpompom (?:doctor|init|notifier install)\b|\b(?:brew|apt-get|sudo)\s/i;
const FOREIGN: Record<Here, RegExp> = {
  mac: /\b(?:PowerShell|File Explorer|Start menu|apt-get|xdg-mime)\b|Windows' Settings/i,
  linux:
    /\b(?:Finder|Get Info|File Explorer|Start menu|PowerShell|xcode-select)\b|Windows' Settings/i,
  windows: /\b(?:Finder|Get Info|your file manager|the Dock|apt-get|xdg-mime|xcode-select)\b/i,
};
// Reopening a closed outside-file grant is a launch instruction, not installation.
// Keep it in the platform inventory, but leave its optional CLI launch to the sign-in/open checks.
const isSetup = (text: string) =>
  SETUP.test(text) && !/can no longer open this file: it was closed/i.test(text);
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
// A file manager's Open With menu (Windows writes "Open with"), by its name with a capital O, so
// the plain words "open with Pompom" (Install as an app on a Mac, d-webapp-mac) are not taken for it.
const OPEN_WITH_MENU = /\bOpen [Ww]ith\b/;
function checkWords(words: string, here: Here, at: string, setup = true) {
  expect.soft(words, `${at} [${here}]: another platform's instructions`).not.toMatch(FOREIGN[here]);
  if (here === "mac")
    expect
      .soft(words, `${at} [mac]: another platform's Open With menu`)
      .not.toMatch(OPEN_WITH_MENU);
  if (here === "mac" && setup)
    expect
      .soft(words, `${at} [mac]: set-up sends the person to the terminal`)
      .not.toMatch(TERMINAL_STEP);
}

/**
 * A row's words as a set-up step reads them: without the panel behind its "i" that says where the
 * setting is kept and its terminal command, which answers "how else", not a set-up step (where-kept,
 * a-a16); its tip is checked on its own above.
 * A set-up line of the row that names the terminal still fails.
 */
async function setUpWords(row: import("playwright").Locator): Promise<string> {
  // Read from a copy laid out beside the row for that moment, so its words break as the row's do.
  const text = await row.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    for (const where of copy.querySelectorAll(".settings-where")) where.remove();
    el.after(copy);
    const words = copy.innerText;
    copy.remove();
    return words;
  });
  return clean(text);
}

/** Resolve only platform expressions; unknown state keeps BOTH branches in the inventory. */
function platformValue(n: ts.Node, here: Here): string | boolean | undefined {
  if (ts.isParenthesizedExpression(n)) return platformValue(n.expression, here);
  if (ts.isStringLiteral(n)) return n.text;
  if (ts.isIdentifier(n)) {
    if (["mac", "IS_MAC"].includes(n.text)) return here === "mac";
    if (n.text === "windows") return here === "windows";
    if (["here", "HERE"].includes(n.text)) return here;
  }
  if (ts.isPropertyAccessExpression(n) && /^(?:names|NAMES)\.here$/.test(n.getText())) return here;
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
    const value = platformValue(n.operand, here);
    return typeof value === "boolean" ? !value : undefined;
  }
  if (ts.isBinaryExpression(n)) {
    const a = platformValue(n.left, here),
      b = platformValue(n.right, here);
    if (a === undefined || b === undefined) return undefined;
    if (n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) return a === b;
    if (n.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) return a !== b;
    if (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return Boolean(a && b);
    if (n.operatorToken.kind === ts.SyntaxKind.BarBarToken) return Boolean(a || b);
  }
  return undefined;
}

/** Text, not code or comments. JSX children stay together, including text split by <code>. */
function words(n: ts.Node, here: Here): string {
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n))
    return n.text;
  if (ts.isJsxExpression(n)) return n.expression ? words(n.expression, here) : "";
  if (ts.isJsxElement(n) || ts.isJsxFragment(n))
    return n.children.map((c) => words(c, here)).join(" ");
  if (ts.isJsxSelfClosingElement(n)) {
    return n.attributes.properties
      .flatMap((p) =>
        ts.isJsxAttribute(p) && p.name.getText() === "text" && p.initializer
          ? [words(p.initializer, here)]
          : [],
      )
      .join(" ");
  }
  if (ts.isConditionalExpression(n)) {
    const value = platformValue(n.condition, here);
    return value === undefined
      ? `${words(n.whenTrue, here)} ${words(n.whenFalse, here)}`
      : words(value ? n.whenTrue : n.whenFalse, here);
  }
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return platformValue(n.left, here) === false ? "" : words(n.right, here);
  if (ts.isTemplateExpression(n))
    return (
      n.head.text + n.templateSpans.map((s) => words(s.expression, here) + s.literal.text).join("")
    );
  if (ts.isPropertyAccessExpression(n) && /^(?:names|NAMES)\./.test(n.getText())) {
    const key = n.name.text as keyof ReturnType<typeof namesFor>;
    return namesFor(here)[key] ?? `{${n.getText()}}`;
  }
  return `{${n.getText()}}`;
}

function reachable(n: ts.Node, here: Here): boolean {
  for (let child = n, p = n.parent; p; child = p, p = p.parent) {
    if (ts.isConditionalExpression(p)) {
      const value = platformValue(p.condition, here);
      if ((value === true && child === p.whenFalse) || (value === false && child === p.whenTrue))
        return false;
    }
    if (
      ts.isBinaryExpression(p) &&
      p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      child === p.right &&
      platformValue(p.left, here) === false
    )
      return false;
    if (ts.isIfStatement(p)) {
      const value = platformValue(p.expression, here);
      if (
        (value === true && child === p.elseStatement) ||
        (value === false && child === p.thenStatement)
      )
        return false;
    }
  }
  return true;
}

interface CopyPlace {
  at: string;
  text: Record<Here, string>;
  platforms: Here[];
  branched: boolean;
}
function sourcePlaces(program: Program, dir = join(ROOT, "apps/web/src")): CopyPlace[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) return sourcePlaces(program, file);
    if (!/\.tsx?$/.test(entry.name) || /\.test\./.test(entry.name)) return [];
    const sf = program.getSourceFile(file);
    if (!sf) throw new Error(`K2 could not parse ${file}`);
    const found: CopyPlace[] = [];
    const walk = (n: ts.Node) => {
      const paragraph = ts.isJsxElement(n) && n.openingElement.tagName.getText() === "p";
      const literal =
        ts.isStringLiteral(n) ||
        ts.isNoSubstitutionTemplateLiteral(n) ||
        ts.isTemplateExpression(n) ||
        ts.isJsxText(n);
      const help = paragraph && /(?:help|tip|instruction)/i.test(n.openingElement.getText());
      if (ts.isStringLiteral(n) && ts.isLiteralTypeNode(n.parent)) return;
      for (let parent = n.parent; parent; parent = parent.parent) {
        if (
          ts.isJsxAttribute(parent) &&
          !["text", "title", "aria-label"].includes(parent.name.getText())
        )
          return;
      }
      if (
        ts.isStringLiteral(n) &&
        ts.isCallExpression(n.parent) &&
        n.parent.arguments[0] === n &&
        /^(?:call|act)$/.test(n.parent.expression.getText())
      )
        return;
      if (paragraph || literal) {
        const text = Object.fromEntries(
          systems.map(({ here }) => [here, clean(words(n, here))]),
        ) as Record<Here, string>;
        if (help || Object.values(text).some((s) => /\s/.test(s) && SETUP.test(s))) {
          const platforms = systems.map((s) => s.here).filter((here) => reachable(n, here));
          // SafeAddress's offer is Windows-only, gated by the server's `https offer`, not a
          // navigator branch. OnThisMac is mounted only by the Mac's Spotlight result section.
          const gated: Here[] =
            entry.name === "SafeAddress.tsx"
              ? ["windows"]
              : entry.name === "OnThisMac.tsx"
                ? ["mac"]
                : platforms;
          found.push({
            at: `${relative(ROOT, file)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`,
            text,
            platforms: platforms.filter((p) => gated.includes(p)),
            branched:
              platforms.length < 3 || new Set(Object.values(text)).size > 1 || gated !== platforms,
          });
          if (paragraph || ts.isTemplateExpression(n)) return;
        }
      }
      n.forEachChild(walk);
    };
    walk(sf);
    return found;
  });
}
function discover() {
  const api = new API({ cwd: ROOT });
  try {
    const config = join(ROOT, "apps/web/tsconfig.json");
    const snapshot = api.updateSnapshot({ openProjects: [config] });
    try {
      const project = snapshot.getProject(config);
      if (!project) throw new Error("K2 could not open the web source project");
      return sourcePlaces(project.program);
    } finally {
      snapshot.dispose();
    }
  } finally {
    api.close();
  }
}
const inventory = discover();
/** Follow command reads and React's settle signal, never all requests or a timed sleep. */
function pendingReads(page: Page) {
  const pending = new Set<Request>();
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/api/")) pending.add(r);
  });
  page.on("requestfinished", (r) => pending.delete(r));
  page.on("requestfailed", (r) => pending.delete(r));
  // A read the old document started may never report again once a new one commits.
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) pending.clear();
  });
  // Each read is awaited once and then let go: a read cut off may never report finished or failed
  // (K1's 90 s hang, 30 November 2026). A read that never answers fails by name within 20 s.
  return async () => {
    await settled(page);
    for (let round = 0; pending.size; round++) {
      const now = [...pending];
      const names = now.map((r) => new URL(r.url()).pathname).join(", ");
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(
          now.map(async (r) => {
            await (await r.response())?.finished();
            pending.delete(r);
          }),
        ),
        new Promise<never>((_, fail) => {
          timer = setTimeout(() => fail(new Error(`K2 reads stuck 20 s: ${names}`)), 20_000);
        }),
      ]).finally(() => clearTimeout(timer));
      await settled(page);
    }
  };
}

// Independent wording requirements, rather than expecting the same helper's output as an oracle.
const choose: Record<Here, RegExp> = {
  mac: /Get Info.*Markdown file.*Finder/,
  linux: /Open With.*Markdown file.*file manager/,
  windows: /Windows' Settings.*Default apps/,
};
const appNames = ["Text Editor", "文字编辑器", "Editor 编辑器"];

describe("K2: every set-up and help line uses this system's own way", () => {
  test("discovers web copy, retaining platform branches and unscreened state branches", () => {
    expect(inventory.length).toBeGreaterThan(0);
    for (const { here } of systems) {
      const entries = CATALOGUE.filter(
        (e) =>
          e.kind === "row" &&
          present(e, { pieces: readFeatures({}), mac: here === "mac", ownInstall: true }),
      );
      console.info(
        `K2 catalogue ${here}: ${entries.length} rows: ${entries.map((e) => e.id).join(", ")}`,
      );
    }
    for (const p of inventory)
      for (const here of p.platforms) {
        const text = p.text[here];
        if (!text) continue;
        // Common help may describe other systems (an import from Apple Notes, for example).
        // Foreign system names are checked in resolved platform branches and in the rendered rows.
        if (p.branched) checkWords(text, here, p.at, isSetup(text));
        else if (here === "mac" && isSetup(text))
          expect
            .soft(text, `${p.at} [mac]: set-up sends the person to the terminal`)
            .not.toMatch(TERMINAL_STEP);
      }
    console.info(
      `K2 source: ${inventory.length} places (${inventory.filter((p) => p.branched).length} platform-dependent): ${inventory.map((p) => p.at).join(", ")}`,
    );
  });

  test("core's set-up lines, on each system whatever this computer is", () => {
    // Lines the server writes depend on the system it runs on, so the browser runs see only this
    // computer's: each is read here for every system by the system argument its helper takes.
    for (const { here, node } of systems) {
      checkWords(noReaderWords(node), here, `picture-reader/no-reader/${here}`, true);
      const card = pictureNotReadWords(null, { platform: node, reader: false });
      if (card) checkWords(card, here, `capture-card/no-reader/${here}`, true);
    }
  });

  test("shared set-up and restore wording in English, Chinese and mixed text", () => {
    for (const system of systems) {
      const { here } = system;
      for (const tools of [false, true]) {
        const text = setUpStep(system.node, () => tools, "page");
        checkWords(text, here, `setUpStep/tools-${tools}`);
        if (here === "mac")
          expect(text).toContain("Open a file or folder on this Mac… under Opened before on Desk");
        else expect(text).toContain("To set it up, run pompom doctor --fix in a terminal.");
      }
      // Restore's help carries an app's own name; English, Chinese and mixed text stay intact.
      for (const app of appNames)
        for (const result of ["not installed", "none recorded"] as const) {
          const text = restoredLine([{ type: "text/markdown", result, app }], namesFor(here));
          checkWords(text, here, `Settings/default-app/restore-${result}/${app}`);
          expect(text).toMatch(choose[here]);
          if (result === "not installed") expect(text).toContain(app);
        }
    }
  });

  test("key names in web copy are this system's: Cmd and Option only through keysHere or a Mac branch", () => {
    // The user's Windows check (8 December 2026): the bar said "Cmd K" on Windows. A key written the
    // Mac way is shown through keysHere (apps/web/src/keysHere.ts), which says Ctrl and Alt
    // elsewhere; a key field ("key:", "keys:", the block menu's KEYS) is turned at its one render.
    const src = join(ROOT, "apps/web/src");
    const files = (readdirSync(src, { recursive: true }) as string[]).filter(
      (f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && f !== "pageKeys.ts",
    );
    const fixed: string[] = [];
    for (const f of files)
      for (const [i, line, before = ""] of readFileSync(join(src, f), "utf8")
        .split("\n")
        .map((l, i, all) => [i, l, all[i - 1]] as const)) {
        if (/^\s*(?:\/\/|\*|\/\*|\{\/\*)/.test(line) || !/\b(?:Cmd|Option)[- ]\S/.test(line))
          continue;
        if (
          /keysHere\($/.test(before.trim()) ||
          /keysHere\(|\b(?:MAC|mac|IS_MAC|isMac\(\))\s*\?|\bmac:\s|\b(?:key|keys|top|bottom):\s*"/.test(
            line,
          )
        )
          continue;
        fixed.push(`${f}:${i + 1}: ${line.trim()}`);
      }
    expect(fixed, "a Mac key name shown as written on every system").toEqual([]);
  });

  describe("Settings in the browser", () => {
    let h: Harness;
    beforeAll(async () => {
      h = await startHarness();
    }, 180_000);
    afterAll(async () => {
      await h?.close();
    });

    for (const system of systems)
      test(`${system.here}: every Settings row, including its help and set-up states`, async () => {
        const { page, problems } = await watchedPage(h);
        const ready = pendingReads(page);
        const { here } = system;
        const features = readFeatures({});
        let status: {
          types: { ext: string; type: string; pompom: boolean; app?: string }[];
          notReady?: string;
        } = {
          types: [],
          notReady: setUpStep(system.node, () => false, "page"),
        };
        // The browser itself reports the system (an init script's navigator.platform did not hold).
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setUserAgentOverride", {
          userAgent: await page.evaluate(() => navigator.userAgent),
          platform: system.browser,
        });
        await page.route("**/api/default-app/status", (route) => route.fulfill({ json: status }));
        const refusal =
          "Pompom could not open Windows Settings. Open Settings, then Apps, then Default apps, and choose the app for Markdown files there.";
        let refused = false;
        await page.route("**/api/default-app/set", (route) =>
          refused
            ? route.fulfill({
                status: 409,
                json: { error: { code: "refused", message: refusal } },
              })
            : route.fulfill({ json: { set: [], failed: [], settings: true } }),
        );
        await page.route("**/api/update/status", (route) =>
          route.fulfill({ json: { updates: false, own: true, version: "0.0.0-k2" } }),
        );
        try {
          await page.goto(`${h.server.url}/#/settings`);
          // A new site's first document can be read before the override reaches its process; reload in it.
          await page.reload();
          await page.waitForFunction(() => "pompomSettled" in window);
          await ready();
          // The bar's key in this system's own names (Windows check, 8 December 2026).
          expect(
            await page.locator(".command-bar kbd").textContent(),
            `${here}: the bar's key`,
          ).toBe(here === "mac" ? "Cmd K" : "Ctrl K");
          const expected = CATALOGUE.filter(
            (e) =>
              e.kind === "row" &&
              present(e, { pieces: features, mac: here === "mac", ownInstall: true }),
          );
          const rows = page.locator(".settings-item[data-setting-id]");
          await expect.poll(() => rows.count()).toBe(expected.length);
          const ids = await rows.evaluateAll((els) =>
            els.map((e) => e.getAttribute("data-setting-id")).sort(),
          );
          expect(ids, `${here}: every catalogue row reached`).toEqual(
            expected.map((e) => e.id).sort(),
          );
          // Open all existing i controls once; read their extra tip, but not the optional CLI reference.
          await page
            .locator('.settings-where-toggle[aria-expanded="false"]')
            .evaluateAll((buttons) => {
              for (const button of buttons) (button as HTMLButtonElement).click();
            });
          await ready();
          if (process.env.K2_SHOTS) {
            const shots = process.env.K2_SHOTS;
            for (const colorScheme of ["light", "dark"] as const) {
              await page.emulateMedia({ colorScheme });
              await page
                .locator('.settings-item[data-setting-id="picture-reader"]')
                .screenshot({ path: join(shots, `picture-reader-${here}-${colorScheme}.png`) });
            }
            await page.emulateMedia({ colorScheme: "light" });
          }
          for (const entry of expected) {
            const row = page.locator(`.settings-item[data-setting-id="${entry.id}"]`);
            const description = clean(await row.locator(".settings-item-line").innerText());
            // Keys as this system names them: Cmd and Option on a Mac, Ctrl and Alt elsewhere.
            expect(description, `${here}/${entry.id}: description present`).toBe(
              keysHere(lineOf(entry, here === "mac"), here === "mac"),
            );
            // A sentence true on a Mac alone is never read on Windows or Linux.
            if (entry.onMac)
              expect(
                description.includes(entry.onMac),
                `${here}/${entry.id}: the Mac's sentence`,
              ).toBe(here === "mac");
            const texts = await row
              .locator(".settings-item-state, .settings-help, .settings-state, .settings-where-tip")
              .allTextContents();
            for (const [i, text] of [description, ...texts].entries())
              checkWords(clean(text), here, `Settings/${entry.id}/help-${i}`, isSetup(text));
          }
          const defaultRow = page.locator('[data-setting-id="default-app"]');
          for (const tools of [false, true]) {
            status = { types: [], notReady: setUpStep(system.node, () => tools, "page") };
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await expect
              .poll(() => defaultRow.locator(".settings-item-state").textContent())
              .toBe(status.notReady);
            const text = await setUpWords(defaultRow);
            checkWords(text, here, `Settings/default-app/tools-${tools}`);
            if (here === "mac")
              expect(text).toContain(
                "Open a file or folder on this Mac… under Opened before on Desk",
              );
            else expect(text).toContain("To set it up, run pompom doctor --fix in a terminal.");
            expect(
              await defaultRow.getByRole("button", { name: "Use Pompom", exact: true }).count(),
            ).toBe(0);
          }
          // Back again at the end, so each line the button leaves is seen to go when the choice changes.
          for (const [at, pompom] of [false, true, false].entries()) {
            status = {
              types: [
                {
                  ext: "md",
                  type: "text/markdown",
                  pompom,
                  app: pompom ? "Pompom" : "Text Editor",
                },
              ],
            };
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await expect
              .poll(() => defaultRow.locator(".settings-item-state").textContent())
              .toBe(
                pompom
                  ? "Pompom opens them now."
                  : here === "windows"
                    ? "Right now another app does."
                    : "Right now Text Editor does.",
              );
            // The line the button left goes once the choice has changed, one paint after the row says so.
            if (here === "windows")
              await expect
                .poll(() => setUpWords(defaultRow))
                .not.toMatch(/Opening Windows Settings|could not open Windows Settings/);
            const text = await setUpWords(defaultRow);
            checkWords(text, here, `Settings/default-app/installed-${pompom}`);
            if (here === "windows") {
              expect(
                await defaultRow
                  .getByRole("button", { name: "Open Settings", exact: true })
                  .count(),
              ).toBe(1);
              expect(text).toMatch(/choose.*(?:Settings|Markdown files)/);
              // Nothing tells Pompom whether Windows' window came, so the line never says it did,
              // and it gives the way there by hand (11 December 2026).
              await defaultRow.getByRole("button", { name: "Open Settings", exact: true }).click();
              await expect
                .poll(async () => clean(await defaultRow.innerText()))
                .toContain(
                  `Opening Windows Settings: choose ${pompom ? "another app" : "Pompom"} for Markdown files there. It may open behind this window, so check the taskbar. If it isn't there, open Settings, then Apps, then Default apps.`,
                );
              checkWords(clean(await defaultRow.innerText()), here, "Settings/default-app/opening");
              // Refused, on the second round: said so, with the way by hand, and the next round
              // sees that line go too.
              if (at === 1) {
                refused = true;
                await defaultRow
                  .getByRole("button", { name: "Open Settings", exact: true })
                  .click();
                await expect
                  .poll(async () => clean(await defaultRow.innerText()))
                  .toContain(refusal);
                expect(clean(await defaultRow.innerText())).not.toContain(
                  "Opening Windows Settings",
                );
                refused = false;
              }
            } else if (pompom) expect(text).toMatch(choose[here]);
            else
              expect(
                await defaultRow.getByRole("button", { name: "Use Pompom", exact: true }).count(),
              ).toBe(1);
          }
          // A clean Mac gives Pompom .md and .markdown by itself, and not .mdown and .mkd: the row
          // names what is left, so Use Pompom beside it does not contradict it (18 December 2026).
          status = {
            types: ["md", "markdown", "mdown", "mkd"].map((ext, i) => ({
              ext,
              type: `kind.${ext}`,
              pompom: i < 2,
              ...(i < 2 ? {} : { app: "Text Editor" }),
            })),
          };
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await expect
            .poll(() => defaultRow.locator(".settings-item-state").textContent())
            .toBe(
              `Pompom opens .md and .markdown files now. .mdown and .mkd files ${here === "windows" ? "do not open in Pompom yet" : "open in Text Editor"}.`,
            );
          const some = await setUpWords(defaultRow);
          checkWords(some, here, "Settings/default-app/some-kinds");
          // Nothing in the row speaks as if every kind were Pompom's.
          expect(some).not.toMatch(/No app opened them before|To use another app/);
          if (here !== "windows")
            expect(
              await defaultRow.getByRole("button", { name: "Use Pompom", exact: true }).count(),
            ).toBe(1);
          if (process.env.K2_SHOTS)
            for (const pompom of [false, true]) {
              status = {
                types: [{ ext: "md", type: "md", pompom, app: pompom ? "Pompom" : "Text Editor" }],
              };
              await page.evaluate(() => window.dispatchEvent(new Event("focus")));
              await expect
                .poll(() => defaultRow.locator(".settings-item-state").textContent())
                .toContain(pompom ? "Pompom" : "Right now");
              if (here === "windows")
                await defaultRow.getByRole("button", { name: "Open Settings" }).click();
              for (const colorScheme of ["light", "dark"] as const) {
                await page.emulateMedia({ colorScheme });
                await defaultRow.screenshot({
                  path: join(
                    process.env.K2_SHOTS,
                    `default-app-${here}-${pompom ? "pompom" : "other"}-${colorScheme}.png`,
                  ),
                });
              }
              await page.emulateMedia({ colorScheme: "light" });
            }
          console.info(`K2 ${here}: ${ids.length} Settings rows: ${ids.join(", ")}`);
          // On Windows, the one refusal this test gave, as the page's reply and the console's line.
          expect(problems).toEqual(
            here === "windows"
              ? [
                  `status 409: ${h.server.url}/api/default-app/set`,
                  "console: Failed to load resource: the server responded with a status of 409 (Conflict)",
                ]
              : [],
          );
        } finally {
          await page.close();
        }
      });
  });
});
