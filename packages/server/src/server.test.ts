import { type ChildProcess, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  askServer,
  type FindSpawn,
  type ModelTransport,
  openQueue,
  PAGE_PROTOCOL,
  platform,
} from "@pompom/core";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { WebSocket } from "ws";
import { parse as parseYaml } from "yaml";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { sampleVault } from "../../../test/sample-vault.ts";
import { featuresAtStart } from "../../core/src/features.ts";
import { makeGrant } from "../../core/src/opened/grants.ts";
import { setGrant } from "../../core/src/privacy/grants.ts";
import { fileKey as keyFor, sha256Hex } from "./auth.ts";
import { landingFor, type RunningServer, startServer } from "./server.ts";

const SAMPLE = sampleVault();
const work = mkdtempSync(join(tmpdir(), "pompom-server-test-"));
const vault = join(work, "vault");
const cache = join(work, "cache");
let server: RunningServer;
/** The signed-in browser's cookie and the page's two parts, sent by `raw` unless a test asks for none. */
let session = "";
let header = "";
let fileKey = "";

/** A raw request, so the Host and Origin headers can be set as a hostile page would. */
function raw(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; anon?: boolean } = {},
) {
  return new Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: server.port,
        path,
        // A connection of its own: a test that keeps this process busy past the server's keep-alive
        // time (a large picture made on a slow computer) would else be given one just closed.
        agent: false,
        method: init.method ?? "GET",
        headers: {
          host: `127.0.0.1:${server.port}`,
          ...(init.anon || !session ? {} : { cookie: session, "x-pompom-session": header }),
          ...init.headers,
        },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}
const api = async (command: string, input: unknown) => {
  const r = await raw(`/api/${command}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return { status: r.status, json: JSON.parse(r.body) };
};
async function until(check: () => Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
}

/** Follow a sign-in link the way a browser would, and keep the cookie and the page's two parts. */
async function signIn(
  with_?: Parameters<RunningServer["signInUrl"]>[0],
): Promise<{ cookie: string; header: string; file: string }> {
  const link = new URL(server.signInUrl(with_));
  const r = await raw(link.pathname + link.search, { anon: true });
  const meta = (name: string) =>
    new RegExp(`<meta name="${name}" content="([^"]+)">`).exec(r.body)?.[1] ?? "";
  return {
    cookie: String(r.headers["set-cookie"] ?? "").split(";")[0] as string,
    header: meta("pompom-header"),
    file: meta("pompom-file"),
  };
}
/** A `/file/` address with its own key, made the way the page makes it. */
const f = (address: string) => {
  let path = address.slice("/file/".length);
  try {
    path = path.split("/").map(decodeURIComponent).join("/");
  } catch {
    // Left as is: the server refuses it either way.
  }
  return `${address}?k=${keyFor(sha256Hex(fileKey), path)}`;
};

/** A Keychain stand-in: tests never touch the real one. */
const keychain = memoryKeychain();
/** A model stand-in: records what it was sent. */
const modelSeen: string[] = [];
const fakeModel: ModelTransport = {
  async send({ bytes }) {
    modelSeen.push(bytes.toString("utf8"));
    return { text: "OK", tokensIn: 12, tokensOut: 1, stop: "finished" };
  },
};

// A screen to open a browser on, as a desktop session has (a Linux runner may have none).
if (process.platform === "linux") process.env.DISPLAY ??= ":0";
/** What the server started to open a signed-in browser (a stand-in for the real one). */
const browserStarts: string[][] = [];
const browserEnvs: NodeJS.ProcessEnv[] = [];
/** The signed-out page's limits keep this clock, so each test can start them fresh. */
let pageClock = 1_000_000_000_000;
/** The stand-in peer check: whether the genuine Open is at the other end, and how often asked. */
let peerSaysOpen = false;
let peerChecks = 0;
/** What the server logged, and what the stand-in Spotlight was asked and prints (On this Mac). */
const logged: string[] = [];
const spotlightAsked: string[][] = [];
let spotlightPrints = "";
/** The stand-in Spotlight: never the real one, which would search this Mac's home folder. */
const standInSpotlight: FindSpawn = (_program, args) => {
  spotlightAsked.push(args);
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    kill: () => true,
  });
  setImmediate(() => {
    child.stdout.write(spotlightPrints);
    setImmediate(() => {
      child.exitCode = 0;
      child.emit("close", 0);
    });
  });
  return child as unknown as ChildProcess;
};
/**
 * On this Mac's guarded folders, in a folder of the test's own: never the real Documents, which
 * reading would make macOS ask. What was read, and how often System Settings was opened.
 */
const guardedHome = join(work, "guarded-home");
const guardedReads: string[] = [];
let settingsOpened = 0;
const guardedFolders = {
  home: guardedHome,
  statePath: join(work, "guarded-state.json"),
  read: async (folder: string) => {
    guardedReads.push(folder);
    return [];
  },
  openSettings: async () => {
    settingsOpened++;
  },
};
/** The stand-in for Pompom installed as an app from a browser, by bundle id; none at first. */
let webAppId: string | undefined;
/** The system `show` opens Pompom's app window on, and the app found there (Linux, Windows). */
let appSystemNow: string | undefined;
let desktopApp: { browser: "chrome"; program: string; args: string[] } | undefined;
/** The own-window switch (`dock-app`) turned off for one test; the pieces as at start otherwise. */
let ownWindowOff = false;

beforeAll(async () => {
  // Each part's time, said: the Windows VM's setup ran past 30 seconds on d-dock-step4 (22 Nov 2026).
  const t0 = Date.now();
  const said = (what: string) => console.log(`server.test setup: ${what} at ${Date.now() - t0} ms`);
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  said("vault copied");
  for (const name of ["Documents", "Desktop", "Downloads"])
    mkdirSync(join(guardedHome, name), { recursive: true });
  // The terminal may see Private notes here, as the user would allow in Settings; the grant is tested on its own.
  setGrant("s4mp1e5a7rt2z0k2", "cli", true);
  server = await startServer({
    keychain,
    vault,
    cacheDir: cache,
    port: 0,
    transport: fakeModel,
    spawnBrowser: (program, args, env) => {
      browserStarts.push([program, ...args]);
      browserEnvs.push(env);
    },
    browsers: () => [
      { name: "firefox", label: "Firefox", program: "/usr/bin/open", args: ["-a", "/F.app"] },
    ],
    peerCheck: async () => {
      peerChecks++;
      return peerSaysOpen;
    },
    defaultBrowser: async () => "firefox",
    log: (m) => logged.push(m),
    spotlight: standInSpotlight,
    guardedFolders,
    webApp: async () => webAppId,
    desktopWebApp: async () => desktopApp,
    // Read at each use, so one test can switch Pompom's own window off.
    get features() {
      return ownWindowOff ? { ...featuresAtStart(), "dock-app": false } : undefined;
    },
    // The Mac's way unless a test names another, whatever system runs the suite.
    appSystem: () => appSystemNow ?? "darwin",
    appWaitMs: 1500,
    pageSignInNow: () => pageClock,
    defaultApps: {
      status: async (exts) => exts.map((ext) => ({ ext, type: `t.${ext}` })),
      set: async (types) => types.map((type) => ({ type, ok: true })),
      restore: async () => true,
    },
  });
  said("server started");
  ({ cookie: session, header, file: fileKey } = await signIn());
  said("signed in");
  await until(
    async () => JSON.parse((await raw("/api/status")).body).lastSync !== undefined,
    20000,
  );
  said("first sync done");
}, 90_000);
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

test("listens on 127.0.0.1 and writes server.json while running", () => {
  expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(existsSync(join(cache, "server.json"))).toBe(true);
});

test("a request naming another host is refused (DNS rebinding)", async () => {
  expect((await raw("/api/status", { headers: { host: "evil.example:80" } })).status).toBe(421);
  expect((await raw("/", { headers: { host: `attacker.test:${server.port}` } })).status).toBe(421);
  expect((await raw("/api/status", { headers: { host: `localhost:${server.port}` } })).status).toBe(
    200,
  );
});

test("Pompom's pages look up no outside host before a click and ask for no camera, microphone, screen or location (Dock step 3.2)", async () => {
  for (const path of ["/", "/api/status"]) {
    const r = await raw(path);
    expect(r.headers["x-dns-prefetch-control"]).toBe("off");
    expect(r.headers["permissions-policy"]).toBe(
      "camera=(), microphone=(), display-capture=(), geolocation=()",
    );
  }
});

test("tells the screens which optional pieces are on", async () => {
  const status = JSON.parse((await raw("/api/status")).body) as {
    features?: Record<string, boolean>;
  };
  // This build's defaults: every piece on (an off piece's commands: features-gate.test.ts).
  expect(status.features).toMatchObject({ spelling: true, clipper: true, tables: true });
});

test("tells the page its protocol, so an older page reloads at rest (docs/version-check-plan.md, 4)", async () => {
  const status = JSON.parse((await raw("/api/status")).body) as { pageProtocol?: unknown };
  expect(status.pageProtocol).toBe(PAGE_PROTOCOL);
  expect(Number.isInteger(status.pageProtocol)).toBe(true);
});

// A CI runner is itself a systemd service: the browser would be moved into systemd's scope
// (outOfService, tested on its own), so these tests start it as from a desktop.
const invocation = process.env.INVOCATION_ID;
beforeAll(() => {
  delete process.env.INVOCATION_ID;
});
afterAll(() => {
  if (invocation !== undefined) process.env.INVOCATION_ID = invocation;
});

describe("commands over HTTP", () => {
  test("search, links, graph and render answer from the registry", async () => {
    const s = await api("search", { query: "lighthouse marmalade" });
    expect(s.json.results[0].path).toBe("Proximity.md");
    expect(
      (await api("links", { note: "World models", mentions: false })).json.backlinkCount,
    ).toBeGreaterThan(5);
    expect((await api("graph", {})).json.nodes.length).toBe(40);
    const r = await api("render", { note: "Embeds", target: "app" });
    expect(r.json.html).toContain('src="/file/Attachments/diagram.png"');
    expect(r.json.html).toContain('href="#/note/Footnotes.md"');
    // The render map comes with the note: each block, where it is, Reading's HTML for those drawn whole.
    expect(r.json.blocks.length).toBeGreaterThan(0);
    for (const b of r.json.blocks.filter((x: { html?: string }) => x.html))
      expect(r.json.html).toContain(b.html);
  });
  test("unsaved text renders as the note would, and nothing is written", async () => {
    const before = readFileSync(join(vault, "Embeds.md"), "utf8");
    const text =
      "# Unsaved\n\nWords **not saved** yet, with [[Footnotes]].\n\n<script>alert(1)</script>\n";
    const r = await api("render", { note: "Embeds", target: "app", text });
    expect(r.status).toBe(200);
    expect(r.json.html).toContain("<strong>not saved</strong>");
    expect(r.json.html).toContain('href="#/note/Footnotes.md"');
    // Through the same sanitiser as any note.
    expect(r.json.html).not.toContain("<script");
    // Not the saved note's hash: there is no saved text behind it.
    expect(r.json.source).toBeUndefined();
    expect(r.json.blocks.map((b: { kind: string }) => b.kind)).toEqual([
      "heading",
      "paragraph",
      "html",
    ]);
    expect(readFileSync(join(vault, "Embeds.md"), "utf8")).toBe(before);
  });
  test("bad input, unknown commands and writing commands are refused", async () => {
    expect((await api("search", {})).status).toBe(400);
    expect((await api("links", { note: "No such note" })).status).toBe(404);
    expect((await api("nope", {})).status).toBe(404);
    expect((await api("init", { path: join(work, "x") })).status).toBe(404);
    // Rebuilding writes the index, which only the server's worker does.
    expect((await api("index", { rebuild: true })).status).toBe(404);
    expect((await api("serve", {})).status).toBe(404);
    const text = await raw("/api/search", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: '{"query":"x"}',
    });
    expect(text.status).toBe(415);
  });
});

describe("an opened folder's pictures (Any Markdown file)", () => {
  test("served keyed for that one file, with a sandbox; nothing outside, nothing unkeyed", async () => {
    const { mkdirSync, realpathSync, symlinkSync, writeFileSync } = await import("node:fs");
    const outside = join(realpathSync(work), "project");
    mkdirSync(join(outside, "docs"), { recursive: true });
    writeFileSync(join(outside, "docs", "shot.png"), "png bytes");
    writeFileSync(join(outside, "docs", "Guide.md"), "# Guide\n");
    writeFileSync(join(realpathSync(work), "secret.png"), "not yours");
    symlinkSync(join(realpathSync(work), "secret.png"), join(outside, "docs", "out.png"));
    const g = makeGrant("s4mp1e5a7rt2z0k2", { kind: "folder", path: outside, by: "cli" }).grant;
    const keyed = (rel: string) =>
      `/opened-file/${g.id}/${rel}?k=${keyFor(sha256Hex(fileKey), `/opened/${g.id}/${rel}`)}`;
    const r = await raw(keyed("docs/shot.png"));
    expect(r.status).toBe(200);
    expect(r.body).toBe("png bytes");
    expect(r.headers["content-type"]).toBe("image/png");
    expect(String(r.headers["content-security-policy"])).toMatch(/^sandbox/);
    // The key of a vault attachment of the same name opens nothing here.
    expect(
      (
        await raw(
          `/opened-file/${g.id}/docs/shot.png?k=${keyFor(sha256Hex(fileKey), `${g.id}/docs/shot.png`)}`,
        )
      ).status,
    ).toBe(401);
    expect((await raw(`/opened-file/${g.id}/docs/shot.png`)).status).toBe(401);
    expect((await raw(keyed("docs/out.png"))).status).toBe(403);
    expect((await raw(keyed("docs/Guide.md"))).status).toBe(403);
    expect((await raw(keyed("docs/none.png"))).status).toBe(404);
    expect((await raw(keyed("docs/out.png"))).body).not.toContain(outside);
    // Another site's page is turned away before any work, even with the right key, as /file/ is
    // (Stream C's review, 3 November 2026).
    for (const site of ["cross-site", "same-site"])
      expect(
        (await raw(keyed("docs/shot.png"), { headers: { "sec-fetch-site": site } })).status,
      ).toBe(403);
    for (const site of ["same-origin", "none"])
      expect(
        (await raw(keyed("docs/shot.png"), { headers: { "sec-fetch-site": site } })).status,
      ).toBe(200);
  });
});

describe("a link's site icon", () => {
  const name = Buffer.from("example.com").toString("hex");
  const at = `/site-icon/${name}`;
  const key = (path: string) => keyFor(sha256Hex(fileKey), path);
  beforeAll(() => {
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12, "latin1");
    png.writeUInt32BE(16, 16);
    png.writeUInt32BE(16, 20);
    mkdirSync(join(cache, "site-icons"), { recursive: true });
    writeFileSync(join(cache, "site-icons", name), png);
  });

  test("served to Pompom's page with its exact type, and only with the key for that icon", async () => {
    const r = await raw(`${at}?k=${key(at)}`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("image/png");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-security-policy"]).toBe("sandbox; default-src 'none'");
    expect((await raw(at)).status).toBe(401);
    expect((await raw(`${at}?k=${key(`/site-icon/${name}00`)}`)).status).toBe(401);
    expect((await raw(`/file/site-icon/${name}?k=${key(at)}`)).status).toBe(401);
  });

  test("not to another site's page, no name that is not an icon's, and no icon not kept", async () => {
    const r = await raw(`${at}?k=${key(at)}`, { headers: { "sec-fetch-site": "cross-site" } });
    expect(r.status).toBe(403);
    expect((await raw(`/site-icon/..%2F..%2Fsecret?k=${key("/site-icon/x")}`)).status).toBe(404);
    const none = `/site-icon/${Buffer.from("never.example").toString("hex")}`;
    expect((await raw(`${none}?k=${key(none)}`)).status).toBe(404);
  });
});

describe("attachments", () => {
  test("served with a sandbox and nosniff", async () => {
    const r = await raw(f("/file/Attachments/diagram.png"));
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("image/png");
    expect(String(r.headers["content-security-policy"])).toMatch(/^sandbox/);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    const svg = await raw(f("/file/Attachments/hostile.svg"));
    expect(String(svg.headers["content-security-policy"])).toMatch(/^sandbox/);
    expect(
      (
        await raw(
          f(`/file/${encodeURIComponent("Attachments")}/${encodeURIComponent("流程图.png")}`),
        )
      ).status,
    ).toBe(200);
  });
  test("a large picture asked for at a width comes as a preview from the cache; an iPhone picture as a JPEG (plan section 2, items 8 and 9)", async () => {
    const { PNG } = await import("pngjs");
    const image = new PNG({ width: 4000, height: 3000 });
    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = (i / 4) % 251;
      image.data[i + 1] = 90;
      image.data[i + 2] = 160;
      image.data[i + 3] = 255;
    }
    const big = PNG.sync.write(image);
    writeFileSync(join(vault, "Attachments", "big.png"), big);
    const whole = await raw(f("/file/Attachments/big.png"));
    const preview = await raw(`${f("/file/Attachments/big.png")}&w=960`);
    expect(preview.status).toBe(200);
    expect(preview.headers["content-type"]).toBe("image/jpeg");
    expect(String(preview.headers["content-security-policy"])).toMatch(/^sandbox/);
    expect(Number(preview.headers["content-length"])).toBeLessThan(
      Number(whole.headers["content-length"]),
    );
    // A picture no larger than asked comes as it is.
    expect(
      (await raw(`${f("/file/Attachments/diagram.png")}&w=2880`)).headers["content-type"],
    ).toBe("image/png");
    // A width asks for nothing outside the vault.
    for (const p of ["/file/.obsidian/x", "/file/Attachments/outside-link.md"]) {
      const r = await raw(`${f(p)}&w=960`);
      expect([403, 404], p).toContain(r.status);
    }
    if (process.platform === "darwin") {
      const { execFileSync } = await import("node:child_process");
      execFileSync("/usr/bin/sips", [
        "-s",
        "format",
        "heic",
        join(vault, "Attachments", "big.png"),
        "--out",
        join(vault, "Attachments", "IMG_0002.HEIC"),
      ]);
      const phone = await raw(f("/file/Attachments/IMG_0002.HEIC"));
      expect(phone.status).toBe(200);
      expect(phone.headers["content-type"]).toBe("image/jpeg");
    }
  }, 30_000);
  test("nothing outside the vault, hidden or linked out", async () => {
    // A URL that climbs is normalised before routing, so it never reaches the file route; either way
    // no file from outside the vault may come back.
    for (const p of [
      "/file/../package.json",
      "/file/%2e%2e/%2e%2e/README.md",
      "/file/.obsidian/x",
      "/file/Attachments/outside-link.md",
      "/file/Attachments/%2e%2e/%2e%2e/README.md",
      "/file/Hostile%2F..%2F..%2F..%2Fpackage.json",
    ]) {
      const r = await raw(f(p));
      expect(r.body, p).not.toContain('"name": "pompom"');
      expect(r.body, p).not.toContain("An AI-native markdown notebook");
      if (p.startsWith("/file/") && r.status !== 200) expect([403, 404], p).toContain(r.status);
    }
  });
});

test("the app's own files are never reached through a backslash, which separates folders on Windows", async () => {
  for (const p of ["/..%5C..%5Cpackage.json", "/assets%5C..%5C..%5Cx", "/C:%5Cx"])
    expect((await raw(p)).status, p).toBe(404);
});

test("the app is served with a strict content security policy", async () => {
  const r = await raw("/");
  expect(String(r.headers["content-security-policy"])).toContain("default-src 'self'");
  expect(String(r.headers["content-security-policy"])).toContain("object-src 'none'");
});

describe("the change feed", () => {
  // Windows VM capture operations took 4 to 7 seconds in this run. These are functional capture
  // checks; the separate one-second save/search budget below keeps its original deadline.
  const captureWait = process.platform === "win32" ? 15_000 : 3000;
  const connect = (origin: string) =>
    new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, ["pompom", header || "none"], {
        headers: { origin, ...(session ? { cookie: session } : {}) },
      });
      ws.once("open", () => resolve(ws));
      ws.once("error", reject);
      ws.once("unexpected-response", () => reject(new Error("refused")));
    });
  test("a page from another origin cannot connect", async () => {
    await expect(connect("http://evil.example")).rejects.toThrow();
    await expect(connect("null")).rejects.toThrow();
  });
  test("each answer says how much had been told when it was asked for, and a feed opens with the count now", async () => {
    const opening = () =>
      new Promise<{ type: string; told: string }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, ["pompom", header, "told"], {
          headers: { origin: `http://127.0.0.1:${server.port}`, cookie: session },
        });
        ws.once("error", reject);
        ws.once("message", (m) => {
          ws.close();
          resolve(JSON.parse(String(m)));
        });
      });
    const count = (told: unknown) => Number(/^[0-9a-f]+\.(\d+)$/.exec(String(told))?.[1]);
    const said = async () =>
      count(
        (await raw("/api/status", { headers: { cookie: session, "x-pompom-session": header } }))
          .headers["x-pompom-told"],
      );
    const before = await said();
    const first = await opening();
    expect(first.type).toBe("feed");
    expect(count(first.told)).toBeGreaterThanOrEqual(before);
    // A request begun before a change is told, its body still coming, and answered after it: its
    // answer says the count as it began.
    const body = JSON.stringify({ limit: 1 });
    let finish = () => {};
    const slow = new Promise<{ status?: number; told: number }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/api/notes",
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
            cookie: session,
            "x-pompom-session": header,
          },
        },
        (res) => {
          res.resume();
          resolve({ status: res.statusCode, told: count(res.headers["x-pompom-told"]) });
        },
      );
      req.on("error", reject);
      req.write(body.slice(0, 1));
      finish = () => req.end(body.slice(1));
    });
    await new Promise((r) => setTimeout(r, 200));
    const begun = await said();
    expect((await api("capture/submit", { kind: "text", text: "Counted words" })).status).toBe(200);
    await until(async () => (await said()) > begun, captureWait);
    finish();
    const late = await slow;
    expect(late.status).toBe(200);
    expect(late.told).toBeLessThanOrEqual(begun);
    expect(count((await opening()).told)).toBeGreaterThan(before);
    // Nobody signed out is told anything.
    expect((await raw("/api/status", { anon: true })).headers["x-pompom-told"]).toBeUndefined();
  });
  test("a capture taken, checked and let go tells the feed the waiting count, never a title", async () => {
    const ws = await connect(`http://127.0.0.1:${server.port}`);
    const counts: number[] = [];
    const raw: string[] = [];
    ws.on("message", (m) => {
      raw.push(String(m));
      const e = JSON.parse(String(m));
      if (e.type === "captures") {
        expect(Object.keys(e).sort()).toEqual(["type", "waiting"]);
        counts.push(e.waiting);
      }
    });
    const sent = await api("capture/submit", { kind: "text", text: "Feed title words" });
    expect(sent.status).toBe(200);
    await until(async () => counts.length >= 2, captureWait);
    const before = counts.at(-1) as number;
    expect(before).toBeGreaterThanOrEqual(1);
    expect((await api("capture/let-go", { id: sent.json.id })).status).toBe(200);
    await until(async () => counts.at(-1) === before - 1, 3000);
    expect((await api("capture/put-back", { id: sent.json.id })).status).toBe(200);
    await until(async () => counts.at(-1) === before, 3000);
    expect(raw.join("\n")).not.toContain("Feed title words");
    ws.close();
  });
  test("marking captures seen changes no count, so the feed is told nothing", async () => {
    const sent = await api("capture/submit", { kind: "text", text: "Seen words" });
    expect(sent.status).toBe(200);
    // Its own messages (staged, checked) are over before listening starts.
    await until(
      async () =>
        (await api("capture/list", {})).json.captures.some(
          (c: { id: string; privacy: string }) => c.id === sent.json.id && c.privacy !== "checking",
        ),
      captureWait,
    );
    await new Promise((r) => setTimeout(r, 300));
    const ws = await connect(`http://127.0.0.1:${server.port}`);
    const counts: number[] = [];
    ws.on("message", (m) => {
      const e = JSON.parse(String(m));
      if (e.type === "captures") counts.push(e.waiting);
    });
    expect((await api("capture/seen", { ids: [sent.json.id] })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 500));
    expect(counts).toEqual([]);
    // A queue write that does change the count still tells it.
    expect((await api("capture/let-go", { id: sent.json.id })).status).toBe(200);
    await until(async () => counts.length > 0, 3000);
    ws.close();
  });
  test("a capture's picture: keyed for that capture and revision, typed by its bytes, sandboxed", async () => {
    const PNG1 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const sent = await api("capture/submit", { kind: "file", name: "dot.txt", data: PNG1 });
    expect(sent.status).toBe(200);
    const id = sent.json.id as string;
    let rev = 0;
    await until(async () => {
      const c = (await api("capture/list", {})).json.captures.find(
        (x: { id: string; privacy: string }) => x.id === id && x.privacy !== "checking",
      );
      rev = c?.revision ?? 0;
      return rev > 0;
    }, captureWait);
    const key = (path: string) => keyFor(sha256Hex(fileKey), path);
    const at = `/capture/${id}/${rev}`;
    const r = await raw(`${at}?w=480&k=${key(at)}`);
    expect(r.status).toBe(200);
    // Named .txt, served as what its bytes are.
    expect(r.headers["content-type"]).toBe("image/png");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-security-policy"]).toBe("sandbox; default-src 'none'");
    expect(r.headers["cache-control"]).toBe("no-store");
    // No key, another revision's or capture's key, or a vault path's key of the same letters.
    expect((await raw(at)).status).toBe(401);
    expect((await raw(`${at}?k=${key(`/capture/${id}/${rev + 1}`)}`)).status).toBe(401);
    expect((await raw(`${at}?k=${key(`/capture/zzzzzzzzzzzzzzzz/${rev}`)}`)).status).toBe(401);
    expect((await raw(`${at}?k=${key(`capture/${id}/${rev}`)}`)).status).toBe(401);
    // A capture's key opens no vault file of that name either.
    expect((await raw(`/file/capture/${id}/${rev}?k=${key(at)}`)).status).toBe(401);
    // An old revision, keyed for it, is refused.
    const old = `/capture/${id}/${rev + 1}`;
    expect((await raw(`${old}?k=${key(old)}`)).status).toBe(409);
    // From another site: turned away before any work.
    expect(
      (await raw(`${at}?k=${key(at)}`, { headers: { "sec-fetch-site": "cross-site" } })).status,
    ).toBe(403);
  });
  test("HEAD for a capture's picture opens nothing left open: GETs still served after many", async () => {
    // A 1 by 1 PNG with 1 MB after its end, more than a stream reads ahead.
    const dot = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    const data = Buffer.concat([dot, Buffer.alloc(1024 * 1024)]).toString("base64");
    const sent = await api("capture/submit", { kind: "file", name: "big dot.png", data });
    expect(sent.status).toBe(200);
    const id = sent.json.id as string;
    let rev = 0;
    await until(async () => {
      const c = (await api("capture/list", {})).json.captures.find(
        (x: { id: string; privacy: string }) => x.id === id && x.privacy !== "checking",
      );
      rev = c?.revision ?? 0;
      return rev > 0;
    }, captureWait);
    const at = `/capture/${id}/${rev}`;
    const url = `${at}?w=480&k=${keyFor(sha256Hex(fileKey), at)}`;
    for (let i = 0; i < 20; i++) {
      const h = await raw(url, { method: "HEAD" });
      expect(h.status).toBe(200);
      expect(h.headers["content-length"]).toBe(String(dot.length + 1024 * 1024));
    }
    const r = await raw(url);
    expect(r.status).toBe(200);
  });
  test("a saved note reaches search and the feed within a second", async () => {
    const ws = await connect(`http://127.0.0.1:${server.port}`);
    const messages: unknown[] = [];
    ws.on("message", (m) => messages.push(JSON.parse(String(m))));
    const start = Date.now();
    writeFileSync(
      join(vault, "Inbox", "Fresh note.md"),
      "A fresh note about wombats, linking [[World models]].\n",
    );
    await until(
      async () =>
        (await api("search", { query: "wombats" })).json.results[0]?.path === "Inbox/Fresh note.md",
      3000,
    );
    const elapsed = Date.now() - start;
    await until(
      async () => messages.some((m) => JSON.stringify(m).includes("Fresh note.md")),
      2000,
    );
    const back = (
      await api("links", { note: "World models", mentions: false, limit: 500 })
    ).json.backlinks.map((b: { from: string }) => b.from);
    expect(back).toContain("Inbox/Fresh note.md");
    expect(elapsed).toBeLessThan(1000);
    ws.close();
  });
});

describe("findings from review", () => {
  test("a request another site's page sends is refused before any work", async () => {
    expect((await raw("/api/status", { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(
      403,
    );
    expect(
      (
        await raw(f("/file/Attachments/diagram.png"), {
          headers: { "sec-fetch-site": "same-site" },
        })
      ).status,
    ).toBe(403);
    expect(
      (await raw("/api/status", { headers: { "sec-fetch-site": "same-origin" } })).status,
    ).toBe(200);
  });
  test("a second server for the same vault cache is refused", async () => {
    await expect(startServer({ keychain, vault, cacheDir: cache, port: 0 })).rejects.toThrow(
      /already open in the Pompom server/,
    );
    // A second cache folder does not get round it: the lock belongs to the vault.
    await expect(
      startServer({ keychain, vault, cacheDir: join(work, "cache-3"), port: 0 }),
    ).rejects.toThrow(/already open/);
  });
  test("a cache in the vault, other than .pompom/ at its root, is refused before the server starts (Desk's audit, 3 December 2026)", async () => {
    const own = join(work, "vault-cache-in");
    mkdirSync(join(own, "pictures"), { recursive: true });
    await expect(
      startServer({ keychain, vault: own, cacheDir: join(own, "pictures"), port: 0 }),
    ).rejects.toThrow(/inside the vault/);
    await expect(startServer({ keychain, vault: own, cacheDir: own, port: 0 })).rejects.toThrow(
      /inside the vault/,
    );
    expect(existsSync(join(own, "pictures", "server.json"))).toBe(false);
  });
  test.skipIf(typeof process.getuid !== "function")(
    "a cache inside a folder others can change: the server does not start, and says how to close it",
    async () => {
      const shared = join(work, "shared");
      const own = join(work, "vault-shared");
      mkdirSync(own, { recursive: true });
      mkdirSync(join(shared, "old-cache"), { recursive: true });
      chmodSync(shared, 0o777);
      // A cache there already, and one not made yet: neither is opened, nothing is written.
      for (const cacheDir of [join(shared, "old-cache"), join(shared, "new-cache")]) {
        const error = await startServer({ keychain, vault: own, cacheDir, port: 0 }).catch(
          (e) => e,
        );
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toContain(`is inside ${shared}, which other users can change`);
        expect(error.message).toContain(`chmod go-w '${shared}'`);
        expect(existsSync(cacheDir) ? readdirSync(cacheDir) : []).toEqual([]);
      }
      chmodSync(shared, 0o755);
    },
  );
  test("a port in use fails with a plain message and leaves nothing running", async () => {
    const other = join(work, "cache-2");
    const second = join(work, "vault-2");
    mkdirSync(second);
    await expect(
      startServer({ keychain, vault: second, cacheDir: other, port: server.port }),
    ).rejects.toThrow(/is in use/);
    expect(existsSync(join(other, "server.json"))).toBe(false);
  });
});

describe("a start that fails", () => {
  /** Start a server for a fresh copy of the sample vault with POMPOM_HOME set to `home`. */
  const startIn = async (home: string, name: string) => {
    const saved = process.env.POMPOM_HOME;
    const logged: string[] = [];
    const v = join(work, name);
    cpSync(SAMPLE, v, { recursive: true, verbatimSymlinks: true });
    process.env.POMPOM_HOME = home;
    try {
      const started = await startServer({
        keychain,
        vault: v,
        cacheDir: join(work, `${name}-cache`),
        port: 0,
        log: (m) => logged.push(m),
      });
      // Even an unexpected successful start must release its watcher and workers.
      await closeAndWait(started);
      throw new Error("started");
    } catch (error) {
      return { error: error as Error, logged };
    } finally {
      process.env.POMPOM_HOME = saved;
    }
  };

  // Windows uses a proof file and loopback port, not a Unix socket path.
  test.skipIf(process.platform === "win32")(
    "a socket path that is too long says so plainly, and how to fix it",
    async () => {
      const home = join(work, "h".repeat(120));
      const { error, logged } = await startIn(home, "vault-long");
      expect(error.name).toBe("CommandError");
      expect(error.message).toMatch(/socket path is too long \(\d+ bytes; at most 103\)/);
      expect(error.message).toMatch(/Set POMPOM_HOME to a shorter folder/);
      expect(logged).toEqual([]);
    },
  );

  test("a start that fails part way stops history cleanly", async () => {
    // The socket's folder cannot be made: a file is in its place. Found after history has started.
    const home = mkdtempSync(join(tmpdir(), "pp-"));
    writeFileSync(join(home, "run"), "");
    const { error, logged } = await startIn(home, "vault-blocked");
    expect(error.message).toMatch(/EEXIST|ENOTDIR/);
    await new Promise((r) => setTimeout(r, 500));
    expect(logged.filter((m) => /History stopped|While stopping/.test(m))).toEqual([]);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("signing in", () => {
  test("nothing that shows the vault answers a browser that is not signed in", async () => {
    expect((await raw("/api/status", { anon: true })).status).toBe(401);
    const search = await raw("/api/search", {
      anon: true,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"query":"world"}',
    });
    expect(search.status).toBe(401);
    expect(search.body).not.toContain("World models");
    expect((await raw("/file/Attachments/diagram.png", { anon: true })).status).toBe(401);
    expect(
      (await raw("/api/status", { anon: true, headers: { cookie: "pompom_session_1=x" } })).status,
    ).toBe(401);
    // The cookie alone, as a listener on another port of 127.0.0.1 might receive it, is useless.
    expect((await raw("/api/status", { anon: true, headers: { cookie: session } })).status).toBe(
      401,
    );
    expect(
      (
        await raw("/api/status", {
          anon: true,
          headers: { cookie: session, "x-pompom-session": fileKey },
        })
      ).status,
    ).toBe(401);
    expect((await raw("/file/Attachments/diagram.png", { headers: {} })).status).toBe(401);
    // One file's key opens that file only.
    const one = f("/file/Attachments/diagram.png");
    expect((await raw(one)).status).toBe(200);
    expect((await raw(one.replace("diagram.png", "hostile.svg"))).status).toBe(401);
    // The file secret itself is never accepted as a key.
    expect(
      (await raw(`/file/Attachments/diagram.png?k=${encodeURIComponent(fileKey)}`)).status,
    ).toBe(401);
    expect(
      (await raw(`/file/Attachments/diagram.png?k=${encodeURIComponent(header)}`)).status,
    ).toBe(401);
    const held = session;
    session = "";
    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
          headers: { origin: `http://127.0.0.1:${server.port}` },
        });
        ws.once("open", resolve);
        ws.once("unexpected-response", () => reject(new Error("refused")));
        ws.once("error", reject);
      }),
    ).rejects.toThrow();
    // With the cookie but without the page's part, the feed is refused too.
    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, ["pompom", "wrong"], {
          headers: { origin: `http://127.0.0.1:${server.port}`, cookie: held },
        });
        ws.once("open", resolve);
        ws.once("unexpected-response", () => reject(new Error("refused")));
        ws.once("error", reject);
      }),
    ).rejects.toThrow();
    session = held;
    // The app's own page loads, so it can say how to sign in.
    expect((await raw("/", { anon: true })).status).toBe(200);
  });

  test("a sign-in link works once, and sets a cookie scripts and other sites cannot use", async () => {
    const link = new URL(server.signInUrl());
    const first = await raw(link.pathname + link.search, { anon: true });
    expect(first.status).toBe(200);
    expect(first.body).toContain('<script src="/signin.js">');
    expect(String(first.headers["cache-control"])).toContain("no-store");
    const set = String(first.headers["set-cookie"]);
    expect(set).toMatch(new RegExp(`^pompom_session_${server.port}=`));
    expect(set).toContain("HttpOnly");
    expect(set).toContain("SameSite=Strict");
    expect((await raw(link.pathname + link.search, { anon: true })).status).toBe(403);
    expect((await raw("/signin?code=guess", { anon: true })).status).toBe(403);
    expect((await raw("/signin", { anon: true })).status).toBe(403);
  });

  test("a link the server opened lands where the server said, built from its own parts (step 3)", async () => {
    const landing = landingFor({ grant: "aaaaaaaaaaaa", file: "docs/a#b?c%d/../e'f.md" });
    expect(landing).toBe("#/opened/aaaaaaaaaaaa/docs/a%23b%3Fc%25d/../e'f.md");
    const link = new URL(server.signInUrl({ landing }));
    const page = await raw(link.pathname + link.search, { anon: true });
    expect(page.body).toContain(
      '<meta name="pompom-landing" content="#/opened/aaaaaaaaaaaa/docs/a%23b%3Fc%25d/../e%27f.md">',
    );
    // Anything that is not one of the page's own routes, as landingFor makes them, is left out.
    for (const odd of [
      "https://example.com/",
      "//example.com",
      "javascript:alert(1)",
      '#/note/a"b',
    ]) {
      const l = new URL(server.signInUrl({ landing: odd }));
      expect((await raw(l.pathname + l.search, { anon: true })).body).not.toContain(
        "pompom-landing",
      );
    }
    const plain = new URL(server.signInUrl());
    expect((await raw(plain.pathname + plain.search, { anon: true })).body).not.toContain(
      "pompom-landing",
    );
    expect(landingFor({ note: "Notes/Plan #2.md" })).toBe("#/note/Notes/Plan%20%232.md");
  });
});

describe("the CLI's socket", () => {
  test("is reachable by this user only, and runs commands for the CLI", async () => {
    // Windows access lists are covered by platform/windows.test.ts, not POSIX mode bits.
    if (process.platform !== "win32") expect(statSync(server.socket).mode & 0o777).toBe(0o600);
    const status = await askServer(server.socket, "GET", "/api/status");
    expect((status.json as { vault: string }).vault).toBe(realpathSync(vault));
    const s = await askServer(server.socket, "POST", "/api/search", {
      query: "lighthouse marmalade",
    });
    expect((s.json as { results: { path: string }[] }).results[0]?.path).toBe("Proximity.md");
    // The CLI's commands that must run in its own process are not offered here either.
    expect((await askServer(server.socket, "POST", "/api/init", { path: "x" })).status).toBe(404);
    expect((await askServer(server.socket, "POST", "/api/open", {})).status).toBe(404);
  });
});

describe("signing in from the terminal (docs/signin-plan.md)", () => {
  test("the CLI's socket never hands out a sign-in link: the server opens the browser itself", async () => {
    browserStarts.length = 0;
    const r = await askServer(server.socket, "POST", "/control/sign-in", { browser: "firefox" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ opened: true, browser: "Firefox" });
    // Any program of this user can reach the socket: nothing it is told signs it in.
    expect(JSON.stringify(r.json)).not.toMatch(/code=|\/signin/);
    expect(browserStarts).toHaveLength(1);
    const start = browserStarts[0] as string[];
    expect(start.slice(0, 3)).toEqual(["/usr/bin/open", "-a", "/F.app"]);
    expect(start.join(" ")).not.toContain("code=");
    // The page the browser is given forwards to a link that signs it in, once.
    const forward = /url=([^"]+)"/.exec(readFileSync(start.at(-1) as string, "utf8"))?.[1] ?? "";
    const link = new URL(forward);
    const first = await raw(link.pathname + link.search, { anon: true });
    expect(first.status).toBe(200);
    expect(String(first.headers["set-cookie"])).toMatch(/^pompom_session_/);
    expect((await raw(link.pathname + link.search, { anon: true })).status).toBe(403);
  });

  test("a browser not on this computer's own list is refused, and nothing is started", async () => {
    // The first test's browser counts against the two seconds between opens.
    await new Promise((r) => setTimeout(r, 2100));
    browserStarts.length = 0;
    for (const browser of ["chrome", "/Applications/Evil.app", "x".repeat(100)]) {
      const r = await askServer(server.socket, "POST", "/control/sign-in", { browser });
      expect(r.json).toMatchObject({ opened: false });
    }
    // Not JSON at all, sent as it is (over the Unix socket; Windows' way in needs its proofs).
    if (process.platform !== "win32") {
      const broken = await new Promise<string>((resolve, reject) => {
        const req = request(
          {
            socketPath: server.socket,
            path: "/control/sign-in",
            method: "POST",
            headers: { "content-type": "application/json" },
          },
          (res) => {
            let body = "";
            res.on("data", (d) => (body += d));
            res.on("end", () => resolve(body));
          },
        );
        req.on("error", reject);
        req.end("{not json");
      });
      expect(JSON.parse(broken)).toMatchObject({
        opened: false,
        why: /not a request to open Pompom/,
      });
    }
    // Too large, or not a request: refused, nothing started.
    const big = await askServer(server.socket, "POST", "/control/sign-in", {
      browser: "firefox",
      pad: "x".repeat(4000),
    });
    expect(big.json).toMatchObject({ opened: false });
    browserEnvs.length = 0;
    const sent = await askServer(server.socket, "POST", "/control/sign-in", {
      program: "/tmp/evil",
      env: { DISPLAY: ":99", XAUTHORITY: "/tmp/x" },
    });
    expect(sent.json).toMatchObject({ opened: true });
    expect(browserStarts).toHaveLength(1);
    expect(browserStarts[0]?.[0]).not.toBe("/tmp/evil");
    // The variables sent along never reach the browser.
    expect(browserEnvs[0]?.DISPLAY).not.toBe(":99");
    expect(browserEnvs[0]?.XAUTHORITY).not.toBe("/tmp/x");
  });
});

describe("the signed-out page's Open Pompom here", () => {
  const here = () => `http://127.0.0.1:${server.port}`;
  const ask = (headers: Record<string, string>, body = '{"browser":"firefox"}') =>
    raw("/signin/open", {
      anon: true,
      method: "POST",
      headers: { "content-type": "application/json", origin: here(), ...headers },
      body,
    });

  test("the page's request opens the browser the server knows, and the page is told only that it did", async () => {
    // The terminal's tests above opened a browser: the opener keeps two seconds between opens.
    await new Promise((r) => setTimeout(r, 2100));
    pageClock += 60 * 60 * 1000;
    browserStarts.length = 0;
    const r = await ask({ "sec-fetch-site": "same-origin" });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ opened: true, browser: "Firefox" });
    expect(r.body).not.toMatch(/code=|\/signin/);
    expect(String(r.headers["cache-control"])).toContain("no-store");
    expect(browserStarts).toHaveLength(1);
    const start = browserStarts[0] as string[];
    expect(start.slice(0, 3)).toEqual(["/usr/bin/open", "-a", "/F.app"]);
    expect(start.join(" ")).not.toContain("code=");
    // Only the browser the server started holds the link, and it works once.
    const forward = /url=([^"]+)"/.exec(readFileSync(start.at(-1) as string, "utf8"))?.[1] ?? "";
    const link = new URL(forward);
    expect(link.origin).toBe(here());
    expect((await raw(link.pathname + link.search, { anon: true })).status).toBe(200);
    expect((await raw(link.pathname + link.search, { anon: true })).status).toBe(403);
  });

  test("another site, a form, a program, a sandboxed frame or a wrong host is refused before anything starts", async () => {
    browserStarts.length = 0;
    const refusals: [Record<string, string>, number, string?][] = [
      [{ origin: "https://evil.example" }, 403],
      [{ origin: "null" }, 403],
      [{ origin: `http://127.0.0.1:${server.port + 1}` }, 403],
      [{ "sec-fetch-site": "cross-site" }, 403],
      [{ "content-type": "text/plain" }, 415],
      [{ "content-type": "application/x-www-form-urlencoded" }, 415],
    ];
    for (const [headers, status] of refusals) {
      const r = await ask(headers);
      expect(r.status, JSON.stringify(headers)).toBe(status);
      expect(JSON.parse(r.body), JSON.stringify(headers)).toMatchObject({
        opened: false,
        reason: "request",
      });
    }
    // A program sends no Origin.
    const program = await raw("/signin/open", {
      anon: true,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(program.status).toBe(403);
    // Too large: the body is never read past its limit.
    const big = await ask({}, JSON.stringify({ browser: "firefox", pad: "x".repeat(4000) }));
    expect(big.status).toBe(413);
    expect(JSON.parse(big.body)).toMatchObject({ opened: false, reason: "request" });
    expect(String(big.headers["cache-control"])).toContain("no-store");
    // A body sent in pieces and never finished is turned away once it passes the limit, before
    // the server waits for its end (Codex: the route's own check alone would wait for it).
    const early = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/signin/open",
          method: "POST",
          headers: {
            host: `127.0.0.1:${server.port}`,
            origin: here(),
            "content-type": "application/json",
            "transfer-encoding": "chunked",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
          req.destroy();
        },
      );
      req.on("error", () => {});
      req.write(`{"browser":"firefox","pad":"${"x".repeat(400)}`);
      setTimeout(() => reject(new Error("no answer before the body ended")), 3000);
    });
    expect(early).toBe(413);
    // Another name for this computer (DNS rebinding) never reaches the route.
    const rebound = await ask({
      host: `evil.example:${server.port}`,
      origin: `http://evil.example:${server.port}`,
    });
    expect(rebound.status).toBe(421);
    // Another of this server's own addresses is told the one Pompom uses.
    const other = await ask({
      host: `localhost:${server.port}`,
      origin: `http://localhost:${server.port}`,
    });
    expect(JSON.parse(other.body)).toMatchObject({
      opened: false,
      reason: "address",
      address: here(),
    });
    expect(browserStarts).toHaveLength(0);
    // The page cannot be framed by another site to get a real click.
    const page = await raw("/", { anon: true });
    expect(String(page.headers["content-security-policy"])).toContain("frame-ancestors 'none'");
  });

  test("the page's limit never holds the terminal's own way in", async () => {
    // Limits fresh, and the opener's two seconds since the first test's browser.
    pageClock += 60 * 60 * 1000;
    await new Promise((r) => setTimeout(r, 2100));
    browserStarts.length = 0;
    expect(JSON.parse((await ask({})).body)).toMatchObject({ opened: true });
    // Asked again at once: the page is held for ten seconds.
    pageClock += 5_000;
    const held = await ask({});
    expect(held.status).toBe(429);
    expect(JSON.parse(held.body)).toMatchObject({ opened: false, reason: "limited" });
    expect(browserStarts).toHaveLength(1);
    // The terminal waits only for the opener's own two seconds.
    await new Promise((r) => setTimeout(r, 2100));
    const terminal = await askServer(server.socket, "POST", "/control/sign-in", {});
    expect(terminal.json).toMatchObject({ opened: true });
    expect(browserStarts).toHaveLength(2);
  });
});

describe("showing a file in the tab used last (step 3)", () => {
  /** A tab: a feed signed in with `as`, saying its id, and the messages it hears. */
  const tab = (as: { cookie: string; header: string }, id: string) =>
    new Promise<{ ws: WebSocket; heard: { type?: string; landing?: string; name?: string }[] }>(
      (resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, ["pompom", as.header], {
          headers: { origin: `http://127.0.0.1:${server.port}`, cookie: as.cookie },
        });
        const heard: { type?: string }[] = [];
        ws.on("message", (m) => heard.push(JSON.parse(String(m))));
        ws.once("open", () => resolve({ ws, heard }));
        ws.once("error", reject);
      },
    );
  /** Say something as a tab, and wait until the server has taken it in. */
  const say = async (t: { ws: WebSocket }, id: string, what: object) => {
    t.ws.send(JSON.stringify({ tab: id, ...what }));
    // A ping's pong comes back only once the server has read every frame before it, and the
    // server handles a tab's message as it reads it: so the message has landed. A fixed wait lost
    // the race on a busy Linux runner (a-tag-own, 27 November 2026).
    await new Promise<void>((resolve) => {
      t.ws.once("pong", () => resolve());
      t.ws.ping();
    });
  };
  const shows = (t: { heard: { type?: string }[] }) => t.heard.filter((m) => m.type === "show");
  const place = { grant: "aaaaaaaaaaaa", file: "docs/Read me #1.md" };

  test("only the most recently focused tab is sent show, and its browser raised", async () => {
    const as = await signIn({ browser: "firefox" });
    const a = await tab(as, "tabA");
    const b = await tab(as, "tabB");
    await say(a, "tabA", { focused: true, hidden: false });
    await say(b, "tabB", { focused: true, hidden: false });
    browserStarts.length = 0;
    expect(await server.show(place, { name: "Read me #1.md" })).toEqual({ shown: "tab" });
    await until(async () => shows(b).length === 1);
    expect(shows(a)).toHaveLength(0);
    expect(shows(b)[0]).toMatchObject({
      landing: "#/opened/aaaaaaaaaaaa/docs/Read%20me%20%231.md",
      name: "Read me #1.md",
    });
    // Raised by the name kept with the session, with no page: no new window.
    expect(browserStarts).toEqual([["/usr/bin/open", "-a", "/F.app"]]);
    // The user goes back to the first tab: that is where the next one goes. Saying it lost the focus
    // changes nothing.
    await say(b, "tabB", { focused: false, hidden: false });
    await say(a, "tabA", { focused: true, hidden: false });
    await server.show({ note: "Proximity.md" });
    await until(async () => shows(a).length === 1);
    expect(shows(b)).toHaveLength(1);
    expect(shows(a)[0]?.landing).toBe("#/note/Proximity.md");
    a.ws.close();
    b.ws.close();
    // A tab signed in through the default browser, with none named: that browser is raised.
    const plain = await signIn();
    const c = await tab(plain, "tabDefault");
    await say(c, "tabDefault", { focused: true, hidden: false });
    browserStarts.length = 0;
    expect(await server.show(place)).toEqual({ shown: "tab" });
    expect(browserStarts).toEqual([["/usr/bin/open", "-a", "/F.app"]]);
    c.ws.close();
  });

  test("a tab that is Pompom installed as an app raises that app, never the browser behind it (2 November 2026)", async () => {
    const as = await signIn({ browser: "firefox" });
    const a = await tab(as, "tabApp");
    await say(a, "tabApp", { focused: true, hidden: false, app: true });
    webAppId = "com.google.Chrome.app.abcdefghijklmnopabcdefghijklmnop";
    try {
      browserStarts.length = 0;
      // Told it was the app's own window, so the terminal never says "tab" (11 November 2026).
      expect(await server.show(place)).toEqual({ shown: "tab", app: true });
      await until(async () => shows(a).length === 1);
      expect(browserStarts).toEqual([["/usr/bin/open", "-b", webAppId]]);
      // And through the control socket, as the terminal asks: the flag reaches it (Claude review).
      const viaControl = await askServer(server.socket, "POST", "/control/run/show", {});
      expect(viaControl).toMatchObject({
        status: 200,
        json: { ok: true, shown: "tab", app: true },
      });
      // The app's shim gone (uninstalled): the session's browser, as before.
      webAppId = undefined;
      browserStarts.length = 0;
      expect(await server.show(place)).toEqual({ shown: "tab" });
      expect(browserStarts).toEqual([["/usr/bin/open", "-a", "/F.app"]]);
      // A tab in a browser window is never taken for the app, and says so itself.
      webAppId = "com.google.Chrome.app.abcdefghijklmnopabcdefghijklmnop";
      await say(a, "tabApp", { focused: true, hidden: false, app: false });
      browserStarts.length = 0;
      await server.show(place);
      expect(browserStarts).toEqual([["/usr/bin/open", "-a", "/F.app"]]);
    } finally {
      webAppId = undefined;
      a.ws.close();
    }
  });

  test("with no window open, Pompom's app window is opened again, signed in, and the place goes to it (11 November 2026)", async () => {
    webAppId = "com.google.Chrome.app.abcdefghijklmnopabcdefghijklmnop";
    try {
      // The app seen signed in, then closed: no tab open. Set here, so this test stands alone.
      const as = await signIn({ browser: "firefox" });
      const seen = await tab(as, "tabAppSeen");
      await say(seen, "tabAppSeen", { focused: true, hidden: false, app: true });
      seen.ws.close();
      await new Promise((r) => setTimeout(r, 100));
      browserStarts.length = 0;
      // Answered only once the window connects signed in, as an app: the place reaches it.
      const shown = server.show(place, { name: "Read me #1.md" });
      await until(async () => browserStarts.length === 1);
      // The app itself, never a sign-in link in a browser.
      expect(browserStarts).toEqual([["/usr/bin/open", "-b", webAppId]]);
      const w = await tab(as, "tabAppAgain");
      await say(w, "tabAppAgain", { focused: true, hidden: false, app: true });
      expect(await shown).toEqual({ shown: "new tab", app: true });
      await until(async () => shows(w).length === 1);
      expect(shows(w)[0]).toMatchObject({
        landing: "#/opened/aaaaaaaaaaaa/docs/Read%20me%20%231.md",
        name: "Read me #1.md",
      });
      w.ws.close();
      await new Promise((r) => setTimeout(r, 100));
      // Through the control socket, as the terminal asks.
      browserStarts.length = 0;
      const viaControl = askServer(server.socket, "POST", "/control/run/show", {});
      await until(async () => browserStarts.length === 1);
      const w2 = await tab(as, "tabAppThird");
      await say(w2, "tabAppThird", { focused: true, hidden: false, app: true });
      expect(await viaControl).toMatchObject({
        status: 200,
        json: { shown: "new tab", app: true },
      });
      w2.ws.close();
      await new Promise((r) => setTimeout(r, 100));
      // The app's cookies cleared: it opens signed out and never connects signed in, and a browser
      // tab that connects meanwhile is never given the app's place. The browser's sign-in instead,
      // and the app forgotten, so the next time goes straight to the browser.
      await new Promise((r) => setTimeout(r, 2100));
      browserStarts.length = 0;
      const unsigned = server.show(place);
      const b = await tab(as, "tabBrowserNotApp");
      await say(b, "tabBrowserNotApp", { focused: true, hidden: false, app: false });
      b.ws.close();
      expect(await unsigned).toEqual({ shown: "new tab" });
      expect(shows(b)).toHaveLength(0);
      expect(browserStarts[0]).toEqual(["/usr/bin/open", "-b", webAppId]);
      expect(browserStarts.length).toBe(2);
      expect(browserStarts[1]?.[1]).not.toBe("-b");
      await new Promise((r) => setTimeout(r, 2100));
      browserStarts.length = 0;
      expect(await server.show(place)).toEqual({ shown: "new tab" });
      expect(browserStarts).toHaveLength(1);
      expect(browserStarts[0]?.[1]).not.toBe("-b");
    } finally {
      webAppId = undefined;
    }
  });

  test("on Linux and Windows the installed app's window is opened through its browser, never a sign-in link (docs/dock-app-plan.md, step 7)", async () => {
    appSystemNow = "linux";
    desktopApp = {
      browser: "chrome",
      program: "/usr/bin/google-chrome",
      args: ["--profile-directory=Default", "--app-id=amljdjebkaglgdhgincaiddnicoodlcl"],
    };
    try {
      const as = await signIn({ browser: "firefox" });
      const seen = await tab(as, "tabLinuxAppSeen");
      await say(seen, "tabLinuxAppSeen", { focused: true, hidden: false, app: true });
      seen.ws.close();
      await new Promise((r) => setTimeout(r, 100));
      browserStarts.length = 0;
      const shown = server.show(place, { name: "Read me #1.md" });
      await until(async () => browserStarts.length === 1);
      // Its last words: on a Linux runner under systemd the start goes through systemd-run first.
      expect(browserStarts[0]?.slice(-3)).toEqual([
        "/usr/bin/google-chrome",
        "--profile-directory=Default",
        "--app-id=amljdjebkaglgdhgincaiddnicoodlcl",
      ]);
      expect(browserStarts).toHaveLength(1);
      // Nothing secret on the command line: no sign-in code in any argument.
      expect(browserStarts[0]?.join(" ")).not.toMatch(/code=|signin/);
      const w = await tab(as, "tabLinuxApp");
      await say(w, "tabLinuxApp", { focused: true, hidden: false, app: true });
      expect(await shown).toEqual({ shown: "new tab", app: true });
      await until(async () => shows(w).length === 1);
      expect(shows(w)[0]).toMatchObject({
        landing: "#/opened/aaaaaaaaaaaa/docs/Read%20me%20%231.md",
      });
      w.ws.close();
      await new Promise((r) => setTimeout(r, 100));
      // No app installed on this computer: a browser tab signed in, as before.
      desktopApp = undefined;
      // A sign-in at most every two seconds.
      await new Promise((r) => setTimeout(r, 2100));
      browserStarts.length = 0;
      expect(await server.show(place)).toEqual({ shown: "new tab" });
      expect(browserStarts).toHaveLength(1);
      expect(browserStarts[0]?.join(" ")).not.toContain("--app-id");
    } finally {
      appSystemNow = undefined;
      desktopApp = undefined;
    }
  });

  test("on a Mac with the own-window switch off, a show with no Pompom window open goes to a browser tab, never the installed app (26 November 2026, 4a)", async () => {
    webAppId = "com.google.Chrome.app.abcdefghijklmnopabcdefghijklmnop";
    try {
      const as = await signIn({ browser: "firefox" });
      const seen = await tab(as, "tabMacOffSeen");
      await say(seen, "tabMacOffSeen", { focused: true, hidden: false, app: true });
      seen.ws.close();
      await new Promise((r) => setTimeout(r, 100));
      // A sign-in at most every two seconds.
      await new Promise((r) => setTimeout(r, 2100));
      browserStarts.length = 0;
      ownWindowOff = true;
      expect(await server.show(place)).toEqual({ shown: "new tab" });
      expect(browserStarts).toHaveLength(1);
      expect(browserStarts[0]?.[1]).not.toBe("-b");
    } finally {
      ownWindowOff = false;
      webAppId = undefined;
    }
  });

  test("shows run one at a time: a later show waits for the app window's, and each place goes once", async () => {
    webAppId = "com.google.Chrome.app.abcdefghijklmnopabcdefghijklmnop";
    try {
      const as = await signIn({ browser: "firefox" });
      const seen = await tab(as, "tabAppSeen2");
      await say(seen, "tabAppSeen2", { focused: true, hidden: false, app: true });
      seen.ws.close();
      await new Promise((r) => setTimeout(r, 100));
      browserStarts.length = 0;
      // The app opened for one place; a second show asked before it connects waits its turn.
      const first = server.show(place, { name: "first.md" });
      await until(async () => browserStarts.length === 1);
      const second = server.show(place, { name: "second.md" });
      await new Promise((r) => setTimeout(r, 100));
      expect(browserStarts).toHaveLength(1);
      const w = await tab(as, "tabAppLate");
      await say(w, "tabAppLate", { focused: true, hidden: false, app: true });
      expect(await first).toEqual({ shown: "new tab", app: true });
      // Then the second finds the app's window open, and raises it: its place, once, after the first.
      expect(await second).toEqual({ shown: "tab", app: true });
      await until(async () => shows(w).length === 2);
      expect(shows(w).map((e) => (e as { name?: string }).name)).toEqual(["first.md", "second.md"]);
      w.ws.close();
      await new Promise((r) => setTimeout(r, 100));
    } finally {
      webAppId = undefined;
    }
  });

  test("a show queued behind another's sign-in waits out the two seconds between them, so neither is lost", async () => {
    await new Promise((r) => setTimeout(r, 2100));
    browserStarts.length = 0;
    const [one, two] = await Promise.all([server.show(place), server.show(place)]);
    expect(one).toEqual({ shown: "new tab" });
    expect(two).toEqual({ shown: "new tab" });
    expect(browserStarts).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 2100));
  });

  test("a hidden tab, or none, gets a new tab signed in, landing there", async () => {
    const as = await signIn({ browser: "firefox" });
    const a = await tab(as, "tabC");
    await say(a, "tabC", { focused: true, hidden: true });
    // Opening a browser waits two seconds after the last.
    await new Promise((r) => setTimeout(r, 2100));
    browserStarts.length = 0;
    expect(await server.show(place)).toEqual({ shown: "new tab" });
    expect(shows(a)).toHaveLength(0);
    // In the session's own browser, through a one-time link that lands on the place.
    const start = browserStarts[0] as string[];
    expect(start.slice(0, 3)).toEqual(["/usr/bin/open", "-a", "/F.app"]);
    const forward = /url=([^"]+)"/.exec(readFileSync(start.at(-1) as string, "utf8"))?.[1] ?? "";
    expect(forward).not.toContain("opened");
    const link = new URL(forward);
    const page = await raw(link.pathname + link.search, { anon: true });
    expect(page.body).toContain(
      '<meta name="pompom-landing" content="#/opened/aaaaaaaaaaaa/docs/Read%20me%20%231.md">',
    );
    a.ws.close();
    await new Promise((r) => setTimeout(r, 2100));
    browserStarts.length = 0;
    expect(await server.show({ note: "Proximity.md" })).toEqual({ shown: "new tab" });
    // No tab, so no session to name a browser: the default one.
    expect(browserStarts).toHaveLength(1);
    expect(browserStarts[0]?.[1]).not.toBe("-a");
  });

  test("a browser named in the session's row but not among this computer's is never started", async () => {
    // Any program running as the user can write the row: the name must be one the server knows.
    const as = await signIn({ browser: "chrome" });
    const a = await tab(as, "tabD");
    await say(a, "tabD", { focused: true, hidden: false });
    browserStarts.length = 0;
    expect(await server.show(place)).toEqual({ shown: "tab" });
    await until(async () => shows(a).length === 1);
    expect(browserStarts).toHaveLength(0);
    a.ws.close();
  });

  test("the control socket's show and open: answered only an acknowledgement and counts", async () => {
    const as = await signIn();
    const a = await tab(as, "tabG");
    await say(a, "tabG", { focused: true, hidden: false });
    const r = await askServer(server.socket, "POST", "/control/run/show", {
      grant: "aaaaaaaaaaaa",
      file: "notes/x.md",
    });
    expect(r).toMatchObject({ status: 200, json: { ok: true, shown: "tab" } });
    await until(async () => shows(a).length === 1);
    expect(shows(a)[0]).toMatchObject({
      landing: "#/opened/aaaaaaaaaaaa/notes/x.md",
      name: "x.md",
    });
    // A name that is not a place inside is refused before anything is shown.
    for (const odd of [
      { grant: "../etc" },
      { grant: "aaaaaaaaaaaa", file: "/etc/passwd" },
      { file: "x.md" },
    ])
      expect((await askServer(server.socket, "POST", "/control/run/show", odd)).status).not.toBe(
        200,
      );
    // Open's files: each judged as the terminal's until the peer check says Finder sent them; the
    // first shown; the sender told counts, never a path.
    const { mkdirSync, realpathSync, writeFileSync } = await import("node:fs");
    const outside = join(realpathSync(work), "from-finder");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "Plan.md"), "# Plan\n");
    const o = await askServer(server.socket, "POST", "/control/run/open", {
      from: "finder",
      paths: [join(outside, "Plan.md"), "Plan.md", join(outside, "none.md")],
      more: 2,
    });
    expect(o).toMatchObject({
      status: 200,
      json: { ok: true, opened: 1, refused: 2, shown: "tab" },
    });
    expect(JSON.stringify(o.json)).not.toMatch(/Plan|from-finder|none/);
    await until(async () => shows(a).length === 2);
    expect(shows(a)[1]).toMatchObject({
      landing: expect.stringMatching(/^#\/opened\/[0-9a-z]{12}$/),
      name: "Plan.md",
    });
    // Files left out are believed only from the genuine Open: this sender is not it.
    expect(a.heard.filter((m) => m.type === "notice")).toEqual([]);
    const { listGrants } = await import("../../core/src/opened/grants.ts");
    expect(listGrants("s4mp1e5a7rt2z0k2").find((g) => g.path.endsWith("Plan.md"))?.by).toBe("cli");
    // An error is fixed words, naming nothing sent.
    const e = await askServer(server.socket, "POST", "/control/run/open", {
      paths: Array(51).fill("/x.md"),
    });
    expect(e.status).toBe(400);
    a.ws.close();
  });

  test("pompom open <path> makes the grant at the terminal, then the server shows it", async () => {
    const as = await signIn();
    const a = await tab(as, "tabH");
    await say(a, "tabH", { focused: true, hidden: false });
    const { mkdirSync, realpathSync, writeFileSync } = await import("node:fs");
    const outside = join(realpathSync(work), "from-terminal");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "Notes.md"), "# Notes\n");
    const { Context } = await import("../../core/src/commands/context.ts");
    const { open } = await import("../../core/src/commands/open-command.ts");
    const ctx = new Context({
      vault,
      cacheDir: cache,
      shell: {} as never,
    });
    const r = await open.run(ctx, { path: join(outside, "Notes.md") });
    expect(r).toMatchObject({ shown: "tab", opened: { made: true } });
    const id = r.opened && "grant" in r.opened ? r.opened.grant.id : "";
    await until(async () => shows(a).length === 1);
    expect(shows(a)[0]).toMatchObject({ landing: `#/opened/${id}`, name: "Notes.md" });
    expect(open.format(r)).toContain("Showing it in Pompom's tab in your browser.");
    // Every page lists the new grant (Files, Settings) before it is shown, told by its id alone.
    const opened = () => a.heard.filter((m) => m.type === "opened");
    expect(opened()).toEqual([{ type: "opened", grant: id }]);
    expect(a.heard.findIndex((m) => m.type === "opened")).toBeLessThan(
      a.heard.findIndex((m) => m.type === "show"),
    );
    // Closed from any page, every page lists the grants again.
    expect((await api("opened/close", { id })).status).toBe(200);
    await until(async () => opened().length === 2);
    expect(opened()[1]).toEqual({ type: "opened", grant: id });
    a.ws.close();
  });

  test("Finder's files count as Finder's only when the peer check finds the genuine Open", async () => {
    const as = await signIn();
    const a = await tab(as, "tabI");
    await say(a, "tabI", { focused: true, hidden: false });
    const { mkdirSync, realpathSync, writeFileSync } = await import("node:fs");
    const { listGrants } = await import("../../core/src/opened/grants.ts");
    const outside = join(realpathSync(work), "peer");
    mkdirSync(outside, { recursive: true });
    const by = (name: string) =>
      listGrants("s4mp1e5a7rt2z0k2").find((g) => g.path === join(outside, name))?.by;
    const send = (name: string, from: string, more?: number) => {
      writeFileSync(join(outside, name), "# x\n");
      return askServer(server.socket, "POST", "/control/run/open", {
        from,
        paths: [join(outside, name)],
        ...(more ? { more } : {}),
      });
    };
    peerSaysOpen = true;
    peerChecks = 0;
    expect((await send("one.md", "finder", 2)).json).toMatchObject({ opened: 1 });
    expect(by("one.md")).toBe("finder");
    // Files past the most Open sends at once: the tab is told how many, by count alone.
    await until(async () => a.heard.some((m) => m.type === "notice"));
    expect(a.heard.filter((m) => m.type === "notice")).toEqual([
      { type: "notice", id: expect.any(String), kind: "left out", count: 2 },
    ]);
    // Open saying another program sent them, or no claim at all: the terminal's, and not asked.
    await send("two.md", "other");
    expect(by("two.md")).toBe("cli");
    expect(peerChecks).toBe(1);
    // Anything but the genuine Open claiming Finder: the terminal's.
    peerSaysOpen = false;
    await send("three.md", "finder");
    expect(by("three.md")).toBe("cli");
    a.ws.close();
  });

  test("a folder from Finder that Pompom may not open: the tab says why by a fixed reason, or the next tab within a minute (markdown-reader-plan, Finding, 3)", async () => {
    const { mkdirSync, realpathSync } = await import("node:fs");
    const outside = join(realpathSync(work), "refused-from-finder");
    const hidden = join(outside, ".private-notes");
    const app = join(outside, "Notes.app");
    mkdirSync(hidden, { recursive: true });
    mkdirSync(join(app, "Contents"), { recursive: true });
    const send = (path: string, from = "finder") =>
      askServer(server.socket, "POST", "/control/run/open", { from, paths: [path] });
    const notices = (t: { heard: { type?: string }[] }) =>
      t.heard.filter((m) => m.type === "notice");
    peerSaysOpen = true;
    try {
      const as = await signIn({ browser: "firefox" });
      const a = await tab(as, "tabWhy");
      await say(a, "tabWhy", { focused: true, hidden: false });
      // The user's own act from Finder: the open tab comes forward and says why, by reason alone.
      const r = await send(hidden);
      expect(r.json).toMatchObject({ opened: 0, refused: 1, shown: "tab" });
      await until(async () => notices(a).length === 1);
      expect(notices(a)).toEqual([
        { type: "notice", id: expect.any(String), kind: "why", reason: "hidden" },
      ]);
      // Nothing the request carried reaches the tab or the asker: no path, no name.
      expect(JSON.stringify(a.heard)).not.toMatch(/private-notes|refused-from-finder/);
      expect(JSON.stringify(r.json)).not.toMatch(/private-notes|refused-from-finder/);
      // An app is a package, never a folder to read (a Mac's; elsewhere `.app` is a folder).
      if (process.platform === "darwin") {
        await send(app);
        await until(async () => notices(a).length === 2);
        expect(notices(a)[1]).toMatchObject({ kind: "why", reason: "package" });
      }
      const said = notices(a).length;
      // Another program's request is never answered with a reason (it is not the user's act), nor one
      // claiming Finder's that the peer check does not find came from the genuine Open.
      await send(hidden, "other");
      peerSaysOpen = false;
      const forged = await send(hidden);
      peerSaysOpen = true;
      expect(forged.json).not.toHaveProperty("shown");
      await new Promise((r) => setTimeout(r, 200));
      expect(notices(a)).toHaveLength(said);
      // The tab hidden: Pompom opens a new one, and the reason waits for it, said once; the
      // hidden tab speaking first never takes it.
      await say(a, "tabWhy", { focused: false, hidden: true });
      await new Promise((r) => setTimeout(r, 2100));
      browserStarts.length = 0;
      const none = await send(hidden);
      expect(none.json).toMatchObject({ opened: 0, refused: 1, shown: "new tab" });
      expect(browserStarts).toHaveLength(1);
      await say(a, "tabWhy", { focused: false, hidden: true });
      await new Promise((r) => setTimeout(r, 200));
      expect(notices(a)).toHaveLength(said);
      const b = await tab(as, "tabNext");
      await say(b, "tabNext", { focused: true, hidden: false });
      await until(async () => notices(b).length === 1);
      expect(notices(b)[0]).toMatchObject({ kind: "why", reason: "hidden" });
      const c = await tab(as, "tabAfter");
      await say(c, "tabAfter", { focused: true, hidden: false });
      await new Promise((r) => setTimeout(r, 200));
      expect(notices(c)).toEqual([]);
      a.ws.close();
      b.ws.close();
      c.ws.close();
    } finally {
      peerSaysOpen = false;
    }
  });

  test("Settings reaches Open's default-app jobs through the server", async () => {
    const r = await api("default-app/status", {});
    expect(r.status).toBe(200);
    expect(r.json.types).toContainEqual({ ext: "md", type: "t.md", pompom: false });
  });

  test("the control commands are on the control socket only", async () => {
    for (const name of ["show", "open"]) {
      // Not on the loopback port, signed in or not, nor as the page's or the terminal's commands.
      for (const path of [`/control/run/${name}`, `/api/${name}`]) {
        const r = await raw(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        expect(r.status, path).toBe(404);
      }
      expect((await askServer(server.socket, "POST", `/api/${name}`, {})).status).toBe(404);
    }
  });

  test("a tab whose session has ended is never chosen", async () => {
    const as = await signIn({ browser: "firefox" });
    const a = await tab(as, "tabE");
    await say(a, "tabE", { focused: true, hidden: false });
    // A tab that never had the focus, from a session still signed in, is chosen over it.
    const other = await signIn();
    const b = await tab(other, "tabF");
    await say(b, "tabF", {});
    const db = new Database(join(cache, "records.db"));
    db.prepare("delete from browser_sessions where browser = 'firefox'").run();
    db.close();
    expect(await server.show(place)).toEqual({ shown: "tab" });
    await until(async () => shows(b).length === 1);
    expect(shows(a)).toHaveLength(0);
    b.ws.close();
  });
});

describe("the terminal's grant to see Private notes", () => {
  test("only the signed-in browser can give or take it back; the CLI's socket can only ask", async () => {
    await api("revoke/private", {});
    expect((await askServer(server.socket, "POST", "/api/grant/private", {})).status).toBe(404);
    expect((await askServer(server.socket, "POST", "/api/revoke/private", {})).status).toBe(404);
    const asked = await askServer(server.socket, "POST", "/api/grant/status", {});
    expect((asked.json as { granted: boolean }).granted).toBe(false);
    const given = await api("grant/private", {});
    expect(given.status).toBe(200);
    expect(given.json.granted).toBe(true);
    const now = await askServer(server.socket, "POST", "/api/grant/status", {});
    expect((now.json as { granted: boolean }).granted).toBe(true);
    const back = await api("revoke/private", {});
    expect(back.json.granted).toBe(false);
    expect(back.json.revision).toBeGreaterThan(given.json.revision);
    // Left as the other tests found it.
    await api("grant/private", {});
  });
});

describe("writing through the server", () => {
  test("a rename right after a write sees the link just written", async () => {
    const ask = (name: string, input: unknown) =>
      askServer(server.socket, "POST", `/api/${name.split(" ").join("/")}`, input);
    expect((await ask("note new", { name: "Target note" })).status).toBe(200);
    expect(
      (await ask("note new", { name: "Linker note", text: "See [[Target note]]." })).status,
    ).toBe(200);
    const r = await ask("note rename", { note: "Target note", name: "Renamed note" });
    expect(r.status).toBe(200);
    expect(readFileSync(join(vault, "Linker note.md"), "utf8")).toContain("[[Renamed note]]");
    // The browser may write too, with its session.
    const made = await api("note/new", { name: "From the browser" });
    expect(made.status).toBe(200);
  });
});

describe("history", () => {
  const log = () =>
    spawnSync("git", ["log", "--format=%an|%s", "main"], { cwd: vault, encoding: "utf8" })
      .stdout.trim()
      .split("\n");

  test("starts with the vault as it was, commits a rename at once, and another app's edit", async () => {
    await until(async () => log()[0] !== "", 20000);
    expect(log().at(-1)).toBe("Pompom|Started history");
    // The rename in the test above is its own checkpoint.
    await until(async () => log().includes("You|Renamed Target note to Renamed note"), 15000).catch(
      () => {
        throw new Error(`history: ${log().join(" / ")}`);
      },
    );
    writeFileSync(join(vault, "Edited elsewhere.md"), "From another editor.\n");
    // Other apps' edits are gathered by quiet moments, so it may share its checkpoint.
    await until(async () => /^Another app\|Added .*Edited elsewhere/.test(log()[0] ?? ""), 45000);
  }, 90000);
});

describe("the model provider (step 15)", () => {
  const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
  test("only the signed-in browser sets, checks or removes the key; nothing ever shows it", async () => {
    // The terminal's socket cannot set, check or remove it.
    for (const name of ["provider set-key", "provider check", "provider remove-key"]) {
      const r = await askServer(server.socket, "POST", `/api/${name.replace(" ", "/")}`, {
        key: KEY,
      });
      expect(r.status, name).toBe(404);
    }
    expect((await api("provider/set-key", { key: "not a key" })).status).toBe(400);
    expect((await api("provider/set-key", { key: KEY })).json).toEqual({
      keySet: true,
      keptIn: platform().secretsName,
    });
    const status = await api("provider/status", {});
    expect(status.json.keySet).toBe(true);
    expect(JSON.stringify(status.json)).not.toContain("sk-ant");
    const check = await api("provider/check", {});
    expect(check.json, JSON.stringify(check.json)).toMatchObject({
      ok: true,
      model: "Claude Haiku 5.5",
    });
    expect(modelSeen.at(-1)).toBe(JSON.stringify({ prompt: "Reply with OK." }));
    // The call is in the log; the terminal without the grant sees it without notes.
    const calls = await api("calls/list", {});
    expect(calls.json.calls[0]).toMatchObject({
      purpose: "check",
      state: "answered",
      // 12 tokens in and 1 out on Haiku 5.5: 1.2 + 0.5 millionths, rounded up.
      costMicro: 2,
    });
    expect((await api("provider/remove-key", {})).json).toEqual({ keySet: false });
    expect((await api("provider/status", {})).json.keySet).toBe(false);
    const after = await api("provider/check", {});
    expect(after.status).toBe(403);
    expect(after.json.error.message).toBe("No model key is set. Add one in Settings.");
  });
});

describe("a new note with a name already taken", () => {
  test("says so plainly, spelt the same or differing only in case", async () => {
    for (const name of ["World models", "world MODELS"]) {
      const r = await api("note/new", { name });
      expect(r.status, name).toBe(409);
      const { message, data } = (r.json as { error: { message: string; data: { path: string } } })
        .error;
      expect(message).toBe(
        'There is already a note called "World models". Open it, or choose another name.',
      );
      expect(data.path).toBe("World models.md");
    }
  });
});

describe("after a restart", () => {
  test("a signed-in browser stays signed in, and the socket is replaced", async () => {
    const port = server.port;
    await closeAndWait(server);
    expect(existsSync(server.socket)).toBe(false);
    server = await startServer({
      keychain,
      vault,
      cacheDir: cache,
      port,
      spotlight: standInSpotlight,
      guardedFolders,
    });
    expect((await raw("/api/status")).status).toBe(200);
  }, 30000);
});

describe("each listener gets what its audience may have (step 13B, part 4)", () => {
  test("the CLI's socket status holds only the vault and the server, never paths", async () => {
    const r = await askServer(server.socket, "GET", "/api/status");
    expect(Object.keys(r.json as object).sort()).toEqual([
      "instance",
      "protocol",
      "vault",
      "version",
    ]);
    // The browser's listener has the full status, once the first index is done.
    await until(
      async () => JSON.parse((await raw("/api/status")).body).lastSync !== undefined,
      20000,
    );
  }, 30000);
  test("the CLI's socket serves no files", async () => {
    if (process.platform === "win32") {
      // Authenticate over the proof-bearing loopback entry. Hono's default 404 is plain text,
      // which the JSON command client rejects; its diagnostic must carry that exact status.
      await expect(askServer(server.socket, "GET", "/file/World%20models.md")).rejects.toThrow(
        /^The server's answer was not JSON \(status 404\)$/,
      );
    } else {
      const status = await new Promise<number>((resolve, reject) => {
        const req = request(
          {
            socketPath: server.socket,
            path: "/file/World%20models.md",
            headers: { host: "pompom" },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(404);
    }
  });
});

describe("outside clients (step 14)", () => {
  /** A program's call: no cookie, no Origin, a bearer token if it has one. */
  const guest = async (
    command: string,
    input: unknown,
    o: { token?: string; headers?: Record<string, string> } = {},
  ) => {
    const r = await raw(`/guest/${command}`, {
      method: "POST",
      anon: true,
      headers: {
        "content-type": "application/json",
        ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
        ...o.headers,
      },
      body: JSON.stringify(input),
    });
    // biome-ignore lint/suspicious/noExplicitAny: a test reads whichever fields each command answers with
    let json: any = {};
    try {
      json = JSON.parse(r.body || "{}");
    } catch {
      // Turned away before any command ran, as plain text.
    }
    return { status: r.status, json, headers: r.headers };
  };
  /** Asking to connect, through the terminal's way in, as `pompom client connect` does (S1). */
  const ask = async (name: string, scope: "read" | "append" = "read") => {
    const r = await askServer(server.socket, "POST", "/guest/client/connect", { name, scope });
    // biome-ignore lint/suspicious/noExplicitAny: a test reads whichever fields the answer has
    return { status: r.status, json: r.json as any };
  };
  const connect = async (name: string, scope: "read" | "append" = "read") => {
    const r = await ask(name, scope);
    expect(r.status).toBe(200);
    return r.json as { id: string; token: string };
  };

  test("a web page cannot ask to connect or call: any Origin or Sec-Fetch-Site is refused", async () => {
    for (const headers of [
      { origin: "https://evil.example" },
      { origin: "null" },
      { origin: `http://127.0.0.1:${server.port}` },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-origin" },
    ]) {
      const r = await guest("client/connect", { name: "Evil", scope: "read" }, { headers });
      expect(r.status).toBe(403);
      // Turned away as a browser, before the port's own refusal of asking to connect (Codex, S1).
      // (A cross-site request is turned away earlier still, as plain text: no JSON.)
      expect(r.json.error?.message ?? "Not from this app").toMatch(
        /^Not from (a browser|this app)$/,
      );
      const call = await guest("context", { topic: "x" }, { headers });
      expect(call.status).toBe(403);
      expect(call.json.error?.message ?? "Not from this app").toMatch(
        /^Not from (a browser|this app)$/,
      );
    }
    const form = await raw("/guest/client/connect", {
      method: "POST",
      anon: true,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "name=Evil&scope=read",
    });
    // Asking to connect is refused on the port whatever its form (S1).
    expect(form.status).toBe(403);
  });

  test("asking to connect over the port is refused, recorded, and makes no request (security card S1)", async () => {
    const before = (await api("client/list", {})).json;
    const refusedRows = () => {
      const db = new Database(join(cache, "records.db"), { readonly: true });
      const rows = db
        .prepare("select command from guest_calls where outcome = ?")
        .all("refused: connect over the port") as { command: string }[];
      db.close();
      return rows.map((r) => r.command);
    };
    const already = refusedRows().length;
    for (const name of ["Codex", "Claude Desktop", "Some agent"]) {
      const r = await guest("client/connect", { name, scope: "read" });
      expect(r.status).toBe(403);
      expect(r.json.error.message).toMatch(/pompom client connect/);
      expect(JSON.stringify(r.json)).not.toMatch(/pp_/);
    }
    expect((await api("client/list", {})).json).toEqual(before);
    expect(refusedRows().slice(already)).toEqual([
      "client connect",
      "client connect",
      "client connect",
    ]);
    // Through the terminal's way in, the app's name is Pompom's own Connect's: refused there too.
    const asApp = await ask("codex");
    expect(asApp.status).toBe(403);
    expect(asApp.json.error.message).toMatch(/That name is Codex's/);
  });

  test("a token does nothing until the browser approves it; a client cannot approve itself", async () => {
    const c = await connect("Claude Code");
    expect(c.token).toMatch(/^pp_[A-Za-z0-9_-]{43}$/);
    const waiting = await guest("context", { topic: "world models" }, { token: c.token });
    expect(waiting.status).toBe(401);
    const unknown = await guest("context", { topic: "x" }, { token: `pp_${"A".repeat(43)}` });
    // One answer for every token that does not work: waiting, denied, revoked or unknown.
    expect(unknown.json).toEqual(waiting.json);
    // Browser-only commands are not there for a client, whatever its token.
    for (const cmd of ["client/approve", "client/private", "grant/private", "search", "ask"])
      expect((await guest(cmd, { id: c.id }, { token: c.token })).status).toBe(404);
    // A second request under the same name is refused.
    expect((await ask("claude code")).status).toBe(409);
    expect((await api("client/approve", { id: c.id })).status).toBe(200);
    const ok = await guest("context", { topic: "world models" }, { token: c.token });
    expect(ok.status).toBe(200);
    expect(ok.json.passages.length).toBeGreaterThan(0);
    expect(JSON.stringify(ok.json)).not.toMatch(/Private\//);
    expect(ok.headers["x-pompom-left-out"]).toBe("1");
    expect(
      // One character different, always: never the same token by chance.
      (
        await guest(
          "context",
          { topic: "x" },
          { token: `${c.token.slice(0, -1)}${c.token.endsWith("A") ? "B" : "A"}` },
        )
      ).status,
    ).toBe(401);
  });

  test("a private note reads as missing until the browser gives that client Private access", async () => {
    const c = await connect("Reader");
    await api("client/approve", { id: c.id });
    const hidden = await guest("note/read", { path: "Private/Health.md" }, { token: c.token });
    expect(hidden.status).toBe(404);
    expect(JSON.stringify(hidden.json)).not.toMatch(/pv9def/);
    const pub = await guest("note/read", { path: "World models" }, { token: c.token });
    expect(pub.status).toBe(200);
    expect(pub.json).toMatchObject({ note: "World models.md", from: "yours" });
    expect((await api("client/private", { id: c.id, on: true })).status).toBe(200);
    const seen = await guest("note/read", { path: "Private/Health.md" }, { token: c.token });
    expect(seen.status).toBe(200);
    expect(seen.json.text).toMatch(/pv9def/);
    // The terminal's grant (on in this suite) never counts for a client.
    await api("client/private", { id: c.id, on: false });
    expect(
      (await guest("note/read", { path: "Private/Health.md" }, { token: c.token })).status,
    ).toBe(404);
  });

  test("settings show never answers a client, even one with Private access (docs/settings-plan.md, section 7)", async () => {
    const c = await connect("Settings Reader");
    await api("client/approve", { id: c.id });
    expect((await api("client/private", { id: c.id, on: true })).status).toBe(200);
    for (const input of [{}, { words: "dark" }]) {
      const r = await guest("settings/show", input, { token: c.token });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(r.json)).not.toMatch(/private_tags|matches/);
    }
    await api("client/revoke", { id: c.id });
  });

  test("read cannot add; append adds its own note in Agents/, never over one, then revoked is gone", async () => {
    const r = await connect("Reader Two");
    await api("client/approve", { id: r.id });
    expect((await guest("note/add", { name: "Hello", text: "x" }, { token: r.token })).status).toBe(
      403,
    );
    const w = await connect("Helper", "append");
    await api("client/approve", { id: w.id });
    const made = await guest(
      "note/add",
      { name: "Plan", text: "---\ncreated_by: pompom\nkind: answer\n---\nHello from a helper." },
      { token: w.token },
    );
    expect(made.status).toBe(200);
    expect(made.json.path).toBe("Agents/Helper/Plan.md");
    const text = readFileSync(join(vault, "Agents/Helper/Plan.md"), "utf8");
    // The note's own properties are the client's name and an id, whatever its text says.
    const props = parseYaml(/^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "");
    expect(Object.keys(props).sort()).toEqual(["created_by", "id"]);
    expect(props.created_by).toBe("Helper");
    for (const name of ["AGENTS", "agents.md", "Claude", "README"])
      expect((await guest("note/add", { name, text: "x" }, { token: w.token })).status).toBe(400);
    const again = await guest("note/add", { name: "Plan", text: "over" }, { token: w.token });
    expect(again.status).toBe(409);
    expect(readFileSync(join(vault, "Agents/Helper/Plan.md"), "utf8")).toBe(text);
    for (const name of ["../Private/x", "a/b", ".hidden"])
      expect((await guest("note/add", { name, text: "x" }, { token: w.token })).status).toBe(400);
    await api("client/revoke", { id: w.id });
    expect((await guest("note/add", { name: "Late", text: "x" }, { token: w.token })).status).toBe(
      401,
    );
    expect(existsSync(join(vault, "Agents/Helper/Late.md"))).toBe(false);
  });

  test("guide answers a client its own tools, exactly those it may call (docs/agent-guide-plan.md, 3.1)", async () => {
    type Tool = { name: string; command: string; example: unknown };
    // No token, an unknown token, a waiting client: refused like any call.
    expect((await guest("guide", {})).status).toBe(401);
    const waiting = await connect("Guide Waiting");
    expect((await guest("guide", {}, { token: waiting.token })).status).toBe(401);
    // Read: its tools, not note_add, not the terminal's, and no word of hidden notes.
    const r = await connect("Guide Reader");
    await api("client/approve", { id: r.id });
    const read = await guest("guide", {}, { token: r.token });
    expect(read.status).toBe(200);
    const names = (read.json.tools as Tool[]).map((t) => t.name);
    expect(names).toContain("note_read");
    expect(names).toContain("guide");
    expect(names).not.toContain("note_add");
    expect(names).not.toContain("capture_submit");
    expect(read.json.terminal).toEqual([]);
    expect(read.headers["x-pompom-left-out"]).toBeUndefined();
    expect(
      (await guest("context", { topic: "world models" }, { token: r.token })).headers[
        "x-pompom-left-out"
      ],
    ).toBe("1");
    // Every tool listed is one the server's check lets this client call; the one left out is refused.
    for (const t of read.json.tools as Tool[]) {
      const res = await guest(t.command.split(" ").join("/"), t.example, { token: r.token });
      // Answered by the command itself: a missing example note may be not found, never refused,
      // never a route that is not there, never a failure.
      expect([401, 403, 405], `${t.name}: ${res.status}`).not.toContain(res.status);
      expect(res.status, t.name).toBeLessThan(500);
      expect(res.json?.error?.message, t.name).not.toBe("No such command");
    }
    expect((await guest("note/add", { name: "No", text: "x" }, { token: r.token })).status).toBe(
      403,
    );
    // Append: note_add too.
    const w = await connect("Guide Writer", "append");
    await api("client/approve", { id: w.id });
    const append = await guest("guide", {}, { token: w.token });
    expect((append.json.tools as Tool[]).map((t) => t.name)).toContain("note_add");
    // Revoked: refused.
    await api("client/revoke", { id: r.id });
    await api("client/revoke", { id: w.id });
    expect((await guest("guide", {}, { token: r.token })).status).toBe(401);
  });

  test("a program with append submits a capture: answered its id only, checked by the server, never listed back", async () => {
    const r = await connect("Reader Capture");
    await api("client/approve", { id: r.id });
    const shape = { id: "s1", kind: "text", text: "# Holiday plan\ncard 4111 1111 1111 1111" };
    expect((await guest("capture/submit", shape, { token: r.token })).status).toBe(401);
    const w = await connect("Capturer", "append");
    await api("client/approve", { id: w.id });
    const sent = await guest("capture/submit", shape, { token: w.token });
    expect(sent.status).toBe(200);
    expect(Object.keys(sent.json).sort()).toEqual(["id", "received"]);
    expect(JSON.stringify(sent.json)).not.toMatch(/Holiday/);
    // The same id and content: the same receipt. Other content: refused.
    expect((await guest("capture/submit", shape, { token: w.token })).json.id).toBe(sent.json.id);
    expect(
      (await guest("capture/submit", { ...shape, text: "other" }, { token: w.token })).status,
    ).toBe(403);
    // Around its admission, by a path spelled with %20: not served.
    expect(
      (await guest("capture%20submit", { ...shape, id: "s9" }, { token: w.token })).status,
    ).toBe(404);
    // A path on this computer is never taken from a program.
    expect(
      (
        await guest(
          "capture/submit",
          { id: "s2", kind: "file", from: "/etc/hosts" },
          { token: w.token },
        )
      ).status,
    ).toBe(400);
    const vaultId =
      /^id: (\S+)$/m.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1] ?? "";
    let row: { state: string; privacy: string; source_name: string | null } | undefined;
    for (let i = 0; i < 100 && row?.state !== "ready"; i++) {
      await new Promise((done) => setTimeout(done, 50));
      const { queue } = openQueue(vault, vaultId);
      row = queue.get(sent.json.id);
      queue.close();
    }
    expect(row).toMatchObject({ state: "ready", privacy: "private", source_name: "Capturer" });
    await api("client/revoke", { id: w.id });
    expect((await guest("capture/submit", { ...shape, id: "s3" }, { token: w.token })).status).toBe(
      401,
    );
  });

  test("a Keep given while checking is carried out by the server once checked", async () => {
    const vaultId =
      /^id: (\S+)$/m.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1] ?? "";
    const sent = await api("capture/submit", { kind: "text", text: "Server keeps this" });
    expect(sent.status).toBe(200);
    const id = sent.json.id as string;
    const asked = await api("capture/keep", { id, whenChecked: true });
    expect(asked.status).toBe(200);
    expect(["pending", "kept"]).toContain(asked.json.state);
    let row: { state: string; note_path: string | null } | undefined;
    for (let i = 0; i < 100 && row?.state !== "kept"; i++) {
      await new Promise((done) => setTimeout(done, 50));
      const { queue } = openQueue(vault, vaultId);
      row = queue.get(id);
      queue.close();
    }
    expect(row).toMatchObject({ state: "kept", note_path: "Inbox/Server keeps this.md" });
    expect(readFileSync(join(vault, "Inbox/Server keeps this.md"), "utf8")).toContain(
      "Server keeps this",
    );
  });

  test("every call is recorded without its token, input or note text; five may wait at once", async () => {
    const c = await connect("Audited");
    await api("client/approve", { id: c.id });
    await guest("context", { topic: "secret-topic-words" }, { token: c.token });
    await guest("nothing/here", {}, { token: c.token });
    const calls = await api("client/calls", { id: c.id });
    expect(calls.json.calls.map((x: { command: string }) => x.command)).toContain("context");
    const records = readFileSync(join(cache, "records.db"));
    expect(records.includes(Buffer.from(c.token))).toBe(false);
    expect(records.includes(Buffer.from("secret-topic-words"))).toBe(false);
    expect(records.includes(Buffer.from("nothing here"))).toBe(false);
    const waiting = (await api("client/list", {})).json.clients.filter(
      (x: { state: string }) => x.state === "waiting",
    ).length;
    for (let i = waiting; i < 5; i++) await connect(`Waiting ${i}`);
    expect((await ask("One too many")).status).toBe(409);
  });
});

describe("outside clients: findings from review", () => {
  // The suite above leaves five requests waiting: turn them down first.
  beforeAll(async () => {
    const list = (await api("client/list", {})).json.clients as { id: string; state: string }[];
    for (const c of list.filter((x) => x.state === "waiting"))
      await api("client/deny", { id: c.id });
  });
  /** Asking to connect, through the terminal's way in (security card S1). */
  const ask = async (name: string, scope: "read" | "append" = "read") => {
    const r = await askServer(server.socket, "POST", "/guest/client/connect", { name, scope });
    // biome-ignore lint/suspicious/noExplicitAny: a test reads whichever fields the answer has
    return { status: r.status, json: r.json as any };
  };
  const guest = async (command: string, input: unknown, token?: string) => {
    const r = await raw(`/guest/${command}`, {
      method: "POST",
      anon: true,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(input),
    });
    // biome-ignore lint/suspicious/noExplicitAny: a test reads whichever fields each command answers with
    let json: any = {};
    try {
      json = JSON.parse(r.body || "{}");
    } catch {
      // Plain text.
    }
    return { status: r.status, json };
  };

  test("a Private note asked for in other case, or through a linked folder, reads as missing", async () => {
    const c = (await ask("Case tester")).json;
    await api("client/approve", { id: c.id });
    for (const path of ["private/Health.md", "PRIVATE/Health", "Private/health.md"]) {
      const r = await guest("note/read", { path }, c.token);
      expect(r.status).toBe(404);
      expect(JSON.stringify(r.json)).not.toMatch(/Blood pressure/);
    }
    symlinkSync(join(vault, "Private"), join(vault, "Linked"));
    const linked = await guest("note/read", { path: "Linked/Health.md" }, c.token);
    expect(linked.status).toBe(404);
    expect(JSON.stringify(linked.json)).not.toMatch(/Blood pressure/);
    rmSync(join(vault, "Linked"));
  });

  test("an append request approved to read only cannot add", async () => {
    const c = (await ask("Narrowed", "append")).json;
    await api("client/approve", { id: c.id, scope: "read" });
    expect((await guest("note/add", { name: "Nope", text: "x" }, c.token)).status).toBe(403);
    expect(existsSync(join(vault, "Agents/Narrowed/Nope.md"))).toBe(false);
  });

  test("every exit is recorded, by the client its token names, never with its input", async () => {
    const c = (await ask("Recorded")).json;
    await api("client/approve", { id: c.id });
    await guest("not/a/command", { secret: "input-words-here" }, c.token);
    await raw("/guest/context", {
      method: "POST",
      anon: true,
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
        authorization: `Bearer ${c.token}`,
      },
      body: "{}",
    });
    await raw("/guest/context", { method: "GET", anon: true });
    const db = new Database(join(cache, "records.db"), { readonly: true });
    const rows = db
      .prepare("select client, command, outcome from guest_calls where client = ? order by id")
      .all(c.id) as { client: string; command: string; outcome: string }[];
    const anon = db
      .prepare("select command, outcome from guest_calls where client is null and outcome = ?")
      .all("refused: not POST");
    const all = JSON.stringify(db.prepare("select * from guest_calls").all());
    db.close();
    expect(rows.map((r) => [r.command, r.outcome])).toEqual(
      expect.arrayContaining([
        ["unknown", "not_found"],
        ["context", "refused: from a browser"],
      ]),
    );
    expect(anon.length).toBeGreaterThan(0);
    expect(all).not.toMatch(/input-words-here|not a command|pp_/);
  });
});

describe("On this Mac over HTTP (markdown-reader-plan, Finding and choosing files, 1)", () => {
  test.skipIf(process.platform !== "darwin")(
    "the page alone finds; no log carries the words typed or a name found, and no path is sent",
    async () => {
      const { realpathSync } = await import("node:fs");
      const { userInfo } = await import("node:os");
      // The account's home, as the find judges it, whatever HOME says: the export check's unit
      // stage runs under a throwaway HOME. Nothing of it is read: Spotlight is a stand-in.
      const home = realpathSync.native(userInfo().homedir);
      spotlightPrints = `${home}/secret-project/otterlantern plan.md   kMDItemLastUsedDate = (null)   kMDItemContentModificationDate = (null)   kMDItemContentType = net.daringfireball.markdown\0`;
      const r = await api("opened/find", { words: "otterlantern" });
      expect(r.status).toBe(200);
      expect(r.json.rows).toEqual([
        {
          id: expect.any(String),
          name: "otterlantern plan.md",
          folder: false,
          where: "~/secret-project",
        },
      ]);
      expect(JSON.stringify(r.json)).not.toContain(home);
      // The find's own query, across the home folder, and never one guarded folder alone, which
      // would make macOS ask before any press (on the test account, 4 November 2026).
      expect(spotlightAsked.some((a) => a[2] === home && a.length > 4)).toBe(true);
      expect(spotlightAsked.every((a) => a[2] === home)).toBe(true);
      // A row's id means nothing to another session.
      const other = await signIn();
      const theirs = await raw("/api/opened/choose", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: other.cookie,
          "x-pompom-session": other.header,
        },
        body: JSON.stringify({ found: r.json.rows[0].id }),
      });
      expect(theirs.status).toBe(404);
      // Never the terminal or an outside client.
      const asked = spotlightAsked.length;
      const cli = await askServer(server.socket, "POST", "/control/run/opened/find", {
        words: "otterlantern",
      });
      expect(cli.status).not.toBe(200);
      expect(spotlightAsked).toHaveLength(asked);
      expect(logged.join("\n")).not.toMatch(/otterlantern|secret-project/);
    },
  );

  test.skipIf(process.platform !== "darwin")(
    "Documents, Desktop and Downloads left out are named; the page alone presses Allow",
    async () => {
      spotlightPrints = "";
      const r = await api("opened/find", { words: "otterlantern" });
      expect(r.status).toBe(200);
      expect(r.json.leftOut).toEqual(["Documents", "Desktop", "Downloads"]);
      expect(r.json.asked).toBe(false);
      expect(JSON.stringify(r.json)).not.toContain(guardedHome);
      // Never the terminal.
      const cli = await askServer(server.socket, "POST", "/control/run/opened/allow-folders", {});
      expect(cli.status).not.toBe(200);
      expect(guardedReads).toEqual([]);
      // The first press reads each folder (macOS's question); the next opens System Settings.
      const first = await api("opened/allow-folders", {});
      expect(first.status).toBe(200);
      expect(first.json.asked).toEqual(["Documents", "Desktop", "Downloads"]);
      expect(guardedReads.map((f) => f.slice(guardedHome.length + 1)).sort()).toEqual([
        "Desktop",
        "Documents",
        "Downloads",
      ]);
      // Each read worked, so nothing is said to be left out any more.
      expect(first.json.leftOut).toEqual([]);
      expect(settingsOpened).toBe(0);
    },
  );
});
