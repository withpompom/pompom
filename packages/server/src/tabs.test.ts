import { expect, test } from "vitest";
import { Tabs } from "./tabs.ts";

const socket = (name: string) => ({ name });

test("the tab used last is the most recently focused, of those signed in with an open feed", () => {
  let now = 1000;
  const tabs = new Tabs<{ name: string }>(() => now);
  const a = socket("a");
  const b = socket("b");
  const a2 = socket("a2");
  const signedIn = new Set(["s1", "s2"]);
  const open = new Set([a, b, a2]);
  const last = () =>
    tabs.last(
      (s) => signedIn.has(s),
      (s) => open.has(s),
    );
  expect(last()).toBeUndefined();
  tabs.said(a, "s1", "A", { focused: true, hidden: false });
  now = 2000;
  tabs.said(b, "s2", "B", { focused: true, hidden: false });
  expect(last()).toEqual({ session: "s2", hidden: false, app: false, socket: b });
  // Pompom installed as an app says so; the flag is kept with the tab.
  tabs.said(b, "s2", "B", { app: true });
  expect(last()?.app).toBe(true);
  tabs.said(b, "s2", "B", { app: "yes" } as object);
  expect(last()?.app).toBe(true);
  tabs.said(b, "s2", "B", { app: false });
  expect(last()?.app).toBe(false);
  // Losing the focus, or saying something else, changes nothing; gaining it again does.
  now = 3000;
  tabs.said(b, "s2", "B", { focused: false });
  tabs.said(a, "s1", "A", { unsaved: true } as object);
  expect(last()?.socket).toBe(b);
  tabs.said(a, "s1", "A", { focused: true });
  expect(last()?.socket).toBe(a);
  // Hidden is kept as last said.
  tabs.said(a, "s1", "A", { hidden: true });
  expect(last()).toMatchObject({ session: "s1", hidden: true });
  // A tab with a second feed is reached through one still open.
  tabs.said(a2, "s1", "A", {});
  open.delete(a);
  expect(last()?.socket).toBe(a2);
  // A tab with no feed open is passed over, and forgotten once all have closed; one signed out is
  // passed over too.
  tabs.closed(a2);
  expect(last()?.socket).toBe(b);
  tabs.closed(a);
  open.add(a);
  expect(last()?.socket).toBe(b);
  signedIn.delete("s2");
  expect(last()).toBeUndefined();
});

test("of tabs that never had the focus, the one that spoke last", () => {
  let now = 1;
  const tabs = new Tabs<{ name: string }>(() => now);
  const a = socket("a");
  const b = socket("b");
  tabs.said(a, "s", "A", {});
  now = 2;
  tabs.said(b, "s", "B", {});
  now = 3;
  tabs.said(a, "s", "A", { focused: "yes" } as object);
  const last = tabs.last(
    () => true,
    () => true,
  );
  // "yes" is not true: A has still never had the focus, but spoke last.
  expect(last?.socket).toBe(a);
});
