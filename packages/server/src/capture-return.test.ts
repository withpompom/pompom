// Part C's registry routes and the feed after a tab leaves a recorded save to the server.
// Loopback only, a temporary vault, no browser or external request.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openQueue } from "@pompom/core";
import { expect, test } from "vitest";
import { WebSocket } from "ws";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { startServer } from "./server.ts";

test("part C: recheck has an HTTP route and a failed deferred save returns through the feed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-capture-return-"));
  const vault = join(dir, "vault");
  const vaultId = "g5kv4c1t0k2zzzcy";
  mkdirSync(vault);
  writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${vaultId}\n`);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let ws: WebSocket | undefined;
  try {
    server = await startServer({
      vault,
      cacheDir: join(dir, "cache"),
      port: 0,
      keychain: memoryKeychain(),
      holdCaptureChecks: hold,
      tabCarriesMs: 200,
    });
    const url = new URL(server.signInUrl());
    const signed = await fetch(url, { redirect: "manual" });
    const cookie = (signed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const html = await signed.text();
    const header = /<meta name="pompom-header" content="([^"]+)">/.exec(html)?.[1] ?? "";
    expect(header).not.toBe("");
    const api = async (command: string, input: unknown) => {
      const res = await fetch(`${url.origin}/api/${command}`, {
        method: "POST",
        headers: { cookie, "x-pompom-session": header, "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      expect(res.status).toBe(200);
      return res.json();
    };
    const { id } = await api("capture/submit", { kind: "text", text: "Waiting for another read" });
    const { queue } = openQueue(vault, vaultId);
    try {
      queue.db
        .prepare(
          "update captures set state = 'ready', privacy = 'unread', check_attempts = 3, check_rev = revision where id = ?",
        )
        .run(id);
    } finally {
      queue.close();
    }
    expect(await api("capture/recheck", { id })).toEqual({ id, state: "checking" });
    // The tab will never carry this out. When the fallback runs, its destination has gone.
    expect(
      await api("capture/keep", { id, note: "Missing.md", whenChecked: true, byTab: true }),
    ).toMatchObject({ state: "pending" });
    ws = new WebSocket(`${url.origin.replace("http", "ws")}/ws`, ["pompom", header], {
      headers: { cookie, origin: url.origin },
    });
    await new Promise<void>((resolve, reject) => {
      ws?.once("open", resolve);
      ws?.once("error", reject);
    });
    let returned = false;
    ws.on("message", (bytes) => {
      const event = JSON.parse(String(bytes));
      if (event.type === "captures" && event.waiting === 1) returned = true;
    });
    release();
    await expect.poll(() => returned, { timeout: 5000 }).toBe(true);
    const listed = await api("capture/list", {});
    expect(listed.captures.find((c: { id: string }) => c.id === id)).toMatchObject({
      state: "ready",
      pending: false,
      back: "failed",
    });
  } finally {
    release();
    ws?.terminate();
    await closeAndWait(server);
    rmSync(dir, { recursive: true, force: true });
  }
  // It took over 30 seconds on the Windows PC in a whole run (20 December 2026).
}, 120_000);
