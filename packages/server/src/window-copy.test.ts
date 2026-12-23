// The Dock app's window copy (docs/dock-step2-plan.md, 2.2), with a stand-in copy: a small Node
// program that speaks the frames, says hello and `ready`, and logs what it is asked.
import { execFileSync, spawn as nodeSpawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { STAND_IN } from "../../../test/window-stand-in.ts";
import { type Login, PERSON_QUIT_FILE, PersonQuit } from "./person-quit.ts";
import { AttachTokens, newCopyId } from "./window-attach.ts";
import {
  detachedSpawn,
  MOST_STARTS_A_MINUTE,
  MOST_UNSETTLED,
  MOST_WAITING_OPENS,
  WINDOW_ARGS,
  WindowCopy,
  type WindowCopyOptions,
  WRITING_AID_KEYS,
} from "./window-copy.ts";

let dir: string;
let copies: WindowCopy[] = [];
afterEach(() => {
  for (const c of copies) {
    const pid = c.pid;
    c.stop();
    if (pid) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  }
  copies = [];
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function setUp(
  mode:
    | "state"
    | "bad-state"
    | "state-end"
    | "normal"
    | "exit"
    | "old"
    | "quit"
    | "received"
    | "received-quit"
    | "flood"
    | "mute"
    | "staging-held"
    | "slow-token"
    | "keeps"
    | "quit-mute",
  o: Partial<WindowCopyOptions> = {},
) {
  dir = mkdtempSync(join(tmpdir(), "pompom-window-copy-"));
  const script = join(dir, "stand-in.cjs");
  writeFileSync(script, STAND_IN);
  const log = join(dir, "log");
  writeFileSync(log, "");
  const events: { ev: string; generation: number }[] = [];
  const logged: string[] = [];
  const ends: { generation: number; why: string }[] = [];
  let starts = 0;
  const copy = new WindowCopy({
    machine: join(dir, "machine"),
    program: process.execPath,
    args: [script, log, mode],
    peerCheck: async () => true,
    onEvent: (e, generation) => events.push({ ev: e.ev, generation }),
    onEnd: (generation, why) => ends.push({ generation, why }),
    log: (m) => logged.push(m),
    ...o,
    spawn: (program, args) => {
      starts++;
      return (
        // The copy's own start, so the process group is the real one.
        (o.spawn ?? detachedSpawn)(program, args)
      );
    },
  });
  copies.push(copy);
  return { copy, events, ends, log, logged, starts: () => starts };
}

const until = async (ok: () => boolean, ms = 30_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("Waited too long.");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const groupOf = (pid: number) =>
  Number(
    execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(pid)])
      .toString()
      .trim(),
  );

test.skipIf(process.platform === "win32")(
  "the copy starts once, in a process group of its own, and is told to the server once genuine",
  async () => {
    const { copy, events } = setUp("normal");
    expect(copy.start()).toBe(true);
    expect(copy.start()).toBe(false);
    await until(() => events.length > 0);
    expect(events).toEqual([{ ev: "ready", generation: 1 }]);
    expect(copy.channel).toBeDefined();
    const pid = copy.pid as number;
    expect(groupOf(pid)).toBe(pid);
    expect(groupOf(pid)).not.toBe(groupOf(process.pid));
  },
);

test.skipIf(process.platform === "win32")(
  "the copy is started with the writing aids turned off by launch arguments, and nothing else (3.5)",
  async () => {
    dir = mkdtempSync(join(tmpdir(), "pompom-window-copy-"));
    const script = join(dir, "stand-in.cjs");
    writeFileSync(script, STAND_IN);
    const log = join(dir, "log");
    writeFileSync(log, "");
    let asked: { program: string; args: string[] } | undefined;
    const events: string[] = [];
    // No `args`: the copy's own start, as the server makes it. The stand-in runs in its place.
    const copy = new WindowCopy({
      program: "/Applications/Pompom.app/Contents/MacOS/Open",
      peerCheck: async () => true,
      onEvent: (e) => events.push(e.ev),
      onEnd: () => {},
      log: () => {},
      spawn: (program, args) => {
        asked = { program, args };
        return detachedSpawn(process.execPath, [script, log, "normal"]);
      },
    });
    copies.push(copy);
    expect(copy.start()).toBe(true);
    await until(() => events.includes("ready"));
    expect(asked?.program).toBe("/Applications/Pompom.app/Contents/MacOS/Open");
    expect(asked?.args).toEqual([
      "--window",
      "-NSAutomaticSpellingCorrectionEnabled",
      "NO",
      "-NSAutomaticQuoteSubstitutionEnabled",
      "NO",
      "-NSAutomaticDashSubstitutionEnabled",
      "NO",
      "-NSAutomaticTextReplacementEnabled",
      "NO",
      "-WebAutomaticSpellingCorrectionEnabled",
      "NO",
      "-WebAutomaticQuoteSubstitutionEnabled",
      "NO",
      "-WebAutomaticDashSubstitutionEnabled",
      "NO",
      "-WebAutomaticTextReplacementEnabled",
      "NO",
    ]);
    expect(asked?.args).toEqual(WINDOW_ARGS);
  },
);

test("the writing aids the server turns off are the ones the copy's start accepts (rules.swift)", () => {
  const swift = readFileSync(join(import.meta.dirname, "../../../apps/open/rules.swift"), "utf8");
  const list = /let WRITING_AID_KEYS = \[([^\]]*)\]/.exec(swift)?.[1] ?? "";
  const keys = [...list.matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]);
  expect(keys).toEqual([...WRITING_AID_KEYS]);
});

test.skipIf(process.platform === "win32")(
  "no copy starts while the app is rebuilt after an update: held, then started once, when it is done",
  async () => {
    // the Mac's second test account, 18 November 2026: started from the old program, the copy ended start after start.
    let built!: () => void;
    const appReady = new Promise<void>((r) => {
      built = r;
    });
    const { copy, events, starts } = setUp("normal", { appReady });
    expect(copy.start()).toBe(false);
    expect(copy.start()).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    expect(starts()).toBe(0);
    expect(copy.pid).toBeUndefined();
    built();
    await until(() => events.length > 0);
    expect(starts()).toBe(1);
    expect(events).toEqual([{ ev: "ready", generation: 1 }]);
  },
);

test.skipIf(process.platform === "win32")(
  "a build that fails still lets the copy start from the app in place",
  async () => {
    const { copy, events, starts } = setUp("normal", {
      appReady: Promise.reject(new Error("no build")),
    });
    copy.start();
    await until(() => events.length > 0);
    expect(starts()).toBe(1);
  },
);

test.skipIf(process.platform === "win32")(
  "a build that takes too long still lets the copy start from the app in place",
  async () => {
    const { copy, events, starts } = setUp("normal", {
      appReady: new Promise(() => {}),
      appReadyWaitMs: 300,
    });
    expect(copy.start()).toBe(false);
    expect(starts()).toBe(0);
    await until(() => events.length > 0);
    expect(starts()).toBe(1);
  },
);

test.skipIf(process.platform === "win32")(
  "a server stopping while the app is rebuilt starts no copy once it is done",
  async () => {
    let built!: () => void;
    const appReady = new Promise<void>((r) => {
      built = r;
    });
    const { copy, starts } = setUp("normal", { appReady });
    copy.start();
    copy.stop();
    built();
    await new Promise((r) => setTimeout(r, 200));
    expect(starts()).toBe(0);
  },
);

test("a copy that is not the genuine Open is stopped, and nothing it said is told", async () => {
  let checked = 0;
  const { copy, events, ends, starts } = setUp("normal", {
    peerCheck: async () => {
      checked++;
      return false;
    },
  });
  copy.start();
  await until(() => ends.some((e) => e.why === "not-genuine"));
  expect(checked).toBeGreaterThan(0);
  expect(events).toEqual([]);
  expect(copy.channel).toBeUndefined();
  // Starting the same program again cannot help: given up.
  await new Promise((r) => setTimeout(r, 300));
  expect(copy.gaveUp).toBe(true);
  expect(copy.start()).toBe(false);
  expect(starts()).toBe(1);
});

test("a copy that exits is started again, at most three times a minute", async () => {
  let clock = 1_000_000;
  const { copy, ends, starts } = setUp("exit", { now: () => clock });
  copy.start();
  await until(() => ends.length >= MOST_STARTS_A_MINUTE);
  await new Promise((r) => setTimeout(r, 200));
  expect(starts()).toBe(MOST_STARTS_A_MINUTE);
  expect(copy.generation).toBe(MOST_STARTS_A_MINUTE);
  // A minute on, it may start again.
  clock += 60_000;
  expect(copy.start()).toBe(true);
  expect(starts()).toBe(MOST_STARTS_A_MINUTE + 1);
});

test("a copy of another version is retired, and its replacement counts toward the limit", async () => {
  const { copy, ends, log, starts } = setUp("old");
  copy.start();
  await until(() => starts() >= MOST_STARTS_A_MINUTE);
  await until(() => ends.length >= MOST_STARTS_A_MINUTE);
  await new Promise((r) => setTimeout(r, 200));
  expect(starts()).toBe(MOST_STARTS_A_MINUTE);
  expect(ends.some((e) => e.why === "retired")).toBe(true);
  expect(readFileSync(log, "utf8")).toContain('"retire":true');
});

test("stopping the server leaves the copy running, never sent quit", async () => {
  const { copy, events, log } = setUp("normal");
  copy.start();
  await until(() => events.length > 0);
  const pid = copy.pid as number;
  copy.stop();
  await until(() => readFileSync(log, "utf8").includes("stdin ended"));
  expect(() => process.kill(pid, 0)).not.toThrow();
  expect(readFileSync(log, "utf8")).not.toContain('"op":"quit"');
  expect(copy.start()).toBe(false);
  process.kill(pid, "SIGKILL");
});

test("the peer check is asked for the very process started, and again before an open is told", async () => {
  const asked: number[] = [];
  const { copy, events } = setUp("received", {
    peerCheck: async (_, { pid }) => {
      asked.push(pid);
      return true;
    },
  });
  copy.start();
  await until(() => events.some((e) => e.ev === "received"));
  expect(events.map((e) => e.ev)).toEqual(["ready", "received"]);
  expect(asked).toEqual([copy.pid, copy.pid]);
});

test("a file dropped on the tile is told only after the peer check, as an open is (dock-steps4-6-plan, 4.3)", async () => {
  const asked: number[] = [];
  const { copy, events } = setUp("staging-held", {
    peerCheck: async (_, { pid }) => {
      asked.push(pid);
      return true;
    },
  });
  copy.start();
  await until(() => events.some((e) => e.ev === "staged"));
  expect(events.map((e) => e.ev)).toEqual(["ready", "stage-ask", "staged"]);
  // Once at the hello, then once before each.
  expect(asked).toEqual([copy.pid, copy.pid, copy.pid]);
});

test("a file dropped on the tile of a copy found not genuine is never told", async () => {
  let calls = 0;
  const { copy, events } = setUp("staging-held", { peerCheck: async () => ++calls === 1 });
  copy.start();
  await until(() => calls >= 2);
  await new Promise((r) => setTimeout(r, 300));
  expect(events.map((e) => e.ev)).not.toContain("stage-ask");
  expect(events.map((e) => e.ev)).not.toContain("staged");
});

test("a copy that says quit-asked and ends at once is not started again", async () => {
  const { copy, events, starts } = setUp("quit");
  copy.start();
  await until(() => events.some((e) => e.ev === "quit-asked"));
  await until(() => copy.pid === undefined);
  await new Promise((r) => setTimeout(r, 300));
  expect(starts()).toBe(1);
});

test("a copy that keeps ending as it starts is given up after six starts in a row", async () => {
  let clock = 1_000_000;
  const { copy, starts } = setUp("exit", {
    now: () => clock,
    // A minute between starts, so only the six in a row stop it, never the three a minute.
    spawn: (p, a) => {
      clock += 61_000;
      return detachedSpawn(p, a);
    },
  });
  copy.start();
  await until(() => copy.gaveUp);
  expect(starts()).toBe(MOST_UNSETTLED);
});

test("a program that cannot start is heard, never thrown, and tried again later", async () => {
  const { copy, logged } = setUp("normal", {
    // Gone since it was looked for: the start fails after spawn returns.
    spawn: () => nodeSpawn("/nonexistent/Pompom.app/Open", ["--window"], { detached: true }),
  });
  expect(copy.start()).toBe(false);
  await new Promise((r) => setTimeout(r, 300));
  expect(logged).toContain("The Dock app's window copy could not be started.");
  expect(copy.channel).toBeUndefined();
  expect(copy.gaveUp).toBe(false);
});

test("a copy that ends while its check runs never gives up on its replacement", async () => {
  let calls = 0;
  const { copy, events } = setUp("normal", {
    peerCheck: async () => {
      calls++;
      if (calls > 1) return true;
      // The first copy is killed while it is checked, and the check then says no.
      process.kill(copy.pid as number, "SIGKILL");
      await new Promise((r) => setTimeout(r, 300));
      return false;
    },
  });
  copy.start();
  await until(() => events.some((e) => e.generation === 2));
  // The first check's late no comes after the replacement attached.
  await new Promise((r) => setTimeout(r, 600));
  expect(copy.gaveUp).toBe(false);
  expect(copy.channel).toBeDefined();
});

// Not on Windows: the copy is macOS's alone, and its stand-in timed out there once on a busy runner.
test.skipIf(process.platform === "win32")(
  "a quit-asked behind an open's check is told though the copy ended, and it is not started again",
  async () => {
    let calls = 0;
    const { copy, events, starts } = setUp("received-quit", {
      peerCheck: async () => {
        calls++;
        // The open's check takes a while; by its end the copy has gone.
        if (calls > 1) await new Promise((r) => setTimeout(r, 300));
        return calls === 1;
      },
    });
    copy.start();
    await until(() => events.some((e) => e.ev === "quit-asked"));
    await until(() => copy.pid === undefined);
    await new Promise((r) => setTimeout(r, 500));
    expect(events.map((e) => e.ev)).not.toContain("received");
    expect(starts()).toBe(1);
    expect(copy.gaveUp).toBe(false);
  },
);

test.skipIf(process.platform === "win32")(
  "a copy left by a stopping server is never ended later",
  async () => {
    const { copy, events } = setUp("normal", { exitGraceMs: 50 });
    copy.start();
    await until(() => events.length > 0);
    const pid = copy.pid as number;
    copy.stop();
    await new Promise((r) => setTimeout(r, 400));
    expect(() => process.kill(pid, 0)).not.toThrow();
    process.kill(pid, "SIGKILL");
  },
);

test("opens sent faster than they are checked are bounded", async () => {
  let checks = 0;
  const { copy, events, logged } = setUp("flood", {
    peerCheck: async () => {
      checks++;
      await new Promise((r) => setTimeout(r, 20));
      return true;
    },
  });
  copy.start();
  await until(() => logged.some((m) => m.includes("faster than they could be checked")));
  await new Promise((r) => setTimeout(r, 1_000));
  const opens = events.filter((e) => e.ev === "received").length;
  expect(opens).toBeGreaterThan(0);
  expect(opens).toBeLessThanOrEqual(MOST_WAITING_OPENS + 1);
  // One check at the hello and one for each open told, never one for each open sent.
  expect(checks).toBeLessThanOrEqual(MOST_WAITING_OPENS + 2);
  expect(copy.channel).toBeDefined();
});

test("a quit said while the first check runs is told, and the copy not started again", async () => {
  const { copy, events, starts } = setUp("quit", {
    peerCheck: async () => {
      await new Promise((r) => setTimeout(r, 300));
      return true;
    },
  });
  copy.start();
  await until(() => events.some((e) => e.ev === "quit-asked"));
  await new Promise((r) => setTimeout(r, 300));
  expect(starts()).toBe(1);
});

test.skipIf(process.platform === "win32")(
  "a stop after the copy's end of the channel closed never ends it later",
  async () => {
    const { copy, events, ends } = setUp("mute", { exitGraceMs: 200 });
    copy.start();
    await until(() => events.length > 0);
    const pid = copy.pid as number;
    // Its output ended: the grace before it is ended has begun; then the server stops.
    await until(() => ends.length > 0);
    copy.stop();
    await new Promise((r) => setTimeout(r, 500));
    expect(() => process.kill(pid, 0)).not.toThrow();
    process.kill(pid, "SIGKILL");
  },
);

test.skipIf(process.platform === "win32")(
  "a copy that does not answer its token in time is let go, so the token it replaces never stays valid (Codex)",
  async () => {
    const tokensDir = mkdtempSync(join(tmpdir(), "pompom-window-tokens-"));
    const file = join(tokensDir, "window-attach.json");
    try {
      const { copy, ends } = setUp("slow-token", {
        tokens: new AttachTokens(file),
        tokenAnswerMs: 200,
      });
      copy.begin({ waitMs: 0 });
      // Its answer would come at 600 ms: the channel is let go at 200, the generation ends and its
      // hashes go with it, rather than staying beside a token the copy then takes.
      await until(() => ends.some((e) => e.why === "broken"));
      expect(new AttachTokens(file).held()).toBe(false);
    } finally {
      rmSync(tokensDir, { recursive: true, force: true });
    }
  },
);

/** A copy with a cache of its own for the re-attach hashes, attached and holding its token. */
async function attachedWithToken(
  mode: "normal" | "keeps" | "quit-mute",
  o: Partial<WindowCopyOptions> = {},
) {
  const tokensDir = mkdtempSync(join(tmpdir(), "pompom-window-tokens-"));
  const file = join(tokensDir, "window-attach.json");
  const set = setUp(mode, { tokens: new AttachTokens(file), ...o });
  set.copy.begin({ waitMs: 0 });
  await until(() => readFileSync(set.log, "utf8").includes("token "));
  await until(() => new AttachTokens(file).held());
  return { ...set, file, done: () => rmSync(tokensDir, { recursive: true, force: true }) };
}

test.skipIf(process.platform === "win32")(
  "told quit, the copy quits: its generation ends, every hash goes, and no copy starts again (2.7)",
  async () => {
    const { copy, ends, log, file, starts, done } = await attachedWithToken("normal");
    try {
      expect(await copy.quit()).toBe("quit");
      expect(readFileSync(log, "utf8")).toContain('"op":"quit"');
      expect(ends.map((e) => e.generation)).toEqual([1]);
      expect(new AttachTokens(file).held()).toBe(false);
      await until(() => copy.pid === undefined);
      await new Promise((r) => setTimeout(r, 300));
      expect(starts()).toBe(1);
      expect(copy.start()).toBe(false);
    } finally {
      done();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "a copy whose person keeps unsaved words keeps running, though its generation and hashes end (2.7)",
  async () => {
    const { copy, ends, file, done } = await attachedWithToken("keeps", { exitGraceMs: 100 });
    try {
      const pid = copy.pid as number;
      expect(await copy.quit()).toBe("kept");
      expect(ends.map((e) => e.generation)).toEqual([1]);
      expect(new AttachTokens(file).held()).toBe(false);
      // Never ended by the server, before its stop or after it.
      await new Promise((r) => setTimeout(r, 300));
      expect(() => process.kill(pid, 0)).not.toThrow();
      copy.stop();
      await new Promise((r) => setTimeout(r, 300));
      expect(() => process.kill(pid, 0)).not.toThrow();
    } finally {
      done();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "a copy that never answers quit holds it only for the wait, and its hashes go all the same (2.7)",
  async () => {
    const { copy, ends, file, done } = await attachedWithToken("quit-mute", { quitWaitMs: 200 });
    try {
      const start = Date.now();
      expect(await copy.quit()).toBe("no-answer");
      expect(Date.now() - start).toBeLessThan(2_000);
      expect(ends.map((e) => e.generation)).toEqual([1]);
      expect(new AttachTokens(file).held()).toBe(false);
    } finally {
      done();
    }
  },
);

test("quit with no copy attached clears the hashes and starts none (2.7)", async () => {
  const tokensDir = mkdtempSync(join(tmpdir(), "pompom-window-tokens-"));
  const file = join(tokensDir, "window-attach.json");
  try {
    const tokens = new AttachTokens(file);
    tokens.issue(newCopyId(), 4);
    const { copy, starts } = setUp("normal", { tokens: new AttachTokens(file) });
    // Waiting for a copy to come back, as a new server does: quit ends the wait's hope too.
    copy.begin({ waitMs: 200 });
    expect(await copy.quit()).toBe("none");
    expect(new AttachTokens(file).held()).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    expect(starts()).toBe(0);
  } finally {
    rmSync(tokensDir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")(
  "quit asked while the copy is still being checked: it is told quit once found genuine, and no hash is written (Opus, 2.7)",
  async () => {
    const tokensDir = mkdtempSync(join(tmpdir(), "pompom-window-tokens-"));
    const file = join(tokensDir, "window-attach.json");
    let release: (() => void) | undefined;
    const checked = new Promise<void>((r) => {
      release = r;
    });
    try {
      const { copy, ends, log, events } = setUp("normal", {
        tokens: new AttachTokens(file),
        peerCheck: async () => {
          await checked;
          return true;
        },
      });
      copy.begin({ waitMs: 0 });
      await until(() => readFileSync(log, "utf8").includes("started"));
      expect(await copy.quit()).toBe("none");
      release?.();
      await until(() => readFileSync(log, "utf8").includes('"op":"quit"'));
      expect(readFileSync(log, "utf8")).not.toContain("token ");
      expect(new AttachTokens(file).held()).toBe(false);
      expect(ends.map((e) => e.generation)).toEqual([1]);
      expect(events).toEqual([]);
    } finally {
      rmSync(tokensDir, { recursive: true, force: true });
    }
  },
);

test("an attach asked once quit is asked is refused, during the wait and after a peer check (Opus, 2.7)", async () => {
  const tokensDir = mkdtempSync(join(tmpdir(), "pompom-window-tokens-"));
  const file = join(tokensDir, "window-attach.json");
  try {
    const token = new AttachTokens(file).issue(newCopyId(), 2);
    let release: (() => void) | undefined;
    const checked = new Promise<void>((r) => {
      release = r;
    });
    const { copy } = setUp("normal", {
      tokens: new AttachTokens(file),
      peerCheck: async () => {
        await checked;
        return true;
      },
    });
    copy.begin({ waitMs: 5_000 });
    const socket = new Socket();
    let accepted = false;
    // In flight: its token redeemed, its peer check waiting, when quit comes.
    const inFlight = copy.adopt(socket, {
      token,
      pid: process.pid,
      accept: () => {
        accepted = true;
        return true;
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    const quit = copy.quit();
    release?.();
    expect(await inFlight).toBe("refused");
    expect(await quit).toBe("none");
    expect(accepted).toBe(false);
    expect(new AttachTokens(file).held()).toBe(false);
    // And one asked after.
    expect(await copy.adopt(socket, { token, pid: process.pid, accept: () => true })).toBe(
      "refused",
    );
    socket.destroy();
  } finally {
    rmSync(tokensDir, { recursive: true, force: true });
  }
});

test("a malformed window-state ends the channel without reaching the store", async () => {
  const { copy, ends } = setUp("bad-state");
  copy.start();
  await until(() => ends.some((e) => e.why === "out-of-protocol"));
  expect(copy.windowFields(0)).toEqual({ slot: 0 });
});

// Not on Windows: a pipe the stand-in ends there is seen only when it exits; the copy is a Mac's alone.
test.skipIf(process.platform === "win32")(
  "a final window state is kept even when the pipe ends before its queued event is told",
  async () => {
    const { copy, ends } = setUp("state-end");
    copy.start();
    await until(() => ends.length > 0);
    await until(() => copy.windowFields(0).state?.x === 31);
    const saved = JSON.parse(readFileSync(join(dir, "machine", "window-state.json"), "utf8"));
    expect(saved.slots[0].x).toBe(31);
  },
);

test("a window-closed event flushes its slot before it is told to the server", async () => {
  let atClose: unknown;
  const { copy } = setUp("state", {
    onEvent: (event) => {
      if (event.ev === "window-closed")
        atClose = JSON.parse(readFileSync(join(dir, "machine", "window-state.json"), "utf8"));
    },
  });
  copy.start();
  await until(() => atClose !== undefined);
  expect(atClose).toMatchObject({ slots: { 0: { x: 30 } } });
});

// The user's Quit kept until the next login or until they open Pompom (dock-steps4-6-plan 6.1).
// The login is a stand-in; the record lives in a folder of the test's own.
function keptQuit(login: { now: Login }) {
  const folder = mkdtempSync(join(tmpdir(), "pompom-window-quit-"));
  quitFolders.push(folder);
  const machine = join(folder, "machine");
  return {
    machine,
    personQuit: new PersonQuit(machine, { login: async () => login.now }),
  };
}
let quitFolders: string[] = [];
afterEach(() => {
  for (const f of quitFolders) rmSync(f, { recursive: true, force: true });
  quitFolders = [];
});
const LOGIN: Login = { pid: 4242, started: "Sat Nov 21 09:00:00 2026" };

async function quitByPerson(personQuit: PersonQuit, machine: string) {
  const first = setUp("quit", { personQuit });
  first.copy.start();
  await until(() => first.events.some((e) => e.ev === "quit-asked"));
  await until(() => first.copy.pid === undefined);
  await until(() => existsSync(join(machine, PERSON_QUIT_FILE)));
  expect(first.starts()).toBe(1);
}

test("the user's Quit holds across a restart; their open brings the copy back (6.1)", async () => {
  const { machine, personQuit } = keptQuit({ now: LOGIN });
  await quitByPerson(personQuit, machine);
  // The next server, after an update's restart.
  const next = setUp("normal", { personQuit });
  next.copy.begin({ waitMs: 0 });
  await new Promise((r) => setTimeout(r, 300));
  expect(next.starts()).toBe(0);
  // As doctor says it (6.3).
  expect(next.copy.state).toBe("quit");
  next.copy.start();
  expect(next.starts()).toBe(0);
  // The user opens Pompom: the copy starts and the record is gone.
  next.copy.reopen();
  await until(() => next.copy.pid !== undefined);
  expect(next.starts()).toBe(1);
  await until(() => next.copy.state === "running");
  expect(existsSync(join(machine, PERSON_QUIT_FILE))).toBe(false);
});

test("the user's Quit in the same server: their open starts the copy again (6.1)", async () => {
  const { machine, personQuit } = keptQuit({ now: LOGIN });
  const { copy, events, starts } = setUp("quit", { personQuit });
  copy.start();
  await until(() => events.some((e) => e.ev === "quit-asked"));
  await until(() => copy.pid === undefined);
  await until(() => existsSync(join(machine, PERSON_QUIT_FILE)));
  copy.reopen();
  await until(() => starts() === 2);
});

test("another login lets the user's Quit go: the copy starts (6.1)", async () => {
  const login = { now: LOGIN };
  const { machine, personQuit } = keptQuit(login);
  await quitByPerson(personQuit, machine);
  login.now = { pid: 4243, started: "Sun Nov 22 09:00:00 2026" };
  const next = setUp("normal", { personQuit });
  next.copy.begin({ waitMs: 0 });
  await until(() => next.starts() === 1);
  expect(existsSync(join(machine, PERSON_QUIT_FILE))).toBe(false);
});

test("a login that cannot be read keeps the user's Quit: no copy (6.1)", async () => {
  const login: { now: Login } = { now: LOGIN };
  const { machine, personQuit } = keptQuit(login);
  await quitByPerson(personQuit, machine);
  login.now = "unknown";
  const next = setUp("normal", { personQuit });
  next.copy.begin({ waitMs: 0 });
  await new Promise((r) => setTimeout(r, 300));
  expect(next.starts()).toBe(0);
});

test("stop's quit is not the user's: nothing is kept, and an open does not bring the copy back to that server (6.1)", async () => {
  const { machine, personQuit } = keptQuit({ now: LOGIN });
  const { copy, starts } = setUp("normal", { personQuit, quitWaitMs: 500 });
  copy.start();
  await until(() => copy.channel !== undefined);
  await copy.quit();
  // As doctor says it (6.3): quit by stop, not by the user.
  expect(copy.state).toBe("stopped");
  // Whatever the copy says as it goes, after stop's quit it is not the user's.
  await new Promise((r) => setTimeout(r, 300));
  expect(existsSync(join(machine, PERSON_QUIT_FILE))).toBe(false);
  copy.reopen();
  await new Promise((r) => setTimeout(r, 300));
  expect(starts()).toBe(1);
  // The next server starts its copy as before.
  const next = setUp("normal", { personQuit });
  next.copy.begin({ waitMs: 0 });
  await until(() => next.starts() === 1);
});

test("an open while the kept Quit is still read wins: the copy starts (6.1)", async () => {
  const { machine, personQuit } = keptQuit({ now: LOGIN });
  await quitByPerson(personQuit, machine);
  // The next server reads the login slowly.
  let answer: (l: Login) => void = () => {};
  const slow = new PersonQuit(machine, {
    login: () =>
      new Promise<Login>((r) => {
        answer = r;
      }),
  });
  const next = setUp("normal", { personQuit: slow });
  next.copy.begin({ waitMs: 0 });
  await new Promise((r) => setTimeout(r, 100));
  // Held while it is read.
  expect(next.copy.start()).toBe(false);
  // Said to start, so the server waits for it to attach before it shows the place (Codex).
  expect(next.copy.reopen()).toBe(true);
  answer(LOGIN);
  await until(() => next.starts() === 1);
  expect(existsSync(join(machine, PERSON_QUIT_FILE))).toBe(false);
});

test("a Quit still waiting behind an open's check when the user opens Pompom is not kept: the open came last (Codex, 6.1)", async () => {
  const { machine, personQuit } = keptQuit({ now: LOGIN });
  let calls = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const { copy, events, starts } = setUp("received-quit", {
    personQuit,
    peerCheck: async () => {
      calls++;
      // The open's check is still running when the copy has gone and the user opens Pompom.
      if (calls > 1) await gate;
      return true;
    },
  });
  copy.start();
  const first = copy.generation;
  await until(() => calls > 1);
  await until(() => copy.pid === undefined);
  // Said to start, so the server waits for the copy to attach before it shows (Codex recheck).
  expect(copy.reopen()).toBe(true);
  expect(existsSync(join(machine, PERSON_QUIT_FILE))).toBe(false);
  release();
  // The first copy's Quit is not told; the copy starts again (and this stand-in quits once more,
  // a new Quit after the open, which is kept).
  await until(() => starts() === 2);
  expect(events.filter((e) => e.generation === first).map((e) => e.ev)).not.toContain("quit-asked");
});
