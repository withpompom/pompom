import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { guestBodyLimit } from "./server.ts";

describe.each(["content-length", "chunked"])("guest bodies with %s", (framing) => {
  it.each([
    ["client/connect", 16 * 1024],
    ["context", 16 * 1024 * 1024],
    ["note/add", 16 * 1024 * 1024],
    ["unknown", 16 * 1024],
  ] as const)("limits /guest/%s at %i bytes before parsing", async (command, limit) => {
    const parsed = vi.fn();
    const app = new Hono();
    app.post("/guest/*", guestBodyLimit);
    app.post("/guest/*", async (c) => {
      parsed(await c.req.json());
      return c.json({ accepted: true });
    });
    const post = (bytes: Uint8Array) => {
      let offset = 0;
      const body =
        framing === "content-length"
          ? bytes
          : new ReadableStream({
              pull(controller) {
                if (offset === bytes.length) {
                  controller.close();
                  return;
                }
                // No declared length, and the boundary falls across chunks, as in a slow upload.
                const end = Math.min(offset + 4093, bytes.length);
                controller.enqueue(bytes.slice(offset, end));
                offset = end;
              },
            });
      return app.request(`/guest/${command}`, {
        method: "POST",
        body,
        duplex: "half",
        headers: {
          "content-type": "application/json",
          ...(framing === "content-length" ? { "content-length": String(bytes.length) } : {}),
        },
      });
    };
    // Chinese takes three UTF-8 bytes per character: enforce bytes, not JS string length.
    const json = JSON.stringify({ name: "测试", scope: "read" });
    const exact = new TextEncoder().encode(json + " ".repeat(limit - Buffer.byteLength(json)));
    expect(exact.length).toBe(limit);
    expect((await post(exact)).status).toBe(200);
    expect(parsed).toHaveBeenCalledExactlyOnceWith({ name: "测试", scope: "read" });
    parsed.mockClear();
    const over = new Uint8Array(limit + 1);
    over.set(exact);
    over[limit] = 32;
    const response = await post(over);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: { code: "usage", message: "Too large" } });
    expect(parsed).not.toHaveBeenCalled();
  });
});

describe("a capture reached around its admission", () => {
  it("is not served, spelled with %20 or as words", async () => {
    const parsed = vi.fn();
    const app = new Hono();
    app.post("/guest/*", guestBodyLimit);
    app.post("/guest/*", async (c) => {
      parsed(await c.req.json());
      return c.json({ received: true });
    });
    const r = await app.request("/guest/capture%20submit", {
      method: "POST",
      body: JSON.stringify({ kind: "text", text: "x" }),
      headers: { "content-type": "application/json" },
    });
    expect(r.status).toBe(404);
    expect(parsed).not.toHaveBeenCalled();
  });
});
