// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// The folder commands: new, rename, move and trash, each with its preview and its one undo; the
// privacy question asked once for a whole folder; the grouped trash; case-only renames; the limits.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { featuresAtStart } from "../features.ts";
import { LIMITS } from "../files/folder.ts";
import { readPins } from "../files/pins.ts";
import { runForClient } from "../privacy/egress.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import {
  folderMove,
  folderNew,
  folderRename,
  folderTrash,
  revealCommand,
} from "./folder-commands.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;
const NOW = Date.UTC(2026, 9, 15, 9, 0);
const CHILD = join(import.meta.dirname, "../write/write-child.ts");

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const has = (path: string) => existsSync(join(vault, path));
/** Every file in the vault but the settings and Pompom's folders of its own, as path to text. */
const snapshot = () => {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of readdirSync(join(vault, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.name === ".git" || e.name === ".trash") continue;
      if (e.isDirectory()) walk(p);
      else out[p] = readFileSync(join(vault, p), "utf8");
    }
  };
  walk("");
  return out;
};

async function run(
  name: string,
  input: Record<string, unknown>,
  client: "cli" | "browser" = "cli",
): Promise<Record<string, any>> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, any>;
}

/** The error a command refuses with, so its code and data can be read. */
async function refusal(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error("it did not refuse");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-folders-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** A small vault: a folder of notes that link each other, and notes elsewhere that link in. */
function projects() {
  put("Projects/Robot.md", "# Robot\n\nSee [[Gripper]] and [Plan](./Plan.md).\n");
  put("Projects/Gripper.md", "# Gripper\n\nBack to [[Robot]].\n");
  put("Projects/Plan.md", "# Plan\n\nNothing.\n");
  put("Projects/Sub/Deep.md", "# Deep\n\nUp: [[Robot]] and [Plan](../Plan.md).\n");
  put("Projects/diagram.png", "PNG");
  put("Journal.md", "# Journal\n\nWorked on [[Projects/Robot]] and [[Gripper|the gripper]].\n");
  put("Other/Elsewhere.md", "# Elsewhere\n\n[Robot](../Projects/Robot.md)\n");
}

describe("a folder emptied by trashing its only note (a friend's report, 6 November 2026)", () => {
  async function emptied() {
    const r = await run("folder new", { folder: "Quantum mechanics" });
    await run("note trash", { note: r.path });
    expect(has("Quantum mechanics")).toBe(true);
  }

  it("opens as an empty folder, not as one that is not there", async () => {
    await emptied();
    const v = await run("folder view", { path: "Quantum mechanics" });
    expect(v).toMatchObject({ path: "Quantum mechanics", notes: [], noteCount: 0 });
    // Never a folder that is not there; and for a reader without the Private grant, as before.
    await expect(run("folder view", { path: "Nowhere" })).rejects.toThrow(/No folder/);
    const command = COMMANDS.find((c) => c.name === "folder view");
    const outside = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "cli" });
    try {
      await expect(
        runForClient(
          command as never,
          outside,
          (command as any).input.parse({ path: "Quantum mechanics" }),
        ),
      ).rejects.toThrow(/No folder/);
    } finally {
      outside.close();
    }
  });

  it("takes notes moved into it", async () => {
    await emptied();
    put("Waves.md", "# Waves\n\nAbout waves.\n");
    await run("note move", { note: "Waves.md", folder: "Quantum mechanics" });
    expect(has("Quantum mechanics/Waves.md")).toBe(true);
  });

  it("is removed by Move to the trash, previewed and confirmed, leaving its parent alone", async () => {
    mkdirSync(join(vault, "Physics"));
    const r = await run("folder new", { folder: "Physics/Quantum mechanics" });
    await run("note trash", { note: r.path });
    mkdirSync(join(vault, "Physics/Quantum mechanics/Inner"));
    writeFileSync(join(vault, "Physics/Quantum mechanics/.DS_Store"), "");
    const p = await run(
      "folder trash",
      { folder: "Physics/Quantum mechanics", preview: true },
      "browser",
    );
    expect(p).toMatchObject({ preview: true, notes: 0, files: 0, kind: "trash" });
    expect(has("Physics/Quantum mechanics")).toBe(true);
    await expect(
      run("folder trash", { folder: "Physics/Quantum mechanics" }, "browser"),
    ).rejects.toThrow(/Show what would change first/);
    const done = await run(
      "folder trash",
      { folder: "Physics/Quantum mechanics", confirm: p.token },
      "browser",
    );
    expect(done).toMatchObject({ preview: false, files: 0 });
    expect(has("Physics/Quantum mechanics")).toBe(false);
    expect(has("Physics")).toBe(true);
  });

  it("previews a folder holding something hidden as blocked, and changes nothing in it", async () => {
    await emptied();
    mkdirSync(join(vault, "Quantum mechanics/Inner"));
    writeFileSync(join(vault, "Quantum mechanics/Inner/.DS_Store"), "");
    mkdirSync(join(vault, "Quantum mechanics/.obsidian"));
    const p = await run("folder trash", { folder: "Quantum mechanics", preview: true }, "browser");
    expect(p.blocked).toMatch(/\.obsidian/);
    const e = await refusal(
      run("folder trash", { folder: "Quantum mechanics", confirm: p.token }, "browser"),
    );
    expect(String(e.message)).toMatch(/\.obsidian/);
    // Checked whole before anything goes: Finder's file and the empty folder inside are still there.
    expect(has("Quantum mechanics/Inner/.DS_Store")).toBe(true);
    expect(has("Quantum mechanics/.obsidian")).toBe(true);
  });

  it("refuses a wrong token, and a note that arrived after the preview, with nothing removed", async () => {
    await emptied();
    const p = await run("folder trash", { folder: "Quantum mechanics", preview: true }, "browser");
    await expect(
      run("folder trash", { folder: "Quantum mechanics", confirm: "empty:0" }, "browser"),
    ).rejects.toThrow(/changed since it was shown/);
    expect(has("Quantum mechanics")).toBe(true);
    put("Quantum mechanics/Spin.md", "# Spin\n");
    await expect(
      run("folder trash", { folder: "Quantum mechanics", confirm: p.token }, "browser"),
    ).rejects.toThrow();
    expect(has("Quantum mechanics/Spin.md")).toBe(true);
  });

  it("never takes a link to an empty folder, or another spelling, for the folder", async () => {
    mkdirSync(join(vault, "Real"));
    symlinkSync(join(vault, "Real"), join(vault, "Linked"));
    const outside = mkdtempSync(join(tmpdir(), "pompom-outside-"));
    symlinkSync(outside, join(vault, "Away"));
    try {
      for (const folder of ["Linked", "Away"]) {
        await expect(run("folder view", { path: folder })).rejects.toThrow();
        await expect(run("folder trash", { folder })).rejects.toThrow();
      }
      expect(has("Linked")).toBe(true);
      expect(existsSync(outside)).toBe(true);
      // The disk's spelling only, on a disk that ignores case.
      await expect(run("folder view", { path: "REAL" })).rejects.toThrow(/No folder/);
      expect((await run("folder view", { path: "Real" })).notes).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("never removes Pompom's own folders, empty or not", async () => {
    mkdirSync(join(vault, "Daily"), { recursive: true });
    await expect(run("folder trash", { folder: "Daily" })).rejects.toThrow();
    expect(has("Daily")).toBe(true);
  });

  it("keeps a folder holding a hidden file other than .DS_Store, naming it", async () => {
    await emptied();
    writeFileSync(join(vault, "Quantum mechanics/.notes"), "mine");
    const e = await refusal(run("folder trash", { folder: "Quantum mechanics" }));
    expect(String(e.message)).toMatch(/\.notes/);
    expect(has("Quantum mechanics/.notes")).toBe(true);
  });
});

describe("folder new", () => {
  it("makes a folder with its first note, and never over a folder that exists", async () => {
    const r = await run("folder new", { folder: "Ideas/Robots", name: "First" });
    expect(r.path).toBe("Ideas/Robots/First.md");
    expect(read("Ideas/Robots/First.md")).toMatch(/^---\nid: /);
    const sameCase = has("ideas/robots");
    await expect(run("folder new", { folder: "ideas/robots" })).rejects.toThrow(
      sameCase ? /already/ : /"ideas" is named "Ideas" on disk; use that name/,
    );
    await expect(run("folder new", { folder: "Ideas/Robots", name: "Again" })).rejects.toThrow(
      /already/,
    );
  });

  it("gives new folders names every system can open (D7)", async () => {
    for (const folder of ["CON", "Ideas/Aux", "Ideas."])
      await expect(run("folder new", { folder }), folder).rejects.toThrow(
        process.platform === "win32"
          ? /Windows keeps|Windows cannot open|end with a dot/
          : /Windows keeps|end with a dot/,
      );
    expect(has("Ideas")).toBe(false);
    put("Projects/a.md", "a\n");
    await expect(run("folder rename", { folder: "Projects", name: "nul" })).rejects.toThrow(
      /cannot be "nul"/,
    );
    await expect(run("folder move", { folder: "Projects", to: "Lpt1" })).rejects.toThrow(
      process.platform === "win32" ? /Windows cannot open/ : /cannot be "Lpt1"/,
    );
    expect(has("Projects/a.md")).toBe(true);
  });

  it("with --preview makes nothing", async () => {
    const r = await run("folder new", { folder: "Ideas", preview: true });
    expect(r.preview).toBe(true);
    expect(r.path).toBe("Ideas/Untitled.md");
    expect(has("Ideas")).toBe(false);
  });

  it("refuses names links cannot carry and hidden or trash places", async () => {
    for (const folder of ["a#b", ".git/x", ".trash/x", "a/../b", "a|b"])
      await expect(run("folder new", { folder }), folder).rejects.toThrow();
  });
});

describe("folder rename", () => {
  it("renames every note in it, keeps every link reaching them, and is one undo", async () => {
    projects();
    const before = snapshot();
    const r = await run("folder rename", { folder: "Projects", name: "Work" });
    expect(r.preview).toBe(false);
    expect(r.notes).toBe(4);
    expect(r.files).toBe(5);
    expect(has("Projects")).toBe(false);
    expect(read("Work/Robot.md")).toContain("[Plan](./Plan.md)");
    expect(read("Work/Sub/Deep.md")).toContain("[Plan](../Plan.md)");
    expect(has("Work/diagram.png")).toBe(true);
    // A link by name or by path keeps reaching its note, in the shortest form that does.
    expect(read("Journal.md")).toContain("[[Gripper|the gripper]]");
    expect(read("Other/Elsewhere.md")).toContain("(../Work/Robot.md)");
    // The links keep reaching the same notes, by the index of the vault as it is now.
    const links = await run("links", { note: "Journal" });
    expect(JSON.stringify(links)).toContain("Work/Robot.md");

    await run("change undo", { id: r.change });
    expect(snapshot()).toEqual(before);
    expect(has("Work")).toBe(false);
  });

  it("with --preview lists every note, link and pin and changes nothing", async () => {
    projects();
    await run("pin add", { path: "Projects/Robot.md" });
    await run("pin add", { path: "Projects" });
    const before = snapshot();
    const r = await run("folder rename", { folder: "Projects", name: "Work", preview: true });
    expect(r.preview).toBe(true);
    expect(r.to).toBe("Work");
    expect(r.notes).toBe(4);
    expect(r.links).toBeGreaterThanOrEqual(2);
    expect(r.updated.map((u: any) => u.path)).toContain("Journal.md");
    expect(r.pins.map((p: any) => p.to).sort()).toEqual(["Work", "Work/Robot.md"]);
    expect(r.blocked).toBeNull();
    expect(snapshot()).toEqual(before);
    // A new pin goes first in its run.
    expect(readPins(new Vault(vault)).public).toEqual(["Projects", "Projects/Robot.md"]);
  });

  it("moves the pins with the folder, in the same change", async () => {
    projects();
    await run("pin add", { path: "Projects" });
    await run("pin add", { path: "Projects/Robot.md" });
    await run("folder rename", { folder: "Projects", name: "Work" });
    expect(readPins(new Vault(vault)).public.sort()).toEqual(["Work", "Work/Robot.md"]);
  });

  it("refuses Pompom's own folders, a taken name and a name a link cannot carry", async () => {
    projects();
    put("Daily/2026-10-15.md", "today\n");
    put("Inbox/x.md", "x\n");
    for (const folder of ["Daily", "Inbox", "daily"]) {
      const e = await refusal(run("folder rename", { folder, name: "Other" }));
      expect(e.message, folder).toMatch(/made by Pompom/);
    }
    const taken = await refusal(run("folder rename", { folder: "Projects", name: "Other" }));
    expect(taken.code).toBe("name_taken");
    expect(taken.data.name).toBe("Other 2");
    await expect(run("folder rename", { folder: "Projects", name: "a/b" })).rejects.toThrow();
    // Nothing takes a name Pompom keeps for itself.
    await expect(run("folder rename", { folder: "Projects", name: "Agents" })).rejects.toThrow(
      /keeps for its own/,
    );
    expect(has("Projects/Robot.md")).toBe(true);
  });

  it("allows folders inside Pompom's own folders", async () => {
    put("Inbox/Sorted/a.md", "a\n");
    await run("folder rename", { folder: "Inbox/Sorted", name: "Filed" });
    expect(has("Inbox/Filed/a.md")).toBe(true);
    expect(has("Inbox/Sorted")).toBe(false);
  });

  it("leaves no empty folder behind, not even one holding only a .DS_Store", async () => {
    projects();
    put("Projects/.DS_Store", "x");
    put("Projects/Empty/.keep-nothing-visible", "");
    rmSync(join(vault, "Projects/Empty/.keep-nothing-visible"));
    await run("folder rename", { folder: "Projects", name: "Work" });
    expect(has("Projects")).toBe(false);
    expect(has("Work/Empty")).toBe(false);
  });
});

describe("a change of case alone", () => {
  it("renames the folder through a temporary name inside one change, and one undo reverses it", async () => {
    projects();
    const r = await run("folder rename", { folder: "Projects", name: "projects" });
    expect(readdirSync(vault)).toContain("projects");
    expect(readdirSync(vault)).not.toContain("Projects");
    expect(read("projects/Robot.md")).toContain("[Plan](./Plan.md)");
    expect(readdirSync(vault).filter((n) => n.includes("pompom-case"))).toEqual([]);
    // Links by path to the old spelling still reach the notes (names ignore case).
    expect(read("Journal.md")).toContain("[[Projects/Robot]]");
    await run("change undo", { id: r.change });
    expect(readdirSync(vault)).toContain("Projects");
    expect(readdirSync(vault)).not.toContain("projects");
  });

  it("works when the folder holds an empty subfolder", async () => {
    projects();
    mkdirSync(join(vault, "Projects", "Empty"));
    const r = await run("folder rename", { folder: "Projects", name: "projects" });
    expect(readdirSync(vault)).toContain("projects");
    expect(readdirSync(vault)).not.toContain("Projects");
    await run("change undo", { id: r.change });
    expect(readdirSync(vault)).toContain("Projects");
  });

  it("is refused when hidden files in the folder would keep its old capitals", async () => {
    projects();
    put("Projects/.obsidian/app.json", "{}");
    await expect(run("folder rename", { folder: "Projects", name: "projects" })).rejects.toThrow(
      /hidden/,
    );
    expect(readdirSync(vault)).toContain("Projects");
  });
});

describe("folder move", () => {
  it("moves a folder into another, fixing relative links in and out", async () => {
    projects();
    put("Archive/Old.md", "old\n");
    const r = await run("folder move", { folder: "Projects", to: "Archive" });
    expect(r.to).toBe("Archive/Projects");
    expect(read("Archive/Projects/Sub/Deep.md")).toContain("[Plan](../Plan.md)");
    expect(JSON.stringify(await run("links", { note: "Journal" }))).toContain(
      "Archive/Projects/Robot.md",
    );
    await run("change undo", { id: r.change });
    expect(has("Projects/Robot.md")).toBe(true);
    expect(has("Archive/Projects")).toBe(false);
    expect(has("Archive/Old.md")).toBe(true);
  });

  it("moves a note's own relative links to notes outside the folder", async () => {
    put("A/Note.md", "[Other](../Other/X.md) and [[X]]\n");
    put("Other/X.md", "x\n");
    await run("folder move", { folder: "A", to: "Deep/Er" });
    expect(read("Deep/Er/A/Note.md")).toContain("[Other](../../../Other/X.md)");
  });

  it("refuses a folder moved into itself or below, and one already there", async () => {
    projects();
    await expect(run("folder move", { folder: "Projects", to: "Projects" })).rejects.toThrow(
      /into itself/,
    );
    await expect(run("folder move", { folder: "Projects", to: "projects/Sub" })).rejects.toThrow(
      /into itself/,
    );
    await expect(run("folder move", { folder: "Projects", to: "" })).rejects.toThrow(
      /already there/,
    );
    for (const own of ["Daily", "Private", "Agents"]) {
      put(`${own}/x.md`, "x\n");
      await expect(run("folder move", { folder: own, to: "Projects" }), own).rejects.toThrow(
        /made by Pompom/,
      );
    }
  });

  it("offers the next free name when the name is taken there", async () => {
    projects();
    put("Archive/Projects/x.md", "x\n");
    const e = await refusal(run("folder move", { folder: "Projects", to: "Archive" }));
    expect(e.code).toBe("name_taken");
    const r = await run("folder move", { folder: "Projects", to: "Archive", name: e.data.name });
    expect(r.to).toBe("Archive/Projects 2");
  });
});

describe("privacy, asked once for the whole folder", () => {
  function privateWork() {
    put("Work/A.md", "# A\n\nPublic.\n");
    put("Work/B.md", "# B\n\nAlso public.\n");
    put("Work/C.md", "---\ntags: [secret]\n---\n\nPrivate by its tag.\n");
  }

  it("moves a folder into Private at once, its preview naming every note that turns private (23 November 2026)", async () => {
    privateWork();
    const preview = await run("folder move", { folder: "Work", to: "Private", preview: true });
    expect(preview.becomesPrivate.sort()).toEqual(["Work/A.md", "Work/B.md"]);
    expect(preview.becomesPublic).toEqual([]);
    expect(has("Work/A.md")).toBe(true);

    const moved = await run("folder move", { folder: "Work", to: "Private" });
    expect(has("Private/Work/A.md")).toBe(true);
    // Nothing was asked, so the terminal's line says what is private now (Codex xhigh).
    const line = COMMANDS.find((c) => c.name === "folder move")?.format(moved as never);
    expect(line).toContain("2 files are now private: kept out of Ask Pompom and notifications.");
  });

  it("judges a picture by the notes that embed it, and counts notes and files apart", async () => {
    // Only a private note embeds this picture: it is private already, so entering Private asks nothing.
    put("Quiet/Secret.md", "---\ntags: [secret]\n---\n\n![[hidden.png]]\n");
    put("Quiet/hidden.png", "PNG");
    const quiet = await run("folder move", { folder: "Quiet", to: "Private", preview: true });
    expect(quiet.becomesPrivate).toEqual([]);
    await run("folder move", { folder: "Quiet", to: "Private" });
    expect(has("Private/Quiet/hidden.png")).toBe(true);

    // A public note embeds this one: the note and the picture both turn private, counted apart.
    put("Open/A.md", "# A\n\n![[shown.png]]\n");
    put("Open/shown.png", "PNG");
    const open = await run("folder move", { folder: "Open", to: "Private", preview: true });
    expect(open.becomesPrivate.sort()).toEqual(["Open/A.md", "Open/shown.png"]);
    // Moved back out, both are asked about, counted apart.
    await run("folder move", { folder: "Open", to: "Private" });
    const e = await refusal(run("folder move", { folder: "Private/Open", to: "" }));
    expect(e.message).toMatch(/1 note and 1 file in Private\/Open are no longer private/);
    // Where the words may go is named: Claude, through Ask Pompom (29 November 2026).
    expect(e.message).toContain(
      "their words may then be sent to Claude by Ask Pompom, and shown in notifications.",
    );
  });

  it("from a browser the acceptance is bound to the token the preview gave", async () => {
    put("Private/Work/A.md", "# A\n\nPrivate by its folder.\n");
    put("Private/Work/B.md", "# B\n\nAlso.\n");
    const p = await run(
      "folder move",
      { folder: "Private/Work", to: "", preview: true },
      "browser",
    );
    // Without the token a browser cannot accept.
    const e = await refusal(
      run("folder move", { folder: "Private/Work", to: "", privacy: "accept" }, "browser"),
    );
    expect(e.code).toBe("privacy_change");
    // A note changed after the question: the whole change is refused, nothing moves.
    put("Private/Work/B.md", "# B\n\nEdited since the question.\n");
    const stale = await refusal(
      run(
        "folder move",
        { folder: "Private/Work", to: "", privacy: "accept", confirm: p.token },
        "browser",
      ),
    );
    expect(stale.code).toBe("conflict");
    expect(has("Private/Work/A.md")).toBe(true);
    expect(has("Work")).toBe(false);
    // Asked again, it goes through.
    const again = await run(
      "folder move",
      { folder: "Private/Work", to: "", preview: true },
      "browser",
    );
    await run(
      "folder move",
      { folder: "Private/Work", to: "", privacy: "accept", confirm: again.token },
      "browser",
    );
    expect(has("Work/B.md")).toBe(true);
  });

  it("from a browser a move into Private needs the preview's token, and a stale one refuses", async () => {
    privateWork();
    const p = await run("folder move", { folder: "Work", to: "Private", preview: true }, "browser");
    const bare = await refusal(run("folder move", { folder: "Work", to: "Private" }, "browser"));
    expect(bare.code).toBe("refused");
    put("Work/B.md", "# B\n\nEdited since the preview.\n");
    const stale = await refusal(
      run("folder move", { folder: "Work", to: "Private", confirm: p.token }, "browser"),
    );
    expect(stale.code).toBe("conflict");
    expect(has("Private/Work")).toBe(false);
  });

  it("is refused if the private tags change between the question and the move", async () => {
    privateWork();
    const p = await run("folder move", { folder: "Work", to: "Private", preview: true }, "browser");
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, other]\n");
    const e = await refusal(
      run(
        "folder move",
        { folder: "Work", to: "Private", privacy: "accept", confirm: p.token },
        "browser",
      ),
    );
    expect(e.code).toBe("conflict");
    expect(has("Private/Work")).toBe(false);
  });

  it("asks before notes leave Private, but not for one that a private tag keeps private", async () => {
    put("Private/Old/A.md", "# A\n\nWas private.\n");
    put("Private/Old/C.md", "---\ntags: [secret]\n---\n\nStays private.\n");
    const e = await refusal(run("folder move", { folder: "Private/Old", to: "" }));
    expect(e.data.becomes).toBe("public");
    expect(e.message).toMatch(/1 note in Private\/Old is no longer private/);
    await run("folder move", { folder: "Private/Old", to: "", privacy: "accept" });
    expect(has("Old/A.md")).toBe(true);
  });

  it("treats a note whose privacy is unknown as private: leaving Private asks", async () => {
    put("Private/Old/A.md", "# A\n");
    put("Archive/x.md", "x\n");
    // The settings cannot be read, so which tags are private is not known.
    put("pompom.yaml", "version: 1\nprivate_tags: [unclosed\n");
    const e = await refusal(run("folder move", { folder: "Private/Old", to: "Archive" }));
    expect(e.code).toBe("privacy_change");
    expect(has("Private/Old/A.md")).toBe(true);
  });

  it("asks nothing for a move between public folders or within Private", async () => {
    privateWork();
    put("Private/X/a.md", "a\n");
    await run("folder move", { folder: "Work", to: "Elsewhere" });
    await run("folder move", { folder: "Private/X", to: "Private/Y" });
    expect(has("Elsewhere/Work/A.md")).toBe(true);
    expect(has("Private/Y/X/a.md")).toBe(true);
  });

  it("undoing a folder move from a browser needs the token the question gave", async () => {
    privateWork();
    const r = await run("folder move", { folder: "Work", to: "Private", privacy: "accept" });
    const e = await refusal(run("change undo", { id: r.change }, "browser"));
    expect(e.code).toBe("privacy_change");
    expect(e.data.token).toBeTruthy();
    // Accepting with no token, or one for something else, changes nothing.
    for (const confirm of [undefined, "nope"]) {
      const bad = await refusal(
        run("change undo", { id: r.change, privacy: "accept", confirm }, "browser"),
      );
      expect(bad.code).toBe("privacy_change");
    }
    expect(has("Private/Work/A.md")).toBe(true);
    await run("change undo", { id: r.change, privacy: "accept", confirm: e.data.token }, "browser");
    expect(has("Work/A.md")).toBe(true);
  });

  it("undoing a move judges privacy again", async () => {
    privateWork();
    const r = await run("folder move", { folder: "Work", to: "Private", privacy: "accept" });
    // Now private and public pins and notes: moving back makes notes public, so it asks.
    const e = await refusal(run("change undo", { id: r.change }));
    expect(e.code).toBe("privacy_change");
    await run("change undo", { id: r.change, privacy: "accept" });
    expect(has("Work/A.md")).toBe(true);
  });

  it("moves a pin to the private file when its folder turns private, never leaving it in pompom.yaml", async () => {
    privateWork();
    await run("pin add", { path: "Work" });
    expect(readPins(new Vault(vault)).public).toEqual(["Work"]);
    await run("folder move", { folder: "Work", to: "Private", privacy: "accept" });
    const pins = readPins(new Vault(vault));
    expect(pins.public).toEqual([]);
    expect(pins.private).toEqual(["Private/Work"]);
    expect(read("pompom.yaml")).not.toContain("Work");
  });
});

describe("note move and Private, from a browser", () => {
  it("from a browser the acceptance carries the token, and holds only for the note as asked about", async () => {
    put("Private/Plan.md", "# Plan\n\nPrivate.\n");
    const e = await refusal(run("note move", { note: "Private/Plan.md", folder: "" }, "browser"));
    expect(e.code).toBe("privacy_change");
    expect(e.data.token).toMatch(/^[0-9a-f]{32}$/);
    // Accepting without the token is not enough from a browser.
    const bare = await refusal(
      run("note move", { note: "Private/Plan.md", folder: "", privacy: "accept" }, "browser"),
    );
    expect(bare.code).toBe("privacy_change");
    // The note changed after the question: the old token does not hold.
    put("Private/Plan.md", "# Plan\n\nEdited since.\n");
    const stale = await refusal(
      run(
        "note move",
        { note: "Private/Plan.md", folder: "", privacy: "accept", confirm: e.data.token },
        "browser",
      ),
    );
    expect(stale.code).toBe("privacy_change");
    expect(has("Private/Plan.md")).toBe(true);
    const again = await refusal(
      run("note move", { note: "Private/Plan.md", folder: "" }, "browser"),
    );
    await run(
      "note move",
      { note: "Private/Plan.md", folder: "", privacy: "accept", confirm: again.data.token },
      "browser",
    );
    expect(has("Plan.md")).toBe(true);
  });

  it("from a browser a note moves into Private at once, with no question (23 November 2026)", async () => {
    put("Plan.md", "# Plan\n\nPublic.\n");
    await run("note move", { note: "Plan", folder: "Private" }, "browser");
    expect(has("Private/Plan.md")).toBe(true);
  });

  it("from the terminal, accepting still moves the note as it is when it runs", async () => {
    put("Plan.md", "# Plan\n");
    await run("note move", { note: "Plan", folder: "Private", privacy: "accept" });
    expect(has("Private/Plan.md")).toBe(true);
  });
});

describe("a confirmation is bound to the preview it came from", () => {
  it("refuses a trash confirmed with the token of an earlier preview, with no privacy question", async () => {
    put("Solo/A.md", "# A\n");
    const p = await run("folder trash", { folder: "Solo", preview: true });
    put("Solo/B.md", "# B\n");
    const e = await refusal(run("folder trash", { folder: "Solo", confirm: p.token }));
    expect(e.code).toBe("conflict");
    expect(has("Solo/A.md")).toBe(true);
    expect(has("Solo/B.md")).toBe(true);
    // The token of a fresh preview goes through.
    const q = await run("folder trash", { folder: "Solo", preview: true });
    await run("folder trash", { folder: "Solo", confirm: q.token });
    expect(has("Solo")).toBe(false);
  });

  it("holds for rename and move too, and a browser cannot go without one", async () => {
    put("Solo/A.md", "# A\n");
    put("Dest/D.md", "# D\n");
    const r = await run("folder rename", { folder: "Solo", name: "Duo", preview: true });
    const m = await run("folder move", { folder: "Solo", to: "Dest", preview: true });
    put("Solo/B.md", "# B\n");
    for (const [name, input] of [
      ["folder rename", { folder: "Solo", name: "Duo", confirm: r.token }],
      ["folder move", { folder: "Solo", to: "Dest", confirm: m.token }],
    ] as const)
      expect((await refusal(run(name, input, "browser"))).code, name).toBe("conflict");
    const bare = await refusal(run("folder trash", { folder: "Solo" }, "browser"));
    expect(bare.code).toBe("refused");
    expect(has("Solo/B.md")).toBe(true);
  });
});

describe("trashing a folder", () => {
  it("is one grouped deletion, one row in trash list, restored whole", async () => {
    projects();
    await run("pin add", { path: "Projects" });
    const before = snapshot();
    const t = await run("folder trash", { folder: "Projects" });
    expect(t.id).toMatch(/^\d{8}-\d{6}-[0-9a-z]{4}$/);
    expect(has("Projects")).toBe(false);
    expect(readPins(new Vault(vault)).public).toEqual([]);
    const manifest = read(`.trash/${t.id}/manifest.yaml`);
    expect(manifest).toContain("version: 2");
    expect(manifest).toContain("Projects/Sub/Deep.md");

    const list = await run("trash list", {});
    expect(list.deletions).toHaveLength(1);
    expect(list.deletions[0]).toMatchObject({
      id: t.id,
      path: "Projects",
      folder: true,
      files: 5,
      notes: 4,
      private: false,
    });
    const text = COMMANDS.find((c) => c.name === "trash list")?.format(list as never);
    expect(text).toContain("Projects, 4 notes");

    const back = await run("trash restore", { id: t.id });
    expect(back.path).toBe("Projects");
    // Everything is back, the pin too, so one undo of the trashing reverses all of it.
    expect(snapshot()).toEqual(before);
    expect(readPins(new Vault(vault)).public).toEqual(["Projects"]);
    expect(has(`.trash/${t.id}`)).toBe(false);
    expect((await run("trash list", {})).deletions).toEqual([]);
  });

  it("restores the pins it took, each on the side its privacy puts it", async () => {
    projects();
    put("Mixed/Open.md", "open\n");
    put("Mixed/Closed.md", "---\ntags: [secret]\n---\n\nclosed\n");
    await run("pin add", { path: "Mixed/Closed.md" });
    await run("pin add", { path: "Mixed/Open.md" });
    const t = await run("folder trash", { folder: "Mixed" });
    expect(readPins(new Vault(vault))).toEqual({ public: [], private: [] });
    await run("trash restore", { id: t.id });
    expect(readPins(new Vault(vault))).toEqual({
      public: ["Mixed/Open.md"],
      private: ["Mixed/Closed.md"],
    });
  });

  it("with --preview changes nothing", async () => {
    projects();
    const before = snapshot();
    const r = await run("folder trash", { folder: "Projects", preview: true });
    expect(r.preview).toBe(true);
    expect(r.notes).toBe(4);
    expect(snapshot()).toEqual(before);
    expect(has(".trash")).toBe(false);
  });

  it("one undo puts the folder back and takes the deletion out of the trash", async () => {
    projects();
    const before = snapshot();
    const t = await run("folder trash", { folder: "Projects" });
    await run("change undo", { id: t.change });
    expect(snapshot()).toEqual(before);
    expect((await run("trash list", {})).deletions).toEqual([]);
  });

  it("stops the whole restore, naming the paths, if one is taken", async () => {
    projects();
    const t = await run("folder trash", { folder: "Projects" });
    put("Projects/Plan.md", "a new plan\n");
    const e = await refusal(run("trash restore", { id: t.id }));
    expect(e.message).toMatch(/Projects\/Plan\.md exists again, so nothing from Projects/);
    expect(has("Projects/Robot.md")).toBe(false);
    expect(read("Projects/Plan.md")).toBe("a new plan\n");
    // Renamed out of the way, it restores.
    await run("note rename", { note: "Projects/Plan.md", name: "Other plan" });
    await run("trash restore", { id: t.id });
    expect(has("Projects/Robot.md")).toBe(true);
    expect(has("Projects/Plan.md")).toBe(true);
  });

  it("stops the restore when a path is in the way as a file, or a saved file is not what was saved", async () => {
    projects();
    const t = await run("folder trash", { folder: "Projects" });
    put("Projects", "a file where the folder was\n");
    await expect(run("trash restore", { id: t.id })).rejects.toThrow(/nothing from Projects/);
    rmSync(join(vault, "Projects"));
    writeFileSync(join(vault, `.trash/${t.id}/files/Projects/Plan.md`), "tampered");
    await expect(run("trash restore", { id: t.id })).rejects.toThrow(/not what was saved/);
    expect(has("Projects/Robot.md")).toBe(false);
  });

  it("keeps each file's own private flag, and judges it again under today's tags", async () => {
    put("Mixed/Open.md", "open\n");
    put("Mixed/Closed.md", "---\ntags: [secret]\n---\n\nclosed\n");
    const t = await run("folder trash", { folder: "Mixed" });
    const entries = read(`.trash/${t.id}/manifest.yaml`);
    expect(entries).toMatch(/path: Mixed\/Closed\.md\n\s+hash: [0-9a-f]+\n\s+private: true/);
    expect(entries).toMatch(/path: Mixed\/Open\.md\n\s+hash: [0-9a-f]+\n\s+private: false/);
    expect((await run("trash list", {})).deletions[0].private).toBe(true);
    // The tag stops being private meanwhile: putting the note back would publish it, so it asks.
    put("pompom.yaml", "version: 1\n");
    const e = await refusal(run("trash restore", { id: t.id }));
    expect(e.code).toBe("privacy_change");
    expect(has("Mixed")).toBe(false);
    await run("trash restore", { id: t.id, privacy: "accept" });
    expect(has("Mixed/Closed.md")).toBe(true);
  });

  it("is removed whole by purge after 30 days, and leaves older single deletions working", async () => {
    projects();
    put("Lone.md", "lone\n");
    const single = await run("note trash", { note: "Lone" });
    await ctx.finish(); // each change a checkpoint, as the CLI makes it: history holds them
    const group = await run("folder trash", { folder: "Projects" });
    await ctx.finish();
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW + 31 * 24 * 3600 * 1000 });
    const purge = COMMANDS.find((c) => c.name === "trash purge");
    expect(await purge?.run(ctx, {})).toEqual({ removed: 2, kept: [], failed: 0 });
    expect(has(`.trash/${group.id}`)).toBe(false);
    expect(has(`.trash/${single.id}`)).toBe(false);
  });

  it("refuses Pompom's own folders", async () => {
    put("Inbox/a.md", "a\n");
    await expect(run("folder trash", { folder: "Inbox" })).rejects.toThrow(/made by Pompom/);
    expect(has("Inbox/a.md")).toBe(true);
  });
});

describe("the limits", () => {
  const was = { ...LIMITS };
  afterEach(() => Object.assign(LIMITS, was));

  it("a folder over the note limit is blocked in its preview and refused when run", async () => {
    Object.assign(LIMITS, { notes: 3 });
    for (let i = 0; i < 5; i++) put(`Big/n${i}.md`, `n${i}\n`);
    const p = await run("folder rename", { folder: "Big", name: "Bigger", preview: true });
    expect(p.blocked).toMatch(/more than 3 notes.*Split it/);
    await expect(run("folder rename", { folder: "Big", name: "Bigger" })).rejects.toThrow(
      /Split it/,
    );
    expect(has("Big/n0.md")).toBe(true);
    expect((await run("folder trash", { folder: "Big", preview: true })).blocked).toMatch(/Split/);
  });

  it("a folder over the size limit is blocked", async () => {
    Object.assign(LIMITS, { bytes: 20 });
    put("Heavy/a.md", "x".repeat(30));
    const p = await run("folder rename", { folder: "Heavy", name: "Light", preview: true });
    expect(p.blocked).toMatch(/more than .* MB/);
  });

  it("a change that would rewrite too many links is blocked", async () => {
    Object.assign(LIMITS, { backlinks: 2 });
    put("Linked/Target.md", "t\n");
    for (let i = 0; i < 3; i++) put(`Refs/r${i}.md`, `[[Linked/Target]] [[Linked/Target]]\n`);
    const p = await run("folder rename", { folder: "Linked", name: "Moved", preview: true });
    expect(p.blocked).toMatch(/rewrite 6 links.*2/);
    await expect(run("folder rename", { folder: "Linked", name: "Moved" })).rejects.toThrow(
      /rewrite 6 links/,
    );
  });
});

describe("a crash in the middle of a folder change", () => {
  function crash(stop: string, command: string, input: Record<string, unknown>) {
    return spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--conditions=source",
        CHILD,
        "command",
        vault,
        join(dir, "cache"),
        stop,
        command,
        JSON.stringify(input),
      ],
      { encoding: "utf8", env: { ...process.env, POMPOM_HOME: join(dir, "home") } },
    );
  }

  it("is finished at the next start: every note moved, every link kept", {
    timeout: 60000,
  }, async () => {
    projects();
    const r = crash("op-2-done", "folder rename", { folder: "Projects", name: "Work" });
    expect(r.status).not.toBe(0);
    // Part-way: something has moved, something has not.
    const w = new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true });
    expect(w.needsYou()).toEqual([]);
    w.close();
    expect(has("Projects/Robot.md")).toBe(false);
    expect(has("Work/Robot.md")).toBe(true);
    expect(has("Work/Sub/Deep.md")).toBe(true);
    expect(read("Other/Elsewhere.md")).toContain("../Work/Robot.md");
  });

  it("is set aside, nothing lost, when a note changed meanwhile, and its notes stay held", {
    timeout: 60000,
  }, async () => {
    projects();
    crash("op-1-done", "folder rename", { folder: "Projects", name: "Work" });
    // Another app edits a note the change had not reached.
    writeFileSync(join(vault, "Journal.md"), "# Journal\n\nTheirs.\n");
    const w = new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true });
    const pending = w.needsYou();
    expect(pending).toHaveLength(1);
    expect(pending[0]?.reason).toMatch(/Renamed folder Projects to Work/);
    expect(read("Journal.md")).toContain("Theirs.");
    w.close();
  });
});

describe("a folder change set aside", () => {
  const crash = (stop: string, command: string, input: Record<string, unknown>) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--conditions=source",
        CHILD,
        "command",
        vault,
        join(dir, "cache"),
        stop,
        command,
        JSON.stringify(input),
      ],
      { encoding: "utf8", env: { ...process.env, POMPOM_HOME: join(dir, "home") } },
    );

  it("is set aside, not finished, when the private tags changed after it was judged", {
    timeout: 60000,
  }, async () => {
    projects();
    crash("op-1-done", "folder rename", { folder: "Projects", name: "Work" });
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, other]\n");
    const w = new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true });
    expect(w.needsYou()).toHaveLength(1);
    w.close();
  });

  it("is offered on Today, finished or put back, and its notes are unknown to outside clients meanwhile", {
    timeout: 60000,
  }, async () => {
    projects();
    put("Unrelated.md", "# Unrelated\n");
    crash("op-1-done", "folder rename", { folder: "Projects", name: "Work" });
    // The privacy settings change before the next start, which sets the change aside.
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, other]\n");
    new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true }).close();
    const pending = await run("change pending", {});
    expect(pending.pending).toHaveLength(1);
    expect(pending.pending[0].finish).toBe("Finish renaming Projects");
    // Every file the change touches, on either side of the half-made rename, is unknown.
    const index = ctx?.index();
    index?.sync();
    for (const path of ["Projects/Robot.md", "Work/Robot.md", "Journal.md"]) {
      expect(index?.privacyOf(path), path).toBe("unknown");
    }
    expect(index?.privacyOf("Unrelated.md")).toBe("public");
    const back = await run("change settle", { id: pending.pending[0].id, how: "put-back" });
    expect(back.settled).toBe(true);
    expect(has("Projects/Robot.md")).toBe(true);
    expect(read("Journal.md")).toContain("[[Projects/Robot]]");
    expect((await run("change pending", {})).pending).toEqual([]);
    ctx?.index().sync();
    expect(ctx?.index().privacyOf("Projects/Robot.md")).toBe("public");
  });
});

describe("restoring a grouped deletion keeps its privacy judgement", () => {
  const crash = (stop: string, command: string, input: Record<string, unknown>) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--conditions=source",
        CHILD,
        "command",
        vault,
        join(dir, "cache"),
        stop,
        command,
        JSON.stringify(input),
      ],
      { encoding: "utf8", env: { ...process.env, POMPOM_HOME: join(dir, "home") } },
    );
  const mixed = () => {
    put("Mixed/Open.md", "open\n");
    put("Mixed/Closed.md", "---\ntags: [secret]\n---\n\nclosed\n");
  };

  it("asks, bound to the manifest, when undoing the trash of a note that was private", async () => {
    mixed();
    const t = await run("folder trash", { folder: "Mixed" });
    // The tag stops being private meanwhile: the text alone, in the trash, looks public both ways.
    put("pompom.yaml", "version: 1\n");
    const e = await refusal(run("change undo", { id: t.change }, "browser"));
    expect(e.code).toBe("privacy_change");
    expect(e.data.token).toBeTruthy();
    expect(has("Mixed")).toBe(false);
    const bad = await refusal(
      run("change undo", { id: t.change, privacy: "accept", confirm: "nope" }, "browser"),
    );
    expect(bad.code).toBe("privacy_change");
    await run("change undo", { id: t.change, privacy: "accept", confirm: e.data.token }, "browser");
    expect(has("Mixed/Closed.md")).toBe(true);
  });

  it("sets a restore aside after a crash when the private tags changed", {
    timeout: 60000,
  }, async () => {
    mixed();
    const t = await run("folder trash", { folder: "Mixed" });
    ctx?.close();
    ctx = undefined;
    crash("op-0-done", "trash restore", { id: t.id });
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, other]\n");
    const w = new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true });
    expect(w.needsYou()).toHaveLength(1);
    w.close();
  });

  it("sets the undo of a note's trash aside after a crash when the private tags changed", {
    timeout: 60000,
  }, async () => {
    put("Lone.md", "lone\n");
    await run("note trash", { note: "Lone.md" });
    const id = (await run("change list", {})).changes.find((c: any) => c.kind === "trash").id;
    ctx?.close();
    ctx = undefined;
    crash("reversing", "change undo", { id });
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, other]\n");
    const w = new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true });
    expect(w.needsYou()).toHaveLength(1);
    w.close();
  });
});

describe("a crash between a move and its record", () => {
  it("is put back whole, not reported put back with a file left moved", {
    timeout: 60000,
  }, async () => {
    projects();
    const r = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--conditions=source",
        CHILD,
        "command",
        vault,
        join(dir, "cache"),
        "renamed:Projects/Robot.md",
        "folder rename",
        JSON.stringify({ folder: "Projects", name: "Work" }),
      ],
      { encoding: "utf8", env: { ...process.env, POMPOM_HOME: join(dir, "home") } },
    );
    expect(r.status).not.toBe(0);
    // The settings change, so the next start sets the change aside instead of finishing it.
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, other]\n");
    new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true }).close();
    expect(has("Work/Robot.md")).toBe(true);
    const pending = await run("change pending", {});
    expect(pending.pending).toHaveLength(1);
    const back = await run("change settle", { id: pending.pending[0].id, how: "put-back" });
    expect(back.settled).toBe(true);
    expect(has("Projects/Robot.md")).toBe(true);
    expect(has("Work/Robot.md")).toBe(false);
    expect((await run("change pending", {})).pending).toEqual([]);
  });
});

describe("a change of case set aside mid-way", () => {
  it("keeps the temporary names held and out of the index", {
    timeout: 60000,
  }, async () => {
    put("Projects/Plan.md", "# Plan\n");
    put("Projects/Secret.md", "---\ntags: [secret]\n---\n\nsecret words\n");
    const r = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--conditions=source",
        CHILD,
        "command",
        vault,
        join(dir, "cache"),
        "renamed:Projects/Secret.md",
        "folder rename",
        JSON.stringify({ folder: "Projects", name: "projects" }),
      ],
      { encoding: "utf8", env: { ...process.env, POMPOM_HOME: join(dir, "home") } },
    );
    expect(r.status).not.toBe(0);
    const staged = readdirSync(vault).filter((n) => n.includes("pompom-case"));
    expect(staged).toHaveLength(1);
    // The private tag is removed meanwhile: the change is set aside, and the note is public text.
    put("pompom.yaml", "version: 1\n");
    new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true }).close();
    expect(has(`${staged[0]}/Secret.md`)).toBe(true);
    const index = (await run("change pending", {})) && ctx?.index();
    index?.sync();
    for (const path of [`${staged[0]}/Secret.md`, `${staged[0]}/Plan.md`])
      expect(index?.privacyOf(path), path).not.toBe("public");
    // The temporary names are not part of the vault until the change is settled.
    expect(index?.db.prepare("select 1 from files where path like '%pompom-case%'").get()).toBe(
      undefined,
    );
  });
});

describe("a folder of the user's named like a temporary case folder (Codex)", () => {
  it("is indexed like any folder: only the journal's own temporary folders are kept out", async () => {
    put("Archive.pompom-case-2026/Old plan.md", "# Old plan\n");
    const index = (await run("change pending", {})) && ctx?.index();
    index?.sync();
    expect(
      index?.db
        .prepare("select 1 from files where path = 'Archive.pompom-case-2026/Old plan.md'")
        .get(),
    ).toBeTruthy();
    index?.syncPaths(["Archive.pompom-case-2026/Old plan.md"]);
    expect(
      index?.db
        .prepare("select 1 from files where path = 'Archive.pompom-case-2026/Old plan.md'")
        .get(),
    ).toBeTruthy();
  });
});

describe("outside clients", () => {
  it("cannot run any folder command: not without the Private grant, and never as a guest", async () => {
    projects();
    for (const c of [folderNew, folderRename, folderMove, folderTrash]) {
      expect(c.clients).toEqual(["cli", "browser"]);
      expect(c.guest).toBeUndefined();
      expect(c.scoped).toBeUndefined();
      expect(c.noNoteData).toBeUndefined();
    }
    put("Private/Secret/A.md", "secret\n");
    const c = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      for (const [command, input] of [
        [folderRename, { folder: "Private/Secret", name: "X" }],
        [folderMove, { folder: "Projects", to: "Private" }],
        [folderTrash, { folder: "Private/Secret", preview: true }],
        [folderNew, { folder: "Private/New" }],
      ] as const) {
        const e = await refusal(
          runForClient(command as never, c, (command as any).input.parse(input)),
        );
        expect(e.message, command.name).toMatch(/Private notes/);
        // The refusal names nothing from any note.
        expect(e.message).not.toMatch(/Secret/);
      }
      expect(has("Private/Secret/A.md")).toBe(true);
      expect(has("Projects/Robot.md")).toBe(true);
    } finally {
      c.close();
    }
  });
});

describe("file path", () => {
  it("gives a note's or folder's full path on this computer, inside the vault's path rules", async () => {
    put("Projects/Plan.md", "# Plan\n");
    const note = await run("file path", { path: "Projects/Plan.md" });
    expect(note.path).toBe("Projects/Plan.md");
    expect(isAbsolute(note.onDisk)).toBe(true);
    expect(realpathSync(note.onDisk)).toBe(realpathSync(join(vault, "Projects", "Plan.md")));
    const folder = await run("file path", { path: "Projects/" });
    expect(realpathSync(folder.onDisk)).toBe(realpathSync(join(vault, "Projects")));
    await expect(run("file path", { path: "../outside" })).rejects.toThrow();
    await expect(run("file path", { path: ".git" })).rejects.toThrow();
    await expect(run("file path", { path: "Nothing.md" })).rejects.toThrow(/nothing at Nothing.md/);
  });
});

describe("file reveal", () => {
  it("reveals a *.app folder in the file manager", async () => {
    put("Tool.app/Contents/a.md", "# A\n");
    const r = await run("file reveal", { path: "Tool.app", preview: true });
    if (process.platform === "linux") expect(r.command).toBe(`xdg-open ${join(vault, "Tool.app")}`);
    else if (process.platform === "win32") expect(r.command).toMatch(/explorer\.exe .*Tool\.app$/);
    else expect(r.command).toMatch(/^open -R /);
  });
  it("names what it would open, keeps to the vault's path rules, and opens nothing in a preview", async () => {
    put("Projects/Plan.md", "# Plan\n");
    const note = await run("file reveal", { path: "Projects/Plan.md", preview: true });
    expect(note.opened).toBe(false);
    if (process.platform === "linux")
      expect(note.command).toBe(`xdg-open ${join(vault, "Projects")}`);
    else expect(note.command).toContain("Plan.md");
    const folder = await run("file reveal", { path: "Projects", preview: true });
    expect(folder.command).toContain("Projects");
    await expect(run("file reveal", { path: "../outside", preview: true })).rejects.toThrow();
    await expect(run("file reveal", { path: ".git", preview: true })).rejects.toThrow();
    await expect(run("file reveal", { path: "Nothing", preview: true })).rejects.toThrow();
  });
  it("uses each system's own file manager", () => {
    expect(revealCommand("darwin", "/v/a.md", false)).toEqual(["open", ["-R", "/v/a.md"]]);
    // A folder that is an app or a package is shown, never launched.
    expect(revealCommand("darwin", "/v/Tool.app", true)).toEqual(["open", ["-R", "/v/Tool.app"]]);
    expect(revealCommand("darwin", "/v/d", true)).toEqual(["open", ["-R", "/v/d"]]);
    // The switch and the path are two arguments, so a path with spaces reaches explorer whole.
    expect(revealCommand("win32", "C:\\My Vault\\a.md", false)[1]).toEqual([
      "/select,",
      "C:\\My Vault\\a.md",
    ]);
    expect(revealCommand("linux", "/v/a.md", false)).toEqual(["xdg-open", ["/v"]]);
    expect(revealCommand("linux", "/v/d", true)).toEqual(["xdg-open", ["/v/d"]]);
  });
});

describe("folder icons follow (docs/icons-plan.md, section 3, step 7a)", () => {
  const ICONS = "Private/folder-icons.yaml";
  const iconOf = async (folder: string) => (await run("folder icon", { folder })).icon;

  it("a rename and a move carry the folder's icon and its subfolders', and Undo takes them back", async () => {
    projects();
    await run("folder icon", { folder: "Projects", set: "🚀" });
    await run("folder icon", { folder: "projects/sub", set: "🌱" });
    // Written with the folder's own spelling.
    expect(read(ICONS)).toBe("Projects: 🚀\nProjects/Sub: 🌱\n");
    const r = await run("folder rename", { folder: "Projects", name: "Work" });
    expect(read(ICONS)).toBe("Work: 🚀\nWork/Sub: 🌱\n");
    expect(await iconOf("Work")).toBe("🚀");
    expect(await iconOf("Work/Sub")).toBe("🌱");
    await run("change undo", { id: r.change });
    expect(await iconOf("Projects")).toBe("🚀");
    expect(await iconOf("Projects/Sub")).toBe("🌱");
    const m = await run("folder move", { folder: "Projects", to: "Other" });
    expect(await iconOf("Other/Projects")).toBe("🚀");
    expect(await iconOf("Other/Projects/Sub")).toBe("🌱");
    // Undo of a move that kept the name: the folder's own icon, not its parent's.
    await run("change undo", { id: m.change });
    expect(await iconOf("Projects")).toBe("🚀");
    expect(await iconOf("Other")).toBeNull();
  });

  it("Undo of a move into a brand-new folder keeps the icons around the folder it brings back", async () => {
    projects();
    put("Projects/Garden/Bed.md", "# Bed\n");
    put("Projects/Shed/Tool.md", "# Tool\n");
    await run("folder icon", { folder: "Projects", set: "🚀" });
    await run("folder icon", { folder: "Projects/Garden", set: "🌱" });
    await run("folder icon", { folder: "Projects/Shed", set: "🔧" });
    const m = await run("folder move", { folder: "Projects/Garden", to: "Archive" });
    expect(await iconOf("Archive/Garden")).toBe("🌱");
    await run("change undo", { id: m.change });
    expect(await iconOf("Projects/Garden")).toBe("🌱");
    expect(await iconOf("Projects")).toBe("🚀");
    expect(await iconOf("Projects/Shed")).toBe("🔧");
  });

  it("Undo of a folder's move into a folder with its own icon leaves the parent's icon as it was (Codex's review)", async () => {
    put("Lone/Garden/Bed.md", "# Bed\n");
    await run("folder icon", { folder: "Lone", set: "🚀" });
    const m = await run("folder move", { folder: "Lone/Garden", to: "Archive" });
    await run("folder icon", { folder: "Archive", set: "📦" });
    await run("change undo", { id: m.change });
    expect(has("Lone/Garden/Bed.md")).toBe(true);
    expect(await iconOf("Lone")).toBe("🚀");
  });

  it("refuses an icon for a folder the index still lists but the disk no longer has (Codex's review)", async () => {
    put("Gone/Note.md", "# Note\n");
    await run("folder icon", { folder: "Gone" });
    rmSync(join(vault, "Gone"), { recursive: true, force: true });
    await expect(run("folder icon", { folder: "Gone", set: "🚀" })).rejects.toThrow(
      'No folder called "Gone".',
    );
    expect(has(ICONS)).toBe(false);
  });

  it("a folder's path is taken as given, spaces and all, and matched by its Unicode form", async () => {
    put("Work/a.md", "# a\n");
    put(" Work/b.md", "# b\n");
    put("Café/c.md", "# c\n");
    await run("folder icon", { folder: " Work", set: "🌱" });
    expect(read(ICONS)).toBe('" Work": 🌱\n');
    expect(await iconOf("Work")).toBeNull();
    await run("folder icon", { folder: "Cafe\u0301", set: "☕" });
    expect(await iconOf("CAFÉ")).toBe("☕");
  });

  it("Undo goes by the folder the change named: a parent of the same name elsewhere is never read as renamed (Codex's recheck)", async () => {
    put("A/Projects/Garden/n.md", "# n\n");
    await run("folder icon", { folder: "A/Projects", set: "🚀" });
    await run("folder icon", { folder: "A/Projects/Garden", set: "🌱" });
    put("B/Projects/keep.md", "# keep\n");
    const m = await run("folder move", { folder: "A/Projects/Garden", to: "B/Projects" });
    rmSync(join(vault, "B/Projects/keep.md"));
    await run("folder icon", { folder: "B/Projects", set: "📦" });
    await run("change undo", { id: m.change });
    expect(await iconOf("A/Projects")).toBe("🚀");
    expect(await iconOf("A/Projects/Garden")).toBe("🌱");
  });

  it("Undo leaves a subfolder's icon with a folder made after the move, which stays (Codex's recheck)", async () => {
    put("Ren3/n.md", "# n\n");
    await run("folder icon", { folder: "Ren3", set: "🚀" });
    const r = await run("folder rename", { folder: "Ren3", name: "Ren4" });
    put("Ren4/New/m.md", "# m\n");
    await run("folder icon", { folder: "Ren4/New", set: "🌱" });
    await run("change undo", { id: r.change });
    expect(has("Ren3/n.md")).toBe(true);
    expect(await iconOf("Ren3")).toBe("🚀");
    expect(await iconOf("Ren4/New")).toBe("🌱");
  });

  it("Undo of a move that also renamed brings the icon back (Codex's recheck)", async () => {
    put("Lone2/n.md", "# n\n");
    put("Archive2/a.md", "# a\n");
    await run("folder icon", { folder: "Lone2", set: "🚀" });
    const m = await run("folder move", { folder: "Lone2", to: "Archive2", name: "Work" });
    expect(await iconOf("Archive2/Work")).toBe("🚀");
    await run("change undo", { id: m.change });
    expect(await iconOf("Lone2")).toBe("🚀");
  });

  it("Undo of a rename brings a subfolder's icon back though the old folder was made again (Codex's recheck)", async () => {
    put("Ren/Sub/n.md", "# n\n");
    await run("folder icon", { folder: "Ren/Sub", set: "🌱" });
    const r = await run("folder rename", { folder: "Ren", name: "Ren2" });
    put("Ren/Other.md", "# other\n");
    await run("change undo", { id: r.change });
    expect(await iconOf("Ren/Sub")).toBe("🌱");
  });

  it("a rename that changes only capitals keeps the icon", async () => {
    projects();
    await run("folder icon", { folder: "Projects", set: "🚀" });
    await run("folder rename", { folder: "Projects", name: "projects" });
    expect(read(ICONS)).toBe("projects: 🚀\n");
    expect(await iconOf("projects")).toBe("🚀");
  });

  it("a move goes ahead past a damaged icons file, which is left as it was", async () => {
    projects();
    put(ICONS, "Projects: 🚀\n  bad: [\n");
    const r = await run("folder rename", { folder: "Projects", name: "Work" });
    expect(has("Work/Robot.md")).toBe(true);
    expect(read(ICONS)).toBe("Projects: 🚀\n  bad: [\n");
    await run("change undo", { id: r.change });
    expect(has("Projects/Robot.md")).toBe(true);
  });

  it("a move goes ahead when the icons file cannot be written, and its Undo too", async () => {
    projects();
    await run("folder icon", { folder: "Projects", set: "🚀" });
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "cli" });
    const w = ctx.writer();
    const write = w.write.bind(w);
    w.write = ((req: any) => {
      if (req.path === ICONS) throw new Error("locked");
      return write(req);
    }) as typeof w.write;
    const rename = COMMANDS.find((c) => c.name === "folder rename");
    const r = (await rename?.run(
      ctx,
      rename.input.parse({ folder: "Projects", name: "Work" }),
    )) as any;
    expect(has("Work/Robot.md")).toBe(true);
    const undo = COMMANDS.find((c) => c.name === "change undo");
    await undo?.run(ctx, undo.input.parse({ id: r.change }));
    expect(has("Projects/Robot.md")).toBe(true);
    expect(read(ICONS)).toBe("Projects: 🚀\n");
  });

  it("the trash and a restore to the same place keep it; the entry is not touched", async () => {
    projects();
    await run("folder icon", { folder: "Projects", set: "🚀" });
    const t = await run("folder trash", { folder: "Projects" });
    expect(read(ICONS)).toBe("Projects: 🚀\n");
    await run("change undo", { id: t.change });
    expect(await iconOf("Projects")).toBe("🚀");
  });

  it("is refused to a terminal without access to Private, and lists for one with it", async () => {
    projects();
    await run("folder icon", { folder: "Projects", set: "🚀" });
    expect((await run("folder icon", {})).folders).toEqual([{ path: "Projects", icon: "🚀" }]);
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "cli" });
    const command = COMMANDS.find((c) => c.name === "folder icon");
    if (!command) throw new Error("no folder icon");
    const refused = await refusal(runForClient(command as never, ctx, command.input.parse({})));
    expect(String(refused?.message ?? refused)).not.toContain("🚀");
    expect(String(refused?.message ?? refused)).not.toContain("Projects");
  });

  it("follows moves with the emoji switch off; the command is refused then", async () => {
    projects();
    await run("folder icon", { folder: "Projects", set: "🚀" });
    ctx?.close();
    ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      now: NOW,
      client: "cli",
      features: { ...featuresAtStart(), emoji: false },
    });
    const rename = COMMANDS.find((c) => c.name === "folder rename");
    await rename?.run(ctx, rename.input.parse({ folder: "Projects", name: "Work" }));
    expect(read(ICONS)).toBe("Work: 🚀\n");
    const icon = COMMANDS.find((c) => c.name === "folder icon");
    await expect(
      (async () => icon?.run(ctx as Context, icon.input.parse({ folder: "Work" })))(),
    ).rejects.toThrow("The emoji piece is off.");
  });

  it("refuses a folder that is not there, and what is not one emoji", async () => {
    projects();
    await expect(run("folder icon", { folder: "Nope", set: "🚀" })).rejects.toThrow(
      'No folder called "Nope".',
    );
    await expect(run("folder icon", { folder: "Projects", set: "rocket" })).rejects.toThrow(
      "An icon is one emoji.",
    );
  });
});
