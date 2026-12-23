// A save waits only for its own note (docs/save-wait-plan.md): the page's write is answered after
// Pompom's own job, outside change cannot hold the terminal, guests or reminders for ever, and the
// Private rule's gate still waits for a write made during it. Jobs are held and failed through the
// server's test hook and counted, never timed, so a busy Mac cannot make these flake.

import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer, type Keychain } from "@pompom/core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { setGrant } from "../../core/src/privacy/grants.ts";
import { type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-save-wait-"));
const vault = join(work, "vault");
let server: RunningServer;
const macSaw: string[] = [];
const secrets = new Map<string, string>();
const keychain = {
  get: async (a: string) => secrets.get(a) ?? null,
  set: async (a: string, v: string) => void secrets.set(a, v),
  delete: async (a: string) => secrets.delete(a),
};
const put = (p: string, t: string) => {
  mkdirSync(join(vault, p, ".."), { recursive: true });
  writeFileSync(join(vault, p), t);
};
const hashOf = (p: string) =>
  createHash("sha256")
    .update(readFileSync(join(vault, p)))
    .digest("hex");
// The two 1,000-note tests take 10 to 15 s on a Mac and Linux, and 97 s and 60 s on the Windows PC
// (measured 7 December 2026, cloud-win/20261207T154250-c-save-wait-win-f0171610e-37440; they had
// timed out at 60 s on every Windows run of 6 and 7 December): Windows gets about twice its time,
// and the close after them more room too (C, 7 December 2026).
const WIN_1000 = process.platform === "win32" ? 240_000 : 60_000;
const WIN_CLOSE = process.platform === "win32" ? 120_000 : 30_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Jobs naming one of these paths wait until let go; jobs naming a failing path throw. */
const held = new Map<string, () => void>();
const holding = new Set<string>();
const failing = new Set<string>();
/** The jobs that ran, in order. */
const ran: (string[] | "all")[] = [];
let slowEvery = 0;
async function hook(job: string[] | "all") {
  ran.push(job);
  if (job === "all") return;
  if (job.some((p) => failing.has(p))) throw new Error("A fault made by the test.");
  const hold = job.find((p) => holding.has(p));
  if (hold) await new Promise<void>((r) => held.set(hold, r));
  if (slowEvery) await wait(slowEvery);
}
const release = (p: string) => {
  holding.delete(p);
  held.get(p)?.();
  held.delete(p);
};
async function until(check: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await wait(10);
  }
}

let browserAuth: Record<string, string> = {};
function call(
  how: "browser" | "guest",
  command: string,
  input: unknown,
  token?: string,
): Promise<{ status: number; body: string }> {
  const path = `/${how === "guest" ? "guest" : "api"}/${command.split(" ").join("/")}`;
  // Asking to connect is the terminal's way in alone (security card S1), as `pompom client connect`.
  if (command === "client connect")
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
const cli = (command: string, input: unknown) =>
  askServer(server.socket, "POST", `/api/${command.split(" ").join("/")}`, input);

let guest = "";
// Reminders: 08:29 in Dublin on 1 July 2031, a minute before one is due.
let clock = Date.UTC(2031, 6, 1, 7, 29);

beforeAll(async () => {
  process.env.TZ = "Europe/Dublin";
  put("pompom.yaml", "version: 1\nid: s4vew4at0k2zzzzz\nprivate_tags: [health]\n");
  put("A.md", "---\nstatus: zqxpublic\n---\n# A\n\nThe first words.\n");
  put("B.md", "# B\n\nOther words.\n");
  put("Daily/2031-07-01.md", "# A day\n\n- [ ] 08:30 Water the zqxplants\n");
  for (const n of ["X", "Y", "C0", "C1", "C2"]) put(`${n}.md`, `# ${n}\n`);
  setGrant("s4vew4at0k2zzzzz", "cli", false);
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    keychain: keychain as unknown as Keychain,
    notifyMac: async (title, body) => void macSaw.push(`${title} ${body}`),
    now: () => clock,
    remindEvery: 3_600_000,
    indexJobHook: hook,
    indexSliceMs: 0,
    // Held jobs would size the outside jobs after them by the time held: these tests keep 200 (Part C3).
    outsideJobMs: 0,
  });
  while (!server.host.status.lastSync) await wait(50);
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
  const c = JSON.parse(
    (await call("guest", "client connect", { name: "Wait client", scope: "read" })).body,
  );
  await call("browser", "client approve", { id: c.id });
  guest = c.token;
}, 60_000);

afterEach(async () => {
  slowEvery = 0;
  failing.clear();
  for (const p of [...holding]) release(p);
  await server.changes?.idle();
});

// The stop ends the check for private passages under way at its next pause (QuoteFingerprints
// stop()): it used to wait for the whole update, which after this file's 1,000-note bursts took
// 10 s on a Mac and over two minutes on the Linux runner (18 November 2026).
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
}, WIN_CLOSE);

const changes = () => {
  if (!server.changes) throw new Error("no scheduler");
  return server.changes;
};

test("a page save is answered while an outside job queued behind it is held, and is searchable", async () => {
  holding.add("X.md");
  holding.add("Y.md");
  changes().add(["X.md"]);
  await until(() => held.has("X.md"));
  // Y.md waits behind X.md; the save comes after it.
  changes().add(["Y.md"]);
  const save = call("browser", "note write", {
    note: "B.md",
    text: "# B\n\nOther words and zqxfreshly saved ones.\n",
    expected: hashOf("B.md"),
  });
  await until(() => readFileSync(join(vault, "B.md"), "utf8").includes("zqxfreshly"));
  release("X.md");
  // The save's own job runs before Y.md's, and Y.md's is held: the save is still answered. Y.md is let
  // go only below, so a save that waited for it would never be answered and the test would time out.
  const answer = await save;
  expect(answer.status).toBe(200);
  // Y.md's job starts after the save's own job, so on a slow runner the answer can come first: wait for
  // it to reach its hold rather than expect it there already (Windows, batch M2, 7 December 2026).
  await until(() => held.has("Y.md"));
  const found = await call("browser", "search", { query: "zqxfreshly" });
  expect(found.body).toContain("B.md");
  release("Y.md");
});

test("under steady outside change, a guest and the terminal are answered", async () => {
  slowEvery = 5;
  let on = true;
  let i = 0;
  const churn = (async () => {
    while (on) {
      changes().add([`C${i++ % 3}.md`]);
      await wait(2);
    }
  })();
  try {
    const read = await call("guest", "note read", { path: "A" }, guest);
    expect(read.status).toBe(200);
    expect((await cli("search", { query: "first words" })).status).toBe(200);
  } finally {
    on = false;
    await churn;
  }
});

test("a reminder due under steady outside change still fires", async () => {
  await server.remindNow();
  clock = Date.UTC(2031, 6, 1, 7, 30, 10);
  slowEvery = 5;
  let on = true;
  let i = 0;
  const churn = (async () => {
    while (on) {
      changes().add([`C${i++ % 3}.md`]);
      await wait(2);
    }
  })();
  try {
    await server.remindNow();
  } finally {
    on = false;
    await churn;
  }
  expect(macSaw.join("\n")).toContain("zqxplants");
});

test("the terminal's gate waits for a write the page makes during it, so a note just made private is left out", async () => {
  holding.add("X.md");
  holding.add("A.md");
  changes().add(["X.md"]);
  await until(() => held.has("X.md"));
  // The terminal asks while X.md's job holds the index.
  let answered = false;
  const asked = cli("properties values", { key: "status" }).then((r) => {
    answered = true;
    return r;
  });
  await wait(50);
  // Meanwhile the page tags A private.
  const save = call("browser", "note write", {
    note: "A.md",
    text: "---\nstatus: zqxpublic\ntags: [health]\n---\n# A\n\nThe first words.\n",
    expected: hashOf("A.md"),
  });
  await until(() => readFileSync(join(vault, "A.md"), "utf8").includes("health"));
  release("X.md");
  await until(() => held.has("A.md"));
  await wait(200);
  // Its own write is not in the index yet: the terminal still waits.
  expect(answered).toBe(false);
  release("A.md");
  const r = await asked;
  expect(r.status).toBe(200);
  expect(JSON.stringify(r.json)).not.toContain("zqxpublic");
  await save;
});

test("an own job that fails, then an outside job that succeeds: the guest is refused until the note is read", async () => {
  failing.add("B.md");
  const save = await call("browser", "note write", {
    note: "B.md",
    text: "# B\n\nOther words, saved while the index fails.\n",
    expected: hashOf("B.md"),
  });
  // The words are on disk, and the answer says the index could not take them in, even though the job
  // may have failed before the wait began.
  expect(save.status).not.toBe(200);
  expect(readFileSync(join(vault, "B.md"), "utf8")).toContain("saved while the index fails");
  // Tried again at once, failing again: the next try waits for its back-off.
  await until(() => ran.filter((j) => j !== "all" && j.includes("B.md")).length >= 2);
  changes().add(["Y.md"]);
  await changes().idle();
  const refused = await call("guest", "note read", { path: "X" }, guest);
  expect(refused.status).not.toBe(200);
  expect(refused.body).toContain("could not take in");
  // Read without a fault: answered again.
  failing.clear();
  changes().add(["B.md"]);
  await changes().idle();
  expect((await call("guest", "note read", { path: "X" }, guest)).status).toBe(200);
});

const idOf = (path: string) =>
  (
    server.host.reader.db.prepare("select id from notes where path = ?").get(path) as
      | { id: number }
      | undefined
  )?.id;

test("Pompom's own rename keeps the note's identity", async () => {
  put("R.md", "# R\n\nRenamed by Pompom.\n");
  changes().add(["R.md"]);
  await changes().idle();
  const before = idOf("R.md");
  expect(before).toBeDefined();
  const r = await call("browser", "note rename", { note: "R.md", name: "R2" });
  expect(r.status).toBe(200);
  await changes().idle();
  expect(idOf("R2.md")).toBe(before);
});

test("an outside rename told as a whole check, then a Pompom write to the new name before it runs: the note keeps its identity", async () => {
  put("S.md", "---\nid: zqxsameid\n---\n# S\n\nMoved by another program.\n");
  changes().add(["S.md"]);
  await changes().idle();
  const before = idOf("S.md");
  holding.add("X.md");
  changes().add(["X.md"]);
  await until(() => held.has("X.md"));
  renameSync(join(vault, "S.md"), join(vault, "S2.md"));
  changes().add("all");
  const save = call("browser", "note write", {
    note: "S2.md",
    text: "---\nid: zqxsameid\n---\n# S\n\nMoved by another program, then saved here.\n",
    expected: hashOf("S2.md"),
  });
  await until(() => readFileSync(join(vault, "S2.md"), "utf8").includes("saved here"));
  release("X.md");
  expect((await save).status).toBe(200);
  await changes().idle();
  expect(idOf("S2.md")).toBe(before);
  expect(idOf("S.md")).toBeUndefined();
});

test("the page's rename right after another program adds a link updates that link", async () => {
  put("T.md", "# T\n");
  changes().add(["T.md"]);
  await changes().idle();
  // Another program links to T; the watcher tells it, and the page renames T at once.
  put("Linker.md", "# Linker\n\nSee [[T]].\n");
  changes().add(["Linker.md"]);
  const r = await call("browser", "note rename", { note: "T.md", name: "T2" });
  expect(r.status).toBe(200);
  expect(readFileSync(join(vault, "Linker.md"), "utf8")).toContain("[[T2]]");
});

// Part C (docs/save-wait-step3-plan.md): outside changes in jobs of a bounded size, a move's halves
// always read together.
test(
  "a folder of 600 notes renamed outside, beside 1,000 notes rewritten, keeps every id and backlink; the rewritten go in jobs of at most 200",
  async () => {
    const pad = (i: number) => String(i).padStart(4, "0");
    const shelf = Array.from({ length: 600 }, (_, i) => `Shelf/s${pad(i)}.md`);
    const rewritten = Array.from({ length: 1000 }, (_, i) => `Rw/r${pad(i)}.md`);
    for (const p of shelf) put(p, `# ${p.slice(6, -3)}\n\nOn the shelf.\n`);
    for (const p of rewritten) put(p, `# ${p.slice(3, -3)}\n\nFirst words.\n`);
    put("Shelf linker.md", "# Shelf linker\n\nSee [[s0007]].\n");
    changes().add([...shelf, ...rewritten, "Shelf linker.md"]);
    await changes().idle();
    const ids = new Map(shelf.map((p) => [p, idOf(p)]));
    expect([...ids.values()].every((id) => id !== undefined)).toBe(true);
    const from = ran.length;
    for (const p of rewritten) put(p, `# ${p.slice(3, -3)}\n\nWords written again.\n`);
    renameSync(join(vault, "Shelf"), join(vault, "Shelf moved"));
    const moved = shelf.map((p) => p.replace(/^Shelf\//, "Shelf moved/"));
    changes().add(rewritten);
    changes().add([...shelf, ...moved]);
    await changes().idle();
    for (const [p, id] of ids) {
      expect(idOf(p)).toBeUndefined();
      expect(idOf(p.replace(/^Shelf\//, "Shelf moved/"))).toBe(id);
    }
    const dest = server.host.reader.db
      .prepare(
        "select dest from links where src = (select id from notes where path = 'Shelf linker.md')",
      )
      .get() as { dest: string } | undefined;
    expect(dest?.dest).toBe("Shelf moved/s0007.md");
    // Every job that read a rewritten note took at most 200 paths.
    for (const job of ran.slice(from))
      if (job !== "all" && job.some((p) => p.startsWith("Rw/")))
        expect(job.length).toBeLessThanOrEqual(200);
  },
  WIN_1000,
);

test(
  "a case-only rename of a note and of a folder among 1,000 rewritten notes keeps their ids",
  async () => {
    const pad = (i: number) => String(i).padStart(4, "0");
    const rewritten = Array.from({ length: 1000 }, (_, i) => `Rc/r${pad(i)}.md`);
    const inDir = Array.from({ length: 50 }, (_, i) => `CaseDir/c${pad(i)}.md`);
    for (const p of rewritten) put(p, `# ${p.slice(3, -3)}\n\nFirst words.\n`);
    for (const p of inDir) put(p, `# ${p.slice(8, -3)}\n\nIn the folder.\n`);
    put("CaseNote.md", "# CaseNote\n\nRenamed by case alone.\n");
    changes().add([...rewritten, ...inDir, "CaseNote.md"]);
    await changes().idle();
    const ids = new Map([...inDir, "CaseNote.md"].map((p) => [p, idOf(p)]));
    for (const p of rewritten) put(p, `# ${p.slice(3, -3)}\n\nWords written again.\n`);
    // Told first as rewritten, before the rename, as a watcher may.
    changes().add(rewritten);
    changes().add(["CaseNote.md", ...inDir]);
    renameSync(join(vault, "CaseNote.md"), join(vault, "casenote.md"));
    renameSync(join(vault, "CaseDir"), join(vault, "casedir"));
    changes().add(["casenote.md", ...inDir.map((p) => p.replace(/^CaseDir/, "casedir"))]);
    await changes().idle();
    for (const [p, id] of ids) {
      const now = p === "CaseNote.md" ? "casenote.md" : p.replace(/^CaseDir/, "casedir");
      expect(idOf(now)).toBe(id);
      expect(idOf(p)).toBeUndefined();
    }
  },
  WIN_1000,
);

test.skipIf(process.platform === "win32")(
  "a folder moved and linked back from its old name keeps every id: the paths through the link are read as gone",
  async () => {
    const pad = (i: number) => String(i).padStart(4, "0");
    const notes = Array.from({ length: 300 }, (_, i) => `Linked/l${pad(i)}.md`);
    for (const p of notes) put(p, `# ${p.slice(7, -3)}\n\nWords.\n`);
    changes().add(notes);
    await changes().idle();
    const ids = new Map(notes.map((p) => [p, idOf(p)]));
    renameSync(join(vault, "Linked"), join(vault, "Linked archive"));
    symlinkSync(join(vault, "Linked archive"), join(vault, "Linked"));
    changes().add([...notes, ...notes.map((p) => p.replace(/^Linked\//, "Linked archive/"))]);
    await changes().idle();
    for (const [p, id] of ids) {
      expect(idOf(p.replace(/^Linked\//, "Linked archive/"))).toBe(id);
      expect(idOf(p)).toBeUndefined();
    }
  },
  60_000,
);

// Part D: a whole check gives way to a save.
test("a save made while a whole check is held between two slices is answered, searchable, before the check ends", async () => {
  for (let i = 0; i < 8; i++) put(`Slice ${i}.md`, `# Slice ${i}\n\nWords ${i}.\n`);
  let open: () => void = () => {};
  const gate = new Promise<void>((r) => {
    open = r;
  });
  let between = 0;
  server.host.betweenSlices = () => {
    between++;
    if (between === 2) return gate;
  };
  try {
    changes().add("all");
    await until(() => between === 2);
    const save = call("browser", "note write", {
      note: "B.md",
      text: "# B\n\nOther words and zqxbetweenslices.\n",
      expected: hashOf("B.md"),
    });
    const answer = await save;
    expect(answer.status).toBe(200);
    // The check is still held between its slices.
    expect(between).toBe(2);
    expect(server.host.checking).toBe(true);
    const found = await call("browser", "search", { query: "zqxbetweenslices" });
    expect(found.body).toContain("B.md");
  } finally {
    open();
    server.host.betweenSlices = undefined;
  }
  await changes().idle();
  expect(server.host.checking).toBe(false);
}, 60_000);

// Part D: a note the check has not read yet opens from its file on Pompom's own screens, and the
// status says how far the check has read; a guest still finds no such note.
test("a note a whole check has not read yet opens from its file while the check is held; /api/status says how far it has read", async () => {
  for (let i = 0; i < 6; i++) put(`Unread ${i}.md`, `# Unread ${i}\n\nzqxunread words ${i}.\n`);
  let open: () => void = () => {};
  const gate = new Promise<void>((r) => {
    open = r;
  });
  let between = 0;
  let guestRead: ReturnType<typeof call> | undefined;
  server.host.betweenSlices = () => {
    between++;
    if (between === 2) return gate;
  };
  try {
    changes().add("all");
    await until(() => between === 2);
    const page = await call("browser", "render", { note: "Unread 5.md", target: "app" });
    expect(page.status).toBe(200);
    expect(JSON.parse(page.body)).toMatchObject({ unread: true });
    expect(page.body).toContain("zqxunread words 5.");
    expect(server.host.status).toMatchObject({ indexing: true });
    expect(server.host.status.total).toBeGreaterThan(server.host.status.done);
    const missing = await call("browser", "render", { note: "Unread 9.md", target: "app" });
    expect(missing.status).toBe(404);
    // A guest keeps to what the index has read: its read waits for the check's end.
    guestRead = call("guest", "note read", { path: "Unread 5" }, guest);
    let answered = false;
    void guestRead.then(() => {
      answered = true;
    });
    await wait(300);
    expect(answered).toBe(false);
  } finally {
    open();
    server.host.betweenSlices = undefined;
  }
  await changes().idle();
  expect((await guestRead)?.status).toBe(200);
  const after = await call("browser", "render", { note: "Unread 5.md", target: "app" });
  expect(JSON.parse(after.body).unread).toBeUndefined();
}, 60_000);
