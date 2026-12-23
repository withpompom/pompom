import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test as anyTest, expect } from "vitest";
import { findName, openChooser, otherProgramMessage, PanelBusy, PanelLimits } from "./choose.ts";

/**
 * Open, the Mac's helper, is stood in for here by shell scripts, which Windows cannot run; step 4's
 * parts 2 to 4 give Linux and Windows their own (docs/markdown-reader-step4-plan.md).
 */
const test = anyTest.skipIf(process.platform === "win32");

const dir = mkdtempSync(join(tmpdir(), "pompom-choose-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * A stand-in Open: reads one request frame, writes it to `seen`, waits `wait` ms, and answers with
 * `answer` (a path, "" for Cancel) under the request's id, or a broken frame.
 */
const standIn = (name: string, answer: string, o: { wait?: number; broken?: boolean } = {}) => {
  const p = join(dir, name);
  writeFileSync(
    p,
    `#!${process.execPath}
let held = Buffer.alloc(0);
process.stdin.on("data", (c) => {
  held = Buffer.concat([held, c]);
  if (held.length < 4 || held.length < 4 + held.readUInt32BE(0)) return;
  const req = JSON.parse(held.subarray(4, 4 + held.readUInt32BE(0)).toString());
  require("node:fs").writeFileSync(${JSON.stringify(join(dir, `${name}.seen`))}, JSON.stringify({ args: process.argv.slice(2), req }));
  setTimeout(() => {
    const body = Buffer.from(${o.broken ? '"not json"' : `JSON.stringify({ v: 1, id: req.id, ok: true, fields: ${JSON.stringify(answer)} ? { path: ${JSON.stringify(answer)} } : {} })`});
    const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
    process.stdout.write(Buffer.concat([head, body]), () => process.exit(0));
  }, ${o.wait ?? 0});
});
`,
  );
  chmodSync(p, 0o755);
  return p;
};
const seen = (name: string) => JSON.parse(readFileSync(join(dir, `${name}.seen`), "utf8"));

test("the panel is Open's --choose job: the path chosen, or nothing on Cancel", async () => {
  const choose = openChooser(standIn("open-a", "/Users/person/Notes/Plan.md"));
  expect(await choose({ at: "/Users/person/Notes", message: "Open in Pompom" })).toBe(
    "/Users/person/Notes/Plan.md",
  );
  expect(seen("open-a")).toMatchObject({
    args: ["--choose"],
    req: {
      v: 1,
      op: "choose-path",
      fields: { at: "/Users/person/Notes", message: "Open in Pompom" },
    },
  });
  expect(await openChooser(standIn("open-b", ""))({ message: "Open in Pompom" })).toBeUndefined();
  // Only a full path counts as chosen.
  expect(await openChooser(standIn("open-c", "Plan.md"))({ message: "x" })).toBeUndefined();
  await expect(
    openChooser(standIn("open-d", "", { broken: true }))({ message: "x" }),
  ).rejects.toThrow();
  await expect(openChooser(join(dir, "missing"))({ message: "x" })).rejects.toThrow();
});

test("a dropped file's name goes to Open to look for, its last part only and plain, never beside a start place (finding 4)", async () => {
  const choose = openChooser(standIn("open-find", ""));
  await choose({ message: "x", find: "../READ\u202eME.md" });
  expect(seen("open-find")).toMatchObject({ req: { fields: { message: "x", find: "README.md" } } });
  const at = openChooser(standIn("open-find-at", ""));
  await at({ message: "x", at: "/Users/person/Notes", find: "Plan.md" });
  expect((seen("open-find-at") as { req: { fields: object } }).req.fields).not.toHaveProperty(
    "find",
  );
  expect(findName("x".repeat(300))).toBe("");
});

test("a guarded found file's name goes to Open to pick, its last part only and plain, only beside a start place", async () => {
  const choose = openChooser(standIn("open-pick", ""));
  await choose({ message: "x", at: "/Users/person/Documents", pick: "Diary.md" });
  expect(seen("open-pick")).toMatchObject({
    req: { fields: { message: "x", at: "/Users/person/Documents", pick: "Diary.md" } },
  });
  // Exactly as it is or not at all: a cleaned name could pick another file (Codex review r1, 2).
  const bad = ["../Diary.md", "a\nb.md", "Dia\u202ery.md", "..", "x".repeat(256)];
  for (const [i, name] of bad.entries()) {
    await openChooser(standIn(`open-pick-bad-${i}`, ""))({
      message: "x",
      at: "/Users/person/Documents",
      pick: name,
    });
    const fields = (seen(`open-pick-bad-${i}`) as { req: { fields: object } }).req.fields;
    expect(fields).not.toHaveProperty("pick");
  }
  const nowhere = openChooser(standIn("open-pick-none", ""));
  await nowhere({ message: "x", pick: "Diary.md" });
  expect((seen("open-pick-none") as { req: { fields: object } }).req.fields).not.toHaveProperty(
    "pick",
  );
});

test("one panel at a time: a second waits and is shown its own; another program's is refused while one is open", async () => {
  const choose = openChooser(standIn("open-e", "/a.md", { wait: 300 }));
  const one = choose({ message: "x" });
  await expect(choose({ message: "other", ifFree: true })).rejects.toBeInstanceOf(PanelBusy);
  const two = choose({ message: "y" });
  expect(await one).toBe("/a.md");
  // Shown after the first closed, with its own message (the stand-in keeps the last request).
  expect(await two).toBe("/a.md");
  expect(seen("open-e").req.fields.message).toBe("y");
});

test("another program's panel says so in fixed words, with the name made plain and short", () => {
  expect(otherProgramMessage("/Users/person/Documents/Plan.md")).toBe(
    "Another program asked Pompom to open “Plan.md”. Choose it to allow.",
  );
  const odd = otherProgramMessage(`/x/${"a".repeat(80)}”\u202e\n.md`);
  expect(odd).not.toMatch(/[\u202e\n]/);
  expect(odd).toMatch(
    /^Another program asked Pompom to open “a{28}…a{24}'\.md”\. Choose it to allow\.$/,
  );
});

test("after Cancel, no panel for that path for 10 minutes, and at most three an hour", () => {
  let now = 0;
  const limits = new PanelLimits(() => now);
  expect(limits.take("/a.md")).toBe(true);
  limits.cancelled("/a.md");
  now = 9 * 60 * 1000;
  expect(limits.take("/a.md")).toBe(false);
  now = 10 * 60 * 1000;
  expect(limits.take("/a.md")).toBe(true);
  expect(limits.take("/b.md")).toBe(true);
  expect(limits.take("/c.md")).toBe(false);
  now = 60 * 60 * 1000;
  expect(limits.take("/c.md")).toBe(true);
});
