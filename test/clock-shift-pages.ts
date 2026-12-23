// The pages' half of test/clock-shift.mjs: when a run is on another day (scripts/test-on-day.sh),
// every browser a test launches gives its pages the same shifted clock and time zone as the
// server, so a page and Pompom agree on what today is. Only Date moves, as in Node; a test that
// drives page.clock itself still wins. Workers (dedicated, shared, service) keep the real clock:
// none of Pompom's works out a day today; a test that needs one shifted sets its own. Loaded by test/setup.ts only when POMPOM_TEST_NOW is set.
import { type Browser, type BrowserContext, type BrowserType, chromium, webkit } from "playwright";

const target = process.env.POMPOM_TEST_NOW;
const at = Number(process.env.POMPOM_TEST_NOW_AT);
const zone = process.env.TZ;

// Plain JavaScript, as in test/clock-shift.mjs, given to each page as its own script (not a
// function's source: a transpiled one may call helpers the page does not have, and the page's
// Content Security Policy refuses eval).
const shift = (offset: number) => `(() => {
  const RealDate = Date;
  const now = () => RealDate.now() + ${offset};
  function ShiftedDate(...args) {
    if (!new.target) return new RealDate(now()).toString();
    return Reflect.construct(RealDate, args.length === 0 ? [now()] : args, new.target);
  }
  ShiftedDate.prototype = RealDate.prototype;
  ShiftedDate.now = now;
  ShiftedDate.parse = RealDate.parse;
  ShiftedDate.UTC = RealDate.UTC;
  Object.defineProperty(ShiftedDate, "name", { value: "Date" });
  Object.defineProperty(ShiftedDate, "length", { value: 7 });
  Object.defineProperty(RealDate.prototype, "constructor", { value: ShiftedDate, writable: true, configurable: true });
  globalThis.Date = ShiftedDate;
})();`;

// Each context is shifted once, and each browser type wrapped once: Playwright's browser.newPage
// makes its context through browser.newContext, which is wrapped too, and Vitest may load this
// file again for the next test file while Playwright stays loaded. A second script shifts the
// page's Date again (a month ahead of Node on 31 December 2026: the page and the server disagreed
// on today, private run notes). Marked on the objects, so every copy of this file sees it.
const mark = Symbol.for("pompom.clockShift");
type Marked = { [mark]?: true };

async function onShiftedDay(context: BrowserContext): Promise<BrowserContext> {
  if ((context as Marked)[mark]) return context;
  (context as Marked)[mark] = true;
  // The same offset as Node's (test/clock-shift.mjs), so pages and processes share one timeline.
  await context.addInitScript({ content: shift(new Date(target as string).getTime() - at) });
  return context;
}

function wrapBrowser(browser: Browser): Browser {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) =>
    onShiftedDay(await newContext({ timezoneId: zone, ...options }));
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (options) => {
    const page = await newPage({ timezoneId: zone, ...options });
    await onShiftedDay(page.context());
    return page;
  };
  return browser;
}

function wrapType(type: BrowserType) {
  if ((type as Marked)[mark]) return;
  (type as Marked)[mark] = true;
  const launch = type.launch.bind(type);
  type.launch = async (options) => wrapBrowser(await launch(options));
  const persistent = type.launchPersistentContext.bind(type);
  type.launchPersistentContext = async (dir, options) =>
    onShiftedDay(await persistent(dir, { timezoneId: zone, ...options }));
}

if (target && at) {
  wrapType(chromium);
  wrapType(webkit);
}
