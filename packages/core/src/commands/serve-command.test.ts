// Why `pompom serve` stopped reaches the terminal in Pompom's own words, through the privacy
// boundary's fixed errors: the move to HTTPS, a vault folder gone, a new version.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { DamagedDatabase } from "../platform/damaged-database.ts";
import { runForClient } from "../privacy/egress.ts";
import { notTheVersion, TRIAL_COUNT_VARIABLE } from "../update/trial.ts";
import { VaultHeldError } from "../write/writer.ts";
import { Context } from "./context.ts";
import { CommandError, EXIT_CODES, PlainError } from "./registry.ts";
import { serve, settlesOn } from "./serve-command.ts";

const SAMPLE = join(import.meta.dirname, "../../../../fixtures/sample-vault");

let dir: string;
let saved: { home?: string; cache?: string };

// Fixtures must not inherit group-write access from the runner.
const savedUmask = process.umask(0o022);
afterAll(() => {
  process.umask(savedUmask);
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-serve-"));
  mkdirSync(join(dir, "home"));
  cpSync(SAMPLE, join(dir, "vault"), { recursive: true });
  saved = { home: process.env.POMPOM_HOME, cache: process.env.POMPOM_CACHE };
  process.env.POMPOM_HOME = join(dir, "home");
  process.env.POMPOM_CACHE = join(dir, "home", "caches");
});
afterEach(() => {
  process.env.POMPOM_HOME = saved.home;
  process.env.POMPOM_CACHE = saved.cache;
  rmSync(dir, { recursive: true, force: true });
});

it("says why the server stopped as Pompom wrote it, never as the fixed 'Something went wrong'", async () => {
  const why =
    "Pompom moved to HTTPS, so this server, still on plain HTTP, stopped. Start it again: it then serves HTTPS.";
  let closed = false;
  const ctx = new Context({
    vault: join(dir, "vault"),
    client: "cli",
    shell: {
      startServer: async () => ({
        url: "http://127.0.0.1:1",
        openSignIn: async () => ({ opened: false, why: "not in this test" }),
        close: async () => {
          closed = true;
        },
        lost: Promise.resolve(why),
      }),
      selfCommand: () => [],
      untilStopped: () => new Promise(() => {}),
    },
  });
  try {
    await expect(runForClient(serve, ctx, { port: 0, open: false })).rejects.toThrow(why);
    expect(closed).toBe(true);
  } finally {
    ctx.close();
  }
});

it("with --open, asks the server it started to open the browser, and says why when it could not", async () => {
  const asked: string[] = [];
  const said: string[] = [];
  const ctx = new Context({
    vault: join(dir, "vault"),
    client: "cli",
    progress: (m) => said.push(m),
    shell: {
      startServer: async () => ({
        url: "http://127.0.0.1:1",
        openSignIn: async () => {
          asked.push("open");
          return { opened: false, why: "A browser is opening already. Try again in a moment." };
        },
        close: async () => {},
        lost: Promise.resolve("The vault folder went."),
      }),
      selfCommand: () => [],
      untilStopped: () => new Promise(() => {}),
    },
  });
  try {
    await expect(runForClient(serve, ctx, { port: 0, open: true })).rejects.toThrow();
    expect(asked).toEqual(["open"]);
    // Written to a file (not a terminal) it carries the time first.
    expect(said.join("\n")).toContain("A browser is opening already. Try again in a moment.");
  } finally {
    ctx.close();
  }
});

it("ends with exit 75 when a restart is asked, so the login service starts it again and never calls it a crash", async () => {
  let closed = false;
  const ctx = new Context({
    vault: join(dir, "vault"),
    client: "cli",
    shell: {
      startServer: async () => ({
        url: "http://127.0.0.1:1",
        openSignIn: async () => ({ opened: false, why: "not in this test" }),
        close: async () => {
          closed = true;
        },
        lost: new Promise<string>(() => {}),
        stopAsked: new Promise<void>(() => {}),
        restartAsked: Promise.resolve(),
      }),
      selfCommand: () => [],
      untilStopped: () => new Promise(() => {}),
    },
  });
  try {
    const e = await runForClient(serve, ctx, { port: 0, open: false }).catch((x) => x);
    expect(e).toBeInstanceOf(CommandError);
    expect(e.code).toBe("restart");
    expect(EXIT_CODES[e.code as keyof typeof EXIT_CODES]).toBe(75);
    expect(e.message).toBe("Restarting, as asked: Pompom starts again in a moment.");
    expect(closed).toBe(true);
  } finally {
    ctx.close();
  }
});

describe("a start of a version on trial (docs/update-resilience-plan.md, 2.1)", () => {
  /** The count the keeper named for this start, as it does in the environment. */
  const counting = (n: number) => {
    const count = join(dir, "update-count-0123456789abcdef-svc");
    writeFileSync(count, `${n}\n`);
    process.env[TRIAL_COUNT_VARIABLE] = count;
    return () => readFileSync(count, "utf8").trim();
  };
  afterEach(() => {
    delete process.env[TRIAL_COUNT_VARIABLE];
  });
  const run = async (
    startServer: () => Promise<unknown>,
    vault = join(dir, "vault"),
    tweak?: (ctx: Context) => void,
  ) => {
    const ctx = new Context({
      vault,
      client: "cli",
      shell: {
        startServer: startServer as never,
        selfCommand: () => [],
        untilStopped: () => Promise.resolve(),
      },
    });
    tweak?.(ctx);
    try {
      return await runForClient(serve, ctx, { port: 0, open: false }).catch((e: unknown) => e);
    } finally {
      ctx.close();
    }
  };
  const server = async () => ({
    url: "http://127.0.0.1:1",
    openSignIn: async () => ({ opened: true }),
    close: async () => {},
    lost: new Promise(() => {}),
  });

  it("stopped by the user: this start is taken back", async () => {
    const count = counting(3);
    await run(server);
    expect(count()).toBe("2");
  });

  it("the port held: not the version's fault, this start is taken back", async () => {
    const count = counting(3);
    const held = Object.assign(new Error("Pompom's port is taken."), {
      cause: Object.assign(new Error("listen"), { code: "EADDRINUSE" }),
    });
    await run(async () => {
      throw held;
    });
    expect(count()).toBe("2");
  });

  it("the port the login service could not hold, or the vault open elsewhere: Pompom's own mark (ultrareview)", async () => {
    const count = counting(3);
    await run(async () => {
      throw notTheVersion(new PlainError("failed", "launchd could not hold port 4747."));
    });
    expect(count()).toBe("2");
    const held = counting(3);
    await run(async () => {
      throw new Error("The vault is already open in another Pompom.", {
        cause: new VaultHeldError("held", "server"),
      });
    });
    expect(held()).toBe("2");
  });

  it("no vault there: not the version's fault either", async () => {
    const count = counting(3);
    await run(server, join(dir, "gone"));
    expect(count()).toBe("2");
  });

  it("a fault met while opening the vault that is not its absence counts (ultrareview)", async () => {
    const count = counting(3);
    await run(server, join(dir, "vault"), (ctx) => {
      ctx.vault = () => {
        throw new TypeError("readMachineConfig broke");
      };
    });
    expect(count()).toBe("3");
  });

  it("the disk full as the cache folder is made, before the server starts: not the version's fault (Codex)", async () => {
    const count = counting(3);
    let started = false;
    const e = await run(
      async () => {
        started = true;
        return server();
      },
      join(dir, "vault"),
      (ctx) => {
        ctx.cacheDir = () => {
          throw Object.assign(new Error("no space"), { code: "ENOSPC" });
        };
      },
    );
    expect(e).toBeInstanceOf(Error);
    expect(started).toBe(false);
    expect(count()).toBe("2");
  });

  it("taken back after a minute of serving on Windows only: elsewhere a hard death still counts (Claude review)", () => {
    expect(settlesOn("win32")).toBe(true);
    expect(settlesOn("darwin")).toBe(false);
    expect(settlesOn("linux")).toBe(false);
  });

  it("a damaged database is not the version's fault; a schema this version cannot read counts", async () => {
    const stoppedBy = (message: string) => async () => {
      throw new DamagedDatabase(join(dir, "index.db"), "cache", {
        cause: Object.assign(new Error(message), { code: "SQLITE_CORRUPT" }),
      });
    };
    const damaged = counting(3);
    await run(stoppedBy("database disk image is malformed"));
    expect(damaged()).toBe("2");
    const schema = counting(3);
    await run(stoppedBy("malformed database schema (meta)"));
    expect(schema()).toBe("3");
  });

  it("any other failure counts", async () => {
    const count = counting(3);
    await run(async () => {
      throw new TypeError("x is undefined");
    });
    expect(count()).toBe("3");
  });
});
