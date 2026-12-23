// Outside clients in core (step 14): the guest branch of runForClient denies by default, takes the
// client's rights from its record, and withholds a note that changed between reading and hand-over.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { noteRead } from "../commands/client-commands.ts";
import { Context } from "../commands/context.ts";
import { contextCommand } from "../commands/context-commands.ts";
import { guide } from "../commands/guide-commands.ts";
import { CommandError, PlainError } from "../commands/registry.ts";
import { featuresAtStart } from "../features.ts";
import {
  applyCancelling,
  approveClient,
  cancelClientsBeforeHttps,
  cancellingHeld,
  clientById,
  holdCancelling,
  isCancelling,
  listClients,
  refuseAppAtBrowser,
  requestClient,
  revokeClient,
  setAsideUnreadableClients,
  tokenHash,
  touchClient,
} from "./clients.ts";
import { runForClient } from "./egress.ts";
import { grantsFile } from "./grants.ts";

const VAULT_ID = "g5kv4c1t0k2zzzzz";
let dir: string;
let root: string;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-clients-"));
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put("Gripper.md", "# Gripper\n\nThe gripper friction was halved.\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const guestCtx = (id?: string) =>
  new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "guest",
    ...(id ? { guest: { id } } : {}),
  });

test("no client id, an unknown id, or a waiting client: refused before anything runs", async () => {
  for (const id of [undefined, "000000000000"]) {
    const ctx = guestCtx(id);
    await expect(
      runForClient(noteRead, ctx, noteRead.input.parse({ path: "Gripper" })),
    ).rejects.toThrow(/may not do that/);
    ctx.close();
  }
  const { client } = requestClient(VAULT_ID, { name: "Waiting", scope: "read" });
  const ctx = guestCtx(client.id);
  await expect(
    runForClient(contextCommand, ctx, contextCommand.input.parse({ topic: "gripper" })),
  ).rejects.toThrow(/may not do that/);
  ctx.close();
});

test("an error is not told to a client whose access was taken away while the command ran", async () => {
  const { client } = requestClient(VAULT_ID, { name: "Reader", scope: "read" });
  approveClient(VAULT_ID, client.id);
  const ctx = guestCtx(client.id);
  // An error that depends on what a note holds, raised after the grant was withdrawn.
  const failing = {
    ...noteRead,
    run: async () => {
      revokeClient(VAULT_ID, client.id);
      throw new CommandError("usage", "This pattern finds too much");
    },
  };
  // The server writes the error out through emitError, inside the lock, as the terminal's is.
  const written: unknown[] = [];
  const err = await runForClient(
    failing,
    ctx,
    noteRead.input.parse({ path: "Gripper" }),
    undefined,
    (e) => written.push(e),
  ).catch((e) => e);
  ctx.close();
  expect(err.message).toMatch(/changed while this ran/);
  expect(err.message).not.toMatch(/finds too much/);
  expect(written).toEqual([err]);
  // With its access unchanged, the same error is told as it is.
  const { client: kept } = requestClient(VAULT_ID, { name: "Kept", scope: "read" });
  approveClient(VAULT_ID, kept.id);
  const ctx2 = guestCtx(kept.id);
  const err2 = await runForClient(
    {
      ...failing,
      run: async () => {
        throw new CommandError("usage", "This pattern finds too much");
      },
    },
    ctx2,
    noteRead.input.parse({ path: "Gripper" }),
  ).catch((e) => e);
  ctx2.close();
  expect(err2.message).toMatch(/finds too much/);
  // A hand-over check that fails (a note it read was made private) wins over the error's text.
  const ctx3 = guestCtx(kept.id);
  const err3 = await runForClient(
    {
      ...failing,
      run: async (c) => {
        c.beforeWrite.push(() => {
          throw new PlainError("conflict", "The note changed while this ran. Try again.");
        });
        throw new CommandError("usage", "This pattern finds too much");
      },
    },
    ctx3,
    noteRead.input.parse({ path: "Gripper" }),
  ).catch((e) => e);
  ctx3.close();
  expect(err3.message).toMatch(/changed while this ran/);
  expect(err3.message).not.toMatch(/finds too much/);
});

test("a scoped command: the private tags changed while it ran, or its own last check fails, tells nothing", async () => {
  const { client } = requestClient(VAULT_ID, { name: "Scoped", scope: "read" });
  approveClient(VAULT_ID, client.id);
  const scopedCommand = (
    scoped: (sctx: { beforeWrite?: (check: () => void) => void }) => Promise<unknown>,
  ) => ({
    ...noteRead,
    guestScoped: true as const,
    output: z.object({ text: z.string() }),
    scoped,
  });
  const run = async (command: ReturnType<typeof scopedCommand>) => {
    const ctx = guestCtx(client.id);
    try {
      return await runForClient(command, ctx, noteRead.input.parse({ path: "Gripper" })).catch(
        (e) => e,
      );
    } finally {
      ctx.close();
    }
  };
  // Unchanged: the answer is handed over.
  const kept = await run(scopedCommand(async () => ({ text: "The gripper friction was halved." })));
  expect(kept.output).toEqual({ text: "The gripper friction was halved." });
  // A tag marked private while it ran: judged by the old tags, so not handed over.
  const tags = await run(
    scopedCommand(async () => {
      put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health, gripper]\n`);
      return { text: "The gripper friction was halved." };
    }),
  );
  expect(tags).toBeInstanceOf(PlainError);
  expect(tags.message).toMatch(/private tags changed/);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  // The command's own last check runs at the hand-over too.
  const own = await run(
    scopedCommand(async (sctx) => {
      sctx.beforeWrite?.(() => {
        throw new PlainError("conflict", "The note changed while this ran. Try again.");
      });
      return { text: "The gripper friction was halved." };
    }),
  );
  expect(own).toBeInstanceOf(PlainError);
  expect(own.message).toMatch(/^The note changed while this ran/);
});

test("a scoped command for a guest does not run while the index is behind the private tags", async () => {
  const { client } = requestClient(VAULT_ID, { name: "Behind", scope: "read" });
  approveClient(VAULT_ID, client.id);
  const ctx = guestCtx(client.id);
  // The index classified under the old tags; the tags change before the request, not yet read in.
  ctx.index();
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health, gripper]\n`);
  let ran = false;
  const emitted: unknown[] = [];
  const command = {
    ...noteRead,
    guestScoped: true as const,
    output: z.object({ text: z.string() }),
    scoped: async () => {
      ran = true;
      return { text: "The gripper friction was halved." };
    },
  };
  const err = await runForClient(command, ctx, noteRead.input.parse({ path: "Gripper" }), (o) =>
    emitted.push(o),
  ).catch((e) => e);
  ctx.close();
  expect(err).toBeInstanceOf(PlainError);
  expect(err.code).toBe("conflict");
  expect(err.message).toMatch(/catching up/);
  expect(ran).toBe(false);
  expect(emitted).toEqual([]);
});

test("a note made private between reading and hand-over is withheld", async () => {
  const { client } = requestClient(VAULT_ID, { name: "Reader", scope: "read" });
  approveClient(VAULT_ID, client.id);
  const ctx = guestCtx(client.id);
  const run = noteRead.run.bind(noteRead);
  let written: unknown;
  const err = await runForClient(
    {
      ...noteRead,
      run: async (c, i) => {
        const out = await run(c, i);
        put("Gripper.md", "# Gripper\n\nThe gripper friction was halved. #health\n");
        return out;
      },
    },
    ctx,
    noteRead.input.parse({ path: "Gripper" }),
    (out) => {
      written = out;
    },
  ).catch((e) => e);
  ctx.close();
  expect(err.message).toMatch(/changed while this ran/);
  expect(written).toBeUndefined();
});

test("a connected app's token at the browser's address cancels the app; any other token is left to its route", () => {
  const appC = requestClient(VAULT_ID, { name: "Codex", scope: "append", app: "codex" });
  approveClient(VAULT_ID, appC.client.id);
  const hand = requestClient(VAULT_ID, { name: "Script", scope: "read" });
  approveClient(VAULT_ID, hand.client.id);
  expect(refuseAppAtBrowser(VAULT_ID, hand.token)).toBe(false);
  expect(clientById(VAULT_ID, hand.client.id)?.state).toBe("approved");
  expect(refuseAppAtBrowser(VAULT_ID, `pp_${"Z".repeat(43)}`)).toBe(false);
  expect(refuseAppAtBrowser(VAULT_ID, appC.token)).toBe(true);
  const after = clientById(VAULT_ID, appC.client.id);
  expect(after?.state).toBe("revoked");
  expect(after?.cancelled).toBe("browser");
  expect(after?.private).toBe(false);
  // Seen again: still refused, still cancelled for that reason.
  expect(refuseAppAtBrowser(VAULT_ID, appC.token)).toBe(true);
  expect(clientById(VAULT_ID, appC.client.id)?.cancelled).toBe("browser");
  // One the user revoked keeps no reason of Pompom's.
  const other = requestClient(VAULT_ID, {
    name: "Antigravity",
    scope: "append",
    app: "antigravity",
  });
  revokeClient(VAULT_ID, other.client.id);
  expect(refuseAppAtBrowser(VAULT_ID, other.token)).toBe(true);
  expect(clientById(VAULT_ID, other.client.id)?.cancelled).toBeUndefined();
});

test("at the move a connected app keeps its token only when asked to; a token given by hand goes", () => {
  for (const keepApps of [false, true]) {
    const appC = requestClient(VAULT_ID, {
      name: `Claude Desktop ${keepApps}`,
      scope: "append",
      app: "claude-desktop",
      now: 100,
    });
    approveClient(VAULT_ID, appC.client.id);
    const hand = requestClient(VAULT_ID, { name: `Script ${keepApps}`, scope: "read", now: 100 });
    approveClient(VAULT_ID, hand.client.id);
    cancelClientsBeforeHttps(VAULT_ID, 1000 + (keepApps ? 1 : 0), 2000, { keepApps });
    expect(clientById(VAULT_ID, appC.client.id)?.state).toBe(keepApps ? "approved" : "revoked");
    if (!keepApps) expect(clientById(VAULT_ID, appC.client.id)?.cancelled).toBe("move");
    expect(clientById(VAULT_ID, hand.client.id)?.state).toBe("revoked");
    expect(clientById(VAULT_ID, hand.client.id)?.cancelled).toBe("move");
  }
});

test("a clients' file that cannot be read is never taken for no client at the browser's address", () => {
  const appC = requestClient(VAULT_ID, { name: "Unreadable app", scope: "append", app: "codex" });
  approveClient(VAULT_ID, appC.client.id);
  const file = grantsFile(VAULT_ID, "clients");
  const kept = readFileSync(file);
  writeFileSync(file, "{ not json");
  try {
    expect(() => refuseAppAtBrowser(VAULT_ID, appC.token)).toThrow();
  } finally {
    writeFileSync(file, kept);
  }
  expect(refuseAppAtBrowser(VAULT_ID, appC.token)).toBe(true);
  expect(clientById(VAULT_ID, appC.client.id)?.cancelled).toBe("browser");
});

test("a cancelling that could not be written is kept by hash across a restart and written once it can be", () => {
  const appC = requestClient(VAULT_ID, { name: "Held app", scope: "append", app: "codex" });
  approveClient(VAULT_ID, appC.client.id);
  holdCancelling(VAULT_ID, appC.token);
  // What a restarted server reads: the hash, never the token.
  const held = cancellingHeld(VAULT_ID);
  expect(isCancelling(held, appC.token)).toBe(true);
  expect(readFileSync(grantsFile(VAULT_ID, "cancelling"), "utf8")).not.toContain(appC.token);
  expect(clientById(VAULT_ID, appC.client.id)?.state).toBe("approved");
  applyCancelling(VAULT_ID);
  expect(clientById(VAULT_ID, appC.client.id)).toMatchObject({
    state: "revoked",
    cancelled: "browser",
  });
  expect(cancellingHeld(VAULT_ID).size).toBe(0);
});

test("a cancelling held only in memory is kept in its file as soon as that can be written, then written to the list", () => {
  const appC = requestClient(VAULT_ID, { name: "Nowhere app", scope: "append", app: "codex" });
  approveClient(VAULT_ID, appC.client.id);
  const file = grantsFile(VAULT_ID, "clients");
  const list = readFileSync(file);
  const only = new Set([tokenHash(appC.token)]);
  writeFileSync(file, "{");
  expect(() => applyCancelling(VAULT_ID, only)).toThrow();
  expect(isCancelling(cancellingHeld(VAULT_ID), appC.token)).toBe(true);
  writeFileSync(file, list);
  applyCancelling(VAULT_ID, only);
  expect(clientById(VAULT_ID, appC.client.id)?.cancelled).toBe("browser");
  expect(cancellingHeld(VAULT_ID).size).toBe(0);
});

test("a file of held cancellings that cannot be read is never written over or removed by a retry", () => {
  const appC = requestClient(VAULT_ID, { name: "Another held app", scope: "append", app: "codex" });
  approveClient(VAULT_ID, appC.client.id);
  const file = grantsFile(VAULT_ID, "cancelling");
  writeFileSync(file, "{ not json");
  try {
    applyCancelling(VAULT_ID, new Set([tokenHash(appC.token)]));
    expect(clientById(VAULT_ID, appC.client.id)?.cancelled).toBe("browser");
    expect(readFileSync(file, "utf8")).toBe("{ not json");
  } finally {
    rmSync(file, { force: true });
  }
});

test("a list written in pieces is written whole, and one the disk refuses leaves the last as it was", () => {
  const client = requestClient(VAULT_ID, { name: "Short write", scope: "read" }).client;
  const file = grantsFile(VAULT_ID, "clients");
  const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");
  const write = fs.writeSync;
  const withWrite = (fn: (fd: number, bytes: Buffer) => number, run: () => void) => {
    fs.writeSync = ((fd: number, data: string | Uint8Array, at = 0, n?: number) => {
      const all = typeof data === "string" ? Buffer.from(data) : Buffer.from(data);
      return fn(fd, all.subarray(at, n === undefined ? undefined : at + n));
    }) as typeof fs.writeSync;
    syncBuiltinESMExports();
    try {
      run();
    } finally {
      fs.writeSync = write;
      syncBuiltinESMExports();
    }
  };
  // At most 20 bytes at a time, told only by the count.
  withWrite(
    (fd, bytes) => write(fd, bytes.subarray(0, 20)),
    () => approveClient(VAULT_ID, client.id),
  );
  expect(clientById(VAULT_ID, client.id)?.state).toBe("approved");
  const before = readFileSync(file, "utf8");
  withWrite(
    () => 0,
    () => expect(() => revokeClient(VAULT_ID, client.id)).toThrow(),
  );
  expect(readFileSync(file, "utf8")).toBe(before);
  expect(readdirSync(dirname(file)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
});

test("guide tells a client nothing of hidden notes: the same answer with or without them", async () => {
  // Two vaults with the same id, one of them holding a private note this client may not see.
  const plain = root;
  const other = join(dir, "other");
  mkdirSync(join(other, "Private"), { recursive: true });
  writeFileSync(
    join(other, "pompom.yaml"),
    `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`,
  );
  writeFileSync(join(other, "Gripper.md"), "# Gripper\n\nThe gripper friction was halved.\n");
  writeFileSync(join(other, "Private/Health.md"), "# Health\n\nA private note.\n");
  const { client } = requestClient(VAULT_ID, { name: "Guide Reader", scope: "read" });
  approveClient(VAULT_ID, client.id);
  const ran = async (
    vault: string,
    command: typeof guide | typeof contextCommand,
    input: unknown,
  ) => {
    const ctx = new Context({
      vault,
      cacheDir: join(dir, `cache-${vault === plain ? "plain" : "other"}`),
      client: "guest",
      guest: { id: client.id },
    });
    try {
      return await runForClient(command, ctx, command.input.parse(input));
    } finally {
      ctx.close();
    }
  };
  const a = await ran(plain, guide, {});
  const b = await ran(other, guide, {});
  expect(b).toEqual(a);
  expect(a.leftOut).toBe(false);
  // A command with note data still says when notes were left out, as before.
  expect((await ran(other, contextCommand, { topic: "gripper" })).leftOut).toBe(true);
  // The guide lists this read client's tools only, and not the terminal's.
  const out = a.output as { tools: { name: string }[]; terminal: unknown[] };
  expect(out.tools.map((t) => t.name)).toContain("note_read");
  expect(out.tools.map((t) => t.name)).not.toContain("note_add");
  expect(out.terminal).toEqual([]);
  // Revoked: refused, like every other call.
  revokeClient(VAULT_ID, client.id);
  await expect(ran(plain, guide, {})).rejects.toThrow(/may not do that/);
});

test("guide lists the tools of the pieces this process runs, as the server's routes are made", async () => {
  const { client } = requestClient(VAULT_ID, { name: "Guide Writer", scope: "append" });
  approveClient(VAULT_ID, client.id);
  for (const capture of [true, false]) {
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "guest",
      guest: { id: client.id },
      features: { ...featuresAtStart(), capture },
    });
    try {
      const ran = await runForClient(guide, ctx, {});
      const names = (ran.output as { tools: { name: string }[] }).tools.map((t) => t.name);
      expect(names).toContain("note_add");
      expect(names.includes("capture_submit")).toBe(capture);
    } finally {
      ctx.close();
    }
  }
});

test("a clients file that cannot be read for a moment loses no connected app", () => {
  const { client } = requestClient(VAULT_ID, { name: "Kept app", scope: "read" });
  approveClient(VAULT_ID, client.id);
  const file = grantsFile(VAULT_ID, "clients");
  const away = `${file}.away`;
  // A folder in its place: reading fails, on every system, as a held or forbidden file does.
  renameSync(file, away);
  mkdirSync(file);
  touchClient(VAULT_ID, client.id);
  expect(() => cancelClientsBeforeHttps(VAULT_ID, 1000)).toThrow(/cannot be read just now/);
  expect(() => requestClient(VAULT_ID, { name: "Another", scope: "read" })).toThrow(
    /so nothing was changed/,
  );
  rmSync(file, { recursive: true });
  renameSync(away, file);
  expect(clientById(VAULT_ID, client.id)?.state).toBe("approved");
});

test("a damaged clients file is never written over, and at a start is set aside, not deleted", () => {
  const { client } = requestClient(VAULT_ID, { name: "Damaged app", scope: "read" });
  approveClient(VAULT_ID, client.id);
  const file = grantsFile(VAULT_ID, "clients");
  const damaged = readFileSync(file, "utf8").slice(0, -5);
  // Readable: nothing to do.
  expect(setAsideUnreadableClients(VAULT_ID, { waitMs: 1 })).toBeNull();
  writeFileSync(file, damaged);
  touchClient(VAULT_ID, client.id);
  expect(readFileSync(file, "utf8")).toBe(damaged);
  const aside = setAsideUnreadableClients(VAULT_ID, { waitMs: 1 }) as string;
  expect(readFileSync(aside, "utf8")).toBe(damaged);
  expect(existsSync(file)).toBe(false);
  // Its token opens nothing, and an app can be connected again.
  expect(clientById(VAULT_ID, client.id)).toBeNull();
  expect(requestClient(VAULT_ID, { name: "Damaged app", scope: "read" }).client.state).toBe(
    "waiting",
  );
});

test("a clients file that parses and holds no such list is damaged too", () => {
  for (const clients of ["[]", "null", '{"bad":null}', '{"bad":{"id":"x"}}']) {
    const file = grantsFile(VAULT_ID, "clients");
    writeFileSync(file, `{"v":1,"top":0,"clients":${clients}}`);
    expect(listClients(VAULT_ID)).toEqual([]);
    expect(() => requestClient(VAULT_ID, { name: "Shape", scope: "read" })).toThrow(
      /cannot be read/,
    );
    expect(setAsideUnreadableClients(VAULT_ID, { waitMs: 1, now: clients.length })).not.toBeNull();
  }
});
