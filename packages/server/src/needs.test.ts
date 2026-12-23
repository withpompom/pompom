import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  askServer,
  Context,
  httpsOffer,
  machineDir,
  makeKeys,
  needsFilesChanged,
  readSettings,
  writeHttpsFile,
} from "@pompom/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { runCli } from "../../../apps/cli/src/cli.ts";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import {
  clientApprove,
  clientConnect,
  clientDeny,
} from "../../core/src/commands/client-commands.ts";
import { settingsShow } from "../../core/src/commands/file-commands.ts";
import { touchClient } from "../../core/src/privacy/clients.ts";
import { grantsFile, setGrant } from "../../core/src/privacy/grants.ts";
import { Needs } from "./needs.ts";
import { type RunningServer, startServer } from "./server.ts";

const ID = "0123456789abcdef";
let dir: string;
let vault: string;
let ctx: Context;
let needs: Needs | undefined;
let server: RunningServer | undefined;
let ws: WebSocket | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-needs-server-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
  writeFileSync(join(vault, "AGENTS.md"), "# Conventions\n");
  rmSync(grantsFile(ID, "clients"), { force: true });
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "browser" });
});
afterEach(async () => {
  ws?.terminate();
  ws = undefined;
  needs?.close();
  needs = undefined;
  await closeAndWait(server);
  server = undefined;
  ctx.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe("the kept Needs you answer", () => {
  it("reuses the filtered answer on repeated calls and ordinary saves; rebuilds for its top-level files and all", async () => {
    const show = vi.spyOn(settingsShow, "run");
    needs = new Needs(ctx, () => {});
    await needs.start();
    const first = await needs.get(ctx);
    const count = show.mock.calls.length;
    for (let i = 0; i < 10; i++) expect(await needs.get(ctx)).toBe(first);
    for (const path of ["Diary.md", "Project/AGENTS.md", "folder/pompom.yaml"]) {
      needs.changed({ type: "changed", paths: [path] });
      expect(await needs.get(ctx)).toBe(first);
    }
    expect(show).toHaveBeenCalledTimes(count);
    for (const event of [
      { type: "changed", paths: ["pompom.yaml"] },
      { type: "changed", paths: ["aGeNtS.Md"] },
      { type: "changed", all: true },
    ]) {
      const previous = await needs.get(ctx);
      needs.changed(event);
      expect(await needs.get(ctx)).not.toBe(previous);
    }
    expect(show).toHaveBeenCalledTimes(count + 3);
    expect(needsFilesChanged({ type: "changed", paths: ["Diary.md"] })).toBe(false);
    expect(needsFilesChanged({ type: "changed", paths: ["pompom.yaml"] })).toBe(true);
  });

  it("does not reuse a granted terminal's answer after revocation", async () => {
    writeFileSync(
      join(vault, "pompom.yaml"),
      `version: 1\nid: ${ID}\nsecret-tag: bad\ntheme: bad\n`,
    );
    needs = new Needs(ctx, () => {});
    await needs.start();
    const cli = new Context({ vault, cacheDir: join(dir, "cache"), client: "cli" });
    try {
      setGrant(ID, "cli", true);
      expect((await needs.get(cli)).things.map((t) => t.key)).toEqual([
        "settings-file:other",
        "settings-file:theme",
      ]);
      setGrant(ID, "cli", false);
      expect((await needs.get(cli)).things.map((t) => t.key)).toEqual(["settings-file"]);
      setGrant(ID, "cli", true);
      expect((await needs.get(cli)).things.map((t) => t.key)).toEqual([
        "settings-file:other",
        "settings-file:theme",
      ]);
    } finally {
      cli.close();
    }
  });

  it("refreshes the safe address at start and after setup, without a needs event", async () => {
    const offer = vi.spyOn(httpsOffer, "run").mockReturnValue({ offer: "offer", today: true });
    const tell = vi.fn();
    needs = new Needs(ctx, tell);
    await needs.start();
    expect((await needs.get(ctx)).things).toEqual([
      {
        key: "safe-address",
        kind: "safe-address",
        waits: false,
        words: "Pompom's address is not safe yet.",
        data: { offer: "offer", today: true },
      },
    ]);
    expect(offer).toHaveBeenCalledTimes(1);
    for (const state of [
      { offer: "finish" as const, today: true },
      { offer: "by hand" as const, today: false },
      { today: false },
    ]) {
      offer.mockReturnValue(state);
      await needs.safeAddressChanged();
      const out = await needs.get(ctx);
      expect(out.things).toEqual(state.offer ? [expect.objectContaining({ data: state })] : []);
      expect(out).not.toHaveProperty("safeAddress");
    }
    expect(tell).not.toHaveBeenCalled();
  });

  it("lists all kinds together from the same definitions", async () => {
    vi.spyOn(httpsOffer, "run").mockReturnValue({ offer: "finish", today: false });
    writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\ntheme: bad\n`);
    renameSync(join(vault, "AGENTS.md"), join(vault, "Agents.md"));
    await clientConnect.run(ctx, { name: "Reader", scope: "read" });
    needs = new Needs(ctx, () => {});
    await needs.start();
    expect((await needs.get(ctx)).things.map(({ kind, waits }) => ({ kind, waits }))).toEqual([
      { kind: "program", waits: true },
      { kind: "settings-file", waits: true },
      { kind: "agents:spelled", waits: true },
      { kind: "safe-address", waits: false },
    ]);
  });

  it("only reads the programs after a change time moves, and tells only when the waiting set changes", async () => {
    vi.useFakeTimers();
    const tell = vi.fn();
    needs = new Needs(ctx, tell);
    await needs.start();
    const first = await needs.get(ctx);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await needs.get(ctx)).toBe(first);
    const c = await clientConnect.run(ctx, { name: "Reader", scope: "read" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(tell).toHaveBeenCalledTimes(1);
    await clientApprove.run(ctx, { id: c.id });
    await vi.advanceTimersByTimeAsync(2000);
    expect(tell).toHaveBeenCalledTimes(2);
    const approved = await needs.get(ctx);
    touchClient(ID, c.id);
    await vi.advanceTimersByTimeAsync(2000);
    expect(tell).toHaveBeenCalledTimes(2);
    expect(await needs.get(ctx)).toBe(approved);
    const d = await clientConnect.run(ctx, { name: "Another", scope: "read" });
    await vi.advanceTimersByTimeAsync(1000);
    await clientDeny.run(ctx, { id: d.id });
    await vi.advanceTimersByTimeAsync(2000);
    expect(tell).toHaveBeenCalledTimes(4);
    needs.close();
    await clientConnect.run(ctx, { name: "After close", scope: "read" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(tell).toHaveBeenCalledTimes(4);
  });
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("No needs event within two seconds");
    await pause(20);
  }
}

it.each([false, true])(
  "headless connect reaches the browser within two seconds, secure=%s; approval once and calls silent",
  async (secure) => {
    // The address's own answer differs by system (by hand on Windows, which shows as a thing to
    // know): held at none here, so the programs and the settings file are all this test sees.
    vi.spyOn(httpsOffer, "run").mockReturnValue({ today: false });
    const secrets = memoryKeychain();
    const host = "pompom-needs-test.localhost";
    let ca: string | undefined;
    if (secure) {
      const file = await makeKeys({ machine: machineDir(), secrets, host });
      ca = file.authorities.find((a) => a.current)?.cert;
      writeHttpsFile(machineDir(), { ...file, state: "moved", movedAt: Date.now() - 1000 });
    } else rmSync(join(machineDir(), "https.json"), { force: true });
    const web = join(dir, "web");
    mkdirSync(web);
    writeFileSync(join(web, "index.html"), "<!doctype html><title>Pompom</title>");
    server = await startServer({
      vault,
      cacheDir: join(dir, "cache"),
      port: 0,
      keychain: secrets,
      webRoot: web,
    });
    const s = server;
    const origin = secure ? `https://${host}:${s.port}` : `http://127.0.0.1:${s.port}`;
    let cookie = "";
    let header = "";
    async function request(path: string, body?: unknown) {
      return await new Promise<{ text: string; cookie: string; status: number }>(
        (resolve, reject) => {
          const req = (secure ? httpsRequest : httpRequest)(
            {
              host: "127.0.0.1",
              port: s.port,
              path,
              method: body ? "POST" : "GET",
              ...(secure ? { servername: host, ca } : {}),
              headers: {
                host: new URL(origin).host,
                origin,
                cookie,
                "x-pompom-session": header,
                "content-type": "application/json",
              },
            },
            (res) => {
              let text = "";
              res.on("data", (d) => {
                text += d;
              });
              res.on("end", () =>
                resolve({
                  text,
                  cookie: res.headers["set-cookie"]?.[0]?.split(";")[0] ?? "",
                  status: res.statusCode ?? 0,
                }),
              );
            },
          );
          req.on("error", reject);
          req.end(body ? JSON.stringify(body) : undefined);
        },
      );
    }
    const link = new URL(s.signInUrl());
    const signed = await request(link.pathname + link.search);
    cookie = signed.cookie;
    header = /name="pompom-header" content="([^"]+)"/.exec(signed.text)?.[1] ?? "";
    expect(cookie).not.toBe("");
    expect(header).not.toBe("");
    const events: { type: string; paths?: string[] }[] = [];
    ws = new WebSocket(`${secure ? "wss" : "ws"}://127.0.0.1:${s.port}/ws`, ["pompom", header], {
      ...(secure ? { servername: host, ca } : {}),
      headers: { host: new URL(origin).host, origin, cookie },
    });
    ws.on("message", (data) => events.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => {
      ws?.once("open", resolve);
      ws?.once("error", reject);
    });
    const count = () => events.filter((e) => e.type === "needs").length;
    // The real terminal command runs in its own process context and deliberately skips routing.
    const lines: string[] = [];
    expect(
      await runCli(
        [
          "client",
          "connect",
          "--name",
          "Headless",
          "--vault",
          vault,
          "--cache-dir",
          join(dir, "cache"),
          "--json",
        ],
        { out: (t) => lines.push(t), err: () => {} },
      ),
    ).toBe(0);
    const client = JSON.parse(lines[0] ?? "{}");
    await until(() => count() === 1);
    const answer = await request("/api/settings/needs", {});
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text).things).toContainEqual(
      expect.objectContaining({ key: `program:${client.id}` }),
    );
    // A CLI read routes to the server, so it no longer reports an unknown safe address.
    const terminal: string[] = [];
    expect(
      await runCli(
        ["settings", "needs", "--vault", vault, "--cache-dir", join(dir, "cache"), "--json"],
        { out: (t) => terminal.push(t), err: () => {} },
      ),
    ).toBe(0);
    expect(JSON.parse(terminal[0] ?? "{}")).not.toHaveProperty("safeAddress");
    expect((await request("/api/client/approve", { id: client.id })).status).toBe(200);
    await until(() => count() === 2);
    const id = readSettings(ctx.vault()).settings.id as string;
    touchClient(id, client.id);
    await pause(1200);
    expect(count()).toBe(2);
    expect(JSON.parse((await request("/api/settings/needs", {})).text).things).toEqual([]);
    // A relevant vault edit invalidates the served answer; an ordinary note remains only changed.
    const before = events.length;
    writeFileSync(join(vault, "Other.md"), "A note\n");
    await until(() =>
      events.slice(before).some((e) => e.type === "changed" && e.paths?.includes("Other.md")),
    );
    expect(count()).toBe(2);
    expect(events.slice(before).some(needsFilesChanged)).toBe(false);
    writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\ntheme: bad\n`);
    await until(() => events.slice(before).some(needsFilesChanged));
    expect(
      JSON.parse((await request("/api/settings/needs", {})).text).things.map(
        (t: { key: string }) => t.key,
      ),
    ).toEqual(["settings-file:theme"]);
    expect((await askServer(s.socket, "POST", "/api/settings/needs", {})).status).toBe(200);
    // Setup answers refresh the cached offer too, without a separate needs event.
    vi.spyOn(httpsOffer, "run").mockReturnValue({ offer: "finish", today: false });
    expect((await request("/api/https/setup", { notNow: true })).status).toBe(200);
    expect(JSON.parse((await request("/api/settings/needs", {})).text).things).toContainEqual({
      key: "safe-address",
      kind: "safe-address",
      waits: false,
      words: "Pompom's address is not safe yet.",
      data: { offer: "finish", today: false },
    });
    expect(count()).toBe(2);
  },
);
