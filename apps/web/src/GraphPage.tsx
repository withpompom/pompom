// The Graph screen (docs/graph-plan.md, mockup 3): the map Pompom keeps, topics named, a filter box
// that knows real tags, folders and dates, ways in that answer questions, a few sentences beside the
// picture, saved views, and the vault as it was on any day. The layout comes from core and stays
// put; this page only draws it. Every part is a command underneath (rule 3).
//
// The filter sits on the map's own card; the rest of the controls are the left column's Map tab,
// drawn there by this page so their state lives here and survives a change of tab. Desk and Files
// share the column; the Graph has no Contents tab (29 November 2026; docs/graph-column-plan.md).
import Graph from "graphology";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import Sigma from "sigma";
import { shownWords } from "../../../packages/core/src/tasks/shown-words.ts";
import { useAgain } from "./again.tsx";
import { call as ask, CommandFailed } from "./api.ts";
import { useMapSlot } from "./contentsSlot.ts";
import { countMark } from "./countSource.ts";
import { FilesMenu, type MenuItem } from "./FilesMenu.tsx";
import { showInFiles } from "./FilesPanel.tsx";
import { PrintButton } from "./GraphPrint.tsx";
import { SLOTS, slotsFor } from "./graphColours.ts";
import { GRAPH_PICK, type GraphPick, wasFollowed } from "./graphPick.ts";
import { loadPreview } from "./HoverPreview.tsx";
import { COLUMN_RESIZED, closeOver, isResizing, useLeftFor } from "./leftColumn.ts";
import { drawnIcon } from "./RowIcon.tsx";
import { dayName, graphHref, moveInPlace, noteHref, parseRoute } from "./route.ts";
import { token } from "./ThemeToggle.tsx";
import { topicLabel } from "./topicLabel.ts";
import { usePiece } from "./usePiece.ts";

/**
 * A daily note is named by its day on the Graph, "Mon 19 Oct", as its links read (20 October
 * 2026): every note the Graph's commands return, wherever it sits in their answer.
 */
function withDays<T>(data: T): T {
  if (Array.isArray(data)) return data.map(withDays) as T;
  if (!data || typeof data !== "object") return data;
  const o = data as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = withDays(v);
  const path = typeof o.to === "string" && "from" in o ? o.to : o.path;
  if (typeof o.title === "string" && typeof path === "string") out.title = dayName(path) ?? o.title;
  // A sentence names its notes by their names: a daily note's by its day.
  if (typeof o.text === "string" && Array.isArray(o.notes))
    out.text = namedDays(
      o.text,
      o.notes.filter((n): n is string => typeof n === "string"),
    );
  return out as T;
}

/** Words naming notes, a daily note among them named by its file's name, with its day instead. */
function namedDays(text: string, paths: string[]): string {
  let out = text;
  for (const p of paths) {
    const day = dayName(p);
    const name = p.replace(/\.md$/i, "").split("/").pop();
    if (day && name) out = out.split(name).join(day);
  }
  return out;
}

/** The Graph's commands, their notes named as the Graph shows them. */
const call = <T,>(command: string, input: Record<string, unknown>, signal?: AbortSignal) =>
  ask<T>(command, input, signal).then(withDays);

// What the commands give.
interface Topic {
  id: number;
  parent: number | null;
  name: string;
  named_by: string;
  colour: number;
  x: number;
  y: number;
  r: number;
  notes: number;
  kind: "topic" | "group";
  opens: "notes" | "topics" | "pages";
  has_private: boolean;
}
interface MapNote {
  path: string;
  title: string;
  /** The note's icon, drawn before its name while the emoji piece is on (emoji-plan section 6). */
  icon?: string | null;
  folder: string;
  backlinks: number;
  x: number;
  y: number;
  top?: number;
  topic?: number;
  private?: boolean;
  tags?: string[];
  made?: number;
  edited?: number;
}
interface MapData {
  notes: number;
  topics: Topic[];
  links: { a: number; b: number; weight: number }[];
  topic?: Topic;
  shown?: { notes: MapNote[]; links: [string, string][]; page: number; pages: number };
  /** `filing`: a note embedding a daily note's passage, drawn quietly (night filing). */
  everything?: { notes: MapNote[]; links: [string, string][]; filing?: [string, string][] };
  can_undo_tidy: boolean;
  tidied?: { moved: number };
  undone?: boolean;
}
interface Chip {
  kind: "tag" | "folder" | "date" | "private" | "way";
  text: string;
  label: string;
}
interface Lit {
  notes: { path: string }[];
  total: number;
  topics: { topic: number; notes: number }[];
}
interface Filtered extends Lit {
  chips: Chip[];
  words: string;
  sentence: string;
}
interface Way extends Lit {
  id: string;
  name: string;
  sentence: string;
}
interface Sentence {
  text: string;
  notes: string[];
  topics: number[];
}
interface Passage {
  from: string;
  to: string;
  text: string;
  headings: string[];
  kind: string;
}
interface SavedView {
  name: string;
  text: string;
  colour: ColourBy;
  way?: string;
}
interface PastDay {
  at: number;
  approximate: boolean;
  began: number | null;
  reading: boolean;
  notes: { path: string; title: string; now: string | null; private: boolean }[];
  links: [string, string][];
  sentence: string;
}
interface Changes {
  added: { path: string; title: string }[];
  removed: { path: string; title: string }[];
  renamed: { from: string; to: string; title: string }[];
  sentence: string;
}

type ColourBy = "topic" | "folder" | "age" | "tag";

const colourOf = (i: number): string => (i < 0 ? tk("--muted-2") : tk(`--topic-${i % SLOTS}`));
const hashIndex = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % SLOTS;
};

const LABEL_FONT =
  '"IBM Plex Sans", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", "WenQuanYi Micro Hei", "WenQuanYi Zen Hei", "Pompom CJK", system-ui, "Apple Color Emoji", "Pompom Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
const MONO_FONT = '"IBM Plex Mono", "PingFang SC", ui-monospace, monospace';
/** The narrowest the map is drawn beside the note's panel; narrower, the panel is a sheet. */
const MAP_MIN = 480;
/** How close a name may come to the map's edge. */
const EDGE = 10;
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const hits = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Whether a box reaches into a circle. */
const touches = (c: { x: number; y: number; r: number }, b: Box) =>
  Math.hypot(
    c.x - Math.max(b.x, Math.min(b.x + b.w, c.x)),
    c.y - Math.max(b.y, Math.min(b.y + b.h, c.y)),
  ) < c.r;
const TOPIC_FONT = `600 12px ${MONO_FONT}`;
/** On a phone-sized map the topic names are smaller, so they sit beside their clusters. */
const TOPIC_FONT_SMALL = `600 11px ${MONO_FONT}`;
const NOTE_FONT = `500 13px ${LABEL_FONT}`;
/** Icons before notes' names: the emoji fonts of the page (`--emoji`), at the names' size. */
const EMOJI_FONT = () => `13px ${tk("--emoji") || "sans-serif"}`;
/** Room round the map's edge, so names near it are not cut off. */
/** The map's box at which dots are drawn at their own size; smaller boxes draw them smaller. */
const DOT_BOX = 640;
const dotScaleFor = (el: HTMLElement) =>
  Math.round(
    Math.max(
      0.35,
      Math.min(1, Math.min(el.clientWidth || DOT_BOX, el.clientHeight || DOT_BOX) / DOT_BOX),
    ) * 20,
  ) / 20;
/** The smallest dot, in CSS pixels: about two of the screen's pixels across. */
const minDot = () => Math.max(0.9, 1.4 / (window.devicePixelRatio || 1));
const padding = (width: number) => Math.round(Math.min(110, (width || 800) * 0.08));
/** A name cut to a width, with an ellipsis, and its measure; worked out once for each name. */
const measured = new Map<string, { text: string; w: number; up: number; down: number }>();
function fitted(ctx: CanvasRenderingContext2D, font: string, label: string, max: number) {
  const key = `${font}\0${max}\0${label}`;
  let m = measured.get(key);
  if (m) return m;
  let text = label;
  if (ctx.measureText(text).width > max) {
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(`${text.slice(0, mid)}…`).width <= max) lo = mid;
      else hi = mid - 1;
    }
    text = `${text.slice(0, lo).trimEnd()}…`;
  }
  const t = ctx.measureText(text);
  m = { text, w: t.width, up: t.actualBoundingBoxAscent, down: t.actualBoundingBoxDescent };
  if (measured.size > 20_000) measured.clear();
  measured.set(key, m);
  return m;
}
/** A thin ring of the card's colour round a name, so lines and dots behind it never cut it. */
function halo(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, card: string) {
  ctx.strokeStyle = card;
  ctx.lineWidth = 3;
  ctx.strokeText(text, x, y);
}
const DAY = 86_400_000;
/** Theme colours, read once for each theme rather than for every dot on every draw. */
const tokens = new Map<string, string>();
const tk = (name: string) => {
  let v = tokens.get(name);
  if (v === undefined) {
    v = token(name);
    tokens.set(name, v);
  }
  return v;
};
if (typeof window !== "undefined") window.addEventListener("pompom-theme", () => tokens.clear());
/** A day on this computer's calendar, as YYYY-MM-DD, n days before today. */
function localDay(n: number, from = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const localLabel = (n: number) => {
  const now = new Date();
  return dayLabel(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).getTime());
};
const dayLabel = (at: number) =>
  new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const problem = (e: unknown) =>
  e instanceof CommandFailed ? e.message : "That did not work just now. Try again.";
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Mix two hex colours: 0 gives a, 1 gives b. */
function mix(a: string, b: string, t: number) {
  const p = (h: string, i: number) => Number.parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  const c = [0, 1, 2].map((i) => Math.round(p(a, i) + (p(b, i) - p(a, i)) * t));
  return `#${c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("")}`;
}

/** A node's place in the framed graph, from its own coordinates, whether it is drawn or hidden. */
function framedOf(s: Sigma, key: string): { x: number; y: number } | undefined {
  const g = s.getGraph();
  if (!g.hasNode(key)) return undefined;
  const a = g.getNodeAttributes(key) as { x: number; y: number };
  return s.viewportToFramedGraph(s.graphToViewport({ x: a.x, y: a.y }));
}

/** Loose notes: the least connected, outside any topic. */
const isLoose = (t: Topic | undefined) => !t || t.kind === "group";

/** What is lit: notes by path, or topics on the overview; null when nothing is chosen. */
interface Light {
  paths: Set<string> | null;
  topics: Set<number> | null;
  /** What lit it, said in words beside the picture. */
  said: string;
  /** Lit by a "What this shows" sentence rather than the box or a way in. */
  from?: "sentence";
}
const NO_LIGHT: Light = { paths: null, topics: null, said: "" };

/** The note the panel shows, or the link between two notes. */
type Selection = { kind: "note"; path: string } | { kind: "link"; a: string; b: string };

/**
 * Whether this browser can draw the map. Sigma draws with WebGL, which a browser may have turned off
 * or blocked (no graphics card, a setting, a blocklist); then the map says so in its place and the
 * list beside it still works. Asked once, and the probe's context is given back at once.
 */
let webgl: boolean | undefined;
function canDrawMap(): boolean {
  if (webgl === undefined) {
    try {
      const c = document.createElement("canvas");
      const ctx = (c.getContext("webgl2") ??
        c.getContext("webgl") ??
        c.getContext("experimental-webgl")) as WebGLRenderingContext | null;
      ctx?.getExtension("WEBGL_lose_context")?.loseContext();
      webgl = ctx !== null;
    } catch {
      webgl = false;
    }
  }
  return webgl;
}

/** Said in the map's place when it cannot be drawn. */
const NO_MAP =
  "This browser can't draw the graph: WebGL is turned off or not available here. Your topics are still at the side, and the notes in the list below.";

export function GraphPage({
  changes,
  focus,
}: {
  changes: { version: number; last?: { all?: boolean; paths?: string[] } | undefined };
  focus?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const sigma = useRef<Sigma | undefined>(undefined);
  const emojiOn = usePiece("emoji");
  // The bundled emoji font (Linux, Windows) loaded before the icons are drawn, then drawn again.
  useEffect(() => {
    if (!emojiOn || !document.fonts) return;
    let live = true;
    void document.fonts
      .load(`13px "Pompom Emoji"`, "\u{1F680}")
      .then(() => live && sigma.current?.refresh())
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [emojiOn]);
  const [map, setMap] = useState<MapData | undefined>();
  /** Moves on with each Rearrange or its undoing: a printout of the map before never prints. */
  const [arranged, setArranged] = useState(0);
  const [inside, setInside] = useState<MapData | undefined>();
  const [status, setStatus] = useState("Loading the graph…");
  const [noMap, setNoMap] = useState(() => !canDrawMap());
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [lines, setLines] = useState(true);
  const [colourBy, setColourBy] = useState<ColourBy>("topic");
  const [light, setLight] = useState<Light>(NO_LIGHT);
  const [hover, setHover] = useState<{ path: string; x: number; y: number } | undefined>();
  const [selected, setSelected] = useState<Selection | undefined>(
    focus ? { kind: "note", path: focus } : undefined,
  );
  const [aroundOnly, setAroundOnly] = useState(false);
  /** A dot's own menu, from a right-click, a Ctrl-click or the keys (16 November 2026). */
  const [dotMenu, setDotMenu] = useState<
    { path: string; x: number; y: number; keys: boolean } | undefined
  >();
  const [past, setPast] = useState<PastDay | undefined>();
  const [tidyNote, setTidyNote] = useState<string | undefined>();
  const [tidying, setTidying] = useState(false);
  const [ways, setWays] = useState<Way[]>([]);
  const [way, setWay] = useState<string | undefined>();
  /** The filter box's words, kept here so a folder picked in Files can fill it. */
  const [filterText, setFilterText] = useState("");
  /** Asks the box to light the map again with the same words (a folder picked again). */
  const [boxAsked, setBoxAsked] = useState(0);
  const [asWords, setAsWords] = useState<string[]>([]);
  const [found, setFound] = useState<Filtered | undefined>();
  /** How many days back the slider shows; 0 is today. Kept here, so a change of tab keeps it. */
  const [back, setBack] = useState(0);
  /** Said in the panel after one of its buttons changed the map. */
  const [panelSaid, setPanelSaid] = useState<string | undefined>();
  // Only what the page needs of the column, so a drag of its edge never draws the page again.
  const mapShowing = useLeftFor((l) => l.open && l.tab === "map");
  const wide = useLeftFor((l) => l.wide);
  const mapSlot = useMapSlot();
  /** The map's card, and whether the note's panel is a sheet from the bottom rather than docked:
   *  docked only while the map keeps at least MAP_MIN beside it. */
  const card = useRef<HTMLDivElement>(null);
  const [sheet, setSheet] = useState(false);
  // How often the page has drawn, for the browser tests; a property, so it touches no markup.
  useEffect(() => {
    const el = card.current as (HTMLDivElement & { draws?: number }) | null;
    if (el) el.draws = (el.draws ?? 0) + 1;
  });
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      setSheet(w > 0 && w - Math.min(360, Math.max(300, w * 0.28)) < MAP_MIN);
    };
    measure();
    const r = new ResizeObserver(measure);
    r.observe(el);
    return () => r.disconnect();
  }, []);
  /** Answers to an older request for a topic are left unused. */
  const asked = useRef(0);

  useEffect(() => {
    document.title = "Graph · Pompom";
  }, []);

  // The kept map: every note when it fits, else topics first. Not answered: asked again by itself
  // (again.tsx), saying so meanwhile.
  const again = useAgain("graph");
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the vault changes
  useEffect(() => {
    let live = true;
    again.asking();
    call<MapData>("graph map", { all: true }).then(
      (m) => {
        if (!live) return;
        again.answered();
        setMap(m);
        setStatus("");
      },
      (e) => {
        if (!live) return;
        setStatus(again.missed(e) ? "" : problem(e));
      },
    );
    return () => {
      live = false;
    };
  }, [changes.version, again.attempt]);

  // The ways in, once the map is up, so they never queue ahead of it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the vault changes
  useEffect(() => {
    if (!map) return;
    let live = true;
    call<{ ways: Way[] }>("graph ways", { limit: 3000 }).then(
      (r) => live && setWays(r.ways),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [!!map, changes.version]);

  /** The notes drawn now: every note, a topic's notes, or none (topics drawn instead). */
  const drawn:
    | { notes: MapNote[]; links: [string, string][]; filing?: [string, string][] }
    | undefined = useMemo(() => {
    if (inside?.shown) return { notes: inside.shown.notes, links: inside.shown.links };
    if (inside) return undefined;
    return map?.everything;
  }, [map, inside]);
  const byPath = useMemo(() => new Map((drawn?.notes ?? []).map((n) => [n.path, n])), [drawn]);
  const neighbours = useMemo(() => {
    const out = new Map<string, { in: Set<string>; out: Set<string> }>();
    const of = (p: string) => {
      let e = out.get(p);
      if (!e) {
        e = { in: new Set(), out: new Set() };
        out.set(p, e);
      }
      return e;
    };
    for (const [a, b] of drawn?.links ?? []) {
      of(a).out.add(b);
      of(b).in.add(a);
    }
    return out;
  }, [drawn]);
  const topics = useMemo(
    () => (inside && !inside.shown ? inside.topics : (map?.topics ?? [])),
    [map, inside],
  );
  const topicById = useMemo(() => new Map((map?.topics ?? []).map((t) => [t.id, t])), [map]);
  const slots = useMemo(() => slotsFor(map?.topics ?? []), [map]);
  /** Sub-topics' own slots, worked out when their topic opens and kept while one of them is open. */
  const subSeen = useRef<{ map: MapData | undefined; slots: Map<number, number> }>({
    map: undefined,
    slots: new Map(),
  });
  const subSlots = useMemo(() => {
    const seen = subSeen.current;
    if (seen.map !== map) subSeen.current = { map, slots: new Map() };
    const kept = subSeen.current.slots;
    if (inside?.topic && !inside.shown)
      for (const [id, slot] of slotsFor(inside.topics, inside.topic.id)) kept.set(id, slot);
    return new Map(kept);
  }, [map, inside]);
  /** A topic's colour slot: its own among the topics beside it; none for loose notes. */
  const slotOf = useCallback(
    (t: Topic | undefined): number => {
      if (!t || t.kind === "group") return -1;
      const own = t.parent === null ? slots.get(t.id) : subSlots.get(t.id);
      if (own !== undefined) return own;
      let top = t;
      for (let p = topicById.get(top.parent ?? -1); p; p = topicById.get(p.parent ?? -1)) top = p;
      return slots.get(top.id) ?? top.colour % SLOTS;
    },
    [slots, subSlots, topicById],
  );
  /** The topic a drawn note is coloured by: its top-level topic, or the topic opened. */
  const topOf = useCallback(
    (n: MapNote): Topic | undefined =>
      topicById.get(n.top ?? -1) ?? (inside?.shown ? inside.topic : undefined),
    [topicById, inside],
  );

  // What the past shows, by the path each note has now.
  const pastPaths = useMemo(() => {
    if (!past) return null;
    return new Set(past.notes.filter((n) => n.now).map((n) => n.now as string));
  }, [past]);

  /** A note's colour as colour by says. */
  const ages = useMemo(() => {
    let min = Number.POSITIVE_INFINITY;
    let max = 0;
    for (const n of drawn?.notes ?? [])
      if (n.made) {
        min = Math.min(min, n.made);
        max = Math.max(max, n.made);
      }
    return { min: Number.isFinite(min) ? min : 0, max };
  }, [drawn]);
  const noteColour = useCallback(
    (n: MapNote) => {
      if (colourBy === "folder")
        return n.folder ? colourOf(hashIndex(n.folder)) : token("--muted-2");
      if (colourBy === "tag")
        return n.tags?.[0] ? colourOf(hashIndex(n.tags[0])) : token("--muted-2");
      if (colourBy === "age") {
        const span = Math.max(1, ages.max - ages.min);
        return mix(token("--graph-edge"), token("--ink"), ((n.made ?? ages.min) - ages.min) / span);
      }
      const t = topOf(n);
      // Loose notes, the least connected, drawn faint so the topics lead.
      if (!t || t.kind === "group") return tk("--graph-loose");
      return colourOf(slotOf(t));
    },
    [colourBy, ages, topOf, slotOf],
  );

  /** A note and its neighbours. */
  const near = useCallback(
    (p: string | undefined) => {
      if (!p) return undefined;
      const e = neighbours.get(p);
      return new Set([p, ...(e?.in ?? []), ...(e?.out ?? [])]);
    },
    [neighbours],
  );
  const selPath = selected?.kind === "note" ? selected.path : undefined;

  // One rule for the address: however a note is selected, `?note=` is replaced, never added to the
  // browser's history, so a reload keeps it and Back leaves the Graph.
  useEffect(() => {
    const here = parseRoute(location.hash);
    if (here.screen !== "graph" || here.note === selPath) return;
    moveInPlace(graphHref(selPath));
    location.replace(graphHref(selPath));
  }, [selPath]);
  /** The note to bring to the middle once it is drawn: one asked for, by the address or in Files. */
  const centreOn = useRef<string | undefined>(focus);
  /** The note last brought to the middle, and when: a refit just after keeps it there. */
  const centredAt = useRef<{ path: string; at: number } | undefined>(undefined);
  const choose = useCallback((path: string) => {
    centreOn.current = path;
    setSelected({ kind: "note", path });
    setAroundOnly(false);
  }, []);
  // The address changed under the page (a rename followed, a link to the Graph with a note): the
  // selection follows it, and the map stays as it is.
  const seenFocus = useRef(focus);
  const selNow = useRef(selPath);
  selNow.current = selPath;
  useEffect(() => {
    if (focus === seenFocus.current) return;
    seenFocus.current = focus;
    if (focus === selNow.current) return;
    // A rename or move of the selected note: the same note, so the map, its place and "Show around
    // this note" stay as they are.
    if (focus && wasFollowed(focus)) setSelected({ kind: "note", path: focus });
    else if (focus) choose(focus);
    else setSelected((s) => (s?.kind === "note" ? undefined : s));
  }, [focus, choose]);
  // A note or folder picked in the left column.
  useEffect(() => {
    const hear = (e: Event) => {
      const pick = (e as CustomEvent<GraphPick>).detail;
      if (pick.kind === "note") choose(pick.path);
      else {
        // The folder's notes lit, as typing it would; the box's words before it go.
        setWay(undefined);
        setAsWords([]);
        setFilterText(
          /[\s"\\]/.test(pick.path)
            ? `folder:"${pick.path.replace(/["\\]/g, "\\$&")}"`
            : `folder:${pick.path}`,
        );
        // The same words as before still light the map afresh, letting go of a way in or a
        // sentence's light.
        setBoxAsked((n) => n + 1);
      }
    };
    window.addEventListener(GRAPH_PICK, hear);
    return () => window.removeEventListener(GRAPH_PICK, hear);
  }, [choose]);
  // A note trashed (or gone by any other way) while selected: its panel closes.
  const hadNotes = useRef<Set<string> | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the kept map is read again
  useEffect(() => {
    const now = map?.everything ? new Set(map.everything.notes.map((n) => n.path)) : undefined;
    const before = hadNotes.current;
    hadNotes.current = now;
    if (now && before && selPath && before.has(selPath) && !now.has(selPath))
      setSelected(undefined);
    // On the first reading, a note asked for by the address that is not on the map: its panel
    // stays only if the note is there at all (one not yet drawn), and closes if it is gone.
    if (now && !before && selPath && !now.has(selPath)) {
      const asked = selPath;
      call("note headings", { note: asked }).catch((e) => {
        if (e instanceof CommandFailed && selNow.current === asked) setSelected(undefined);
      });
    }
  }, [map]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: said for one note only
  useEffect(() => setPanelSaid(undefined), [selPath]);
  // Worked out once for each change, never once for each dot.
  const lit = useMemo(
    () => near(hover?.path) ?? light.paths ?? undefined,
    [near, hover?.path, light.paths],
  );
  const aroundSet = useMemo(
    () => (aroundOnly && selPath ? near(selPath) : undefined),
    [aroundOnly, selPath, near],
  );

  // Kept for the reducers, which sigma calls with no React in between.
  const view = useRef({
    hidden,
    lines,
    light,
    lit: undefined as Set<string> | undefined,
    aroundSet: undefined as Set<string> | undefined,
    hover: undefined as string | undefined,
    selected: undefined as Selection | undefined,
    pastPaths: null as Set<string> | null,
    byPath,
    noteColour,
    slotOf,
    within: undefined as number | undefined,
  });
  view.current = {
    hidden,
    lines,
    light,
    lit,
    aroundSet,
    hover: hover?.path,
    selected,
    pastPaths,
    byPath,
    noteColour,
    slotOf,
    within: inside?.topic?.id,
  };

  const openTopic = useCallback((id: number, page = 0, keep = false) => {
    const mine = ++asked.current;
    if (!keep) setStatus("Opening the topic…");
    call<MapData>("graph map", { topic: id, page }).then(
      (m) => {
        if (mine !== asked.current) return;
        setInside(m);
        setStatus("");
        if (!keep) setLight(NO_LIGHT);
      },
      (e) => mine === asked.current && setStatus(problem(e)),
    );
  }, []);
  const allTopics = () => {
    asked.current++;
    setInside(undefined);
    setStatus("");
  };

  // A topic opened in a large vault is read again when the vault changes, where it is.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the vault changes
  useEffect(() => {
    if (inside?.topic) openTopic(inside.topic.id, inside.shown?.page ?? 0, true);
  }, [changes.version]);

  // A note asked for in a vault drawn topics first ("Open in Graph", or picked in Files): its
  // topic opens, as "Show around this note" does, and the note is selected in it.
  const topicAsked = useRef<string | undefined>(undefined);
  // Back at all topics, the note may be asked for again: its topic opens again.
  useEffect(() => {
    if (!inside) topicAsked.current = undefined;
  }, [inside]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: for each note chosen, once the map is up
  useEffect(() => {
    const p = selected?.kind === "note" ? selected.path : undefined;
    if (!map || map.everything || !p || byPath.has(p) || topicAsked.current === p) return;
    topicAsked.current = p;
    call<{ note: { topic: number | null } }>("graph around", { note: p }).then(
      (r) => {
        if (r.note.topic !== null) openTopic(r.note.topic);
      },
      () => {},
    );
  }, [!!map, selected]);

  /** What the picture is made of: it is made again only when this changes, so zoom and place stay. */
  const shape = useMemo(() => {
    if (!map) return "";
    if (drawn)
      return `notes:${drawn.notes.map((n) => `${n.path}|${n.x}|${n.y}|${n.title}|${emojiOn ? (n.icon ?? "") : ""}|${n.backlinks}|${n.private ? 1 : 0}`).join("\n")}\0${drawn.links.map((l) => l.join("|")).join("\n")}\0${topics.map((t) => `${t.id}|${t.name}|${t.colour}`).join("\n")}`;
    return `topics:${topics.map((t) => `${t.id}|${t.x}|${t.y}|${t.notes}|${t.name}|${t.colour}`).join("\n")}\0${(inside?.links ?? map.links).map((l) => `${l.a}|${l.b}|${l.weight}`).join("\n")}`;
  }, [map, drawn, topics, inside, emojiOn]);

  // Draw: a new picture when what is drawn changes; everything else only refreshes it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: made again only when its shape changes
  useEffect(() => {
    if (!box.current || !map || noMap) return;
    const g = new Graph();
    const overview = !drawn;
    if (drawn) {
      for (const n of drawn.notes)
        g.addNode(n.path, {
          x: n.x,
          y: -n.y,
          // Loose notes smaller, so the topics lead (and faint: noteColour).
          size: isLoose(topOf(n)) ? 2.4 : 3 + Math.min(9, Math.sqrt(n.backlinks) * 1.6),
          label: n.title,
          // Apart from the label, so the filter and the order still read titles alone.
          ...(emojiOn && n.icon ? { icon: drawnIcon(n.icon) } : {}),
          color: colourOf(-1),
          ring: n.private === true,
        });
      for (const [a, b] of drawn.links) {
        if (!g.hasNode(a) || !g.hasNode(b) || a === b) continue;
        // Thicker where two notes link each way.
        if (g.hasEdge(b, a)) g.setEdgeAttribute(b, a, "size", 1.4);
        else if (!g.hasEdge(a, b)) g.addEdge(a, b, { size: 0.8 });
      }
      // Filing edges: a note holding a daily note's passage, thinner than a link, and only where
      // the two have no ordinary link.
      for (const [a, b] of drawn.filing ?? []) {
        if (!g.hasNode(a) || !g.hasNode(b) || a === b || g.hasEdge(a, b) || g.hasEdge(b, a))
          continue;
        g.addEdge(a, b, { size: 0.4, filing: true });
      }
    } else {
      for (const t of topics)
        g.addNode(`topic:${t.id}`, {
          x: t.x,
          y: -t.y,
          size: 6 + Math.sqrt(t.notes) * 1.5,
          label: topicLabel(t.name, t.notes),
          // Coloured as it is drawn (nodeReducer), so a new theme recolours it.
          color: colourOf(-1),
        });
      for (const l of inside?.links ?? map.links)
        if (g.hasNode(`topic:${l.a}`) && g.hasNode(`topic:${l.b}`))
          g.addEdge(`topic:${l.a}`, `topic:${l.b}`, {
            size: Math.min(5, 0.6 + Math.log1p(l.weight)),
          });
    }
    // Labels are gathered as sigma picks them, then drawn after it, most important first, each
    // only where it overlaps nothing drawn already (topic names first).
    const drawnTopics = new Map(topics.map((t) => [t.id, t]));
    let wanted: {
      key: string;
      label: string;
      icon?: string;
      x: number;
      y: number;
      size: number;
      force: boolean;
    }[] = [];
    // Dots in proportion to the map: a layout fitted to a small box comes closer together, so its
    // dots shrink with it (never below a dot the screen's pixels can draw), and a cluster still reads
    // as dots at 390 px. Measured again when the box changes size.
    let dotScale = dotScaleFor(box.current);
    const sized2 = (size: number) => Math.max(minDot(), size * dotScale);
    let made: Sigma;
    try {
      made = new Sigma(g, box.current, {
        labelFont: LABEL_FONT,
        labelSize: 13,
        labelWeight: "500",
        labelColor: { color: tk("--ink") },
        // File > Print hides the app, leaving the map's box with no width for a moment: the map
        // waits for its width again rather than calling it an error.
        allowInvalidContainer: true,
        labelRenderedSizeThreshold: overview ? 4 : 5,
        labelDensity: 1,
        // Room round the edge, so names near it are not cut off.
        stagePadding: padding(box.current.clientWidth),
        defaultEdgeColor: tk("--graph-edge"),
        enableEdgeEvents: !overview,
        zIndex: true,
        // The hovered note's card is drawn by the page, in the theme's colours.
        defaultDrawNodeHover: () => {},
        defaultDrawNodeLabel: (_ctx, data) => {
          if (!data.label) return;
          wanted.push({
            key: (data as { key?: string }).key ?? "",
            label: data.label,
            ...(typeof (data as { icon?: unknown }).icon === "string"
              ? { icon: (data as { icon?: string }).icon }
              : {}),
            x: data.x,
            y: data.y,
            size: data.size,
            force: data.forceLabel === true || data.highlighted === true,
          });
        },
        nodeReducer: (key, data) => {
          const v = view.current;
          const out = { ...data };
          out.size = sized2(data.size);
          if (overview) {
            const id = Number(key.slice("topic:".length));
            if (v.hidden.has(id)) return { ...out, hidden: true };
            if (v.light.topics && !v.light.topics.has(id))
              return { ...out, color: tk("--line"), label: "" };
            out.color = colourOf(v.slotOf(drawnTopics.get(id)));
            return out;
          }
          const n = v.byPath.get(key);
          if (!n) return out;
          if (v.hidden.has(n.top ?? -2)) return { ...out, hidden: true };
          if (v.pastPaths && !v.pastPaths.has(key)) return { ...out, hidden: true };
          out.color = v.noteColour(n);
          const sel = v.selected?.kind === "note" ? v.selected.path : undefined;
          if (v.aroundSet && !v.aroundSet.has(key)) return { ...out, hidden: true };
          if (v.lit && !v.lit.has(key)) {
            out.color = tk("--line");
            out.label = "";
            out.zIndex = 0;
          } else out.zIndex = 1;
          if (key === sel || key === v.hover) {
            out.highlighted = true;
            out.forceLabel = true;
            out.zIndex = 2;
          }
          return out;
        },
        edgeReducer: (key, data) => {
          const v = view.current;
          if (!v.lines) return { ...data, hidden: true };
          if (overview) return data;
          const [a, b] = g.extremities(key);
          const na = v.byPath.get(a);
          const nb = v.byPath.get(b);
          if (v.hidden.has(na?.top ?? -2) || v.hidden.has(nb?.top ?? -2))
            return { ...data, hidden: true };
          if (v.pastPaths && (!v.pastPaths.has(a) || !v.pastPaths.has(b)))
            return { ...data, hidden: true };
          const sel = v.selected?.kind === "note" ? v.selected.path : undefined;
          if (v.aroundSet && sel && a !== sel && b !== sel) return { ...data, hidden: true };
          if (
            v.selected?.kind === "link" &&
            ((v.selected.a === a && v.selected.b === b) ||
              (v.selected.a === b && v.selected.b === a))
          )
            return { ...data, color: tk("--ink"), size: 2.4, zIndex: 2 };
          const focus = v.hover ?? sel;
          if (focus) {
            if (a === focus || b === focus)
              return { ...data, color: tk("--ink"), size: 1.6, zIndex: 2 };
            if (v.hover) return { ...data, color: tk("--line") };
          }
          if (v.light.paths && (!v.light.paths.has(a) || !v.light.paths.has(b)))
            return { ...data, color: tk("--line") };
          return data;
        },
      });
    } catch (e) {
      // WebGL refused after all (lost, or blocked as the map asked for it): said in the map's place.
      console.warn("The graph could not be drawn:", e);
      box.current.replaceChildren();
      setNoMap(true);
      return;
    }
    const s = made;
    s.on("beforeRender", () => {
      wanted = [];
    });
    // What sits over the map (the tidy button, the crumb, a hint) is kept clear of names too. Measured
    // when one comes, goes or changes size, never on every frame.
    const stage = box.current.parentElement as HTMLElement;
    let overlays: Box[] | undefined;
    const sized = new ResizeObserver(() => {
      overlays = undefined;
    });
    const OVER = ".graph-bar > *, .graph-corner, .graph-hint, .graph-status";
    const watchOverlays = () => {
      overlays = undefined;
      sized.disconnect();
      sized.observe(box.current ?? stage);
      for (const o of stage.querySelectorAll(OVER)) sized.observe(o);
    };
    const changed = new MutationObserver(watchOverlays);
    changed.observe(stage, { childList: true });
    const bar = stage.querySelector(".graph-bar");
    if (bar) changed.observe(bar, { childList: true });
    watchOverlays();
    const measureOverlays = (): Box[] => {
      if (overlays) return overlays;
      const at = box.current?.getBoundingClientRect();
      overlays = [];
      if (at)
        for (const o of stage.querySelectorAll(OVER)) {
          const r = o.getBoundingClientRect();
          overlays.push({ x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height });
        }
      return overlays;
    };
    s.on("afterRender", () => {
      const ctx = (s.getCanvases().labels as HTMLCanvasElement | undefined)?.getContext("2d");
      if (!ctx) return;
      // Sigma has scaled this canvas for the screen's pixels already: everything here is in CSS
      // pixels, as sigma's own positions are.
      const { width, height } = s.getDimensions();
      const v = view.current;
      const taken: Box[] = [...measureOverlays()];
      const over = taken.length;
      const names: { name: string; box: Box; x: number; y: number; r: number }[] = [];
      ctx.save();
      ctx.lineJoin = "round";
      if (!overview) {
        // A private note's ring, drawn over its dot on Pompom's own screen.
        ctx.strokeStyle = tk("--ink");
        ctx.lineWidth = 1.5;
        g.forEachNode((key, attrs) => {
          if (!attrs.ring) return;
          const d = s.getNodeDisplayData(key);
          if (!d || d.hidden) return;
          const p = s.framedGraphToViewport({ x: d.x, y: d.y });
          ctx.beginPath();
          ctx.arc(p.x, p.y, s.scaleSize(d.size) + 3, 0, Math.PI * 2);
          ctx.stroke();
        });
      }
      // Topic names over their clusters, fading as you come close to read the notes; once nearly
      // gone they are left out, so they keep no room from the notes' names.
      const named = new Set<string>();
      const alpha = Math.max(0, Math.min(1, (s.getCamera().ratio - 0.25) / 0.5));
      if (!overview && alpha >= 0.3 && v.light.paths === null && !v.hover) {
        const small = width < 480;
        const topicFont = small ? TOPIC_FONT_SMALL : TOPIC_FONT;
        ctx.font = topicFont;
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        const level = v.within ?? null;
        const shown = [...topicById.values()]
          .filter((t) => t.kind === "topic" && t.parent === level && !v.hidden.has(t.id))
          .sort((a, b) => b.notes - a.notes || a.id - b.id);
        const discs = shown.map((t) => {
          const m = s.graphToViewport({ x: t.x, y: -t.y });
          const e = s.graphToViewport({ x: t.x + t.r, y: -t.y });
          return { id: t.id, x: m.x, y: m.y, r: Math.abs(e.x - m.x) };
        });
        for (const t of shown) {
          const mid = s.graphToViewport({ x: t.x, y: -t.y });
          const top = s.graphToViewport({ x: t.x, y: -(t.y - t.r) });
          const r = Math.abs(mid.y - top.y);
          // A cluster whose middle is out of view keeps its name to itself.
          if (mid.x < 0 || mid.x > width || mid.y < 0 || mid.y > height) continue;
          const { text, w } = fitted(
            ctx,
            topicFont,
            t.name.toUpperCase(),
            Math.max(small ? 104 : 120, Math.min(260, r * 3)),
          );
          const x = Math.max(EDGE, Math.min(width - EDGE - w, mid.x - w / 2));
          // Above the cluster, else below it, else over its middle; never on another name, and
          // off the other clusters where there is room.
          const spots = [top.y - 8, mid.y + r + 18, mid.y + 4]
            .map((y) => Math.max(EDGE + 12, Math.min(height - EDGE, y)))
            .map((y): Box => ({ x: x - 3, y: y - 13, w: w + 6, h: 17 }))
            .filter((b) => !taken.some((o) => hits(o, b)));
          const spot =
            spots.find((b) => !discs.some((d) => d.id !== t.id && touches(d, b))) ?? spots[0];
          if (!spot) continue;
          taken.push(spot);
          names.push({ name: t.name, box: spot, x: mid.x, y: mid.y, r });
          named.add(`${t.id}\0${t.name.toLowerCase()}`);
          const c = colourOf(v.slotOf(t));
          ctx.globalAlpha = alpha;
          halo(ctx, text, x, spot.y + 13, tk("--card"));
          ctx.fillStyle = mix(c, tk("--ink"), 0.25);
          ctx.fillText(text, x, spot.y + 13);
        }
        ctx.globalAlpha = 1;
      }
      // Notes' names: the chosen and hovered first, then the larger; one that would overlap
      // another name, or sit on another note's dot, is left out, and so is a topic's own note
      // while the topic's name says it.
      ctx.font = NOTE_FONT;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      wanted.sort((a, b) => Number(b.force) - Number(a.force) || b.size - a.size);
      const dots = wanted.length ? dotGrid() : undefined;
      const labels: { key: string; box: Box; force: boolean; icon?: string }[] = [];
      for (const l of wanted) {
        const n = v.byPath.get(l.key);
        // Inside a topic the names drawn are its sub-topics'.
        const owner = v.within === undefined ? n?.top : n?.topic;
        if (!l.force && n && named.has(`${owner}\0${l.label.toLowerCase()}`)) continue;
        // The note's icon before its name, in the emoji fonts, a small gap after it.
        let iw = 0;
        if (l.icon) {
          ctx.font = EMOJI_FONT();
          iw = ctx.measureText(l.icon).width + 4;
          ctx.font = NOTE_FONT;
        }
        const { text, w, up, down } = fitted(ctx, NOTE_FONT, l.label, 240 - iw);
        const x = l.x + l.size + 4;
        const y = l.y + 4;
        // The ink's own height, from the font's measure, with 2 px round it.
        const b: Box = { x: x - 2, y: y - up - 2, w: w + iw + 4, h: up + down + 4 };
        // Cut by the map's edge, over a name already drawn, or on another note: left out.
        const out = b.x < 0 || b.y < 0 || b.x + b.w > width || b.y + b.h > height;
        if (!l.force && (out || taken.some((o) => hits(o, b)) || dots?.covers(b, l.key))) continue;
        taken.push(b);
        labels.push({ key: l.key, box: b, force: l.force, ...(l.icon ? { icon: l.icon } : {}) });
        if (l.icon) {
          ctx.font = EMOJI_FONT();
          ctx.fillText(l.icon, x, y);
          ctx.font = NOTE_FONT;
        }
        halo(ctx, text, x + iw, y, tk("--card"));
        ctx.fillStyle = tk("--ink");
        ctx.fillText(text, x + iw, y);
      }
      ctx.restore();
      // Where each name went, for the browser tests; a property, so drawing touches no markup.
      const el = box.current as (HTMLDivElement & { drawnNames?: unknown }) | null;
      if (el)
        el.drawnNames = {
          topics: names,
          notes: labels,
          all: taken.slice(over),
          width,
          height,
          alpha,
        };
    });
    /** The dots drawn, in cells of the screen, so a name can be kept off them cheaply. */
    const dotGrid = () => {
      const CELL = 40;
      const cells = new Map<string, { key: string; x: number; y: number; r: number }[]>();
      g.forEachNode((key) => {
        const d = s.getNodeDisplayData(key);
        if (!d || d.hidden) return;
        const p = s.framedGraphToViewport({ x: d.x, y: d.y });
        const dot = { key, x: p.x, y: p.y, r: s.scaleSize(d.size) };
        const k = `${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`;
        const c = cells.get(k);
        if (c) c.push(dot);
        else cells.set(k, [dot]);
      });
      return {
        covers(b: Box, own: string) {
          for (
            let cx = Math.floor((b.x - 12) / CELL);
            cx <= Math.floor((b.x + b.w + 12) / CELL);
            cx++
          )
            for (
              let cy = Math.floor((b.y - 12) / CELL);
              cy <= Math.floor((b.y + b.h + 12) / CELL);
              cy++
            )
              for (const d of cells.get(`${cx},${cy}`) ?? [])
                if (d.key !== own && touches(d, b)) return true;
          return false;
        },
      };
    };
    s.on("enterNode", ({ node, event }) => {
      if (overview || node.startsWith("gone:")) return;
      setHover({ path: node, x: event.x, y: event.y });
    });
    s.on("leaveNode", () => setHover(undefined));
    s.on("clickNode", ({ node }) => {
      if (overview) {
        openTopic(Number(node.slice("topic:".length)));
        return;
      }
      if (node.startsWith("gone:")) return;
      setSelected({ kind: "note", path: node });
    });
    // A dot's own menu: Open, Preview, Show around this note, Show in Files. Not for a topic's dot
    // on the overview, nor a note that has gone.
    s.on("rightClickNode", ({ node, event }) => {
      event.original.preventDefault();
      event.preventSigmaDefault();
      if (overview || node.startsWith("gone:")) return;
      const at = event.original as MouseEvent;
      setHover(undefined);
      setDotMenu({ path: node, x: at.clientX, y: at.clientY, keys: false });
    });
    s.on("clickEdge", ({ edge }) => {
      const [a, b] = g.extremities(edge);
      setSelected({ kind: "link", a, b });
    });
    s.on("clickStage", () => {
      setSelected(undefined);
      setAroundOnly(false);
    });
    sigma.current = s;
    // Sigma drew once as it was made, before the names above were listening: draw again with them.
    s.refresh({ skipIndexation: true });
    // Names are drawn on a canvas, which does not wait for the typefaces: drawn again once they are in.
    void document.fonts?.ready.then(() => {
      if (sigma.current !== s) return;
      measured.clear();
      s.refresh({ skipIndexation: true });
    });
    document.body.dataset.graphDrawn = String(g.order);
    const el = box.current;
    // For the browser tests, asked only when they ask: where a point of the map is on screen, a
    // node's colour as drawn, the camera, and the dots in view.
    (el as HTMLDivElement & { graphTest?: unknown }).graphTest = {
      onScreen: (x: number, y: number) => s.graphToViewport({ x, y: -y }),
      colour: (key: string) => s.getNodeDisplayData(key)?.color,
      camera: () => s.getCamera(),
      dots: () => {
        const out: { key: string; x: number; y: number; r: number }[] = [];
        g.forEachNode((key) => {
          const d = s.getNodeDisplayData(key);
          if (!d || d.hidden) return;
          const p = s.framedGraphToViewport({ x: d.x, y: d.y });
          out.push({ key, x: p.x, y: p.y, r: s.scaleSize(d.size) });
        });
        return out;
      },
    };
    /** The whole map fitted to its box, as a tidy does; the chosen note stays in view, and is
     *  come close to only when the whole map would draw it too small to see. */
    const fitMap = () => {
      s.setSetting("stagePadding", padding(el.clientWidth));
      const d =
        view.current.selected?.kind === "note"
          ? s.getNodeDisplayData(view.current.selected.path)
          : undefined;
      const camera = s.getCamera();
      const duration = still() ? 0 : 200;
      const asked = centredAt.current;
      const f =
        view.current.selected?.kind === "note"
          ? framedOf(s, view.current.selected.path)
          : undefined;
      if (
        f &&
        asked &&
        view.current.selected?.kind === "note" &&
        asked.path === view.current.selected.path &&
        Date.now() - asked.at < 2000
      ) {
        centredAt.current = undefined;
        camera.animate(
          { x: f.x, y: f.y, ratio: Math.min(camera.getState().ratio, 0.6) },
          { duration },
        );
      } else if (
        d &&
        !d.hidden &&
        view.current.selected?.kind === "note" &&
        (g.getNodeAttribute(view.current.selected.path, "size") as number) < 2.5
      )
        camera.animate({ x: d.x, y: d.y, ratio: 0.6 }, { duration });
      else camera.animatedReset({ duration });
    };
    // The map fills its box. When the box changes size by more than a scrollbar's width (the panel
    // opens or closes, the window or the column changes), the whole map is fitted to it again;
    // smaller changes keep your zoom and place. While the column's edge is being dragged the map is
    // only redrawn, and fitted once the drag ends, so the drag stays smooth.
    let fittedTo = { w: el.clientWidth, h: el.clientHeight };
    const refit = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      const k = dotScaleFor(el);
      if (k !== dotScale) {
        dotScale = k;
        s.refresh();
      } else s.refresh({ skipIndexation: true });
      if (isResizing()) return;
      if (Math.abs(w - fittedTo.w) <= 40 && Math.abs(h - fittedTo.h) <= 40) return;
      fittedTo = { w, h };
      fitMap();
    };
    const resized = new ResizeObserver(refit);
    resized.observe(el);
    window.addEventListener(COLUMN_RESIZED, refit);
    // A window moved to a screen with other pixels is drawn again at them, and picks the right note.
    let pixels: MediaQueryList | undefined;
    const repixel = () => {
      s.resize(true);
      s.refresh();
      watchPixels();
    };
    const watchPixels = () => {
      pixels?.removeEventListener("change", repixel);
      pixels = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      pixels.addEventListener("change", repixel);
    };
    watchPixels();
    // A new theme draws again in its colours.
    const retheme = () => {
      tokens.clear();
      s.setSetting("labelColor", { color: tk("--ink") });
      s.setSetting("defaultEdgeColor", tk("--graph-edge"));
      s.refresh();
    };
    window.addEventListener("pompom-theme", retheme);
    return () => {
      resized.disconnect();
      window.removeEventListener(COLUMN_RESIZED, refit);
      sized.disconnect();
      changed.disconnect();
      pixels?.removeEventListener("change", repixel);
      window.removeEventListener("pompom-theme", retheme);
      s.kill();
      sigma.current = undefined;
    };
  }, [shape]);

  // A past day's notes deleted since: drawn faint and grey beside the notes they linked to then.
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn again after the picture is made again
  useEffect(() => {
    const s = sigma.current;
    if (!s || !drawn) return;
    const g = s.getGraph();
    for (const key of g.nodes().filter((k) => k.startsWith("gone:"))) g.dropNode(key);
    if (!past) return;
    const nowOf = new Map(past.notes.map((n) => [n.path, n.now]));
    const linked = new Map<string, string[]>();
    for (const [a, b] of past.links) {
      linked.set(a, [...(linked.get(a) ?? []), b]);
      linked.set(b, [...(linked.get(b) ?? []), a]);
    }
    let i = 0;
    for (const n of past.notes) {
      if (n.now !== null) continue;
      const near = (linked.get(n.path) ?? [])
        .map((p) => nowOf.get(p))
        .flatMap((p) => (p && byPath.has(p) ? [byPath.get(p) as MapNote] : []));
      if (!near.length) continue;
      const x = near.reduce((t, m) => t + m.x, 0) / near.length;
      const y = near.reduce((t, m) => t + m.y, 0) / near.length;
      // A small, steady offset, so two deleted notes beside the same neighbours do not overlap.
      const a = (i++ * 2.399) % (Math.PI * 2);
      g.addNode(`gone:${n.path}`, {
        x: x + Math.cos(a) * 3,
        y: -(y + Math.sin(a) * 3),
        size: 3,
        label: `${n.title} (deleted since)`,
        color: tk("--line"),
        zIndex: 0,
        ring: n.private,
      });
    }
    sigma.current?.refresh();
  }, [past, drawn, byPath, shape]);

  // Anything else that changes only what is lit: the same picture, refreshed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are what the reducers read
  useEffect(() => {
    sigma.current?.refresh({ skipIndexation: true });
  }, [hidden, lines, light, lit, aroundSet, selected, pastPaths, colourBy, slotOf]);

  // The note asked for (by the address, or picked in Files) is brought to the middle; one chosen
  // from the keyboard or a list is brought into view when it is out of it, and left where it is
  // when it is in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: moves only when the choice does
  useEffect(() => {
    const s = sigma.current;
    const el = box.current;
    if (!s || !el || selected?.kind !== "note") return;
    if (!s.getNodeDisplayData(selected.path)) return;
    // Where the note sits, hidden or not (a hidden note's drawn place is not kept up to date).
    const d = framedOf(s, selected.path);
    if (!d) return;
    const asked = centreOn.current === selected.path;
    if (asked) {
      centreOn.current = undefined;
      // The panel opening next refits the map: the note asked for stays in the middle.
      centredAt.current = { path: selected.path, at: Date.now() };
    }
    const { width, height } = s.getDimensions();
    // A sheet from the bottom covers the map's foot: what is in view is above it.
    const sheetTop = sheet
      ? el.closest(".graph-card")?.querySelector(".graph-panel")?.getBoundingClientRect().top
      : undefined;
    const bottom =
      sheetTop === undefined
        ? height
        : Math.max(80, Math.min(height, sheetTop - el.getBoundingClientRect().top));
    // The filter and the ways in sit over the map's head: what is in view is below them too.
    const bar = el.closest(".graph-card")?.querySelector(".graph-bar")?.getBoundingClientRect();
    const head = bar
      ? Math.max(0, Math.min(bottom / 2, bar.bottom - el.getBoundingClientRect().top))
      : 0;
    const p = s.framedGraphToViewport(d);
    const M = 40;
    if (!asked && p.x > M && p.x < width - M && p.y > head + M && p.y < bottom - M) return;
    const camera = s.getCamera();
    const ratio = Math.min(camera.ratio, 0.6);
    // The note in the middle of what is in view.
    const a = s.viewportToFramedGraph({ x: 0, y: 0 });
    const b = s.viewportToFramedGraph({ x: 0, y: (height - bottom - head) / 2 });
    const k = ratio / camera.ratio;
    camera.animate(
      { x: d.x + (b.x - a.x) * k, y: d.y + (b.y - a.y) * k, ratio },
      { duration: still() ? 0 : 400 },
    );
  }, [selected, drawn]);

  const tidy = async (undo: boolean) => {
    if (tidying) return;
    setTidying(true);
    setArranged((a) => a + 1);
    setTidyNote(undo ? "Going back…" : "Rearranging the graph…");
    try {
      const m = await call<MapData>(
        "graph map",
        undo ? { undoTidy: true, all: true } : { tidy: true, all: true },
      );
      setMap(m);
      setArranged((a) => a + 1);
      allTopics();
      // Topics may be numbered afresh: none is left hidden by its old number.
      setHidden(new Set());
      setTidyNote(
        undo
          ? "Back to the graph as it was."
          : `Rearranged. ${m.tidied?.moved ?? 0} ${m.tidied?.moved === 1 ? "note" : "notes"} moved to another topic.`,
      );
    } catch (e) {
      setTidyNote(problem(e));
    } finally {
      setTidying(false);
    }
  };
  // The note says what happened, then goes.
  useEffect(() => {
    if (!tidyNote || tidying) return;
    const t = setTimeout(() => setTidyNote(undefined), 8000);
    return () => clearTimeout(t);
  }, [tidyNote, tidying]);

  // A dot's menu holds only what is already here: Open as Enter does, Preview as a click does (the
  // panel, with how it begins), the panel's Show around this note, and At hand's Show in Files.
  const dotItems = (path: string): MenuItem[] => [
    {
      label: "Open",
      // Enter opens the chosen dot: said only when it is this one.
      ...(selected?.kind === "note" && selected.path === path ? { key: "Enter" } : {}),
      run: () => (location.hash = noteHref(path)),
    },
    { label: "Preview", run: () => setSelected({ kind: "note", path }) },
    {
      label: "Show around this note",
      run: () => {
        setSelected({ kind: "note", path });
        setAroundOnly(true);
      },
    },
    { label: "Show in Files", run: () => showInFiles({ kind: "note", path }) },
  ];

  // Keyboard: arrows step to the neighbour that way, Enter opens, Escape steps back.
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (aroundOnly) setAroundOnly(false);
      else if (selected) setSelected(undefined);
      else if (inside) allTopics();
      return;
    }
    if (!drawn) return;
    const sel = selected?.kind === "note" ? selected.path : undefined;
    // The chosen dot's menu from the keys, as in Files: Shift-F10 or the menu key.
    if (sel && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
      e.preventDefault();
      const d = sigma.current?.getNodeDisplayData(sel);
      const r = box.current?.getBoundingClientRect();
      if (!d || !r || !sigma.current) return;
      const p = sigma.current.framedGraphToViewport({ x: d.x, y: d.y });
      setDotMenu({ path: sel, x: r.left + p.x + 8, y: r.top + p.y + 8, keys: true });
      return;
    }
    if (e.key === "Enter" && sel) {
      location.hash = noteHref(sel);
      return;
    }
    const dirs: Record<string, [number, number]> = {
      ArrowRight: [1, 0],
      ArrowLeft: [-1, 0],
      // The map's y grows downwards on screen.
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = dirs[e.key];
    if (!d) return;
    e.preventDefault();
    if (!sel) {
      const first = [...drawn.notes].sort((a, b) => b.backlinks - a.backlinks)[0];
      if (first) setSelected({ kind: "note", path: first.path });
      return;
    }
    const here = byPath.get(sel);
    if (!here) return;
    const shown = (p: string) => {
      const n = byPath.get(p);
      return !!n && !hidden.has(n.top ?? -2) && (!pastPaths || pastPaths.has(p));
    };
    const step = (paths: Iterable<string>, far: number) => {
      let best: { path: string; score: number } | undefined;
      for (const p of paths) {
        const n = byPath.get(p);
        if (!n || p === sel || !shown(p)) continue;
        const dx = n.x - here.x;
        const dy = n.y - here.y;
        const len = Math.hypot(dx, dy) || 1;
        const along = (dx * d[0] + dy * d[1]) / len;
        if (along <= 0.3) continue;
        const score = along * 2 - len / far;
        if (!best || score > best.score) best = { path: p, score };
      }
      return best?.path;
    };
    // A linked note that way first; else the nearest note that way, so a note on its own is
    // reached too.
    const linked = neighbours.get(sel);
    const next =
      (linked ? step([...linked.in, ...linked.out], 100) : undefined) ?? step(byPath.keys(), 10);
    if (next) setSelected({ kind: "note", path: next });
  };

  const hoverNote = hover ? byPath.get(hover.path) : undefined;
  const drawnTotal = drawn?.notes.length ?? 0;
  const reload = useCallback(() => {
    call<MapData>("graph map", { all: true }).then(setMap, () => {});
  }, []);
  // One light at a time: lighting from the box or a sentence lets go of a way in. Made once, so
  // the box does not ask again on every drawing.
  const lightFromBox = useCallback((l: Light) => {
    setWay(undefined);
    setLight(l);
  }, []);
  const pickWay = (id: string | undefined) => {
    setWay(id);
    const w = ways.find((x) => x.id === id);
    setLight(
      w
        ? {
            paths: new Set(w.notes.map((n) => n.path)),
            topics: new Set(w.topics.map((t) => t.topic)),
            said: w.sentence,
          }
        : NO_LIGHT,
    );
  };
  /** The notes the picture shows, for anyone who cannot point at them. */
  const listed = useMemo(() => {
    const all = (drawn?.notes ?? []).filter(
      (n) => !hidden.has(n.top ?? -2) && (!pastPaths || pastPaths.has(n.path)),
    );
    const some = light.paths ? all.filter((n) => light.paths?.has(n.path)) : all;
    return [...some].sort((a, b) => b.backlinks - a.backlinks || (a.title < b.title ? -1 : 1));
  }, [drawn, hidden, pastPaths, light.paths]);

  // The vault as it was on the slider's day, kept here so it lasts while the Map tab is not showing.
  const drawnNow = useRef(drawn);
  drawnNow.current = drawn;
  useEffect(() => {
    if (back === 0) {
      setPast(undefined);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      const paths = drawnNow.current?.notes.map((n) => n.path);
      call<PastDay>(
        "graph at",
        { date: localDay(back), limit: 3000, ...(paths ? { among: paths } : {}) },
        ctrl.signal,
      ).then(
        (r) => !ctrl.signal.aborted && setPast(r),
        () => {},
      );
    }, 150);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [back]);

  // The box, read as you type: what it recognised, and the notes it lights.
  const boxRead = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the map is up, not on each reading of it
  useEffect(() => {
    if (!map) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      const first = !boxRead.current;
      boxRead.current = true;
      if (!filterText.trim()) {
        setFound(undefined);
        // The box's first reading, empty, as the map comes: it has lit nothing, so it lets go of
        // nothing; a way in picked in the meantime stays lit (Linux runs, 18 November 2026).
        if (!first) lightFromBox(NO_LIGHT);
        return;
      }
      call<Filtered>("graph filter", { text: filterText, asWords }, ctrl.signal).then(
        (f) => {
          setFound(f);
          lightFromBox({
            paths: new Set(f.notes.map((n) => n.path)),
            topics: new Set(f.topics.map((x) => x.topic)),
            said: f.sentence,
          });
        },
        () => {},
      );
    }, 120);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [filterText, asWords, boxAsked, !!map, lightFromBox]);

  /** Why the selected note is not on the map as it stands, and the way to show it. */
  // biome-ignore lint/correctness/useExhaustiveDependencies: pickWay is made afresh each drawing
  const absent = useMemo((): Absent | undefined => {
    if (!selPath) return undefined;
    const n = byPath.get(selPath);
    if (!n) return undefined;
    if (light.paths && !light.paths.has(selPath)) {
      if (way) {
        const w = ways.find((x) => x.id === way);
        return {
          text: `Not among ${w ? w.name.toLowerCase() : "the notes shown on the graph"}`,
          button: "Show it",
          run: () => pickWay(undefined),
        };
      }
      if (light.from === "sentence")
        return {
          text: "Not among the notes this sentence picks out",
          button: "Show it",
          // The sentence's light goes; the box's words, if any, light the map again.
          run: () => setBoxAsked((n) => n + 1),
        };
      const notPrivate = found?.chips.find(
        (c) => c.kind === "private" && c.label === "not private",
      );
      if (n.private && notPrivate)
        return {
          text: "Not on the graph with this filter: it is private, and the filter says not private",
          button: "Show it",
          run: () => {
            const at = filterText.indexOf(notPrivate.text);
            setFilterText(
              at < 0
                ? ""
                : `${filterText.slice(0, at)} ${filterText.slice(at + notPrivate.text.length)}`
                    .replace(/\s+/g, " ")
                    .trim(),
            );
            return `Took “${notPrivate.text}” out of the filter; the rest of it stays.`;
          },
        };
      return {
        text: "Not on the graph with this filter",
        button: "Show it",
        run: () => {
          setFilterText("");
          setBoxAsked((n) => n + 1);
        },
      };
    }
    const t = topicById.get(n.top ?? -2);
    if (t && hidden.has(t.id))
      return {
        text: `Its topic, ${t.name}, is hidden`,
        button: "Show the topic",
        run: () => {
          const next = new Set(hidden);
          next.delete(t.id);
          setHidden(next);
        },
      };
    if (pastPaths && !pastPaths.has(selPath))
      return {
        text: `Not on the graph on ${localLabel(back)}`,
        button: "Show today",
        run: () => setBack(0),
      };
    return undefined;
  }, [
    selPath,
    byPath,
    light.paths,
    light.from,
    way,
    ways,
    found,
    filterText,
    topicById,
    hidden,
    pastPaths,
    back,
  ]);

  /** Whatever else narrows the map, said under the box while the Map tab is not showing. */
  const quiet: { key: string; text: string; undo: () => void; label: string }[] = [];
  if (!mapShowing) {
    const off = (map?.topics ?? []).filter((t) => hidden.has(t.id)).length;
    if (off)
      quiet.push({
        key: "topics",
        text: `${off} ${off === 1 ? "topic" : "topics"} hidden`,
        label: "Show every topic",
        undo: () => setHidden(new Set()),
      });
    const w = wide && way ? ways.find((x) => x.id === way) : undefined;
    if (w)
      quiet.push({
        key: "way",
        text: w.name,
        label: `Stop showing ${w.name.toLowerCase()}`,
        undo: () => pickWay(undefined),
      });
    if (back > 0)
      quiet.push({
        key: "past",
        text: `As of ${localLabel(back)}`,
        label: "Show the vault as it is today",
        undo: () => setBack(0),
      });
  }

  // The view as the screen shows it, for Print this view (one description shared with core).
  const printOn = usePiece("graph-print");
  const printView = {
    ...(inside?.topic ? { topic: inside.topic.id } : {}),
    ...(inside?.shown && inside.shown.pages > 1 ? { page: inside.shown.page } : {}),
    filter: filterText,
    asWords,
    ...(way ? { way } : {}),
    hidden: [...hidden].sort((a, b) => a - b),
    colourBy,
    lines,
    ...(back > 0 ? { past: String(back) } : {}),
    ...(aroundOnly && selPath ? { around: selPath } : {}),
  };

  /** The Map tab: the rest of the map's controls, in the left column. */
  const controls = (
    <div className="graph-side">
      {wide ? <WaysIn ways={ways} on={way} onPick={pickWay} /> : null}
      <Summary onLight={lightFromBox} version={changes.version} ready={!!map} />
      <TopicsList
        topics={map?.topics ?? []}
        slotOf={slotOf}
        hidden={hidden}
        onHidden={setHidden}
        onRenamed={reload}
        {...(map && !map.everything ? { onOpen: (id: number) => openTopic(id) } : {})}
      />
      <section className="graph-section">
        <h2 className="graph-label">Links</h2>
        <label className="graph-check">
          <input
            type="checkbox"
            checked={lines}
            onChange={(e) => setLines(e.currentTarget.checked)}
          />
          <span className="graph-line-sample" aria-hidden="true" />
          Links you made
        </label>
        <label className="graph-colour-by">
          <span>Colour by</span>
          <select value={colourBy} onChange={(e) => setColourBy(e.currentTarget.value as ColourBy)}>
            <option value="topic">topic</option>
            <option value="folder">folder</option>
            <option value="age">age</option>
            <option value="tag">tag</option>
          </select>
        </label>
      </section>
      <Views
        colourBy={colourBy}
        way={way}
        text={filterText}
        onColour={setColourBy}
        onWay={pickWay}
        onText={(t) => {
          setAsWords([]);
          setFilterText(t);
        }}
        ready={!!map}
      />
      <TimeSlider back={back} onBack={setBack} past={past} version={changes.version} />
    </div>
  );

  return (
    <div className="graph-page">
      <div className="graph-main">
        <div className={sheet ? "graph-card sheet" : "graph-card"} ref={card}>
          <div className="graph-stage">
            {/* Below 1,280 px it holds the ways in too, and sits above the map rather than on it,
                so the map is fitted below it. */}
            <div className={wide ? "graph-bar" : "graph-bar above"}>
              <FilterBox
                text={filterText}
                onText={(t) => {
                  setFilterText(t);
                  setAsWords([]);
                }}
                chips={filterText.trim() ? (found?.chips ?? []) : []}
                onAsWords={(t) => setAsWords((w) => [...w, t])}
              />
              {quiet.length ? (
                <ul className="graph-quiet" aria-label="Other filters on the graph">
                  {quiet.map((q) => (
                    <li key={q.key}>
                      <span>{q.text}</span>
                      <button type="button" aria-label={q.label} title={q.label} onClick={q.undo}>
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {/* Below 1,280 px the column slides over the map: the ways in sit on the map. */}
              {wide ? null : <WaysIn ways={ways} on={way} onPick={pickWay} row />}
              {inside ? (
                <p className="graph-crumb">
                  <button type="button" className="text-button" onClick={allTopics}>
                    All topics
                  </button>
                  {" › "}
                  {inside.topic?.name}
                  {inside.shown && inside.shown.pages > 1 ? (
                    <>
                      {" · "}page {inside.shown.page + 1} of {inside.shown.pages}{" "}
                      {inside.shown.page > 0 ? (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() =>
                            openTopic(inside.topic?.id ?? 0, (inside.shown?.page ?? 1) - 1)
                          }
                        >
                          Previous
                        </button>
                      ) : null}{" "}
                      {inside.shown.page + 1 < inside.shown.pages ? (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() =>
                            openTopic(inside.topic?.id ?? 0, (inside.shown?.page ?? 0) + 1)
                          }
                        >
                          Next
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>
            <div
              className="graph-canvas"
              ref={box}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the map is a widget the keyboard can walk
              tabIndex={noMap ? -1 : 0}
              role="application"
              aria-label={
                noMap
                  ? NO_MAP
                  : `The graph of your notes${drawn ? `: ${drawnTotal.toLocaleString()} notes. Arrow keys step from note to note, Enter opens one, Escape steps back.` : ", topics first. Open a topic from the list of topics to see its notes."}`
              }
              onKeyDown={onKey}
            >
              {/* Read once, as the box's own label. */}
              {noMap ? (
                <p className="graph-nomap" aria-hidden="true">
                  {NO_MAP}
                </p>
              ) : null}
            </div>
            {!drawn && map && !noMap ? (
              <p className="graph-hint">
                {map.notes.toLocaleString()} notes in {map.topics.length} topics. Click a topic, or
                open one from the list, to see its notes.
              </p>
            ) : null}
            {map && map.notes === 0 ? (
              <p className="graph-hint">
                Your notes will show here as a graph once there are some. Link one note to another
                with [[ and they join up.
              </p>
            ) : null}
            {status ? <p className="graph-status">{status}</p> : null}
            {again.failed && !map ? (
              <p className="graph-status" role="status">
                {again.failed}{" "}
                <button type="button" className="text-button" onClick={again.now}>
                  Try again now
                </button>
              </p>
            ) : null}
            {hoverNote && hover ? (
              <div className="graph-hover" style={{ left: hover.x + 16, top: hover.y + 12 }}>
                <strong>{hoverNote.title}</strong>
                {hoverNote.folder && !dayName(hoverNote.path) ? (
                  <span className="graph-hover-where">{hoverNote.folder}</span>
                ) : null}
                <span>
                  {neighbours.get(hoverNote.path)?.in.size ?? 0} links in,{" "}
                  {neighbours.get(hoverNote.path)?.out.size ?? 0} out
                  {hoverNote.edited ? ` · edited ${dayLabel(hoverNote.edited)}` : ""}
                </span>
              </div>
            ) : null}
            <div className={printOn ? "graph-corner graph-corner-print" : "graph-corner"}>
              {/* What a rearrange did, for a moment. What the button does is its name and its
                  tooltip: a line saying it again beside it was redundant (12 November 2026). */}
              {tidyNote ? <span className="graph-tidy-note">{tidyNote}</span> : null}
              {map?.can_undo_tidy ? (
                <button type="button" className="text-button" onClick={() => void tidy(true)}>
                  Back to the old graph
                </button>
              ) : null}
              {printOn ? (
                <PrintButton
                  view={printView}
                  version={changes.version}
                  arranged={arranged}
                  ready={!!map}
                />
              ) : null}
              <button
                type="button"
                className="graph-tidy"
                title="Find the topics again and lay every note out afresh; topics keep their names and colours where they can"
                disabled={tidying}
                onClick={() => void tidy(false)}
              >
                Rearrange the graph
              </button>
            </div>
          </div>
          {dotMenu ? (
            <FilesMenu
              x={dotMenu.x}
              y={dotMenu.y}
              label={`Actions for ${byPath.get(dotMenu.path)?.title ?? dotMenu.path}`}
              focus={dotMenu.keys}
              items={dotItems(dotMenu.path)}
              onClose={() => {
                const keys = dotMenu.keys;
                setDotMenu(undefined);
                if (keys) box.current?.focus({ preventScroll: true });
              }}
            />
          ) : null}
          {selected ? (
            <Panel
              sheet={sheet}
              selected={selected}
              byPath={byPath}
              neighbours={neighbours}
              aroundOnly={aroundOnly}
              absent={absent}
              said={panelSaid}
              onShow={(a) => {
                const said = a.run();
                setPanelSaid(typeof said === "string" ? said : undefined);
                if (selPath) centreOn.current = selPath;
              }}
              onAround={setAroundOnly}
              onSelect={(p) => setSelected({ kind: "note", path: p })}
              onClose={() => {
                setSelected(undefined);
                setAroundOnly(false);
                box.current?.focus();
              }}
            />
          ) : null}
        </div>
        {light.said ? (
          <p className="graph-said" aria-live="polite">
            {light.said}
          </p>
        ) : null}
        {drawn && listed.length ? (
          <details className="graph-list">
            <summary>
              {light.paths
                ? `List the ${listed.length.toLocaleString()} notes lit`
                : `List the ${listed.length.toLocaleString()} notes shown`}
            </summary>
            <ul>
              {listed.slice(0, 300).map((n) => (
                <li key={n.path}>
                  <button
                    type="button"
                    className="graph-panel-note"
                    onClick={() => setSelected({ kind: "note", path: n.path })}
                  >
                    {n.title}
                  </button>
                </li>
              ))}
            </ul>
            {listed.length > 300 ? (
              <p className="graph-help">and {(listed.length - 300).toLocaleString()} more</p>
            ) : null}
          </details>
        ) : null}
      </div>
      {mapSlot ? createPortal(controls, mapSlot) : null}
    </div>
  );
}

/** Why the selected note is not on the map, and the button that shows it; `run` may say what it did. */
interface Absent {
  text: string;
  button: string;
  run: () => string | undefined | void;
}

const stem = (p: string) => p.replace(/\.md$/, "").split("/").pop() ?? p;

/**
 * One box, on the map's own card: the chips it recognised, each taken back as words with one click,
 * and a × that clears it. Whatever lights or dims the map is explained where you look.
 */
function FilterBox({
  text,
  onText,
  chips,
  onAsWords,
}: {
  text: string;
  onText: (t: string) => void;
  chips: Chip[];
  onAsWords: (t: string) => void;
}) {
  return (
    <div className="graph-filter-box">
      <div className="graph-filter-field">
        <input
          id="graph-filter"
          className="graph-filter"
          aria-label="Filter"
          placeholder="Filter: a tag, folder or word"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => onText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && text) {
              e.preventDefault();
              e.stopPropagation();
              onText("");
            }
          }}
        />
        {text ? (
          <button
            type="button"
            className="graph-filter-clear"
            aria-label="Clear the filter"
            title="Clear the filter"
            onClick={() => {
              onText("");
              document.getElementById("graph-filter")?.focus();
            }}
          >
            ×
          </button>
        ) : null}
      </div>
      {chips.length ? (
        <ul className="graph-chips" aria-label="What the filter understood">
          {chips.map((c) => (
            <li key={`${c.kind}:${c.text}`} className="graph-chip">
              <span>{c.label}</span>
              <button
                type="button"
                aria-label={`Search "${c.text}" as words instead`}
                title="Search these words instead"
                onClick={() => onAsWords(c.text)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The ways in: each a question answered in words, lighting its notes. */
function WaysIn({
  ways,
  on,
  onPick,
  row = false,
}: {
  ways: Way[];
  on: string | undefined;
  onPick: (id: string | undefined) => void;
  /** On the map, under the box: one row of chips, no heading. */
  row?: boolean;
}) {
  // On the map, a row that scrolls sideways fades at an edge with more beyond it.
  const [fades, measure] = useFades<HTMLDivElement>(ways, true);
  if (!ways.length) return null;
  const chips = (
    <div
      className={row ? "graph-ways graph-ways-row" : "graph-ways"}
      {...(row ? { ref: fades, onScroll: measure } : {})}
    >
      {ways.map((w) => (
        <button
          key={w.id}
          type="button"
          className="graph-way"
          aria-pressed={on === w.id}
          onClick={() => onPick(on === w.id ? undefined : w.id)}
        >
          {w.name}
        </button>
      ))}
    </div>
  );
  if (row) return chips;
  return (
    <section className="graph-section">
      <h2 className="graph-label">Show on the graph</h2>
      {chips}
    </section>
  );
}

/** A few sentences worked out from the map; each lights what it names. */
function Summary({
  onLight,
  version,
  ready,
}: {
  onLight: (l: Light) => void;
  version: number;
  ready: boolean;
}) {
  const [sentences, setSentences] = useState<Sentence[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the vault changes
  useEffect(() => {
    if (!ready) return;
    let live = true;
    call<{ sentences: Sentence[] }>("graph summary", {}).then(
      (r) => live && setSentences(r.sentences),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [version, ready]);
  if (!sentences.length) return null;
  return (
    <section className="graph-section">
      <h2 className="graph-label">What this shows</h2>
      <ul className="graph-sentences">
        {sentences.map((s) => (
          <li key={s.text}>
            <button
              type="button"
              className="graph-sentence"
              onClick={() => {
                onLight({
                  paths: s.notes.length ? new Set(s.notes) : null,
                  topics: s.topics.length ? new Set(s.topics) : null,
                  said: s.text,
                  from: "sentence",
                });
                // Over the map in a narrow window, the column steps aside to show what lit.
                closeOver();
              }}
            >
              {s.text}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** How many topics show before "All N topics" (29 November 2026). */
const TOPICS_FIRST = 8;

/**
 * Topics with checkboxes and colours; your names in ink, Pompom's marked as its suggestion. The
 * column scrolls as one (29 November 2026): the list has no box of its own; it shows the 8
 * largest topics, and any unticked one so a hidden topic is never out of sight, then a quiet
 * "All N topics" that unfolds the rest in place, and "Fewer" that folds them back.
 */
function TopicsList({
  topics,
  hidden,
  onHidden,
  onRenamed,
  onOpen,
  slotOf,
}: {
  topics: Topic[];
  slotOf: (t: Topic) => number;
  hidden: Set<number>;
  onHidden: (h: Set<number>) => void;
  onRenamed: () => void;
  /** In a vault drawn topics first: open a topic's notes from the list, without pointing. */
  onOpen?: (id: number) => void;
}) {
  const [editing, setEditing] = useState<number | undefined>();
  const [name, setName] = useState("");
  const [said, setSaid] = useState<string | undefined>();
  const [all, setAll] = useState(false);
  const save = async (t: Topic) => {
    try {
      await call("graph topic rename", { topic: t.id, name });
      setEditing(undefined);
      setSaid(undefined);
      onRenamed();
    } catch (e) {
      setSaid(problem(e));
    }
  };
  if (!topics.length) return null;
  const pompom = topics.some((t) => t.named_by !== "you");
  const largest = new Set(
    [...topics]
      .sort((a, b) => b.notes - a.notes)
      .slice(0, TOPICS_FIRST)
      .map((t) => t.id),
  );
  const folds = topics.length > TOPICS_FIRST;
  // In the list's own order; the one being renamed stays too.
  const shown =
    all || !folds
      ? topics
      : topics.filter((t) => largest.has(t.id) || hidden.has(t.id) || editing === t.id);
  return (
    <section className="graph-section">
      <h2 className="graph-label">{pompom ? "Topics, named by Pompom" : "Topics"}</h2>
      <ul className="graph-topics" id="graph-topics">
        {shown.map((t) => (
          <li key={t.id}>
            {editing === t.id ? (
              <form
                className="graph-rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save(t);
                }}
              >
                <input
                  // biome-ignore lint/a11y/noAutofocus: opened by the user to type a name
                  autoFocus
                  aria-label={`A name for ${t.name}`}
                  placeholder={t.name}
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    // Only the naming stops; the focus stays in the column.
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setEditing(undefined);
                    }
                  }}
                />
                <button type="submit" className="text-button">
                  Save
                </button>
              </form>
            ) : (
              <>
                <label className="graph-check">
                  <input
                    type="checkbox"
                    checked={!hidden.has(t.id)}
                    onChange={(e) => {
                      const next = new Set(hidden);
                      if (e.currentTarget.checked) next.delete(t.id);
                      else next.add(t.id);
                      onHidden(next);
                    }}
                  />
                  <span
                    className="graph-dot"
                    style={{
                      background: slotOf(t) < 0 ? "var(--muted-2)" : `var(--topic-${slotOf(t)})`,
                    }}
                    aria-hidden="true"
                  />
                  <span
                    className={
                      t.named_by === "you" ? "graph-topic-name" : "graph-topic-name suggested"
                    }
                    title={t.named_by === "you" ? undefined : "Named from its notes"}
                  >
                    {t.name}
                  </span>
                  <span className="graph-count" {...countMark("topic-notes")}>
                    {t.notes.toLocaleString()}
                  </span>
                </label>
                {t.kind === "topic" ? (
                  <button
                    type="button"
                    className="graph-rename-button"
                    aria-label={`Rename ${t.name}`}
                    title="Your own name for this topic, kept in your Private folder"
                    onClick={() => {
                      setEditing(t.id);
                      setName(t.named_by === "you" ? t.name : "");
                    }}
                  >
                    Rename
                  </button>
                ) : (
                  <span className="graph-rename-button" aria-hidden="true" />
                )}
                {onOpen ? (
                  <button
                    type="button"
                    className="graph-open-topic"
                    aria-label={`Open ${t.name}`}
                    onClick={() => onOpen(t.id)}
                  >
                    Open
                  </button>
                ) : null}
              </>
            )}
          </li>
        ))}
      </ul>
      {folds ? (
        <button
          type="button"
          className="text-button graph-topics-more"
          aria-expanded={all}
          aria-controls="graph-topics"
          onClick={() => setAll(!all)}
        >
          {all ? "Fewer" : `All ${topics.length.toLocaleString()} topics`}
        </button>
      ) : null}
      {said ? <p className="edit-notice">{said}</p> : null}
    </section>
  );
}

/**
 * A scrolling box that fades at an edge with more beyond it (data-more, styles.css), so a row cut
 * by the edge reads as "more this way". Measured on scroll, on resize and when `content` changes.
 */
function useFades<T extends HTMLElement>(content: unknown, across = false) {
  const ref = useRef<T>(null);
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const more = (
      across
        ? [
            el.scrollLeft > 1 ? "before" : "",
            el.scrollLeft + el.clientWidth < el.scrollWidth - 1 ? "after" : "",
          ]
        : [
            el.scrollTop > 1 ? "above" : "",
            el.scrollTop + el.clientHeight < el.scrollHeight - 1 ? "below" : "",
          ]
    )
      .filter(Boolean)
      .join(" ");
    if (el.dataset.more !== more) el.dataset.more = more;
  }, [across]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the content changes
  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return;
    const r = new ResizeObserver(measure);
    r.observe(el);
    return () => r.disconnect();
  }, [content, measure]);
  return [ref, measure] as const;
}

/** Saved views: the box's words and the colour, kept in your Private folder. */
function Views({
  colourBy,
  way,
  text,
  onColour,
  onWay,
  onText,
  ready,
}: {
  colourBy: ColourBy;
  way: string | undefined;
  /** The filter box's words. */
  text: string;
  onColour: (c: ColourBy) => void;
  onWay: (id: string | undefined) => void;
  onText: (t: string) => void;
  ready: boolean;
}) {
  const [views, setViews] = useState<SavedView[]>([]);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [said, setSaid] = useState<string | undefined>();
  useEffect(() => {
    if (!ready) return;
    let live = true;
    call<{ views: SavedView[] }>("graph views", {}).then(
      (r) => live && setViews(r.views),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [ready]);
  const save = async () => {
    try {
      const r = await call<{ views: SavedView[] }>("graph view save", {
        name,
        text,
        colour: colourBy,
        ...(way ? { way } : {}),
      });
      setViews(r.views);
      setNaming(false);
      setName("");
      setSaid(undefined);
    } catch (e) {
      setSaid(problem(e));
    }
  };
  const open = (v: SavedView) => {
    onColour(v.colour);
    // The box reads the view's words as if typed; a way in lights instead of them.
    onText(v.way ? "" : v.text);
    onWay(v.way);
  };
  const remove = async (v: SavedView) => {
    try {
      setViews((await call<{ views: SavedView[] }>("graph view delete", { name: v.name })).views);
    } catch (e) {
      setSaid(problem(e));
    }
  };
  return (
    <section className="graph-section">
      <h2 className="graph-label">Saved views</h2>
      {views.length ? (
        <ul className="graph-views">
          {views.map((v) => (
            <li key={v.name}>
              <button
                type="button"
                className="graph-view"
                onClick={() => {
                  open(v);
                  closeOver();
                }}
              >
                {v.name}
              </button>
              <button
                type="button"
                className="graph-view-delete"
                aria-label={`Delete the view ${v.name}`}
                onClick={() => void remove(v)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="graph-help">
          What is in the Filter box, what is shown on the graph and the colour, kept under a name.
        </p>
      )}
      {naming ? (
        <form
          className="graph-rename"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: opened by the user to type a name
            autoFocus
            aria-label="A name for this view"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setNaming(false);
              }
            }}
          />
          <button type="submit" className="text-button" disabled={!name.trim()}>
            Save
          </button>
        </form>
      ) : (
        <button type="button" className="text-button" onClick={() => setNaming(true)}>
          Save this view
        </button>
      )}
      {said ? <p className="edit-notice">{said}</p> : null}
    </section>
  );
}

/** Show the vault as of a day: drag left to see it as it was. */
function TimeSlider({
  back,
  onBack: setBack,
  past,
  version,
}: {
  back: number;
  onBack: (n: number) => void;
  past: PastDay | undefined;
  version: number;
}) {
  const [began, setBegan] = useState<number | null | undefined>();
  const [changed, setChanged] = useState<Changes | undefined>();
  const [reading, setReading] = useState<number | null>(null);
  const [saves, setSaves] = useState<{ id: string; at: number; name: string }[]>([]);
  const [playing, setPlaying] = useState(false);
  // Save points, marked on the slider; none until the vault has history.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the vault changes
  useEffect(() => {
    let live = true;
    call<{ savepoints: { id: string; at: number; name: string }[] }>("savepoint list", {}).then(
      (r) => live && setSaves(r.savepoints),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [version]);
  // When history began, asked once the map is up, never in its way.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the vault changes
  useEffect(() => {
    let live = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    let wait = 2000;
    let last: number | null = null;
    const ask = () =>
      call<{ began: number | null; reading: boolean; through: number | null }>(
        "graph history",
        {},
      ).then(
        (r) => {
          if (!live) return;
          setBegan(r.began);
          setReading(r.reading ? r.through : null);
          // Still reading: asked again shortly, so "Reading the vault's history" goes when it is
          // done, though nothing in the vault changes meanwhile (it stayed until the next change).
          // A read that is not moving (history it cannot read) is asked less and less often, up to
          // once a minute, since each ask starts the read again.
          if (!r.reading) return;
          if (r.through === last) wait = Math.min(wait * 2, 60_000);
          last = r.through;
          t = setTimeout(ask, wait);
        },
        () => live && setBegan(null),
      );
    t = setTimeout(ask, 1500);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [version]);
  // Days on this computer's calendar: today at the right end, a year before history began at the
  // left, for the approximate past of a vault older than its history.
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.max(1, Math.round((todayStart - (began ?? todayStart)) / DAY) + 365);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what changed is asked again for each day
  useEffect(() => setChanged(undefined), [back]);
  // The first of each month in the slider's range, as days back from today, oldest first.
  const months = useMemo(() => {
    const out: { back: number; label: string; year: boolean }[] = [];
    const first = new Date(todayStart - days * DAY);
    for (
      let d = new Date(first.getFullYear(), first.getMonth() + 1, 1);
      d.getTime() <= todayStart;
      d = new Date(d.getFullYear(), d.getMonth() + 1, 1)
    ) {
      const b = Math.round((todayStart - d.getTime()) / DAY);
      out.push({
        back: b,
        label:
          d.getMonth() === 0
            ? String(d.getFullYear())
            : d.toLocaleDateString("en-GB", { month: "short" }),
        year: d.getMonth() === 0,
      });
    }
    return out;
  }, [todayStart, days]);
  // Where a day sits along the slider, allowing for the thumb's width at either end.
  const along = (b: number) => {
    const f = (days - b) / days;
    return `calc(${(f * 100).toFixed(3)}% + ${(0.5 - f).toFixed(3)} * var(--graph-thumb))`;
  };
  // Play: the vault's growth, a month at a time from the slider's left end (or the day shown) to
  // today, slowly enough for each month's picture to come. Anything else touching the slider stops it.
  const backNow = useRef(back);
  backNow.current = back;
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const next = months.find((m) => m.back < backNow.current);
      if (!next) {
        setBack(0);
        setPlaying(false);
        return;
      }
      setBack(next.back);
    }, 900);
    return () => clearInterval(t);
  }, [playing, months, setBack]);
  const play = () => {
    if (playing) return setPlaying(false);
    if (back === 0 || !months.some((m) => m.back < back)) setBack(months[0]?.back ?? days);
    setPlaying(true);
  };
  const showChanges = async () => {
    const at = back;
    try {
      // Since the end of the day shown: what came after the picture.
      const r = await call<Changes>("graph changes", { since: localDay(at - 1), limit: 50 });
      if (at === back) setChanged(r);
    } catch {
      // Nothing to add.
    }
  };
  return (
    <section className="graph-section">
      <label className="graph-label" htmlFor="graph-slider">
        Show the vault as of
      </label>
      <input
        id="graph-slider"
        type="range"
        className="graph-slider"
        min={0}
        max={days}
        step={1}
        // Today is at the right: drag left to go back.
        value={days - back}
        aria-valuetext={back === 0 ? "Today" : localLabel(back)}
        onChange={(e) => {
          setPlaying(false);
          setBack(Math.max(0, days - Number(e.currentTarget.value)));
        }}
      />
      <div className="graph-slider-marks">
        {months.map((m) => (
          <span
            key={m.back}
            className={m.year ? "graph-month graph-year" : "graph-month"}
            style={{ left: along(m.back) }}
            // A name near an end starts or ends at its mark, so it never reaches past the column.
            data-edge={
              (days - m.back) / days < 0.12
                ? "start"
                : (days - m.back) / days > 0.88
                  ? "end"
                  : undefined
            }
            aria-hidden="true"
          >
            {
              // The column is narrow: each year by its January, every month only when few show.
              m.year || months.length <= 6 ? (
                <span className="graph-month-name">{m.label}</span>
              ) : null
            }
          </span>
        ))}
        {saves
          .filter((p) => p.at >= todayStart - days * DAY)
          .map((p) => {
            const b = Math.max(0, Math.round((todayStart - p.at) / DAY));
            return (
              <button
                key={p.id}
                type="button"
                className="graph-savepoint"
                style={{ left: along(b) }}
                title={`Save point: ${p.name}, ${dayLabel(p.at)}`}
                aria-label={`Show the vault at the save point ${p.name}, ${dayLabel(p.at)}`}
                onClick={() => {
                  setPlaying(false);
                  setBack(b);
                }}
              />
            );
          })}
      </div>
      {months.length > 0 ? (
        <button
          type="button"
          className="text-button graph-play"
          onClick={play}
          aria-pressed={playing}
        >
          {playing ? "Pause" : back === 0 ? "Play the vault's growth" : "Play from here"}
        </button>
      ) : null}
      <p className="graph-help" aria-live="polite">
        {back === 0
          ? "Today. Drag left to open the vault as it was."
          : past
            ? past.sentence
            : `${localLabel(back)}…`}
      </p>
      {reading !== null ? (
        <p className="graph-help">
          Reading the vault's history:{" "}
          {new Date(reading).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}. Days
          not read yet show as they are now.
        </p>
      ) : null}
      {back !== 0 && past ? (
        <button type="button" className="text-button" onClick={() => void showChanges()}>
          What changed since then
        </button>
      ) : null}
      {changed ? (
        <div className="graph-changes">
          <p>{changed.sentence}</p>
          <ul>
            {changed.added.slice(0, 20).map((n) => (
              <li key={`+${n.path}`}>
                <a href={noteHref(n.path)}>+ {n.title}</a>
              </li>
            ))}
            {changed.removed.slice(0, 20).map((n) => (
              <li key={`-${n.path}`} className="graph-removed">
                − {n.title}
              </li>
            ))}
            {changed.renamed.slice(0, 20).map((n) => (
              <li key={`>${n.to}`}>
                <a href={noteHref(n.to)}>
                  {n.from.replace(/\.md$/, "")} → {n.title}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/** A note's folder, worth saying only when it is not just the note's name again. */
const where = (folder: string | undefined, title: string) => !!folder && folder !== title;

/** The selected note, or why two notes are connected. */
function Panel({
  sheet,
  selected,
  byPath,
  neighbours,
  aroundOnly,
  absent,
  said,
  onShow,
  onAround,
  onSelect,
  onClose,
}: {
  /** A sheet from the bottom (a phone, a narrow window) rather than docked beside the map. */
  sheet: boolean;
  selected: Selection;
  byPath: Map<string, MapNote>;
  neighbours: Map<string, { in: Set<string>; out: Set<string> }>;
  aroundOnly: boolean;
  /** Why the note is not on the map as it stands, with the way to show it. */
  absent: Absent | undefined;
  /** What the last of those buttons did, when it did less than everything. */
  said: string | undefined;
  onShow: (a: Absent) => void;
  onAround: (on: boolean) => void;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const [about, setAbout] = useState<string | undefined>();
  const [peek, setPeek] = useState<string | undefined>();
  const [why, setWhy] = useState<{ links: Passage[]; sentence: string } | undefined>();
  const key = selected.kind === "note" ? selected.path : `${selected.a}\0${selected.b}`;
  const [body, edges] = useFades<HTMLDivElement>(
    `${key}\0${about}\0${why?.links.length}\0${peek?.length}`,
  );
  // As a sheet it opens low, showing the note, its sentence and its buttons with the map above
  // it; dragged up by its handle, a click on the handle, or a scroll of its lists shows the rest.
  const [tall, setTall] = useState(false);
  const [dragged, setDragged] = useState<number | undefined>();
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; h: number; moved: boolean } | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: low again for each selection
  useEffect(() => {
    setTall(false);
    setDragged(undefined);
  }, [key]);
  const handle = sheet ? (
    <button
      type="button"
      className="graph-sheet-handle"
      aria-label={tall ? "Show less of the panel" : "Show all of the panel"}
      aria-expanded={tall}
      title={tall ? "Show less" : "Show all"}
      onPointerDown={(e) => {
        const h = panel.current?.getBoundingClientRect().height;
        if (h === undefined) return;
        drag.current = { y: e.clientY, h, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const by = d.y - e.clientY;
        if (Math.abs(by) > 4) d.moved = true;
        if (d.moved) setDragged(Math.max(160, Math.min(window.innerHeight * 0.9, d.h + by)));
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d?.moved) return;
        // Left where it is nearer: low or tall.
        const h = d.h + d.y - e.clientY;
        setTall(h > window.innerHeight * 0.62);
        setDragged(undefined);
      }}
      onClick={() => {
        const d = drag.current;
        drag.current = undefined;
        if (d?.moved) return;
        setTall((t) => !t);
      }}
    />
  ) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again for each selection
  useEffect(() => {
    let live = true;
    setAbout(undefined);
    setPeek(undefined);
    setWhy(undefined);
    if (selected.kind === "note") {
      call<{ note?: Sentence }>("graph summary", { note: selected.path }).then(
        (r) => live && setAbout(r.note?.text),
        () => {},
      );
      // The start of the note, below its links, filling what height the panel has left.
      loadPreview(selected.path).then(
        (r) => live && setPeek(r.html),
        () => {},
      );
    } else
      call<{ links: Passage[]; sentence: string }>("graph why", {
        a: selected.a,
        b: selected.b,
      }).then(
        (r) => live && setWhy(r),
        () => {},
      );
    return () => {
      live = false;
    };
  }, [key]);
  const title = (p: string) => byPath.get(p)?.title ?? p.replace(/\.md$/, "").split("/").pop() ?? p;
  const list = (paths: Set<string> | undefined, label: string): ReactNode =>
    paths?.size ? (
      <>
        <h3 className="graph-panel-sub">{label}</h3>
        <ul className="graph-panel-list">
          {[...paths]
            .sort((a, b) => (byPath.get(b)?.backlinks ?? 0) - (byPath.get(a)?.backlinks ?? 0))
            .slice(0, 40)
            .map((p) => (
              <li key={p}>
                <button type="button" className="graph-panel-note" onClick={() => onSelect(p)}>
                  {title(p)}
                </button>
              </li>
            ))}
        </ul>
      </>
    ) : null;
  const name = selected.kind === "note" ? title(selected.path) : "";
  return (
    <section
      ref={panel}
      className={sheet && tall ? "graph-panel tall" : "graph-panel"}
      style={dragged === undefined ? undefined : { height: dragged, transition: "none" }}
      aria-label="Selected"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      {/* Outside the scrolling part, so it stays in view however long the lists are. */}
      <button type="button" className="graph-panel-close" aria-label="Close" onClick={onClose}>
        ×
      </button>
      {handle}
      <div
        className="graph-panel-body"
        ref={body}
        onScroll={(e) => {
          edges();
          if (sheet && !tall && e.currentTarget.scrollTop > 24) setTall(true);
        }}
      >
        {selected.kind === "note" ? (
          <>
            <h2 className="graph-panel-title">{name}</h2>
            {where(byPath.get(selected.path)?.folder, name) && !dayName(selected.path) ? (
              <p className="graph-panel-where">{byPath.get(selected.path)?.folder}</p>
            ) : null}
            {about ? (
              <p className="graph-panel-about">
                {withoutName(withoutName(about, name), stem(selected.path))}
              </p>
            ) : null}
            {absent ? <p className="graph-panel-absent">{absent.text}.</p> : null}
            {said ? (
              <p className="graph-panel-said" aria-live="polite">
                {said}
              </p>
            ) : null}
            <div className="graph-panel-actions">
              <a className="settings-button" href={noteHref(selected.path)}>
                Open
              </a>
              {absent ? (
                <button type="button" className="settings-button" onClick={() => onShow(absent)}>
                  {absent.button}
                </button>
              ) : (
                <button
                  type="button"
                  className="settings-button"
                  aria-pressed={aroundOnly}
                  onClick={() => onAround(!aroundOnly)}
                >
                  {aroundOnly ? "Show everything" : "Show around this note"}
                </button>
              )}
            </div>
            {list(neighbours.get(selected.path)?.in, "Links here")}
            {list(neighbours.get(selected.path)?.out, "Links to")}
            {peek ? (
              <>
                <h3 className="graph-panel-sub">How it begins</h3>
                <div
                  className="graph-panel-peek note-body"
                  // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by the core renderer
                  dangerouslySetInnerHTML={{ __html: peek }}
                />
              </>
            ) : null}
          </>
        ) : (
          <>
            <h2 className="graph-panel-title">
              {title(selected.a)} and {title(selected.b)}
            </h2>
            {why ? (
              <p className="graph-panel-about">
                {selected.kind === "link"
                  ? namedDays(why.sentence, [selected.a, selected.b])
                  : why.sentence}
              </p>
            ) : null}
            {why?.links.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a note can link twice from one place
              <blockquote key={i} className="graph-why">
                <a href={noteHref(l.from)} className="graph-why-from">
                  {title(l.from)}
                  {l.headings.length ? ` › ${shownWords(l.headings.join(" › "))}` : ""}
                </a>
                <p>{shownWords(l.text)}</p>
              </blockquote>
            ))}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * Core's sentence about a note starts with the note's name, for the CLI and guest agents; the panel
 * names the note just above it, so there the sentence starts with what is new.
 */
export function withoutName(sentence: string, name: string): string {
  if (!name || !sentence.startsWith(`${name}: `)) return sentence;
  const rest = sentence.slice(name.length + 2);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}
