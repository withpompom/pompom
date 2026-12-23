// Mermaid is loaded only when a note has a diagram. Strict mode: no scripts, no clicks, no HTML labels.
// The renderer has already refused diagrams that load images or change these settings; what Mermaid
// draws is cleaned once more, as SVG only, before it is put on the page.
//
// Diagrams are drawn in Pompom's own look (design/README.md, "Diagrams"), in the theme on screen,
// and drawn again when the theme changes, with no reload. The printout is always light, as paper.

import DOMPurify from "dompurify";
import { aheadLoop, type Drawn } from "./aheadLoop.ts";
import { reloadForUpdate } from "./api.ts";

type Mermaid = typeof import("mermaid").default;
export type Shade = "light" | "dark";

const INK = "#16181d";
const NIGHT_INK = "#e8e6e1";

/**
 * Pompom's look for each theme: soft tinted boxes, ink lines and words at full contrast, notes in a
 * quiet warm tint, a calm dark. Card, ink and line match the tokens in styles.css; the tints are the
 * diagrams' own.
 */
const LOOK: Record<Shade, Record<string, string | boolean>> = {
  light: {
    darkMode: false,
    background: "#ffffff",
    // A shadow no deeper than a card's; none at night, where a pale one glows.
    dropShadow: "drop-shadow(0px 1px 1px rgba(22, 24, 29, 0.08))",
    // Boxes: a soft blue-grey tint, a quiet border, ink words.
    primaryColor: "#eef1f7",
    primaryBorderColor: "#8c93a3",
    primaryTextColor: INK,
    secondaryColor: "#f4efe6",
    secondaryBorderColor: "#a59a86",
    secondaryTextColor: INK,
    tertiaryColor: "#f2f3f5",
    tertiaryBorderColor: "#b4b9c4",
    tertiaryTextColor: INK,
    mainBkg: "#eef1f7",
    nodeBorder: "#8c93a3",
    nodeTextColor: INK,
    textColor: INK,
    titleColor: INK,
    lineColor: INK,
    defaultLinkColor: INK,
    edgeLabelBackground: "#ffffff",
    clusterBkg: "#f6f7f9",
    clusterBorder: "#c3c8d2",
    // Sequence diagrams.
    actorBkg: "#eef1f7",
    actorBorder: "#8c93a3",
    actorTextColor: INK,
    actorLineColor: "#a5abb8",
    signalColor: INK,
    signalTextColor: INK,
    labelBoxBkgColor: "#f2f3f5",
    labelBoxBorderColor: "#b4b9c4",
    labelTextColor: INK,
    loopTextColor: INK,
    activationBkgColor: "#e2e7f2",
    activationBorderColor: "#8c93a3",
    sequenceNumberColor: "#ffffff",
    // Notes: a quiet warm tint.
    noteBkgColor: "#fbf5e1",
    noteBorderColor: "#d6c48c",
    noteTextColor: INK,
    // State and class diagrams.
    labelColor: INK,
    altBackground: "#f6f7f9",
    compositeBackground: "#f6f7f9",
    compositeTitleBackground: "#eef1f7",
    transitionColor: INK,
    transitionLabelColor: INK,
    stateLabelColor: INK,
    stateBkg: "#eef1f7",
    specialStateColor: INK,
    innerEndBackground: INK,
    classText: INK,
    // Gantt charts.
    sectionBkgColor: "#f2f3f5",
    altSectionBkgColor: "#ffffff",
    sectionBkgColor2: "#f6f7f9",
    gridColor: "#d9dce3",
    taskBkgColor: "#dfe5f2",
    taskBorderColor: "#8c93a3",
    taskTextColor: INK,
    taskTextLightColor: INK,
    taskTextDarkColor: INK,
    taskTextOutsideColor: INK,
    taskTextClickableColor: INK,
    activeTaskBkgColor: "#c9d3ee",
    activeTaskBorderColor: "#2f4fd0",
    doneTaskBkgColor: "#e4e6ea",
    doneTaskBorderColor: "#a5abb8",
    critBkgColor: "#f3d9dc",
    critBorderColor: "#a23e48",
    todayLineColor: "#a23e48",
    excludeBkgColor: "#f2f3f5",
    // Pie charts: soft tints, ink words on them.
    pie1: "#c9d3f0",
    pie2: "#f2d4b8",
    pie3: "#cfe3c8",
    pie4: "#ecc9d6",
    pie5: "#d9cdee",
    pie6: "#c5e3e0",
    pie7: "#eadfb5",
    pie8: "#d5d8de",
    pie9: "#b8c6e8",
    pie10: "#e8c2a3",
    pie11: "#bcd8b3",
    pie12: "#e2b8c8",
    pieTitleTextColor: INK,
    pieSectionTextColor: INK,
    pieLegendTextColor: INK,
    pieStrokeColor: "#ffffff",
    pieOuterStrokeColor: "#d9dce3",
    pieOpacity: "1",
  },
  dark: {
    darkMode: true,
    background: "#181b21",
    dropShadow: "none",
    primaryColor: "#232935",
    primaryBorderColor: "#7d8596",
    primaryTextColor: NIGHT_INK,
    secondaryColor: "#2c2822",
    secondaryBorderColor: "#857b68",
    secondaryTextColor: NIGHT_INK,
    tertiaryColor: "#1f232b",
    tertiaryBorderColor: "#4a505c",
    tertiaryTextColor: NIGHT_INK,
    mainBkg: "#232935",
    nodeBorder: "#7d8596",
    nodeTextColor: NIGHT_INK,
    textColor: NIGHT_INK,
    titleColor: NIGHT_INK,
    lineColor: NIGHT_INK,
    defaultLinkColor: NIGHT_INK,
    edgeLabelBackground: "#181b21",
    clusterBkg: "#1d2027",
    clusterBorder: "#3a404b",
    actorBkg: "#232935",
    actorBorder: "#7d8596",
    actorTextColor: NIGHT_INK,
    actorLineColor: "#5a6070",
    signalColor: NIGHT_INK,
    signalTextColor: NIGHT_INK,
    labelBoxBkgColor: "#1f232b",
    labelBoxBorderColor: "#4a505c",
    labelTextColor: NIGHT_INK,
    loopTextColor: NIGHT_INK,
    activationBkgColor: "#2b3242",
    activationBorderColor: "#7d8596",
    sequenceNumberColor: "#181b21",
    noteBkgColor: "#2e2a1d",
    noteBorderColor: "#6e6236",
    noteTextColor: NIGHT_INK,
    labelColor: NIGHT_INK,
    altBackground: "#1d2027",
    compositeBackground: "#1d2027",
    compositeTitleBackground: "#232935",
    transitionColor: NIGHT_INK,
    transitionLabelColor: NIGHT_INK,
    stateLabelColor: NIGHT_INK,
    stateBkg: "#232935",
    specialStateColor: NIGHT_INK,
    innerEndBackground: NIGHT_INK,
    classText: NIGHT_INK,
    sectionBkgColor: "#1f232b",
    altSectionBkgColor: "#181b21",
    sectionBkgColor2: "#1d2027",
    gridColor: "#2d323c",
    taskBkgColor: "#2b3242",
    taskBorderColor: "#7d8596",
    taskTextColor: NIGHT_INK,
    taskTextLightColor: NIGHT_INK,
    taskTextDarkColor: NIGHT_INK,
    taskTextOutsideColor: NIGHT_INK,
    taskTextClickableColor: NIGHT_INK,
    activeTaskBkgColor: "#34406a",
    activeTaskBorderColor: "#8fa4ff",
    doneTaskBkgColor: "#262a31",
    doneTaskBorderColor: "#5a6070",
    critBkgColor: "#4a2a2f",
    critBorderColor: "#f08a93",
    todayLineColor: "#f08a93",
    excludeBkgColor: "#1f232b",
    pie1: "#34416b",
    pie2: "#6b4a2e",
    pie3: "#35553a",
    pie4: "#643a4c",
    pie5: "#4c3d6b",
    pie6: "#2f5754",
    pie7: "#5f5530",
    pie8: "#3d434e",
    pie9: "#2a3658",
    pie10: "#5a3d26",
    pie11: "#2c4630",
    pie12: "#53303f",
    pieTitleTextColor: NIGHT_INK,
    pieSectionTextColor: NIGHT_INK,
    pieLegendTextColor: NIGHT_INK,
    pieStrokeColor: "#181b21",
    pieOuterStrokeColor: "#2d323c",
    pieOpacity: "1",
  },
};

const FONT =
  "'IBM Plex Sans', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', 'Noto Sans SC', 'WenQuanYi Micro Hei', 'WenQuanYi Zen Hei', 'Pompom CJK', system-ui, sans-serif";

/** The theme on screen now: the page's choice, or the computer's when it follows it. */
function screenShade(): Shade {
  const t = document.documentElement.dataset.theme;
  if (t === "dark" || t === "light") return t;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
/** The theme a diagram is drawn in: the screen's, but always light in the printout. */
const shadeFor = (node: HTMLElement): Shade =>
  node.closest(".print-copy") ? "light" : screenShade();

let loaded: Promise<Mermaid> | undefined;
/** The theme Mermaid is set up for now. */
let configured: Shade | undefined;

function setUp(mermaid: Mermaid, shade: Shade) {
  if (configured === shade) return;
  configured = shade;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    themeVariables: { ...LOOK[shade], fontFamily: FONT },
    fontFamily: FONT,
    // Labels as SVG text, never HTML.
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    // Settings no diagram may change: these, and how much it may draw (a diagram that asks for
    // more edges than this is refused, rather than hanging the page) and how errors show.
    secure: [
      "secure",
      "securityLevel",
      "startOnLoad",
      "maxTextSize",
      "theme",
      "themeCSS",
      "themeVariables",
      "darkMode",
      "fontFamily",
      "htmlLabels",
      "flowchart",
      "maxEdges",
      "suppressErrorRendering",
    ],
  });
}

/** Each diagram's own source, kept so it can be drawn again in the other theme. */
const sources = new WeakMap<HTMLElement, string>();
/** One drawing at a time across the page: Mermaid's settings are shared by every diagram. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Diagrams drawn on this page, by theme and source: the cleaned SVG under the name it was drawn
 * with, or null for a source that does not parse. A diagram the editor makes again (scrolled back
 * to, a note reopened, drawn ahead) is put in at once at its full size, so the page never moves
 * under the reader as it draws (Windows, 3 December 2026: the slower drawing landed in view).
 */
const kept = new Map<string, { svg: string; id: string } | null>();
const KEPT = 200;
/** Most diagrams the editor draws ahead for one note: half of what the page keeps. */
export const AHEAD_MOST = KEPT / 2;
/** Most the print copy draws ahead: the rest of what the page keeps, so it never pushes out the
 * screen's (C's third review); any more are drawn when printing asks for them. */
export const COPY_AHEAD_MOST = KEPT - AHEAD_MOST;
const keyOf = (shade: Shade, source: string) => `${shade}\n${source}`;

function keep(key: string, value: { svg: string; id: string } | null) {
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value as string);
}

/**
 * A kept drawing under a name of its own (two copies on the page never share their parts' names,
 * which their styles and arrowheads are found by); null when the source does not parse; undefined
 * when it was never drawn in this theme.
 */
function fromKept(shade: Shade, source: string): string | null | undefined {
  const key = keyOf(shade, source);
  const got = kept.get(key);
  if (got === undefined) return undefined;
  keep(key, got);
  if (got === null) return null;
  const id = `pompom-diagram-${++drawn}`;
  // The names are Pompom's own (pompom-diagram-N), never the note's words, so safe in a pattern.
  return got.svg.replace(new RegExp(`${got.id}(?!\\d)`, "g"), id);
}

/** Put a drawing (or the source text of one that does not parse) in its place. */
function putIn(node: HTMLElement, shade: Shade, svg: string | null) {
  if (svg !== null) {
    // Swapped in whole, so a diagram drawn again never flashes its source.
    node.innerHTML = svg;
    node.dataset.diagramTheme = shade;
    // Drawn after all (the drawer came back): the update's line goes.
    if (node.dataset.update) {
      delete node.dataset.update;
      if (node.nextElementSibling?.classList.contains("diagram-update"))
        node.nextElementSibling.remove();
    }
  }
  // Done, drawn or not.
  node.dataset.processed = "true";
}

export function drawDiagrams(root: HTMLElement): Promise<void> {
  const nodes = [...root.querySelectorAll<HTMLElement>("pre.mermaid:not([data-processed])")];
  if (!nodes.length) return Promise.resolve();
  listen();
  const waiting: HTMLElement[] = [];
  for (const node of nodes) {
    if (!sources.has(node)) sources.set(node, (node.textContent ?? "").trim());
    // Drawn before in this theme: in at once, before the page lays it out.
    const shade = shadeFor(node);
    const svg = fromKept(shade, sources.get(node) ?? "");
    if (svg === undefined) waiting.push(node);
    else putIn(node, shade, svg);
  }
  return waiting.length ? enqueue(waiting) : Promise.resolve();
}

function enqueue(nodes: HTMLElement[]): Promise<void> {
  const run = queue.then(() => drawEach(nodes));
  queue = run.catch(() => undefined);
  return run;
}

/** Mermaid, once its labels' font is in: undefined when the drawer could not be fetched. */
async function drawer(): Promise<Mermaid | undefined> {
  loaded ??= import("mermaid").then((m) => m.default);
  let mermaid: Mermaid;
  try {
    mermaid = await loaded;
  } catch {
    // The drawer could not be fetched: Pompom was updated under this page and its old files are
    // gone (14 November 2026). Asked again next time (a network blip passes), the page comes
    // to the new build at rest.
    loaded = undefined;
    return undefined;
  }
  // Mermaid sizes its boxes by measuring the labels, so it draws once their font has loaded (a
  // font loads only when something asks for it, so it is asked for here).
  await Promise.all([
    document.fonts.load("16px 'IBM Plex Sans'"),
    document.fonts.load("bold 16px 'IBM Plex Sans'"),
  ]).catch(() => undefined);
  await document.fonts.ready;
  return mermaid;
}

/**
 * One source drawn in one theme, kept for the page: the cleaned SVG, or null if it does not parse.
 * One at a time, each with a name of its own, measured in a box of mermaid's own on the page rather
 * than where the diagram sits: the same diagram comes out the same size in Reading and in Live
 * Preview, shown or not. (Drawn in place, a diagram in the editor laid out out of sight measured
 * nothing; drawn together, or under names made from the clock, one diagram could take another's
 * measures.)
 */
async function draw(mermaid: Mermaid, shade: Shade, source: string): Promise<string | null> {
  const known = fromKept(shade, source);
  if (known !== undefined) return known;
  // The tests' slower drawer (a Windows PC's pace): each drawing waits this long first, and, for
  // the typing checks, holds the page this long as one long task, as a drawing does.
  const test = globalThis as { __pompomDiagramDelay?: number; __pompomDiagramBusy?: number };
  if (test.__pompomDiagramDelay) await new Promise((r) => setTimeout(r, test.__pompomDiagramDelay));
  if (test.__pompomDiagramBusy) {
    (globalThis as { __pompomDiagramBusyAt?: number[] }).__pompomDiagramBusyAt?.push(
      performance.now(),
    );
    const end = performance.now() + test.__pompomDiagramBusy;
    while (performance.now() < end) {}
  }
  const id = `pompom-diagram-${++drawn}`;
  try {
    setUp(mermaid, shade);
    const { svg } = await mermaid.render(id, source);
    const clean = DOMPurify.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      // Mermaid's own styles, inside its picture.
      ADD_TAGS: ["style"],
    });
    keep(keyOf(shade, source), { svg: clean, id });
    return clean;
  } catch {
    // A diagram that does not parse stays as its source text.
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
    keep(keyOf(shade, source), null);
    return null;
  }
}

async function drawEach(nodes: HTMLElement[]) {
  const mermaid = await drawer();
  if (!mermaid) {
    // Meanwhile each diagram says so in its place, with Reload.
    reloadForUpdate();
    for (const node of nodes) waitForUpdate(node);
    return;
  }
  for (const node of nodes) {
    // Drawn again if the theme changed while it was being drawn (a switch mid-drawing would
    // otherwise leave it in the old theme: the switch saw it as drawn, or not yet drawn).
    for (let tries = 0; tries < 3 && node.isConnected; tries++) {
      const shade = shadeFor(node);
      // Already drawn in this theme (by an earlier turn while this one waited).
      if (node.dataset.processed && node.dataset.diagramTheme === shade) break;
      // Kept as its source text by an earlier turn: it does not parse.
      if (node.dataset.processed && !node.dataset.diagramTheme) break;
      const source = sources.get(node);
      if (source === undefined) break;
      putIn(node, shade, await draw(mermaid, shade, source));
    }
  }
}

/** Whether a diagram's source has been drawn (or found not to parse) in the theme on screen. */
export const drawnAlready = (source: string, shade: Shade = screenShade()) =>
  kept.get(keyOf(shade, source)) !== undefined;

/** Writing quiet this long (no key, no input method's step) before a drawing nobody waits for. */
const QUIET_MS = 2000;
let lastInput = performance.now();
/** A key, an input method's step, or a note opening (it opens ready to write): the quiet starts again. */
export function noteInput() {
  lastInput = performance.now();
}
/** How long until writing has been quiet long enough for a drawing nobody waits for: 0 when it has. */
export const quietWait = () => Math.max(0, QUIET_MS - (performance.now() - lastInput));

/** Idle moments only, as nearly as the browser can tell (Safari has no idle callback). */
export const whenIdle = (run: () => void): (() => void) => {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(() => run());
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 50);
  return () => clearTimeout(id);
};

/**
 * Sources drawn ahead, while nothing else is asked of the page (aheadLoop.ts): when the editor or
 * the print copy then needs one, it is put in whole at once (see `kept`). One at a time, behind any
 * diagram being drawn for the screen; each begun only once writing has been quiet (`wait`, asked
 * before and again at the last moment, rule 15), in the screen's theme of that moment unless a
 * theme of its own is given (the printout's light). `next()` gives the next source, or undefined
 * when none is wanted now (then `done`); the result stops the run.
 */
export function drawAhead(
  next: () => string | undefined,
  wait: () => number,
  idle: (run: () => void) => () => void,
  opts: { shade?: Shade; done?: () => void; drawn?: (source: string) => void } = {},
) {
  return aheadLoop<Shade>({
    next,
    wait,
    idle,
    done: opts.done,
    shade: () => opts.shade ?? screenShade(),
    draw: (source, shade) => {
      const run = queue.then(async (): Promise<Drawn> => {
        const mermaid = await drawer();
        // Not fetched: the screen's own diagrams say so when they are drawn; nothing more ahead.
        if (!mermaid) return "stop";
        // Asked again at the last moment: a key since the idle moment puts this drawing off.
        if (wait() > 0) return "put-off";
        await draw(mermaid, shade, source);
        opts.drawn?.(source);
        return "drawn";
      });
      queue = run.catch(() => undefined);
      return run;
    },
  });
}

/** Called when the theme on screen changes (Pompom's switch, or the computer's): returns how to stop. */
export function onShadeChange(run: () => void): () => void {
  listen();
  shadeWatchers.add(run);
  return () => shadeWatchers.delete(run);
}
const shadeWatchers = new Set<() => void>();

/** Put in each of a box's diagrams already drawn in its theme, at once; the others are left. */
export function putInKept(root: HTMLElement) {
  for (const node of root.querySelectorAll<HTMLElement>("pre.mermaid:not([data-processed])")) {
    if (!sources.has(node)) sources.set(node, (node.textContent ?? "").trim());
    const shade = shadeFor(node);
    const svg = fromKept(shade, sources.get(node) ?? "");
    if (svg !== undefined) putIn(node, shade, svg);
  }
}

/** A diagram whose drawer was taken away by an update: its words as code, a line and Reload. */
function waitForUpdate(node: HTMLElement) {
  if (node.dataset.update === "waiting" || !node.isConnected) return;
  node.dataset.update = "waiting";
  const line = document.createElement("span");
  line.className = "diagram-update";
  line.contentEditable = "false";
  // "Reloading…", and back, are heard as well as seen.
  line.setAttribute("aria-live", "polite");
  const words = document.createElement("span");
  words.textContent = "Pompom was updated. Reload to draw this diagram.";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Reload";
  // The press stays with the button: the editor never takes it as a click into the diagram.
  button.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  button.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    button.disabled = true;
    button.textContent = "Reloading…";
    // Not reloaded after all (Pompom not answering, or writing went on): pressed again by hand.
    window.addEventListener(
      "pompom-reload-ask-over",
      () => {
        button.disabled = false;
        button.textContent = "Reload";
      },
      { once: true },
    );
    reloadForUpdate(true);
  });
  line.append(words, button);
  node.after(line);
}

/** Once a diagram is drawn: a theme change draws every diagram on the page again in the new one. */
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  const redraw = () => {
    const stale = [
      ...document.querySelectorAll<HTMLElement>("pre.mermaid[data-diagram-theme]"),
    ].filter((n) => n.dataset.diagramTheme !== shadeFor(n) && sources.has(n));
    if (stale.length) void enqueue(stale);
    for (const run of shadeWatchers) run();
  };
  // Pompom's own switch (ThemeToggle.tsx) and the computer's, when the page follows it.
  window.addEventListener("pompom-theme", redraw);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redraw);
}

/** How many diagrams this page has drawn: each one's name is its own. */
let drawn = 0;
