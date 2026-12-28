// `doctor`: what is wrong with this Pompom, in plain words (release plan, "When something goes
// wrong"). It changes nothing. Plain `doctor` is for you and names what it found; `doctor --public`
// is what a bug report asks for: an allowlist of facts (versions, counts, states, kinds of error),
// never a path, a name, a raw error message, note text or a secret.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { arch, homedir, release, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { dropFolderState } from "../capture/drop-folder.ts";
import { queueRoot } from "../capture/place.ts";
import { pictureReaderFacts } from "../capture/read/picture-reader.ts";
import { featuresAtStart } from "../features.ts";
import { appleGitCanUpdate, Git, gitAdvice } from "../history/git.ts";
import { describe as describeCert, HOST as HTTPS_HOST } from "../https/certs.ts";
import { localNameFix, localNameReport } from "../https/local-name.ts";
import { moveToHttps, NO_KEYRING } from "../https/move.ts";
import { findNotebooks, type NotebooksFound } from "../https/notebooks.ts";
import {
  authorityFile,
  checkKeys,
  keptKey,
  keyNames,
  readHttps,
  recordNoKeyring,
  secretsKeep,
  serverFile,
  storeTrouble,
} from "../https/state.ts";
import { moveOptionsFor } from "../https/terminal.ts";
import { windowsHttpsNotes } from "../https/windows-doctor.ts";
import {
  ADHOC_SAID,
  appPaths,
  buildApp,
  launcherInApp,
  readStamp as readAppStamp,
  readBuildFailure,
} from "../macapp/app.ts";
import {
  APPLICATIONS_CONFLICT,
  applicationsEntryState,
  type EntryOptions,
} from "../macapp/applications-entry.ts";
import { notifierApp } from "../notifier/install.ts";
import { defaultAppStatus, readDefaultApp } from "../opened/default-app.ts";
import { listGrants } from "../opened/grants.ts";
import { browserForProgId, type WindowsChoice, windowsChoice } from "../platform/browsers.ts";
import { damagedDatabases, lastDamagedStart, TELL_US } from "../platform/damaged-database.ts";
import { refreshLinuxDesktop, refreshWindowsHere } from "../platform/desktop-now.ts";
import { dataHome, desktopState } from "../platform/linux-desktop.ts";
import { platform } from "../platform/platform.ts";
import { lookPrivateTree, openFix } from "../platform/private.ts";
import { desktopEnv, refreshManagerEnv } from "../platform/screen-env.ts";
import { pompomVersion } from "../platform/shipped.ts";
import { NotOnThisSystem, type ServiceStatus, systemTitle } from "../platform/types.ts";
import { LAUNCHER, vbscriptHere, windowsRootHere } from "../platform/windows-files.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import { diagnostic } from "../privacy/diagnostic.ts";
import { readGrant } from "../privacy/grants.ts";
import { lookForCache, syncedFolderWarning, vaultSyncedWarning } from "../search/cache.ts";
import { SearchIndex } from "../search/store.ts";
import { KEY_VARIABLE } from "../secrets/secret-service.ts";
import { FIRST_PORT, knownPort, recordedPortTaken, takenWords } from "../service/port.ts";
import { updateReport } from "../update/updater.ts";
import { clashKey, inside, notPortable } from "../vault/paths.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { readSettings } from "../vault/settings.ts";
import { LOCK_WAITING, lockHolder, lockPathFor } from "../write/lock.ts";
import { serverWaits } from "../write/writer.ts";
import { vaultFor } from "./capture-commands.ts";
import { machineDir } from "./config.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";
import { DEFAULT_PORT } from "./serve-command.ts";
import { recordedServer, socketPathFor } from "./server-file.ts";
import { installHere } from "./update-commands.ts";

const CHECKS = [
  "version",
  "update",
  "vault",
  "git",
  "service",
  "server",
  "cache",
  "databases",
  "index",
  "watch",
  "pictures",
  "notifier",
  "dock",
  "opened",
  "drop",
  "secrets",
  "https",
  "localname",
  "names",
] as const;
type CheckId = (typeof CHECKS)[number];
type State = "ok" | "warn" | "fail" | "skip";
type Fact = string | number | boolean;

const check = z.object({
  id: z.enum(CHECKS),
  state: z.enum(["ok", "warn", "fail", "skip"]),
  /** Facts safe for anyone: numbers, yes or no, and short words such as versions and kinds. */
  facts: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  /** What it found, in plain words; may name paths. Left out with --public. */
  said: z.string().optional(),
  /** Files it is about (names other systems cannot take). Left out with --public. */
  names: z.array(z.string()).optional(),
});
type Check = z.infer<typeof check>;

/** Kept separate so a check of Finder's entry needs no vault, service or registry calls. */
export function applicationsEntryWarning(
  paths: ReturnType<typeof appPaths>,
  o: EntryOptions = {},
): string | undefined {
  return applicationsEntryState(paths, o) === "foreign" ? APPLICATIONS_CONFLICT : undefined;
}

const KINDS = [
  "notYet",
  "missing",
  "tooOld",
  "unusable",
  "unknown",
  "error",
  "locked",
  "notSetUp",
] as const;
type Allowed = "number" | "boolean" | "version" | readonly string[];

/**
 * The facts each check may show with --public, and what each may hold: a number, yes or no, a
 * version, or one word from a fixed list. Nothing else is shown, whatever a check put there.
 */
const PUBLIC: Record<CheckId, Record<string, Allowed>> = {
  version: {
    pompom: "version",
    node: "version",
    system: ["darwin", "linux", "win32"],
    processor: ["arm64", "x64", "ia32", "arm"],
    systemRelease: "number",
  },
  update: {
    updates: "boolean",
    damaged: "boolean",
    stuck: "boolean",
    waiting: "boolean",
    canGoBack: "boolean",
    kind: KINDS,
  },
  vault: { synced: "boolean", kind: KINDS },
  git: { version: "version", kind: KINDS },
  service: {
    installed: "boolean",
    running: "boolean",
    holdsPort: "boolean",
    programFound: "boolean",
    pointsHere: "boolean",
    kind: KINDS,
  },
  server: {
    running: "boolean",
    port: "number",
    recorded: "number",
    taken: "boolean",
    waiting: [...LOCK_WAITING],
    kind: KINDS,
  },
  databases: { damaged: "number", lastStart: "boolean", running: "boolean", kind: KINDS },
  cache: {
    open: "number",
    closedIn: "number",
    foreign: "number",
    unreadable: "number",
    exposed: "boolean",
    synced: "boolean",
    kind: KINDS,
  },
  index: { built: "boolean", notes: "number", indexed: "number", kind: KINDS },
  watch: { limit: "number", needed: "number", kind: KINDS },
  pictures: { supported: "boolean", well: "boolean", kind: ["notYet"] },
  dock: {
    running: "boolean",
    copy: ["running", "quit", "stopped", "retiring", "gaveUp", "starting", "off"],
    menuPending: "boolean",
    entry: ["missing", "current", "stale", "foreign"],
    kind: KINDS,
  },
  notifier: {
    installed: "boolean",
    app: "boolean",
    signed: "boolean",
    agentInApp: "boolean",
    kind: KINDS,
  },
  opened: { grants: "number", asked: "boolean", pompomDefault: "boolean", kind: KINDS },
  drop: {
    state: ["off", "ready", "gone", "changed", "another", "unreadable"],
    kind: KINDS,
  },
  secrets: { reachable: "boolean", keyFromEnvironment: "boolean", kind: KINDS },
  https: {
    state: ["plain", "keyed", "trusted", "moved", "blocked", "unknown"],
    trusted: "boolean",
    key: "boolean",
    keysMatch: "boolean",
    daysLeft: "number",
    authorityDaysLeft: "number",
    oldLeft: "number",
    storesMissing: "number",
    kind: KINDS,
  },
  localname: {
    result: ["works", "missing", "elsewhere", "unreadable"],
    declined: "boolean",
    kind: KINDS,
  },
  names: { checked: "number", problems: "number", kind: KINDS },
};

/** The facts of one check that may be shown with --public. */
export function publicFacts(id: CheckId, facts: Record<string, Fact>): Record<string, Fact> {
  const out: Record<string, Fact> = {};
  for (const [k, v] of Object.entries(facts)) {
    const allowed = Object.hasOwn(PUBLIC[id], k) ? PUBLIC[id][k] : undefined;
    const ok =
      allowed === "number"
        ? typeof v === "number" && Number.isFinite(v)
        : allowed === "boolean"
          ? typeof v === "boolean"
          : allowed === "version"
            ? typeof v === "string" && /^\d{1,4}(\.\d{1,6}){0,3}$/.test(v)
            : Array.isArray(allowed) && typeof v === "string" && allowed.includes(v);
    if (ok) out[k] = v;
  }
  return out;
}

/** A Windows path is about 30 characters before the vault's own (`C:\Users\name\Notes\`). */
const TOO_LONG = 230;

/**
 * Every check, changing nothing: the cache is found, never made or claimed; git runs in a folder
 * of its own that is removed; the index is read as it stands, never brought up to date. A check
 * that fails to run is reported as such, and the others still run.
 */
async function run(ctx: Context): Promise<Check[]> {
  const out: Check[] = [];
  const add = (id: CheckId, state: State, facts: Record<string, Fact>, said?: string) =>
    out.push({ id, state, facts, ...(said ? { said } : {}) });
  const step = async (id: CheckId, fn: () => Promise<void> | void) => {
    try {
      await fn();
    } catch (error) {
      add(id, "fail", { kind: "error" }, `This check could not run (${diagnostic(error)}).`);
    }
  };
  const p = platform();
  const vault = ctx.vault();
  // A cache Pompom now refuses (in or around the vault) is said by the cache check, and only looked
  // at, never opened: doctor still runs, so the user learns why (Codex, round 1).
  const { cache, refused } = lookForCache(vault.root, ctx.options);

  await step("version", () => {
    const facts = {
      pompom: pompomVersion(),
      node: process.versions.node,
      system: p.system,
      processor: arch(),
      systemRelease: Number(release().split(".")[0]),
    };
    add(
      "version",
      "ok",
      facts,
      `Pompom ${facts.pompom} with Node ${facts.node}, on ${systemTitle(p.system)} (${facts.processor}).`,
    );
  });

  await step("update", () => {
    const install = installHere();
    if (!install) {
      add(
        "update",
        "skip",
        { kind: "notSetUp" },
        "This Pompom was not installed by Pompom's install line: the way it was installed updates it.",
      );
      return;
    }
    const r = updateReport(install);
    add("update", r.state, r.facts, r.said);
  });
  // The vault on this computer's own disk, not in a folder a sync service keeps.
  await step("vault", () => {
    const synced = vaultSyncedWarning(vault.root);
    add(
      "vault",
      synced ? "warn" : "ok",
      { synced: !!synced },
      synced ?? `The vault is at ${vault.root}.`,
    );
  });

  // git, as history runs it: the system's own, never one from a variable.
  await step("git", async () => {
    try {
      p.git.program();
    } catch (error) {
      add(
        "git",
        "fail",
        { kind: error instanceof NotOnThisSystem ? "notYet" : "missing" },
        (error as Error).message,
      );
      return;
    }
    const scratch = mkdtempSync(join(tmpdir(), "pompom-doctor-"));
    try {
      const v = await new Git(vault.root, scratch).version();
      if (v.ok)
        add(
          "git",
          "ok",
          { version: /^\d+(\.\d+)*/.exec(v.version)?.[0] ?? "unknown" },
          `git ${v.version}.`,
        );
      else {
        const tooOld = /too old/.test(v.reason);
        // A Mac whose macOS cannot have a newer Apple git (before 15.6): nothing to fix here
        // today, so a warning rather than a failure doctor could never clear.
        const stuck = tooOld && p.system === "darwin" && !appleGitCanUpdate();
        add(
          "git",
          stuck ? "warn" : "fail",
          { kind: tooOld ? "tooOld" : "unusable" },
          `${v.reason} History needs git 2.41 or later. ${gitAdvice(tooOld, { install: p.git.install ?? undefined })}`.trimEnd(),
        );
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  // Starting at login.
  await step("service", async () => {
    let s: ServiceStatus;
    try {
      s = await p.service.status({ vault: vault.root, ...(ctx.options.service ?? {}) });
    } catch (error) {
      if (!(error instanceof NotOnThisSystem)) throw error;
      add("service", "skip", { kind: "notYet" }, error.message);
      return;
    }
    if (!s.installed) {
      add(
        "service",
        "warn",
        { installed: false },
        "Pompom does not start at login. pompom start sets it up.",
      );
      return;
    }
    const problems = [
      s.programFound === false
        ? "the program it starts is gone; pompom start sets it up again"
        : "",
      s.holdsPort === false ? "the port is not held for you; pompom start holds it" : "",
      s.pointsHere === false
        ? "Windows' sign-in setting for it starts something else; pompom start sets it up again"
        : "",
      s.running ? "" : `it is not running now; its log, ${s.log}, says why`,
    ].filter(Boolean);
    add(
      "service",
      s.programFound === false || s.pointsHere === false ? "fail" : problems.length ? "warn" : "ok",
      {
        installed: true,
        running: s.running,
        ...(s.holdsPort !== undefined ? { holdsPort: s.holdsPort } : {}),
        ...(s.programFound !== undefined ? { programFound: s.programFound } : {}),
        ...(s.pointsHere !== undefined ? { pointsHere: s.pointsHere } : {}),
      },
      `Pompom starts at login${s.running ? ` and is running (process ${s.pid})` : ""}${s.holdsPort ? ", with its port held for you" : ""}.${s.pointsHere ? ` At sign-in Windows starts ${s.definition}.` : ""}${problems.length ? ` But ${problems.join("; ")}.` : ""}`,
    );
  });

  // The server for this vault, and the port Pompom uses for this person (service/port.ts).
  await step("server", async () => {
    const server = recordedServer(cache);
    const recorded = knownPort();
    // Running but not serving yet: the server holds the vault while it waits to start (the
    // secrets store, its HTTPS key, a move in a terminal). Said with what to do, as a terminal's
    // refused write says it (D's upgrade pass, finding 2).
    const holder = server ? undefined : lockHolder(vault.root);
    const waits = holder && serverWaits(holder);
    if (holder && waits) {
      add(
        "server",
        "warn",
        { running: false, waiting: holder.waiting ?? "", pid: holder.pid },
        `The Pompom server (process ${holder.pid}) is running but waits to start: ${waits}`,
      );
      return;
    }
    // With no server, a recorded port someone else holds (never this vault's own service).
    const taken =
      !server &&
      (await recordedPortTaken(vault.root, ctx.options.service ?? {}, ctx.options.ports)) !== null;
    add(
      "server",
      server ? "ok" : "warn",
      {
        running: !!server,
        port: server?.port ?? recorded ?? DEFAULT_PORT,
        ...(recorded !== null ? { recorded } : {}),
        ...(taken ? { taken } : {}),
      },
      server
        ? `Pompom is serving this vault at ${server.url ?? `http://127.0.0.1:${server.port}`} (process ${server.pid}).`
        : taken && recorded !== null
          ? `No Pompom server is running for this vault. ${takenWords(recorded)}`
          : `No Pompom server is running for this vault.${recorded !== null && recorded !== DEFAULT_PORT ? ` Pompom uses port ${recorded} for you.` : ""}`,
    );
  });

  // Pompom's own files outside the vault: yours alone, never in a synced folder.
  await step("cache", () => {
    if (refused) {
      add("cache", "fail", { kind: "unusable" }, refused);
      return;
    }
    const machine = machineDir();
    const roots = inside(machine, cache) ? [machine] : [machine, cache];
    const looks = roots.filter((r) => existsSync(r)).map((r) => lookPrivateTree(r));
    const open = looks.flatMap((l) => l.open);
    const closedIn = looks.flatMap((l) => l.closedIn);
    const foreign = looks.flatMap((l) => l.foreign);
    const unreadable = looks.flatMap((l) => l.unreadable);
    const exposed = looks.find((l) => l.exposed)?.exposed ?? null;
    const synced = syncedFolderWarning(cache);
    add(
      "cache",
      foreign.length > 0 || exposed !== null
        ? "fail"
        : open.length || unreadable.length || synced
          ? "warn"
          : "ok",
      {
        open: open.length,
        closedIn: closedIn.length,
        foreign: foreign.length,
        unreadable: unreadable.length,
        exposed: exposed !== null,
        synced: !!synced,
      },
      [
        `Pompom keeps its files for this computer in ${machine}, and this vault's cache in ${cache}.`,
        open.length
          ? `${open.length} of them can be read by other users; the next start of the server closes them${open.length <= 5 ? `: ${open.join(", ")}` : ""}.`
          : "",
        // Open by their own modes, but no one else can reach them: said, not warned of.
        closedIn.length
          ? `${closedIn.length} ${closedIn.length === 1 ? "is" : "are"} marked open to others but ${closedIn.length === 1 ? "sits" : "sit"} in folders only you can open, so no one else can read ${closedIn.length === 1 ? "it" : "them"}; the next start of the server tightens ${closedIn.length === 1 ? "it" : "them"} too.`
          : "",
        foreign.length
          ? `${foreign.length} are links or belong to another user, and Pompom will not use them: ${foreign.slice(0, 5).join(", ")}.`
          : "",
        exposed
          ? `${exposed} can be changed by other users, so Pompom will not start, or keep anything under it, until it is closed: ${openFix(exposed)}.`
          : "",
        unreadable.length ? `${unreadable.length} could not be looked into.` : "",
        synced ?? "",
      ]
        .filter(Boolean)
        .join(" "),
    );
  });

  // Pompom's own databases that stop its start when damaged (the db probe, 21 December 2026):
  // what the last start stopped on, and files whose first bytes are no database's. None is opened
  // as a database, and no step by hand is given (docs/records-damaged-plan.md).
  await step("databases", () => {
    if (refused) {
      add("databases", "skip", { kind: "unusable" }, "Not looked at: see the cache check.");
      return;
    }
    // Only when no server runs: a running server opened them. Nothing here opens a database; it
    // says what the last start met, and which files are not databases at all (Codex review).
    const running =
      ctx.options.index !== undefined || out.find((c) => c.id === "server")?.facts.running === true;
    if (running) {
      add(
        "databases",
        "skip",
        { running: true },
        "Pompom is running, so its databases opened. This check is for when Pompom will not start.",
      );
      return;
    }
    const last = lastDamagedStart(cache);
    const found = damagedDatabases(cache, machineDir(), lockPathFor(vault.root));
    if (!last && !found.length) {
      add("databases", "ok", { damaged: 0, lastStart: false }, "Pompom's databases look whole.");
      return;
    }
    add(
      "databases",
      "fail",
      { damaged: found.length, lastStart: !!last },
      [
        last
          ? `The last start, at ${new Date(last.at).toISOString()}, stopped: ${last.name} ${last.place === "lock" ? "in Pompom's folder for this computer" : "in this notebook's cache"} may be damaged. The file is Pompom's own; your notes are kept as their own files in your notebook folder. If you have changed a setting since, try pompom start once more.`
          : "",
        found.some((d) => !d.unreadable)
          ? `Not a database: ${found
              .filter((d) => !d.unreadable)
              .map((d) => d.file)
              .join(", ")}.`
          : "",
        found.some((d) => d.unreadable)
          ? `Could not be read to check: ${found
              .filter((d) => d.unreadable)
              .map((d) => d.file)
              .join(", ")}.`
          : "",
        TELL_US,
      ]
        .filter(Boolean)
        .join(" "),
    );
  });

  // The index, as it stands: the server's own when doctor runs there, else opened to look only.
  const files = vault.files();
  let index: SearchIndex | undefined = ctx.options.index;
  let opened: SearchIndex | undefined;
  await step("index", () => {
    const notes = files.filter((f) => /\.md$/i.test(f.path)).length;
    if (!index && refused) {
      add(
        "index",
        "skip",
        { notes, kind: "unusable" },
        "The index is not looked at: see the cache check.",
      );
      return;
    }
    if (!index && !existsSync(join(cache, "index.db"))) {
      add(
        "index",
        "warn",
        { built: false, notes },
        "The index is not built yet: pompom index builds it.",
      );
      return;
    }
    if (!index) index = opened = new SearchIndex(vault, cache, { lookOnly: true });
    const indexed = index.noteCount();
    add(
      "index",
      indexed === notes ? "ok" : "warn",
      { built: true, notes, indexed },
      indexed === notes
        ? `The index holds all ${notes} notes.`
        : `The index holds ${indexed} notes and the vault has ${notes}; the server catches up as it runs, or pompom index does it now.`,
    );
  });

  // Watching the vault for changes, where the system limits it (inotify on Linux): the watches it
  // takes against the most this user may have, which other programs share.
  await step("watch", () => {
    const limit = p.watchLimit();
    if (limit === null) {
      add("watch", "skip", {});
      return;
    }
    let folders = 0;
    const walk = (dir: string) => {
      folders++;
      for (const e of readdirSync(dir, { withFileTypes: true }))
        if (e.isDirectory() && !e.name.startsWith(".")) walk(join(dir, e.name));
    };
    walk(vault.root);
    const needed = p.watchEachFolder ? folders : folders + files.length;
    const state = needed > limit ? "fail" : needed > limit * 0.5 ? "warn" : "ok";
    add(
      "watch",
      state,
      { limit, needed },
      `Seeing changes made outside Pompom takes ${needed} of the ${limit} file watches ${systemTitle(p.system)} allows you (one for each folder), shared with other programs.${
        state === "ok"
          ? ""
          : ` ${state === "fail" ? "Changes made outside Pompom are not seen." : "Other programs that watch files may run out."} To allow more: echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-pompom.conf && sudo sysctl --system`
      }`,
    );
  });

  // Whether this computer reads the words in pictures, and whether its reader answers now. Said on
  // every system (docs/picture-reader-plan.md, step 5); yes or no only with --public.
  await step("pictures", async () => {
    let id: string;
    try {
      id = vaultFor(ctx);
    } catch {
      add("pictures", "skip", { kind: "notYet" });
      return;
    }
    const r = await pictureReaderFacts(queueRoot(id), { check: true });
    const facts = { supported: r.supported, ...(r.well === null ? {} : { well: r.well }) };
    if (!r.reader) add("pictures", "skip", { kind: "notYet" }, r.why ?? undefined);
    else if (r.supported && r.well !== false)
      add("pictures", "ok", facts, "Pompom reads the words in pictures here.");
    else
      add(
        "pictures",
        "warn",
        facts,
        r.supported
          ? `Pompom reads the words in pictures here, but ${r.why ?? "its reader did not answer"}. Private pictures hold questions for Claude until it is well.`
          : `Pompom does not read the words in pictures here: ${r.why ?? "no reader"}.`,
      );
  });

  // The Pompom app on a Mac (Open, the service, the notifier): built, signed with this Mac's own
  // identity (or ad hoc, when it could not be made), and the login service starting Pompom from
  // inside it. Yes or no only with --public: never the certificate, a path or a bundle's contents.
  await step("notifier", async () => {
    if (p.system !== "darwin") {
      add("notifier", "skip", { kind: "notYet" });
      return;
    }
    const paths = appPaths();
    const entryWarning = applicationsEntryWarning(paths);
    const installed = existsSync(notifierApp());
    const app = existsSync(paths.open);
    const stamp = readAppStamp(paths);
    const lastFailure = readBuildFailure(paths);
    const signed = app && stamp !== undefined && stamp.signedWith !== "adhoc";
    // What the login service starts, as its definition names it (none installed: nothing to say).
    let program: string | null = null;
    try {
      program =
        (await p.service.definedProgram?.({ vault: vault.root, ...(ctx.options.service ?? {}) })) ??
        null;
    } catch {
      program = null;
    }
    const inApp = launcherInApp(program, paths);
    const agentInApp = inApp === "named";
    // Said only when a login service is installed, so a report never reads its absence as a fault.
    const facts: Record<string, Fact> = {
      installed,
      app,
      signed,
      ...(program === null ? {} : { agentInApp }),
    };
    if (!app) {
      add(
        "notifier",
        "warn",
        facts,
        [
          installed
            ? "The Pompom app is not built yet, so opening files from Finder is not set up: pompom doctor --fix."
            : "Pompom's notifier is not installed: pompom notifier install.",
          // The last build's own error, so the cause is named (bug 3, 25 November 2026).
          lastFailure
            ? `The last try to build it did not work (${lastFailure.message}).`
            : undefined,
          entryWarning,
        ]
          .filter(Boolean)
          .join("\n"),
      );
      return;
    }
    add(
      "notifier",
      signed && !entryWarning ? "ok" : "warn",
      facts,
      [
        "The Pompom app is built, with the notifier inside it.",
        signed
          ? "It is signed with Pompom's own certificate on this Mac, so macOS keeps its permissions across updates."
          : ADHOC_SAID,
        // Signed ad hoc while a certificate is recorded (it did not answer at the build): the
        // server refuses that requirement, so Finder's files count as the terminal's until rebuilt.
        !signed && existsSync(join(paths.signing, "signing.json"))
          ? "Until it is rebuilt with the certificate, files opened from Finder are treated as opened from the terminal: pompom doctor --fix."
          : "",
        program === null || agentInApp
          ? ""
          : inApp === "linked"
            ? "Login Items shows Pompom's login service as pompom-launcher until it is installed again: pompom start."
            : "The login service does not start Pompom from inside the app yet: pompom start.",
      ]
        .filter(Boolean)
        .join(" ") + (entryWarning ? `\n${entryWarning}` : ""),
    );
  });

  // The Dock app (dock-steps4-6-plan 6.3), on a Mac with its piece on: its window copy as the running
  // server sees it, and Pompom's entry in ~/Applications. One word each with --public.
  await step("dock", () => {
    if (p.system !== "darwin") return;
    if ((ctx.options.features ?? featuresAtStart())["dock-app"] !== true) return;
    const entry = (ctx.options.dockEntry ?? (() => applicationsEntryState(appPaths())))();
    const entrySaid: Record<typeof entry, string> = {
      current: "",
      missing:
        "Pompom is not in your Applications folder, so Spotlight and Launchpad cannot find it: pompom doctor --fix puts it back.",
      stale: "Pompom's entry in your Applications folder is out of date: pompom doctor --fix.",
      // Said once, by the notifier's check.
      foreign: "",
    };
    const app = ctx.options.dockApp?.();
    // Run in the terminal's own process (`--fix`) while a server runs: the copy is the server's.
    if (!app && recordedServer(cache)) {
      add(
        "dock",
        "skip",
        { running: true, entry },
        ["Run pompom doctor without --fix to see Pompom's Dock app.", entrySaid[entry]]
          .filter(Boolean)
          .join(" "),
      );
      return;
    }
    if (!app) {
      add(
        "dock",
        "warn",
        { running: false, entry },
        ["Pompom is not running, so its Dock app is not either: pompom start.", entrySaid[entry]]
          .filter(Boolean)
          .join(" "),
      );
      return;
    }
    const said: Record<typeof app.copy, string> = {
      running: "Pompom's Dock app is running.",
      starting: "Pompom's Dock app is starting.",
      quit: "You quit Pompom's Dock app: it stays closed until you next log in or open Pompom (pompom in Terminal, or Pompom in the Dock or Spotlight).",
      stopped:
        "Pompom's Dock app was quit by pompom stop or the uninstall; it starts again when Pompom next starts.",
      retiring:
        "Pompom was updated: the Dock app's old window stays until you close it, then the new one starts.",
      gaveUp:
        "Pompom stopped starting its Dock app: it kept ending as it started, or was not Pompom's own. Restart Pompom to try again: pompom stop, then pompom start. If it happens again, pompom doctor --fix builds the app afresh.",
      // Off in 0.1 (26 November 2026): the Mac is a web app, as on Linux and Windows.
      off: "On this Mac, Pompom uses a browser tab, or its own window once installed as an app from Chrome or Edge.",
    };
    const words = [
      said[app.copy],
      app.menuPending
        ? "A privacy change to its Dock menu is still waiting for the app to take it."
        : "",
      entrySaid[entry],
    ].filter(Boolean);
    add(
      "dock",
      app.copy === "gaveUp" || app.menuPending || entry !== "current"
        ? "warn"
        : app.copy === "off"
          ? "skip"
          : "ok",
      { running: true, copy: app.copy, menuPending: app.menuPending, entry },
      words.join(" "),
    );
  });

  // Files opened from outside the vault (Any Markdown file): how many, and on a Mac whether Pompom
  // opens Markdown files from Finder. Counts and yes or no only: never a path, an app's name or what
  // default-app.json holds.
  await step("opened", async () => {
    if ((ctx.options.features ?? featuresAtStart())["opened-files"] !== true) {
      add("opened", "skip", { kind: "notSetUp" }, "Opening files from outside the vault is off.");
      return;
    }
    const id = readSettings(vault).settings.id;
    const grants = id ? listGrants(id).length : 0;
    const facts: Record<string, Fact> = { grants };
    const words = [
      grants === 1
        ? "One file or folder is opened from outside the vault."
        : `${grants} files and folders are opened from outside the vault.`,
    ];
    if (p.system === "darwin") {
      const apps = ctx.options.defaultApps;
      if (!apps) facts.kind = "notYet";
      else {
        const md = (await defaultAppStatus(apps)).find((t) => t.ext === "md");
        facts.pompomDefault = md?.pompom === true;
        words.push(
          facts.pompomDefault
            ? "Pompom opens Markdown files from Finder."
            : "Another app opens Markdown files from Finder.",
        );
      }
    }
    if (p.system === "linux") {
      // Pompom's desktop entry: there and naming the installed command, so Open With reaches it.
      const command = join(machineDir(), "current", "bin", "pompom");
      if (process.env.INVOCATION_ID) await refreshManagerEnv();
      const entry = existsSync(command)
        ? desktopState(dataHome(homedir(), desktopEnv()), command)
        : "no install";
      facts.desktopEntry = entry;
      const apps = ctx.options.defaultApps;
      if (apps) {
        const md = (await defaultAppStatus(apps)).find((t) => t.ext === "md");
        facts.pompomDefault = md?.pompom === true;
        words.push(
          facts.pompomDefault
            ? "Pompom opens Markdown files from the file manager."
            : "Another app opens Markdown files from the file manager.",
        );
      }
      if (entry === "missing" || entry === "older") {
        words.push(
          entry === "missing"
            ? "Pompom is not in this desktop's applications. Run pompom doctor --fix."
            : "Pompom's entry in this desktop's applications names an older command. Run pompom doctor --fix.",
        );
        add("opened", "warn", facts, words.join(" "));
        return;
      }
      if (entry === "hand-made")
        words.push(
          "An entry for Pompom made by hand is in this desktop's applications, left as it is.",
        );
    }
    if (p.system === "win32") {
      // The launcher a double-click runs, and VBScript, which Windows may remove (part 4).
      const root = windowsRootHere();
      facts.vbscript = vbscriptHere();
      facts.launcher = root ? existsSync(join(root, LAUNCHER)) : "no install";
      const apps = ctx.options.defaultApps;
      if (apps) {
        const md = (await defaultAppStatus(apps)).find((t) => t.ext === "md");
        facts.pompomDefault = md?.pompom === true;
        words.push(
          facts.pompomDefault
            ? "Pompom opens Markdown files from File Explorer."
            : "Another app opens Markdown files from File Explorer.",
        );
      }
      if ((!facts.vbscript && facts.launcher !== "no install") || facts.launcher === false) {
        words.push(
          !facts.vbscript
            ? "VBScript is not on this Windows, so opening a Markdown file from File Explorer does nothing. Add it back in Settings, under Optional features."
            : "Pompom's launcher for Markdown files is missing. Run pompom doctor --fix.",
        );
        add("opened", "warn", facts, words.join(" "));
        return;
      }
    }
    add("opened", "ok", facts, words.join(" "));
  });

  await step("drop", () => {
    // The phone's drop folder (docs/drop-folder-plan.md, section 4): chosen, there, and readable
    // by this process. Its path is never said: doctor's words may be shared.
    // Off (after 0.1, the "drop-folder" piece): no line at all, so nothing of it shows.
    const pieces = ctx.options.features ?? featuresAtStart();
    if (pieces["drop-folder"] !== true) return;
    if (pieces.capture !== true) {
      add("drop", "skip", { kind: "notSetUp" }, "Captures are off.");
      return;
    }
    const vaultId = readSettings(vault).settings.id;
    const s = dropFolderState(undefined, vaultId);
    const said: Record<typeof s.state, string> = {
      off: "No folder is set for your phone's captures.",
      ready: "Your phone's folder is there and Pompom can read it.",
      gone: "Your phone's folder is gone: choose it again in Settings, Capture.",
      changed: "Your phone's folder changed: choose it again in Settings, Capture.",
      another: "Another computer's Pompom uses your phone's folder, so this one takes nothing.",
      unreadable: "Pompom cannot read your phone's folder.",
    };
    add(
      "drop",
      s.state === "off" ? "skip" : s.state === "ready" ? "ok" : "warn",
      { state: s.state },
      s.state === "unreadable" ? s.message : said[s.state],
    );
  });
  // The secrets store answers; nothing is read but a name that is never used.
  await step("secrets", async () => {
    try {
      const store = ctx.keychain();
      const state = store.state ? await store.state() : null;
      if (state && !(state.running && state.canKeep)) {
        // Linux with no keyring, one not set up, or one locked (D16): said plainly, with what to do.
        // The model key given for one run belongs to the process that was given it: the server's
        // when doctor runs there, else this command's own.
        const inServer = ctx.options.index !== undefined;
        const key = state.providerKeyFromEnvironment
          ? inServer
            ? `The server has a model key from ${KEY_VARIABLE}, for as long as it runs.`
            : `This command was given a model key in ${KEY_VARIABLE}, for itself only; a running server has one only if it was started with one.`
          : `A model key can be given for one run by starting the server with it in ${KEY_VARIABLE}; Pompom started at login has none.`;
        const kind = !state.running ? "missing" : state.locked ? "locked" : "notSetUp";
        add(
          "secrets",
          "warn",
          { reachable: state.running, kind, keyFromEnvironment: state.providerKeyFromEnvironment },
          [
            kind === "missing"
              ? "No keyring is running on this computer, so Pompom keeps no secrets."
              : kind === "locked"
                ? "The keyring is locked, so Pompom cannot read or keep secrets until it is unlocked (log in at the desktop, or open its Passwords and Keys app). Pompom's login service never asks to unlock it."
                : "A keyring answers but has none set up to keep things in, so Pompom keeps no secrets. Its Passwords and Keys app can make one.",
            key,
            kind === "missing"
              ? "Most desktops start a keyring (GNOME Keyring, KWallet) when you log in."
              : "",
          ]
            .filter(Boolean)
            .join(" "),
        );
        return;
      }
      await store.get("doctor-check");
      add(
        "secrets",
        "ok",
        { reachable: true },
        `The system's secrets store (${p.secretsName}) answers.`,
      );
    } catch (error) {
      add(
        "secrets",
        "fail",
        { reachable: false, kind: error instanceof NotOnThisSystem ? "notYet" : "error" },
        `The system's secrets store did not answer (${diagnostic(error)}).`,
      );
    }
  });

  // HTTPS per user (docs/https-plan.md): how far this user has come, and whether the system
  // trusts Pompom's certificate, its key is kept, and no old authority is left trusted.
  await step("https", async () => {
    const o = ctx.options.https ?? {};
    const trust = o.trust ?? p.trust;
    const host = o.host ?? HTTPS_HOST;
    const machine = machineDir();
    const now = await readHttps(machine, ctx.keychain());
    // Windows' own lines (docs/windows-https-plan.md, section 9), added to what every system says.
    const windows =
      p.system === "win32" && now.state !== "unknown"
        ? windowsHttpsNotes({
            state: now.state,
            ...(now.file ? { file: now.file } : {}),
            // A list that cannot be read (PowerShell failing, or refused under the test runner on
            // Windows CI) is unknown, never the whole check's failure.
            inStore: (await trust.pompomAuthorities?.(o.trustOptions).catch(() => null)) ?? null,
            // Never the test computer's own registry under the test runner.
            firefoxDefault:
              !process.env.VITEST &&
              browserForProgId((await windowsChoice().catch((): WindowsChoice => ({}))).https) ===
                "firefox",
            ...(now.state === "moved" || now.state === "blocked"
              ? {}
              : await (async () => {
                  const mine = socketPathFor(vault.root);
                  const r = await findNotebooks({ run: dirname(mine), mine }).catch(
                    (): NotebooksFound => ({ found: [] }),
                  );
                  return "refused" in r ? { moveStopped: r.refused } : {};
                })()),
          })
        : { problems: [], hints: [] };
    const butWindows = windows.problems.length ? ` But ${windows.problems.join("; ")}.` : "";
    const windowsHints = windows.hints.map((h) => ` ${h}`).join("");
    // Linux with no desktop is left out of 0.1. Asked only while nothing has moved: the server's
    // login service may not see the desktop's DISPLAY, and a moved install is checked as it is.
    if (p.system === "linux" && now.state === "plain" && !p.hasDesktop(process.env)) {
      add(
        "https",
        "skip",
        { kind: "notYet" },
        "HTTPS on a Linux computer with no desktop is not part of this version.",
      );
      return;
    }
    const NEVER_PAST =
      "If you ever see a certificate warning at Pompom's address, do not go past it.";
    if (now.noStore) {
      add(
        "https",
        "skip",
        { kind: "notYet" },
        "HTTPS for Pompom waits for a secrets store on this system; until then Pompom serves plain HTTP, as before.",
      );
      return;
    }
    if (now.state === "plain") {
      // Linux with no keyring, or a locked one (D16): the key has nowhere to live yet.
      let keeps: "yes" | "none" | "locked" = "yes";
      try {
        keeps = await secretsKeep(ctx.keychain());
      } catch {
        // Said by the secrets step.
      }
      if (keeps !== "yes") {
        add(
          "https",
          "warn",
          { state: "plain", kind: keeps === "none" ? "missing" : "locked" },
          keeps === "none"
            ? NO_KEYRING
            : "Pompom serves plain HTTP, and cannot move to HTTPS until the keyring is unlocked: its HTTPS key is kept there. Unlock it, then run pompom open.",
        );
        return;
      }
    }
    if (now.state === "unknown" && now.unavailable === "none") {
      add(
        "https",
        "warn",
        { state: "unknown", kind: "missing" },
        "No keyring runs here, so Pompom cannot look for its HTTPS key, and waits before serving in case it moved to HTTPS before. If it never did on this computer, pompom doctor --fix records that, and Pompom serves plain HTTP, as before.",
      );
      return;
    }
    if (now.state === "unknown" && now.unavailable === "traces") {
      add(
        "https",
        "warn",
        { state: "unknown", kind: "missing" },
        "Pompom's HTTPS certificates are in its folder but its key is not in the secrets store, so it may have moved to HTTPS before, and it waits before serving. pompom doctor --fix makes a new key and moves it to HTTPS.",
      );
      return;
    }
    if (now.state === "unknown") {
      add(
        "https",
        "warn",
        { state: "unknown" },
        `The system's secrets store (${p.secretsName}) did not answer, so Pompom cannot tell whether it has moved to HTTPS, and waits for it before serving. Unlock it if the system asks, then run pompom doctor again.`,
      );
      return;
    }
    if (now.state === "plain") {
      add(
        "https",
        "warn",
        { state: "plain" },
        `Pompom serves plain HTTP, which another account on this computer could pose as. pompom open (or pompom doctor --fix) at the terminal moves it to HTTPS${p.system === "darwin" ? "; macOS asks for your password once" : p.system === "win32" ? "; Windows asks you to confirm once" : ""}.${butWindows}`,
      );
      return;
    }
    if (now.state === "blocked") {
      // Windows refused, by its settings, before anything moved: plain HTTP, its keys removed.
      add(
        "https",
        "warn",
        { state: "blocked" },
        `This computer's settings do not let Pompom's address be made safe${now.file?.blockedWhy ? ` (${now.file.blockedWhy})` : ""}, so Pompom stays on plain HTTP. Once they change (ask whoever looks after this computer), pompom doctor --fix tries again.${butWindows}`,
      );
      return;
    }
    const file = now.file;
    const current = file?.authorities.find((a) => a.current);
    const names = keyNames(machine);
    let key = false;
    // The store could not be asked (a locked keyring, or none running): never said as a lost key,
    // which doctor --fix would replace (Fedora, 19 December 2026).
    let unread: ReturnType<typeof storeTrouble> | undefined;
    try {
      key =
        (await keptKey(ctx.keychain(), names.authority)) !== null &&
        (await keptKey(ctx.keychain(), names.server)) !== null;
    } catch (error) {
      unread = storeTrouble(error);
    }
    // The keys and files belong together and to what is listed: a crash part way through making
    // them, or a renewal stopped in between, leaves them out of step.
    let mismatch: string | undefined;
    if (key && file)
      try {
        const wrong = await checkKeys(machine, file, ctx.keychain());
        mismatch = wrong.authority ?? wrong.server;
      } catch (error) {
        // The secrets store stopped answering meanwhile: said by the key's own line.
        unread = storeTrouble(error);
      }
    const day = 86_400_000;
    let daysLeft: number | undefined;
    let trusted: boolean | undefined;
    try {
      const cert = readFileSync(serverFile(machine), "utf8");
      daysLeft = Math.floor(((await describeCert(cert)).notAfter - Date.now()) / day);
      if (current)
        trusted = await trust.trusts(
          {
            file: serverFile(machine),
            host: file?.host ?? host,
            authority: { file: authorityFile(machine), fingerprint: current.fingerprint },
          },
          o.trustOptions,
        );
    } catch {
      // No certificate to read, or the trust could not be asked: said below.
    }
    const authorityDaysLeft = current
      ? Math.floor((current.notAfter - Date.now()) / day)
      : undefined;
    const old = (file?.authorities ?? []).filter(
      (a) => !a.current && (a.stores.length || a.maybe?.length),
    );
    const missing = current
      ? trust.stores(o.trustOptions).filter((s) => !current.stores.includes(s))
      : [];
    const problems = [
      now.why ? `${now.why}; pompom doctor --fix sets it up again` : "",
      unread
        ? `its key cannot be read now (${unread.why})${now.state === "moved" ? ", so a Pompom that is starting waits for it, and tries again each minute" : `; once it can, ${now.state === "keyed" ? "pompom doctor --fix" : "pompom open"} finishes the move`}`
        : key
          ? ""
          : "its key is not in the system's secrets store; pompom doctor --fix makes a new one",
      daysLeft === undefined
        ? "its certificate cannot be read; pompom doctor --fix makes a new one"
        : "",
      mismatch ? `${mismatch}; pompom doctor --fix makes them again` : "",
      daysLeft !== undefined && daysLeft < 0
        ? "its certificate has ended; the server renews it when it starts"
        : "",
      // Keys made but not trusted is what `keyed` says already, and a plain server warns no browser
      // (the Windows 11 test machine: three clauses saying it twice).
      trusted === false && now.state !== "keyed"
        ? "this computer does not trust its certificate, so browsers warn; pompom doctor --fix trusts it"
        : "",
      authorityDaysLeft !== undefined && authorityDaysLeft < 365
        ? `its authority ends in ${authorityDaysLeft} days; pompom open at the terminal makes a new one`
        : "",
      ...old.map(
        (a) =>
          `an old Pompom certificate is still trusted in ${[...new Set([...a.stores, ...(a.maybe ?? [])])].join(", ")}; pompom doctor --fix takes it out`,
      ),
      missing.length
        ? `${missing.length === 1 ? "a browser's certificate store does" : `${missing.length} browsers' certificate stores do`} not trust it yet (${missing.join(", ")}); pompom doctor --fix adds it`
        : "",
      ...windows.problems,
    ].filter(Boolean);
    // What doctor --fix would put right needs the key first.
    if (unread && problems.some((p) => p.includes("; pompom doctor --fix")))
      problems.push("pompom doctor --fix can do that only once the key can be read");
    const words = {
      keyed: `Pompom's HTTPS keys are made but not trusted yet, so it serves plain HTTP${unread ? "" : "; pompom doctor --fix finishes"}.`,
      trusted: `Pompom's certificate is trusted but Pompom still serves plain HTTP${unread ? "" : "; pompom open finishes the move"}.`,
      moved: `Pompom serves HTTPS at https://${file?.host ?? host}:${recordedServer(cache)?.port ?? knownPort(machine) ?? FIRST_PORT}.`,
    } as const;
    add(
      "https",
      now.state !== "moved"
        ? "warn"
        : (!key && !unread) || daysLeft === undefined || trusted === false || now.why || mismatch
          ? "fail"
          : problems.length
            ? "warn"
            : "ok",
      {
        state: now.state,
        ...(unread ? { kind: unread.kind } : { key }),
        ...(key && file && !unread ? { keysMatch: !mismatch } : {}),
        ...(trusted !== undefined ? { trusted } : {}),
        ...(daysLeft !== undefined ? { daysLeft } : {}),
        ...(authorityDaysLeft !== undefined ? { authorityDaysLeft } : {}),
        oldLeft: old.length,
        storesMissing: missing.length,
      },
      `${words[now.state]}${problems.length ? ` But ${problems.join("; ")}.` : ""}${windowsHints} ${NEVER_PAST}`,
    );
  });

  await step("localname", async () => {
    const r = await localNameReport(ctx);
    if (!r) {
      add("localname", "skip", {}, "Only Macs before macOS 26 need this.");
      return;
    }
    add("localname", r.state, { result: r.answer, declined: r.declined }, r.said);
  });
  // Names other systems cannot take (release plan, D7): listed here, left as they are. Only names
  // the index knows to be public are given; without the index, none are.
  await step("names", () => {
    // Named only when known public now: by the index and by the note as it is on disk, since the
    // index may be older than a tag made private since (Codex). A file's privacy follows the notes
    // that use it, which only the index knows, so files are named only to a terminal with the grant.
    const policy = readPolicy(vault);
    const granted = readGrant(readSettings(vault).settings.id, "cli").granted;
    const trusted = index?.current === true;
    const isPublic = (path: string) => {
      if (granted) return true;
      if (!index || !trusted || inPrivateFolder(path) || !/\.md$/i.test(path)) return false;
      if (index.privacyOf(path) !== "public") return false;
      let text: string | null;
      try {
        text = vault.read(path);
      } catch {
        text = null;
      }
      return classifyNote(path, text, policy) === "public";
    };
    const problems = new Map<string, string>();
    const byFolder = new Map<string, Map<string, string>>();
    for (const f of files) {
      const parts = f.path.split("/");
      const bad = parts.find((part) => notPortable(part) !== null);
      if (bad !== undefined) problems.set(f.path, `"${bad}" ${notPortable(bad)}`);
      else if (f.path.length > TOO_LONG) problems.set(f.path, "is too long a path for Windows");
      // Two names in one folder that a system ignoring case takes for one.
      for (let i = 0; i < parts.length; i++) {
        const folder = parts.slice(0, i).join("/");
        const name = parts[i] as string;
        const seen = byFolder.get(folder) ?? new Map<string, string>();
        byFolder.set(folder, seen);
        const other = seen.get(clashKey(name));
        if (other === undefined) seen.set(clashKey(name), name);
        else if (other !== name) {
          const otherPath = folder ? `${folder}/${other}` : other;
          problems.set(
            f.path,
            isPublic(otherPath)
              ? `"${name}" and "${other}" are one name on Windows and on a Mac's usual disk`
              : `"${name}" and another name in its folder are one name on Windows and on a Mac's usual disk`,
          );
        }
      }
    }
    const listed = [...problems].filter(([path]) => isPublic(path));
    const check: Check = {
      id: "names",
      state: problems.size ? "warn" : "ok",
      facts: { checked: files.length, problems: problems.size },
      said: problems.size
        ? `${problems.size} ${problems.size === 1 ? "file has a name" : "files have names"} that will not work on Windows or on a disk that ignores case. They stay as they are here; pompom names fix renames them, keeping every link (pompom names fix --preview shows what it would do).${listed.length < problems.size ? ` Only files known to be public are named${index ? "" : ", and without the index none are known"}.` : ""}`
        : `All ${files.length} file names work on every system.`,
    };
    // The grant read again just before names go out: revoked during the scan, files and private
    // notes are not named after all (Codex).
    const still = !granted || readGrant(readSettings(vault).settings.id, "cli").granted;
    const named = still ? listed : [];
    if (named.length) check.names = named.slice(0, 50).map(([path, why]) => `${path}: ${why}`);
    out.push(check);
  });
  opened?.close();
  return out;
}

export const doctor = defineCommand({
  name: "doctor",
  noNoteData: true,
  summary: "Check this Pompom and say what is wrong, in plain words; --public for a bug report",
  input: z.object({
    public: z
      .boolean()
      .default(false)
      .describe(
        "Only facts safe to paste anywhere: versions, counts and states, never names or paths",
      ),
    fix: z
      .boolean()
      .default(false)
      .describe(
        "Put right what can be from the terminal: HTTPS's key and trust (asks for your password), and on a Mac the Pompom app and its signing certificate",
      ),
  }),
  output: z.object({ public: z.boolean(), checks: z.array(check) }),
  effects: { vault: "read", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  // Fixing changes trust, which shows the system's own window: in the terminal's own process only.
  localWhen: (i) => (i as { fix?: boolean }).fix === true,
  async run(ctx, i) {
    if (i.fix) {
      if (!ctx.options.shell)
        throw new CommandError("refused", "Run pompom doctor --fix in Terminal, at this computer.");
      // No keyring runs here (D16): the server waits until the user says this computer never
      // moved, which only they can, and only while nothing of HTTPS is in Pompom's folder.
      const before = await readHttps(machineDir(), ctx.keychain());
      if (before.state === "unknown" && before.unavailable === "none")
        ctx.progress(
          (await recordNoKeyring(machineDir()))
            ? "No keyring runs here, so Pompom recorded that it never moved to HTTPS on this computer; it serves plain HTTP, as before."
            : "Pompom's HTTPS certificates are in its folder, so it may have moved to HTTPS here before: start a keyring (log in at the desktop) so it can look for its key.",
        );
      // Before the move, which can throw (docs/local-name-plan.md).
      await localNameFix(ctx);
      // A computer whose settings refused the move before (blocked) is tried again only here.
      await moveToHttps({ ...moveOptionsFor(ctx), retryBlocked: true });
      // Never under the test runner: the app's own tests build it (macapp/app.test.ts).
      if (platform().system === "darwin" && !process.env.VITEST) {
        const before = readAppStamp(appPaths());
        try {
          const built = await buildApp({
            secrets: ctx.keychain(),
            // Rebuilt when it was signed ad hoc: the certificate is tried again.
            force: before?.signedWith === "adhoc",
          });
          ctx.progress(
            built.identity === "adhoc"
              ? ADHOC_SAID
              : built.built
                ? "The Pompom app is built and signed with Pompom's own certificate."
                : "The Pompom app is up to date.",
          );
        } catch (error) {
          // The compiler's own line can name paths: left out with --public (Codex review).
          ctx.progress(
            i.public
              ? "The Pompom app could not be built."
              : `The Pompom app could not be built: ${(error as Error).message}`,
          );
        }
      }
      // Linux: Pompom in the desktop's applications and Open With (step 4, part 3).
      const entry = await refreshLinuxDesktop();
      if (entry === "written")
        ctx.progress("Pompom is in this desktop's applications and Open With.");
      else if (entry === "hand-made")
        ctx.progress(
          "An entry for Pompom made by hand is in this desktop's applications; Pompom leaves it as it is.",
        );
      // Windows: the Markdown file type, the launcher and the Start menu (part 4).
      const files = await refreshWindowsHere();
      if (files === "written")
        ctx.progress("Pompom is in File Explorer's Open with and the Start menu.");
      else if (files === "hand-made")
        ctx.progress(
          "Something Pompom did not make is registered under Pompom's names on this computer; Pompom leaves it as it is.",
        );
      else if (files === "percent")
        ctx.progress(
          "Pompom's folder has % in its name, which File Explorer reads as its own, so Pompom is not offered in Open with. Reinstall Pompom to a folder without %.",
        );
      else if (files === "unwritable")
        ctx.progress("Pompom could not add itself to File Explorer's Open with. Try again later.");
    }
    const checks = await run(ctx);
    return {
      public: i.public,
      checks: i.public
        ? checks.map((c) => ({ id: c.id, state: c.state, facts: publicFacts(c.id, c.facts) }))
        : checks,
    };
  },
  format(o) {
    const word = { ok: "ok", warn: "check", fail: "problem", skip: "not checked" } as const;
    if (o.public)
      return o.checks
        .map(
          (c) =>
            `${c.id}: ${c.state}${Object.entries(c.facts)
              .map(([k, v]) => ` ${k}=${v}`)
              .join("")}`,
        )
        .join("\n");
    return o.checks
      .map((c) =>
        [
          `${c.id.padEnd(9)} ${word[c.state]}${c.said ? `  ${c.said}` : ""}`,
          ...(c.names ?? []).map((n) => `            ${n}`),
        ].join("\n"),
      )
      .join("\n");
  },
});

export const DOCTOR_COMMANDS = [doctor];
