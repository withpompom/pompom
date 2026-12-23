// The drop folder (docs/drop-folder-plan.md, section 1): choosing it, its refusals, the marker
// and its state. Every test works in a temporary folder, never a real drop folder (section 3).

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeGrant } from "../opened/grants.ts";
import { ownPlacesFor } from "../opened/open.ts";
import type { OwnPlaces, PlaceEnv } from "../opened/places.ts";
import { placeEnv, placeFor } from "../opened/places.ts";
import {
  chooseFolder,
  DropRefused,
  dropFolderOff,
  dropFolderState,
  foundPlaces,
  INBOX,
  MARKER,
  ownerId,
  readDropSetting,
  useFoundPlace,
} from "./drop-folder.ts";

const VAULT_ID = "0123456789abcdef";
const system = placeEnv().system;
const env: PlaceEnv = { ...placeEnv(), mounts: () => [] };

let base: string;
let home: string;
let machine: string;
let own: OwnPlaces;
let savedHome: string | undefined;
let savedGrants: string | undefined;

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-drop-")));
  home = join(base, "home");
  machine = join(base, "machine");
  mkdirSync(home);
  mkdirSync(join(home, "Pompom"));
  savedHome = process.env.POMPOM_HOME;
  // Grants are read from the machine folder: this test's own.
  process.env.POMPOM_HOME = machine;
  savedGrants = process.env.POMPOM_GRANTS_DIR;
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
  if (savedHome === undefined) delete process.env.POMPOM_HOME;
  else process.env.POMPOM_HOME = savedHome;
  if (savedGrants === undefined) delete process.env.POMPOM_GRANTS_DIR;
  else process.env.POMPOM_GRANTS_DIR = savedGrants;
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

describe("choosing the drop folder (drop-folder-plan, section 1)", () => {
  it("chooses an empty folder, keeps it as a machine setting with its identity, and writes the marker", () => {
    const f = folder("Sync", "Phone");
    const s = chooseFolder(f, "cli", o());
    expect(s.path).toBe(realpathSync.native(f));
    expect(s.at).toBe(1_000);
    expect(s.by).toBe("cli");
    expect(s.dev).toMatch(/^\d+$/);
    expect(readDropSetting(machine)).toEqual(s);
    const marker = JSON.parse(readFileSync(join(f, MARKER), "utf8"));
    expect(marker).toEqual({ v: 1, owner: ownerId(machine), vault: VAULT_ID });
    expect(dropFolderState(machine).state).toBe("ready");
  });

  it("refuses a folder that holds files, so existing files are never taken and deleted", () => {
    const f = folder("Photos");
    writeFileSync(join(f, "IMG_0001.jpg"), "x");
    expect(refusal(() => chooseFolder(f, "cli", o()))).toBe("not-empty");
    expect(readDropSetting(machine)).toBeUndefined();
    expect(existsSync(join(f, MARKER))).toBe(false);
  });

  it("counts a folder holding only the system's own files, or its own marker, as empty", () => {
    const f = folder("New");
    writeFileSync(join(f, ".DS_Store"), "x");
    writeFileSync(join(f, "desktop.ini"), "x");
    chooseFolder(f, "cli", o());
    // Chosen again, with its own marker in it.
    expect(refusal(() => chooseFolder(f, "cli", o({ now: 2_000 })))).toBe("chosen");
  });

  it("keeps its own marker as it is when chosen again, never rewriting it (Codex step 1, finding 2)", () => {
    const f = folder("New");
    chooseFolder(f, "cli", o());
    const old = new Date(2020, 0, 1);
    utimesSync(join(f, MARKER), old, old);
    chooseFolder(f, "cli", o({ now: 2_000 }));
    expect(statSync(join(f, MARKER)).mtimeMs).toBe(old.getTime());
  });

  it("refuses a folder another computer's or another vault's Pompom uses", () => {
    const f = folder("Shared inbox");
    writeFileSync(
      join(f, MARKER),
      JSON.stringify({ v: 1, owner: "someoneelse00000", vault: VAULT_ID }),
    );
    expect(refusal(() => chooseFolder(f, "cli", o()))).toBe("another");
    const g = folder("Other vault");
    writeFileSync(
      join(g, MARKER),
      JSON.stringify({ v: 1, owner: ownerId(machine), vault: "y".repeat(16) }),
    );
    expect(refusal(() => chooseFolder(g, "cli", o()))).toBe("another");
  });

  it("refuses the vault, Pompom's own places, the home folder and hidden folders, as Any Markdown file does", () => {
    expect(refusal(() => chooseFolder(join(home, "Pompom"), "cli", o()))).toBe("inside-vault");
    expect(refusal(() => chooseFolder(folder("Pompom", "Inbox"), "cli", o()))).toBe("inside-vault");
    expect(refusal(() => chooseFolder(home, "cli", o()))).toBe("broad");
    expect(refusal(() => chooseFolder(folder(".secret", "in"), "cli", o()))).toBe("hidden");
    mkdirSync(join(base, "cache"));
    expect(refusal(() => chooseFolder(join(base, "cache"), "cli", o()))).not.toBe("chosen");
  });

  it("refuses a folder that holds the vault", () => {
    const outer = folder("Everything");
    const inner = join(outer, "Pompom");
    mkdirSync(inner);
    const ownHere = { ...own, vault: inner };
    expect(refusal(() => chooseFolder(outer, "cli", o({ own: ownHere })))).toBe("holds-vault");
  });

  it("refuses a folder overlapping a grant of Any Markdown file, in either direction, and the grant refuses the drop folder", () => {
    const docs = folder("Docs");
    makeGrant(VAULT_ID, { kind: "folder", path: docs, by: "panel" });
    expect(refusal(() => chooseFolder(folder("Docs", "Phone"), "cli", o()))).toBe("overlaps-grant");
    const parentOfGrant = folder("Work");
    const notes = folder("Work", "Notes");
    makeGrant(VAULT_ID, { kind: "folder", path: notes, by: "panel" });
    expect(refusal(() => chooseFolder(parentOfGrant, "cli", o()))).toBe("overlaps-grant");
    // And Any Markdown file keeps off the drop folder once chosen.
    const drop = folder("Phone inbox");
    chooseFolder(drop, "cli", o());
    // Pompom's own places now name the chosen folder, so a grant there is refused.
    const places = ownPlacesFor(own.vault, own.vault);
    expect(places.drop).toBe(drop);
    expect(placeFor(join(drop, "a.md"), "file", places, "panel", env)).toMatchObject({
      ok: false,
      reason: "own-place",
    });
  });

  it("refuses shared folders where they can be told", () => {
    expect(
      refusal(() => chooseFolder(folder("Drive", "Shared drives", "Team", "In"), "cli", o())),
    ).toBe("shared");
    expect(refusal(() => chooseFolder(folder("Drive", "Shared with me", "In"), "cli", o()))).toBe(
      "shared",
    );
  });

  it("chooses a link by its real path: the setting keeps where it really is", () => {
    const realOne = folder("Real");
    const link = join(home, "Link");
    symlinkSync(realOne, link, "dir");
    const s = chooseFolder(link, "cli", o());
    expect(s.path).toBe(realpathSync.native(realOne));
  });

  it("refuses a file, and nothing at the path", () => {
    writeFileSync(join(home, "file.txt"), "x");
    expect(refusal(() => chooseFolder(join(home, "file.txt"), "cli", o()))).toBe("not-folder");
    expect(refusal(() => chooseFolder(join(home, "nothing"), "cli", o()))).toBe("not-found");
  });
  it.skipIf(system === "win32")(
    "refuses Google Drive's shared drives in any language, and a team's Dropbox",
    () => {
      const mac: PlaceEnv = { system: "darwin", mounts: () => [] };
      const account = join(home, "Library", "CloudStorage", "GoogleDrive-a@b.c");
      mkdirSync(join(account, "Meine Ablage"), { recursive: true });
      const shared = folder(
        "Library",
        "CloudStorage",
        "GoogleDrive-a@b.c",
        "Geteilte Ablagen",
        "Team",
        "In",
      );
      expect(refusal(() => chooseFolder(shared, "panel", o({ env: mac })))).toBe("shared");
      const mine = folder("Library", "CloudStorage", "GoogleDrive-a@b.c", "Meine Ablage", "Phone");
      expect(refusal(() => chooseFolder(mine, "panel", o({ env: mac })))).toBe("chosen");
      expect(refusal(() => chooseFolder(folder("Dropbox (Acme)", "In"), "cli", o()))).toBe(
        "shared",
      );
      expect(refusal(() => chooseFolder(folder("Dropbox (Personal)", "In"), "cli", o()))).toBe(
        "chosen",
      );
      // A team whose name holds "personal" is a team (Codex step 1, finding 6).
      expect(
        refusal(() => chooseFolder(folder("Dropbox (Personal Training)", "In"), "cli", o())),
      ).toBe("shared");
      const team = folder("Library", "CloudStorage", "Dropbox-Personal Training", "In");
      expect(refusal(() => chooseFolder(team, "panel", o({ env: mac })))).toBe("shared");
    },
  );

  it.skipIf(system === "win32")(
    "refuses a Google account showing only its shared drives, in a language not listed (Codex step 1, finding 5)",
    () => {
      const mac: PlaceEnv = { system: "darwin", mounts: () => [] };
      const shared = folder(
        "Library",
        "CloudStorage",
        "GoogleDrive-a@b.c",
        "Geteilte Ablagen",
        "In",
      );
      expect(refusal(() => chooseFolder(shared, "panel", o({ env: mac })))).toBe("shared");
      expect(foundPlaces(home, "darwin").some((f) => f.service === "Google Drive")).toBe(false);
    },
  );

  it.runIf(system === "win32")("refuses an organisation's OneDrive on Windows", () => {
    expect(refusal(() => chooseFolder(folder("OneDrive - Contoso", "In"), "cli", o()))).toBe(
      "shared",
    );
  });

  it("refuses a Windows network path by its form, before the disk is asked", () => {
    const win: PlaceEnv = { system: "win32", mounts: () => [] };
    expect(refusal(() => chooseFolder("\\\\server\\share\\In", "cli", o({ env: win })))).not.toBe(
      "chosen",
    );
    expect(refusal(() => chooseFolder("\\\\server\\share\\In", "cli", o({ env: win })))).not.toBe(
      "not-found",
    );
  });
});

describe("Use this: a new Pompom Inbox in a service found (drop-folder-plan, section 1)", () => {
  const service = () => ({ id: "dropbox", service: "Dropbox" as const, root: folder("Dropbox") });

  it("makes Pompom Inbox in the service and chooses it, as Pompom's own act", () => {
    const place = service();
    const s = useFoundPlace(place, o({ found: [place] }));
    expect(s.path).toBe(realpathSync.native(join(place.root, INBOX)));
    expect(s.by).toBe("found");
    expect(s.service).toBe("Dropbox");
  });

  it("refuses when Pompom Inbox, or a sync program's copy of it, is there already", () => {
    const place = service();
    mkdirSync(join(place.root, "Pompom Inbox 2"));
    expect(refusal(() => useFoundPlace(place, o({ found: [place] })))).toBe("exists");
    expect(existsSync(join(place.root, INBOX))).toBe(false);
    rmSync(join(place.root, "Pompom Inbox 2"), { recursive: true });
    mkdirSync(join(place.root, "pompom inbox"));
    expect(refusal(() => useFoundPlace(place, o({ found: [place] })))).toBe("exists");
  });

  it("leaves nothing behind when the new folder is refused", () => {
    // A service inside the vault: made, refused, removed again.
    const place = { id: "x", service: "Dropbox" as const, root: folder("Pompom", "Dropbox") };
    expect(refusal(() => useFoundPlace(place, o({ found: [place] })))).toBe("inside-vault");
    expect(existsSync(join(place.root, INBOX))).toBe(false);
  });

  it("refuses the whole service's folder when chosen by path", () => {
    const place = service();
    expect(refusal(() => chooseFolder(place.root, "cli", o({ found: [place] })))).toBe("drive-top");
  });
});

describe("the services found (drop-folder-plan, What the user sees, 1)", () => {
  it("on a Mac: iCloud Drive, a Google account's own drive, a personal Dropbox and OneDrive, never an organisation's", () => {
    const lib = join(home, "Library");
    mkdirSync(join(lib, "Mobile Documents", "com~apple~CloudDocs"), { recursive: true });
    const cs = join(lib, "CloudStorage");
    mkdirSync(join(cs, "GoogleDrive-a@b.c", "My Drive"), { recursive: true });
    mkdirSync(join(cs, "GoogleDrive-a@b.c", "Shared drives"), { recursive: true });
    mkdirSync(join(cs, "Dropbox"), { recursive: true });
    mkdirSync(join(cs, "OneDrive-Personal"), { recursive: true });
    mkdirSync(join(cs, "OneDrive-Contoso"), { recursive: true });
    mkdirSync(join(cs, "Dropbox-Acme Team"), { recursive: true });
    const found = foundPlaces(home, "darwin");
    expect(found.map((f) => [f.id, f.service])).toEqual([
      ["icloud", "iCloud Drive"],
      ["dropbox:Dropbox", "Dropbox"],
      ["google:a@b.c", "Google Drive"],
      ["onedrive", "OneDrive"],
    ]);
    expect(found.find((f) => f.service === "Google Drive")?.root).toBe(
      join(cs, "GoogleDrive-a@b.c", "My Drive"),
    );
  });

  it("on Linux: Dropbox and Syncthing's folders, where they are", () => {
    mkdirSync(join(home, "Sync"));
    expect(foundPlaces(home, "linux").map((f) => f.service)).toEqual(["Syncthing"]);
  });

  it("on Windows: an organisation's OneDrive is never offered", () => {
    const personal = folder("OneDrive");
    const org = folder("OneDrive - Contoso");
    expect(
      foundPlaces(home, "win32", { windowsOneDrive: [personal, org] }).map((f) => f.root),
    ).toEqual([personal]);
  });
});

describe("the folder's state (drop-folder-plan, section 1)", () => {
  it("is off until chosen, and off again after, leaving the folder and the marker", () => {
    expect(dropFolderState(machine).state).toBe("off");
    const f = folder("In");
    chooseFolder(f, "cli", o());
    expect(dropFolderOff(machine)).toBe(true);
    expect(dropFolderState(machine).state).toBe("off");
    expect(existsSync(join(f, MARKER))).toBe(true);
    expect(dropFolderOff(machine)).toBe(false);
  });

  it("says gone when the folder is renamed or removed, and never makes it again", () => {
    const f = folder("In");
    chooseFolder(f, "cli", o());
    renameSync(f, join(home, "Renamed"));
    expect(dropFolderState(machine).state).toBe("gone");
    expect(existsSync(f)).toBe(false);
  });

  it("says changed when another folder, or a link, takes its place", () => {
    const f = folder("In");
    chooseFolder(f, "cli", o());
    renameSync(f, join(home, "Old"));
    mkdirSync(f);
    expect(dropFolderState(machine).state).toBe("changed");
    rmSync(f, { recursive: true });
    symlinkSync(join(home, "Old"), f, "dir");
    expect(dropFolderState(machine).state).toBe("changed");
  });

  it("says another when a second marker, or a conflict copy of it, names someone else", () => {
    const f = folder("In");
    chooseFolder(f, "cli", o());
    writeFileSync(
      join(f, `${MARKER} 2`),
      JSON.stringify({ v: 1, owner: "other00000000000", vault: VAULT_ID }),
    );
    expect(dropFolderState(machine).state).toBe("another");
  });

  it("says another when the marker, renamed in another case, names someone else (Codex step 1, finding 7)", () => {
    const f = folder("In");
    chooseFolder(f, "cli", o());
    renameSync(join(f, MARKER), join(f, ".POMPOM-INBOX"));
    writeFileSync(
      join(f, ".POMPOM-INBOX"),
      JSON.stringify({ v: 1, owner: "other00000000000", vault: VAULT_ID }),
    );
    expect(dropFolderState(machine).state).toBe("another");
  });

  it("says another, at once, for a marker that is large, a link or a pipe (Codex step 1, finding 4)", () => {
    const f = folder("In");
    chooseFolder(f, "cli", o());
    const big = join(f, `${MARKER} 2`);
    writeFileSync(
      big,
      `{"v":1,"owner":"${ownerId(machine)}","vault":"${VAULT_ID}","x":"${"x".repeat(5000)}"}`,
    );
    expect(dropFolderState(machine).state).toBe("another");
    rmSync(big);
    expect(dropFolderState(machine).state).toBe("ready");
    if (system !== "win32") {
      // A link to this Pompom's own marker is still not a marker.
      symlinkSync(join(f, MARKER), join(f, `${MARKER} (1)`));
      expect(dropFolderState(machine).state).toBe("another");
      rmSync(join(f, `${MARKER} (1)`));
      // A pipe: read, it would wait for ever.
      execFileSync("mkfifo", [join(f, `${MARKER} 3`)]);
      expect(dropFolderState(machine).state).toBe("another");
    }
  });

  it("says another when the folder was chosen for another vault", () => {
    chooseFolder(folder("In"), "cli", o());
    expect(dropFolderState(machine, VAULT_ID).state).toBe("ready");
    expect(dropFolderState(machine, "y".repeat(16)).state).toBe("another");
  });

  it("drops a setting Pompom did not write", () => {
    mkdirSync(machine, { recursive: true });
    writeFileSync(join(machine, "drop-folder.json"), JSON.stringify({ v: 1, path: "relative" }));
    expect(readDropSetting(machine)).toBeUndefined();
    expect(dropFolderState(machine).state).toBe("off");
  });

  it.skipIf(system === "win32")("says unreadable when the folder cannot be read", () => {
    const f = folder("In");
    chooseFolder(f, "cli", o());
    chmodSync(f, 0o000);
    try {
      const s = dropFolderState(machine);
      // Root reads anything: then it stays ready.
      expect(["unreadable", "ready"]).toContain(s.state);
      if (process.getuid?.() !== 0) expect(s.state).toBe("unreadable");
    } finally {
      chmodSync(f, 0o700);
    }
  });
});
