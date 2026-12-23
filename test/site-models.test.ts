// The site's route for the model's files (site/functions/models): only the exact files Pompom asks
// for, at their exact size, streamed with their length; anything else a plain 404.
import { describe, expect, it } from "vitest";
import { BGE_M3, E5_SMALL, modelUrlOf } from "../packages/core/src/related/model.ts";
// @ts-expect-error: the site's function is plain JavaScript.
import { onRequestGet, onRequestHead } from "../site/functions/models/[[path]].js";

const stored = new Map<string, { size: number }>();
/** The ranges the bucket was asked for. */
const ranges: unknown[] = [];
const env = {
  PACKAGES: {
    get: async (key: string, o2?: { range?: unknown }) => {
      const o = stored.get(key);
      ranges.push(o2?.range);
      return o && { size: o.size, httpEtag: '"e"', body: new ReadableStream() };
    },
    head: async (key: string) => {
      const o = stored.get(key);
      return o && { size: o.size, httpEtag: '"e"' };
    },
  },
};
const ask = (path: string, method = "GET", range?: string) =>
  (method === "HEAD" ? onRequestHead : onRequestGet)({
    request: new Request(`https://withpompom.com/models/${path}`, {
      method,
      headers: range ? { range } : {},
    }),
    params: { path: path.split("/") },
    env,
  }) as Promise<Response>;

describe("the site's model route", () => {
  it("serves each file Pompom asks for, at the address it asks, with its length and no caching", async () => {
    for (const [model, name, f] of [E5_SMALL, BGE_M3].flatMap((m) =>
      Object.entries(m.files).map(([n, f]) => [m, n, f] as const),
    )) {
      const path = new URL(modelUrlOf(model, name)).pathname.replace(/^\/models\//, "");
      stored.set(`models/${path}`, { size: f.size });
      const r = await ask(path);
      expect([name, r.status]).toEqual([name, 200]);
      expect(r.headers.get("content-length")).toBe(String(f.size));
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("content-encoding")).toBeNull();
      expect((await ask(path, "HEAD")).status).toBe(200);
    }
  });
  it("answers 404 for anything else, and for a file of the wrong size", async () => {
    const path = new URL(modelUrlOf(E5_SMALL, "tokenizer.json")).pathname.replace(
      /^\/models\//,
      "",
    );
    for (const other of [
      "",
      "e5-small-q8",
      "e5-small-q8/x/tokenizer.json",
      `${path}/..`,
      "../preview/x",
    ])
      expect([other, (await ask(other)).status]).toEqual([other, 404]);
    stored.set(`models/${path}`, { size: 5 });
    expect((await ask(path)).status).toBe(404);
  });

  it("continues a file from a range: 206 with the rest, 416 past the end, the whole file otherwise", async () => {
    const name = "model_int8.onnx";
    const size = (BGE_M3.files[name] as { size: number }).size;
    const path = new URL(modelUrlOf(BGE_M3, name)).pathname.replace(/^\/models\//, "");
    stored.set(`models/${path}`, { size });
    ranges.length = 0;
    const rest = await ask(path, "GET", "bytes=1000-");
    expect(rest.status).toBe(206);
    expect(rest.headers.get("content-length")).toBe(String(size - 1000));
    expect(rest.headers.get("content-range")).toBe(`bytes 1000-${size - 1}/${size}`);
    expect(ranges).toEqual([{ offset: 1000, length: size - 1000 }]);
    const some = await ask(path, "GET", "bytes=0-9");
    expect([some.status, some.headers.get("content-range")]).toEqual([206, `bytes 0-9/${size}`]);
    const past = await ask(path, "GET", `bytes=${size}-`);
    expect([past.status, past.headers.get("content-range")]).toEqual([416, `bytes */${size}`]);
    for (const other of ["bytes=0-1,5-9", "bytes=-500", "items=0-", "bytes=9-3"]) {
      const whole = await ask(path, "GET", other);
      expect([other, whole.status, whole.headers.get("content-length")]).toEqual([
        other,
        200,
        String(size),
      ]);
    }
    // A wrong upload is not served, in part either.
    stored.set(`models/${path}`, { size: 5 });
    expect((await ask(path, "GET", "bytes=1000-")).status).toBe(404);
  });
});
