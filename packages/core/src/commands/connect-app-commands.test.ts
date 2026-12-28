import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { platform } from "../platform/platform.ts";
import {
  approveClient,
  clientByToken,
  listClients,
  refuseAppAtBrowser,
  requestClient,
  setAsideUnreadableClients,
} from "../privacy/clients.ts";
import { runForClient } from "../privacy/egress.ts";
import { grantsFile, writeGrantsFile } from "../privacy/grants.ts";
import { COMMANDS } from "./all.ts";
import { devCopyCommand } from "./app-config-file.ts";
import { clientPrivate, noteAdd, noteRead } from "./client-commands.ts";
import { repointApps } from "./connect-app-commands.ts";
import { Context } from "./context.ts";
import { changeUndo } from "./file-commands.ts";
import { connectedToken } from "./mcp-command.ts";

let home: string;
const APPS = ["claude-desktop", "codex", "antigravity"] as const;
const availableApps = APPS.filter(
  (app) => app !== "claude-desktop" || process.platform !== "linux",
);
const settingsOf = (app: (typeof APPS)[number]) => {
  const path = platform().appSettings(app, home, process.env);
  if (!path) throw new Error(`No settings file for ${app} on this system`);
  return path;
};
let ctx: Context;
let secrets: Map<string, string>;
const id = "g5kv4c1t0k2zzzzz";
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (path.endsWith(join("bin", "pompom"))) chmodSync(path, 0o755);
};
// Windows connects through node.exe and main.js; Unix connects through bin/pompom.
const installStandIn = () => {
  for (const path of platform().installedMcpCommand(home, process.env)) put(path, "installed");
};
const command = (app: string, action: string) => {
  const c = COMMANDS.find((c) => c.name === `${app} ${action}`);
  if (!c) throw new Error(`Missing command: ${app} ${action}`);
  return c;
};
const run = async (app: string, action: string) => {
  const c = command(app, action);
  return (await runForClient(c, ctx, c.input.parse({}))).output as {
    connected: boolean;
    clientId?: string;
    cancelled?: string;
    message: string;
  };
};
// Fixtures must not inherit group-write access from the runner.
const savedUmask = process.umask(0o022);
afterAll(() => {
  process.umask(savedUmask);
});

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "pompom-apps-")));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("LOCALAPPDATA", join(home, "AppData/Local"));
  vi.stubEnv("XDG_DATA_HOME", join(home, ".local/share"));
  vi.stubEnv("APPDATA", join(home, "AppData/Roaming"));
  vi.stubEnv("LOCALAPPDATA", join(home, "AppData/Local"));
  vi.stubEnv("POMPOM_GRANTS_DIR", join(home, "grants"));
  put(join(home, "vault/pompom.yaml"), `version: 1\nid: ${id}\n`);
  installStandIn();
  // Each app has run once, so its settings folder exists.
  for (const app of availableApps) mkdirSync(dirname(settingsOf(app)), { recursive: true });
  secrets = new Map();
  ctx = new Context({
    vault: join(home, "vault"),
    cacheDir: join(home, "cache"),
    keychain: {
      get: async (key) => secrets.get(key) ?? null,
      getBytes: async (key) => (secrets.has(key) ? Buffer.from(secrets.get(key) as string) : null),
      set: async (key, value) => {
        secrets.set(key, String(value));
      },
      delete: async (key) => secrets.delete(key),
    },
  });
});
afterEach(() => {
  ctx.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

for (const app of APPS) {
  // Claude Desktop has no Linux app or settings file.
  const appTest = test.skipIf(app === "claude-desktop" && process.platform === "linux");
  appTest(
    `${app}: connect, status and disconnect preserve other servers and keep tokens in the store`,
    async () => {
      const path = settingsOf(app);
      const other =
        app === "codex"
          ? '# Shared with another project\nmodel = "example"\n[mcp_servers.other]\ncommand = "other" # keep this comment\nargs = ["中文"]\n'
          : '{\n  "theme": "dark",\n  "mcpServers": {\n    "other": { "command": "other", "args": ["中文"] }\n  }\n}\n';
      put(path, other);
      expect((await run(app as string, "status")).connected).toBe(false);
      const connected = await run(app as string, "connect");
      expect(connected.connected).toBe(true);
      expect(connected.message).toMatch(/restart/i);
      expect(readFileSync(`${path}.pompom-backup`, "utf8")).toBe(other);
      const written = readFileSync(path, "utf8");
      if (app === "codex") expect(written.startsWith(other)).toBe(true);
      else expect(written).toContain('"other": { "command": "other", "args": ["中文"] }');
      // JSON and TOML both escape Windows backslashes in their command strings.
      for (const part of platform().installedMcpCommand(home, process.env))
        expect(written).toContain(JSON.stringify(part).slice(1, -1));
      expect(written).not.toContain("pp_");
      expect(written).not.toContain("POMPOM_TOKEN");
      expect(secrets.size).toBe(1);
      const token = [...secrets.values()][0] as string;
      expect(clientByToken(id, token)).toMatchObject({
        name:
          app === "claude-desktop" ? "Claude Desktop" : app === "codex" ? "Codex" : "Antigravity",
        state: "approved",
        scope: "append",
        private: false,
      });
      expect((await run(app as string, "status")).connected).toBe(true);
      expect((await run(app as string, "connect")).clientId).toBe(connected.clientId);
      expect(secrets.size).toBe(1);
      expect((await run(app as string, "disconnect")).connected).toBe(false);
      expect(clientByToken(id, token)?.state).toBe("revoked");
      expect(secrets.size).toBe(0);
      const after = readFileSync(path, "utf8");
      if (app === "codex") expect(after).toBe(other);
      else expect(after).toContain('"other": { "command": "other", "args": ["中文"] }');
      expect(after).not.toContain("--client");
    },
  );
  appTest(`${app}: malformed settings are refused without clients or writes`, async () => {
    const path = settingsOf(app);
    put(path, app === "codex" ? '[mcp_servers\nbad = "' : '{"mcpServers": ');
    const before = readFileSync(path);
    await expect(run(app as string, "connect")).rejects.toThrow(/parse|read/i);
    expect(readFileSync(path)).toEqual(before);
    expect(listClients(id)).toEqual([]);
    expect(secrets.size).toBe(0);
  });
}

test("missing settings are created, but a missing installed program creates no client", async () => {
  const path = join(home, ".codex/config.toml");
  for (const path of platform().installedMcpCommand(home, process.env)) rmSync(path);
  await expect(run("codex", "connect")).rejects.toThrow(/Install Pompom/);
  expect(listClients(id)).toEqual([]);
  expect(secrets.size).toBe(0);
  installStandIn();
  expect((await run("codex", "connect")).connected).toBe(true);
  expect(readFileSync(path, "utf8")).toContain("[mcp_servers.pompom]");
});

test.skipIf(process.platform === "win32")(
  "with no package installed, Pompom started from a development copy connects through its launcher",
  async () => {
    const repo = join(home, "dev/app");
    const main = join(repo, "apps/cli/src/main.ts");
    const launcher = join(repo, "scripts/pompom");
    put(main, "");
    put(launcher, "#!/bin/sh\n");
    chmodSync(launcher, 0o755);
    put(join(repo, "node_modules/tsx/dist/cli.mjs"), "");
    rmSync(platform().machineDir(home, process.env), { recursive: true, force: true });
    // A worktree (its .git a file) is never used: it may hold unmerged code or be removed.
    put(join(repo, ".git"), "gitdir: elsewhere\n");
    expect(devCopyCommand(["node", main])).toBeUndefined();
    rmSync(join(repo, ".git"));
    mkdirSync(join(repo, ".git"));
    expect(devCopyCommand(["node", main])).toEqual([launcher]);
    // A launcher that cannot run, or a copy not installed, is no launcher.
    chmodSync(launcher, 0o644);
    expect(devCopyCommand(["node", main])).toBeUndefined();
    chmodSync(launcher, 0o755);
    rmSync(join(repo, "node_modules"), { recursive: true });
    expect(devCopyCommand(["node", main])).toBeUndefined();
    put(join(repo, "node_modules/tsx/dist/cli.mjs"), "");
    expect(devCopyCommand(["node", join(repo, "apps/cli/src/other.ts")])).toBeUndefined();
    expect(devCopyCommand(["node", join(home, "main.ts")])).toBeUndefined();
    const app = process.platform === "linux" ? "antigravity" : "claude-desktop";
    // Under the test runner, no development copy started this process.
    await expect(run(app, "connect")).rejects.toThrow(/Install Pompom/);
    const argv = process.argv;
    const fromCopy = async () => {
      process.argv = ["node", main];
      try {
        return await run(app, "connect");
      } finally {
        process.argv = argv;
      }
    };
    expect((await fromCopy()).connected).toBe(true);
    const entryOf = () => JSON.parse(readFileSync(settingsOf(app), "utf8")).mcpServers.pompom;
    expect(entryOf().command).toBe(launcher);
    expect(entryOf().args[0]).toBe("mcp");
    // Once a package is installed it wins, and connecting again points the entry at it.
    installStandIn();
    await fromCopy();
    expect(entryOf().command).toContain("current/bin/pompom");
  },
);

test("an existing Pompom entry for another project is never replaced or removed", async () => {
  const path = join(home, ".codex/config.toml");
  const other = '[mcp_servers.pompom]\ncommand = "another-project"\nargs = ["mcp"]\n';
  put(path, other);
  for (const action of ["connect", "disconnect"]) {
    await expect(run("codex", action)).rejects.toThrow(/another connection/);
    expect(readFileSync(path, "utf8")).toBe(other);
  }
  expect(listClients(id)).toEqual([]);
});

test("an app whose client was lost with a damaged list can be connected or disconnected again", async () => {
  const path = settingsOf("codex");
  for (const action of ["connect", "disconnect"]) {
    const first = await run("codex", "connect");
    const old = [...secrets.values()][0] as string;
    writeFileSync(grantsFile(id, "clients"), "{");
    // While the list cannot be read, its client may still be there: nothing is replaced.
    const before = readFileSync(path, "utf8");
    for (const a of ["connect", "disconnect"])
      await expect(run("codex", a)).rejects.toThrow(/connected apps|another connection/);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(setAsideUnreadableClients(id, { waitMs: 1 })).not.toBeNull();
    expect((await run("codex", "status")).connected).toBe(false);
    const r = await run("codex", action);
    expect(r.connected).toBe(action === "connect");
    expect(r.clientId).not.toBe(first.clientId);
    expect([...secrets.values()]).not.toContain(old);
    expect(secrets.size).toBe(action === "connect" ? 1 : 0);
    expect(readFileSync(path, "utf8")).not.toContain(first.clientId);
    await run("codex", "disconnect");
  }
});

test("a list that cannot be read is never taken for no apps: an app removed from the computer is not called disconnected", async () => {
  await run("codex", "connect");
  const token = [...secrets.values()][0] as string;
  const list = readFileSync(grantsFile(id, "clients"), "utf8");
  rmSync(dirname(settingsOf("codex")), { recursive: true });
  writeFileSync(grantsFile(id, "clients"), "{");
  await expect(run("codex", "disconnect")).rejects.toThrow(/connected apps cannot be read/);
  writeFileSync(grantsFile(id, "clients"), list);
  expect(clientByToken(id, token)?.state).toBe("approved");
  expect((await run("codex", "disconnect")).connected).toBe(false);
  expect(clientByToken(id, token)?.state).toBe("revoked");
});

test("every token stops working even when the secret store refuses to delete an old one", async () => {
  await run("codex", "connect");
  await run("codex", "disconnect");
  await run("codex", "connect");
  const token = [...secrets.values()][0] as string;
  const refuse = async () => {
    throw new Error("locked");
  };
  const original = ctx.keychain().delete;
  ctx.keychain().delete = refuse;
  await expect(run("codex", "disconnect")).rejects.toThrow(/secret store/);
  expect(clientByToken(id, token)?.state).toBe("revoked");
  ctx.keychain().delete = original;
  await run("codex", "disconnect");

  // The same when the entry left behind is of a client lost with a damaged list.
  await run("codex", "connect");
  writeFileSync(grantsFile(id, "clients"), "{");
  setAsideUnreadableClients(id, { waitMs: 1 });
  const other = requestClient(id, { name: "Codex", scope: "append", app: "codex" });
  approveClient(id, other.client.id);
  ctx.keychain().delete = refuse;
  await expect(run("codex", "disconnect")).rejects.toThrow(/secret store/);
  expect(clientByToken(id, other.token)?.state).toBe("revoked");
});

test("a lost client's entry for another notebook, or one the user changed, is left alone", async () => {
  const path = settingsOf("codex");
  await run("codex", "connect");
  const ours = readFileSync(path, "utf8");
  writeFileSync(grantsFile(id, "clients"), "{");
  setAsideUnreadableClients(id, { waitMs: 1 });
  const root = JSON.stringify(ctx.vault().root);
  const program = JSON.stringify(platform().installedMcpCommand(home, process.env)[0]);
  for (const changed of [
    ours.replace(root, '"/somewhere/else"'),
    ours.replace(program, '"/my/own/wrapper"'),
    ours.replace('"mcp", ', '"mcp", "--verbose", ').replace('"mcp","', '"mcp","--verbose","'),
    `${ours}enabled = false\n`,
  ]) {
    expect(changed).not.toBe(ours);
    writeFileSync(path, changed);
    for (const action of ["connect", "disconnect"])
      await expect(run("codex", action)).rejects.toThrow(/another connection/);
    expect(readFileSync(path, "utf8")).toBe(changed);
  }
});

test("a concurrent config edit is retained and a failed connection revokes its token", async () => {
  const path = join(home, ".codex/config.toml");
  put(path, 'model = "before"\n');
  const original = ctx.keychain().set;
  ctx.keychain().set = async (account, token) => {
    await original(account, token);
    put(path, 'model = "changed elsewhere"\n');
  };
  await expect(run("codex", "connect")).rejects.toThrow(/settings changed/);
  expect(readFileSync(path, "utf8")).toBe('model = "changed elsewhere"\n');
  expect(listClients(id)).toMatchObject([{ state: "revoked" }]);
  expect(secrets.size).toBe(0);
});

test("secret-store failure leaves the original config and a revoked, unusable client", async () => {
  const path = settingsOf("antigravity");
  put(path, '{"theme":"dark"}\n');
  ctx.keychain().set = async () => {
    throw new Error("pp_do-not-show-this");
  };
  await expect(run("antigravity", "connect")).rejects.toThrow(/secret store/);
  expect(readFileSync(path, "utf8")).toBe('{"theme":"dark"}\n');
  expect(listClients(id)).toMatchObject([{ state: "revoked" }]);
  expect(secrets.size).toBe(0);
});

test("disconnect revokes access even when malformed settings prevent removing the entry", async () => {
  await run("codex", "connect");
  const token = [...secrets.values()][0] as string;
  const path = join(home, ".codex/config.toml");
  put(path, 'malformed = "');
  await expect(run("codex", "disconnect")).rejects.toThrow(/parse/);
  expect(clientByToken(id, token)?.state).toBe("revoked");
  expect(secrets.size).toBe(0);
  expect(readFileSync(path, "utf8")).toBe('malformed = "');
});

test("the MCP bridge loads only this app's stored token and refuses it after disconnect", async () => {
  const connected = await run("codex", "connect");
  expect(await connectedToken(ctx, connected.clientId as string)).toBe([...secrets.values()][0]);
  await expect(connectedToken(ctx, "000000000000")).rejects.toThrow(/disconnected/);
  await run("codex", "disconnect");
  await expect(connectedToken(ctx, connected.clientId as string)).rejects.toThrow(/disconnected/);
});

test("a named app reads public notes, needs the Private warning, and adds its own undoable note", async () => {
  const connected = await run("codex", "connect");
  const clientId = connected.clientId as string;
  put(join(home, "vault/Public.md"), "Public words.");
  put(join(home, "vault/Private/Secret.md"), "Hidden words.");
  const guest = new Context({
    vault: join(home, "vault"),
    cacheDir: join(home, "cache"),
    client: "guest",
    guest: { id: clientId },
  });
  const browser = new Context({
    vault: join(home, "vault"),
    cacheDir: join(home, "cache"),
    client: "browser",
  });
  try {
    const read = (path: string) => runForClient(noteRead, guest, noteRead.input.parse({ path }));
    expect((await read("Public")).output).toMatchObject({ text: "Public words." });
    await expect(read("Private/Secret")).rejects.toThrow(/No note/);
    await expect(
      runForClient(clientPrivate, browser, clientPrivate.input.parse({ id: clientId, on: true })),
    ).rejects.toThrow(/warning/);
    await runForClient(
      clientPrivate,
      browser,
      clientPrivate.input.parse({ id: clientId, on: true, warningAccepted: true }),
    );
    // Each command gets fresh final checks, as it does at the server.
    guest.beforeWrite.length = 0;
    expect((await read("Private/Secret")).output).toMatchObject({ text: "Hidden words." });
    guest.beforeWrite.length = 0;
    const made = (
      await runForClient(
        noteAdd,
        guest,
        noteAdd.input.parse({ name: "Saved", text: "中文 and English." }),
      )
    ).output as { path: string; change: number };
    expect(made.path).toBe("Agents/Codex/Saved.md");
    expect(readFileSync(join(home, "vault", made.path), "utf8")).toContain('created_by: "Codex"');
    await expect(
      runForClient(noteAdd, guest, noteAdd.input.parse({ name: "Saved", text: "overwrite" })),
    ).rejects.toThrow(/already/);
    // Its task lines are words: no task to tick, and nothing that could remind (18 December 2026).
    const asked = (
      await runForClient(
        noteAdd,
        guest,
        noteAdd.input.parse({
          name: "Asked",
          text: "- [ ] Confirm your details (@2026-12-28 09:00)\n- - [ ] and these\n- [ ] Water 🔁 every day · k7q2xd · 2026-11-02\n",
        }),
      )
    ).output as { path: string };
    const askedText = readFileSync(join(home, "vault", asked.path), "utf8");
    expect(askedText).toContain("- \\[ ] Confirm your details (@2026-12-28 09:00)");
    expect(askedText).toContain("- \\[ ] Water 🔁 every day\n");
    expect(parseNote("A.md", askedText).tasks).toEqual([]);
    for (const name of [
      "CLAUDE",
      "claude.local",
      "AGENTS.override",
      "AGENTſ",
      "claude.lo\u200dcal",
    ])
      await expect(
        runForClient(noteAdd, guest, noteAdd.input.parse({ name, text: "x" })),
      ).rejects.toThrow(/kept for instructions/);
    // The same name in another case or Unicode form is the same note: a plain answer, nothing
    // written (it failed with "Something went wrong" on a case-blind disk, 26 November 2026).
    for (const name of ["SAVED", "saved"]) {
      guest.beforeWrite.length = 0;
      await expect(
        runForClient(noteAdd, guest, noteAdd.input.parse({ name, text: "overwrite" })),
      ).rejects.toThrow(/already has a note/);
    }
    // A name on disk in NFD (as another program may write it), asked for in NFC: the same note.
    const nfd = join(home, "vault", "Agents/Codex", `${"Café".normalize("NFD")}.md`);
    writeFileSync(nfd, "one\n");
    guest.beforeWrite.length = 0;
    await expect(
      runForClient(noteAdd, guest, noteAdd.input.parse({ name: "Café", text: "two" })),
    ).rejects.toThrow(/already has a note/);
    expect(readFileSync(nfd, "utf8")).toBe("one\n");
    // Greek final sigma: one name to a case-blind system, as the writer counts it.
    guest.beforeWrite.length = 0;
    await runForClient(noteAdd, guest, noteAdd.input.parse({ name: "λόγος", text: "one" }));
    guest.beforeWrite.length = 0;
    await expect(
      runForClient(noteAdd, guest, noteAdd.input.parse({ name: "λόγοσ", text: "two" })),
    ).rejects.toThrow(/already has a note/);
    expect(readFileSync(join(home, "vault", made.path), "utf8")).toContain("中文 and English.");
    // The client's folder made a link to Private: a private note's name and a name not there get
    // the same refusal, so the answer says nothing of what Private holds (Codex review).
    if (process.platform !== "win32") {
      const own = join(home, "vault", "Agents/Codex");
      renameSync(own, `${own}-kept`);
      symlinkSync(join(home, "vault", "Private"), own);
      const said: string[] = [];
      for (const name of ["Secret", "secret", "Nothing here"]) {
        guest.beforeWrite.length = 0;
        said.push(
          await runForClient(noteAdd, guest, noteAdd.input.parse({ name, text: "x" })).then(
            () => "written",
            (e: Error) => e.message,
          ),
        );
      }
      expect(said[0]).not.toBe("written");
      expect(said).toEqual([said[0], said[0], said[0]]);
      expect(readFileSync(join(home, "vault", "Private/Secret.md"), "utf8")).toContain("Hidden");
      unlinkSync(own);
      renameSync(`${own}-kept`, own);
    }
    guest.beforeWrite.length = 0;
    await runForClient(changeUndo, browser, changeUndo.input.parse({ id: made.change }));
    expect(existsSync(join(home, "vault", made.path))).toBe(false);
    await expect(runForClient(command("codex", "disconnect"), guest, {})).rejects.toThrow(
      /may not/,
    );
  } finally {
    guest.close();
    browser.close();
  }
});

test("each app has a separate token and named grant", async () => {
  const apps = availableApps;
  for (const app of apps) await run(app, "connect");
  expect(secrets.size).toBe(apps.length);
  expect(new Set(secrets.values()).size).toBe(apps.length);
  expect(
    listClients(id)
      .map((c) => c.app)
      .sort(),
  ).toEqual([...apps].sort());
  await run("codex", "disconnect");
  expect(secrets.size).toBe(apps.length - 1);
  for (const app of apps.filter((app) => app !== "codex"))
    expect((await run(app, "status")).connected).toBe(true);
});

test("a settings symlink is refused without touching its target", async () => {
  const target = join(home, "shared.toml");
  put(target, 'model = "shared"\n');
  symlinkSync(target, join(home, ".codex/config.toml"));
  await expect(run("codex", "connect")).rejects.toThrow(/symbolic link/);
  expect(readFileSync(target, "utf8")).toBe('model = "shared"\n');
  expect(listClients(id)).toEqual([]);
});

test("a held settings lock leaves the file intact without making a new grant", async () => {
  const { lockAppConfig } = await import("./app-config-file.ts");
  const path = join(home, ".codex/config.toml");
  put(path, 'model = "shared"\n');
  const release = lockAppConfig("codex");
  try {
    await expect(run("codex", "connect")).rejects.toThrow(/Another connection/);
  } finally {
    release();
  }
  expect(readFileSync(path, "utf8")).toBe('model = "shared"\n');
  expect(listClients(id)).toEqual([]);
  expect(secrets.size).toBe(0);
  expect(existsSync(`${path}.pompom-lock`)).toBe(false);
  expect((await run("codex", "connect")).connected).toBe(true);
});

test("all nine app commands are registered for the owner, with JSON schemas and no guest tools", () => {
  for (const app of ["claude-desktop", "codex", "antigravity"]) {
    for (const action of ["connect", "disconnect", "status"]) {
      const c = command(app, action);
      expect(c.clients).toEqual(["cli", "browser"]);
      expect(c.guest).toBeUndefined();
      expect(c.noNoteData).toBe(true);
      expect(c.output.safeParse({ connected: false, message: "Disconnected." }).success).toBe(true);
    }
  }
});

test("an entry naming this vault's client is still Pompom's after the vault's path is spelt differently", async () => {
  const path = join(home, ".codex/config.toml");
  put(path, 'model = "shared"\n');
  const connected = await run("codex", "connect");
  const root = JSON.stringify(join(home, "vault")).slice(1, -1);
  const moved = readFileSync(path, "utf8").replace(root, root.toUpperCase());
  expect(moved).not.toContain(root);
  put(path, moved);
  expect((await run("codex", "status")).connected).toBe(true);
  expect((await run("codex", "connect")).clientId).toBe(connected.clientId);
  expect(readFileSync(path, "utf8")).toContain(root);
  put(path, moved);
  expect((await run("codex", "disconnect")).connected).toBe(false);
  expect(readFileSync(path, "utf8")).toBe('model = "shared"\n');
});

test("an app that is not on this computer is not connected and gets no folder", async () => {
  rmSync(join(home, ".gemini"), { recursive: true });
  const status = await run("antigravity", "status");
  expect(status).toMatchObject({ connected: false, available: false });
  expect(status.message).toMatch(/Install Antigravity/);
  await expect(run("antigravity", "connect")).rejects.toThrow(/not found on this computer/);
  expect((await run("antigravity", "disconnect")).connected).toBe(false);
  expect(existsSync(join(home, ".gemini"))).toBe(false);
  expect(listClients(id)).toEqual([]);
});

test("disconnect closes access even when the app's settings can no longer be read", async () => {
  const path = join(home, ".codex/config.toml");
  put(path, 'model = "shared"\n');
  await run("codex", "connect");
  const token = [...secrets.values()][0] as string;
  put(path, `${readFileSync(path, "utf8")}[[profiles]]\nname = "later"\n`);
  await expect(run("codex", "disconnect")).rejects.toThrow(/can no longer reach Pompom/);
  expect(clientByToken(id, token)?.state).toBe("revoked");
  expect(secrets.size).toBe(0);
});

test("an app Pompom disconnected at the browser's address says so, and Connect makes it again in place", async () => {
  const first = await run("codex", "connect");
  const token = [...secrets.values()][0] as string;
  expect(refuseAppAtBrowser(id, token)).toBe(true);
  const status = await run("codex", "status");
  expect(status).toMatchObject({
    connected: false,
    cancelled: "browser",
    message: "Disconnected: it was used at the browser's address",
  });
  const again = await run("codex", "connect");
  expect(again.connected).toBe(true);
  expect(again.clientId).not.toBe(first.clientId);
  // The old token is gone from the store; only the new one is kept, and it works.
  expect(secrets.size).toBe(1);
  const fresh = [...secrets.values()][0] as string;
  expect(fresh).not.toBe(token);
  expect(clientByToken(id, fresh)?.state).toBe("approved");
  expect(readFileSync(settingsOf("codex"), "utf8")).toContain(again.clientId as string);
  expect(readFileSync(settingsOf("codex"), "utf8")).not.toContain(first.clientId as string);
  expect((await run("codex", "status")).cancelled).toBeUndefined();
});

test("an app the user disconnected is not offered as cancelled by Pompom", async () => {
  await run("codex", "connect");
  await run("codex", "disconnect");
  expect((await run("codex", "status")).cancelled).toBeUndefined();
});

test.skipIf(process.platform === "linux")(
  "as the server starts, a connected app's entry naming another version is pointed at this one, and nothing else changes",
  async () => {
    const connected = await run("claude-desktop", "connect");
    const path = settingsOf("claude-desktop");
    const now = readFileSync(path, "utf8");
    // As Windows leaves it after an update: the entry names the version before by its real path.
    const command = (JSON.parse(now) as { mcpServers: { pompom: { command: string } } }).mcpServers
      .pompom.command;
    put(
      path,
      now.replace(JSON.stringify(command), JSON.stringify(join(home, "versions/old/node"))),
    );
    // Codex is not connected; Antigravity's entry is gone from Pompom (disconnected): neither changes.
    await run("antigravity", "connect");
    await run("antigravity", "disconnect");
    const gemini = readFileSync(settingsOf("antigravity"), "utf8");
    expect(await repointApps(ctx)).toEqual(["claude-desktop"]);
    expect(readFileSync(path, "utf8")).toBe(now);
    expect(existsSync(settingsOf("codex"))).toBe(false);
    expect(readFileSync(settingsOf("antigravity"), "utf8")).toBe(gemini);
    // Already pointed at this version: nothing is written again, and the connection is the same.
    expect(await repointApps(ctx)).toEqual([]);
    expect((await run("claude-desktop", "status")).clientId).toBe(connected.clientId);
  },
);

test("an entry whose connection was revoked is left for Settings, never pointed anew", async () => {
  await run("codex", "connect");
  const path = settingsOf("codex");
  const token = [...secrets.values()][0] as string;
  expect(refuseAppAtBrowser(id, token)).toBe(true);
  const left = readFileSync(path, "utf8");
  const command = /command = (".*")/.exec(left)?.[1] as string;
  put(path, left.replace(command, JSON.stringify(join(home, "versions/old/node"))));
  const old = readFileSync(path, "utf8");
  expect(await repointApps(ctx)).toEqual([]);
  expect(readFileSync(path, "utf8")).toBe(old);
});

test("an entry the user changed (switched off, a child table) is left as it is, never pointed anew", async () => {
  // Codex review: rewriting the whole entry would drop `enabled = false` and turn access back on.
  await run("codex", "connect");
  const path = settingsOf("codex");
  const command = /command = (".*")/.exec(readFileSync(path, "utf8"))?.[1] as string;
  const old = JSON.stringify(join(home, "versions/old/node"));
  put(path, `${readFileSync(path, "utf8").replace(command, old)}enabled = false\n`);
  const off = readFileSync(path, "utf8");
  expect(await repointApps(ctx)).toEqual([]);
  expect(readFileSync(path, "utf8")).toBe(off);
  put(path, `${off.replace("enabled = false\n", "")}\n[mcp_servers.pompom.env]\nA = "1"\n`);
  const child = readFileSync(path, "utf8");
  expect(await repointApps(ctx)).toEqual([]);
  expect(readFileSync(path, "utf8")).toBe(child);
});

test("antigravity: an empty settings file, as Antigravity leaves it, connects and is left empty after disconnecting", async () => {
  const path = settingsOf("antigravity");
  put(path, "");
  expect((await run("antigravity", "status")).connected).toBe(false);
  expect(await run("antigravity", "connect")).toMatchObject({
    connected: true,
    message: "Connected. Restart the Antigravity app, and any agy that is open, to use Pompom.",
  });
  const written = JSON.parse(readFileSync(path, "utf8"));
  expect(Object.keys(written.mcpServers)).toEqual(["pompom"]);
  expect(written.mcpServers.pompom.args).toContain("mcp");
  expect((await run("antigravity", "status")).connected).toBe(true);
  expect((await run("antigravity", "disconnect")).connected).toBe(false);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ mcpServers: {} });
  // A disconnect with nothing to remove leaves an empty file as it is.
  put(path, "");
  expect((await run("antigravity", "disconnect")).connected).toBe(false);
  expect(readFileSync(path, "utf8")).toBe("");
});

test("Gemini CLI's commands are gone; Antigravity's settings are its shared MCP file", () => {
  expect(COMMANDS.some((c) => c.name.startsWith("gemini-cli "))).toBe(false);
  expect(settingsOf("antigravity")).toBe(join(home, ".gemini", "config", "mcp_config.json"));
});

// The security review, area 1 (private run notes, 26 November 2026): any local
// program, with no token, could ask to connect over the browser's port under a Connect app's own
// name; Settings' Connect for that app then failed as "already waiting", and the impostor's request
// was the one listed under the app with Approve. Security card S1 (27 November 2026): the apps'
// names are Pompom's own Connect's, and asking to connect is the terminal's way in alone (the port's
// refusal is in server.test.ts).
test("an outside request under a Connect app's name neither blocks that app's Connect nor passes as it", async () => {
  const { requestClient } = await import("../privacy/clients.ts");
  // What the guest route did for a program sending {"name":"Codex","scope":"read"}: no `app`.
  for (const name of ["Codex", "codex", " CLAUDE   desktop ", "Antigravity", "pompom"])
    expect(() => requestClient(id, { name, scope: "read" })).toThrow(/That name is/);
  expect(listClients(id)).toEqual([]);
  const connected = await run("codex", "connect");
  expect(connected.connected).toBe(true);
  // Only Pompom's own Connect holds the app's name.
  expect(listClients(id).filter((c) => c.name.toLowerCase() === "codex")).toHaveLength(1);
});

test("a request left waiting under an app's name from before is turned away by that app's Connect", async () => {
  // As one asked before the names were kept: written straight into the clients' file.
  const file = grantsFile(id, "clients");
  mkdirSync(dirname(file), { recursive: true });
  writeGrantsFile(file, {
    v: 1,
    top: 1,
    clients: {
      old: {
        id: "old",
        name: "codex",
        scope: "read",
        hash: "0".repeat(64),
        state: "waiting",
        private: false,
        revision: 1,
        asked: 1,
      },
    },
  });
  // Nor can it be approved as the app (Codex review, 13 December 2026).
  const { approveClient } = await import("../privacy/clients.ts");
  expect(() => approveClient(id, "old")).toThrow(/Deny this request/);
  const connected = await run("codex", "connect");
  expect(connected.connected).toBe(true);
  const all = listClients(id);
  expect(all.find((c) => c.id === "old")?.state).toBe("denied");
  expect(all.filter((c) => c.state === "approved").map((c) => c.app)).toEqual(["codex"]);
});

test("Connect for an app says what to do when another program is connected under its name", async () => {
  const file = grantsFile(id, "clients");
  mkdirSync(dirname(file), { recursive: true });
  writeGrantsFile(file, {
    v: 1,
    top: 1,
    clients: {
      mine: {
        id: "mine",
        name: "Codex",
        scope: "read",
        hash: "0".repeat(64),
        state: "approved",
        private: false,
        revision: 1,
        asked: 1,
        approved: 1,
      },
    },
  });
  await expect(run("codex", "connect")).rejects.toThrow(
    /connected as Codex\. Revoke it in Settings/,
  );
  // Left as the user approved it.
  expect(listClients(id).find((c) => c.id === "mine")?.state).toBe("approved");
});
