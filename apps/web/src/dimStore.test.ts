import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { name: string; resolve(v: unknown): void; reject(e: unknown): void }[] = [];
vi.mock("./api.ts", () => ({
  onChange: () => () => {},
  call: (name: string) =>
    new Promise((resolve, reject) => {
      calls.push({ name, resolve, reject });
    }),
}));

let store: typeof import("./dimStore.ts");
beforeEach(async () => {
  calls.length = 0;
  vi.resetModules();
  store = await import("./dimStore.ts");
});
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("dimStore", () => {
  it("rolls back to the last confirmed value when two saves in flight both fail", async () => {
    const a = store.setDim(true);
    const b = store.setDim(false);
    expect(store.dimOn()).toBe(false);
    await tick();
    // One at a time: only the first is out.
    expect(calls.length).toBe(1);
    calls[0]?.reject(new Error("no"));
    await tick();
    expect(calls.length).toBe(2);
    calls[1]?.reject(new Error("no"));
    await Promise.all([a, b]);
    // Never back to the optimistic "on" of the first: the vault never confirmed it.
    expect(store.dimOn()).toBe(false);
  });

  it("keeps a later save's value when an earlier one fails", async () => {
    const a = store.setDim(true);
    const b = store.setDim(false);
    await tick();
    calls[0]?.reject(new Error("no"));
    await tick();
    calls[1]?.resolve({});
    await Promise.all([a, b]);
    expect(store.dimOn()).toBe(false);
    const c = store.setDim(true);
    await tick();
    calls[2]?.resolve({});
    await c;
    const d = store.setDim(false);
    await tick();
    calls[3]?.reject(new Error("no"));
    await d;
    expect(store.dimOn()).toBe(true);
  });

  it("drops an older read that answers after a newer save", async () => {
    const read = store.loadDim();
    await tick();
    expect(calls[0]?.name).toBe("settings show");
    const save = store.setDim(true);
    // The read answers late, with the value from before the save.
    calls[0]?.resolve({ settings: { dim_the_rest: "off" } });
    await read;
    expect(store.dimOn()).toBe(true);
    await tick();
    calls[1]?.resolve({});
    await save;
    expect(store.dimOn()).toBe(true);
  });

  it("drops a read superseded by a newer read", async () => {
    const first = store.loadDim();
    await tick();
    const second = store.loadDim();
    await tick();
    calls[1]?.resolve({ settings: { dim_the_rest: "on" } });
    await second;
    calls[0]?.resolve({ settings: { dim_the_rest: "off" } });
    await first;
    expect(store.dimOn()).toBe(true);
  });
});
