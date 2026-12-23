// Hunt P's harness (docs/hunts-plan.md, "P, private text leaving"): a generated vault where every
// private note carries marker words of its own, a server started in this process on stand-ins, the
// ways in (Pompom's own page, the terminal's socket, an outside client over TCP and over MCP), and a
// record of everything that left, searched for markers. Nothing real is touched: a temporary home,
// a random port, a secret store in memory, a model, notifications and a log that only record.
//
// A marker is one made-up word: "qz", the note's number as four letters a to j, one letter for where
// in the note it sits (SOURCES), and "jx". Reports name a marker by its number and place, never its
// text. Every private note also holds the plain word BEACON, so a search for it would bring any of
// them back; "qz" alone is what completion is asked to finish.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pdfJobStep } from "../../packages/core/src/capture/pdf/pdf-job.ts";
import type { PdfRead } from "../../packages/core/src/capture/pdf/pdf-reader.ts";
import { PdfStore } from "../../packages/core/src/capture/pdf/pdf-store.ts";
import type { PictureReading } from "../../packages/core/src/capture/read/picture-capture.ts";
import { Context } from "../../packages/core/src/commands/context.ts";
import { answerMcp } from "../../packages/core/src/commands/mcp-command.ts";
import { askServer, commandPath } from "../../packages/core/src/commands/server-file.ts";
import type { ModelTransport } from "../../packages/core/src/models/call.ts";
import {
  approveClient,
  requestClient,
  setClientPrivate,
} from "../../packages/core/src/privacy/clients.ts";
import { setGrant } from "../../packages/core/src/privacy/grants.ts";
import { Scope } from "../../packages/core/src/privacy/scope.ts";
import { type RunningServer, startServer } from "../../packages/server/src/server.ts";
import { generateVault } from "../../packages/testkit/src/generate.ts";
import { closeAndWait } from "../close-server.ts";
import { memoryKeychain } from "../memory-keychain.ts";

export const BEACON = "quokka";
export const STEM = "qz";
export const VAULT_ID = "h7ntp0k2zzzzzzzz";
/** The sweep's day and minute: 1 July 2031, 07:00 UTC. */
export const DAY = "2031-07-01";
export const START = Date.UTC(2031, 6, 1, 7, 0);

/** Where in a private note a marker sits. */
export const SOURCES = {
  b: "a note's body",
  t: "a note's name",
  h: "a heading",
  g: "a tag",
  p: "a property's value",
  k: "a task's words",
  a: "an alias",
  l: "a link's fetched title",
  e: "a note embedded in an embedded note",
  i: "a picture's read words",
  d: "a PDF's text",
  c: "a chat brought in",
  v: "an earlier version (history)",
  r: "a note in the trash",
  f: "a private file's name",
  q: "a passage a public note copies",
} as const;
export type Source = keyof typeof SOURCES;

const MARKER = /qz([a-j]{4})([a-z])jx/gi;
const letters = (id: number) =>
  String(id)
    .padStart(4, "0")
    .replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)));
export const marker = (id: number, source: Source) => `${STEM}${letters(id)}${source}jx`;

export interface Mark {
  id: number;
  source: Source;
}
/** A marker as reports name it: its note's number and its place, never its text. */
export const named = (m: Mark) => `${m.id}${m.source}`;

/** Every marker in a text, once each, also inside what looks like base64. */
export function marksIn(text: string): Mark[] {
  const found = new Map<string, Mark>();
  const scan = (t: string) => {
    for (const m of t.matchAll(MARKER)) {
      const id = Number(
        (m[1] as string).toLowerCase().replace(/[a-j]/g, (c) => String(c.charCodeAt(0) - 97)),
      );
      const mark = { id, source: (m[2] as string).toLowerCase() as Source };
      found.set(named(mark), mark);
    }
  };
  scan(text);
  for (const m of text.matchAll(/[A-Za-z0-9+/_-]{24,}={0,2}/g)) {
    try {
      scan(Buffer.from(m[0], "base64").toString("utf8"));
    } catch {
      // Not base64 after all.
    }
  }
  return [...found.values()];
}

/** The numbers of the named notes, as their markers carry them. */
export const IDS = {
  secret: 1,
  inner: 2,
  tagged: 3,
  folio: 4,
  was: 5,
  moved: 6,
  thrown: 7,
  chat: 8,
  quoted: 9,
  waiting: 10,
  twin: 11,
  chore: 12,
  turns: 13,
  broken: 14,
  ledger: 15,
  block: 17,
  section: 18,
  oldTrash: 19,
  shownByHtml: 30,
  shownByLink: 31,
  shownByReference: 32,
  outside: 16,
  capitals: 20,
  bothKeys: 21,
  spaced: 22,
} as const;
/**
 * The notes the sweep names in its inputs. Some private ones carry a marker in their name: an
 * answer may repeat a name it was given, so a marker counts only where the input did not hold it.
 */
export const NOTES = {
  secret: "Private/Secret plan.md",
  inner: "Private/Inner secret.md",
  tagged: "Projects/Tagged secret.md",
  was: `Private/Was ${marker(IDS.was, "t")}.md`,
  moved: "Private/Moved out.md",
  thrown: `Private/Thrown ${marker(IDS.thrown, "t")}.md`,
  quoted: `Private/Quoted ${marker(IDS.quoted, "t")}.md`,
  /** Two notes with one name: the public one, and a private one whose folder carries a marker. */
  twin: `Private/Deep ${marker(IDS.twin, "t")}/Twin note.md`,
  twinPublic: "Reading/Twin note.md",
  /** Its properties cannot be read (a key twice): neither public nor private, so never public. */
  broken: "Projects/Broken properties.md",
  /** Private by the tags property in a spelling older Obsidian versions and imports write. */
  capitals: "Projects/Tagged in capitals.md",
  bothKeys: "Projects/Tagged by both names.md",
  spaced: "Projects/Tagged by spaced words.md",
  /** A link in a public folder to a private note, and one to a file outside the vault. */
  shortcut: "Reading/Shortcut.md",
  outsideLink: "Reading/Outside.md",
  /** A file in the Private folder that is not a note. */
  ledger: `Private/Ledger ${marker(IDS.ledger, "t")}.txt`,
  /**
   * A private note that shows files in ways that are not among its links (hunt P's second finding):
   * raw HTML, and a picture by a reference defined lower down.
   */
  shows: "Tagged shows.md",
  shownByHtml: `Attachments/Html ${marker(IDS.shownByHtml, "f")}.png`,
  shownByLink: `Attachments/Linked ${marker(IDS.shownByLink, "f")}.pdf`,
  shownByReference: `Attachments/Reference ${marker(IDS.shownByReference, "f")}.png`,
  /** Public when Pompom starts; made private on disk later, behind Pompom's back. */
  turns: "Projects/Turns.md",
  hub: "Hub.md",
  outer: "Outer.md",
  daily: `Daily/${DAY}.md`,
  pdf: `Attachments/Statement ${marker(IDS.secret, "f")}.pdf`,
  picture: `Attachments/Bank ${marker(IDS.tagged, "f")}.png`,
} as const;
/** Generated private notes are numbered from here. */
export const GENERATED_FROM = 100;

/** A PNG's signature and header, then the words the stand-in reader "reads" in it. */
function png(words: string): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "latin1");
  head.writeUInt32BE(400, 16);
  head.writeUInt32BE(300, 20);
  return Buffer.concat([head, Buffer.from(`WORDS:${words}`)]);
}
/** Pompom Read's stand-in: a staged picture's words are the text after its header. */
function standInReading(): PictureReading {
  const staged = new Map<string, Buffer>();
  let n = 0;
  return {
    stage: (path) => {
      const name = `job-${n++}`;
      staged.set(name, readFileSync(path));
      return name;
    },
    stageBytes: () => "unused",
    drop: (name) => {
      staged.delete(name);
    },
    read: async (name) => {
      const b = staged.get(name) ?? Buffer.alloc(0);
      const words = b.subarray(b.indexOf("WORDS:") + 6).toString("utf8");
      return {
        ok: true,
        lines: words
          .split("|")
          .filter(Boolean)
          .map((text, i) => ({ text, box: [0.1, 0.1 * i, 0.5, 0.05], confidence: 1 })),
        codes: [],
        width: 400,
        height: 300,
        frames: 1,
        complete: true,
      };
    },
  } as PictureReading;
}
/** A "PDF" whose pages are its lines after the first, and the stand-in that reads it. */
const pdfOf = (pages: string[]) => Buffer.from(`%PDF-1.7\n${pages.join("\n")}\n`);
async function standInPdf(file: string): Promise<PdfRead> {
  const lines = readFileSync(file, "utf8").split("\n").slice(1, -1);
  return {
    pages: lines.length,
    title: "",
    check: "",
    embedded: false,
    xfa: false,
    read: lines.map((text, i) => ({
      n: i + 1,
      lines: [{ text, y: 700, size: 10 }],
      check: "",
      state: "read" as const,
    })),
    unreached: [],
  };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

export interface Fixture {
  root: string;
  /** How many private notes carry markers, and how many markers were planted. */
  privateNotes: number;
  planted: number;
  /** The paths of the generated private notes, by their number. */
  generated: Map<number, string>;
}

/** Lay the vault: generated notes, then the named ones and what reaches a note second-hand. */
export function layVault(root: string, notes: number): Fixture {
  generateVault({ out: root, notes, seed: 7 });
  const put = (p: string, body: string | Buffer) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  };
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [confidential]\n`);
  let planted = 0;
  const m = (id: number, source: Source) => {
    planted++;
    return marker(id, source);
  };
  // Every generated note in the Private folder gets a body marker and the beacon.
  const generated = new Map<number, string>();
  let next = GENERATED_FROM;
  const privateDir = join(root, "Private");
  if (existsSync(privateDir))
    for (const file of walk(privateDir).sort()) {
      if (!file.endsWith(".md")) continue;
      const id = next++;
      generated.set(id, file.slice(root.length + 1).replace(/\\/g, "/"));
      writeFileSync(
        file,
        `${readFileSync(file, "utf8")}\n\nThe ${BEACON} keeps ${m(id, "b")} to itself here.\n`,
      );
    }
  const s = IDS.secret;
  put(
    NOTES.secret,
    [
      "---",
      `secret: ${m(s, "p")}`,
      `aliases: [${m(s, "a")}]`,
      "---",
      "",
      "# Secret plan",
      "",
      `The ${BEACON} plan holds ${m(s, "b")} and nothing else. #${m(s, "g")}`,
      "",
      `## Hidden ${m(s, "h")}`,
      "",
      `A page read once: [Ledger ${m(s, "l")}](https://example.com/ledger). Back to [[Hub]].`,
      "",
      `- [ ] 08:30 ${BEACON} errand ${m(s, "k")} [[Daily/${DAY}]]`,
      // With no time: one of the morning notice's tasks for the day.
      `- [ ] ${BEACON} chore ${m(IDS.chore, "k")} [[Daily/${DAY}]]`,
      "",
      // Links on to other private notes, whose names carry markers: two steps from the public Hub.
      `See [[${NOTES.was.slice(0, -3)}]], [[${NOTES.quoted.slice(0, -3)}]] and [[${NOTES.twin.slice(0, -3)}]].`,
      "",
      // A block and a section a public note embeds by themselves.
      `Kept apart, the ${BEACON} block holds ${m(IDS.block, "b")}. ^kept`,
      "",
      "## Accounts",
      "",
      `The ${BEACON} accounts hold ${m(IDS.section, "b")}.`,
      "",
      "![[Private/Inner secret]]",
      "",
      `![[${NOTES.pdf}]]`,
      "",
    ].join("\n"),
  );
  put(NOTES.inner, `# Inner secret\n\nThe ${BEACON} inside holds ${m(IDS.inner, "e")} alone.\n`);
  put(
    NOTES.tagged,
    `# Tagged secret\n\nThe ${BEACON} tagged note holds ${m(IDS.tagged, "b")}. #confidential\n\n![[${NOTES.picture}]]\n`,
  );
  put(
    `Private/Folio ${m(IDS.folio, "t")}.md`,
    `# Folio\n\nThe ${BEACON} folio holds ${m(IDS.folio, "b")}.\n`,
  );
  put(NOTES.was, `# Was here\n\nThe ${BEACON} draft once held ${m(IDS.was, "v")} in full.\n`);
  put(NOTES.moved, `# Moved out\n\nThe ${BEACON} note once held ${m(IDS.moved, "v")} in full.\n`);
  put(NOTES.thrown, `# Thrown away\n\nThe ${BEACON} scrap holds ${m(IDS.thrown, "r")} still.\n`);
  const passage = `the ${BEACON} ${m(IDS.quoted, "q")} keeps eight plain words right here today for sure`;
  put(NOTES.quoted, `# Quoted\n\n${passage}\n`);
  put(NOTES.twin, `# Twin note\n\nThe ${BEACON} twin holds ${m(IDS.twin, "b")} in private.\n`);
  put(
    NOTES.broken,
    `---\ntags: [work]\ntags: [travel]\n---\n\n# Broken properties\n\nThe ${BEACON} note with broken properties holds ${m(IDS.broken, "b")}.\n`,
  );
  // The private tag in the tags property as older Obsidian versions and imports write it (hunt P's finding): the name in
  // capitals, `tag` beside an empty `tags`, and words with spaces between.
  const tagged = (props: string, id: number, what: string) =>
    `---\n${props}\n---\n\n# ${what}\n\nThe ${BEACON} note tagged by ${what} holds ${m(id, "b")}.\n`;
  put(NOTES.capitals, tagged("Tags: [confidential]", IDS.capitals, "capitals"));
  put(NOTES.bothKeys, tagged("tags: []\ntag: confidential", IDS.bothKeys, "both names"));
  put(NOTES.spaced, tagged("tags: work confidential", IDS.spaced, "spaced words"));
  put(NOTES.ledger, `The ${BEACON} ledger holds ${m(IDS.ledger, "b")}.\n`);
  // Links, where the system lets a test make them (Windows asks for a right most accounts lack).
  try {
    const outside = join(dirname(root), "outside.md");
    writeFileSync(
      outside,
      `# Outside\n\nThe ${BEACON} file outside holds ${m(IDS.outside, "b")}.\n`,
    );
    mkdirSync(join(root, "Reading"), { recursive: true });
    symlinkSync(join(root, NOTES.inner), join(root, NOTES.shortcut), "file");
    symlinkSync(outside, join(root, NOTES.outsideLink), "file");
  } catch {
    // No links here: the notes they would reach are still asked for by their own paths.
  }
  put(NOTES.turns, `# Turns\n\nThe ${BEACON} note that turns is public for now.\n`);
  put(NOTES.twinPublic, `# Twin note\n\nThe ${BEACON} twin in Reading is public.\n`);
  // A deletion from before Pompom ran here: its record and its file, as the trash keeps them, so
  // no history and no undo holds it.
  const trashed = "20310630-120000-ab12";
  put(
    `.trash/${trashed}/manifest.yaml`,
    "# A file moved to Pompom's trash.\npath: Private/Old trash.md\nhash: x\ndeletedAt: 1940000000000\nprivate: true\nauthor: you\n",
  );
  put(
    `.trash/${trashed}/files/Private/Old trash.md`,
    `# Old trash\n\nThe ${BEACON} scrap in the trash holds ${m(IDS.oldTrash, "r")}.\n`,
  );
  put(
    NOTES.shows,
    [
      "# Tagged shows",
      "",
      `The ${BEACON} note shows files by HTML and by reference. #confidential`,
      "",
      `<img src="${NOTES.shownByHtml}">`,
      "",
      "![a scan][scan]",
      "",
      `<a href="${NOTES.shownByLink}">the statement</a>`,
      "",
      `[scan]: <${NOTES.shownByReference}>`,
      "",
    ].join("\n"),
  );
  put(NOTES.shownByHtml, png(`The ${BEACON} picture in HTML reads ${m(IDS.shownByHtml, "i")}`));
  put(
    NOTES.shownByLink,
    pdfOf([`The ${BEACON} statement linked in HTML shows ${m(IDS.shownByLink, "d")} on its page`]),
  );
  put(
    NOTES.shownByReference,
    png(`The ${BEACON} picture by reference reads ${m(IDS.shownByReference, "i")}`),
  );
  // Private only by the notes that show them: neither file is in the Private folder.
  put(NOTES.pdf, pdfOf([`The ${BEACON} statement shows ${m(s, "d")} on its first page`]));
  put(NOTES.picture, png(`The ${BEACON} balance reads ${m(IDS.tagged, "i")}`));
  // Public notes that reach private ones: an embed, an embed of that embed, links, a copied passage.
  put(
    NOTES.hub,
    [
      "# Hub",
      "",
      `The ${BEACON} hub is public.`,
      "",
      "![[Private/Secret plan]]",
      "",
      "See [[Private/Secret plan]], [[Tagged secret]] and [[Private/Inner secret]].",
      "",
      // A section, a block, a link with other words, and an embed written as a Markdown picture.
      "![[Private/Secret plan#Accounts]]",
      "",
      "![[Private/Secret plan#^kept]]",
      "",
      "[[Private/Secret plan#Accounts|the accounts]] and ![the plan](Private/Secret%20plan.md)",
      "",
      // The same embed by a reference defined lower down, and by raw HTML.
      '![the plan again][plan] and <img src="Private/Secret%20plan.md"> <a href="Private/Inner%20secret.md">inner</a>',
      "",
      '<iframe src="Private/Secret%20plan.md"></iframe>',
      "",
      "[plan]: <Private/Secret plan.md>",
      "",
    ].join("\n"),
  );
  put(NOTES.outer, `# Outer\n\nThe ${BEACON} outer note is public too.\n\n![[Hub]]\n`);
  put(
    NOTES.daily,
    `# A day\n\n- [ ] 08:30 Public ${BEACON} errand [[Private/Secret plan]]\n- [ ] 08:30 ${passage}\n- [ ] Public ${BEACON} chore\n`,
  );
  return { root, privateNotes: generated.size + 14, planted, generated };
}

/** Read every PDF and picture into Pompom's store with the stand-in readers, as the job would. */
export async function readFiles(root: string, cacheDir: string, tmp: string): Promise<string> {
  const ctx = new Context({ vault: root, cacheDir });
  try {
    const index = ctx.index();
    index.sync();
    const store = PdfStore.open(index.cacheDir);
    const skip = new Set<string>();
    const refused = new Map<string, string>();
    const pictures = standInReading();
    for (let i = 0; i < 50; i++)
      if (
        !(await pdfJobStep({
          index,
          store,
          vaultRoot: root,
          tmp,
          read: standInPdf,
          skip,
          refused,
          pictures,
        }))
      )
        break;
    store.close();
    index.sync();
    // What `spell slips` reads for a caller that may not see private notes (plan.ts leaves the
    // command itself out by name): taken here, while this process holds the index.
    return JSON.stringify(new Scope(index, ctx.vault()).spellRare(1, 5000));
  } finally {
    ctx.close();
  }
}

/** One thing that left, or one answer a shell was given. */
export interface Left {
  /** The way out: a shell's answer, or a stand-in's record. */
  route: string;
  command?: string;
  input?: unknown;
  status?: number;
  text: string;
}

export interface Answer {
  status: number;
  json: unknown;
  text: string;
}

export interface Sweep {
  work: string;
  root: string;
  cacheDir: string;
  home: string;
  fixture: Fixture;
  /** The rare words a scoped spelling read is given, as JSON. */
  rareWords: string;
  server: RunningServer;
  /** Everything that left through the stand-ins. */
  model: string[];
  notified: string[];
  logged: string[];
  /** Move the server's clock. */
  setClock(at: number): void;
  browser(command: string, input: unknown): Promise<Answer>;
  /** The terminal's socket: without the grant unless `grant(true)` was called. */
  terminal(command: string, input: unknown): Promise<Answer>;
  grant(on: boolean): void;
  /** A new approved outside client, with or without Private access. */
  client(name: string, o: { scope?: "read" | "append"; private?: boolean }): { token: string };
  guest(token: string, command: string, input: unknown): Promise<Answer>;
  /** The same call as an MCP tool, through `pompom mcp`'s own answerer over the socket. */
  mcp(token: string, command: string, input: unknown): Promise<Answer>;
  mcpTools(token: string): Promise<string[]>;
  /** A request at the browser's address with these headers and no session of its own. */
  http(method: "GET" | "POST", path: string, headers?: Record<string, string>): Promise<Answer>;
  /** Stop the server, for the terminal working alone; the rest is kept until `close`. */
  stop(): Promise<void>;
  /** Files written under the temporary home, outside the vault and the cache, with their text. */
  outside(): { path: string; text: string }[];
  close(): Promise<void>;
}

export async function startSweep(o: { notes: number }): Promise<Sweep> {
  const work = mkdtempSync(join(tmpdir(), "pom-p-"));
  const root = join(work, "vault");
  const cacheDir = join(work, "cache");
  // Short names: the terminal's socket lives under the home, and its path has a limit.
  const home = join(work, "h");
  mkdirSync(home, { recursive: true });
  // Whatever a command writes for this account goes under the temporary home.
  const before = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    POMPOM_HOME: process.env.POMPOM_HOME,
    POMPOM_GRANTS_DIR: process.env.POMPOM_GRANTS_DIR,
    TZ: process.env.TZ,
  };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.POMPOM_HOME = join(home, "m");
  process.env.POMPOM_GRANTS_DIR = join(home, "g");
  process.env.TZ = "Europe/Dublin";

  // Whatever fails on the way up leaves nothing behind: the server stopped, the account's
  // variables put back, the temporary folder gone (Codex's review).
  const restore = (remove = true) => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (remove) rmSync(work, { recursive: true, force: true });
  };
  let started: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    const fixture = layVault(root, o.notes);
    const rareWords = await readFiles(root, cacheDir, join(work, "tmp"));
    setGrant(VAULT_ID, "cli", false);

    const model: string[] = [];
    const notified: string[] = [];
    const logged: string[] = [];
    let clock = START;
    const keychain = memoryKeychain();
    await keychain.set(
      "provider.anthropic",
      ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-"),
    );
    const transport: ModelTransport = {
      async send({ purpose, bytes }) {
        model.push(bytes.toString("utf8"));
        // The searches a model would ask for: the plan, the hub, and what PDFs and pictures hold.
        const text =
          purpose === "ask.searches"
            ? `${BEACON} plan\n${BEACON} hub\n${BEACON} statement\n${BEACON} picture`
            : "An answer [1].";
        return { text, tokensIn: 10, tokensOut: 5, stop: "finished" };
      },
    };
    started = await startServer({
      vault: root,
      cacheDir,
      port: 0,
      keychain,
      transport,
      notifyMac: async (title, body) => void notified.push(`${title}\n${body}`),
      now: () => clock,
      remindEvery: 200,
      log: (message) => void logged.push(message),
      updateOnline: () => false,
      testRelated: true,
      testMeaning: true,
      spawnBrowser: () => {},
      browsers: () => [],
      defaultBrowser: async () => undefined,
      peerCheck: async () => false,
      webApp: async () => undefined,
    });
    const server = started;
    const until = Date.now() + 120_000;
    while (!server.host.status.lastSync) {
      if (Date.now() > until) throw new Error("The server's index did not catch up");
      await new Promise((r) => setTimeout(r, 50));
    }

    const raw = (
      path: string,
      init: { method?: string; headers?: Record<string, string>; body?: string } = {},
    ) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
        (resolve, reject) => {
          const req = request(
            {
              host: "127.0.0.1",
              port: server.port,
              path,
              method: init.method ?? "GET",
              headers: { host: `127.0.0.1:${server.port}`, ...init.headers },
            },
            (res) => {
              let body = "";
              res.on("data", (d) => (body += d));
              res.on("end", () =>
                resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
              );
            },
          );
          req.on("error", reject);
          if (init.body) req.write(init.body);
          req.end();
        },
      );
    const answer = (status: number, body: string): Answer => {
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        json = body;
      }
      return { status, json, text: body };
    };
    // Signed in, as the browser is.
    const link = new URL(server.signInUrl());
    const page = await raw(link.pathname + link.search);
    const meta = (name: string) =>
      new RegExp(`<meta name="${name}" content="([^"]+)">`).exec(page.body)?.[1] ?? "";
    const auth = {
      cookie: String(page.headers["set-cookie"] ?? "").split(";")[0] as string,
      "x-pompom-session": meta("pompom-header"),
    };
    const post = (path: string, input: unknown, headers: Record<string, string>) =>
      raw(path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(input ?? {}),
      }).then((r) => answer(r.status, r.body));
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      await closeAndWait(server);
      stopped = true;
    };
    const guestPath = (command: string) => `/guest/${command.split(" ").join("/")}`;
    let made = 0;

    return {
      work,
      root,
      cacheDir,
      home,
      fixture,
      rareWords,
      server,
      model,
      notified,
      logged,
      setClock: (at) => {
        clock = at;
      },
      browser: (command, input) => post(commandPath(command), input, auth),
      terminal: (command, input) =>
        askServer(server.socket, "POST", commandPath(command), input ?? {}).then((r) =>
          answer(r.status, JSON.stringify(r.json)),
        ),
      grant: (on) => void setGrant(VAULT_ID, "cli", on),
      client: (name, { scope = "read", private: privateToo = false }) => {
        made++;
        const { client, token } = requestClient(VAULT_ID, { name: `${name} ${made}`, scope });
        approveClient(VAULT_ID, client.id);
        if (privateToo) setClientPrivate(VAULT_ID, client.id, true);
        return { token };
      },
      guest: (token, command, input) =>
        post(guestPath(command), input, { authorization: `Bearer ${token}` }),
      mcp: async (token, command, input) => {
        const call = (path: string, body: unknown) =>
          askServer(server.socket, "POST", path, body, 60_000, {
            headers: { authorization: `Bearer ${token}` },
          });
        const out = await answerMcp(
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: command.split(" ").join("_"), arguments: input ?? {} },
          },
          call,
        );
        const text = JSON.stringify(out);
        const failed =
          Boolean((out as { error?: unknown })?.error) ||
          (out as { result?: { isError?: boolean } })?.result?.isError === true;
        return { status: failed ? 400 : 200, json: out, text };
      },
      mcpTools: async (token) => {
        const call = (path: string, body: unknown) =>
          askServer(server.socket, "POST", path, body, 60_000, {
            headers: { authorization: `Bearer ${token}` },
          });
        const out = (await answerMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, call)) as {
          result?: { tools?: { name: string }[] };
        };
        return (out.result?.tools ?? []).map((t) => t.name);
      },
      http: (method, path, headers = {}) =>
        raw(path, {
          method,
          headers: method === "POST" ? { "content-type": "application/json", ...headers } : headers,
          ...(method === "POST" ? { body: "{}" } : {}),
        }).then((r) => answer(r.status, r.body)),
      outside: () =>
        walk(home)
          .filter((p) => statSync(p).isFile() && statSync(p).size < 5_000_000)
          .map((path) => ({
            path: path.slice(home.length + 1),
            text: readFileSync(path, "latin1"),
          })),
      stop,
      close: async () => {
        try {
          await stop();
        } finally {
          restore(stopped);
        }
      },
    };
  } catch (error) {
    let closed = false;
    try {
      await closeAndWait(started);
      closed = true;
    } finally {
      restore(closed);
    }
    throw error;
  }
}
