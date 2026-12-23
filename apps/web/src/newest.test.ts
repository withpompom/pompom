import { expect, test } from "vitest";
import { newest } from "./newest.ts";

const later = <T>() => {
  let settle!: { ok: (v: T) => void; fail: (e: unknown) => void };
  const p = new Promise<T>((ok, fail) => {
    settle = { ok, fail };
  });
  return { p, ...settle };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

test("an older read answered after a newer one is dropped; the newer one's answer arrives", async () => {
  const only = newest();
  const seen: string[] = [];
  const old = later<string>();
  const fresh = later<string>();
  void only(old.p).then((v) => seen.push(v));
  void only(fresh.p).then((v) => seen.push(v));
  fresh.ok("new");
  await tick();
  old.ok("old");
  await tick();
  expect(seen).toEqual(["new"]);
});

test("an older read's failure is dropped too, and the newest one's failure arrives", async () => {
  const only = newest();
  const failed: unknown[] = [];
  const old = later<string>();
  const fresh = later<string>();
  void only(old.p).catch((e) => failed.push(e));
  void only(fresh.p).catch((e) => failed.push(e));
  old.fail("old");
  fresh.fail("new");
  await tick();
  expect(failed).toEqual(["new"]);
});

test("each run is its own: two reads of different things never drop each other", async () => {
  const a = newest();
  const b = newest();
  const seen: string[] = [];
  void a(Promise.resolve("a")).then((v) => seen.push(v));
  void b(Promise.resolve("b")).then((v) => seen.push(v));
  await tick();
  expect(seen.sort()).toEqual(["a", "b"]);
});
