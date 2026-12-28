// Moving to HTTPS from the terminal (docs/https-plan.md, section 4), with a stand-in secrets store
// and trust store: the order of the steps, what is said before the system's window, stopping short
// with the state kept, a crash after each step, two terminals at once, refusing while another
// server runs, and a lost key replaced.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlainError } from "../commands/registry.ts";
import type { AuthorityFile, TrustOptions, TrustStore } from "../platform/trust.ts";
import { NotOnThisSystem, type SecretStore } from "../platform/types.ts";
import { NoSecretsStore, SecretService } from "../secrets/secret-service.ts";
import { writeMyPort } from "../service/port.ts";
import { FIREFOX_RESTART, type MoveOptions, moveToHttps } from "./move.ts";
import {
  authorityFile,
  keyNames,
  readHttps,
  readHttpsFile,
  serverFile,
  writeHttpsFile,
} from "./state.ts";

const HOST = "pompom-test.localhost";

function memorySecrets(): SecretStore & { map: Map<string, string>; sets: number } {
  const map = new Map<string, string>();
  const s = {
    map,
    sets: 0,
    get: async (a: string) => map.get(a) ?? null,
    getBytes: async (a: string) => (map.has(a) ? Buffer.from(map.get(a) as string) : null),
    set: async (a: string, v: string | Uint8Array) => {
      s.sets++;
      map.set(a, Buffer.from(v).toString());
    },
    delete: async (a: string) => map.delete(a),
  };
  return s;
}

/** A trust store whose window the user can accept or decline, and that logs every step. */
function fakeTrust(log: string[]): TrustStore & { decline: boolean; held: Set<string> } {
  const held = new Set<string>();
  const t = {
    decline: false,
    held,
    stores: () => ["keychain:/test"],
    async add(a: { fingerprint: string }) {
      log.push("trust window");
      if (t.decline) return { reached: [], failed: [{ store: "keychain:/test", why: "declined" }] };
      held.add(a.fingerprint);
      return { reached: ["keychain:/test"], failed: [] };
    },
    async trusts(s: { authority: { fingerprint: string } }) {
      return held.has(s.authority.fingerprint);
    },
    async remove(a: { fingerprint: string }, stores: string[]) {
      log.push("removed old");
      held.delete(a.fingerprint);
      return { removed: stores, left: [] };
    },
  };
  return t;
}

let machine: string;
let log: string[];
let secrets: ReturnType<typeof memorySecrets>;
let trust: ReturnType<typeof fakeTrust>;
let serving: "https" | "plain" | "none";

function options(over: Partial<MoveOptions> = {}): MoveOptions {
  return {
    machine,
    secrets,
    system: "darwin",
    trust,
    host: HOST,
    say: (line) => log.push(`said: ${line}`),
    ask: async (q) => {
      log.push(`asked: ${q}`);
      return "done";
    },
    otherServers: async () => [],
    tabsSaved: async () => {
      log.push("gate");
      return true;
    },
    serving: async () => serving,
    holdRestart: async () => true,
    releaseRestart: async () => {},
    restart: async () => {
      log.push("restart");
      serving = "https";
      return "restarted";
    },
    now: () => 1000,
    ...over,
  };
}

beforeEach(() => {
  machine = mkdtempSync(join(tmpdir(), "pompom-move-"));
  log = [];
  secrets = memorySecrets();
  trust = fakeTrust(log);
  serving = "plain";
});
afterEach(() => rmSync(machine, { recursive: true, force: true }));

const said = () => log.filter((l) => l.startsWith("said:"));

describe("the move", () => {
  it("keeps connected apps' tokens only when every server says it cancels them at the browser, and names the clients to connect again", async () => {
    for (const kept of [true, false]) {
      rmSync(machine, { recursive: true, force: true });
      secrets = memorySecrets();
      trust = fakeTrust(log);
      log.length = 0;
      serving = "plain";
      let askedWith: boolean | undefined;
      await moveToHttps(
        options({
          appsKept: async () => kept,
          clientsCancelled: (keepApps) => {
            askedWith = keepApps;
            return keepApps ? ["Script"] : ["Script", "Codex"];
          },
        }),
      );
      const file = readHttpsFile(machine);
      if (typeof file === "string" || !file) throw new Error(String(file));
      expect(file.state).toBe("moved");
      expect(file.keepApps).toBe(kept ? true : undefined);
      expect(askedWith).toBe(kept);
      expect(said()).toContainEqual(
        expect.stringContaining(
          `tokens were cancelled at the move: ${kept ? "Script" : "Script, Codex"}`,
        ),
      );
    }
  });
  it("cancels every token when no one says the servers keep the rule", async () => {
    await moveToHttps(options());
    const file = readHttpsFile(machine);
    if (typeof file === "string" || !file) throw new Error(String(file));
    expect(file.state).toBe("moved");
    expect(file.keepApps).toBeUndefined();
    expect(said().some((l) => l.includes("cancelled at the move"))).toBe(false);
  });
  it("holds commands before replacing keys and leaves keys alone if the hold is refused", async () => {
    await moveToHttps(options());
    const file = readHttpsFile(machine);
    if (typeof file === "string") throw new Error(file);
    writeHttpsFile(machine, {
      ...file,
      authorities: file.authorities.map((a) => ({ ...a, notAfter: 1001 })),
    });
    const keys = secrets.sets;
    let released = false;
    log.length = 0;
    await moveToHttps(
      options({
        holdRestart: async () => false,
        releaseRestart: async () => {
          released = true;
        },
      }),
    );
    expect(secrets.sets).toBe(keys);
    expect(log).not.toContain("trust window");
    expect(log).not.toContain("restart");
    expect(released).toBe(true);
  });
  it("keeps the serving authority trusted when words become unsaved during the trust window, and retries the restart", async () => {
    await moveToHttps(options());
    const file = readHttpsFile(machine);
    if (typeof file === "string") throw new Error(file);
    const old = file.authorities.find((a) => a.current)?.fingerprint as string;
    writeHttpsFile(machine, {
      ...file,
      authorities: file.authorities.map((a) => ({ ...a, notAfter: 1001 })),
    });
    let saved = true;
    const keptKeys = secrets.sets;
    const keptAuthority = readFileSync(authorityFile(machine), "utf8");
    const keptServer = readFileSync(serverFile(machine), "utf8");
    const add = trust.add;
    trust.add = async (a) => {
      const r = await add(a);
      saved = false;
      return r;
    };
    log.length = 0;
    const r = await moveToHttps(options({ tabsSaved: async () => saved }));
    expect(r.restarted).toBeUndefined();
    expect(trust.held.has(old)).toBe(true);
    expect(log).not.toContain("removed old");
    expect(secrets.sets).toBe(keptKeys);
    expect(readFileSync(authorityFile(machine), "utf8")).toBe(keptAuthority);
    expect(readFileSync(serverFile(machine), "utf8")).toBe(keptServer);
    expect(existsSync(join(machine, "https/pending-authority.pem"))).toBe(false);
    expect(readHttpsFile(machine)).toMatchObject({ restartDue: true });
    const keys = secrets.sets;
    log.length = 0;
    await moveToHttps(options());
    expect(log).toContain("restart");
    expect(log.indexOf("removed old")).toBeGreaterThan(log.indexOf("restart"));
    expect(trust.held.has(old)).toBe(false);
    expect(secrets.sets).toBe(keys + 2);
    expect(readHttpsFile(machine)).not.toHaveProperty("restartDue");
  });
  it("keeps restartDue after a late gate refusal following key replacement", async () => {
    await moveToHttps(options());
    secrets.map.delete(keyNames(machine).server);
    let gates = 0;
    await moveToHttps(options({ tabsSaved: async () => ++gates === 1 }));
    expect(readHttpsFile(machine)).toMatchObject({ restartDue: true });
    log.length = 0;
    await moveToHttps(options());
    expect(log).toContain("restart");
    expect(readHttpsFile(machine)).not.toHaveProperty("restartDue");
  });
  it("retains trust and the pending restart when a repair must be restarted by hand", async () => {
    await moveToHttps(options());
    const file = readHttpsFile(machine);
    if (typeof file === "string") throw new Error(file);
    const old = file.authorities.find((a) => a.current)?.fingerprint as string;
    writeHttpsFile(machine, {
      ...file,
      authorities: file.authorities.map((a) => ({ ...a, notAfter: 1001 })),
    });
    await moveToHttps(options({ restart: async () => "by hand" }));
    expect(trust.held.has(old)).toBe(true);
    expect(readHttpsFile(machine)).toMatchObject({ restartDue: true });
    log.length = 0;
    await moveToHttps(options());
    expect(log).toContain("restart");
    expect(trust.held.has(old)).toBe(false);
  });
  it("keeps trust and the pending restart when the new server did not come back (Windows), saying nothing of pompom serve", async () => {
    await moveToHttps(options());
    const file = readHttpsFile(machine);
    if (typeof file === "string") throw new Error(file);
    const old = file.authorities.find((a) => a.current)?.fingerprint as string;
    writeHttpsFile(machine, {
      ...file,
      authorities: file.authorities.map((a) => ({ ...a, notAfter: 1001 })),
    });
    serving = "none";
    log.length = 0;
    const r = await moveToHttps(options({ restart: async () => "not back" }));
    expect(r.restarted).toBe("not back");
    expect(trust.held.has(old)).toBe(true);
    expect(readHttpsFile(machine)).toMatchObject({ restartDue: true });
    expect(said().join("\n")).not.toMatch(/pompom serve/);
  });
  it("goes from plain to moved in order, explaining before the system's window", async () => {
    expect(await moveToHttps(options())).toEqual({
      state: "moved",
      changed: true,
      restarted: "restarted",
    });
    const steps = log.map((l) => (l.startsWith("said:") ? "said" : l));
    const window = steps.indexOf("trust window");
    expect(steps[window - 1]).toBe("said");
    expect(log[window - 1]).toMatch(/macOS will now ask for your password, once/);
    expect(steps.slice(window)).toEqual([
      "trust window",
      "said",
      "gate",
      "asked: Close Pompom's tabs once your notes are saved, then press Return.",
      "gate",
      "restart",
      "said",
      "said",
    ]);
    const file = readHttpsFile(machine);
    expect(file).toMatchObject({ state: "moved", movedAt: 1000, host: HOST });
    expect(said().join("\n")).toMatch(/do not go past it/);
    expect(said().join("\n")).toMatch(/clip bookmark again/);
  });

  it("says a trust store's own words after the first line and before its window (Windows' warning and Yes)", async () => {
    const asks = ["The warning sounds alarming.", "Choose Yes."];
    trust = Object.assign(fakeTrust(log), { asks: () => asks });
    await moveToHttps(options());
    const window = log.indexOf("trust window");
    expect(log.slice(window - 3, window)).toEqual([
      expect.stringMatching(/^said: To trust Pompom's own certificate/),
      "said: The warning sounds alarming.",
      "said: Choose Yes.",
    ]);
  });

  it("on a first setup, says it in plain words, keeps the warning advice and asks nothing more", async () => {
    const r = await moveToHttps(options({ firstSetup: true, firefox: false }));
    expect(r).toEqual({ state: "moved", changed: true, restarted: "restarted" });
    expect(said()).toEqual([
      `said: Next, macOS asks for your password to install Pompom's certificate, so your browser can trust Pompom's address, ${HOST}. You type it into macOS's own password window; Pompom never sees it.`,
      "said: If your browser ever warns that Pompom's address is not safe, do not go past it.",
    ]);
    expect(log.indexOf("trust window")).toBe(1);
    expect(log.some((l) => l.startsWith("asked:"))).toBe(false);
    // The gate still runs: only the question is left out.
    expect(log).toContain("gate");
  });

  it("on a first setup on Linux, says Pompom installs its certificate in the browsers (final words, 23 November 2026)", async () => {
    await moveToHttps(options({ firstSetup: true, firefox: false, system: "linux" }));
    expect(said()[0]).toBe(
      `said: Next, Pompom installs its certificate in your browsers, so they can trust Pompom's address, ${HOST}.`,
    );
  });

  it("is a first setup only when nothing of HTTPS was made before", async () => {
    trust.decline = true;
    await moveToHttps(options());
    trust.decline = false;
    log = [];
    await moveToHttps(options({ firstSetup: true }));
    expect(log).toContain(
      "asked: Close Pompom's tabs once your notes are saved, then press Return.",
    );
    expect(said().join("\n")).toMatch(/clip bookmark again/);
  });

  it("gives the address with its port, the running server's or else the kept one", async () => {
    // Without the port the address refuses the connection (Fedora check of rc.3, 19 December 2026).
    const movedLine = () => said().find((l) => l.includes("Pompom is now at"));
    writeMyPort(4748, machine);
    await moveToHttps(options({ port: () => 4749 }));
    expect(movedLine()).toContain(`Pompom is now at https://${HOST}:4749. `);
    // A second person's first move: nothing of the move above.
    rmSync(machine, { recursive: true, force: true });
    machine = mkdtempSync(join(tmpdir(), "pompom-move-"));
    log = [];
    secrets = memorySecrets();
    trust = fakeTrust(log);
    serving = "plain";
    writeMyPort(4748, machine);
    await moveToHttps(options());
    expect(movedLine()).toContain(`Pompom is now at https://${HOST}:4748. `);
  });

  it("mentions Firefox only when it is installed", async () => {
    await moveToHttps(options({ firefox: false }));
    expect(said().join("\n")).not.toMatch(/Firefox/);
  });

  it("replaces an authority within a year of its end, and restarts only behind the gate (audit)", async () => {
    await moveToHttps(options());
    const file = readHttpsFile(machine) as Exclude<
      ReturnType<typeof readHttpsFile>,
      "none" | "unreadable"
    >;
    const old = file.authorities.find((a) => a.current)?.fingerprint;
    writeHttpsFile(machine, {
      ...file,
      authorities: file.authorities.map((a) =>
        a.current ? { ...a, notAfter: 1000 + 100 * 24 * 3600 * 1000 } : a,
      ),
    });
    log.length = 0;
    let saved = false;
    const r = await moveToHttps(
      options({
        tabsSaved: async () => {
          log.push("gate");
          return saved;
        },
      }),
    );
    // A tab still holding words: nothing is replaced and nothing restarts (Codex: replaced first,
    // the server went on with a certificate no longer trusted).
    expect(log).not.toContain("trust window");
    expect(log).not.toContain("restart");
    expect(r.state).toBe("moved");
    saved = true;
    log.length = 0;
    await moveToHttps(options());
    const now = readHttpsFile(machine) as typeof file;
    expect(now.authorities.find((a) => a.current)?.fingerprint).not.toBe(old);
  });

  it("asks nothing when no one can be asked, and moves all the same", async () => {
    const r = await moveToHttps(options({ ask: async () => null }));
    expect(r.state).toBe("moved");
  });

  it("stays plain, keyed, when the system's window is declined, and finishes when run again", async () => {
    trust.decline = true;
    expect((await moveToHttps(options())).state).toBe("keyed");
    expect(log).not.toContain("restart");
    expect(said().join("\n")).toMatch(/stays on plain HTTP/);
    const keys = secrets.sets;
    trust.decline = false;
    expect((await moveToHttps(options())).state).toBe("moved");
    // The same key, not a second one.
    expect(secrets.sets).toBe(keys);
  });

  it("waits behind the gate: a tab still holding unsaved words keeps it from moving", async () => {
    expect((await moveToHttps(options({ tabsSaved: async () => false }))).state).toBe("trusted");
    expect(log).not.toContain("restart");
    expect((await readHttps(machine, secrets)).state).toBe("trusted");
  });

  it("refuses while another Pompom server runs for this user, naming it", async () => {
    await expect(
      moveToHttps(options({ otherServers: async () => ["/Users/a/Other"] })),
    ).rejects.toThrow(/also running for \/Users\/a\/Other/);
    // Nothing made: at most the record that this user has not moved.
    expect(readHttpsFile(machine)).toMatchObject({ state: "plain", authorities: [] });
  });

  it("after a crash once moved was written, restarts a server still serving plain", async () => {
    await expect(
      moveToHttps(
        options({
          restart: async () => {
            throw new Error("crashed");
          },
        }),
      ),
    ).rejects.toThrow("crashed");
    expect((await readHttps(machine, secrets)).state).toBe("moved");
    log.length = 0;
    const r = await moveToHttps(options());
    expect(r.state).toBe("moved");
    expect(log).toContain("restart");
    // Moved once: not again, and no new key.
    log.length = 0;
    expect(await moveToHttps(options())).toEqual({ state: "moved", changed: false });
    expect(log).toEqual([]);
  });

  it("lets two terminals at once make one key and show one window", async () => {
    await Promise.all([moveToHttps(options()), moveToHttps(options())]);
    expect(log.filter((l) => l === "trust window")).toHaveLength(1);
    expect(secrets.sets).toBe(2);
  });

  it("renews the server's certificate alone when only its key is lost: no new authority, no window", async () => {
    await moveToHttps(options());
    const first = secrets.map.get(keyNames(machine).authority);
    const server = secrets.map.get(keyNames(machine).server);
    secrets.map.delete(keyNames(machine).server);
    log.length = 0;
    expect((await moveToHttps(options())).state).toBe("moved");
    expect(secrets.map.get(keyNames(machine).authority)).toBe(first);
    expect(secrets.map.get(keyNames(machine).server)).toMatch(/PRIVATE KEY/);
    expect(secrets.map.get(keyNames(machine).server)).not.toBe(server);
    expect(log).not.toContain("trust window");
    expect(log).toContain("restart");
  });

  it("replaces a lost key: a new authority trusted, the old one taken out, still moved", async () => {
    await moveToHttps(options());
    const first = secrets.map.get(keyNames(machine).authority);
    secrets.map.delete(keyNames(machine).authority);
    log.length = 0;
    expect((await moveToHttps(options())).state).toBe("moved");
    expect(secrets.map.get(keyNames(machine).authority)).not.toBe(first);
    expect(log, log.join("\n")).toContain("trust window");
    expect(log).toContain("removed old");
    expect(log).toContain("restart");
    const file = readHttpsFile(machine);
    if (typeof file === "string") throw new Error(file);
    expect(file.authorities).toHaveLength(1);
    expect(file.movedAt).toBe(1000);
  });

  it("says why Windows asks to delete an old certificate, just before its window (the PC check, 19 December 2026)", async () => {
    await moveToHttps(options());
    secrets.map.delete(keyNames(machine).authority);
    // As Windows' store does: the caller is told once the old one is found, before the window.
    const remove = trust.remove.bind(trust);
    trust = Object.assign(trust, {
      remove: (a: AuthorityFile, stores: string[], t?: TrustOptions) => {
        t?.beforeRemoval?.();
        return remove(a, stores);
      },
    });
    log.length = 0;
    await moveToHttps(options());
    expect(log[log.indexOf("removed old") - 1]).toBe(
      "said: Windows now asks to delete an old Pompom certificate that is no longer used: choose Yes.",
    );
  });

  it("leaves an old certificate for the next open at a terminal when a file is opened from Windows' desktop, where nothing is read", async () => {
    await moveToHttps(options());
    secrets.map.delete(keyNames(machine).authority);
    log.length = 0;
    const windows = { system: "win32" as const };
    expect((await moveToHttps(options({ ...windows, unread: true }))).state).toBe("moved");
    expect(log).not.toContain("removed old");
    const file = readHttpsFile(machine);
    if (typeof file === "string") throw new Error(file);
    expect(file.authorities).toHaveLength(2);
    // Still listed, so the next open at a terminal takes it out.
    expect((await moveToHttps(options(windows))).state).toBe("moved");
    expect(log).toContain("removed old");
  });

  it("moves on, never plain, when the file and the keyring are both gone but the certificates are here (Codex)", async () => {
    await moveToHttps(options());
    rmSync(join(machine, "https.json"));
    secrets = memorySecrets();
    log.length = 0;
    expect((await moveToHttps(options())).state).toBe("moved");
    expect(log, log.join("\n")).toContain("trust window");
    expect(said().join("\n")).toMatch(/makes a new one/);
    expect(readHttpsFile(machine)).toMatchObject({ state: "moved", movedAt: 1000 });
    // The old authority, found by its file, is taken out of the stores it may have reached.
    expect(log).toContain("removed old");
  });

  it("does nothing on a system with no secrets store, and says nothing", async () => {
    const none = {
      ...secrets,
      get: () => Promise.reject(new NotOnThisSystem("Keeping secrets", "linux")),
    };
    expect(await moveToHttps(options({ secrets: none, system: "linux" }))).toEqual({
      state: "plain",
      changed: false,
    });
    expect(readHttpsFile(machine)).toBe("none");
    expect(log).toEqual([]);
  });

  it("stays plain, saying why, where no keyring can keep the key (Linux, D16), and asks for a locked one to be unlocked", async () => {
    const keyring = (st: { running: boolean; canKeep: boolean; locked: boolean }) => ({
      ...secrets,
      state: async () => ({ ...st, providerKeyFromEnvironment: false }),
    });
    for (const st of [
      { running: false, canKeep: false, locked: false },
      { running: true, canKeep: false, locked: false },
    ]) {
      log.length = 0;
      expect(await moveToHttps(options({ secrets: keyring(st), system: "linux" }))).toEqual({
        state: "plain",
        changed: false,
      });
      expect(log.join("\n")).toMatch(/must be kept in a keyring/);
    }
    await expect(
      moveToHttps(
        options({
          secrets: keyring({ running: true, canKeep: false, locked: true }),
          system: "linux",
        }),
      ),
    ).rejects.toThrow(/keyring is locked/);
    // Nothing made: at most the record that this user has not moved.
    expect(readHttpsFile(machine)).toMatchObject({ state: "plain", authorities: [] });
    expect(secrets.map.size).toBe(0);
    // A keyring that keeps things: the move goes on, as on a Mac.
    log.length = 0;
    expect(
      (
        await moveToHttps(
          options({
            secrets: keyring({ running: true, canKeep: true, locked: false }),
            system: "linux",
          }),
        )
      ).state,
    ).toBe("moved");
  });

  it("moves nothing where no keyring runs at all, and says why: unknown, never plain (Codex)", async () => {
    const none = new SecretService({
      backend: {
        get: () => Promise.reject(new NoSecretsStore()),
        set: () => Promise.reject(new NoSecretsStore()),
        delete: () => Promise.reject(new NoSecretsStore()),
      },
    });
    expect(await moveToHttps(options({ secrets: none, system: "linux" }))).toEqual({
      state: "unknown",
      changed: false,
    });
    expect(log.join("\n")).toMatch(/must be kept in a keyring/);
    expect(readHttpsFile(machine)).toBe("none");
  });

  it("changes nothing from a terminal away from the computer's screen (SSH, Linux with no desktop)", async () => {
    for (const system of ["darwin", "linux"] as const) {
      log.length = 0;
      expect(await moveToHttps(options({ system, atScreen: false }))).toEqual({
        state: "plain",
        changed: false,
      });
      expect(log.join("\n")).toMatch(system === "linux" ? /no desktop/ : /own screen/);
      expect(log.join("\n")).not.toMatch(/trust window|restart/);
    }
    // Nothing made: at most the record that this user has not moved.
    expect(readHttpsFile(machine)).toMatchObject({ state: "plain", authorities: [] });
    expect(secrets.map.size).toBe(0);
  });

  it("refuses, changing nothing, when the secrets store does not answer: never taken for moved", async () => {
    const locked = { ...secrets, get: () => Promise.reject(new Error("locked")) };
    await expect(moveToHttps(options({ secrets: locked }))).rejects.toThrow(/did not answer/);
    // Shown as it is at the terminal (doctor --fix), never as "Something went wrong".
    await expect(moveToHttps(options({ secrets: locked }))).rejects.toBeInstanceOf(PlainError);
    expect(readHttpsFile(machine)).toBe("none");
    expect(log).toEqual([]);
  });

  it("makes the keys again after a crash part way through making them, listing nothing twice", async () => {
    // Stopped once https.json lists the new authority but before its keys are kept.
    let fail = true;
    const crashing = {
      ...secrets,
      set: async (a: string, v: string | Uint8Array) => {
        if (fail) throw new Error("crashed");
        return secrets.set(a, v);
      },
    };
    await expect(moveToHttps(options({ secrets: crashing }))).rejects.toThrow("crashed");
    expect((await readHttps(machine, secrets)).state).toBe("keyed");
    fail = false;
    expect((await moveToHttps(options())).state).toBe("moved");
    const file = readHttpsFile(machine);
    if (typeof file === "string") throw new Error(file);
    expect(file.authorities).toHaveLength(1);
    expect(file.authorities[0]).toMatchObject({ current: true, stores: ["keychain:/test"] });
    expect(file.authorities[0]?.maybe).toBeUndefined();
  });

  it("lists the authority before the trust window, so a crash while it is open leaves it listed", async () => {
    trust.add = async () => {
      throw new Error("crashed in the window");
    };
    await expect(moveToHttps(options())).rejects.toThrow("crashed in the window");
    const file = readHttpsFile(machine);
    if (typeof file === "string") throw new Error(file);
    expect(file.authorities[0]).toMatchObject({ current: true, maybe: ["keychain:/test"] });
  });

  it("keeps a store maybe reached when a later window is cancelled, so it is never forgotten", async () => {
    trust.add = async () => {
      throw new Error("crashed in the window");
    };
    await expect(moveToHttps(options())).rejects.toThrow("crashed in the window");
    trust.add = async () => ({
      reached: [],
      failed: [{ store: "keychain:/test", why: "cancelled" }],
    });
    await moveToHttps(options());
    const file = readHttpsFile(machine);
    if (typeof file === "string") throw new Error(file);
    expect(file.authorities[0]).toMatchObject({ current: true, maybe: ["keychain:/test"] });
  });

  it("keeps the certificate it has when a moved install's new one is declined, and opens as it is (review)", async () => {
    await moveToHttps(options());
    const before = readHttpsFile(machine);
    if (typeof before === "string") throw new Error(before);
    const old = before.authorities.find((a) => a.current)?.fingerprint as string;
    secrets.map.delete(keyNames(machine).authority);
    trust.decline = true;
    log.length = 0;
    const r = await moveToHttps(options());
    // Nothing was replaced, so the browser still trusts what is served: no refusal to open.
    expect(r.state).toBe("moved");
    expect(r).not.toHaveProperty("untrusted");
    expect(trust.held.has(old)).toBe(true);
    expect(log).not.toContain("restart");
    expect(said().join("\n")).toMatch(/keeps the one it has/);
  });

  it("holds commands only after the question about tabs, never while it waits for an answer (review)", async () => {
    let holding = false;
    const r = await moveToHttps(
      options({
        holdRestart: async () => {
          log.push("hold");
          holding = true;
          return true;
        },
        ask: async (q) => {
          log.push(`asked: ${q}`);
          expect(holding).toBe(false);
          return "done";
        },
      }),
    );
    expect(r.state).toBe("moved");
    const asked = log.findIndex((l) => l.startsWith("asked:"));
    expect(log.slice(asked)).toEqual(expect.arrayContaining(["hold", "restart"]));
    expect(log.indexOf("hold")).toBeGreaterThan(asked);
  });

  it("waits behind the gate before restarting a moved server still serving plain HTTP", async () => {
    await moveToHttps(options({ restart: async () => "by hand" }));
    serving = "plain";
    log.length = 0;
    const r = await moveToHttps(options({ tabsSaved: async () => false }));
    expect(r.restarted).toBeUndefined();
    expect(log).not.toContain("restart");
    expect(said().join("\n")).toMatch(/still holds words/);
  });

  it("moves on Windows as elsewhere, with Windows' own words before its window", async () => {
    const r = await moveToHttps(options({ system: "win32", firstSetup: true }));
    expect(r).toEqual({ state: "moved", changed: true, restarted: "restarted" });
    const window = log.indexOf("trust window");
    expect(log[window - 1]).toBe(
      `said: Next, Windows asks you to confirm installing Pompom's certificate, "Pompom on this computer", so your browser can trust Pompom's address, ${HOST}.`,
    );
    expect(said().join("\n")).not.toMatch(/not available on Windows/);
    expect(readHttpsFile(machine)).toMatchObject({ state: "moved" });
  });

  it("on Windows, asks for Firefox to be restarted at the end, only where it is the default and running", async () => {
    let open = true;
    const firefoxOpen = async () => {
      log.push("firefox?");
      const was = open;
      open = false;
      return was;
    };
    await moveToHttps(options({ system: "win32", firefoxOpen }));
    const asked = log.indexOf(`asked: ${FIREFOX_RESTART}`);
    expect(asked).toBeGreaterThan(-1);
    // After the gate and the restart: closing Firefox before the gate could close a tab with words.
    expect(asked).toBeGreaterThan(log.lastIndexOf("gate"));
    expect(asked).toBeGreaterThan(log.indexOf("restart"));
    // Closed when asked: nothing more is said.
    expect(said().join("\n")).not.toMatch(/Firefox is still open/);
    expect(said().join("\n")).not.toMatch(/when it next starts/);
  });

  it("on Windows, says it again when Firefox is still open after Return, and in words where no one can be asked", async () => {
    await moveToHttps(options({ system: "win32", firefoxOpen: async () => true }));
    expect(said().join("\n")).toMatch(/Firefox is still open/);
    // A fresh install: a new machine folder and store, so the window shows again.
    rmSync(machine, { recursive: true, force: true });
    machine = mkdtempSync(join(tmpdir(), "pompom-move-"));
    secrets = memorySecrets();
    log.length = 0;
    serving = "plain";
    await moveToHttps(
      options({ system: "win32", firefoxOpen: async () => true, ask: async () => null }),
    );
    expect(said()).toContain(
      "said: Firefox reads Pompom's new certificate when it starts. Close Firefox and open it again.",
    );
  });

  it("on Windows, asks nothing of Firefox when it is not the default or not running, or nothing was trusted now", async () => {
    await moveToHttps(options({ system: "win32", firefoxOpen: async () => false }));
    expect(log.some((l) => /Firefox/.test(l))).toBe(false);
    // Moved already, trusted already: a second open raises no window, so Firefox is not asked about.
    log.length = 0;
    let looked = false;
    await moveToHttps(
      options({
        system: "win32",
        firefoxOpen: async () => {
          looked = true;
          return true;
        },
      }),
    );
    expect(log).not.toContain("trust window");
    expect(looked).toBe(false);
  });

  it("on Windows, a declined window asks nothing of Firefox", async () => {
    trust.decline = true;
    await moveToHttps(options({ system: "win32", firefoxOpen: async () => true }));
    expect(log.some((l) => /Firefox/.test(l))).toBe(false);
  });

  it("on Windows, refuses naming the notebook in the way, and never asks for other servers the Mac's way", async () => {
    let othersAsked = false;
    await expect(
      moveToHttps(
        options({
          system: "win32",
          notebooks: async () => ({ refused: "Pompom for 'Work' did not answer." }),
          otherServers: async () => {
            othersAsked = true;
            return [];
          },
        }),
      ),
    ).rejects.toThrow("Pompom for 'Work' did not answer.");
    expect(log).not.toContain("trust window");
    expect(othersAsked).toBe(false);
    // Every other notebook's keeper runs a server: found and gated, they do not stop the move.
    const r = await moveToHttps(
      options({
        system: "win32",
        notebooks: async () => ({
          found: [{ vault: "/n/Work", socket: "w.key", instance: "i" }],
        }),
        otherServers: async () => ["/n/Work"],
        notebooksChanged: async () => {
          log.push("asked again");
          return undefined;
        },
      }),
    );
    expect(r.state).toBe("moved");
    // Asked again after the gate, just before moved is written.
    expect(log.indexOf("asked again")).toBeGreaterThan(log.lastIndexOf("gate"));
  });

  it("on Windows, stays plain when a server changed between the gate and writing moved", async () => {
    const r = await moveToHttps(
      options({
        system: "win32",
        notebooks: async () => ({ found: [] }),
        notebooksChanged: async () => "Pompom for 'Work' started again.",
      }),
    );
    expect(r.state).toBe("trusted");
    expect(readHttpsFile(machine)).toMatchObject({ state: "trusted" });
    expect(log).not.toContain("restart");
    expect(said()).toContain(
      "said: Pompom for 'Work' started again. Pompom stays on plain HTTP for now.",
    );
  });

  describe("refused by Windows' settings (blocked, Windows HTTPS plan section 5)", () => {
    const keysKept = () => [...secrets.map.keys()].filter((k) => k.startsWith("https-"));

    it("when Windows says it did not keep the authority: keys out, authority listed, plain kept", async () => {
      trust.add = async () => {
        log.push("trust window");
        return {
          reached: [],
          failed: [{ store: "keychain:/test", why: "Windows did not keep it", bySettings: true }],
        };
      };
      const r = await moveToHttps(
        options({ system: "win32", plainAddress: "http://127.0.0.1:4747" }),
      );
      expect(r.state).toBe("blocked");
      const file = readHttpsFile(machine);
      expect(file).toMatchObject({ state: "blocked", blockedWhy: "Windows did not keep it" });
      expect((file as { authorities: unknown[] }).authorities).toHaveLength(1);
      expect(keysKept()).toEqual([]);
      expect(said()).toContain(
        "said: This computer's settings do not let Pompom's address be made safe, so Pompom stays at http://127.0.0.1:4747.",
      );
      expect(log).not.toContain("restart");
      expect(said().join("\n")).not.toMatch(/doctor --fix to try again/);
    });

    it("when the authority is in the store after Yes but Windows' check fails twice", async () => {
      let checks = 0;
      trust.trusts = async () => {
        checks++;
        return false;
      };
      trust.checkTrust = async () => {
        checks++;
        return "untrusted" as const;
      };
      expect((await moveToHttps(options({ system: "win32" }))).state).toBe("blocked");
      // Once before the window, then twice after it.
      expect(checks).toBe(3);
      expect(readHttpsFile(machine)).toMatchObject({
        blockedWhy: "Windows does not trust Pompom's certificate though it was added",
      });
    });

    it("never when a check after Yes could not run (PowerShell failing or timing out, the store unreadable)", async () => {
      trust.trusts = async () => false;
      for (const answers of [
        ["unknown", "unknown"],
        ["untrusted", "unknown"],
        ["unknown", "untrusted"],
      ] as const) {
        rmSync(machine, { recursive: true, force: true });
        machine = mkdtempSync(join(tmpdir(), "pompom-move-"));
        let n = 0;
        trust.checkTrust = async () => answers[n++] ?? "unknown";
        const r = await moveToHttps(options({ system: "win32" }));
        expect(r.state, answers.join()).not.toBe("blocked");
        expect(readHttpsFile(machine)).not.toMatchObject({ state: "blocked" });
        expect([...secrets.map.keys()].some((k) => k.startsWith("https-"))).toBe(true);
      }
    });

    it("when the Credential Manager refuses the key; never for a time-out", async () => {
      const set = secrets.set;
      secrets.set = async () => {
        throw Object.assign(new Error("The Credential Manager could not keep the secret."), {
          name: "CredentialsError",
        });
      };
      expect((await moveToHttps(options({ system: "win32" }))).state).toBe("blocked");
      expect(log).not.toContain("trust window");
      expect(readHttpsFile(machine)).toMatchObject({ state: "blocked" });
      rmSync(machine, { recursive: true, force: true });
      machine = mkdtempSync(join(tmpdir(), "pompom-move-"));
      secrets.set = async () => {
        throw Object.assign(new Error("late"), { name: "CredentialsTimedOut" });
      };
      await expect(moveToHttps(options({ system: "win32" }))).rejects.toThrow("late");
      expect(readHttpsFile(machine)).not.toMatchObject({ state: "blocked" });
      secrets.set = set;
    });

    it("never for a No, on the Mac, or once moved", async () => {
      trust.decline = true;
      expect((await moveToHttps(options({ system: "win32" }))).state).toBe("keyed");
      trust.decline = false;
      const bySettings = async () => ({
        reached: [],
        failed: [{ store: "keychain:/test", why: "refused", bySettings: true as const }],
      });
      const add = trust.add;
      trust.add = bySettings;
      expect((await moveToHttps(options({ system: "darwin" }))).state).toBe("keyed");
      trust.add = add;
      expect((await moveToHttps(options({ system: "win32" }))).state).toBe("moved");
      // A moved install whose authority is replaced and refused stays moved.
      const file = readHttpsFile(machine) as Exclude<ReturnType<typeof readHttpsFile>, string>;
      writeHttpsFile(machine, {
        ...file,
        authorities: file.authorities.map((a) => ({ ...a, notAfter: 1001 })),
      });
      trust.add = bySettings;
      expect((await moveToHttps(options({ system: "win32" }))).state).toBe("moved");
      expect(readHttpsFile(machine)).toMatchObject({ state: "moved" });
    });

    it("keeps the state when a key cannot be taken out, so a lost file is never read as plain", async () => {
      trust.add = async () => ({
        reached: [],
        failed: [{ store: "keychain:/test", why: "refused", bySettings: true }],
      });
      secrets.delete = async () => {
        throw new Error("no answer");
      };
      expect((await moveToHttps(options({ system: "win32" }))).state).toBe("keyed");
      expect(said().join("\n")).toMatch(/could not be removed/);
    });

    it("is left as it is by pompom open, and tried again by doctor --fix", async () => {
      writeHttpsFile(machine, {
        v: 1,
        state: "blocked",
        host: HOST,
        blockedWhy: "refused",
        authorities: [],
      });
      expect(await moveToHttps(options({ system: "win32" }))).toEqual({
        state: "blocked",
        changed: false,
      });
      expect(log).toEqual([]);
      const r = await moveToHttps(options({ system: "win32", retryBlocked: true }));
      expect(r.state).toBe("moved");
      expect(readHttpsFile(machine)).not.toHaveProperty("blockedWhy");
    });
  });

  it("is never run with pompom.localhost under the test runner", async () => {
    await expect(moveToHttps(options({ host: "pompom.localhost" }))).rejects.toThrow(
      /name of their own/,
    );
  });
});
