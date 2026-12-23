import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Records } from "@pompom/core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { cookie, fileKey, SESSION_LIFE_MS, Sessions, sha256Hex } from "./auth.ts";

let dir: string;
let records: Records;
let now = 1_000_000;
const clock = () => now;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-auth-"));
  records = new Records(dir);
  now = 1_000_000;
});
afterEach(() => {
  records.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a code works once, and only within two minutes", () => {
  const s = new Sessions(records, clock);
  const code = s.newCode();
  expect(code.length).toBeGreaterThanOrEqual(43);
  expect(s.exchange(code)).toBeDefined();
  expect(s.exchange(code)).toBeUndefined();
  const late = s.newCode();
  now += 2 * 60 * 1000 + 1;
  expect(s.exchange(late)).toBeUndefined();
  expect(s.exchange("")).toBeUndefined();
});

test("a session needs the cookie and the right second part, and only hashes are stored", () => {
  const s = new Sessions(records, clock);
  const c = s.exchange(s.newCode());
  if (!c) throw new Error("no session");
  expect(s.check(c.cookie, c.header, "header")).toBeDefined();
  const key = fileKey(sha256Hex(c.file), "Attachments/a.png");
  expect(s.check(c.cookie, key, "file", "Attachments/a.png")).toBeDefined();
  expect(s.check(c.cookie, key, "file", "Attachments/b.png")).toBeUndefined();
  expect(s.check(c.cookie, c.file, "file", "Attachments/a.png")).toBeUndefined();
  expect(s.check(c.cookie, c.file, "header")).toBeUndefined();
  expect(s.check(c.cookie, c.header, "file", "Attachments/a.png")).toBeUndefined();
  expect(s.check(c.cookie, undefined, "header")).toBeUndefined();
  expect(s.check(undefined, c.header, "header")).toBeUndefined();
  const stored = JSON.stringify(records.db.prepare("select * from browser_sessions").all());
  for (const secret of [c.cookie, c.header, c.file]) expect(stored).not.toContain(secret);
});

test("a session ends after 30 days unused, and survives a restart until then", () => {
  const s = new Sessions(records, clock);
  const c = s.exchange(s.newCode());
  if (!c) throw new Error("no session");
  const id = s.check(c.cookie, c.header, "header") as string;
  now += SESSION_LIFE_MS - 1000;
  expect(new Sessions(records, clock).check(c.cookie, c.header, "header")).toBe(id);
  now += SESSION_LIFE_MS - 1000;
  expect(s.current(id)).toBe(true);
  now += SESSION_LIFE_MS + 1;
  expect(s.current(id)).toBe(false);
  expect(s.check(c.cookie, c.header, "header")).toBeUndefined();
});

test("clearing signs every browser out", () => {
  const s = new Sessions(records, clock);
  const c = s.exchange(s.newCode());
  if (!c) throw new Error("no session");
  s.clear();
  expect(s.check(c.cookie, c.header, "header")).toBeUndefined();
});

test("cookies are read by exact name", () => {
  expect(cookie("a=1; pompom_session_9=x; b=2", "pompom_session_9")).toBe("x");
  expect(cookie("pompom_session_99=x", "pompom_session_9")).toBeUndefined();
  expect(cookie(undefined, "a")).toBeUndefined();
});

test("a code carries the server's landing place and browser, once (step 3)", () => {
  const s = new Sessions(records, clock);
  const code = s.newCode({ landing: "#/opened/aaaaaaaaaaaa/README.md", browser: "safari" });
  const c = s.exchange(code);
  if (!c) throw new Error("no session");
  expect(c.landing).toBe("#/opened/aaaaaaaaaaaa/README.md");
  expect(s.exchange(code)).toBeUndefined();
  const id = s.check(c.cookie, c.header, "header") as string;
  // Kept in the session's row, so a restarted server still knows which browser to raise.
  expect(new Sessions(records, clock).browserOf(id)).toBe("safari");
  const plain = s.exchange(s.newCode());
  expect(plain && "landing" in plain).toBe(false);
  expect(s.browserOf(s.check(plain?.cookie, plain?.header, "header") as string)).toBeUndefined();
});

test("a browser name that is not a plain word is never kept or returned", () => {
  const s = new Sessions(records, clock);
  const c = s.exchange(s.newCode({ browser: "/Applications/Evil.app" }));
  if (!c) throw new Error("no session");
  const id = s.check(c.cookie, c.header, "header") as string;
  expect(s.browserOf(id)).toBeUndefined();
  // A row written by another program (the cache is this user's to write) is checked on reading.
  records.db
    .prepare("update browser_sessions set browser = ? where cookie_hash = ?")
    .run("../x y", id);
  expect(s.browserOf(id)).toBeUndefined();
});

test("sessions made before step 3 gain the browser column and keep working", () => {
  records.db.exec(
    "create table browser_sessions (cookie_hash text primary key, header_hash text not null, file_hash text not null, created integer not null, last_used integer not null)",
  );
  records.db
    .prepare("insert into browser_sessions values (?, ?, ?, ?, ?)")
    .run(sha256Hex("c"), sha256Hex("h"), sha256Hex("f"), now, now);
  const s = new Sessions(records, clock);
  const id = s.check("c", "h", "header") as string;
  expect(id).toBeDefined();
  expect(s.browserOf(id)).toBeUndefined();
});

test("Pompom's app window is remembered as signed in while its session is current (11 November 2026)", () => {
  const s = new Sessions(records, clock);
  expect(s.appSignedIn()).toBe(false);
  const c = s.exchange(s.newCode());
  if (!c) throw new Error("no session");
  const id = s.check(c.cookie, c.header, "header") as string;
  expect(s.appSignedIn()).toBe(false);
  s.sawApp(id);
  // Kept in the session's row, so a restarted server still knows.
  expect(new Sessions(records, clock).appSignedIn()).toBe(true);
  // Signed out (every browser), or the session run out: no longer.
  now += SESSION_LIFE_MS + 1;
  expect(s.appSignedIn()).toBe(false);
  now = 1_000_000;
  s.forgetApp();
  // It connected signed out (its cookies cleared): forgotten, the session itself kept.
  expect(s.appSignedIn()).toBe(false);
  expect(s.current(id)).toBe(true);
  s.sawApp(id);
  expect(s.appSignedIn()).toBe(true);
  s.clear();
  expect(s.appSignedIn()).toBe(false);
});

test("the installed app's own browser is known from its newest current session, when the server opened it (Codex)", () => {
  const s = new Sessions(records, clock);
  expect(s.appBrowser()).toBeUndefined();
  const sign = (browser?: string) => {
    const c = s.exchange(s.newCode(browser === undefined ? {} : { browser }));
    if (!c) throw new Error("no session");
    return s.check(c.cookie, c.header, "header") as string;
  };
  const unnamed = sign();
  s.sawApp(unnamed);
  expect(s.appBrowser()).toBeUndefined();
  const chrome = sign("chrome");
  const edge = sign("edge");
  s.sawApp(edge);
  expect(s.appBrowser()).toBe("edge");
  now += 1;
  s.sawApp(chrome);
  expect(s.appBrowser()).toBe("chrome");
  now += SESSION_LIFE_MS + 2;
  expect(s.appBrowser()).toBeUndefined();
  now = 1_000_000;
  s.forgetApp();
  expect(s.appBrowser()).toBeUndefined();
});

test("a window code works once, within 10 seconds, only from a body and while its copy is live", () => {
  const s = new Sessions(records, clock);
  s.setLiveGeneration(3);
  // In an address: refused, and used up.
  const inAddress = s.newWindowCode(3);
  expect(s.exchange(inAddress)).toBeUndefined();
  expect(s.exchange(inAddress, { body: true })).toBeUndefined();
  const code = s.newWindowCode(3);
  const c = s.exchange(code, { body: true });
  expect(c).toMatchObject({ window: true });
  expect(s.exchange(code, { body: true })).toBeUndefined();
  // In the window only once its sign-in is answered (2.8).
  expect(s.hasWindowSession(3)).toBe(false);
  s.confirmWindowSessionFrom(code);
  expect(s.hasWindowSession(3)).toBe(true);
  const late = s.newWindowCode(3);
  now += 10_001;
  expect(s.exchange(late, { body: true })).toBeUndefined();
  // Another generation's code: refused.
  expect(s.exchange(s.newWindowCode(2), { body: true })).toBeUndefined();
});

test("a window session is known to be in the window only once answered or used, by a server that adopts the copy too (Fable, 2.8)", () => {
  const s = new Sessions(records, clock);
  s.setLiveGeneration(5);
  // Exchanged, then the server ends before the window's answer: the adopting server's own
  // memory has no code, only the row.
  const c = s.exchange(s.newWindowCode(5), { body: true }) as { cookie: string; header: string };
  const adopter = new Sessions(records, clock);
  expect(adopter.hasWindowSession(5)).toBe(false);
  // The window uses it: it holds the cookie after all.
  expect(adopter.check(c.cookie, c.header, "header")).toBeDefined();
  expect(adopter.hasWindowSession(5)).toBe(true);
  expect(new Sessions(records, clock).hasWindowSession(5)).toBe(true);
  // A browser's session used is never a window's.
  const b = s.exchange(s.newCode()) as { cookie: string; header: string };
  expect(s.check(b.cookie, b.header, "header")).toBeDefined();
  expect(s.hasWindowSession(5)).toBe(true);
  expect(s.endGeneration(5)).toHaveLength(1);
  expect(s.hasWindowSession(5)).toBe(false);
});

test("a new window code cancels the unused one, never a browser's link made between", () => {
  const s = new Sessions(records, clock);
  s.setLiveGeneration(1);
  const first = s.newWindowCode(1);
  const link = s.newCode();
  const second = s.newWindowCode(1);
  expect(s.exchange(first, { body: true })).toBeUndefined();
  expect(s.exchange(link)).toBeDefined();
  expect(s.exchange(second, { body: true })).toMatchObject({ window: true });
});

test("ending a generation cancels its codes and ends its window sessions only", () => {
  const s = new Sessions(records, clock);
  s.setLiveGeneration(1);
  const browser = s.exchange(s.newCode()) as { cookie: string; header: string };
  const win = s.exchange(s.newWindowCode(1), { body: true }) as { cookie: string; header: string };
  const pending = s.newWindowCode(1);
  const ended = s.endGeneration(1);
  expect(ended).toEqual([sha256Hex(win.cookie)]);
  expect(s.check(win.cookie, win.header, "header")).toBeUndefined();
  expect(s.check(browser.cookie, browser.header, "header")).toBeDefined();
  // A code redeemed late, after its copy ended: refused, even were the generation live again.
  expect(s.exchange(pending, { body: true })).toBeUndefined();
  const again = s.newWindowCode(1);
  expect(s.exchange(again, { body: true })).toBeUndefined();
});

test("window sessions left from before are ended at a start; end ends one session", () => {
  const s = new Sessions(records, clock);
  s.setLiveGeneration(7);
  const win = s.exchange(s.newWindowCode(7), { body: true }) as { cookie: string; header: string };
  const browser = s.exchange(s.newCode()) as { cookie: string; header: string };
  const after = new Sessions(records, clock);
  expect(after.endWindowSessions()).toEqual([sha256Hex(win.cookie)]);
  expect(after.check(win.cookie, win.header, "header")).toBeUndefined();
  const id = after.check(browser.cookie, browser.header, "header") as string;
  expect(after.end(id)).toBe(true);
  expect(after.check(browser.cookie, browser.header, "header")).toBeUndefined();
  expect(after.end(id)).toBe(false);
});

test("a window copy's session is known as one, a browser's never (2.5)", () => {
  const s = new Sessions(records, clock);
  s.setLiveGeneration(4);
  const win = s.exchange(s.newWindowCode(4), { body: true }) as { cookie: string };
  const browser = s.exchange(s.newCode()) as { cookie: string };
  expect(s.isWindow(sha256Hex(win.cookie))).toBe(true);
  expect(s.isWindow(sha256Hex(browser.cookie))).toBe(false);
  expect(s.isWindow("none")).toBe(false);
});

test("a window sign-in is judged by its own code's session, and ending it ends no other (Codex recheck)", () => {
  const s = new Sessions(records, clock);
  s.setLiveGeneration(5);
  const first = s.newWindowCode(5);
  const a = s.exchange(first, { body: true }) as { cookie: string; header: string };
  const second = s.newWindowCode(5);
  const b = s.exchange(second, { body: true }) as { cookie: string; header: string };
  expect(s.windowSessionFrom(first)).toBe(sha256Hex(a.cookie));
  expect(s.windowSessionFrom(second)).toBe(sha256Hex(b.cookie));
  // The first attempt said it failed (replaced): its session goes, the second's stays.
  expect(s.endWindowSessionFrom(first)).toEqual([sha256Hex(a.cookie)]);
  expect(s.check(a.cookie, a.header, "header")).toBeUndefined();
  expect(s.check(b.cookie, b.header, "header")).toBeDefined();
  expect(s.windowSessionFrom(first)).toBeUndefined();
  // A code that made nothing, or one unknown, ends nothing.
  expect(s.endWindowSessionFrom(s.newWindowCode(5))).toEqual([]);
  expect(s.endWindowSessionFrom("unknown")).toEqual([]);
});

// Codex recheck (19 November 2026): a window signed out under its copy loses its sessions and any
// code not yet redeemed, so a sign-in under way cannot make a session after the loss (3.9).
test("ending a generation's window sessions cancels its codes too, never a browser's link", () => {
  const s = new Sessions(records, clock);
  s.setLiveGeneration(7);
  const pending = s.newWindowCode(7);
  const link = s.newCode();
  s.endWindowSessionsOf(7);
  expect(s.exchange(pending, { body: true })).toBeUndefined();
  expect(s.exchange(link)).toBeDefined();
  // A code made after it still works: the copy is signed in again with a new one.
  expect(s.exchange(s.newWindowCode(7), { body: true })).toMatchObject({ window: true });
});
