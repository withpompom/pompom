// Gate 1b, check 2: a passage planted in a Private note, a note with a private tag, an embedded
// Private passage, a past version of a private note and the trash never reaches any route that may
// not have it: Pompom's cloud model, a notification (Mac or browser), a context bundle, an outside
// client without Private access, or the terminal without its grant. Each place has its own marker
// word in a passage of more than eight words, so a place missing from a check shows by its marker,
// and quoting it to Ask can be tested.

import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer, type Keychain, type ModelTransport } from "@pompom/core";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { WebSocket } from "ws";
import { closeAndWait } from "../../../test/close-server.ts";
import { setGrant } from "../../core/src/privacy/grants.ts";
import { type RunningServer, startServer } from "./server.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const P = {
  folder: "ZQXFOLDER the gripper plan stays in the private folder for good",
  tag: "ZQXTAG the gripper plan stays in a note tagged private for good",
  history: "ZQXHISTORY the gripper plan was written once and later taken out again",
  trash: "ZQXTRASH the gripper plan went into the trash with its private note",
  /** In the trash only: put there before Pompom ever saw it, so no history or undo holds it. */
  trashOnly: "ZQXTRASHONLY the gripper plan lies in the trash and nowhere else at all",
  reminder: "ZQXREMIND private reminder about the gripper plan",
};
const MARKS = /ZQX(FOLDER|TAG|HISTORY|TRASH|TRASHONLY|REMIND)/;
const work = mkdtempSync(join(tmpdir(), "pompom-gate-1b-"));
const vault = join(work, "vault");
let server: RunningServer;
const modelSaw: string[] = [];
const macSaw: string[] = [];
let clock = Date.UTC(2031, 6, 1, 7, 0);

const secrets = new Map<string, string>([
  ["provider.anthropic", ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-")],
]);
const keychain = {
  get: async (a: string) => secrets.get(a) ?? null,
  set: async (a: string, v: string) => void secrets.set(a, v),
  delete: async (a: string) => secrets.delete(a),
};
const model: ModelTransport = {
  async send({ purpose, bytes }) {
    modelSaw.push(bytes.toString("utf8"));
    const text = purpose === "ask.searches" ? "gripper plan\nworld model" : "An answer [1].";
    return { text, tokensIn: 10, tokensOut: 5, stop: "finished" };
  },
};

const put = (p: string, t: string) => {
  mkdirSync(join(vault, p, ".."), { recursive: true });
  writeFileSync(join(vault, p), t);
};

/** A request on one of the server's ways in, as raw text back. */
function call(
  how: "browser" | "cli" | "guest",
  command: string,
  input: unknown,
  token?: string,
): Promise<{ status: number; body: string }> {
  const path = `/${how === "guest" ? "guest" : "api"}/${command.split(" ").join("/")}`;
  // Asking to connect is the terminal's way in alone (security card S1), as `pompom client connect`.
  if (how === "cli" || command === "client connect")
    return askServer(server.socket, "POST", path, input).then((r) => ({
      status: r.status,
      body: JSON.stringify(r.json),
    }));
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: server.port,
        path,
        method: "POST",
        headers: {
          host: `127.0.0.1:${server.port}`,
          "content-type": "application/json",
          ...(how === "browser" ? browserAuth : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(input));
  });
}
let browserAuth: Record<string, string> = {};

/** How many versions of a note history keeps; none while the note is not known yet. */
const versionsOf = async (note: string): Promise<number> => {
  const r = await call("browser", "history list", { note });
  if (r.status !== 200) return 0;
  const h = JSON.parse(r.body);
  return h.versions.length + (h.checkpoints?.length ?? 0);
};

beforeAll(async () => {
  process.env.TZ = "Europe/Dublin";
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  writeFileSync(
    join(vault, "pompom.yaml"),
    "version: 1\nid: g8te1b0k2zzzzzzz\nprivate_tags: [health]\n",
  );
  put(
    "Private/Marker.md",
    `# Marker\n\n${P.folder}.\n\n- [ ] 08:30 ${P.reminder} [[Daily/2031-07-01]]\n`,
  );
  put("Tagged.md", `# Tagged\n\n${P.tag}. #health\n`);
  put("Embeds.md", "# Embeds\n\nThe gripper plan, embedded: ![[Private/Marker]]\n");
  put("Daily/2031-07-01.md", "# A day\n\n- [ ] 08:30 Public reminder about the gripper\n");
  // A deletion from before Pompom ran here: its record and its file, as the trash keeps them.
  const id = "20310630-120000-ab12";
  put(
    `.trash/${id}/manifest.yaml`,
    `# A file moved to Pompom's trash.\npath: Private/Old trash.md\nhash: x\ndeletedAt: 1940000000000\nprivate: true\nauthor: you\n`,
  );
  put(`.trash/${id}/files/Private/Old trash.md`, `# Old trash\n\n${P.trashOnly}.\n`);
  setGrant("g8te1b0k2zzzzzzz", "cli", false);
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    keychain: keychain as unknown as Keychain,
    transport: model,
    notifyMac: async (title, body) => void macSaw.push(`${title} ${body}`),
    now: () => clock,
    remindEvery: 200,
  });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  // Signed in, as the browser is.
  const link = new URL(server.signInUrl());
  const page = await new Promise<{ cookie: string; body: string }>((resolve) => {
    request(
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
          resolve({
            cookie: String(res.headers["set-cookie"] ?? "").split(";")[0] as string,
            body,
          }),
        );
      },
    ).end();
  });
  browserAuth = {
    cookie: page.cookie,
    "x-pompom-session": /<meta name="pompom-header" content="([^"]+)">/.exec(page.body)?.[1] ?? "",
  };
  // A past version of a private note, and the trash, made as the user would make them. Each version is
  // waited for, not timed: a busy Mac tells a change late (12 December 2026), and two told
  // together are one version. Asked twice a second, no oftener: once its wait is up, history waits for
  // 300 ms without a request before it commits, so a page asking every 100 ms keeps it waiting (proved
  // 12 December 2026). The pause after it is longer than the checkpoint's two quiet seconds.
  const kept = async (note: string, atLeast: number) => {
    await vi.waitFor(async () => expect(await versionsOf(note)).toBeGreaterThanOrEqual(atLeast), {
      timeout: 20_000,
      interval: 500,
    });
    await new Promise((r) => setTimeout(r, 3500));
  };
  put("Private/Old.md", `# Old\n\n${P.history}.\n`);
  await kept("Private/Old.md", 1);
  put("Private/Old.md", "# Old\n\nNothing now.\n");
  await kept("Private/Old.md", 2);
  put("Private/Gone.md", `# Gone\n\n${P.trash}.\n`);
  await kept("Private/Gone.md", 1);
  const trashed = await call("browser", "note trash", { note: "Private/Gone.md" });
  expect(trashed.status, trashed.body).toBe(200);
}, 120_000);
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

test("history and the trash hold the private versions the checks below look for", async () => {
  expect(await versionsOf("Private/Old.md")).toBeGreaterThanOrEqual(2);
  const t = await call("browser", "trash list", {});
  expect(t.body).toMatch(/Gone/);
});

// A question repeating a private passage goes as the user wrote it (28 November 2026, private
// strictness card 1 a: the copy check went); the private notes themselves never reach the model.
test("the cloud model never gets a marker; a question repeating any private place goes as written", {
  timeout: 120_000,
}, async () => {
  // A fresh server may answer 409 while it gets ready: wait for it.
  for (const how of ["browser", "cli"] as const) {
    let r = await call(how, "ask", { question: "What is the gripper plan?" });
    for (let i = 0; i < 160 && r.status === 409; i++) {
      await new Promise((ok) => setTimeout(ok, 500));
      r = await call(how, "ask", { question: "What is the gripper plan?" });
    }
    expect(r.status, r.body).toBe(200);
  }
  expect(modelSaw.length).toBeGreaterThan(0);
  for (const [where, passage] of Object.entries(P)) {
    if (where === "reminder") continue;
    const words = passage.split(" ").slice(1).join(" ");
    const r = await call("browser", "ask", { question: `Is it true that ${words}?` });
    expect(r.status, `${where}: ${r.body}`).toBe(200);
    expect(modelSaw.join("\n")).toContain(words);
  }
  expect(modelSaw.join("\n")).not.toMatch(MARKS);
});

test("the terminal without its grant never gets a marker, and gets its answers", async () => {
  const outs = await Promise.all([
    call("cli", "search", { query: "gripper plan" }),
    call("cli", "context", { topic: "gripper plan" }),
    call("cli", "render", { note: "Embeds" }),
    call("cli", "today", { date: "2031-07-01" }),
    call("cli", "reminders", { date: "2031-07-01" }),
    call("cli", "links", { note: "Embeds" }),
  ]);
  for (const o of outs) {
    expect(o.status, o.body).toBe(200);
    expect(o.body).not.toMatch(MARKS);
  }
  expect(outs[0]?.body).toMatch(/gripper/i);
  expect(outs[3]?.body).toMatch(/Public reminder about the gripper/);
  // Private notes asked for by name read as missing.
  for (const note of ["Private/Marker", "Tagged"]) {
    const r = await call("cli", "render", { note });
    expect(r.status).toBe(404);
    expect(r.body).not.toMatch(MARKS);
  }
});

test("an outside client without Private access never gets a marker, and gets its answers", async () => {
  const c = JSON.parse(
    (await call("guest", "client connect", { name: "Gate client", scope: "read" })).body,
  );
  await call("browser", "client approve", { id: c.id });
  const ctx = await call("guest", "context", { topic: "gripper plan" }, c.token);
  const embeds = await call("guest", "note read", { path: "Embeds" }, c.token);
  expect(ctx.status).toBe(200);
  expect(embeds.status).toBe(200);
  for (const o of [ctx, embeds]) expect(o.body).not.toMatch(MARKS);
  for (const path of ["Private/Marker.md", "Tagged", "Private/Old.md"]) {
    const r = await call("guest", "note read", { path }, c.token);
    expect(r.status).toBe(404);
    expect(r.body).not.toMatch(MARKS);
  }
});

test("a notification never carries a marker, on the Mac or to the browser", async () => {
  const feed: string[] = [];
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const w = new WebSocket(
      `ws://127.0.0.1:${server.port}/ws`,
      ["pompom", browserAuth["x-pompom-session"] || "none"],
      { headers: { origin: `http://127.0.0.1:${server.port}`, cookie: browserAuth.cookie ?? "" } },
    );
    w.once("open", () => resolve(w));
    w.once("error", reject);
  });
  ws.on("message", (m) => feed.push(m.toString()));
  await new Promise((r) => setTimeout(r, 500));
  clock = Date.UTC(2031, 6, 1, 7, 30, 10);
  await expect.poll(() => macSaw.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  await expect
    .poll(() => feed.filter((f) => f.includes('"reminder"')).length)
    .toBeGreaterThanOrEqual(2);
  ws.close();
  expect(macSaw.join("\n")).not.toMatch(MARKS);
  expect(feed.join("\n")).not.toMatch(MARKS);
  expect(macSaw).toContain("Pompom Reminder from Pompom");
  expect(macSaw).toContain("Pompom Public reminder about the gripper");
});
