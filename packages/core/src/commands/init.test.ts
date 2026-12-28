// The whole first run: init asks where the vault goes and whether Pompom starts at login, makes the
// vault, installs the login service, and opens the browser signed in; run again, it changes nothing.
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DefaultApps, readDefaultApp } from "../opened/default-app.ts";
import { platform } from "../platform/platform.ts";
import { syncedBy } from "../search/cache.ts";
import { KeyringError, LOCKED, NoSecretsStore } from "../secrets/secret-service.ts";
import { Context, type ShellPowers } from "./context.ts";
import { init } from "./init.ts";
import { PlainError } from "./registry.ts";
import { restartCommand, startCommand, stopCommand } from "./service-commands.ts";

const mac = process.platform === "darwin";

let dir: string;
let cache: string;
let agents: string;
let launchctl: string;
let signIn: Server;
/** Where the stand-in server was asked to open a signed-in browser (the server opens it). */
let opened: string[];
/** The stand-in server is from before the sign-in fix: it answers with the link itself. */
let oldServer = false;
/** What the terminal itself started, for an older server's link. */
let spawned: string[][];
function signInAnswer(address: string): unknown {
  if (oldServer) return { url: `${address}/signin?code=once` };
  opened.push(address);
  return { opened: true, address };
}
let asked: string[];
/** How often the terminal was told a first notebook was made, so that it may greet. */
let greeted: number;
const saved: Record<string, string | undefined> = {};
const ENV = ["HOME", "POMPOM_HOME", "POMPOM_CACHE", "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"];

/**
 * A stand-in launchctl that keeps loaded labels in a file. Loading an agent "starts" Pompom: the
 * server record appears, naming this process and a socket that answers sign-in.
 */
function fakeLaunchctl(record: string): string {
  const loaded = join(dir, "loaded");
  writeFileSync(loaded, "");
  const script = join(dir, "launchctl.sh");
  writeFileSync(
    script,
    `#!/bin/sh
echo "$@" >> "${join(dir, "calls")}"
case "$1" in
  print) label="\${2##*/}"; if grep -qx "$label" "${loaded}"; then echo "	pid = ${process.pid}"; exit 0; else exit 113; fi ;;
  bootout) label="\${2##*/}"; grep -vx "$label" "${loaded}" > "${loaded}.new"; mv "${loaded}.new" "${loaded}" ;;
  bootstrap) basename "$3" .plist >> "${loaded}"; at=$(cat "${join(dir, "cache-at")}"); mkdir -p "$at"; cp "${record}" "$at/server.json" ;;
esac
`,
  );
  chmodSync(script, 0o755);
  return script;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-init-"));
  for (const k of ENV) saved[k] = process.env[k];
  // A home of the test's own, so the default folder and synced folders are never the real ones.
  process.env.HOME = join(dir, "home");
  mkdirSync(process.env.HOME);
  process.env.POMPOM_HOME = join(dir, "machine");
  // Pompom's folder of caches, of this test's own: an earlier vault's cache there means earlier use.
  process.env.POMPOM_CACHE = join(dir, "caches");
  for (const k of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]) delete process.env[k];
  cache = join(dir, "cache");
  agents = join(dir, "LaunchAgents");
  const socket = join(dir, "s.sock");
  signIn = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    // The Dock app's window copy told to quit, in the same list as launchctl's calls (2.7).
    if (req.url === "/control/window/quit") appendFileSync(join(dir, "calls"), "window quit\n");
    // Restarted in place (kickstart -k) once moved: from then on it serves HTTPS.
    let restarted = false;
    try {
      restarted = readFileSync(join(dir, "calls"), "utf8").includes("kickstart -k");
    } catch {
      restarted = false;
    }
    res.end(
      JSON.stringify(
        req.url === "/control/sign-in"
          ? signInAnswer(restarted ? "https://pompom-test.localhost:4747" : "http://127.0.0.1:4747")
          : req.url === "/control/https"
            ? { https: restarted, unsaved: false }
            : req.url === "/control/https/hold"
              ? { token: "test-restart-hold" }
              : {},
      ),
    );
  });
  await new Promise<void>((r) => signIn.listen(socket, r));
  const record = join(dir, "record.json");
  writeFileSync(
    record,
    JSON.stringify({ pid: process.pid, port: 4747, instance: "i", vault: "v", socket }),
  );
  launchctl = fakeLaunchctl(record);
  opened = [];
  spawned = [];
  oldServer = false;
  asked = [];
  greeted = 0;
});
afterEach(async () => {
  await new Promise((r) => signIn.close(r));
  for (const k of ENV)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  rmSync(dir, { recursive: true, force: true });
});

/** A shell whose questions are answered in turn; null when no one can be asked. */
function shell(answers: (string | null | Error)[] | null): ShellPowers {
  return {
    startServer: () => Promise.reject(new Error("init never starts a server itself")),
    selfCommand: () => ["/usr/local/bin/node", "/opt/pompom/main.js"],
    untilStopped: () => Promise.resolve(),
    firstNotebook: () => {
      greeted += 1;
    },
    ...(answers
      ? {
          ask: async (question: string, fallback: string) => {
            asked.push(question);
            const a = answers.shift();
            if (a instanceof Error) throw a;
            return a === "" ? fallback : (a ?? null);
          },
        }
      : {}),
  };
}

/** Run init; each vault keeps its own cache, as it would. */
async function run(
  answers: (string | null | Error)[] | null,
  input: Record<string, unknown> = {},
  cacheDir = cache,
  extra: Partial<ConstructorParameters<typeof Context>[0]> = {},
) {
  writeFileSync(join(dir, "cache-at"), cacheDir);
  const ctx = new Context({
    cacheDir,
    shell: shell(answers),
    service: { launchctl, agentsDir: agents, uid: 501 },
    ...extra,
  });
  try {
    return await init.run(ctx, init.input.parse(input));
  } finally {
    ctx.close();
  }
}

describe.skipIf(process.platform === "win32")("who can open a new vault (security card S4)", () => {
  const mode = (path: string) => statSync(path).mode & 0o777;
  const make = (path: string) => run(null, { path, service: false, open: false });

  it("a folder Pompom makes opens for this account alone; the folder above it as any other", async () => {
    const vault = join(dir, "Papers", "My notes");
    expect((await make(vault)).made).toBe(true);
    expect(mode(vault) & 0o077).toBe(0);
    expect(mode(vault) & 0o700).toBe(0o700);
    mkdirSync(join(dir, "Plain"));
    expect(mode(join(dir, "Papers"))).toBe(mode(join(dir, "Plain")));
  }, 30_000);

  it("an empty folder already there keeps the rights the user gave it", async () => {
    const vault = join(dir, "Shared");
    mkdirSync(vault);
    chmodSync(vault, 0o755);
    expect((await make(vault)).made).toBe(true);
    expect(mode(vault)).toBe(0o755);
  }, 30_000);
});

// Each test makes vaults and their history: slow when other suites run beside it.
describe.skipIf(!mac)("the whole first run", { timeout: 30_000 }, () => {
  it("asks for the folder and about starting at login, then opens Pompom signed in", async () => {
    const vault = join(dir, "My notes");
    const o = await run([vault, ""]);
    expect(greeted).toBe(1);
    expect(asked[0]).toMatch(/Where should your notes go/);
    expect(asked[1]).toMatch(
      /automatically whenever you turn on your computer\? It runs quietly in the background, so it is always ready in your browser\. Yes is recommended\.$/,
    );
    expect(o).toMatchObject({ vault, made: true, isDefault: true, startsAtLogin: true });
    expect(o.running).toBe(true);
    for (const f of ["Inbox", "Daily", "Private", "AGENTS.md", "pompom.yaml", ".git"])
      expect(existsSync(join(vault, f)), f).toBe(true);
    expect(readFileSync(join(vault, "AGENTS.md"), "utf8")).toContain(
      "## For agents\n\nAI tools working in this folder from outside Pompom: run `pompom guide` first.",
    );
    // Claude Code is sent to the same note, by a file that is no note (13 December 2026).
    expect(readFileSync(join(vault, ".claude", "CLAUDE.md"), "utf8")).toBe("@../AGENTS.md\n");
    expect(o.created).toContain(".claude/CLAUDE.md");
    // The service holds the port, and serves this vault.
    const plist = readFileSync(join(agents, readdirSync(agents)[0] as string), "utf8");
    expect(plist).toContain("<key>Sockets</key>");
    // The cache chosen for this vault is the one the service serves from (Codex).
    expect(plist).toContain(`<string>--cache-dir</string>\n    <string>${cache}</string>`);
    expect(plist).toContain(
      `<string>--vault</string>\n    <string>${realpathSync(vault)}</string>`,
    );
    // Signed in once: the server opened the browser, and no link came back to the terminal.
    expect(opened).toEqual(["http://127.0.0.1:4747"]);
    expect(o.opened).toBe("http://127.0.0.1:4747");
    expect(JSON.stringify(o)).not.toContain("code=once");
    // No early-software line on any system (8 December 2026: "drop it").
    expect(o.said.join("\n")).not.toMatch(/early software|Keep a backup/);
    expect(o.said.join("\n")).toMatch(/Import a copy from Settings/);
    expect(init.format(o)).toMatch(
      /Opened Pompom in your browser, at http:\/\/127\.0\.0\.1:4747\./,
    );
  });

  it("with a server from before the sign-in fix, opens its link as before, never printed", async () => {
    oldServer = true;
    const o = await run([join(dir, "Older"), ""], {}, cache, {
      spawnBrowser: (program, args) => spawned.push([program, ...args]),
    });
    expect(o.opened).toBe("http://127.0.0.1:4747");
    // The browser is given an owner-only page that forwards to the link, not the link.
    expect(spawned).toHaveLength(1);
    const page = spawned[0]?.at(-1) as string;
    expect(page).toMatch(/signin-[0-9a-f]+\.html$/);
    expect(spawned[0]?.join(" ")).not.toContain("code=once");
    expect(readFileSync(page, "utf8")).toContain("code=once");
    expect(statSync(page).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(o)).not.toContain("code=once");
  });

  it("moves to HTTPS before opening, and opens the new address once the server serves it", async () => {
    const vault = join(dir, "Notes");
    const map = new Map<string, string>();
    const held = new Set<string>();
    const said: string[] = [];
    const o = await run([vault, ""], {}, cache, {
      keychain: {
        get: async (a) => map.get(a) ?? null,
        getBytes: async () => null,
        set: async (a, v) => {
          map.set(a, Buffer.from(v).toString());
        },
        delete: async (a) => map.delete(a),
      },
      progress: (m) => said.push(m),
      https: {
        host: "pompom-test.localhost",
        // No Firefox here, whatever this Mac has: its restart line is another test's.
        firefox: false,
        trust: {
          stores: () => ["keychain:/test"],
          add: async (a) => {
            held.add(a.fingerprint);
            return { reached: ["keychain:/test"], failed: [] };
          },
          trusts: async (s) => held.has(s.authority.fingerprint),
          remove: async (_a, stores) => ({ removed: stores, left: [] }),
        },
      },
    });
    // A first setup: no tab is open yet, so nothing is asked after starting automatically, and
    // the move is said in one plain line, with no old address to forget.
    expect(asked.at(-1)).toMatch(/Start Pompom automatically/);
    expect(said.join("\n")).toMatch(
      /Next, macOS asks for your password to install Pompom's certificate, so your browser can trust Pompom's address, pompom-test\.localhost\. You type it into macOS's own password window; Pompom never sees it\./,
    );
    expect(said.join("\n")).not.toMatch(/bookmark/);
    expect(said.join("\n")).toMatch(
      /ever warns that Pompom's address is not safe, do not go past it/,
    );
    expect(readFileSync(join(dir, "calls"), "utf8")).toMatch(/kickstart -k gui\/501\//);
    expect(opened).toEqual(["https://pompom-test.localhost:4747"]);
    expect(o.opened).toBe("https://pompom-test.localhost:4747");
    const file = JSON.parse(readFileSync(join(dir, "machine", "https.json"), "utf8"));
    expect(file.state).toBe("moved");
  });

  describe("a keyring that cannot be asked", () => {
    /** A secrets store that never answers: the failure given, whatever is asked. */
    const failing = (error: Error) => {
      const fail = async () => {
        throw error;
      };
      return { get: fail, lookup: fail, getBytes: fail, set: fail, delete: fail };
    };
    const stores: [string, () => Error][] = [
      ["none runs", () => new NoSecretsStore()],
      ["is locked", () => new KeyringError(LOCKED)],
    ];

    for (const [name, error] of stores) {
      it(`records that this new computer never moved, so the server serves (keyring ${name})`, async () => {
        const o = await run([join(dir, "Notes"), ""], {}, cache, { keychain: failing(error()) });
        const file = JSON.parse(readFileSync(join(dir, "machine", "https.json"), "utf8"));
        expect(file.state).toBe("plain");
        expect(o.said.join("\n")).toMatch(/recorded that it has not moved to HTTPS/);
      });
    }

    it("records it with no start at login too, so pompom start serves on a locked keyring", async () => {
      const keychain = failing(new KeyringError(LOCKED));
      const o = await run([join(dir, "Notes")], { service: false }, cache, { keychain });
      const file = JSON.parse(readFileSync(join(dir, "machine", "https.json"), "utf8"));
      expect(file.state).toBe("plain");
      expect(o.startsAtLogin).toBe(false);
    });

    it("never records it when the certificates' folder says Pompom may have moved here", async () => {
      mkdirSync(join(dir, "machine", "https"), { recursive: true });
      const o = await run([join(dir, "Notes"), ""], {}, cache, {
        keychain: failing(new NoSecretsStore()),
      });
      expect(existsSync(join(dir, "machine", "https.json"))).toBe(false);
      expect(o.said.join("\n")).not.toMatch(/recorded that it has not moved/);
    });

    it("records plain when the keyring answers that it holds no key, though it cannot keep one", async () => {
      const none = async () => null;
      const refuse = async () => {
        throw new NoSecretsStore();
      };
      await run([join(dir, "Notes"), ""], {}, cache, {
        keychain: { get: none, lookup: none, getBytes: none, set: refuse, delete: refuse },
      });
      const file = JSON.parse(readFileSync(join(dir, "machine", "https.json"), "utf8"));
      expect(file.state).toBe("plain");
    });

    it("never records it after earlier use on this computer, whatever the machine folder holds", async () => {
      mkdirSync(join(dir, "caches", "0123456789abcdef"), { recursive: true });
      await run([join(dir, "Notes"), "", ""], {}, cache, {
        keychain: failing(new KeyringError(LOCKED)),
      });
      expect(existsSync(join(dir, "machine", "https.json"))).toBe(false);
    });

    it("never records it when a file already says the computer moved", async () => {
      mkdirSync(join(dir, "machine"), { recursive: true });
      writeFileSync(
        join(dir, "machine", "https.json"),
        JSON.stringify({ v: 1, state: "moved", host: "pompom.localhost", authorities: [] }),
      );
      await run([join(dir, "Notes"), ""], {}, cache, {
        keychain: failing(new KeyringError(LOCKED)),
      });
      expect(JSON.parse(readFileSync(join(dir, "machine", "https.json"), "utf8")).state).toBe(
        "moved",
      );
    });
  });

  it("after earlier use on this computer, asks about open tabs and says the full move", async () => {
    const vault = join(dir, "Notes");
    // A cache left by an earlier Pompom: a tab of it may still hold words.
    mkdirSync(join(dir, "caches", "0123456789abcdef"), { recursive: true });
    const map = new Map<string, string>();
    const held = new Set<string>();
    const said: string[] = [];
    const o = await run([vault, "", ""], {}, cache, {
      keychain: {
        get: async (a) => map.get(a) ?? null,
        getBytes: async () => null,
        set: async (a, v) => {
          map.set(a, Buffer.from(v).toString());
        },
        delete: async (a) => map.delete(a),
      },
      progress: (m) => said.push(m),
      https: {
        host: "pompom-test.localhost",
        trust: {
          stores: () => ["keychain:/test"],
          add: async (a) => {
            held.add(a.fingerprint);
            return { reached: ["keychain:/test"], failed: [] };
          },
          trusts: async (s) => held.has(s.authority.fingerprint),
          remove: async (_a, stores) => ({ removed: stores, left: [] }),
        },
      },
    });
    expect(asked.at(-1)).toMatch(/Close Pompom's tabs once your notes are saved/);
    expect(said.join("\n")).toMatch(/clip bookmark again/);
    expect(readFileSync(join(dir, "calls"), "utf8")).toMatch(/kickstart -k gui\/501\//);
    expect(opened).toEqual(["https://pompom-test.localhost:4747"]);
    expect(o.opened).toBe("https://pompom-test.localhost:4747");
    const file = JSON.parse(readFileSync(join(dir, "machine", "https.json"), "utf8"));
    expect(file.state).toBe("moved");
  });

  it("run again, says what is set up and changes nothing", async () => {
    const vault = join(dir, "notes");
    await run([vault, "y"]);
    const before = {
      calls: readFileSync(join(dir, "calls"), "utf8"),
      files: readdirSync(vault).sort(),
      config: readFileSync(join(dir, "machine", "config.json"), "utf8"),
    };
    opened = [];
    asked = [];
    // With no folder, the one set up before: nothing is asked.
    const again = await run([]);
    expect(asked).toEqual([]);
    expect(again).toMatchObject({ vault, made: false, isDefault: true, startsAtLogin: true });
    expect(init.format(again)).toMatch(/already set up[\s\S]*Nothing was changed\.$/);
    // Named, the same.
    expect((await run(null, { path: vault })).made).toBe(false);
    expect(opened).toEqual([]);
    // launchctl was only asked, never told.
    const calls = readFileSync(join(dir, "calls"), "utf8").slice(before.calls.length);
    expect(calls.split("\n").filter((l) => l && !l.startsWith("print "))).toEqual([]);
    expect(readdirSync(vault).sort()).toEqual(before.files);
    expect(readFileSync(join(dir, "machine", "config.json"), "utf8")).toBe(before.config);
  });

  it("run again with nothing starting it, asks, and a yes starts and opens it (a PC, 13 December 2026)", async () => {
    const vault = join(dir, "v");
    await run([vault, "n"]);
    const files = readdirSync(vault).sort();
    asked = [];
    const no = await run(["n"]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(
      /automatically whenever you turn on your computer\? It runs quietly in the background, so it is always ready in your browser\. Yes is recommended\.$/,
    );
    expect(no).toMatchObject({ made: false, startsAtLogin: false, running: false });
    expect(no.said).toEqual([
      "Pompom will not start automatically. To use it, run pompom serve and keep that window open.",
    ]);
    expect(init.format(no)).toMatch(/Nothing was changed\.$/);
    expect(existsSync(agents)).toBe(false);
    // With no one to ask, one way to start it, not two.
    expect((await run(null)).said).toEqual([
      "pompom start starts it, now and whenever you turn on your computer.",
    ]);
    expect(opened).toEqual([]);

    const yes = await run([""]);
    expect(yes).toMatchObject({ vault, made: false, startsAtLogin: true, running: true });
    expect(yes.opened).toBe("http://127.0.0.1:4747");
    expect(opened).toEqual(["http://127.0.0.1:4747"]);
    expect(init.format(yes)).toMatch(/^Pompom is already set up at /);
    expect(init.format(yes)).not.toMatch(/Nothing was changed|is made/);
    expect(readdirSync(vault).sort()).toEqual(files);
  });

  it("run again on a vault that is not the default, names it in what to run (outside review)", async () => {
    await run([join(dir, "first"), "n"]);
    const path = join(dir, "second");
    await run(null, { path }, join(dir, "cache-2"));
    const again = (answers: string[] | null, input = {}) =>
      run(answers, { path, ...input }, join(dir, "cache-2")).then((o) => o.said);
    const serve = `Pompom will not start automatically. To use it, run pompom serve --vault "${path}" and keep that window open.`;
    expect(await again(["n"])).toEqual([serve]);
    expect(await again(null)).toEqual([
      `pompom start --vault "${path}" starts it, now and whenever you turn on your computer.`,
    ]);
    // Told not to start at login: the other way is named, and nothing is asked.
    asked = [];
    expect(await again(["y"], { service: false })).toEqual([serve]);
    expect(asked).toEqual([]);
  });

  it("run again on a second vault, asks nothing while another starts at login", async () => {
    const first = join(dir, "first");
    const second = join(dir, "second");
    await run([first, "y"]);
    await run(null, { path: second }, join(dir, "cache-2"));
    asked = [];
    opened = [];
    const o = await run(["y"], { path: second }, join(dir, "cache-2"));
    expect(asked).toEqual([]);
    expect(opened).toEqual([]);
    expect(o.said.join("\n")).toMatch(/already starts at login for the vault at .*first/);
  });

  it("makes the vault without the service when the answer is no", async () => {
    const vault = join(dir, "v");
    const o = await run([vault, "no"]);
    expect(o).toMatchObject({ made: true, startsAtLogin: false, running: false });
    expect(existsSync(agents)).toBe(false);
    expect(opened).toEqual([]);
    expect(o.said.join("\n")).toMatch(/will not start automatically\. To use it, run pompom serve/);
    // The notebook is made all the same.
    expect(greeted).toBe(1);
  });

  // 18 December 2026: the question is gone; Settings' button is the way (decisions.md).
  it("never asks about Markdown files, and leaves the default app alone", async () => {
    const sets: string[][] = [];
    const defaultApps: DefaultApps = {
      status: async (exts) =>
        exts.map((ext) => ({ ext, type: `t.${ext}`, app: { bundle: "abnerworks.Typora" } })),
      set: async (types) => {
        sets.push(types);
        return types.map((type) => ({ type, ok: true }));
      },
      restore: async () => true,
    };
    const o = await run([join(dir, "one"), "", "y"], {}, cache, { defaultApps });
    expect(o.running).toBe(true);
    expect(asked.filter((q) => /Markdown files/.test(q))).toEqual([]);
    expect(sets).toEqual([]);
    expect(readDefaultApp().types).toEqual({});
  });

  it("with no one to ask: ~/Notes, and no service unless asked for", async () => {
    const o = await run(null);
    expect(o.vault).toBe(join(dir, "home", "Notes"));
    expect(o.startsAtLogin).toBe(false);
    expect(existsSync(agents)).toBe(false);
    expect(o.said.join("\n")).toMatch(/no one to ask\. pompom start sets it up/);
    const forced = await run(
      null,
      { path: join(dir, "w"), service: true, open: false },
      join(dir, "cache-w"),
    );
    expect(forced.startsAtLogin).toBe(true);
    expect(opened).toEqual([]);
  });

  it("when Pompom does not start, points at pompom doctor and the log, not at a friend", async () => {
    // Loading the login agent leaves an empty server record: nothing is serving.
    fakeLaunchctl("/dev/null");
    const o = await run(null, { path: join(dir, "idle"), service: true, open: false });
    expect(o.running).toBe(false);
    // Asked to run and not seen running: no celebrating.
    expect(greeted).toBe(0);
    const said = o.said.join("\n");
    expect(said).toMatch(/has not started yet.*run pompom doctor to see why\. Its log:/);
    expect(said).not.toMatch(/gave you Pompom/);
  });

  it("stopping at a question makes nothing", async () => {
    const vault = join(dir, "stopped");
    await expect(run([vault, new Error("Ctrl-C")])).rejects.toThrow("Ctrl-C");
    expect(existsSync(vault)).toBe(false);
    expect(existsSync(join(dir, "machine", "config.json"))).toBe(false);
  });

  it("over SSH, says the address instead of opening a browser on the far screen", async () => {
    process.env.SSH_CONNECTION = "10.0.0.2 50000 10.0.0.1 22";
    const o = await run([join(dir, "remote"), ""]);
    expect(o.running).toBe(true);
    expect(opened).toEqual([]);
    expect(o.address).toBe("http://127.0.0.1:4747");
    expect(o.said.join("\n")).toMatch(/pompom open at this computer's own screen/);
  });

  it("leaves a second vault off the login service, which would want the same port", async () => {
    await run([join(dir, "first"), ""]);
    const second = join(dir, "second");
    // Named, since with no folder init means the vault set up before.
    const o = await run([], { path: second }, join(dir, "cache-2"));
    // Greeted for the first notebook only.
    expect(greeted).toBe(1);
    // Not even asked.
    expect(asked.filter((q) => /automatically whenever/.test(q))).toHaveLength(1);
    expect(o).toMatchObject({ made: true, startsAtLogin: false, isDefault: false });
    expect(o.said.join("\n")).toMatch(/already starts at login for the vault at .*first/);
    expect(readdirSync(agents)).toHaveLength(1);
    // Asked for outright, refused before anything is made.
    const third = join(dir, "third");
    await expect(run(null, { path: third, service: true }, join(dir, "cache-3"))).rejects.toThrow(
      /One vault/,
    );
    expect(existsSync(third)).toBe(false);
  });

  it("warns about a folder a sync service keeps, and asks before making it there", async () => {
    const synced = join(dir, "home", "Dropbox", "notes");
    // Enter means no: nothing is made.
    await expect(run([synced, ""])).rejects.toThrow(/Nothing was made/);
    expect(existsSync(synced)).toBe(false);
    asked = [];
    const o = await run([synced, "yes", "n"]);
    expect(asked[1]).toMatch(/Keep your notes there anyway/);
    expect(o.said[0]).toMatch(/kept by Dropbox/);
    expect(init.format(o)).toMatch(/kept by Dropbox/);
    // With no one to ask, said and made, as the plan says.
    const quiet = await run(null, { path: join(dir, "home", "Dropbox", "q") });
    expect(quiet.said[0]).toMatch(/kept by Dropbox/);
  });

  it("takes a folder as Finder drops it, or in quotes, and a bare name in the home", async () => {
    // Each as a first run: with a vault set up, init asks for no folder.
    const first = async (answer: string, cacheDir: string) => {
      rmSync(join(dir, "machine", "config.json"), { force: true });
      return (await run([answer, "n"], {}, cacheDir)).vault;
    };
    expect(await first(`  ${join(dir, "My\\ notes")}  `, cache)).toBe(join(dir, "My notes"));
    expect(await first("'~/Two words'", join(dir, "c2"))).toBe(join(dir, "home", "Two words"));
    expect(await first("Bare", join(dir, "c3"))).toBe(join(dir, "home", "Bare"));
  });

  it("refuses a file, a link to nothing and a full folder plainly, and allows Finder's litter", async () => {
    writeFileSync(join(dir, "a-file"), "x");
    await expect(run(null, { path: join(dir, "a-file") })).rejects.toThrow(/is a file/);
    symlinkSync(join(dir, "nowhere"), join(dir, "dangling"));
    await expect(run(null, { path: join(dir, "dangling") })).rejects.toThrow(/not there/);
    mkdirSync(join(dir, "full"));
    writeFileSync(join(dir, "full", "x.md"), "x");
    await expect(run(null, { path: join(dir, "full") })).rejects.toThrow(/not empty/);
    mkdirSync(join(dir, "seen"));
    writeFileSync(join(dir, "seen", ".DS_Store"), "x");
    expect((await run(null, { path: join(dir, "seen") })).made).toBe(true);
  });

  it("takes a folder Claude Code was opened in, and leaves what is in its .claude", async () => {
    const path = join(dir, "claude");
    mkdirSync(join(path, ".claude"), { recursive: true });
    writeFileSync(join(path, ".claude", "CLAUDE.md"), "mine");
    const r = await run(null, { path });
    expect(r.made).toBe(true);
    expect(r.created).not.toContain(".claude/CLAUDE.md");
    expect(readFileSync(join(path, ".claude", "CLAUDE.md"), "utf8")).toBe("mine");
    expect(existsSync(join(path, "AGENTS.md"))).toBe(true);
    // With no CLAUDE.md of its own either: nothing is put beside what is there.
    const other = join(dir, "settings");
    mkdirSync(join(other, ".claude"), { recursive: true });
    writeFileSync(join(other, ".claude", "settings.json"), "{}");
    expect((await run(null, { path: other }, join(dir, "c3"))).made).toBe(true);
    expect(readdirSync(join(other, ".claude"))).toEqual(["settings.json"]);
  });

  it("says what git needs once: not when the install script has said it", async () => {
    const program = vi.spyOn(platform().git, "program").mockImplementation(() => {
      throw new Error("git was not found here.");
    });
    const before = process.env.POMPOM_GIT_SAID;
    delete process.env.POMPOM_GIT_SAID;
    try {
      const alone = await run(null, { path: join(dir, "alone"), open: false });
      expect(alone.said.filter((l) => l === "git was not found here.")).toHaveLength(1);
      process.env.POMPOM_GIT_SAID = "1";
      const after = await run(null, { path: join(dir, "after"), open: false }, join(dir, "c2"));
      expect(after.said).not.toContain("git was not found here.");
    } finally {
      if (before === undefined) delete process.env.POMPOM_GIT_SAID;
      else process.env.POMPOM_GIT_SAID = before;
      program.mockRestore();
    }
  });

  it("makes nothing when the folder fills while a question waits, never half a notebook", async () => {
    const path = join(dir, "filling");
    mkdirSync(path);
    const ask = async () => {
      writeFileSync(join(path, "theirs.md"), "x");
      return "no";
    };
    const filling = run(null, { path, open: false }, cache, { shell: { ...shell([]), ask } });
    await expect(filling).rejects.toThrow(/not empty/);
    expect(readdirSync(path)).toEqual(["theirs.md"]);
  });

  it("says another init made it, when one did while a question waited, and leaves it as it is", async () => {
    const path = join(dir, "both");
    mkdirSync(path);
    const ask = async () => {
      writeFileSync(join(path, "pompom.yaml"), "version: 1\nid: theirs\n");
      return "no";
    };
    const second = run(null, { path, open: false }, cache, { shell: { ...shell([]), ask } });
    await expect(second).rejects.toThrow(/Another pompom init/);
    expect(readdirSync(path)).toEqual(["pompom.yaml"]);
  });

  it("refuses a vault inside Pompom's own folders, whose records may be deleted, and makes nothing", async () => {
    const own = [
      join(dir, "machine", "Notes"),
      join(dir, "machine", "vaults", "Notes"),
      join(dir, "home", "Library", "Application Support", "Pompom", "Notes"),
    ];
    for (const path of own) {
      // Said as it is even to a terminal without a grant, which gets fixed words for other errors.
      await expect(run(null, { path })).rejects.toThrow(/inside Pompom's own folder/);
      await expect(run(null, { path })).rejects.toBeInstanceOf(PlainError);
      expect(existsSync(path)).toBe(false);
    }
    // Beside it is fine.
    expect((await run(null, { path: join(dir, "machine-notes") })).made).toBe(true);
  });

  it("stopping at the first question makes nothing either", async () => {
    await expect(run([new Error("Ctrl-D")])).rejects.toThrow("Ctrl-D");
    expect(readdirSync(join(dir, "home"))).toEqual([]);
  });

  it("removes a login service left by a vault that is gone, and says so", async () => {
    const first = join(dir, "first");
    await run([first, ""]);
    rmSync(first, { recursive: true });
    const second = join(dir, "second");
    const o = await run([""], { path: second }, join(dir, "cache-2"));
    expect(o.startsAtLogin).toBe(true);
    expect(o.said.join("\n")).toMatch(/Removed the login service left for .*first/);
    expect(readdirSync(agents)).toHaveLength(1);
    expect(readFileSync(join(agents, readdirSync(agents)[0] as string), "utf8")).toContain(
      realpathSync(second),
    );
  });

  it("knows the same vault typed in another case", async () => {
    const vault = join(dir, "Cased");
    await run([vault, ""]);
    const ctx = new Context({
      vault: join(dir, "cased"),
      cacheDir: cache,
      shell: shell([]),
      service: { launchctl, agentsDir: agents, uid: 501 },
    });
    try {
      const again = await startCommand.run(ctx, {});
      expect(again.cleared).toEqual([]);
      expect(readdirSync(agents)).toHaveLength(1);
    } finally {
      ctx.close();
    }
  });

  it("pompom stop asks the copy nothing while launchd does not say the service runs (Codex recheck, 2.8)", async () => {
    const vault = join(dir, "NotRunning");
    await run([vault, ""]);
    const ctx = new Context({
      vault,
      cacheDir: cache,
      shell: shell([]),
      service: { launchctl, agentsDir: agents, uid: 501 },
    });
    try {
      // Installed (its file is there), but launchd does not have it running.
      writeFileSync(join(dir, "loaded"), "");
      expect(readdirSync(agents)).toHaveLength(1);
      expect(existsSync(join(ctx.cacheDir(), "server.json"))).toBe(true);
      await stopCommand.run(ctx, {});
      expect(readFileSync(join(dir, "calls"), "utf8")).not.toContain("window quit");
    } finally {
      ctx.close();
    }
  });

  it("pompom restart starts it again in place, pompom stop takes it away, and restart then says to start", async () => {
    const vault = join(dir, "Restart");
    await run([vault, ""]);
    const ctx = new Context({
      vault,
      cacheDir: cache,
      shell: shell([]),
      service: { launchctl, agentsDir: agents, uid: 501 },
    });
    try {
      await restartCommand.run(ctx, {});
      expect(readFileSync(join(dir, "calls"), "utf8")).toMatch(/kickstart -k gui\/501\//);
      // A copy's re-attach hashes, left by a server that will not answer (Codex, 2.7).
      writeFileSync(join(ctx.cacheDir(), "window-attach.json"), "{}");
      const stopped = await stopCommand.run(ctx, {});
      expect(stopped.removed).toBe(true);
      expect(existsSync(join(ctx.cacheDir(), "window-attach.json"))).toBe(false);
      // On a Mac the server is asked to quit the Dock app's window copy before the bootout (2.7).
      const calls = readFileSync(join(dir, "calls"), "utf8");
      expect(calls).toContain("window quit");
      expect(calls.indexOf("window quit")).toBeLessThan(calls.indexOf("bootout"));
      expect(stopCommand.format?.(stopped)).toMatch(/no longer starts by itself.*pompom start/);
      expect(existsSync(agents) ? readdirSync(agents) : []).toHaveLength(0);
      // With no login service, as for a server run by `pompom serve`, the stop does not happen, so
      // the copy is never asked to quit (Fable, 2.8); the server's record is still there.
      expect(existsSync(join(ctx.cacheDir(), "server.json"))).toBe(true);
      const again = await stopCommand.run(ctx, {});
      expect(again.removed).toBe(false);
      expect(readFileSync(join(dir, "calls"), "utf8").split("window quit").length - 1).toBe(
        calls.split("window quit").length - 1,
      );
      await expect(restartCommand.run(ctx, {})).rejects.toThrow(
        /nothing to restart\. pompom start/,
      );
    } finally {
      ctx.close();
    }
  });

  it("never replaces a recorded vault that is not there just now (a disk unplugged) with one named again", async () => {
    const vault = join(dir, "notes");
    await run([vault, "y"]);
    const other = join(dir, "other");
    await run(null, { path: other, service: false });
    writeFileSync(
      join(dir, "machine", "config.json"),
      JSON.stringify({ defaultVault: join(dir, "unplugged") }),
    );
    const again = await run(null, { path: vault });
    expect(again.recorded).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, "machine", "config.json"), "utf8")).defaultVault).toBe(
      join(dir, "unplugged"),
    );
  });

  it("makes a new vault, and this computer's, when the recorded one cannot be looked at", async () => {
    // A name too long to ask the disk about fails as a closed folder does: not merely absent.
    const recorded = join(dir, "x".repeat(300));
    mkdirSync(join(dir, "machine"), { recursive: true });
    writeFileSync(join(dir, "machine", "config.json"), JSON.stringify({ defaultVault: recorded }));
    const vault = join(dir, "notes");
    const made = await run(null, { path: vault, service: false });
    expect(made).toMatchObject({ vault, made: true, isDefault: true });
    expect(existsSync(join(vault, ".git"))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "machine", "config.json"), "utf8")).defaultVault).toBe(
      vault,
    );
  });

  it("run again after the computer's records went, records the vault as this computer's again", async () => {
    const vault = join(dir, "notes");
    await run([vault, "y"]);
    // An uninstall that deleted Pompom's records, then an install: the vault is still there.
    rmSync(join(dir, "machine", "config.json"));
    const again = await run(null, { path: vault });
    expect(greeted).toBe(1);
    expect(again).toMatchObject({ vault, made: false, recorded: true, isDefault: true });
    expect(JSON.parse(readFileSync(join(dir, "machine", "config.json"), "utf8")).defaultVault).toBe(
      vault,
    );
    expect(init.format(again)).toMatch(/already set up[\s\S]*opens on this computer again/);
    expect(init.format(again)).not.toMatch(/Nothing was changed/);
  });

  it("says that --service changes nothing on a vault already set up", async () => {
    const vault = join(dir, "v");
    await run([vault, "n"]);
    const o = await run(null, { path: vault, service: true });
    expect(o.made).toBe(false);
    expect(o.said.join("\n")).toMatch(/--service changes nothing/);
    expect(existsSync(agents)).toBe(false);
  });
});

describe("folders a sync service keeps", () => {
  it.skipIf(!mac)("finds one typed in another case, as the disk spells it (Codex)", () => {
    const home = mkdtempSync(join(tmpdir(), "pompom-home-"));
    try {
      mkdirSync(join(home, "Dropbox"));
      expect(syncedBy(join(home, "dropbox", "new notes"), home)?.by).toBe("Dropbox");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  const home = "/Users/someone";
  it.skipIf(!mac)("knows them on a Mac, with the setting that matters", () => {
    expect(syncedBy(`${home}/Library/Mobile Documents/com~apple~CloudDocs/n`, home)?.by).toBe(
      "iCloud Drive",
    );
    expect(syncedBy(`${home}/Documents/n`, home)?.when).toMatch(/Desktop and Documents/);
    expect(syncedBy(`${home}/OneDrive - Work/n`, home)?.by).toBe("OneDrive");
    expect(syncedBy(`${home}/Notes`, home)).toBeUndefined();

    expect(syncedBy(`${home}/OneDriveNotes`, home)).toBeUndefined();
    expect(syncedBy("/Volumes/Dropbox/n", home)).toBeUndefined();
  });
});
