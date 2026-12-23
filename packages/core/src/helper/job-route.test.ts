// Open's jobs through the Dock app's window copy (docs/dock-step2-plan.md, 2.3): sent to the copy's
// channel while one is attached, never starting a job copy; run as a job copy otherwise; a copy
// gone, a job past its time, and a panel left from an earlier channel, each as the plan says.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, test } from "vitest";
import { openChooser } from "../opened/choose.ts";
import { openDefaultApps } from "../opened/default-app.ts";
import { WindowChannel } from "./channel.ts";
import { FrameReader, WINDOW_VERSION } from "./frames.ts";
import { JobRoute, type JobRunner } from "./job.ts";

const raw = (x: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(x), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
};

/** An attached channel over in-memory streams, with the frames the server wrote read back. */
async function attached() {
  const copy = new PassThrough();
  const toCopy = new PassThrough();
  const channel = new WindowChannel({ input: copy, output: toCopy });
  const reader = new FrameReader();
  const got: { id?: number; op?: string; fields?: Record<string, unknown> }[] = [];
  toCopy.on("data", (c: Buffer) => got.push(...(reader.push(c) as typeof got)));
  copy.write(raw({ pompom: "hello", v: WINDOW_VERSION, side: "window", retire: false }));
  await channel.ready;
  return { channel, copy, got };
}

const tick = () => new Promise((r) => setImmediate(r));
const requests = (got: { op?: string }[]) => got.filter((f) => f.op !== undefined);

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/** A job copy stand-in: a Node program that logs that it started, then answers its one request. */
function jobCopy(): { program: string; args: string[]; started: string } {
  dir = mkdtempSync(join(tmpdir(), "pompom-job-route-"));
  const started = join(dir, "started");
  const script = join(dir, "job.cjs");
  writeFileSync(
    script,
    `require("node:fs").writeFileSync(${JSON.stringify(started)}, "yes");
let held = Buffer.alloc(0);
process.stdin.on("data", (c) => {
  held = Buffer.concat([held, c]);
  if (held.length < 4 || held.length < 4 + held.readUInt32BE(0)) return;
  const f = JSON.parse(held.subarray(4, 4 + held.readUInt32BE(0)).toString());
  const body = Buffer.from(JSON.stringify({ v: 1, id: f.id, ok: true, fields: { path: "/from/job" } }));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  process.stdout.write(Buffer.concat([head, body]), () => process.exit(0));
});`,
  );
  return { program: process.execPath, args: [script], started };
}

test("with no copy attached, a job runs as a job copy", async () => {
  const route = new JobRoute();
  const job = jobCopy();
  // The stand-in takes its script as its first argument, before the job's own flag.
  const run: JobRunner = (_p, args, op, fields, o) =>
    route.run(job.program, [job.args[0] as string, ...args], op, fields, o);
  await expect(openChooser(job.program, run)({ message: "Open in Pompom" })).resolves.toBe(
    "/from/job",
  );
  expect(existsSync(job.started)).toBe(true);
  expect(route.attached).toBe(false);
});

test("with a copy attached, the panel goes to it and no job copy starts", async () => {
  const route = new JobRoute();
  const { channel, copy, got } = await attached();
  route.attach(channel, async () => true);
  expect(route.attached).toBe(true);
  // A program that cannot start: had a job copy been tried, the panel would fail.
  const chosen = openChooser(
    "/nonexistent/Open",
    route.run,
  )({ message: "Open in Pompom", at: "/tmp" });
  await tick();
  const [request] = requests(got);
  expect(request).toMatchObject({
    op: "choose-path",
    fields: { message: "Open in Pompom", at: "/tmp" },
  });
  copy.write(raw({ v: 1, id: request?.id, ok: true, fields: { path: "/Users/person/a.md" } }));
  await expect(chosen).resolves.toBe("/Users/person/a.md");
  // The default app's jobs too.
  const status = openDefaultApps("/nonexistent/Open", route.run).status(["md"]);
  await tick();
  const second = requests(got)[1];
  expect(second).toMatchObject({ op: "default-app-status", fields: { extensions: ["md"] } });
  copy.write(
    raw({
      v: 1,
      id: second?.id,
      ok: true,
      fields: { types: [{ ext: "md", type: "net.daringfireball.markdown" }] },
    }),
  );
  await expect(status).resolves.toEqual([{ ext: "md", type: "net.daringfireball.markdown" }]);
  channel.close("closed");
});

test("a job whose copy goes away fails as a job copy's does, and the next job runs as a job copy", async () => {
  const route = new JobRoute();
  const { channel, copy, got } = await attached();
  route.attach(channel, async () => true);
  const job = route.run("/nonexistent/Open", ["--choose"], "choose-path", { message: "m" });
  await tick();
  expect(requests(got)).toHaveLength(1);
  copy.end();
  await expect(job).rejects.toThrow("The helper ended without answering.");
  expect(route.attached).toBe(false);
  // The channel gone: a job copy is tried (and here cannot start).
  await expect(route.run("/nonexistent/Open", ["--choose"], "choose-path", {})).rejects.toThrow(
    /ENOENT/,
  );
});

test("a copy that cannot do the job fails it in a job copy's words", async () => {
  const route = new JobRoute();
  const { channel, copy, got } = await attached();
  route.attach(channel, async () => true);
  const job = route.run("/nonexistent/Open", ["--set-default"], "set-default-app", { types: [] });
  await tick();
  copy.write(raw({ v: 1, id: requests(got)[0]?.id, ok: false, fields: { reason: "not-yet" } }));
  await expect(job).rejects.toThrow("The helper could not do it.");
  expect(channel.open).toBe(true);
  channel.close("closed");
});

test("an answer from a copy no longer found genuine is refused, as it would be from a job copy", async () => {
  const route = new JobRoute();
  const { channel, copy, got } = await attached();
  let asked = 0;
  route.attach(channel, async () => {
    asked++;
    return false;
  });
  const chosen = openChooser("/nonexistent/Open", route.run)({ message: "Open in Pompom" });
  await tick();
  copy.write(
    raw({ v: 1, id: requests(got)[0]?.id, ok: true, fields: { path: "/Users/person/a.md" } }),
  );
  await expect(chosen).rejects.toThrow("The helper could not do it.");
  expect(asked).toBe(1);
  channel.close("closed");
});

test("a job past its time is cancelled in the copy", async () => {
  const route = new JobRoute();
  const { channel, got } = await attached();
  route.attach(channel, async () => true);
  const job = route.run("/nonexistent/Open", ["--choose"], "choose-path", {}, { timeoutMs: 20 });
  await expect(job).rejects.toThrow("The helper did not answer in time.");
  await tick();
  const [request, cancel] = requests(got);
  expect(cancel).toMatchObject({ op: "cancel", fields: { id: request?.id } });
  channel.close("closed");
});

test("after a restart, an old panel's answer never settles a new job of the same id", async () => {
  const route = new JobRoute();
  const old = await attached();
  route.attach(old.channel, async () => true);
  const first = route.run("/nonexistent/Open", ["--choose"], "choose-path", {});
  await tick();
  old.channel.close("closed");
  await expect(first).rejects.toThrow("The helper ended without answering.");
  route.detach(old.channel);
  const fresh = await attached();
  route.attach(fresh.channel, async () => true);
  const second = route.run("/nonexistent/Open", ["--choose"], "choose-path", {});
  await tick();
  const id = requests(fresh.got)[0]?.id;
  // The old panel answers under the new request's id, on the old copy's stream: ignored.
  old.copy.write(raw({ v: 1, id, ok: true, fields: { path: "/old/panel.md" } }));
  // And a detach of the old channel never takes the new one away.
  route.detach(old.channel);
  expect(route.attached).toBe(true);
  let settled = false;
  void second.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await tick();
  expect(settled).toBe(false);
  fresh.copy.write(raw({ v: 1, id, ok: true, fields: { path: "/new/panel.md" } }));
  await expect(second).resolves.toEqual({ path: "/new/panel.md" });
  fresh.channel.close("closed");
});
