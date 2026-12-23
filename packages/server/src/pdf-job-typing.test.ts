// The server's PDF text job against the server's own sense of the user writing (writingNow): a PDF added
// while no one writes is read; one added just after a key is pressed in a tab waits
// (docs/capture-step4-1b-plan.md, section 3). The real reader, the real index and its watcher.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PdfStore } from "@pompom/core";
import { makePdf } from "@pompom/testkit";
import { afterAll, beforeAll, expect, test } from "vitest";
import { WebSocket } from "ws";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-pdf-typing-"));
const vault = join(work, "vault");
const cache = join(work, "cache");
let server: RunningServer;

const pdf = (words: string) => makePdf({ pages: [{ lines: [words] }] });
const hashOf = (b: Buffer) => createHash("sha256").update(b).digest("hex");

beforeAll(async () => {
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "Note.md"), "# Note\n\nA note.\n");
  server = await startServer({ vault, cacheDir: cache, port: 0, keychain: memoryKeychain() });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  // Generous: a busy Mac (a commit's related tests, load ~19) starts the server slowly.
}, 120_000);
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

/** Whether the store holds a reading of these bytes, looked at from a connection of the test's own. */
function stored(bytes: Buffer): boolean {
  const store = PdfStore.open(cache);
  try {
    return store.get(hashOf(bytes)) !== undefined;
  } finally {
    store.close();
  }
}

async function until(ok: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A signed-in tab's feed, as the page opens it. */
async function tab(): Promise<WebSocket> {
  const link = new URL(server.signInUrl());
  const page = await new Promise<{ cookie: string; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: server.port,
        path: link.pathname + link.search,
        headers: { host: `127.0.0.1:${server.port}` },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () =>
          resolve({ cookie: String(res.headers["set-cookie"] ?? "").split(";")[0] ?? "", body }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
  const header = /<meta name="pompom-header" content="([^"]+)">/.exec(page.body)?.[1] ?? "";
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, ["pompom", header], {
      headers: { origin: `http://127.0.0.1:${server.port}`, cookie: page.cookie },
    });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

test("a PDF is read while no one writes, and waits while a key was just pressed", async () => {
  // No one writing: a new PDF is read by the job in the background.
  const first = pdf("Heron words on the first page.");
  writeFileSync(join(vault, "first.pdf"), first);
  // Read at all is what is checked here, not how fast: a busy Mac (a commit's related tests,
  // load ~19) read it after more than 30 seconds (Stream D, 17 November 2026).
  await until(() => stored(first), 120_000);

  // A key pressed in a tab: a PDF added now is not read while writing lasts (30 seconds).
  const ws = await tab();
  try {
    ws.send(JSON.stringify({ tab: "tabA", typed: true }));
    await new Promise((r) => setTimeout(r, 200));
    const second = pdf("Lynx words on the second page.");
    writeFileSync(join(vault, "second.pdf"), second);
    // Longer than the first took to be seen and read, well within the 30 seconds of writing.
    await new Promise((r) => setTimeout(r, 6_000));
    expect(stored(second)).toBe(false);
  } finally {
    ws.close();
  }
}, 180_000);
