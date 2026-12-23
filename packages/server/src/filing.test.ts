// Night filing through the server: not while you write. A tab that holds unsaved typing in a note
// the batch would write makes it wait, unwritten and still bound; once the tab says it saved, the
// same answer files.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFeatures } from "@pompom/core";
import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-filing-server-"));
let server: RunningServer | undefined;
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("filing through the server", () => {
  it("waits while a tab types in a note it would write, and files once it is saved", {
    timeout: 60000,
  }, async () => {
    const vault = join(work, "vault");
    mkdirSync(join(vault, "Daily"), { recursive: true });
    writeFileSync(join(vault, "pompom.yaml"), "version: 1\n");
    writeFileSync(join(vault, "Gripper.md"), "---\nid: g1\n---\n\nThe soft gripper project.\n");
    // The day as this Mac has it, as the server works it out.
    const today = new Date().toLocaleDateString("en-CA");
    writeFileSync(
      join(vault, `Daily/${today}.md`),
      "Tried the new fingers on [[Gripper]] today and they held.\n",
    );
    server = await startServer({
      keychain: memoryKeychain(),
      vault,
      cacheDir: join(work, "cache"),
      port: 0,
      features: { ...readFeatures({}), "night-filing": true },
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
    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const w = new WebSocket(`ws://127.0.0.1:${s.port}/ws`, ["pompom", page.header], {
        headers: { origin: `http://127.0.0.1:${s.port}`, cookie: page.cookie },
      });
      w.once("open", () => resolve(w));
      w.once("error", reject);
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
    const shown = await call("file run", {});
    expect(shown.suggestions).toHaveLength(1);
    ws.send(JSON.stringify({ unsaved: true, tab: "t1", notes: ["Gripper.md"] }));
    await tick(200);
    const waiting = await call("file accept", { all: true });
    expect(waiting.waiting).toEqual(["Gripper.md"]);
    expect(readFileSync(join(vault, "Gripper.md"), "utf8")).not.toContain(
      "Echoes from your daily notes",
    );
    ws.send(JSON.stringify({ unsaved: false, tab: "t1", notes: [] }));
    await tick(200);
    const filed = await call("file accept", { all: true });
    expect(filed.filed).toHaveLength(1);
    expect(readFileSync(join(vault, "Gripper.md"), "utf8")).toContain(
      "## Echoes from your daily notes",
    );
    ws.close();
  });
});
