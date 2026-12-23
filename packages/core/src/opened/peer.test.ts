import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test as anyTest, beforeAll, expect } from "vitest";
import { helperPeerCheck, noPeer } from "./peer.ts";

/**
 * Open, the Mac's helper, is stood in for here by shell scripts, which Windows cannot run; step 4's
 * parts 2 to 4 give Linux and Windows their own (docs/markdown-reader-step4-plan.md).
 */
const test = anyTest.skipIf(process.platform === "win32");

const dir = mkdtempSync(join(tmpdir(), "pompom-peer-"));
let server: Server;
let accepted: Socket[] = [];
let client: Socket;
/** A stand-in helper: a script that prints what it is given. */
const helper = (name: string, body: string) => {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
};

beforeAll(async () => {
  if (process.platform === "win32") return;
  server = createServer((s) => accepted.push(s));
  await new Promise<void>((r) => server.listen(join(dir, "s.sock"), r));
  client = connect(join(dir, "s.sock"));
  await new Promise((r) => client.once("connect", r));
  while (accepted.length === 0) await new Promise((r) => setTimeout(r, 10));
});
afterAll(async () => {
  if (process.platform === "win32") return;
  client.destroy();
  for (const s of accepted) s.destroy();
  accepted = [];
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

test("only a helper that answers yes, ends well and in time says the genuine Open is there", async () => {
  const conn = accepted[0] as Socket;
  // The connection reaches the helper as descriptor 3.
  expect(await helperPeerCheck(helper("yes", "[ -e /dev/fd/3 ] && echo yes"))(conn)).toBe(true);
  expect(await helperPeerCheck(helper("no", "echo no"))(conn)).toBe(false);
  expect(await helperPeerCheck(helper("loud", "echo yes; echo yes"))(conn)).toBe(false);
  expect(await helperPeerCheck(helper("fails", "echo yes; exit 1"))(conn)).toBe(false);
  expect(await helperPeerCheck(join(dir, "missing"))(conn)).toBe(false);
  const start = Date.now();
  expect(
    await helperPeerCheck(helper("hangs", "sleep 5; echo yes"), { timeoutMs: 300 })(conn),
  ).toBe(false);
  expect(Date.now() - start).toBeLessThan(2000);
  expect(await noPeer(conn)).toBe(false);
  // The connection is still the server's after the check.
  expect(conn.destroyed).toBe(false);
});

/** A fresh connection on the test's server: its two ends. */
async function pair(): Promise<{ near: Socket; far: Socket }> {
  const before = accepted.length;
  const far = connect(join(dir, "s.sock"));
  await new Promise((r) => far.once("connect", r));
  const until = Date.now() + 2000;
  while (accepted.length === before && Date.now() < until)
    await new Promise((r) => setTimeout(r, 10));
  const near = accepted[before];
  if (!near) throw new Error("no connection accepted");
  return { near, far };
}

test("the connection is still read after the check: what the other end writes next arrives (dock-step3-plan 3.12)", async () => {
  const { near, far } = await pair();
  const got: string[] = [];
  near.on("data", (d: Buffer) => got.push(d.toString()));
  try {
    const wait = async (text: string) => {
      const until = Date.now() + 3000;
      while (!got.join("").includes(text) && Date.now() < until)
        await new Promise((r) => setTimeout(r, 10));
    };
    far.write("before ");
    await wait("before");
    expect(await helperPeerCheck(helper("yes2", "[ -e /dev/fd/3 ] && echo yes"))(near)).toBe(true);
    far.write("after");
    await wait("after");
    expect(got.join("")).toBe("before after");
  } finally {
    far.destroy();
    near.destroy();
  }
});

test("the server's end stays non-blocking after the check: a large write the other end never reads leaves the event loop running (Codex, 3.12)", () => {
  // Run in a Node of its own, bounded: a blocking end would stop that process's event loop for
  // good, which only a timeout from outside can tell.
  const script = `
    import { connect, createServer } from "node:net";
    import { helperPeerCheck } from ${JSON.stringify(new URL("./peer.ts", import.meta.url).href)};
    const [sock, yes] = process.argv.slice(1);
    const server = createServer((near) => {
      helperPeerCheck(yes)(near).then((ok) => {
        if (!ok) process.exit(3);
        near.write(Buffer.alloc(4 * 1024 * 1024));
        setTimeout(() => process.exit(0), 100);
      });
    });
    server.listen(sock, () => {
      const far = connect(sock);
      far.pause();
    });
  `;
  const run = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      script,
      join(dir, "b.sock"),
      helper("yes3", "[ -e /dev/fd/3 ] && echo yes"),
    ],
    { timeout: 15_000, encoding: "utf8" },
  );
  // Only status and signal: a warning the runner's Node prints on its error output is no failure.
  expect({ status: run.status, signal: run.signal }, run.stderr.slice(0, 400)).toEqual({
    status: 0,
    signal: null,
  });
}, 30_000);
