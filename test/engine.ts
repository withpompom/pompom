// Which browser engine the editing and rendering suites drive (the Dock app's WebKit gate,
// docs/dock-app-plan.md step 1). Chromium by default; POMPOM_ENGINE=webkit runs the same suites in
// Playwright's WebKit, the engine of Safari and of Pompom's own window on a Mac.
//
// Two things Playwright's WebKit cannot do are handled here, once, rather than in each test:
// - An input method's composition is driven through Chromium's own protocol (CDP), which WebKit
//   lacks. A test that asks for it is skipped in WebKit, saying why; Chinese input in the WebKit
//   window is checked by hand in the real helper (the plan's card 2).
// - WebKit's Playwright grants no clipboard permission. In WebKit the page's copies are kept by a
//   small recorder (what Pompom put on the clipboard, through a copy event or the Clipboard API,
//   pictures included), and the suites read that instead of the system clipboard.
import { type Browser, type BrowserContext, chromium, webkit } from "playwright";
import { beforeEach, type TestContext } from "vitest";

export type Engine = "chromium" | "webkit";
export const ENGINE: Engine = process.env.POMPOM_ENGINE === "webkit" ? "webkit" : "chromium";
export const WEBKIT = ENGINE === "webkit";

let current: TestContext | undefined;
beforeEach((ctx) => {
  current = ctx;
});

/** Skips the running test in WebKit with the reason; does nothing in Chromium. */
export function chromiumOnly(reason: string): void {
  if (!WEBKIT) return;
  if (!current) throw new Error(`Needs Chromium: ${reason}`);
  current.skip(`Chromium only: ${reason}`);
}

const CLIPBOARD = new Set(["clipboard-read", "clipboard-write"]);

/** The recorder of what the page copies, for WebKit (above). */
function recordCopies(): void {
  const w = window as unknown as { __pompomCopied?: string };
  w.__pompomCopied = "";
  // What the page last wrote, as items, so a test can read back a picture's types too (read() is
  // refused without the permission WebKit's Playwright cannot grant).
  const items = window as unknown as { __pompomCopiedItems?: ClipboardItem[] };
  const textItem = (text: string) =>
    typeof ClipboardItem === "function"
      ? [new ClipboardItem({ "text/plain": new Blob([text], { type: "text/plain" }) })]
      : [];
  const copied = (text: string) => {
    w.__pompomCopied = text;
    items.__pompomCopiedItems = textItem(text);
  };
  // Last in the bubbling order, so it sees what Pompom's own handler set.
  window.addEventListener("copy", (e) => {
    const text = e.clipboardData?.getData("text/plain");
    if (text) copied(text);
  });
  window.addEventListener("cut", (e) => {
    const text = e.clipboardData?.getData("text/plain");
    if (text) copied(text);
  });
  const clip = navigator.clipboard;
  if (!clip) return;
  const writeText = clip.writeText?.bind(clip);
  clip.writeText = async (text: string) => {
    copied(text);
    try {
      await writeText?.(text);
    } catch {
      // No permission in WebKit's Playwright: the recorder keeps it.
    }
  };
  const write = clip.write?.bind(clip);
  clip.write = async (written: ClipboardItem[]) => {
    // A type this engine would refuse is refused here too, so the recorder never holds what Safari
    // would not put on the clipboard (a JPEG, say): only the missing permission is stood in for.
    // Where the engine has no ClipboardItem.supports, the types are not checked here.
    const supports = (ClipboardItem as unknown as { supports?: (t: string) => boolean }).supports;
    for (const item of written)
      for (const type of item.types)
        if (supports && !supports(type))
          throw new DOMException(`${type} is not supported on the clipboard`, "NotAllowedError");
    items.__pompomCopiedItems = [...written];
    for (const item of written)
      if (item.types.includes("text/plain"))
        w.__pompomCopied = await (await item.getType("text/plain")).text();
    try {
      await write?.(written);
    } catch {
      // As above.
    }
  };
  clip.readText = async () => w.__pompomCopied ?? "";
  clip.read = async () => items.__pompomCopiedItems ?? [];
}

/** Fits a context to the engine: in WebKit no clipboard permission is asked for, and copies are recorded. */
async function fitToEngine(context: BrowserContext): Promise<BrowserContext> {
  if (!WEBKIT) return context;
  const grant = context.grantPermissions.bind(context);
  context.grantPermissions = async (permissions, options) => {
    const rest = permissions.filter((p) => !CLIPBOARD.has(p));
    if (rest.length) await grant(rest, options);
  };
  context.newCDPSession = async () => {
    chromiumOnly("an input method's composition is driven through Chromium's protocol (CDP)");
    throw new Error("unreachable");
  };
  await context.addInitScript(recordCopies);
  return context;
}

/** Launches the engine; every context the browser makes is fitted to it (above). */
export async function launchEngine(): Promise<Browser> {
  const browser = await (WEBKIT ? webkit : chromium).launch();
  if (!WEBKIT) return browser;
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => fitToEngine(await newContext(options));
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (options) => {
    const page = await newPage(options);
    await fitToEngine(page.context());
    return page;
  };
  return browser;
}
