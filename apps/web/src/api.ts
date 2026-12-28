import {
  dropReload,
  keepOnLeave,
  type ReloadEntry,
  type ReloadMeta,
  startedFrom,
  writeReload,
} from "./live/reloadKeep.ts";
import { ownWindow } from "./ownWindow.ts";
import { setSiteIcons, withSiteIcons } from "./siteIcons.ts";
import {
  type GiveBack,
  giveBackOf,
  heardServed,
  mayLoadFor,
  startTargets,
  type Targets,
} from "./staleMove.ts";
import {
  type BuildAnswer,
  compareBuild,
  entryOf,
  FEED_MOST,
  FEED_STEADY,
  feedRetryMs,
  LOOK_EVERY,
  oneLookAtATime,
  protocolAnswer,
  REST_LOOK_FAST,
  type ReloadReason,
  restLookIn,
} from "./versionCheck.ts";

// The browser talks to the local server only: commands over POST /api/<name>, changes over /ws.

export interface ApiError {
  code: string;
  message: string;
  /** Plain facts for the next step, such as a free name to use instead. */
  data?: Record<string, string>;
}

export class CommandFailed extends Error {
  readonly code: string;
  readonly data: Record<string, string>;
  constructor(error: ApiError) {
    super(error.message);
    this.code = error.code;
    this.data = error.data ?? {};
  }
}

/**
 * The two parts of this browser's session that the page keeps, beside the cookie the browser sends
 * itself. The page's storage is kept apart for each port, unlike cookies.
 */
function part(name: "header" | "file"): string {
  try {
    return localStorage.getItem(`pompom.${name}`) ?? "";
  } catch {
    return "";
  }
}

const hex = (b: ArrayBuffer) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const base64url = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const FILE_LINK = /(\s(?:src|href)=")\/(file|opened-file)\/([^"?#]*)"/g;

/**
 * Attachments load as images and links, which carry no headers, so each `/file/` address gets a key
 * for that one file: an HMAC of its path, keyed with the hash of the session's file secret. A copied
 * image address then opens that image and nothing else.
 */
export async function withFileKeys(html: string): Promise<string> {
  // An opened file's picture is keyed by `/opened/<grant>/<name>`, a path no vault file has.
  const paths = new Set<string>();
  for (const m of html.matchAll(FILE_LINK))
    paths.add(m[2] === "file" ? (m[3] as string) : `/opened/${m[3]}`);
  if (paths.size === 0) return html;
  const enc = new TextEncoder();
  const secretHash = hex(await crypto.subtle.digest("SHA-256", enc.encode(part("file"))));
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secretHash),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const keys = new Map<string, string>();
  for (const encoded of paths) {
    try {
      const path = encoded.split("/").map(decodeURIComponent).join("/");
      keys.set(encoded, base64url(await crypto.subtle.sign("HMAC", key, enc.encode(path))));
    } catch {
      // Not a path the server would serve either.
    }
  }
  return html.replace(FILE_LINK, (whole, attr: string, kind: string, encoded: string) => {
    const k = keys.get(kind === "file" ? encoded : `/opened/${encoded}`);
    return k ? `${attr}/${kind}/${encoded}?k=${k}"` : whole;
  });
}

/** The keyed `/file/` address of one attachment, as `withFileKeys` gives inside rendered notes. */
export async function fileHref(path: string): Promise<string> {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const html = await withFileKeys(` src="/file/${encoded}"`);
  return /src="([^"]*)"/.exec(html)?.[1] ?? `/file/${encoded}`;
}

/** A PDF in the vault, opened in a new tab at a page (the browser's viewer reads `#page=`). */
export async function openPdfAt(path: string, page?: number): Promise<void> {
  window.open(`${await fileHref(path)}${page ? `#page=${page}` : ""}`, "_blank", "noopener");
}

/** The keyed address of a picture or PDF an opened folder shows: `rel` is its name in the grant. */
export async function openedFileHref(grant: string, rel: string): Promise<string> {
  const encoded = [grant, ...rel.split("/")].map(encodeURIComponent).join("/");
  const html = await withFileKeys(` src="/opened-file/${encoded}"`);
  return /src="([^"]*)"/.exec(html)?.[1] ?? `/opened-file/${encoded}`;
}

/**
 * The keyed address of a capture's picture for Pompom's own screens: `/capture/<id>/<revision>`,
 * keyed over that path, which starts with `/` and so is never a vault path's key.
 */
export async function capturePictureHref(
  id: string,
  revision: number,
  width: number,
): Promise<string> {
  const path = `/capture/${encodeURIComponent(id)}/${revision}`;
  return `${path}?w=${width}&k=${await (await pathKeyer())(path)}`;
}

/**
 * Signs a server path with the file secret's keyed hash (the capture's and the site icon's
 * addresses): one key, made once per call, so many paths sign together.
 */
async function pathKeyer(): Promise<(path: string) => Promise<string>> {
  const enc = new TextEncoder();
  const secretHash = hex(await crypto.subtle.digest("SHA-256", enc.encode(part("file"))));
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secretHash),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return async (path) => base64url(await crypto.subtle.sign("HMAC", key, enc.encode(path)));
}

/**
 * Which sites have an icon, with each keyed picture address: at the app's start and whenever the
 * server says a new one was kept. Failing costs only the icons.
 */
const signedIcons = new Map<string, string>();
let signedWith = "";
let iconLoads = 0;
export async function loadSiteIcons(): Promise<void> {
  const mine = ++iconLoads;
  if (!(await pieces())["link-titles"]) return;
  try {
    const { sites } = await call<{ sites: { host: string; name: string }[] }>("link icons", {});
    // A new secret (the server started again) signs every address afresh. Read with no await
    // before pathKeyer reads it too, so this load signs with this secret alone.
    const secret = part("file");
    if (signedWith !== secret) {
      signedIcons.clear();
      signedWith = secret;
    }
    const sign = await pathKeyer();
    // Signed together, and a site signed before keeps its address (ultrareview: one by one).
    const list = await Promise.all(
      sites
        .filter(({ name }) => /^[0-9a-f]+$/.test(name))
        .map(async ({ host, name }) => {
          const path = `/site-icon/${name}`;
          const done = signedIcons.get(path);
          if (done) return { host, address: done };
          const address = `${path}?k=${await sign(path)}`;
          // A load begun before the secret changed keeps none of its addresses (Codex review).
          if (signedWith === secret) signedIcons.set(path, address);
          return { host, address };
        }),
    );
    // A newer load sets the icons instead.
    if (signedWith !== secret || mine !== iconLoads) return;
    setSiteIcons(list);
    window.dispatchEvent(new CustomEvent("pompom-site-icons"));
  } catch {
    // A link keeps its arrow.
  }
}

/** Renders of a saved note under way, by what was asked: a second asker shares the first's. */
const rendering = new Map<string, Promise<unknown>>();

/**
 * Something changed in the vault (App's feed): a render already under way may have been answered
 * before it, so it is shared no more and the next asker reads the note anew. Without this, an
 * editor made after the change took the older answer, and a picture copied in as its note opened
 * stayed a missing link (a-late-picture, 6 December 2026).
 */
export function heardVaultChange() {
  rendering.clear();
}

/** A note opened afresh: it shares no render an earlier opening asked for. */
export function forgetRenders() {
  rendering.clear();
}

export async function call<T>(
  command: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  /**
   * Share a render already under way for the same input: the page and its editor both ask for the
   * note's render as it opens, and one request serves both. Only there: a request after a change
   * must read the note anew (Codex review).
   */
  share = false,
): Promise<T> {
  if (share && (command === "render" || command === "opened render") && input.text === undefined) {
    const key = JSON.stringify(input);
    let shared = rendering.get(key) as Promise<T> | undefined;
    if (!shared) {
      shared = send<T>(command, input);
      rendering.set(key, shared);
      const done = () => {
        if (rendering.get(key) === shared) rendering.delete(key);
      };
      shared.then(done, done);
    }
    if (!signal) return shared;
    // An asker that gives up stops waiting; the request goes on for the others.
    return new Promise<T>((resolve, reject) => {
      if (signal.aborted) return reject(new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
        once: true,
      });
      (shared as Promise<T>).then(resolve, reject);
    });
  }
  return send<T>(command, input, signal);
}

async function send<T>(
  command: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  // A command of two words, such as `note write`, is `/api/note/write`.
  let res: Response;
  try {
    res = await fetch(`/api/${command.split(" ").join("/")}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pompom-session": part("header") },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    // Pompom is restarting, or not running: said in plain words, and known to pass.
    throw new CommandFailed({ code: "unavailable", message: "Pompom is not answering just now" });
  }
  answered(res.headers.get("x-pompom-told"));
  // An answer cut short or not Pompom's (a restart mid-way, something between): never shown as a
  // parser's error, and known to pass, so what asked can try again (agent users, K0001 and K0003).
  let body: T & { error?: ApiError };
  try {
    body = JSON.parse(await res.text()) as T & { error?: ApiError };
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    if (res.status === 401) markSignedOut();
    throw new CommandFailed({
      code: "unavailable",
      message: "Pompom's answer was cut short. Try again.",
    });
  }
  if (res.status === 401) markSignedOut();
  // Pompom moved to HTTPS while this tab was open at the old address: the whole page goes to the
  // old address's moved page, which says where Pompom is now and offers any unsaved words as a file.
  if (body.error?.code === "moved") followMove();
  // Pompom refusing new commands while it restarts as a new version: known to pass, too.
  if (body.error)
    throw new CommandFailed(
      res.status === 503 ? { ...body.error, code: "unavailable" } : body.error,
    );
  const html = (body as { html?: unknown }).html;
  if ((command === "render" || command === "opened render") && typeof html === "string") {
    // The render map's blocks are put in the page too: their pictures need their keys as well.
    const blocks = (body as { blocks?: RenderBlock[] }).blocks;
    return {
      ...body,
      html: withSiteIcons(await withFileKeys(html)),
      ...(blocks
        ? {
            blocks: await Promise.all(
              blocks.map(async (b) =>
                b.html ? { ...b, html: withSiteIcons(await withFileKeys(b.html)) } : b,
              ),
            ),
          }
        : {}),
    };
  }
  return body;
}

let moving = false;
/**
 * Pompom moved to HTTPS: the page is loaded again at the same path, where the old address's moved
 * page links to the same place at the new one (docs/windows-https-plan.md, section 6). The server
 * checks the path; nothing of the query (a token) is carried.
 */
function followMove() {
  if (moving) return;
  // The signed-out page has the only copy of words: it stays until they are copied (check R05).
  if (signedOut && holding.size > 0) return;
  moving = true;
  location.replace(location.pathname.startsWith("//") ? "/" : location.pathname);
}

/** The server no longer knows this browser: every screen shows how to sign in again. */
const signedOutListeners = new Set<() => void>();
let signedOut = false;

function markSignedOut() {
  if (signedOut) return;
  signedOut = true;
  for (const l of signedOutListeners) l();
}

export function onSignedOut(listener: () => void): () => void {
  if (signedOut) listener();
  signedOutListeners.add(listener);
  return () => signedOutListeners.delete(listener);
}

export interface Rendered {
  path: string;
  title: string;
  html: string;
  /** Entries of folded months were left out, so `html` is not the whole note's (no formatted copy). */
  partial?: boolean;
  /** Read from its file: the index has not read it yet, so its backlinks and search are partial. */
  unread?: boolean;
  warnings: string[];
  meta: {
    folder: string;
    tags: string[];
    aliases: string[];
    modified: number;
    private: boolean;
    /** The note's icon, beside its title (emoji-plan section 6). */
    icon?: string | null;
  };
  /** The exact text that was rendered, and its hash, for editing. */
  source?: {
    text: string;
    hash: string;
    /** Who wrote this version, from Pompom's records; none when it was not asked for. */
    by?: "you" | "agent" | "another app" | "unknown";
    agent?: string;
  };
  /** The render map: each block, where it is in the editor's text, and Reading's HTML for those drawn whole. */
  blocks?: RenderBlock[];
  /** Each link written in the note, as core resolved it: the editor opens only these. */
  links?: RenderLink[];
  /** With the piece `code-and-pictures`: each picture's width and height, by its path. */
  pictures?: Record<string, { width: number; height: number }>;
}

/** One block of the render map (packages/core/src/render/render.ts). */
export interface RenderBlock {
  kind: string;
  from: number;
  to: number;
  depth?: number;
  html?: string;
  /** Its shown words, run by run, with their uneven pieces (core's find/spans.ts). */
  runs?: { at: number; text: string; pieces?: number[]; seg?: boolean }[];
  /** A heading's id (`h-...`) or a block's (`b-...`), as Reading's page has it. */
  id?: string;
  /** A heading's words, as Reading shows them. */
  text?: string;
  /** The headings a raw HTML block holds, in order. */
  headings?: { depth: number; text: string; id?: string }[];
}

/**
 * A link, bare address or picture written in the note, and what core made of it
 * (packages/core/src/render/render.ts, `RenderLink`).
 */
export interface RenderLink {
  from: number;
  to: number;
  kind: "note" | "file" | "web" | "new" | "missing" | "inert" | "outside";
  path?: string;
  anchor?: string;
  href?: string;
  name?: string;
  /** `outside`: an opened file's link out of what was opened, from the grant's place. */
  out?: string;
  picture?: boolean;
  /** A reference link, whose address is in a definition elsewhere in the note. */
  reference?: boolean;
  /** The folder of the note it reaches, when another note has the same name. */
  folder?: string;
  /** In a task's line: the day core reads this link as, or null when it looks like one and is none. */
  day?: string | null;
}

export interface Links {
  note: string;
  outgoing: { raw: string; to: string | null; status: string; embed: boolean; line: number }[];
  backlinks: {
    from: string;
    raw: string;
    line: number;
    embed: boolean;
    text: string;
    /** Written in a table's row (smart tables): where, and the row's other cells by column. */
    row?: { in: string; cells: { header: string; value: string }[] };
  }[];
  backlinkCount: number;
  /** Backlinks left out because this note shows them as echoes. */
  echoed?: number;
  /** A day's backlinks left out because its To do card lists them. */
  inTodo?: number;
  echoes?: number;
  unlinked: {
    from: string;
    text: string;
    /** Where Link acts: the mention's place in the note's text, its line, the note's hash. */
    at?: number;
    line?: number;
    hash?: string;
    /** Written in a table's row: where, and its cells by column. */
    row?: { in: string; cells: { header: string; value: string }[] };
  }[];
}

export interface SearchResult {
  /**
   * A note, words on a page of a PDF in the vault (asked for with `pdfs`), or words read from a
   * picture in it (asked for with `pictures`); a note when not said.
   */
  kind?: "note" | "pdf" | "picture";
  /** For a PDF: the page of its best match, counted from 1. */
  page?: number;
  path: string;
  title: string;
  /** The note's icon, one emoji, when it has one (docs/emoji-plan.md, section 6). */
  icon?: string | null;
  /** Other names the note answers to, for the bar's title match. */
  aliases?: string[];
  folder: string;
  /** Private, or its privacy not known: only ever true on Pompom's own screens. */
  private?: boolean;
  /** Its words as the note has them, found again by them, and as shown where that differs. */
  passage: {
    text: string;
    highlights: [number, number][];
    shown?: { text: string; highlights: [number, number][] };
    headingPath: string[];
    line: number;
  };
  matches: number;
  why: "title" | "heading" | "text" | "typo" | "day" | "pdf" | "picture" | "meaning";
  /** A daily passage night filing shows in other notes: "Also in Gripper" under it. */
  alsoIn?: { path: string; title: string; private: boolean }[];
  /** For a picture: a note that shows it, and its line there, which the hit opens at. */
  shownIn?: { path: string; title: string; line: number; private: boolean };
  /** For a note: its passage is the text of this picture it shows, on that line. */
  picture?: { path: string; line: number };
}

export interface Graph {
  nodes: { path: string; title: string; icon?: string | null; folder: string; backlinks: number }[];
  edges: { from: string; to: string }[];
}

export type Change =
  | { type: "changed"; all?: boolean; paths?: string[] }
  | { type: "history" }
  /** A site's icon was kept: the list is asked for again. */
  | { type: "site icons" }
  /** A file or folder opened from outside the vault changed on disk: told by its grant alone. */
  | { type: "opened"; grant: string }
  /** A reminder or a notice, with the text the boundary approved, and its id for answers. */
  | {
      type: "reminder";
      kind: "reminder" | "nudge" | "missed" | "held" | "test";
      key: string;
      id?: string;
      title: string;
      body: string;
    }
  /** Reminders answered or gone: their cards go. */
  | { type: "reminders answered"; keys: string[] }
  /** The number of captures waiting changed: the tray asks for the list. */
  | { type: "captures"; waiting: number }
  /** What Settings' Needs you holds may have changed (a program asked, or was answered). */
  | { type: "needs" };

/**
 * This page's name for the server while it is open, the same across a dropped connection: the
 * server keeps a tab's unsaved words in mind until that tab says it has saved them.
 */
const TAB = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
  b.toString(16).padStart(2, "0"),
).join("");
/** This tab's own random name, kept while it is open: At hand's follows are counted within it. */
export const tabName = () => TAB;
/** The editors in this tab holding words not yet saved, each with the note it has open. */
const holding = new Map<string, string | undefined>();
const sockets = new Set<WebSocket>();
/** The notes this tab holds unsaved words in, as last said. */
const notesHeld = () =>
  [...new Set([...holding.values()].filter((n): n is string => !!n))].sort().slice(0, 8);
/**
 * Tell the server whether this tab holds unsaved words, so Pompom never updates under them, and in
 * which notes, so filing never writes one being typed in.
 */
/**
 * The show that opened this tab, as its sign-in page left it: said with this tab's name, so a line
 * about a drop on the Dock goes to the tab its show opened (docs/dock-steps4-6-plan.md, 4.4). Kept in
 * the tab's own storage so a reload still says it (Codex's third recheck), and only within two
 * minutes of the sign-in, so a tab long open, or one copied from it later, never does.
 */
const SHOWN = (() => {
  try {
    const [mark, at] = (sessionStorage.getItem("pompom.shown") ?? "").split(" ");
    const fresh = Date.now() - Number(at) < 120_000;
    if (!fresh) sessionStorage.removeItem("pompom.shown");
    return fresh && mark !== undefined && /^[A-Za-z0-9_-]{16,64}$/.test(mark) ? mark : undefined;
  } catch {
    return undefined;
  }
})();
const sayUnsaved = (ws: WebSocket) => {
  if (ws.readyState === WebSocket.OPEN)
    ws.send(
      JSON.stringify({
        unsaved: holding.size > 0,
        tab: TAB,
        notes: notesHeld(),
        ...(SHOWN !== undefined ? { shown: SHOWN } : {}),
      }),
    );
};

let lastTyped = 0;
/**
 * Tell the server a key was pressed, at most once in 5 seconds: background work (related notes'
 * reader) slows while the user writes, and the unsaved claim alone clears whenever saving catches up.
 */
function sayTyped() {
  const now = Date.now();
  if (now - lastTyped < 5000) return;
  lastTyped = now;
  for (const ws of sockets)
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ typed: true, tab: TAB }));
}

/**
 * How many notes hold unsaved words in this tab, for the Dock app's window (windowHook.ts): each
 * note once, and each editor of a file not in the vault as one.
 */
export function unsavedCount(): number {
  const notes = new Set<string>();
  let others = 0;
  for (const note of holding.values()) {
    if (note) notes.add(note);
    else others++;
  }
  return notes.size + others;
}

/** An editor holds words not yet saved (`on`) in a note, or has saved them or set them aside. */
export function holdUnsaved(editor: string, on: boolean, note?: string) {
  if (on) sayTyped();
  const was = holding.size > 0;
  const before = notesHeld().join("\n");
  if (on) holding.set(editor, note);
  else holding.delete(editor);
  if (restParked) reloadAskAgain();
  if (holding.size > 0 !== was || notesHeld().join("\n") !== before)
    for (const ws of sockets) sayUnsaved(ws);
}

/**
 * The preview's optional pieces this Pompom runs (core's features.ts), as the server says once in
 * `/api/status`: what a screen part with no command of its own checks before it shows. Asked once
 * per page; a change needs a restart, and the page reloads after one.
 */
export type Piece =
  | "code-and-pictures"
  | "emoji"
  | "spelling"
  | "clipper"
  | "night-filing"
  | "related-notes"
  | "tables"
  | "repeating-tasks"
  | "ask-followups"
  | "opened-files"
  | "capture"
  | "at-hand"
  | "chatbot-bridge"
  | "link-titles"
  | "search-meaning"
  | "list-writing"
  | "links-drawn"
  | "graph-print"
  | "note-files"
  | "dock-app"
  | "find-replace"
  | "trash"
  | "examples"
  | "examples-remove";
let piecesAsked: Promise<Partial<Record<Piece, boolean>>> | undefined;
/** The server's answer once it has come, for what must be drawn right the first time. */
let piecesKnown: Partial<Record<Piece, boolean>> | undefined;
export function pieces(): Promise<Partial<Record<Piece, boolean>>> {
  piecesAsked ??= fetch("/api/status", { headers: { "x-pompom-session": part("header") } })
    .then((res) => {
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    })
    .then((s: { features?: Partial<Record<Piece, boolean>> }) => {
      piecesKnown = s.features ?? {};
      return piecesKnown;
    })
    .catch(() => {
      // Asked again next time: a failed answer is not kept for the page's life.
      piecesAsked = undefined;
      return {};
    });
  return piecesAsked;
}
/** Whether a piece is on, if the server has said already; undefined until then. */
export function pieceKnown(piece: Piece): boolean | undefined {
  return piecesKnown && piecesKnown[piece] === true;
}
/** Whether a piece is on; off until the server has said, and off if it cannot be asked. */
export async function pieceOn(piece: Piece): Promise<boolean> {
  return (await pieces())[piece] === true;
}

/**
 * How far the index has read, as `/api/status` gives it: `indexing` while a whole check runs, with
 * the notes read (`done`) of those it is reading (`total`); undefined if it cannot be asked.
 */
export async function indexProgress(): Promise<
  { indexing: boolean; done: number; total: number } | undefined
> {
  try {
    const res = await fetch("/api/status", { headers: { "x-pompom-session": part("header") } });
    if (!res.ok) return undefined;
    const s = (await res.json()) as { indexing?: boolean; done?: number; total?: number };
    return { indexing: s.indexing === true, done: s.done ?? 0, total: s.total ?? 0 };
  } catch {
    return undefined;
  }
}

/**
 * Whether Pompom Capture runs here, and Pompom's own key for it as macOS's glyphs ("⌘⇧7"), or
 * undefined when the key is off (2 December 2026: shown in the Captures tray, so it can be found).
 */
export async function screenCaptureState(): Promise<{
  available: boolean;
  key?: string;
  keyName?: string;
  held?: boolean;
  /** Set once a capture was tried and macOS had not let Pompom record the screen: the setting's name. */
  allowIn?: string;
}> {
  try {
    const res = await fetch("/page/capture-screen", {
      headers: { "x-pompom-session": part("header") },
    });
    if (res.status === 401) markSignedOut();
    if (!res.ok) return { available: false };
    const body = (await res.json()) as {
      available?: unknown;
      key?: unknown;
      held?: unknown;
      allowIn?: unknown;
    };
    const available = body.available === true;
    const key = available && typeof body.key === "string" ? keyGlyphs(body.key) : undefined;
    const allowIn = typeof body.allowIn === "string" ? { allowIn: body.allowIn } : {};
    if (!key) return { available, ...allowIn };
    // held is left out when Capture did not answer: then the key is shown as it is set.
    return {
      available,
      key,
      keyName: body.key as string,
      ...(typeof body.held === "boolean" ? { held: body.held } : {}),
      ...allowIn,
    };
  } catch {
    return { available: false };
  }
}

/** "Cmd-Shift-7" as macOS writes it, "⇧⌘7": modifiers in Apple's order (⌃⌥⇧⌘), then the key. */
export function keyGlyphs(name: string): string | undefined {
  const parts = name.split("-").filter(Boolean);
  const last = parts.pop();
  if (!last) return undefined;
  const glyph: Record<string, string> = {
    ctrl: "⌃",
    control: "⌃",
    opt: "⌥",
    option: "⌥",
    alt: "⌥",
    shift: "⇧",
    cmd: "⌘",
    command: "⌘",
  };
  const order = ["⌃", "⌥", "⇧", "⌘"];
  const mods = new Set<string>();
  for (const p of parts) {
    const g = glyph[p.toLowerCase()];
    if (!g) return undefined;
    mods.add(g);
  }
  return order.filter((g) => mods.has(g)).join("") + last.toUpperCase();
}

/**
 * The server's version and the pieces it runs, as `/api/status` gives them; undefined if it cannot
 * be asked. A restart that changed either reloads the page (once its words are saved), so a piece
 * turned on or off with `pompom features` shows as it is now.
 */
async function serverVersion(): Promise<{ version: string; protocol: unknown } | undefined> {
  try {
    const res = await fetch("/api/status", { headers: { "x-pompom-session": part("header") } });
    if (!res.ok) return undefined;
    const s = (await res.json()) as {
      version?: string;
      build?: unknown;
      features?: Record<string, boolean>;
      pageProtocol?: unknown;
    };
    // The build too (the web app's own files): an install from a branch keeps the version, and
    // an open page must still learn of it (11 November 2026).
    return s.version === undefined
      ? undefined
      : {
          version: `${s.version} ${typeof s.build === "string" ? s.build : ""} ${JSON.stringify(s.features ?? {})}`,
          protocol: s.pageProtocol,
        };
  } catch {
    return undefined;
  }
}
/** The version this page was loaded with, heard on its first connection. */
let loadedWith: string | undefined;
/** When something was last typed here: a reload never comes while someone is typing. */
let lastKey = 0;
/** When the pointer was last pressed, or the wheel turned, here; the page's load counts as one. */
let lastTouch = Date.now();
/** An input method's word is being chosen. */
let composing = false;
/** The pointer is held down here. */
let held = false;
/** Something is being dragged from here. */
let dragging = false;
const NOT_WRITING = new Set(["Escape", "Shift", "Meta", "Control", "Alt", "CapsLock"]);
if (typeof window !== "undefined") {
  // Any key counts: the editor takes Backspace, Enter and undo on keydown, with no input event.
  // Escape (which puts a note at rest) and a modifier pressed alone write nothing, so they don't.
  // (A note of the time only, never a key's meaning: no row in the keyboard table.)
  for (const kind of ["keydown", "beforeinput", "compositionupdate"])
    window.addEventListener(
      kind,
      (e) => {
        if (!(e instanceof KeyboardEvent && NOT_WRITING.has(e.key))) lastKey = Date.now();
      },
      true,
    );
  // A press of the pointer or a turn of the wheel: the page is in use, so a visible page does not
  // reload under it (an update reload at rest, below). A press held (a selection being drawn, a
  // block being dragged) is in use for as long as it is held, and a drag over the page, from
  // here or from another app, for as long as it moves or rests over it.
  const touched = () => {
    lastTouch = Date.now();
  };
  for (const kind of ["pointerdown", "wheel", "dragenter", "dragover"])
    window.addEventListener(kind, touched, { capture: true, passive: true });
  window.addEventListener("pointerdown", () => (held = true), { capture: true, passive: true });
  window.addEventListener("dragstart", () => (dragging = true), { capture: true, passive: true });
  // A release the page never heard (a menu opened on the press, a drag refused as it started)
  // shows as a move with no button.
  window.addEventListener(
    "pointermove",
    (e) => {
      if (e.buttons === 0 && e.pointerType === "mouse") held = dragging = false;
    },
    { capture: true, passive: true },
  );
  for (const [kinds, end] of [
    [["pointercancel"], () => (held = false)],
    // A drag refused as it starts never ends with dragend: the press let go ends it. (During a
    // drag the page hears no pointer events, so these come only once it is over.)
    [["pointerup"], () => (held = dragging = false)],
    [["dragend", "drop"], () => (dragging = false)],
  ] as const)
    for (const kind of kinds)
      window.addEventListener(
        kind,
        () => {
          end();
          touched();
        },
        { capture: true, passive: true },
      );
  window.addEventListener("compositionstart", () => (composing = true), true);
  window.addEventListener("compositionend", () => (composing = false), true);
}
/**
 * A field holds the focus (the note being written in, a title, a question, a dialog's name). With
 * `butEditor`, the note's own editor does not count: an update reload keeps what it holds.
 */
const inField = (butEditor = false) => {
  const el = document.activeElement as HTMLElement | null;
  // The editor's own text only: a field inside it (Edit link's label) holds words the editor does not.
  const editor = butEditor && !!el?.matches(".cm-content") && !!el.closest(".live-editor");
  if (el && !editor && (el.matches("input, textarea, select") || el.isContentEditable)) return true;
  // Words typed somewhere and not yet answered (a new title), or a dialog open: those count too.
  return !!document.querySelector("[data-unsaved], [role=dialog]");
};
/**
 * The user is writing here: an input method's word is being chosen, or a key came in the last five
 * seconds. A `show` then never moves the page (rule 15); it offers a line to click instead.
 */
export const writingHere = () => composing || Date.now() - lastKey < 5000;
/**
 * The page is at rest for a quiet sign to come or change (Needs you's dot and Today's card,
 * docs/needs-you-plan.md): nothing being written (as writingHere), no press held, nothing dragged.
 */
export const atRestForSigns = () => !writingHere() && !held && !dragging;

/**
 * Tell the server whether this tab has the focus and whether it is hidden, so a file opened from
 * Finder or the terminal is shown in the tab used last (docs/markdown-reader-step3-plan.md).
 */
const sayFocus = (ws: WebSocket) => {
  if (ws.readyState === WebSocket.OPEN)
    ws.send(
      JSON.stringify({
        tab: TAB,
        focused: document.hasFocus() && !document.hidden,
        hidden: document.hidden,
        // Pompom installed as an app has a window of its own: that window is raised, not a browser.
        // The Dock app's window says so too; the server ignores it for a window's session (3.1).
        app: ownWindow(),
      }),
    );
};
if (typeof window !== "undefined") {
  for (const kind of ["focus", "blur"])
    window.addEventListener(kind, () => {
      for (const ws of sockets) sayFocus(ws);
    });
  document.addEventListener("visibilitychange", () => {
    for (const ws of sockets) sayFocus(ws);
  });
}

/** What the server asked this tab to show: a place, given to the page once however many feeds. */
export interface ShowRequest {
  landing: string;
  /** The file's name, for the line offered while the user writes. */
  name?: string;
}
/** The `show` messages already handled, by id, so a second feed in the tab adds nothing. */
const shownIds = new Set<string>();
/** A note's or an opened file's place, or Today's own address (a drop of captures, Dock step 4.4), or New note's (5.3). */
const SHOW_LANDING = /^#\/(?:new|(?:note|opened)\/[A-Za-z0-9\-_.!~*'()%/]{1,2000})?$/;
/** What the server tells the tab in a quiet line, by kind: the page has the words. */
export type TabNotice =
  | { kind: "refused" }
  | { kind: "left out"; count: number }
  | { kind: "why"; reason: RefusedWhy }
  | { kind: "captured"; count: number }
  | { kind: "not captured"; reason: NotCapturedWhy };

/**
 * Why a file dropped on the Dock app was not captured, in the page's own words, by the server's
 * fixed reason (core's `DockLineReason`, docs/dock-steps4-6-plan.md 4.4). A reason not listed shows
 * nothing.
 */
export const NOT_CAPTURED_WORDS = {
  "too-large": "Captures take files up to 25 MB.",
  "in-icloud":
    "That file is in iCloud and not on this Mac yet. Open it once in Finder, then drop it again.",
  kind: "Pompom captures PDFs, pictures and text files.",
  name: "Pompom cannot use that file's name.",
  "switched-off": "Capture is switched off in Settings.",
  busy: "Pompom is taking other files. Drop it again in a moment.",
  unreadable: "Pompom could not read that file, or it changed while being read.",
  failed: "Something went wrong taking it. Drop it again.",
} as const;
export type NotCapturedWhy = keyof typeof NOT_CAPTURED_WORDS;
const isNotCapturedWhy = (r: unknown): r is NotCapturedWhy =>
  typeof r === "string" && Object.hasOwn(NOT_CAPTURED_WORDS, r);

/**
 * Why a file or folder sent from Finder was not opened, in the page's own words, by the server's
 * fixed reason (core's `PlaceReason`; "guarded" and "path" never come from Finder). A reason not
 * listed shows nothing.
 */
export const REFUSED_WORDS = {
  "not-markdown": "Pompom opens Markdown files: .md, .markdown, .mdown or .mkd.",
  "inside-vault": "That folder is inside your vault: its notes are already in Pompom.",
  "own-place": "That is inside one of Pompom's own folders.",
  system: "Pompom does not open system folders.",
  package: "Pompom does not open apps or packages, only folders of files.",
  broad: "Choose the folder you want to read, not your whole home folder.",
  "whole-disk": "Choose a folder on the disk, not the whole disk.",
  library: "Pompom does not open folders inside Library.",
  "icloud-top": "Choose a folder in iCloud Drive, not all of it.",
  "holds-vault": "That folder holds your vault. Choose a folder beside it.",
  "holds-own": "That folder holds one of Pompom's own folders. Choose a folder inside it.",
  hidden: "Pompom does not open hidden folders.",
  network:
    "Pompom does not open files on a network share yet, since it cannot save them safely there.",
  name: "Windows reads that name as another, so Pompom does not use it.",
  "cloud-top": "Choose a folder in OneDrive, not all of it.",
  "drive-top": "Choose a folder in your cloud drive, not all of it.",
} as const;
export type RefusedWhy = keyof typeof REFUSED_WORDS;
const isRefusedWhy = (r: unknown): r is RefusedWhy =>
  typeof r === "string" && Object.hasOwn(REFUSED_WORDS, r);

/** A `notice` from the server, handed to the page once as a window event. */
function tookNotice(said: unknown): boolean {
  const m = said as {
    type?: unknown;
    id?: unknown;
    kind?: unknown;
    count?: unknown;
    reason?: unknown;
  } | null;
  if (m?.type !== "notice") return false;
  if (typeof m.id !== "string" || shownIds.has(m.id)) return true;
  shownIds.add(m.id);
  const notice: TabNotice | undefined =
    m.kind === "refused"
      ? { kind: "refused" }
      : m.kind === "left out" && Number.isSafeInteger(m.count) && (m.count as number) > 0
        ? { kind: "left out", count: m.count as number }
        : m.kind === "why" && isRefusedWhy(m.reason)
          ? { kind: "why", reason: m.reason }
          : m.kind === "captured" &&
              Number.isSafeInteger(m.count) &&
              (m.count as number) > 0 &&
              (m.count as number) <= 50
            ? { kind: "captured", count: m.count as number }
            : m.kind === "not captured" && isNotCapturedWhy(m.reason)
              ? { kind: "not captured", reason: m.reason }
              : undefined;
  if (notice) window.dispatchEvent(new CustomEvent<TabNotice>("pompom-notice", { detail: notice }));
  return true;
}

/** A `show` from the server, handed to the page as one window event; anything else is passed on. */
function tookShow(said: unknown): boolean {
  if (tookNotice(said)) return true;
  const m = said as { type?: unknown; landing?: unknown; id?: unknown; name?: unknown } | null;
  if (m?.type !== "show") return false;
  if (typeof m.id !== "string" || shownIds.has(m.id)) return true;
  shownIds.add(m.id);
  // One of the page's own routes, as the server builds them, and nothing else.
  if (typeof m.landing !== "string" || !SHOW_LANDING.test(m.landing)) return true;
  const name =
    typeof m.name === "string" && m.name.length <= 255 && !/[\p{Cc}]/u.test(m.name)
      ? m.name
      : undefined;
  window.dispatchEvent(
    new CustomEvent<ShowRequest>("pompom-show", {
      detail: { landing: m.landing, ...(name ? { name } : {}) },
    }),
  );
  return true;
}

/**
 * What a note's editor says when an update reload is about to come (docs/update-reload-plan.md):
 * not yet (a save, a clash, an upload or a put-back on its way, or a note whose words never go to
 * the browser's storage), or what it keeps, with how to give the writing back if the reload does
 * not happen after all. Asked only when everything else is ready, in the tick that reloads.
 */
export type ReloadReady =
  | "wait"
  /**
   * Not yet, for a reason that does not pass by itself (an opened file outside the vault, a clash
   * not settled, a note held back): the reload stops looking until the page or the editor changes.
   */
  | "held"
  /** `entry` undefined: nothing kept of this editor (its unsaved words wait in the browser's storage). */
  | { entry: ReloadEntry | undefined; undo: () => void };
/** `move`: the reload is a move-load (docs/stale-page-plan.md, 5), the guard having saved the note. */
type ReloadAsk = (move: boolean) => ReloadReady;
const reloadAsks = new Map<string, ReloadAsk>();
/** An editor joins the reload's question as it opens, and leaves it (undefined) as it closes. */
export function askBeforeReload(editor: string, ready: ReloadAsk | undefined) {
  if (ready) reloadAsks.set(editor, ready);
  else reloadAsks.delete(editor);
  reloadAskAgain();
}

let reloading = false;
/** Why the page will reload, while it waits to (docs/version-check-plan.md, What changes 2). */
let reloadReason: ReloadReason | undefined;
/** Said on the window whenever the reload starts waiting or its reason changes: the page's line hears it. */
export const RELOAD_EVENT = "pompom-reload-state";
/** The reload waiting, and why; undefined while none waits. */
export const reloadState = (): ReloadReason | undefined => (reloading ? reloadReason : undefined);
/** The reasons, the weakest first: a stronger one met while waiting changes the line's words. */
const REASONS: ReloadReason[] = [
  "restart",
  "new build",
  "failed piece",
  "protocol",
  "saves failing",
];
function sayReason(reason: ReloadReason) {
  if (reloadReason === undefined || REASONS.indexOf(reason) > REASONS.indexOf(reloadReason))
    reloadReason = reason;
  document.documentElement.dataset.updateReason = reloadReason;
  window.dispatchEvent(new Event(RELOAD_EVENT));
}
/**
 * An editor's saves keep failing while the reload waits, and its words are kept in this browser to
 * come back after the reload (draft 4): the line says so.
 */
export function reloadKeepsWords() {
  if (reloading) sayReason("saves failing");
}
/**
 * When Reload was pressed on the page: the reload goes as soon as every word here is saved, if
 * that is within a moment of the press. Later, or once a key or a press takes the writing back, it
 * waits for the quiet as any update reload does (Claude's review: never under the hands).
 */
let reloadAskedAt = 0;
const ASKED_FOR = 3000;
const askedNow = () => Date.now() - reloadAskedAt < ASKED_FOR;
/** Whether Reload was pressed on the page a moment ago, and still counts. */
export const reloadAskedFor = askedNow;
/**
 * The press of Reload being looked at or counting now: one at a time, so a key takes back every
 * press there is (Claude's review: a second press must not keep the first alive).
 */
type Press = { takenBack: boolean; stop: () => void; timer?: ReturnType<typeof setTimeout> };
let press: Press | undefined;
/** A Reload pressed on the page no longer counts: its buttons are pressed again by hand. */
export const askOver = () => {
  if (press) {
    press.takenBack = true;
    press.stop();
    if (press.timer) clearTimeout(press.timer);
    press = undefined;
  }
  if (!reloadAskedAt) return;
  reloadAskedAt = 0;
  // The reload waits for the quiet from here, as any update reload does.
  document.documentElement.dataset.updateReload = reloading ? "waiting" : "same";
  window.dispatchEvent(new Event("pompom-reload-ask-over"));
};

/** The page's own build: the entry script it was loaded from. */
const ENTRY = /\/assets\/index-[\w-]+\.js/;
const ownEntry = () =>
  [...document.scripts].map((s) => ENTRY.exec(s.src)?.[0]).find(Boolean) ?? null;
/**
 * Whether Pompom answers, and with another build than this page's: a piece that failed to load
 * after a restart with the same build, or while Pompom is down, is no reason to reload (a reload
 * then would put the browser's error page in place of the note; Claude's review).
 */
// One look at a time, and never for ever: a stalled answer is given up after 10 seconds, so every
// later look can still go (docs/version-check-plan.md, What changes 1).
const serverBuild = oneLookAtATime(async (signal): Promise<BuildAnswer> => {
  const res = await fetch("/?build-check", {
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  if (!res.ok) return "unreachable";
  const html = await res.text();
  // The entry served is the target while the page is behind it (docs/stale-page-plan.md, 8).
  targets = heardServed(targets, entryOf(html), ownEntry());
  return compareBuild(html, ownEntry());
});
let checking = false;
let checks = 0;

/**
 * A piece this page loads when first needed (the diagram drawer, and others) could not be fetched
 * (14 November 2026: a diagram stayed as its words until a refresh). If Pompom was updated under
 * the page, the page comes to the new build as after any update, at rest. `now`, when Reload is
 * pressed where the piece failed: as soon as its words are saved, if Pompom answers. Says what it
 * found on the page (`data-update-reload`) for the tests.
 */
export function reloadForUpdate(now = false) {
  if (typeof document === "undefined") return;
  const say = (v: string) => {
    if (!askedNow()) document.documentElement.dataset.updateReload = v;
  };
  if (now) {
    // The press counts from the click: a key, a paste or an input method's word after it, while
    // the build is looked at or while the words are saved, takes it back (What changes 3).
    // A press already looked at or counting: this one is the same press.
    if (press) return;
    const kinds = ["keydown", "paste", "compositionstart"];
    const takeBack = () => askOver();
    const p: Press = {
      takenBack: false,
      stop: () => {
        for (const kind of kinds) window.removeEventListener(kind, takeBack, { capture: true });
      },
    };
    press = p;
    for (const kind of kinds) window.addEventListener(kind, takeBack, { capture: true });
    void serverBuild().then((b) => {
      if (b === "unreachable" || p.takenBack || press !== p) {
        if (press === p) {
          p.stop();
          press = undefined;
        }
        window.dispatchEvent(new Event("pompom-reload-ask-over"));
        return;
      }
      reloadAskedAt = Date.now();
      document.documentElement.dataset.updateReload = "asked";
      // Not yet started: started now. Already waiting for the quiet: its next look goes now.
      if (!reloading) reloadWhenSaved("failed piece");
      else reloadAskAgain();
      p.timer = setTimeout(askOver, ASKED_FOR);
    });
    return;
  }
  if (reloading || checking) return;
  checking = true;
  void serverBuild().then((b) => {
    checking = false;
    if (b === "new") {
      say("waiting");
      reloadWhenSaved("failed piece");
    } else if (b === "same") say("same");
    else {
      // Pompom is not answering just now: looked at again, for some minutes.
      say("unreachable");
      if (++checks < 40) setTimeout(() => reloadForUpdate(), 15_000);
    }
  });
}
if (typeof window !== "undefined")
  // Vite's own signal that a piece loaded when needed could not be fetched. The import still fails
  // where it was made, which says so in its place.
  window.addEventListener("vite:preloadError", () => reloadForUpdate());
/** In sight, any of these before the new page arrives stops the reload and gives the writing back. */
const GIVE_BACK = [
  "keydown",
  "beforeinput",
  "paste",
  "pointerdown",
  "compositionstart",
  "wheel",
  "dragenter",
];
/** A move-load is given back by these (docs/stale-page-plan.md, 7): writing on, or a press. */
const MOVE_GIVE_BACK = ["keydown", "beforeinput", "paste", "pointerdown", "compositionstart"];
/** A page in sight reloads after this long with nothing done, when its window is not in use. */
const VISIBLE_QUIET = 30_000;
/** ... or after this long with nothing done, whatever the window. */
const VISIBLE_IDLE = 120_000;

/**
 * The page's builds (docs/stale-page-plan.md, 8): the served entry it is behind, kept apart from the
 * reload state and refreshed by every check while a reload waits, and the one this tab already
 * loaded for and is still behind, never loaded for on a move again.
 */
let targets: Targets = startTargets(startedFrom());
// Left by navigation, the page keeps Back's list and what it knows of its build for the next
// (docs/stale-page-plan.md, 8 and 11).
if (typeof window !== "undefined" && typeof sessionStorage !== "undefined")
  keepOnLeave(
    () => ({
      ...(targets.target !== undefined ? { target: targets.target } : {}),
      ...(targets.tried !== undefined ? { tried: targets.tried } : {}),
    }),
    () => reloading || startedFrom() !== undefined,
  );
/**
 * One reload at a time, at rest or by a move: each one started moves the generation on, and a
 * give-back, a late check or a timer from an earlier one does nothing once it has.
 */
let generation = 0;
/** A reload has been started (`location.reload()`) and not given back. */
let onItsWay = false;
/** Whether the page is being loaded again by Pompom itself. */
export const reloadOnItsWay = () => onItsWay;
/** The quiet's own chain of looks: one at a time, a newer one ends the older. */
let restChain = 0;
/** Keys held down now, by code: the key that made a move, still held, never gives its load back. */
const keysDown = new Set<string>();
/** The last press and what it was on: a double-click's second press gives nothing back. */
let lastPress: { on: Element | null; at: number } | undefined;
/** What a press is on, for a double-click: the link or button under it, or the element itself. */
const pressedOn = (t: EventTarget | null): Element | null =>
  t instanceof Element ? (t.closest("a, button, [role=link], [role=option]") ?? t) : null;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => keysDown.add(e.code), true);
  window.addEventListener("keyup", (e) => keysDown.delete(e.code), true);
  window.addEventListener("blur", () => keysDown.clear());
  // After the move's own listeners, so a give-back still sees the press before it.
  window.addEventListener(
    "pointerdown",
    (e) => {
      lastPress = { on: pressedOn(e.target), at: Date.now() };
    },
    { passive: true },
  );
  // The page's build in the DOM, for the tests that tell which code drew a screen.
  document.documentElement.dataset.build = ownEntry() ?? "";
}

/** "Opening…" in the update line's place: a move is loading afresh (docs/stale-page-plan.md, 4). */
let opening = false;
export const reloadOpening = () => opening;
const sayOpening = (on: boolean) => {
  opening = on;
  document.documentElement.dataset.updateReload = on ? "loading" : reloading ? "waiting" : "same";
  window.dispatchEvent(new Event(RELOAD_EVENT));
};

/** A move-load's ways back: the move dropped (the address put back) or drawn in place. */
export interface MoveLoad {
  /** The address shown now, the one being left. */
  shown: string;
  /** The move came back to a place (Back, Forward). */
  back: boolean;
  drop: () => void;
  inPlace: () => void;
}

/**
 * Pompom moved to a new version or build while this page was open (the server restarted under it):
 * the page loads the new one, so page and server agree, once every word here is saved and nothing
 * is being written in (rule 15: never under the hands): while its tab is hidden, or in sight at
 * rest (an app window is never hidden; 11 November 2026). The note's editor may
 * hold the focus: its place, selection and undo history come back after the reload (reloadKeep.ts).
 * A move to another screen meanwhile loads it afresh instead (`moveLoad`, below).
 */
function reloadWhenSaved(reason: ReloadReason) {
  sayReason(reason);
  if (reloading) return;
  reloading = true;
  restLooks = 0;
  lastRestLook = 0;
  // Seen on the page, whatever started it (What changes 2): the line shows while it waits.
  if (!askedNow()) document.documentElement.dataset.updateReload = "waiting";
  window.dispatchEvent(new Event(RELOAD_EVENT));
  waitForRest();
}

/**
 * The reload at rest's looks at the server's build while it waits: how many, and when the last went
 * (a-request-loop, 4 December 2026: a page whose editor kept answering "wait" asked twice a second
 * for two days). The first ten go half a second apart, then one in half a minute (restLookIn).
 */
let restLooks = 0;
let lastRestLook = 0;
/**
 * The looks have stopped: an editor holds the reload for a reason that does not pass by itself. The
 * line still says the reload waits, with Reload; looked at again on focus, on coming into or out of
 * sight, on Reload pressed, or when an editor changes (reloadAskAgain).
 */
let restParked = false;
/** The last reload tried was held by an editor (`"held"`), not only waited for. */
let lastHeld = false;

/** Start (or start again) the reload at rest's looks, every half second until it goes. */
function waitForRest() {
  const chain = ++restChain;
  restParked = false;
  const tick = () => {
    // A newer chain, or a reload on its way: this one ends (its give-back starts a new one).
    if (chain !== restChain || onItsWay) return;
    // Out of sight, nothing being written in (a field keeps the focus even while the tab is out of
    // sight) and nothing typed for as long as a show waits for. Asked for on the page (Reload under
    // a piece the update took away), it need not wait for the quiet, only for the words to be saved.
    // Asked of the page only: no request.
    if (!readyAtRest()) {
      setTimeout(tick, REST_LOOK_FAST);
      return;
    }
    // Past the first looks, one in half a minute: the page stays ready, the server is asked less.
    const due = restLookIn(restLooks, lastRestLook, Date.now());
    if (due > 0) {
      setTimeout(tick, Math.min(due, REST_LOOK_FAST));
      return;
    }
    restLooks++;
    lastRestLook = Date.now();
    // Pompom answers before the page goes (Codex review, 27 November 2026): a reload into a stopped
    // server would put the browser's error page in place of the note. The guards are asked again
    // once it has answered, and the generation: a move that started a load meanwhile wins.
    const gen = generation;
    void serverBuild().then((b) => {
      if (chain !== restChain || onItsWay || gen !== generation) return;
      if (b === "unreachable" || !readyAtRest()) setTimeout(tick, REST_LOOK_FAST);
      else if (!startLoad()) {
        // Held by an editor until something changes: no more looks till then.
        if (lastHeld) restParked = true;
        else setTimeout(tick, REST_LOOK_FAST);
      }
    });
  };
  tick();
}

/**
 * The page or an editor changed (focus, sight, Reload pressed, an editor opened, closed, saved or
 * settled): a reload that waits looks again now, once, and its stopped looks start again.
 */
export function reloadAskAgain() {
  if (!reloading || onItsWay) return;
  lastRestLook = 0;
  if (restParked) waitForRest();
  // An editor's refused save waiting at the slow pace goes now, once (LiveEditor).
  window.dispatchEvent(new Event(RELOAD_ASK_EVENT));
}
/** Said on the window when a waiting reload is asked again (reloadAskAgain). */
export const RELOAD_ASK_EVENT = "pompom-reload-ask-again";

function readyAtRest(): boolean {
  const idle = !inField(true) && Date.now() - lastKey > 5000;
  // Pressed, only the quiet is skipped: an unfinished title, an open dialog, a press held or a
  // drag still hold it (What changes 3; Codex review).
  const unfinished = !!document.querySelector("[data-unsaved], [role=dialog]");
  return (
    holding.size === 0 &&
    !composing &&
    (askedNow() ? !unfinished && !held && !dragging : idle && (document.hidden || atRest()))
  );
}

// In sight (an app window is never hidden): only at rest, 30 seconds with no key, no press and
// no turn of the wheel, and the window not the one in use or nothing done for 2 minutes (11 November 2026). The reload keeps the place, selection and undo as a hidden one does.
function atRest(): boolean {
  if (held || dragging) return false;
  const quiet = Date.now() - Math.max(lastKey, lastTouch);
  return quiet >= VISIBLE_QUIET && (!document.hasFocus() || quiet >= VISIBLE_IDLE);
}

/**
 * A move to another screen while the page is behind (docs/stale-page-plan.md): loaded afresh, in
 * one tick, with no wait, when the reload is waiting, the page signed in with every change feed
 * connected (Pompom answering), this build not already tried, and nothing held: no composition, no
 * words held, no unfinished field or dialog, no press held, no drag, every editor ready. True if the
 * load started; false, and the move is drawn in place as before, if anything holds it.
 */
export function moveLoad(m: MoveLoad): boolean {
  // A newer move: one waiting for its press to be let go is over.
  pressWait?.();
  const why = moveHeldBy();
  // What held the last move, on the page for the tests ("" when it loaded).
  if (reloading) document.documentElement.dataset.moveHeld = why ?? "";
  // Made by the press itself (a Cmd-click opens as the button goes down): the load waits for that
  // press to be let go, never under it, and the screen stays as it is meanwhile, "Opening…" said.
  if (why === "press held" && moveHeldBy(true) === undefined) {
    waitForRelease(m);
    return true;
  }
  if (why !== undefined) return false;
  if (startLoad(m)) return true;
  document.documentElement.dataset.moveHeld = "editor";
  return false;
}

/**
 * The browser's own Back and Forward keys (Cmd-[ and Cmd-], Alt and an arrow elsewhere): a give-back
 * by one of them puts the address back itself, so the browser's step is not taken too, and the key
 * goes to no editor (Cmd-[ there would outdent).
 */
const historyKey = (e: Event): boolean =>
  e instanceof KeyboardEvent &&
  ((e.metaKey && (e.key === "[" || e.key === "]")) ||
    (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")));
/** Swallowed: the give-back alone answers it. */
const swallow = (e: Event) => {
  e.preventDefault();
  e.stopImmediatePropagation();
};

/** Ends the wait of a move-load for its press to be let go, if one waits. */
let pressWait: (() => void) | undefined;
function waitForRelease(m: MoveLoad) {
  const startKeys = new Set(keysDown);
  // A starting key let go: pressed again, it is a new act.
  const released = (e: KeyboardEvent) => startKeys.delete(e.code);
  // The address the move went to: any later change of it (a move Pompom draws in place, such as an
  // agent's show, which never asks moveLoad) is the screen that counts, and this wait is over
  // without a load (Codex review).
  const to = location.hash;
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    pressWait = undefined;
    window.removeEventListener("hashchange", superseded);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointermove", moved, true);
    window.removeEventListener("keyup", released, true);
    window.removeEventListener("blur", off);
    document.removeEventListener("visibilitychange", hiddenNow);
    for (const kind of ["pointercancel", "dragstart"]) window.removeEventListener(kind, off, true);
    for (const kind of MOVE_GIVE_BACK) window.removeEventListener(kind, used, true);
    sayOpening(false);
  };
  pressWait = end;
  // Let go: asked again, as at a move, and loaded if nothing else holds it now.
  const up = () => {
    end();
    if (location.hash !== to) return;
    const why = moveHeldBy();
    document.documentElement.dataset.moveHeld = why ?? "";
    if (why === undefined && startLoad(m)) return;
    if (why === undefined) document.documentElement.dataset.moveHeld = "editor";
    m.inPlace();
  };
  // A release the page never heard shows as a move with no button.
  const moved = (e: PointerEvent) => {
    if (e.buttons === 0 && e.pointerType === "mouse") up();
  };
  // The press became something else (a drag, a menu), or the window was left with it held (its
  // release never heard): the move is drawn in place.
  const off = () => {
    end();
    m.inPlace();
  };
  const hiddenNow = () => {
    if (document.hidden) off();
  };
  const superseded = () => {
    if (location.hash !== to) end();
  };
  // Writing on before letting go: as a give-back after the load starts (docs/stale-page-plan.md, 7).
  const used = (e: Event) => {
    const k = e instanceof KeyboardEvent ? e : undefined;
    const way = giveBackOf({
      type: e.type,
      ...(k
        ? { key: k.key, code: k.code, repeat: k.repeat, heldSinceStart: startKeys.has(k.code) }
        : {}),
    });
    if (way === "ignore") return;
    if (historyKey(e)) swallow(e);
    end();
    if (way === "drop") m.drop();
    else m.inPlace();
  };
  window.addEventListener("pointerup", up, true);
  window.addEventListener("hashchange", superseded);
  window.addEventListener("keyup", released, true);
  window.addEventListener("blur", off);
  document.addEventListener("visibilitychange", hiddenNow);
  window.addEventListener("pointermove", moved, true);
  for (const kind of ["pointercancel", "dragstart"]) window.addEventListener(kind, off, true);
  for (const kind of MOVE_GIVE_BACK) window.addEventListener(kind, used, true);
  sayOpening(true);
}

/** What holds a move-load now, in a word; undefined if nothing does. `pressed`: a press held aside. */
function moveHeldBy(pressed = false): string | undefined {
  if (!reloading) return "not behind";
  if (onItsWay) return "loading";
  if (signedOut) return "signed out";
  if (feeds === 0 || liveFeeds !== feeds) return "feed";
  if (!mayLoadFor(targets)) return "tried";
  // Words held by an editor that answers the reload itself (it waits while they are unsaved) are
  // its to judge; words held anywhere else (a field with no editor's answer) hold the move.
  if ([...holding.keys()].some((k) => !reloadAsks.has(k))) return "words held";
  if (composing) return "composing";
  if (held && !pressed) return "press held";
  if (dragging) return "drag";
  if (document.querySelector("[data-unsaved], [role=dialog]")) return "unfinished";
  return undefined;
}

/**
 * The one reload, at rest or by a move: each editor gives its answer and record, the record is
 * written, and the page loads, all in this tick. False (the writing given back) if an editor waits
 * or the record does not fit.
 */
function startLoad(move?: MoveLoad): boolean {
  if (onItsWay) return false;
  // Where the focus was: keeping the editor's words makes it uneditable, which drops the focus.
  const focused = document.activeElement as HTMLElement | null;
  const ready = [...reloadAsks.values()].map((ask) => ask(!!move));
  lastHeld = ready.includes("held");
  const kept = ready.filter(
    (r): r is Exclude<ReloadReady, "wait" | "held"> => r !== "wait" && r !== "held",
  );
  const undo = () => {
    for (const r of kept) r.undo();
  };
  // The address has already moved on a move: what the editors kept belongs to the one left, so the
  // new page sends it to Back's list.
  const here = location.hash;
  const entries = kept.flatMap((r) =>
    r.entry ? [move && r.entry.route === here ? { ...r.entry, route: move.shown } : r.entry] : [],
  );
  const meta: ReloadMeta = {
    target: targets.target ?? "unknown",
    ...(targets.tried !== undefined ? { tried: targets.tried } : {}),
    ...(move?.back ? { back: true } : {}),
  };
  if (kept.length < ready.length || !writeReload(entries, meta)) {
    undo();
    return false;
  }
  const gen = ++generation;
  onItsWay = true;
  if (move) sayOpening(true);
  location.reload();
  const hidden = document.hidden;
  const kinds = move ? MOVE_GIVE_BACK : GIVE_BACK;
  // The key that made the move, if it is still held: its repeats and its own keyup give nothing back.
  const startKeys = new Set(keysDown);
  // A starting key let go: pressed again, it is a new act and gives the load back.
  const released = (e: KeyboardEvent) => startKeys.delete(e.code);
  const stop = () => {
    document.removeEventListener("visibilitychange", seen);
    window.removeEventListener("keyup", released, true);
    for (const kind of kinds) window.removeEventListener(kind, used, { capture: true });
  };
  const giveBack = (e?: Event) => {
    if (gen !== generation || !onItsWay) return stop();
    let way: GiveBack = "in place";
    if (move && e) {
      const k = e instanceof KeyboardEvent ? e : undefined;
      way = giveBackOf({
        type: e.type,
        ...(k
          ? {
              key: k.key,
              code: k.code,
              repeat: k.repeat,
              heldSinceStart: startKeys.has(k.code),
            }
          : {}),
        ...(e.type === "pointerdown"
          ? {
              inNote:
                e.target instanceof Element &&
                (!!e.target.closest(".live-editor") ||
                  (!!focused && focused.isConnected && focused.contains(e.target))),
              sameLink: !!lastPress && pressedOn(e.target) === lastPress.on,
              sinceLastPress: lastPress ? Date.now() - lastPress.at : Number.POSITIVE_INFINITY,
            }
          : {}),
        ...(e.type === "visibilitychange" ? { shown: !document.hidden } : {}),
      });
      if (way === "ignore") return;
    }
    stop();
    onItsWay = false;
    // The reload on its way is stopped before the writing comes back, so it cannot land under the
    // hands. At rest the record stays (the new page checks each entry against the file, and the
    // next reload writes it afresh); a move's is dropped with the move.
    window.stop();
    if (move) dropReload();
    undo();
    // A Reload pressed on the page no longer counts: the next waits for the quiet.
    askOver();
    if (move) sayOpening(false);
    // Back or Forward by its key: the address put back is the answer, and the key goes nowhere.
    const history = move && !!e && historyKey(e);
    if (history && e) swallow(e);
    if (!move) refocus(focused, e);
    // Writing on drops the move: the words go to the note left, even when the focus had gone
    // from it (the bar closed onto the page, a link of the top bar kept it; Codex review).
    else if (way === "drop" && !history) refocus(writingPlace(focused), e);
    lastTouch = Date.now();
    if (move) {
      if (way === "drop") move.drop();
      else move.inPlace();
    }
    // The reload at rest waits again from here.
    if (reloading) setTimeout(waitForRest, 500);
  };
  const seen = (e: Event) => {
    if (!document.hidden) giveBack(e);
  };
  // In sight, a key or a press before the new page arrives stops it the same way. Out of sight a
  // reload at rest is never cut short, however slowly the new page comes: nobody can type there.
  const used = (e: Event) => giveBack(e);
  if (hidden || move) document.addEventListener("visibilitychange", seen);
  if (!hidden) for (const kind of kinds) window.addEventListener(kind, used, { capture: true });
  if (move) window.addEventListener("keyup", released, true);
  return true;
}

/**
 * Where words typed after a dropped move go: the field that had the focus, or a control reached by
 * the keyboard, or else the note's own editor, the one left (`.live-editor` on screen is the note the move left: it never drew the new
 * screen). Never nowhere: a key that drops the move lands once, in the note.
 */
function writingPlace(focused: HTMLElement | null): HTMLElement | null {
  if (
    focused?.isConnected &&
    (focused.matches("input, textarea, select") ||
      focused.isContentEditable ||
      !!focused.closest(".live-editor") ||
      // A control reached by the keyboard (Tab to a link, then Enter): its keys stay its own, never
      // typed into the note (Claude's review). One pressed by the mouse is not shown so.
      (focused !== document.body && focused.matches(":focus-visible")))
  )
    return focused;
  return document.querySelector<HTMLElement>(".live-editor .cm-content") ?? focused;
}

/**
 * The focus back where it was, before the key that gave the writing back is taken, so it types
 * into the note; and the quiet starts again from here, whatever the key was.
 */
function refocus(focused: HTMLElement | null, e?: Event) {
  if (!focused?.isConnected || focused === document.activeElement) return;
  focused.focus({ preventScroll: true });
  // The key was already on its way to where the focus fell: the note's own keys (Enter,
  // Backspace, the arrows) are given to it instead, and the key goes nowhere else, so it is
  // neither lost nor taken twice. A letter is typed where the focus now is either way.
  if (
    e instanceof KeyboardEvent &&
    // An input method's key is left as it came: its word is composed where the focus now is,
    // and a copy would lose the mark that says it is the input method's (keyCode 229).
    !(e.isComposing || e.keyCode === 229 || e.key === "Process") &&
    e.target !== focused &&
    !focused.contains(e.target as Node)
  ) {
    const again = new KeyboardEvent("keydown", {
      key: e.key,
      code: e.code,
      location: e.location,
      repeat: e.repeat,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      isComposing: e.isComposing,
      bubbles: true,
      cancelable: true,
    });
    e.stopImmediatePropagation();
    if (!focused.dispatchEvent(again)) e.preventDefault();
  }
  // A paste that came with no key (the Edit menu): given to the editor, its words with it.
  if (
    typeof ClipboardEvent !== "undefined" &&
    e instanceof ClipboardEvent &&
    e.type === "paste" &&
    e.clipboardData &&
    e.target !== focused &&
    !focused.contains(e.target as Node)
  ) {
    const again = new ClipboardEvent("paste", {
      clipboardData: e.clipboardData,
      bubbles: true,
      cancelable: true,
    });
    e.stopImmediatePropagation();
    e.preventDefault();
    focused.dispatchEvent(again);
  }
}

/**
 * Whether Pompom serves another build than this page's (docs/version-check-plan.md, What changes
 * 1): on every change feed's open, when the tab comes back into sight or takes the focus, and every
 * 10 minutes while in sight. A failed look is asked again at the next of these. It goes on while a
 * reload waits, so a newer build replaces the one the page is behind (docs/stale-page-plan.md, 8).
 */
function lookForUpdate() {
  if (typeof document === "undefined") return;
  void serverBuild().then((b) => {
    if (b === "new") reloadWhenSaved("new build");
  });
}
if (typeof window !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    reloadAskAgain();
    if (!document.hidden) lookForUpdate();
  });
  window.addEventListener("focus", () => {
    reloadAskAgain();
    lookForUpdate();
  });
  setInterval(() => {
    if (!document.hidden) lookForUpdate();
  }, LOOK_EVERY);
}

/** Times an open change feed has dropped since the page loaded. */
let feedDrops = 0;
/** Change feeds listened to, and those open now. */
let feeds = 0;
let liveFeeds = 0;
/**
 * Whether every change since `drops` was read can have reached this page: every feed it listens
 * to open now, and none dropped since. Graph print binds a printout to it, so one made before
 * changes the page could not hear of never prints.
 */
export const feedUnbroken = (drops: number) =>
  drops === feedDrops && feeds > 0 && liveFeeds === feeds;
export const feedDropsNow = () => feedDrops;
/** Said on the window whenever a change feed opens or drops. */
export const FEED_EVENT = "pompom-feed";
if (typeof window !== "undefined")
  // Whether every feed is connected, on the page for the tests (docs/stale-page-plan.md, 6).
  window.addEventListener(FEED_EVENT, () => {
    document.documentElement.dataset.feed = feeds > 0 && liveFeeds === feeds ? "up" : "down";
  });

/**
 * How far the server had got in telling pages of changes: its run and a count (server.ts). Every
 * answer says it as it was when the request began, every feed as it was when the feed opened. What
 * changed after a page's first data and before its feed opened was told to no feed of its own, so a
 * feed that opens further on than the data fetches everything again; level with it, nothing.
 */
interface Told {
  run: string;
  count: number;
}
function toldIn(text: unknown): Told | undefined {
  const m = typeof text === "string" ? /^([0-9a-f]+)\.(\d+)$/.exec(text) : null;
  return m ? { run: m[1] as string, count: Number(m[2]) } : undefined;
}
/** Whether something was told after `data` was asked for and before `feed` opened. */
const missedSome = (data: Told, feed: Told) => data.run !== feed.run || data.count < feed.count;
/** The page's oldest answer, until a feed first opens, and its newest. */
let oldestAnswer: Told | undefined;
let newestAnswer: Told | undefined;
let feedHasOpened = false;
/** The feeds that hear each answer's count: those not open yet, and those that have not asked again. */
const answerHeard = new Set<(answer: Told) => void>();
/** The older of two. Of two runs of the server neither can be told: behind every feed, then. */
const olderOf = (a: Told | undefined, b: Told): Told => {
  if (!a) return b;
  if (a.run !== b.run) return { run: "", count: 0 };
  return b.count < a.count ? b : a;
};
function answered(text: string | null) {
  const told = toldIn(text);
  if (!told) return;
  if (!feedHasOpened) oldestAnswer = olderOf(oldestAnswer, told);
  if (newestAnswer?.run !== told.run || told.count > newestAnswer.count) newestAnswer = told;
  for (const f of [...answerHeard]) f(told);
}

/**
 * One Ask's answer as it is written (part L): a connection of its own, which asks the server for
 * this stream alone, so no other tab hears it. `ready` settles once it is asked for, or after a
 * moment if the connection cannot open (the Ask goes ahead and its answer comes whole).
 */
export function askFeed(
  stream: string,
  listener: (said: unknown) => void,
): { ready: Promise<void>; close: () => void } {
  let ws: WebSocket | undefined;
  const ready = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 1500);
    try {
      ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`, [
        "pompom",
        part("header") || "none",
      ]);
    } catch {
      clearTimeout(timer);
      resolve();
      return;
    }
    ws.onopen = () => {
      ws?.send(JSON.stringify({ askStream: stream }));
      clearTimeout(timer);
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      resolve();
    };
    ws.onmessage = (e) => {
      try {
        listener(JSON.parse(String(e.data)) as unknown);
      } catch {
        // Not for this.
      }
    };
  });
  return { ready, close: () => ws?.close() };
}

/**
 * Listen for changes to the vault. Reconnects if the server restarts: after a second, then twice as
 * late each time up to half a minute, and never sooner than half a minute while the page is out of
 * sight; at once when it comes back into sight (a-request-loop, 4 December 2026: a feed closed as
 * it opened was tried again every second for two days, with a version and a build look each time).
 */
export function onChange(listener: (c: Change) => void): () => void {
  let ws: WebSocket | undefined;
  let stopped = false;
  let dropped = false;
  /** This feed's connection is open. */
  let live = false;
  /** Tries since the feed last stayed open for FEED_STEADY, when it opened, and the last try. */
  let fails = 0;
  let openedAt = 0;
  let lastTry = 0;
  /** The next try, while one waits: one at a time. */
  let retry: ReturnType<typeof setTimeout> | undefined;
  /**
   * The oldest data this feed's listener may show: the page's oldest answer, or its newest once
   * another feed has opened, then any older answer that comes while this one opens.
   */
  let data = feedHasOpened ? newestAnswer : oldestAnswer;
  /** Where the feed opened, until everything is asked for again. */
  let opened: Told | undefined;
  const hears = (answer: Told) => {
    if (!opened) data = olderOf(data, answer);
    // Asked for before the feed opened, and come after it: from before a change it never heard.
    else if (missedSome(answer, opened)) askAgain();
  };
  const askAgain = () => {
    answerHeard.delete(hears);
    listener({ type: "changed", all: true });
  };
  answerHeard.add(hears);
  const opensAt = (feed: Told | undefined) => {
    if (!feed) return;
    feedHasOpened = true;
    opened = feed;
    // A feed that is back has had everything asked for again: only a late answer is watched for.
    if (dropped) answerHeard.add(hears);
    else if (data && missedSome(data, feed)) askAgain();
  };
  feeds++;
  const tryAgain = () => {
    retry = undefined;
    if (stopped) return;
    // Out of sight, half a minute at least since the last try, however the wait began.
    const since = Date.now() - lastTry;
    if (document.hidden && since < FEED_MOST) {
      retry = setTimeout(tryAgain, FEED_MOST - since);
      return;
    }
    connect();
  };
  const later = () => {
    if (stopped || retry !== undefined) return;
    retry = setTimeout(tryAgain, feedRetryMs(fails++, document.hidden));
  };
  // Back in sight with a try waiting: it goes now.
  const seen = () => {
    if (document.hidden || retry === undefined) return;
    clearTimeout(retry);
    tryAgain();
  };
  document.addEventListener("visibilitychange", seen);
  const connect = () => {
    // Never two connections for one feed: one connecting or open is the feed's.
    if (
      stopped ||
      (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN))
    )
      return;
    lastTry = Date.now();
    // A browser cannot add headers to a WebSocket, so the session's part goes as a subprotocol.
    // "told": this page knows the feed's first message, where it opens (opensAt).
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`, [
      "pompom",
      part("header") || "none",
      "told",
    ]);
    // Changes made while the connection was down were missed, so everything is fetched again.
    const open = ws;
    sockets.add(open);
    ws.onopen = () => {
      if (stopped || ws !== open) return;
      openedAt = Date.now();
      live = true;
      liveFeeds++;
      window.dispatchEvent(new Event(FEED_EVENT));
      // Said again on every connection: the server may have restarted and forgotten.
      sayUnsaved(open);
      sayFocus(open);
      const back = dropped;
      void serverVersion().then((v) => {
        if (!v) return;
        if (loadedWith === undefined) loadedWith = v.version;
        else if (back && v.version !== loadedWith) reloadWhenSaved("restart");
        // Update required, as words: a server whose page protocol is higher says so; a page
        // newer than its server (a manual rollback) reloads with the ordinary words (What changes 4).
        const protocol = protocolAnswer(v.protocol);
        if (protocol === "behind") reloadWhenSaved("protocol");
        else if (protocol === "ahead") reloadWhenSaved("restart");
      });
      // Every feed's open, the first included: a page older than its server learns it here.
      lookForUpdate();
      if (dropped) listener({ type: "changed", all: true });
    };
    ws.onmessage = (e) => {
      const said = JSON.parse(String(e.data)) as unknown;
      const { type, told } = said as { type?: unknown; told?: unknown };
      if (type === "feed") {
        // Come after its listener left: nothing more is heard for it (Gemini's review).
        if (!stopped && ws === open) opensAt(toldIn(told));
        return;
      }
      if (!tookShow(said)) listener(said as Change);
    };
    ws.onclose = () => {
      sockets.delete(open);
      if (stopped || ws !== open) return;
      answerHeard.delete(hears);
      // A drop of an open feed; an attempt to reconnect that never opened changes nothing more.
      if (live) {
        live = false;
        liveFeeds--;
        feedDrops++;
        // Open long enough to be steady: the next try starts from a second again.
        if (Date.now() - openedAt >= FEED_STEADY) fails = 0;
        window.dispatchEvent(new Event(FEED_EVENT));
      }
      dropped = true;
      // At an old plain address, the feed may be refused because Pompom moved to HTTPS: the API
      // says so, and the tab follows, rather than reconnecting for ever. Asked as the version
      // check asks, signed in, so a server that has not moved answers it without an error.
      if (location.protocol === "http:")
        void fetch("/api/status", { headers: { "x-pompom-session": part("header") } })
          .then((r) => r.json())
          .then((b: { error?: ApiError }) => {
            if (b.error?.code === "moved") followMove();
          })
          .catch(() => {});
      later();
    };
  };
  connect();
  return () => {
    stopped = true;
    answerHeard.delete(hears);
    clearTimeout(retry);
    retry = undefined;
    document.removeEventListener("visibilitychange", seen);
    feeds--;
    if (live) liveFeeds--;
    live = false;
    window.dispatchEvent(new Event(FEED_EVENT));
    // One still connecting is closed once open: closed before that, WebKit reports an error.
    const s = ws;
    if (s?.readyState === WebSocket.CONNECTING) {
      s.onopen = () => s.close();
      s.onmessage = null;
    } else s?.close();
  };
}
