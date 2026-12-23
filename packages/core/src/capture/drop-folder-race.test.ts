// The drop folder while it is being chosen (docs/drop-folder-plan.md, section 1): a folder swapped,
// or a marker synced in, between the checks and the setting being saved (Codex, step 1, findings 1
// to 3 and 8). The disk is reached through a hook at the moment the marker is made.
import type * as fs from "node:fs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OwnPlaces, PlaceEnv } from "../opened/places.ts";
import { placeEnv } from "../opened/places.ts";
import {
  chooseFolder,
  DropRefused,
  INBOX,
  MARKER,
  readDropSetting,
  useFoundPlace,
} from "./drop-folder.ts";

let onExclusiveMarker: ((path: string) => void) | undefined;
let onMarkerWrite: (() => void) | undefined;

vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return {
    ...real,
    openSync: vi.fn((path: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode) => {
      if (
        typeof flags === "number" &&
        flags & real.constants.O_EXCL &&
        String(path).endsWith(MARKER_NAME)
      ) {
        const hook = onExclusiveMarker;
        onExclusiveMarker = undefined;
        hook?.(String(path));
      }
      return real.openSync(path, flags, mode);
    }),
    writeSync: vi.fn((...args: Parameters<typeof real.writeSync>) => {
      const result = (real.writeSync as (...a: unknown[]) => number)(...args);
      const text = typeof args[1] === "string" ? args[1] : "";
      if (text.includes('"owner"')) {
        const hook = onMarkerWrite;
        onMarkerWrite = undefined;
        hook?.();
      }
      return result;
    }),
  };
});
const MARKER_NAME = ".pompom-inbox";

const VAULT_ID = "0123456789abcdef";
const FOREIGN = JSON.stringify({ v: 1, owner: "someoneelse00000", vault: VAULT_ID });
const env: PlaceEnv = { ...placeEnv(), mounts: () => [] };

let base: string;
let home: string;
let machine: string;
let own: OwnPlaces;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-drop-race-")));
  home = join(base, "home");
  machine = join(base, "machine");
  mkdirSync(join(home, "Pompom"), { recursive: true });
  saved = { h: process.env.POMPOM_HOME, g: process.env.POMPOM_GRANTS_DIR };
  process.env.POMPOM_HOME = machine;
  process.env.POMPOM_GRANTS_DIR = join(base, "grants");
  own = {
    home,
    vault: join(home, "Pompom"),
    cache: join(base, "cache"),
    machine,
    backups: join(home, "Pompom Backups"),
    drop: join(home, "unused-default-drop"),
  };
});

afterEach(() => {
  onExclusiveMarker = undefined;
  onMarkerWrite = undefined;
  for (const [k, name] of [
    ["h", "POMPOM_HOME"],
    ["g", "POMPOM_GRANTS_DIR"],
  ] as const) {
    if (saved[k] === undefined) delete process.env[name];
    else process.env[name] = saved[k];
  }
  rmSync(base, { recursive: true, force: true });
});

const o = (extra: object = {}) => ({ own, vaultId: VAULT_ID, env, machine, now: 1_000, ...extra });

function refusal(f: () => unknown): string {
  try {
    f();
  } catch (error) {
    if (error instanceof DropRefused) return error.reason;
    throw error;
  }
  return "chosen";
}

function folder(...names: string[]): string {
  const p = join(home, ...names);
  mkdirSync(p, { recursive: true });
  return p;
}

// Windows refuses to rename a folder while a file in it is open (the marker, at this hook), so
// the swap cannot be made there at this moment.
it.skipIf(process.platform === "win32")(
  "refuses a folder swapped for another after it was checked, and saves nothing (finding 1)",
  () => {
    const f = folder("In");
    const full = folder("Full");
    writeFileSync(join(full, "IMG_0001.jpg"), "x");
    onMarkerWrite = () => {
      renameSync(f, join(home, "Was in"));
      renameSync(full, f);
    };
    expect(refusal(() => chooseFolder(f, "cli", o()))).toBe("changed");
    expect(readDropSetting(machine)).toBeUndefined();
    // Nothing of this Pompom's is in the folder now at the path. (Its marker went with the folder
    // moved away, which is this computer's own and empty: harmless.)
    expect(existsSync(join(f, MARKER))).toBe(false);
  },
);

it("never overwrites a marker that arrives from another computer just before its own is made (finding 2)", () => {
  const f = folder("In");
  onExclusiveMarker = (path) => writeFileSync(path, FOREIGN);
  expect(refusal(() => chooseFolder(f, "cli", o()))).toBe("another");
  expect(readFileSync(join(f, MARKER), "utf8")).toBe(FOREIGN);
  expect(readDropSetting(machine)).toBeUndefined();
});

it("Use this, refused, keeps another computer's marker and the folder it is in (finding 3)", () => {
  const root = folder("Dropbox");
  const place = { id: "dropbox", service: "Dropbox" as const, root };
  onExclusiveMarker = (path) => writeFileSync(path, FOREIGN);
  expect(refusal(() => useFoundPlace(place, o({ found: [place] })))).toBe("another");
  expect(readFileSync(join(root, INBOX, MARKER), "utf8")).toBe(FOREIGN);
});

it("Use this, refused after its own marker is made, removes only its own and keeps a copy synced in (finding 3)", () => {
  const root = folder("Dropbox");
  const place = { id: "dropbox", service: "Dropbox" as const, root };
  const copy = join(root, INBOX, `${MARKER} 2`);
  onMarkerWrite = () => writeFileSync(copy, FOREIGN);
  expect(refusal(() => useFoundPlace(place, o({ found: [place] })))).toBe("another");
  expect(existsSync(join(root, INBOX, MARKER))).toBe(false);
  expect(readFileSync(copy, "utf8")).toBe(FOREIGN);
});

it("Use this, refused, keeps another computer's marker written over its own in place, and the folder (recheck)", () => {
  const root = folder("Dropbox");
  const place = { id: "dropbox", service: "Dropbox" as const, root };
  const marker = join(root, INBOX, MARKER);
  onMarkerWrite = () => writeFileSync(marker, FOREIGN);
  expect(refusal(() => useFoundPlace(place, o({ found: [place] })))).toBe("another");
  expect(readFileSync(marker, "utf8")).toBe(FOREIGN);
});

it("leaves no marker when the setting cannot be saved, on every way of choosing (finding 8)", () => {
  const f = folder("In");
  // The setting cannot be written: a folder is in its place.
  mkdirSync(join(machine, "drop-folder.json"), { recursive: true });
  expect(() => chooseFolder(f, "cli", o())).toThrow();
  expect(existsSync(join(f, MARKER))).toBe(false);
});
