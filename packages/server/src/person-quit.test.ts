// The user's Quit of the Dock app, kept until the next login or until they open Pompom
// (docs/dock-steps4-6-plan.md, 6.1). The login is a stand-in: no test reads the real `loginwindow`.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { type Login, loginwindowOf, PERSON_QUIT_FILE, PersonQuit } from "./person-quit.ts";

let dir: string;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function kept(login: { now: Login }) {
  dir = mkdtempSync(join(tmpdir(), "pompom-person-quit-"));
  const machine = join(dir, "machine");
  return { machine, quit: new PersonQuit(machine, { login: async () => login.now }) };
}

const A: Login = { pid: 101, started: "Sat Nov 21 09:00:00 2026" };

test("a Quit holds in the same login, and lapses with another, the record going with it", async () => {
  const login = { now: A };
  const { machine, quit } = kept(login);
  expect(await quit.holds()).toBe(false);
  await quit.record();
  expect(await quit.holds()).toBe(true);
  // Another process id, or the same id started at another time, is another login.
  login.now = { pid: 101, started: "Sun Nov 22 09:00:00 2026" };
  expect(await quit.holds()).toBe(false);
  expect(existsSync(join(machine, PERSON_QUIT_FILE))).toBe(false);
});

test("a login that cannot be read is not a new one: the Quit is kept", async () => {
  const login: { now: Login } = { now: A };
  const { quit } = kept(login);
  await quit.record();
  login.now = "unknown";
  expect(await quit.holds()).toBe(true);
  // Recorded while unreadable, it holds until the user opens Pompom.
  const later = kept({ now: "unknown" });
  await later.quit.record();
  expect(await later.quit.holds()).toBe(true);
  later.quit.clear();
  expect(await later.quit.holds()).toBe(false);
});

test("the user opening Pompom clears it", async () => {
  const { quit } = kept({ now: A });
  await quit.record();
  quit.clear();
  expect(await quit.holds()).toBe(false);
});

test("a record that is not one, or too big, holds nothing", async () => {
  const { machine, quit } = kept({ now: A });
  await quit.record();
  const path = join(machine, PERSON_QUIT_FILE);
  for (const bad of [
    "{",
    '{"v":2,"login":null,"at":1}',
    `{"v":1,"login":null,"at":1,"x":"${"a".repeat(2000)}"}`,
  ]) {
    writeFileSync(path, bad);
    expect(await quit.holds()).toBe(false);
  }
});

test("no machine folder keeps nothing", async () => {
  const quit = new PersonQuit(undefined, { login: async () => A });
  await quit.record();
  expect(await quit.holds()).toBe(false);
});

test("only this user's one loginwindow names the login; another user's is ignored", () => {
  const ps = [
    "  88   0 /System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow",
    "  412 501 /System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow",
    "  413 502 /System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow",
    "  500 501 /usr/bin/notloginwindowish",
  ].join("\n");
  expect(loginwindowOf(ps, 501)).toBe(412);
  expect(loginwindowOf(ps, 502)).toBe(413);
  expect(loginwindowOf(ps, 503)).toBeUndefined();
  // Two of one user's: not a login that can be named.
  expect(loginwindowOf(`${ps}\n  414 501 loginwindow`, 501)).toBeUndefined();
});

test("the user opening Pompom while a Quit is being recorded wins: nothing is kept", async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-person-quit-"));
  let answer: (l: Login) => void = () => {};
  const quit = new PersonQuit(join(dir, "machine"), {
    login: () =>
      new Promise<Login>((r) => {
        answer = r;
      }),
  });
  const recording = quit.record();
  quit.clear();
  answer(A);
  await recording;
  expect(existsSync(join(dir, "machine", PERSON_QUIT_FILE))).toBe(false);
});
