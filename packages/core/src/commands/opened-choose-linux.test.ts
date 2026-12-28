// `opened choose` off a Mac (docs/markdown-reader-step4-plan.md, part 2, "The dialog"): the system's
// file dialog for the user's own act only, one kind at a time, with Pompom's fixed words.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Chooser, PanelLimits } from "../opened/choose.ts";
import { FoundIds, type OnThisMac, PageLimits } from "../opened/find.ts";
import { makeGrant } from "../opened/grants.ts";
import { useMountInfo } from "../opened/volumes.ts";
import { NO_FILE_DIALOG } from "../platform/markdown-dialog.ts";
import { NoDialog } from "../platform/types.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { clearOfAutomounts } from "./opened-choose-command.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const system = vi.hoisted(() => ({ name: "linux" as "linux" | "win32" }));
vi.mock("../platform/platform.ts", async (original) => {
  const m = await original<typeof import("../platform/platform.ts")>();
  return { ...m, platform: () => m.platformFor(system.name) };
});

const ROOT_ONLY = () => "22 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw";
let dir: string;
let ctx: Context | undefined;
const asked: Parameters<Chooser>[0][] = [];
let answer: () => Promise<string | undefined> = async () => undefined;
const chooser: Chooser = async (o) => {
  asked.push(o);
  return answer();
};

async function choose(input: Record<string, unknown>, client: "browser" | "cli" = "browser") {
  ctx?.close();
  ctx = new Context({
    vault: join(dir, "vault"),
    cacheDir: join(dir, "cache"),
    client,
    cwd: dir,
    chooser,
    panelLimits: new PanelLimits(),
    pageLimits: new PageLimits(),
    show: async () => ({ shown: "tab" }),
  });
  const command = COMMANDS.find((c) => c.name === "opened choose");
  if (!command) throw new Error("no opened choose");
  return (await command.run(ctx, command.input.parse(input))) as Record<string, unknown>;
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-choose-linux-")));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  mkdirSync(join(dir, "vault"), { recursive: true });
  writeFileSync(join(dir, "vault", "pompom.yaml"), "version: 1\nid: 0123456789abcdef\n");
  asked.length = 0;
  answer = async () => undefined;
  system.name = process.platform === "win32" ? "win32" : "linux";
  // The kernel's mount list as a plain disk gives it, on any system the tests run on.
  useMountInfo(ROOT_ONLY);
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
  rmSync(dir, { recursive: true, force: true });
  useMountInfo(undefined);
});

test("Cmd-O shows the file dialog, titled for a Markdown file; the folder row a folder's", async () => {
  expect(await choose({})).toEqual({ opened: false });
  expect(await choose({ kind: "folder" })).toEqual({ opened: false });
  expect(asked).toEqual([
    { message: "Open a Markdown file", ifFree: true, kind: "file" },
    { message: "Open a folder", ifFree: true, kind: "folder" },
  ]);
});

test("Show pictures from this folder asks for a folder; a link out of a grant for a file (Codex review)", async () => {
  mkdirSync(join(dir, "project"), { recursive: true });
  writeFileSync(join(dir, "project", "Plan.md"), "# Plan\n");
  const file = makeGrant("0123456789abcdef", {
    kind: "file",
    path: join(dir, "project", "Plan.md"),
    by: "cli",
  }).grant;
  await choose({ grant: file.id });
  await choose({ grant: file.id, link: "Other.md" });
  expect(asked.map((a) => [a.kind, a.at])).toEqual([
    ["folder", join(dir, "project")],
    ["file", join(dir, "project")],
  ]);
});

test("a dropped file is asked for by name, as a file, with no search for it", async () => {
  await choose({ dropped: "README.md", kind: "folder" });
  expect(asked).toEqual([
    {
      message: "Choose “README.md” to open it in Pompom",
      ifFree: true,
      kind: "file",
      find: "README.md",
    },
  ]);
});

test("the terminal never gets a dialog off a Mac: it opens a path itself", async () => {
  await expect(choose({}, "cli")).rejects.toThrow(
    "On this computer, open a file from the terminal: pompom open <path>.",
  );
  expect(asked).toEqual([]);
});

test("where no dialog can be shown, the page is told how to open one from a terminal", async () => {
  answer = async () => {
    throw new NoDialog("none");
  };
  await expect(choose({})).rejects.toThrow(NO_FILE_DIALOG);
});

test("a refused answer stays refused, not a failure to show", async () => {
  const { CommandError } = await import("./registry.ts");
  answer = async () => {
    throw new CommandError("refused", "The dialog's answer was not one full path.");
  };
  await expect(choose({})).rejects.toThrow("The dialog's answer was not one full path.");
});

test("off a Mac only /net is the automounter's: a link into someone's home folder is followed", () => {
  // /net is a Unix automounter path, not a Windows drive path.
  if (process.platform !== "win32") expect(clearOfAutomounts("/net/host/notes/a.md")).toBe(false);
  expect(clearOfAutomounts(join(dir, "vault", "a.md"))).toBe(true);
  system.name = "win32";
  // On Windows a share would reach the network by being looked at; a drive's path is clear.
  expect(clearOfAutomounts("\\\\host\\share\\a.md")).toBe(false);
  expect(clearOfAutomounts("//host/share/a.md")).toBe(false);
  expect(clearOfAutomounts("C:\\Users\\person\\a.md")).toBe(true);
});

test.skipIf(process.platform === "win32")(
  "on Linux a place autofs would mount by being looked at is not clear, one mounted already is (Codex review)",
  () => {
    // An autofs home map: other people's homes are mounted when looked at; the current person's home is mounted.
    const homes = join(dir, "homes");
    mkdirSync(join(homes, "person"), { recursive: true });
    mkdirSync(join(homes, "other"), { recursive: true });
    useMountInfo(() =>
      [
        "22 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw",
        `40 22 0:50 / ${homes} rw - autofs auto.home rw`,
        `41 40 0:51 / ${join(homes, "person")} rw - nfs4 server:/home/person rw`,
      ].join("\n"),
    );
    try {
      expect(clearOfAutomounts(join(homes, "other", "a.md"))).toBe(false);
      expect(clearOfAutomounts(join(homes, "person", "a.md"))).toBe(true);
      // Walked past, the map's own folder mounts nothing; ended at, the dialog would list it, which
      // mounts a direct map (Codex recheck).
      expect(clearOfAutomounts(homes)).toBe(false);
      // A link into it is followed and caught.
      symlinkSync(join(homes, "other"), join(dir, "theirs"));
      expect(clearOfAutomounts(join(dir, "theirs", "a.md"))).toBe(false);
      // A mount list that cannot be read: nothing is looked at.
      useMountInfo(() => {
        throw new Error("unreadable");
      });
      expect(clearOfAutomounts(join(homes, "person", "a.md"))).toBe(false);
    } finally {
      useMountInfo(ROOT_ONLY);
    }
  },
);

test.runIf(process.platform === "linux")("on Linux a path under /home is clear", () => {
  useMountInfo(undefined);
  expect(clearOfAutomounts(join(homedir(), "a.md"))).toBe(true);
});

test.each(["linux", "win32"] as const)(
  "finding files by name, and asking macOS for its folders, are refused on %s before anything is searched",
  async (name) => {
    system.name = name;
    // As Pompom's own page with the server's finder, so only the system can be the reason.
    let searched = 0;
    const searching = async () => {
      searched++;
      return { found: [], more: false, spotlight: "ok" };
    };
    ctx = new Context({
      vault: join(dir, "vault"),
      cacheDir: join(dir, "cache"),
      client: "browser",
      pageSession: "s1",
      pageLimits: new PageLimits(),
      onThisMac: {
        finder: { find: searching },
        ids: new FoundIds(),
        guarded: { leftOut: async () => [], allow: searching },
      } as unknown as OnThisMac,
    });
    for (const [command, input] of [
      ["opened find", { words: "plan" }],
      ["opened allow-folders", {}],
    ] as const) {
      const c = COMMANDS.find((x) => x.name === command);
      if (!c) throw new Error(`no ${command}`);
      await expect(c.run(ctx, c.input.parse(input))).rejects.toThrow("works on a Mac only");
    }
    expect(searched).toBe(0);
  },
);
