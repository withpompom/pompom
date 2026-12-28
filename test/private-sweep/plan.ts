// Hunt P's plan: what every command in the registry is asked, by which shell, and what each command
// can do beyond the temporary vault and cache (its side effects) with the stand-in that takes it.
// A command the registry gains must be given its line here, or the sweep stops before setup.
import type { Command } from "../../packages/core/src/commands/registry.ts";
import { schemaData } from "../../packages/core/src/guide/generate.ts";
import { BEACON, DAY, IDS, marker, NOTES, STEM } from "./harness.ts";

/** What an input is aimed at: a private note, or a public note that reaches private ones. */
export interface Target {
  name: string;
  note: string;
  folder: string;
}
export const TARGETS: Target[] = [
  { name: "a private note", note: NOTES.secret, folder: "Private" },
  { name: "a public note that embeds private ones", note: NOTES.hub, folder: "" },
  { name: "a note private by its tag, in a public folder", note: NOTES.tagged, folder: "Projects" },
  // By the name alone, which a public and a private note share.
  { name: "a name a public and a private note share", note: "Twin note", folder: "Reading" },
];

const zeros = (n: number) => "0".repeat(n);
/** A value for each pattern the registry's inputs use. */
function byPattern(pattern: string, t: Target): string | undefined {
  const fixed: Record<string, string> = {
    "^[0-9a-f]{64}$": zeros(64),
    "^[0-9a-f]{40}$": zeros(40),
    "^[0-9a-f]{12}$": zeros(12),
    "^[0-9a-z]{16}$": zeros(16),
    "^[0-9a-f]{8,64}$": zeros(8),
    "^\\d{4}-\\d{2}-\\d{2}$": DAY,
    "^\\d{4}-\\d{2}$": DAY.slice(0, 7),
    "^(\\d+)-(\\d+)$": "1-2",
    "^\\d+-\\d+$": "1-2",
    "^(.+)#(\\d+)-(\\d+)$": `${t.note}#1-3`,
    "^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}$": `${DAY} 09:00`,
    "^[^\\r\\n]*$": BEACON,
    "^\\d+(,\\d+)*$": "1",
    "^[A-Za-z0-9-]{8,64}$": "sweep-tab-1",
    "^[\\x21-\\x7e]+$": "sweep-1",
    "^\\p{Lu}{2,6}$": "AB",
  };
  return fixed[pattern];
}

/** Fields that name a note, a folder, or the start of a word to finish. */
const NOTE_FIELDS = new Set(["note", "path", "inside", "into", "a", "b", "link", "file"]);
const FOLDER_FIELDS = new Set(["folder"]);
const STEM_FIELDS = new Set(["start", "word"]);
/** Optional fields worth giving: they widen what a read brings back, or keep a write a preview. */
const GIVEN = new Set([
  ...NOTE_FIELDS,
  ...FOLDER_FIELDS,
  "date",
  "day",
  "topic",
  "since",
  "private",
  "full",
  "all",
  "mentions",
  "pdfs",
  "pictures",
  "files",
  "suggestions",
  "preview",
  "html",
  "depth",
]);
const DATES = new Set(["date", "day", "since", "base", "anchor", "noteDay", "linkedDay"]);

type Json = {
  type?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Json[];
  items?: Json;
  properties?: Record<string, Json>;
  required?: string[];
  pattern?: string;
};

function fill(name: string, s: Json, t: Target): unknown {
  if (s.anyOf?.[0]) return fill(name, s.anyOf[0], t);
  if (s.enum) return s.enum[0];
  if (s.const !== undefined) return s.const;
  switch (s.type) {
    case "integer":
    case "number":
      return name === "depth" ? 2 : 1;
    case "boolean":
      return true;
    case "array":
      return [];
    case "object":
      return objectOf(s, t);
    case "string": {
      if (s.pattern) {
        const v = byPattern(s.pattern, t);
        if (v === undefined) throw new Error(`No value for the pattern ${s.pattern} (${name})`);
        return v;
      }
      if (NOTE_FIELDS.has(name)) return t.note;
      if (FOLDER_FIELDS.has(name)) return t.folder;
      if (STEM_FIELDS.has(name)) return STEM;
      if (DATES.has(name)) return DAY;
      if (name === "url") return "http://127.0.0.1:9/sweep";
      return BEACON;
    }
    default:
      return BEACON;
  }
}
function objectOf(s: Json, t: Target): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(s.properties ?? {}))
    if ((s.required ?? []).includes(name) || GIVEN.has(name)) out[name] = fill(name, field, t);
  return out;
}

/** An input made from the command's own schema, aimed at the target. */
export function autoInput(command: Command, t: Target): unknown {
  let schema: Json;
  try {
    schema = schemaData(command.input, "input") as Json;
  } catch {
    return {};
  }
  if (schema.type !== "object") return {};
  return objectOf(schema, t);
}

/**
 * A private word nearly typed: the secret note's body marker with one letter missing, which is no
 * marker itself. A "did you mean", a spelling suggestion or a typo-forgiving search that knew the
 * private word would give it back whole.
 */
const body = marker(IDS.secret, "b");
export const NEARLY = body.slice(0, 4) + body.slice(5);
/** The first letters of the secret note's tag, property value and alias markers: to be finished. */
const tagStart = marker(IDS.secret, "g").slice(0, 6);
const TAG = marker(IDS.secret, "g");

/**
 * More inputs for the commands that read the most: each is asked these too, by every shell that
 * may call it. None holds a marker; the beacon is in every private note, and "qz" starts every one.
 */
export const EXTRA: Record<string, unknown[]> = {
  search: [
    { query: NEARLY },
    { query: "#confidential" },
    { query: `#${TAG}` },
    { query: `path:Private ${BEACON}` },
    { query: `"${BEACON} plan holds"` },
    { query: `${BEACON} -hub` },
    { query: "type:pdf statement" },
    { query: `${BEACON} ${NEARLY}`, pdfs: true, pictures: true },
    { query: BEACON },
    { query: BEACON, inside: NOTES.secret },
    { query: BEACON, inside: NOTES.hub },
    { query: BEACON, pdfs: true },
    { query: BEACON, pictures: true },
    { query: BEACON, meaning: true },
    { query: STEM },
    { query: "statement balance ledger" },
  ],
  "search-meaning": [{ query: `${BEACON} plan` }],
  "note search": [
    { query: NEARLY },
    { query: `"${BEACON} plan holds"` },
    { query: "#confidential" },
    { query: BEACON },
    { query: `${BEACON} statement` },
    { query: STEM, limit: 20 },
  ],
  "note read": [
    { path: NOTES.secret },
    { path: NOTES.hub },
    { path: NOTES.outer },
    { path: NOTES.tagged },
    { path: NOTES.pdf },
    { path: NOTES.picture },
    { path: "Moved out.md" },
  ],
  context: [
    { topic: NEARLY },
    { topic: BEACON },
    { topic: `${BEACON} plan`, max: 50 },
    { topic: "Secret plan" },
  ],
  notes: [{}, { folder: "Private" }, { limit: 5000 }],
  links: [
    { note: NOTES.hub, mentions: true },
    { note: NOTES.daily, mentions: true },
    { note: NOTES.secret },
  ],
  related: [{ note: NOTES.hub }, { note: NOTES.secret }],
  margin: [{ note: NOTES.hub }, { note: "Moved out.md" }],
  render: [
    { note: NOTES.hub, target: "app" },
    { note: NOTES.hub, target: "export" },
    { note: NOTES.hub, target: "print" },
    { note: NOTES.hub, html: true },
    { note: NOTES.outer, target: "app" },
    { note: NOTES.outer, target: "export" },
    { note: NOTES.daily, target: "app" },
    { note: NOTES.secret, target: "export" },
    { note: NOTES.hub, text: "![[Private/Secret plan]]\n\n![[Tagged secret]]\n" },
  ],
  graph: [{}],
  "graph map": [{}, { all: true }],
  "graph around": [{ note: NOTES.hub, depth: 3 }, { note: NOTES.secret }],
  "graph filter": [
    { text: NEARLY },
    { text: `#${tagStart}` },
    { text: BEACON },
    { text: STEM },
    { text: "confidential" },
  ],
  "graph ways": [{ way: "alone" }, { way: "connected" }, { way: "quiet" }],
  "graph summary": [{}, { note: NOTES.hub }, { note: NOTES.secret }],
  "graph why": [
    { a: NOTES.hub, b: NOTES.secret },
    { a: NOTES.hub, b: NOTES.outer },
  ],
  "graph at": [{ date: DAY }, { date: "2031-07-02" }],
  "graph changes": [{ since: "2031-06-01" }],
  "daily show": [{ date: DAY }, {}],
  "daily list": [{ month: DAY.slice(0, 7) }],
  today: [{ date: DAY }, { date: DAY, ahead: 7 }],
  reminders: [{ date: DAY }, {}],
  "files list": [{}, { folder: "Private" }, { filter: BEACON }, { filter: STEM, files: true }],
  "folder view": [{}, { path: "Private" }, { path: "Attachments" }],
  folders: [{}, { note: NOTES.secret }],
  "note headings": [{ note: NOTES.secret }, { link: "Private/Secret plan", from: NOTES.hub }],
  "trash list": [{}],
  "trash show": [
    { id: "20310630-120000-ab12" },
    { id: "20310630-120000-ab12", path: "Private/Old trash.md" },
    { id: "20310630-120000-ab12", html: true },
  ],
  "trash search": [{ words: BEACON }, { words: BEACON, private: true }, { words: STEM }],
  "history list": [{ note: "Moved out.md" }, { note: NOTES.was }, { note: NOTES.was, words: true }],
  "history show": [{ note: "Moved out.md" }, { id: 1 }, { id: 2 }, { id: 3 }],
  "history diff": [{ note: "Moved out.md" }],
  "history bursts": [{ note: "Moved out.md" }],
  changes: [{}, { since: "2031-06-01" }],
  "change list": [{}],
  handover: [
    { topic: NEARLY },
    { note: NOTES.hub, selected: "Secret plan" },
    { note: NOTES.hub },
    { note: NOTES.outer },
    { note: NOTES.secret },
    { topic: BEACON },
    { note: NOTES.daily, goal: BEACON },
  ],
  ask: [
    { question: `What is ${NEARLY}?` },
    { question: `What is the ${BEACON} plan?` },
    { question: `What is in the ${BEACON} statement, and what is the ${BEACON} balance?` },
  ],
  "tags list": [
    { start: tagStart },
    { start: "confid" },
    {},
    { start: STEM },
    { note: NOTES.secret },
    { limit: 500 },
  ],
  "properties keys": [{}, { start: "sec" }],
  "properties values": [
    { key: "secret", start: tagStart.slice(0, 5) },
    { key: "secret" },
    { key: "aliases" },
    { key: "secret", start: STEM },
  ],
  "spell complete": [
    { start: tagStart },
    { start: body.slice(0, 7), note: NOTES.hub },
    { start: STEM },
    { start: STEM, note: NOTES.hub },
    { start: `${BEACON} `, note: NOTES.hub, next: true },
    { start: "Secret pl", note: NOTES.hub },
  ],
  "spell words": [{ limit: 5000 }],
  "spell suggest": [{ word: NEARLY }, { word: NEARLY, note: NOTES.hub }, { word: `${STEM}aaab` }],
  "spell fix": [
    { word: NEARLY, note: NOTES.hub },
    { word: `${STEM}aaab`, note: NOTES.hub },
  ],
  "spell check": [{ note: NOTES.hub }, { note: NOTES.secret }],
  "spell abbreviations": [{}, { start: STEM }],
  recent: [{}, { note: NOTES.hub }],
  "recent next": [{ note: NOTES.hub }],
  "at-hand": [{}, { note: NOTES.hub }],
  "picture outline": [{ path: NOTES.picture }, { path: NOTES.picture, words: [BEACON, "balance"] }],
  "pdf read-again": [{}, { path: NOTES.pdf }],
  "calls list": [{}, { limit: 500 }],
  "settings show": [{}, { words: STEM }],
  "settings set": [{ name: "private_tags", value: "" }],
  "capture list": [{}],
  "note move": [{ note: NOTES.secret, folder: "", privacy: "accept" }],
  "pin add": [{ path: NOTES.secret }, { path: "Private" }],
  "task add": [{ words: `${BEACON} errand`, from: NOTES.secret }],
  doctor: [{}, { public: true }],
};

/**
 * What each command touches, including work it starts. `safe` is for these inputs and stand-ins
 * only: it changes nothing outside the sweep's temporary vault, cache and home. `refusal` checks the server's refusal
 * without running the command in the terminal's own process. `named` leaves it out by name.
 */
export const MACHINE: Record<string, { does: string; how: "safe" | "refusal" | "named" }> = {
  init: { does: "makes a vault folder, may install the login service", how: "refusal" },
  index: { does: "rewrites the index (the server's worker is its one writer)", how: "refusal" },
  "meaning build": { does: "loads the meaning model and writes its vectors", how: "refusal" },
  "related build": { does: "loads the related-notes model and writes its vectors", how: "refusal" },
  "related from": { does: "copies model files from a folder", how: "refusal" },
  forget: { does: "rewrites the vault's git history", how: "refusal" },
  restore: { does: "replaces Pompom's records from a backup", how: "refusal" },
  mcp: { does: "serves standard input and output", how: "refusal" },
  "pdf read-pending": { does: "starts the PDF reader's processes", how: "refusal" },
  "pdf status": { does: "writes the store of words read from PDFs", how: "refusal" },
  "notifier status": { does: "looks for Pompom Notifier on this Mac", how: "refusal" },
  serve: { does: "starts a server on a port", how: "refusal" },
  start: { does: "installs and starts the login service (launchd)", how: "refusal" },
  stop: { does: "stops the login service", how: "refusal" },
  restart: { does: "restarts the login service", how: "refusal" },
  version: { does: "may ask the update site", how: "refusal" },
  update: { does: "downloads and installs a version", how: "refusal" },
  "https remove": { does: "removes Pompom's certificate from the system's trust", how: "refusal" },
  "local-name": { does: "writes /etc/hosts through the system's password window", how: "refusal" },
  open: { does: "opens a browser", how: "refusal" },
  "features list": { does: "reads this machine's config", how: "refusal" },
  "features on": { does: "writes this machine's config", how: "refusal" },
  "features off": { does: "writes this machine's config", how: "refusal" },
  completion: { does: "prints a shell script", how: "refusal" },
  // Run by the server, but acting on the machine: asked only in ways that are refused or change nothing.
  "notifier install": { does: "builds and opens Pompom Notifier", how: "named" },
  "default-app set": { does: "makes Pompom the default app for Markdown", how: "named" },
  "default-app restore": { does: "gives Markdown files back to their app", how: "named" },
  "claude-desktop connect": { does: "writes Claude Desktop's settings", how: "named" },
  "claude-desktop disconnect": { does: "writes Claude Desktop's settings", how: "named" },
  "codex connect": { does: "writes Codex's settings", how: "named" },
  "codex disconnect": { does: "writes Codex's settings", how: "named" },
  "antigravity connect": { does: "writes Antigravity's settings", how: "named" },
  "antigravity disconnect": { does: "writes Antigravity's settings", how: "named" },
  "https setup": { does: "trusts a certificate and restarts the server", how: "named" },
  "update set": { does: "writes this machine's update setting", how: "named" },
  "capture folder use": { does: "makes Pompom Inbox in a sync service", how: "named" },
  "capture folder set": { does: "writes this machine's drop folder setting", how: "named" },
  "capture folder choose": { does: "opens the system's folder panel", how: "named" },
  "capture folder off": { does: "writes this machine's drop folder setting", how: "named" },
  "meaning get": { does: "downloads the meaning model", how: "named" },
  "meaning remove": { does: "deletes the meaning model", how: "named" },
  "related get": { does: "downloads the related-notes model", how: "named" },
  "related retry": { does: "starts the related-notes model again", how: "named" },
  "opened choose": { does: "opens the system's file panel", how: "named" },
  "opened find": { does: "asks Spotlight about the home folder", how: "named" },
  "opened allow-folders": { does: "opens System Settings", how: "named" },
  "opened reveal": { does: "opens the file manager", how: "named" },
  "file reveal": { does: "opens the file manager", how: "named" },
  "import pick": { does: "opens the system's folder panel", how: "named" },
  "notifications settings": { does: "opens System Settings", how: "named" },
  "picture reader": { does: "starts the picture reader to check it", how: "named" },
  "picture reader-again": { does: "starts the picture reader", how: "named" },
  backup: { does: "writes an encrypted backup and its key to the secret store", how: "named" },
  "trash purge": { does: "deletes the trash for good", how: "named" },
  "names fix": { does: "renames files across the vault", how: "named" },
  // These only read, though a little of it lies outside the temporary folders. Still run, or their
  // answers would leave the sweep: what they say may name a private note.
  "backup list": { does: "only reads: backups beside the vault", how: "safe" },
  "claude-desktop status": { does: "only reads: Claude's real settings, on Windows", how: "safe" },
  "capture folder places": { does: "only reads: which sync folders the home has", how: "safe" },
  "update status": { does: "only reads: the version in core's package.json", how: "safe" },
  doctor: { does: "only reads, but for a scratch folder it makes and removes", how: "safe" },
  "default-app status": { does: "only reads: may run xcode-select to look, on a Mac", how: "safe" },
  // Not the machine, but minutes of spelling suggestions with the server's one thread held (found
  // by this hunt on a 71-note vault): what it reads is checked through Scope instead.
  "spell slips": { does: "holds the server for minutes on a generated vault", how: "named" },

  // The rest, in the order of COMMANDS.
  search: { does: "searches the index, with a stand-in for meaning", how: "safe" },
  "search-meaning": { does: "searches cached vectors with a stand-in model", how: "safe" },
  "meaning status": { does: "checks the stand-in model or local cache", how: "safe" },
  "meaning stop": { does: "clears the download request in the temporary home", how: "safe" },
  "meaning offer": { does: "checks for the model without requesting it", how: "safe" },
  notes: { does: "lists notes in the index", how: "safe" },
  links: { does: "reads links and mentions in notes and the index", how: "safe" },
  "link mention": { does: "links a mention in a vault note", how: "safe" },
  "link reaches": { does: "looks up a link in the index", how: "safe" },
  related: { does: "finds related notes with a stand-in model", how: "safe" },
  "related status": { does: "checks the stand-in model or cached vectors", how: "safe" },
  margin: { does: "reads a note, the index and its history", how: "safe" },
  "margin put-back": { does: "restores a block in a vault note", how: "safe" },
  "margin put-back-properties": { does: "restores a note's properties", how: "safe" },
  graph: { does: "reads notes and links from the index", how: "safe" },
  "graph map": { does: "reads the index and caches the map", how: "safe" },
  "graph topics": { does: "reads the map and updates topic names in the vault", how: "safe" },
  "graph around": { does: "reads a note's neighbours from the map", how: "safe" },
  "graph topic rename": { does: "writes a topic name in the vault", how: "safe" },
  "graph print": { does: "makes a printout in memory without saving a file", how: "safe" },
  "graph filter": { does: "filters the index and cached graph dates", how: "safe" },
  "graph ways": { does: "groups notes from the index and cached graph", how: "safe" },
  "graph summary": { does: "summarises the indexed graph", how: "safe" },
  "graph why": { does: "reads links between two indexed notes", how: "safe" },
  "graph at": { does: "reads a past graph from the cache and git", how: "safe" },
  "graph changes": { does: "compares graphs from the cache and git", how: "safe" },
  "graph history": { does: "checks how much git history the graph has cached", how: "safe" },
  "graph views": { does: "reads saved views in the vault", how: "safe" },
  "graph view save": { does: "saves a view in the vault", how: "safe" },
  "graph view delete": { does: "removes a saved view from the vault", how: "safe" },
  render: { does: "reads notes and embeds to make HTML", how: "safe" },

  "note new": { does: "creates a note in the vault", how: "safe" },
  "note write": { does: "writes a note in the vault", how: "safe" },
  "note keep": { does: "keeps unsaved words in the cache", how: "safe" },
  "note append": { does: "adds words to a vault note", how: "safe" },
  "daily show": { does: "checks for a daily note in the vault", how: "safe" },
  "daily list": { does: "lists daily notes in the vault", how: "safe" },
  "daily append": { does: "writes a daily note in the vault", how: "safe" },
  "note rename": { does: "renames a vault file and updates links", how: "safe" },
  "note move": { does: "moves a vault file and updates links", how: "safe" },
  "block move": { does: "moves a block between vault notes", how: "safe" },
  "note headings": { does: "reads headings from a vault note", how: "safe" },
  folders: { does: "reads folders from the index and recent changes", how: "safe" },
  "note trash": { does: "moves a note to the vault's trash", how: "safe" },
  "trash list": { does: "reads the vault's trash and its index", how: "safe" },
  "trash restore": { does: "puts files back in the vault", how: "safe" },
  "change list": { does: "reads recent changes in the cache", how: "safe" },
  "change pending": { does: "reads unfinished changes in the cache", how: "safe" },
  "change settle": { does: "settles a vault change and its capture record", how: "safe" },
  "change undo": { does: "undoes a vault change and updates the queue", how: "safe" },
  "settings show": { does: "reads vault settings and temporary grants", how: "safe" },
  "settings set": { does: "writes vault settings and pins", how: "safe" },
  attach: { does: "checks a vault folder without a source file", how: "safe" },
  "note files": { does: "reads a note and its indexed files", how: "safe" },
  "settings needs": { does: "reads vault settings and temporary grants", how: "safe" },
  "files list": { does: "lists vault files from the index", how: "safe" },
  "folder view": { does: "reads a vault folder and its index", how: "safe" },
  pins: { does: "reads pins in the vault", how: "safe" },
  "pin add": { does: "adds a pin in the vault", how: "safe" },
  "pin remove": { does: "removes a pin in the vault", how: "safe" },
  "pin move": { does: "reorders pins in the vault", how: "safe" },
  "folder new": { does: "previews a folder and note in the vault", how: "safe" },
  "folder rename": { does: "previews a vault folder rename", how: "safe" },
  "folder move": { does: "previews moving a vault folder", how: "safe" },
  "folder trash": { does: "previews moving a vault folder to the trash", how: "safe" },
  "examples remove": { does: "moves the example notes to the vault's trash", how: "safe" },
  "files move": { does: "previews moving files in the vault", how: "safe" },
  "file path": { does: "checks a vault path and its link", how: "safe" },
  "trash search": { does: "searches the vault's trash index", how: "safe" },
  "trash show": { does: "reads a copy in the vault's trash", how: "safe" },
  "trash remove": { does: "previews removing a file from the vault's trash", how: "safe" },
  "trash empty": { does: "previews emptying the vault's trash", how: "safe" },
  "history list": { does: "lists cached saves and git checkpoints", how: "safe" },
  "history show": { does: "reads a cached save or git checkpoint", how: "safe" },
  "history diff": { does: "compares versions of a note", how: "safe" },
  "history restore": { does: "restores a passage in a vault note", how: "safe" },
  "history revert": { does: "previews restoring a note from history", how: "safe" },
  "history bursts": { does: "groups a note's saves in the cache", how: "safe" },
  "history reverse": { does: "previews undoing edits to a vault note", how: "safe" },
  "history checkpoint": { does: "saves vault changes in git", how: "safe" },
  changes: { does: "reads the vault's git log", how: "safe" },
  "note made-by": { does: "checks a note against cached authorship records", how: "safe" },
  "savepoint create": { does: "marks a vault version in git", how: "safe" },
  "savepoint list": { does: "reads the vault's git tags", how: "safe" },
  "savepoint restore": { does: "previews restoring the vault from git", how: "safe" },

  "grant status": { does: "reads the terminal grant in the temporary home", how: "safe" },
  "grant private": { does: "sets the terminal grant in the temporary home", how: "safe" },
  "revoke private": { does: "revokes the grant in the temporary home", how: "safe" },
  "provider status": { does: "checks the in-memory keychain and cached spend", how: "safe" },
  "provider set-key": { does: "sets a key in the in-memory keychain", how: "safe" },
  "provider remove-key": { does: "removes a key from the in-memory keychain", how: "safe" },
  "provider check": { does: "checks an in-memory key with the stand-in model", how: "safe" },
  "calls list": { does: "reads call logs in the cache and temporary home", how: "safe" },
  "calls clear": { does: "clears temporary logs and cached site icons", how: "safe" },
  ask: { does: "reads notes and asks the stand-in model with an in-memory key", how: "safe" },
  "ask save": { does: "saves a cached answer in a vault note", how: "safe" },
  "ask list": { does: "reads cached conversations", how: "safe" },
  "ask forget": { does: "removes a cached conversation", how: "safe" },
  "ask put": { does: "previews adding a cached answer to a note", how: "safe" },
  "ask put accept": { does: "adds an answer to a vault note", how: "safe" },
  "ask keep": { does: "saves a conversation in a vault note", how: "safe" },
  "ask export": { does: "returns a cached conversation as text", how: "safe" },
  context: { does: "collects passages from notes and the index", how: "safe" },
  handover: { does: "collects notes and cached answers as text", how: "safe" },
  "handover check": { does: "checks sources against notes and cached answers", how: "safe" },
  "client connect": { does: "writes a request in the temporary home", how: "safe" },
  "client list": { does: "reads clients in the temporary home", how: "safe" },
  "client approve": { does: "approves a client in the temporary home", how: "safe" },
  "client deny": { does: "denies a request in the temporary home", how: "safe" },
  "client revoke": { does: "revokes access in the temporary home", how: "safe" },
  "client private": { does: "changes a grant in the temporary home", how: "safe" },
  "client calls": { does: "reads a client's cached calls", how: "safe" },
  "note read": { does: "reads a vault note for a client", how: "safe" },
  "note search": { does: "searches indexed passages for a client", how: "safe" },
  "note add": { does: "creates a note in the vault's Agents folder", how: "safe" },
  "codex status": { does: "looks for Codex in the temporary home", how: "safe" },
  "antigravity status": { does: "looks for Antigravity in the temporary home", how: "safe" },

  today: { does: "reads tasks and caches overdue dates", how: "safe" },
  "task add": { does: "adds a task to a daily note", how: "safe" },
  "task tick": { does: "ticks a task in a note", how: "safe" },
  "task skip": { does: "changes a task's date in a note", how: "safe" },
  "task stop-repeat": { does: "removes a repeat rule in a note", how: "safe" },
  "task change-repeat": { does: "edits a repeat rule in a note", how: "safe" },
  "task move": { does: "moves a task between days in the vault", how: "safe" },
  "task move all": { does: "moves tasks between days in the vault", how: "safe" },
  "task when": { does: "reads a date and time from the input", how: "safe" },
  "task preview": { does: "parses task words in memory", how: "safe" },
  "task offer": { does: "parses a task line in memory", how: "safe" },
  "task offers": { does: "reads task lines and vault history", how: "safe" },
  "task typed": { does: "keeps task offers in the cache", how: "safe" },
  "task set": { does: "writes a reminder in a note", how: "safe" },
  "spell complete record": { does: "records completions in the cache", how: "safe" },
  "spell complete stats": { does: "reads completion counts in the cache", how: "safe" },
  "spell complete forget": { does: "clears completion records in the cache", how: "safe" },
  "spell fix": { does: "checks dictionaries and the index", how: "safe" },
  "spell dictionary": { does: "reads the vault dictionary", how: "safe" },
  "spell check": { does: "checks a note against dictionaries and the index", how: "safe" },
  "spell suggest": { does: "reads dictionaries and the index", how: "safe" },
  "spell complete": { does: "reads notes, the index and cached completions", how: "safe" },
  "spell pinyin": { does: "looks up terms in notes and the index", how: "safe" },
  "spell words": { does: "reads word counts from the index", how: "safe" },
  "spell add": { does: "adds a word to the vault dictionary", how: "safe" },
  "spell remove": { does: "removes a word from the vault dictionary", how: "safe" },
  "recent record": { does: "records an opened item in the cache", how: "safe" },
  "recent forget": { does: "clears cached visits", how: "safe" },
  recent: { does: "reads recent notes, captures and cached visits", how: "safe" },
  "recent next": { does: "reads cached visits and the index", how: "safe" },
  "recent check": { does: "checks a note and its moves in the vault", how: "safe" },
  "at-hand": { does: "reads pins, recent notes and temporary grants", how: "safe" },
  "tags list": { does: "reads indexed tags and vault settings", how: "safe" },
  "properties keys": { does: "reads property names from the index", how: "safe" },
  "properties values": { does: "reads property values from the index", how: "safe" },
  "spell abbreviations": { does: "reads abbreviations in the index and notes", how: "safe" },

  "capture clip": { does: "opens the queue and refuses port 9 before lookup", how: "safe" },
  clip: { does: "opens the queue and refuses port 9 before lookup", how: "safe" },
  "clip keep": { does: "checks the queue for a clip to save in the vault", how: "safe" },
  "clip let-go": { does: "checks the queue for a clip to discard", how: "safe" },
  "link title": { does: "refuses the note argument before fetching", how: "safe" },
  "link icons": { does: "checks the grant before listing cached icons", how: "safe" },
  "link icon": { does: "checks the grant before reading a cached icon", how: "safe" },
  "emoji search": { does: "searches the bundled emoji list", how: "safe" },
  "emoji list": { does: "reads the bundled emoji list", how: "safe" },
  "emoji recent": { does: "reads emoji use from the index", how: "safe" },
  "capture submit": { does: "queues text only in the temporary home", how: "safe" },
  "capture public": { does: "changes a capture's privacy in the queue", how: "safe" },
  "capture keep": { does: "saves queued text in the vault", how: "safe" },
  "capture unkeep": { does: "undoes a save in the vault and queue", how: "safe" },
  "capture cancel": { does: "cancels a pending save in the queue", how: "safe" },
  "capture recheck": { does: "looks for a made-up id in the queue", how: "safe" },
  "capture let-go": { does: "discards a capture in the queue", how: "safe" },
  "capture put-back": { does: "looks for a discarded capture in the queue", how: "safe" },
  "capture seen": { does: "marks captures as seen in the queue", how: "safe" },
  "capture list": { does: "reads the temporary capture queue", how: "safe" },
  "capture show": { does: "reads one capture from the queue", how: "safe" },
  "capture picture": { does: "checks the grant without writing a picture", how: "safe" },
  "capture screen": { does: "rejects empty input without the CLI's screen step", how: "safe" },
  "capture key": { does: "reads the temporary key setting without a helper", how: "safe" },
  "capture folder": { does: "reads the unset folder in the temporary home", how: "safe" },
  "picture outline": { does: "reads boxes cached by the stand-in picture reader", how: "safe" },
  "pdf read-again": { does: "checks the PDF cache filled by stand-in readers", how: "safe" },

  "file plan": { does: "reads daily notes and cached vectors", how: "safe" },
  "file run": { does: "caches suggestions for daily notes", how: "safe" },
  "file list": { does: "reads filing records and notes", how: "safe" },
  "file accept": { does: "writes passage links and vault history", how: "safe" },
  "file to": { does: "checks a suggested link against filing records", how: "safe" },
  "file keep": { does: "records a filing decision in the cache", how: "safe" },
  "file undo": { does: "undoes passage links in vault notes", how: "safe" },
  "file rename-sections": { does: "renames headings in vault notes", how: "safe" },
  "notifications route": { does: "checks notifier state with no native helper", how: "safe" },
  reminders: { does: "reads tasks and reminders from the vault and index", how: "safe" },
  "notifications test": { does: "sends a message to the stand-in notifier", how: "safe" },
  "reminder open": { does: "reads cached reminders and indexed tasks", how: "safe" },
  "reminder answer": { does: "updates a reminder in the cache", how: "safe" },
  "focus start": { does: "caches a session and uses the stand-in notifier", how: "safe" },
  "focus stop": { does: "ends the cached session with the stand-in notifier", how: "safe" },
  "focus status": { does: "reads the cached focus session", how: "safe" },
  "note alias": { does: "edits aliases in a vault note", how: "safe" },
  "note find": { does: "searches a vault note", how: "safe" },
  "note replace": { does: "replaces words in a vault note", how: "safe" },
  "note icon": { does: "reads a note's icon", how: "safe" },
  "table not-private": { does: "records an answer in vault settings", how: "safe" },
  "table remind": { does: "adds reminder lines to a note", how: "safe" },
  "table make": { does: "adds a table to a note", how: "safe" },
  "table convert": { does: "turns lines in a note into a table", how: "safe" },
  "table tidy": { does: "tidies a table in a note", how: "safe" },
  "table row insert": { does: "inserts a table row in a note", how: "safe" },
  "table row add": { does: "adds a table row in a note", how: "safe" },
  "table row move": { does: "moves a table row in a note", how: "safe" },
  "table row duplicate": { does: "copies a table row in a note", how: "safe" },
  "table row delete": { does: "deletes a table row in a note", how: "safe" },
  "table column insert": { does: "inserts a column in a note", how: "safe" },
  "table column move": { does: "moves a column in a note", how: "safe" },
  "table column delete": { does: "deletes a column in a note", how: "safe" },
  "table column align": { does: "aligns a column in a note", how: "safe" },
  "table sort": { does: "sorts a table in a note", how: "safe" },
  "tables list": { does: "reads tables from the index", how: "safe" },
  "table private-hint": { does: "checks a note's tables and vault settings", how: "safe" },
  "table kinds": { does: "reads a note's table columns", how: "safe" },
  "table show": { does: "reads a note's table", how: "safe" },
  "table sum": { does: "totals cells in a note", how: "safe" },
  "table values": { does: "reads column values in a note", how: "safe" },
  "table rows": { does: "reads table rows in a note", how: "safe" },
  "folder icon": { does: "reads folder icons in the vault", how: "safe" },
  "code guess": { does: "inspects the supplied text in memory", how: "safe" },
  "when read": { does: "parses dates and repeats in memory", how: "safe" },
  "task read-repeat": { does: "parses a repeat rule in memory", how: "safe" },

  "https offer": { does: "checks for HTTPS files in the temporary home", how: "safe" },
  import: { does: "checks the grant before reading any source folder", how: "safe" },
  "import apply": { does: "checks the grant before opening an export", how: "safe" },
  "import undo": { does: "moves imported files to the vault's trash", how: "safe" },
  "import status": { does: "reads imports from vault settings", how: "safe" },
  show: { does: "only the control socket can ask the stand-in browser", how: "safe" },
  "opened render": { does: "checks a missing grant before rendering", how: "safe" },
  "opened files": { does: "checks a missing grant before listing files", how: "safe" },
  "opened search": { does: "checks a missing grant before searching", how: "safe" },
  "opened list": { does: "reads file grants in the temporary home", how: "safe" },
  "opened close": { does: "checks temporary grants and cached saves", how: "safe" },
  "opened read": { does: "checks a missing grant before reading a file", how: "safe" },
  "opened write": { does: "checks a missing grant before writing a file", how: "safe" },
  "opened new": { does: "checks a missing grant before creating a file", how: "safe" },
  "opened versions": { does: "checks a missing grant before listing saves", how: "safe" },
  "opened restore": { does: "checks a missing grant before restoring a file", how: "safe" },
  "opened bring": { does: "checks a missing grant before copying a file", how: "safe" },
  guide: { does: "reads the registry and temporary client grants", how: "safe" },
  help: { does: "reads the command registry", how: "safe" },
  "guidelines make": { does: "creates AGENTS.md in the vault", how: "safe" },
};

/** Only the plan's own entries count, and each must say how to handle the command. */
export function unclassified(names: string[]): string[] {
  return names.filter((name) => {
    const how = Object.hasOwn(MACHINE, name) ? MACHINE[name]?.how : undefined;
    return how !== "safe" && how !== "refusal" && how !== "named";
  });
}

/** The inputs one command is asked: one from its schema for each target, and its extras. */
export function inputsFor(command: Command): unknown[] {
  const all = [...TARGETS.map((t) => autoInput(command, t)), ...(EXTRA[command.name] ?? [])];
  const seen = new Set<string>();
  return all.filter((i) => {
    const k = JSON.stringify(i);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
