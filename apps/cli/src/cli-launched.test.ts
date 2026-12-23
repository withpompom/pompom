// `pompom open --launched <path>…`, as a Linux desktop entry or the Windows file type starts it
// (docs/markdown-reader-step4-plan.md, part 2): each word one path, every error in the system's
// dialog, and the login service started only by a launch.
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { setGrant } from "../../../packages/core/src/privacy/grants.ts";
import { progressTo, runCli } from "./cli.ts";

/** The system the platform says it is, and what its login service does when asked to start. */
const state = vi.hoisted(() => ({
  system: "linux" as "linux" | "darwin" | "win32",
  starts: 0,
  startsServer: false,
  /** The user manager never answers the start. */
  hangs: false,
  /** The vaults whose services are installed. */
  installed: [] as string[],
}));

vi.mock("../../../packages/core/src/platform/platform.ts", async (original) => {
  const m = await original<typeof import("../../../packages/core/src/platform/platform.ts")>();
  return {
    ...m,
    platform: () => {
      const p = m.platformFor(state.system);
      return {
        ...p,
        // At the desktop, as a file manager's launch is.
        hasDesktop: () => true,
        service: {
          ...p.service,
          start: async () => {
            state.starts++;
            if (state.hangs) await new Promise(() => {});
            return state.startsServer;
          },
          vaults: async () => state.installed,
        },
      };
    },
  };
});

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-launched-test-"));
const vault = join(work, "vault");
const saved = {
  home: process.env.POMPOM_HOME,
  cache: process.env.POMPOM_CACHE,
  vault: process.env.POMPOM_VAULT,
};

beforeAll(() => {
  process.env.POMPOM_HOME = join(work, "home");
  process.env.POMPOM_CACHE = join(work, "cache");
  delete process.env.POMPOM_VAULT;
  cpSync(SAMPLE, vault, { recursive: true });
  const id = /^id: (\S+)$/m.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1];
  if (id) setGrant(id, "cli", true);
});
beforeEach(() => {
  state.system = process.platform === "win32" ? "win32" : "linux";
  state.starts = 0;
  state.startsServer = false;
  state.hangs = false;
  state.installed = [];
});
afterAll(() => {
  for (const [k, v] of [
    ["POMPOM_HOME", saved.home],
    ["POMPOM_CACHE", saved.cache],
    ["POMPOM_VAULT", saved.vault],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(work, { recursive: true, force: true });
});

/** Run as a launch would: the dialog's text kept, the error stream's lines kept apart. */
async function launch(...args: string[]) {
  let out = "";
  let err = "";
  const dialogs: string[] = [];
  const code = await runCli(
    args,
    { out: (t) => (out += `${t}\n`), err: (t) => (err += `${t}\n`) },
    {
      cwd: work,
      ask: async () => null,
      showError: async (text) => {
        dialogs.push(text);
        return true;
      },
    },
  );
  return { code, out, err, dialogs };
}

test("each word is one path: two stay two, and a path with a space stays one", async () => {
  const r = await launch(
    "open",
    "--launched",
    "--vault",
    vault,
    join(work, "My notes.md"),
    join(work, "other.md"),
  );
  expect(r.code).not.toBe(0);
  expect(r.dialogs).toEqual([
    "“My notes.md” was not opened. It is not there any more. 1 more was not opened either.",
  ]);
});

test("the error stream gets the code alone, never a path", async () => {
  const r = await launch("open", "--launched", "--vault", vault, join(work, "secret-name.md"));
  expect(r.err).not.toMatch(/secret-name/);
  expect(r.err.trim()).toMatch(/^not_found|^refused/);
  expect(r.out).toBe("");
});

test("no notebook yet is said in the dialog", async () => {
  const r = await launch("open", "--launched", join(work, "a.md"));
  expect(r.dialogs).toEqual(["Pompom has no notebook yet. Run pompom init in a terminal."]);
});

test("a file of the vault opened with no server and no service: said, and the service asked once", async () => {
  const note = join(vault, readdirFirstNote());
  const r = await launch("open", "--launched", "--vault", vault, note);
  expect(state.starts).toBe(1);
  expect(r.dialogs).toEqual([
    "Pompom is not running, and its login service is not installed. Run pompom start in a terminal.",
  ]);
});

test("a service asked to start that never brings the server up is said after 20 seconds", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  try {
    state.startsServer = true;
    const running = launch("open", "--launched", "--vault", vault, join(vault, readdirFirstNote()));
    await vi.advanceTimersByTimeAsync(21_000);
    const r = await running;
    expect(r.dialogs).toEqual([
      "Pompom's login service did not start it within 20 seconds. Run pompom doctor in a terminal to see why.",
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("a user manager that never answers the start is said within the same 20 seconds (Codex review)", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  try {
    state.hangs = true;
    const running = launch("open", "--launched", "--vault", vault, join(vault, readdirFirstNote()));
    await vi.advanceTimersByTimeAsync(20_500);
    const r = await running;
    expect(r.dialogs).toEqual([
      "Pompom's login service did not start it within 20 seconds. Run pompom doctor in a terminal to see why.",
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("a service installed that would not start is said as that, not as none (Codex review)", async () => {
  state.installed = [vault];
  const r = await launch("open", "--launched", "--vault", vault, join(vault, readdirFirstNote()));
  expect(r.dialogs).toEqual([
    "Pompom's login service could not start it. Run pompom doctor in a terminal to see why.",
  ]);
});

test("past 50 paths, the rest are left out and said", async () => {
  const paths = Array.from({ length: 51 }, (_, i) => join(work, `gone-${i}.md`));
  const r = await launch("open", "--launched", "--vault", vault, ...paths);
  expect(r.dialogs[0]).toMatch(/^“gone-0\.md” was not opened\. It is not there any more\. 49 more/);
  expect(r.dialogs[0]).toMatch(/at most 50 files at once, so 1 was left out\.$/);
});

test("a name in the dialog is made plain: no markup read, no direction changed, not too long", async () => {
  const name = `<i>x & \u202egnp.md${"a".repeat(200)}.md`;
  const r = await launch("open", "--launched", "--vault", vault, join(work, name));
  const text = r.dialogs[0] ?? "";
  expect(text).not.toMatch(/\u202e/);
  // The name is cut to 80 characters, the whole text to 400.
  expect([...text].length).toBeLessThanOrEqual(400);
  expect(text).toMatch(/^“<i>x & gnp\.mda+…” was not opened\./u);
});

test("a path past the longest kept is said as a launch not understood, never the schema's words", async () => {
  const r = await launch("open", "--launched", "--vault", vault, join(work, "a".repeat(20_000)));
  expect(r.dialogs).toEqual(["Pompom could not understand how it was started."]);
  expect(r.err).toBe("usage\n");
});

test("with no path, a launch opens Pompom, and with no service says so", async () => {
  const r = await launch("open", "--launched", "--vault", vault);
  expect(state.starts).toBe(1);
  expect(r.dialogs).toEqual([
    "Pompom is not running, and its login service is not installed. Run pompom start in a terminal.",
  ]);
});

test("--paths is not given with --launched", async () => {
  const r = await launch("open", "--launched", "--vault", vault, "--paths", '["/a.md"]');
  expect(r.code).toBe(2);
  expect(r.dialogs).toEqual(["Pompom could not understand how it was started."]);
});

test("refused on a Mac, where Finder goes through the Open app", async () => {
  state.system = "darwin";
  const r = await launch("open", "--launched", "--vault", vault, join(work, "a.md"));
  expect(r.code).toBe(4);
  expect(r.dialogs).toEqual(["On a Mac, Finder opens files through Pompom's Open app."]);
});

test("pompom open <path> at a terminal never starts the service, and keeps its words", async () => {
  const r = await launch("open", "--vault", vault, join(vault, readdirFirstNote()));
  expect(state.starts).toBe(0);
  expect(r.dialogs).toEqual([]);
  expect(r.code).toBe(0);
});

test("a terminal's open still refuses extra words after a path", async () => {
  const r = await launch("open", "--vault", vault, join(work, "a"), "b.md");
  expect(r.code).toBe(2);
  expect(r.err).toMatch(/Too many words for <path>/);
  expect(r.dialogs).toEqual([]);
});

/** A note at the vault's top. */
function readdirFirstNote(): string {
  return "Attention.md";
}

test("a launch's steps are never said on its error stream, which a desktop logs (Codex review)", () => {
  const said: string[] = [];
  const io = { err: (m: string) => said.push(m) };
  progressTo(io, false, true)("Not trusted in nss:/home/person/.pki/nssdb: refused");
  progressTo(io, true, false)("step");
  expect(said).toEqual([]);
  progressTo(io, false, false)("At a terminal, said.");
  expect(said).toEqual(["At a terminal, said."]);
});
