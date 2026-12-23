// A command that may write answers once the index has its changes, but only when it did write:
// `table make` working out a table for the editor's own text writes nothing, so it answers at once
// even while the index is busy (15 November 2026: / Table took two seconds on a busy vault).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFeatures } from "@pompom/core";
import { afterAll, expect, it } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-write-settle-"));
let server: RunningServer | undefined;
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

it("answers a command that wrote nothing while the index is busy; one that wrote waits for it", {
  timeout: 60000,
}, async () => {
  const vault = join(work, "vault");
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\n");
  writeFileSync(join(vault, "Plans.md"), "# Plans\n\nSome words.\n");
  let release: () => void = () => {};
  let held: Promise<void> = Promise.resolve();
  server = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    features: { ...readFeatures({}), tables: true },
    holdIndex: () => held,
  });
  const s = server;
  const url = new URL(s.signInUrl());
  const page = await new Promise<{ cookie: string; header: string }>((resolve, reject) => {
    request(
      {
        host: "127.0.0.1",
        port: s.port,
        path: url.pathname + url.search,
        headers: { host: `127.0.0.1:${s.port}` },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () =>
          resolve({
            cookie: String(res.headers["set-cookie"]).split(";")[0] as string,
            header: /<meta name="pompom-header" content="([^"]+)">/.exec(body)?.[1] ?? "",
          }),
        );
      },
    )
      .on("error", reject)
      .end();
  });
  const call = (command: string, input: unknown) =>
    // biome-ignore lint/suspicious/noExplicitAny: command outputs vary
    new Promise<any>((resolve, reject) => {
      request(
        {
          host: "127.0.0.1",
          port: s.port,
          path: `/api/${command.split(" ").join("/")}`,
          method: "POST",
          headers: {
            host: `127.0.0.1:${s.port}`,
            cookie: page.cookie,
            "x-pompom-session": page.header,
            "content-type": "application/json",
          },
        },
        (res) => {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () => resolve(JSON.parse(body)));
        },
      )
        .on("error", reject)
        .end(JSON.stringify(input));
    });
  // The first check of the vault done, then the index held busy.
  await call("note headings", { note: "Plans.md" });
  await tick(300);
  held = new Promise<void>((r) => {
    release = r;
  });
  // A real write: its index job waits on the hold, and so does its answer.
  let appended = false;
  const append = call("note append", { note: "Plans.md", text: "More words." }).then((r) => {
    appended = true;
    return r;
  });
  await tick(300);
  // Without waiting for the busy index: answered within two seconds, or the test says so.
  const made = await Promise.race([
    call("table make", { note: "Plans.md", line: 3, text: "# Plans\n\n\n" }),
    tick(2000).then(() => ({ waited: true })),
  ]);
  expect(made.waited).toBeUndefined();
  expect(made.error).toBeUndefined();
  expect(made.changes.length).toBeGreaterThan(0);
  expect(appended).toBe(false);
  release();
  expect((await append).error).toBeUndefined();
});
