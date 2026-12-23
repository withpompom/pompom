// The default app for Markdown files (docs/markdown-reader-step3-plan.md, "The default app"): set
// only by the user, and able to put back the app it replaced. Which type a `.md` file is depends on the
// apps installed, so Open asks macOS at the time; what each type had before is kept in the
// machine's records (`default-app.json`), never the vault.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { type JobRunner, runJob } from "../helper/job.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";

/** The extensions Pompom opens as Markdown. */
export const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkd"] as const;
/** Open's bundle id: the app macOS gives Markdown files to once Pompom is the default. */
export const OPEN_BUNDLE = "local.pompom.app";

/** An app as macOS names it. */
export interface App {
  bundle: string;
  path?: string;
  /** Its name, as Finder shows it. */
  name?: string;
}

/** What Open does for this, as the server's or the CLI's child (section 8's operations). */
export interface DefaultApps {
  /** For each extension: its type now, and the app that opens it, if any. */
  status(extensions: readonly string[]): Promise<{ ext: string; type: string; app?: App }[]>;
  /** Make Pompom the default for each type; which succeeded (macOS may ask, and the user may cancel). */
  set(types: string[]): Promise<{ type: string; ok: boolean }[]>;
  /** Give a type back to an app; false if macOS refused or the app is not there any more. */
  restore(type: string, app: App): Promise<boolean>;
  /** The id that is Pompom's own: Open's bundle on a Mac, the desktop entry on Linux. */
  own?: string;
  /**
   * Where there was no app before: take only Pompom's own choice out, so the system chooses again
   * (Linux's lists); a Mac has nothing to take out and leaves it to Finder's Get Info.
   */
  clear?(type: string): Promise<boolean>;
  /**
   * Where only the system's own Settings may choose (Windows, step 4 part 4): open it there.
   * `set` and `restore` then open it instead, and nothing is recorded. False when it is known not
   * to have been asked for (the system refused).
   */
  settings?(): Promise<boolean>;
}

/** What is kept for each type Pompom was made the default of. */
interface TypeRecord {
  /** The app before, or null where there was none. */
  before: App | null;
  /** Whether making Pompom its default then succeeded. */
  set: boolean;
  at: number;
}
export interface DefaultAppRecord {
  v: 1;
  /** The first question in `pompom init` was answered: never asked again. */
  asked?: boolean;
  types: Record<string, TypeRecord>;
}

const fileIn = (dir: string) => join(dir, "default-app.json");
// A Mac's type (a UTI, as before) or a Linux one (a MIME type, `text/markdown`; Codex review).
const TYPE = /^(?:[A-Za-z0-9._-]{1,200}|[A-Za-z0-9._+-]{1,100}\/[A-Za-z0-9._+-]{1,100})$/;
// A Mac's bundle id, or a Linux desktop id (which may have `_`).
const BUNDLE = /^[A-Za-z0-9_.-]{1,200}$/;

const appOf = (x: unknown): App | null | undefined => {
  if (x === null) return null;
  const a = x as Record<string, unknown> | undefined;
  if (!a || typeof a.bundle !== "string" || !BUNDLE.test(a.bundle)) return undefined;
  return {
    bundle: a.bundle,
    ...(typeof a.path === "string" && a.path.startsWith("/") ? { path: a.path } : {}),
    ...(typeof a.name === "string" && a.name.length < 200 ? { name: a.name } : {}),
  };
};

/** The record, as far as it can be read; anything malformed in it is left out. */
export function readDefaultApp(dir = machineDir()): DefaultAppRecord {
  const out: DefaultAppRecord = { v: 1, types: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(fileIn(dir), "utf8"));
  } catch {
    return out;
  }
  const r = raw as Record<string, unknown>;
  if (r?.asked === true) out.asked = true;
  const types = (r?.types ?? {}) as Record<string, unknown>;
  for (const [type, t] of Object.entries(types)) {
    const rec = t as Record<string, unknown>;
    const before = appOf(rec?.before);
    if (!TYPE.test(type) || before === undefined || typeof rec.set !== "boolean") continue;
    out.types[type] = { before, set: rec.set, at: Number(rec.at) || 0 };
  }
  return out;
}

function write(dir: string, record: DefaultAppRecord) {
  // Its folder made first, private, on a Mac where nothing of this machine's was kept yet.
  writePrivateFile(fileIn(makePrivateDir(dir)), `${JSON.stringify(record, null, 2)}\n`);
}

/** Record that the first question was answered, whatever the answer. */
export function recordAsked(dir = machineDir()) {
  write(dir, { ...readDefaultApp(dir), asked: true });
}

export type TypeState = {
  ext: string;
  type: string;
  pompom: boolean;
  app?: string;
  /** Where Pompom opens it: the app it replaced, which Put back gives it to. */
  before?: string;
};

/** Each extension now: whether Pompom opens it, else which app does, and what Pompom replaced. */
export async function defaultAppStatus(
  apps: DefaultApps,
  dir = machineDir(),
): Promise<TypeState[]> {
  const record = readDefaultApp(dir);
  const own = apps.own ?? OPEN_BUNDLE;
  return (await apps.status(MARKDOWN_EXTENSIONS)).map((s) => {
    const pompom = s.app?.bundle === own;
    const before = pompom ? record.types[s.type]?.before : undefined;
    return {
      ext: s.ext,
      type: s.type,
      pompom,
      ...(s.app && !pompom ? { app: s.app.name ?? s.app.bundle } : {}),
      ...(before ? { before: before.name ?? before.bundle } : {}),
    };
  });
}

/**
 * Make Pompom the default for every Markdown type it is not yet the default of. Before asking, the
 * app each had is recorded, a type at a time, and kept through a Cancel or a failure; a type
 * Pompom already opens is left alone, so setting twice never records Pompom as the app it replaced.
 */
export async function setDefaultApp(apps: DefaultApps, dir = machineDir(), now = Date.now()) {
  const found = await apps.status(MARKDOWN_EXTENSIONS);
  const own = apps.own ?? OPEN_BUNDLE;
  const want = new Map<string, App | null>();
  for (const s of found)
    if (s.app?.bundle !== own && TYPE.test(s.type) && !want.has(s.type))
      want.set(s.type, s.app ? (appOf(s.app) ?? null) : null);
  if (want.size === 0) return { set: [] as string[], failed: [] as string[] };
  let record = readDefaultApp(dir);
  for (const [type, before] of want) {
    record = { ...record, types: { ...record.types, [type]: { before, set: false, at: now } } };
    write(dir, record);
  }
  const answered = await apps.set([...want.keys()]);
  const ok = new Set(answered.filter((a) => a.ok).map((a) => a.type));
  record = readDefaultApp(dir);
  for (const [type, before] of want) {
    if (!ok.has(type)) continue;
    // Removed meanwhile (a restore running at once): written again, so the app replaced is kept.
    const t = record.types[type] ?? { before, at: now };
    record = { ...record, types: { ...record.types, [type]: { ...t, set: true } } };
    write(dir, record);
  }
  return {
    set: [...want.keys()].filter((t) => ok.has(t)),
    failed: [...want.keys()].filter((t) => !ok.has(t)),
  };
}

export type Restored = {
  type: string;
  /** "not asked": no Markdown extension is this type any more, so what opens it cannot be asked. */
  result: "restored" | "none recorded" | "not installed" | "changed since" | "not asked";
  app?: string;
};

/**
 * Put back the app each recorded type had, only while Pompom is still its default, so a choice the user
 * made later in Finder is never undone. Where there was none, or it is gone, it is said, and the
 * choice left to Finder's Get Info.
 */
export async function restoreDefaultApp(apps: DefaultApps, dir = machineDir()) {
  const record = readDefaultApp(dir);
  const own = apps.own ?? OPEN_BUNDLE;
  const now = new Map((await apps.status(MARKDOWN_EXTENSIONS)).map((s) => [s.type, s.app]));
  const out: Restored[] = [];
  /** The records done with: given back, or changed by the user since. Those still to retry are kept. */
  const done = new Map<string, number>();
  for (const [type, t] of Object.entries(record.types)) {
    // A type the extensions no longer resolve to: what opens it now cannot be asked, so it is not
    // given back over a choice the user may have made since; its record is kept.
    if (!now.has(type)) {
      out.push({ type, result: "not asked" });
      continue;
    }
    if (now.get(type)?.bundle !== own) {
      out.push({ type, result: "changed since" });
      // A set still waiting on macOS (not yet set) is left for it to finish.
      if (t.set) done.set(type, t.at);
      continue;
    }
    if (!t.before) {
      // Pompom's own choice taken out where the system can choose again; kept to retry if not.
      if (apps.clear && !(await apps.clear(type))) {
        out.push({ type, result: "none recorded" });
        continue;
      }
      out.push({ type, result: "none recorded" });
      done.set(type, t.at);
      continue;
    }
    const name = t.before.name ?? t.before.bundle;
    // An app gone, or one macOS would not take back: said, and its record kept to try again.
    if (t.before.path !== undefined && !existsSync(t.before.path)) {
      out.push({ type, result: "not installed", app: name });
      continue;
    }
    if (await apps.restore(type, t.before)) {
      out.push({ type, result: "restored", app: name });
      done.set(type, t.at);
    } else out.push({ type, result: "not installed", app: name });
  }
  // Read again before writing: a `set` made meanwhile (Settings, or init in another process) is
  // kept, and only the records this restore finished, unchanged since, are removed.
  const latest = readDefaultApp(dir);
  const types = Object.fromEntries(
    Object.entries(latest.types).filter(([type, t]) => done.get(type) !== t.at),
  );
  write(dir, { ...latest, types });
  return out;
}

/**
 * Open's jobs for the default app, each through section 8's frames: sent to the Dock app's window
 * copy when `run` has one attached (JobRoute), else a job copy as a child of the asker.
 */
export function openDefaultApps(program: string, run: JobRunner = runJob): DefaultApps {
  const list = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []);
  return {
    async status(extensions) {
      const f = await run(program, ["--default-status"], "default-app-status", {
        extensions: [...extensions],
      });
      return list(f.types).flatMap((t) => {
        if (typeof t.ext !== "string" || typeof t.type !== "string" || !TYPE.test(t.type))
          return [];
        const app = t.app === undefined ? undefined : appOf(t.app);
        return [{ ext: t.ext, type: t.type, ...(app ? { app } : {}) }];
      });
    },
    async set(types) {
      const f = await run(program, ["--set-default"], "set-default-app", { types });
      const ok = new Set(
        list(f.results)
          .filter((r) => r.ok === true)
          .map((r) => r.type),
      );
      return types.map((type) => ({ type, ok: ok.has(type) }));
    },
    async restore(type, app) {
      const f = await run(program, ["--restore-default"], "restore-default-app", {
        type,
        bundle: app.bundle,
        ...(app.path !== undefined ? { path: app.path } : {}),
      });
      return f.ok === true;
    },
  };
}
