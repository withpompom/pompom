import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test as anyTest, beforeEach, expect } from "vitest";
import {
  type App,
  type DefaultApps,
  defaultAppStatus,
  OPEN_BUNDLE,
  readDefaultApp,
  recordAsked,
  restoreDefaultApp,
  setDefaultApp,
} from "./default-app.ts";

/**
 * Open, the Mac's helper, is stood in for here by shell scripts, which Windows cannot run; step 4's
 * parts 2 to 4 give Linux and Windows their own (docs/markdown-reader-step4-plan.md).
 */
const test = anyTest.skipIf(process.platform === "win32");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-default-app-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const POMPOM: App = { bundle: OPEN_BUNDLE, name: "Pompom" };
/** A stand-in for macOS through Open: each type's app, and what each call did. */
function mac(o: {
  types: Record<string, string>;
  apps: Record<string, App | undefined>;
  refuse?: Set<string>;
}) {
  const calls: string[] = [];
  const apps: DefaultApps = {
    async status(exts) {
      return exts.map((ext) => {
        const type = o.types[ext] ?? `dyn.${ext}`;
        const app = o.apps[type];
        return { ext, type, ...(app ? { app } : {}) };
      });
    },
    async set(types) {
      calls.push(`set ${types.join(",")}`);
      return types.map((type) => {
        const ok = !o.refuse?.has(type);
        if (ok) o.apps[type] = POMPOM;
        return { type, ok };
      });
    },
    async restore(type, app) {
      calls.push(`restore ${type} ${app.bundle}`);
      o.apps[type] = app;
      return true;
    },
  };
  return { apps, calls, state: o };
}
const typora: App = { bundle: "abnerworks.Typora", name: "Typora" };

test("set records each type's app first, sets once per type, and setting twice changes nothing", async () => {
  const m = mac({
    types: { md: "net.daringfireball.markdown", markdown: "net.daringfireball.markdown" },
    apps: { "net.daringfireball.markdown": typora },
  });
  expect(await defaultAppStatus(m.apps, dir)).toContainEqual({
    ext: "md",
    type: "net.daringfireball.markdown",
    pompom: false,
    app: "Typora",
  });
  const r = await setDefaultApp(m.apps, dir, 5);
  expect(r.failed).toEqual([]);
  expect(m.calls).toEqual(["set net.daringfireball.markdown,dyn.mdown,dyn.mkd"]);
  const rec = readDefaultApp(dir);
  expect(rec.types["net.daringfireball.markdown"]).toEqual({ before: typora, set: true, at: 5 });
  expect(rec.types["dyn.mdown"]).toEqual({ before: null, set: true, at: 5 });
  expect(statSync(join(dir, "default-app.json")).mode & 0o777).toBe(0o600);
  // Settings' Put back names the app Pompom replaced, where it replaced one.
  const now = await defaultAppStatus(m.apps, dir);
  expect(now).toContainEqual({
    ext: "md",
    type: "net.daringfireball.markdown",
    pompom: true,
    before: "Typora",
  });
  expect(now).toContainEqual({ ext: "mdown", type: "dyn.mdown", pompom: true });
  // Twice: Pompom is never recorded as the app it replaced.
  await setDefaultApp(m.apps, dir, 9);
  expect(m.calls).toHaveLength(1);
  expect(readDefaultApp(dir).types["net.daringfireball.markdown"]?.before).toEqual(typora);
});

test("a Cancel keeps the record, marked not set, so nothing is lost", async () => {
  const m = mac({
    types: { md: "net.daringfireball.markdown" },
    apps: { "net.daringfireball.markdown": typora },
    refuse: new Set(["net.daringfireball.markdown"]),
  });
  const r = await setDefaultApp(m.apps, dir);
  expect(r.failed).toContain("net.daringfireball.markdown");
  expect(readDefaultApp(dir).types["net.daringfireball.markdown"]).toMatchObject({
    before: typora,
    set: false,
  });
});

test("restore gives back only where Pompom is still the default, and says the rest", async () => {
  const m = mac({
    types: { md: "net.daringfireball.markdown", markdown: "dyn.markdown" },
    apps: { "net.daringfireball.markdown": typora },
  });
  await setDefaultApp(m.apps, dir);
  // The user chose another app in Finder for one type meanwhile.
  m.state.apps["dyn.markdown"] = { bundle: "com.example.Other" };
  const out = await restoreDefaultApp(m.apps, dir);
  expect(out).toContainEqual({
    type: "net.daringfireball.markdown",
    result: "restored",
    app: "Typora",
  });
  expect(out).toContainEqual({ type: "dyn.markdown", result: "changed since" });
  expect(out).toContainEqual({ type: "dyn.mdown", result: "none recorded" });
  expect(m.calls).toContain("restore net.daringfireball.markdown abnerworks.Typora");
  expect(m.calls.filter((c) => c.startsWith("restore"))).toHaveLength(1);
  expect(readDefaultApp(dir).types).toEqual({});
});

test("an app no longer installed is said, and its record kept for later", async () => {
  const gone: App = { bundle: "com.example.Gone", path: join(dir, "Gone.app"), name: "Gone" };
  const m = mac({ types: { md: "t.md" }, apps: { "t.md": gone } });
  await setDefaultApp(m.apps, dir);
  const out = await restoreDefaultApp(m.apps, dir);
  expect(out).toContainEqual({ type: "t.md", result: "not installed", app: "Gone" });
  // Kept, so Put back can try again once it is installed.
  expect(readDefaultApp(dir).types["t.md"]?.before).toEqual(gone);
});

test("a restore while a set waits on macOS never loses the app replaced", async () => {
  const m = mac({ types: { md: "t.md" }, apps: { "t.md": typora } });
  const set = m.apps.set;
  m.apps.set = async (types) => {
    await restoreDefaultApp(m.apps, dir);
    return set(types);
  };
  await setDefaultApp(m.apps, dir, 3);
  expect(readDefaultApp(dir).types["t.md"]).toEqual({ before: typora, set: true, at: 3 });
});

test("a type the extensions no longer resolve to is not given back over a later choice", async () => {
  const m = mac({ types: { md: "t.old" }, apps: { "t.old": typora } });
  await setDefaultApp(m.apps, dir);
  // The extension now resolves to another type; the user may have chosen another app for the old one.
  m.state.types.md = "t.new";
  const out = await restoreDefaultApp(m.apps, dir);
  expect(out).toContainEqual({ type: "t.old", result: "not asked" });
  expect(m.calls.filter((c) => c.startsWith("restore"))).toEqual([]);
  expect(readDefaultApp(dir).types["t.old"]).toBeDefined();
});

test("a record written while restore waits on macOS is kept", async () => {
  const m = mac({
    types: { md: "t.md", markdown: "t.markdown" },
    apps: { "t.md": typora },
  });
  await setDefaultApp(m.apps, dir, 1);
  const restore = m.apps.restore;
  m.apps.restore = async (type, app) => {
    // Another process records a type meanwhile, as `set` would.
    const rec = readDefaultApp(dir);
    writeFileSync(
      join(dir, "default-app.json"),
      JSON.stringify({
        ...rec,
        types: { ...rec.types, "t.new": { before: null, set: true, at: 9 } },
      }),
    );
    return restore(type, app);
  };
  await restoreDefaultApp(m.apps, dir);
  const types = readDefaultApp(dir).types;
  expect(types["t.new"]).toEqual({ before: null, set: true, at: 9 });
  expect(types["t.md"]).toBeUndefined();
});

test("the record: the first question kept, anything malformed left out", () => {
  recordAsked(dir);
  expect(readDefaultApp(dir).asked).toBe(true);
  writeFileSync(
    join(dir, "default-app.json"),
    JSON.stringify({
      v: 1,
      types: {
        good: { before: { bundle: "a.b" }, set: true, at: 1 },
        "bad type!": { before: null, set: true },
        bundle: { before: { bundle: "x; rm" }, set: true },
        noset: { before: null },
      },
    }),
  );
  expect(Object.keys(readDefaultApp(dir).types)).toEqual(["good"]);
  writeFileSync(join(dir, "default-app.json"), "{not json");
  expect(readDefaultApp(dir)).toEqual({ v: 1, types: {} });
  expect(readFileSync(join(dir, "default-app.json"), "utf8")).toBe("{not json");
});

test("Open's jobs: each a child speaking section 8's frames, its answer checked", async () => {
  const { chmodSync, readFileSync: read } = await import("node:fs");
  const p = join(dir, "open");
  // A stand-in Open: answers each operation as macOS might, and keeps what it was asked.
  writeFileSync(
    p,
    `#!${process.execPath}
let held = Buffer.alloc(0);
process.stdin.on("data", (c) => {
  held = Buffer.concat([held, c]);
  if (held.length < 4 || held.length < 4 + held.readUInt32BE(0)) return;
  const req = JSON.parse(held.subarray(4, 4 + held.readUInt32BE(0)).toString());
  require("node:fs").appendFileSync(${JSON.stringify(join(dir, "asked"))}, JSON.stringify({ args: process.argv.slice(2), op: req.op, fields: req.fields }) + "\\n");
  const fields =
    req.op === "default-app-status"
      ? { types: [{ ext: "md", type: "net.daringfireball.markdown", app: { bundle: "abnerworks.Typora", name: "Typora" } }, { ext: "mkd", type: "bad type!" }] }
      : req.op === "set-default-app"
        ? { results: req.fields.types.map((type) => ({ type, ok: true })) }
        : { ok: true };
  const body = Buffer.from(JSON.stringify({ v: 1, id: req.id, ok: true, fields }));
  const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
  process.stdout.write(Buffer.concat([head, body]), () => process.exit(0));
});
`,
  );
  chmodSync(p, 0o755);
  const { openDefaultApps } = await import("./default-app.ts");
  const apps = openDefaultApps(p);
  expect(await apps.status(["md", "mkd"])).toEqual([
    {
      ext: "md",
      type: "net.daringfireball.markdown",
      app: { bundle: "abnerworks.Typora", name: "Typora" },
    },
  ]);
  expect(await apps.set(["t1", "t2"])).toEqual([
    { type: "t1", ok: true },
    { type: "t2", ok: true },
  ]);
  expect(await apps.restore("t1", typora)).toBe(true);
  const asked = read(join(dir, "asked"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  expect(asked.map((a: { args: string[]; op: string }) => [a.args[0], a.op])).toEqual([
    ["--default-status", "default-app-status"],
    ["--set-default", "set-default-app"],
    ["--restore-default", "restore-default-app"],
  ]);
});

test("the commands use Open's jobs, and say so where there is no Open", async () => {
  const { Context } = await import("../commands/context.ts");
  const { COMMANDS } = await import("../commands/all.ts");
  const m = mac({ types: { md: "t.md" }, apps: { "t.md": typora } });
  const status = COMMANDS.find((c) => c.name === "default-app status");
  const ctx = new Context({ cacheDir: join(dir, "cache"), defaultApps: m.apps });
  const r = (await status?.run(ctx, {})) as { types: unknown[] };
  expect(r.types).toContainEqual({ ext: "md", type: "t.md", pompom: false, app: "Typora" });
  // Status answers (Settings asks on every load); set and restore refuse.
  // Why, then the step that sets it up (23 November 2026: the line once gave no way forward).
  const { setUpStep } = await import("../commands/set-up-step.ts");
  const notReady = `${
    process.platform === "darwin"
      ? "Pompom's app for Finder is not set up on this Mac yet, so it cannot be the default app."
      : process.platform === "linux"
        ? "Pompom is not in this desktop's applications yet."
        : "Pompom's launcher for Markdown files is not set up here yet."
  } ${setUpStep(undefined, undefined, "terminal")}`;
  // Not Pompom's own page here, so the terminal's step (bug 3, 25 November 2026: the page's is
  // Desk's button, in set-up-step.test.ts).
  expect(notReady).toMatch(/To set it up, .*pompom doctor --fix/);
  expect(await status?.run(new Context({ cacheDir: join(dir, "cache") }), {})).toEqual({
    types: [],
    notReady,
  });
  const set = COMMANDS.find((c) => c.name === "default-app set");
  await expect(set?.run(new Context({ cacheDir: join(dir, "cache") }), {})).rejects.toThrow(
    notReady,
  );
});
