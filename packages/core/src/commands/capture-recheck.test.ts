import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openQueue } from "../capture/place.ts";
import { approveClient, requestClient, setClientPrivate } from "../privacy/clients.ts";
import { runForClient } from "../privacy/egress.ts";
import { setGrant } from "../privacy/grants.ts";
import { COMMANDS } from "./all.ts";
import { captureSubmit } from "./capture-commands.ts";
import { Context } from "./context.ts";
import { guide } from "./guide-commands.ts";
import { allows, type Command, guestMayRun } from "./registry.ts";

const ID = "g5kv4c1t0k2zzzcy";
let dir: string;
let root: string;
let ctx: Context;
const check = vi.fn();
const command = (): Command => {
  const found = COMMANDS.find((c) => c.name === "capture recheck");
  expect(found, "capture recheck is registered").toBeDefined();
  return found as Command;
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-recheck-"));
  root = join(dir, "vault");
  mkdirSync(root);
  writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
  check.mockClear();
  ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "browser",
    checkCapture: check,
  });
});
afterEach(() => {
  ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

test("recheck is a registry command for CLI and HTTP, never a guest or MCP tool", () => {
  const c = command();
  expect(c.positional).toEqual(["id"]);
  expect(allows(c, "cli")).toBe(true);
  expect(allows(c, "browser")).toBe(true);
  expect(guestMayRun(c, { scope: "append", private: true })).toBe(false);
  expect(c.guest).toBeUndefined();
  expect(c.input.safeParse({ id: "0123456789abcdef", revision: 1 }).success).toBe(false);
});

test("recheck gives the current revision a fresh budget, asks for the check and preserves content and decisions", async () => {
  const c = command();
  const { id } = await captureSubmit.run(ctx, { kind: "text", text: "Original words" });
  const { queue } = openQueue(root, ID);
  try {
    queue.db
      .prepare(
        "update captures set state = 'ready', privacy = 'unread', check_rev = revision, check_attempts = 3, check_since = 123, check_next = 456, first_seen = null, back = 'failed' where id = ?",
      )
      .run(id);
    const before = queue.get(id);
    const bytes = readFileSync(join(queue.root, id, "capture.json"));
    check.mockClear();
    const result = await c.run(ctx, c.input.parse({ id }));
    expect(c.output.parse(result)).toEqual({ id, state: "checking" });
    expect(check).toHaveBeenCalledExactlyOnceWith(id);
    expect(queue.get(id)).toEqual({
      ...before,
      claim_gen: (before?.claim_gen ?? 0) + 1,
      state: "checking",
      privacy: "checking",
      check_attempts: 0,
      check_since: null,
      check_next: null,
      back: null,
    });
    expect(readFileSync(join(queue.root, id, "capture.json"))).toEqual(bytes);
    expect(readFileSync(join(root, "pompom.yaml"), "utf8")).toBe(`version: 1\nid: ${ID}\n`);
  } finally {
    queue.close();
  }
});

test.each([
  "kept",
  "let-go",
  "keeping",
  "unkeeping",
  "partly-kept",
  "checking",
  "clear",
  "private",
  "pending",
  "held",
  "missing",
  "ungranted",
])("recheck refuses %s without changing the row or asking for a check", async (kind) => {
  const c = command();
  const { id } = await captureSubmit.run(ctx, { kind: "text", text: "Still mine" });
  const { queue } = openQueue(root, ID);
  try {
    queue.db
      .prepare("update captures set state = 'ready', privacy = 'unread' where id = ?")
      .run(id);
    if (["clear", "private"].includes(kind))
      queue.db.prepare("update captures set privacy = ? where id = ?").run(kind, id);
    else if (["pending", "asking"].includes(kind))
      queue.db
        .prepare(
          "update captures set pending_answer = ?, pending_rev = revision, pending_at = ? where id = ?",
        )
        .run(
          JSON.stringify({ to: { to: "inbox" }, ...(kind === "asking" ? { asking: true } : {}) }),
          Date.now(),
          id,
        );
    else if (kind === "held") queue.claim(id, ["ready"]);
    else if (!["missing", "ungranted"].includes(kind))
      queue.db.prepare("update captures set state = ? where id = ?").run(kind, id);
    const before = queue.get(id);
    check.mockClear();
    const cli = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "cli",
      checkCapture: check,
    });
    try {
      await expect(
        c.run(kind === "ungranted" ? cli : ctx, {
          id: kind === "missing" ? "0000000000000000" : id,
        }),
      ).rejects.toThrow();
    } finally {
      cli.close();
    }
    expect(queue.get(id)).toEqual(before);
    expect(check).not.toHaveBeenCalled();
  } finally {
    queue.close();
  }
});

test("a granted terminal can recheck an unread capture", async () => {
  const c = command();
  const { id } = await captureSubmit.run(ctx, { kind: "text", text: "Try once more" });
  const { queue } = openQueue(root, ID);
  queue.db.prepare("update captures set state = 'ready', privacy = 'unread' where id = ?").run(id);
  queue.close();
  setGrant(ID, "cli", true);
  const cli = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "cli",
    checkCapture: check,
  });
  try {
    expect((await runForClient(c, cli, { id })).output).toEqual({ id, state: "checking" });
  } finally {
    cli.close();
  }
});

test("recheck keeps a turned-private question (review nit 1) and fences an expired holder", async () => {
  const c = command();
  const { id } = await captureSubmit.run(ctx, { kind: "text", text: "Try again" });
  const { queue } = openQueue(root, ID);
  try {
    queue.db
      .prepare(
        "update captures set state = 'ready', privacy = 'unread', pending_answer = ?, pending_rev = revision, pending_at = 100, pending_checked_at = 200 where id = ?",
      )
      .run('{"to":{"to":"inbox"},"asking":true}', id);
    const held = queue.claim(id, ["ready"], Date.now() - 3_600_000);
    expect(held).not.toBeNull();
    await c.run(ctx, { id });
    // Only privacy and words change: the place the user chose, and its question, stay.
    expect(queue.get(id)).toMatchObject({
      pending_answer: '{"to":{"to":"inbox"},"asking":true}',
      pending_rev: queue.get(id)?.revision,
      pending_at: 100,
      state: "checking",
      privacy: "checking",
      claim_pid: null,
      claim_until: null,
    });
    expect(queue.holding(id, held?.claim_gen ?? 0, held?.revision ?? 0, () => true)).toBe(false);
  } finally {
    queue.close();
  }
});

// Exercise the real grant-aware wrapper for every registered capture capability, including
// picture bytes, full text, list metadata and later additions. Only submit may be offered.
test("a guest with a Private grant cannot read an unchecked capture through any capture command", async () => {
  const { id } = await captureSubmit.run(ctx, { kind: "text", text: "UNCHECKED PRIVATE WORDS" });
  const { client } = requestClient(ID, { name: "Capture guest", scope: "append" });
  approveClient(ID, client.id);
  setClientPrivate(ID, client.id, true);
  const guest = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "guest",
    guest: { id: client.id },
  });
  try {
    const offered = (await runForClient(guide, guest, {})).output as { tools: { name: string }[] };
    expect(offered.tools.some((t) => t.name === "capture_recheck")).toBe(false);
    for (const c of COMMANDS.filter(
      (c) => c.name.startsWith("capture ") && c.name !== "capture submit",
    )) {
      const emit = vi.fn();
      const run = vi.spyOn(c, "run");
      try {
        await expect(
          runForClient(c, guest, { id, revision: 1, full: true }, emit),
          c.name,
        ).rejects.toMatchObject({
          code: "refused",
          message: "This client may not do that. Ask for it in Pompom's settings.",
        });
        expect(run, c.name).not.toHaveBeenCalled();
        expect(emit, c.name).not.toHaveBeenCalled();
      } finally {
        run.mockRestore();
      }
    }
  } finally {
    guest.close();
  }
});
