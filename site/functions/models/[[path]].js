// The embedding models' files: related notes' e5-small (docs/related-notes-plan.md, section 4) and
// search by meaning's bge-m3 (docs/search-by-meaning-plan.md, section 4), read from the private R2
// bucket at the same key: /models/<model>/<first 16 of its SHA-256>/<file>. Only the exact files
// named here, at their exact size, are served: anything else is a plain 404 that says nothing of what
// exists. Streamed, with their length, never cached, never indexed. A single `Range` of bytes is
// answered with 206 and its `Content-Range`, so a broken download continues where it ended; a range
// past the end is 416; any other range is ignored and the whole file sent. Pompom checks each file's
// whole hash itself; the size check here keeps a wrong upload from being served.
const FILES = {
  "e5-small-q8/4d24e2bc01a44795/model_int8.onnx": {
    size: 118054593,
    type: "application/octet-stream",
  },
  "e5-small-q8/0b44a9d7b51c3c62/tokenizer.json": {
    size: 17082730,
    type: "application/json",
  },
  "e5-small-q8/a1d6bc8734a6f635/tokenizer_config.json": {
    size: 443,
    type: "application/json",
  },
  "bge-m3-q8/a206e10e995aa2a8/model_int8.onnx": {
    size: 568456694,
    type: "application/octet-stream",
  },
  "bge-m3-q8/6710678b12670bc4/tokenizer.json": {
    size: 17082821,
    type: "application/json",
  },
  "bge-m3-q8/7e4c1cc848840aec/tokenizer_config.json": {
    size: 1173,
    type: "application/json",
  },
};

/**
 * One range of bytes, `bytes=a-` or `bytes=a-b`: { offset, length }, "past" when it starts at or past
 * the end, or undefined for no range or any other form (then the whole file is sent).
 * @param {string | null} header @param {number} size
 */
function rangeOf(header, size) {
  const m = header ? /^bytes=(\d{1,15})-(\d{0,15})$/.exec(header.trim()) : null;
  if (!m) return undefined;
  const start = Number(m[1]);
  if (start >= size) return "past";
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (end < start) return undefined;
  return { offset: start, length: end - start + 1 };
}

const notFound = () =>
  new Response("Not found.\n", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });

/** @param {{ request: Request, params: { path?: string[] }, env: { PACKAGES: any } }} context */
async function serve({ request, params, env }) {
  const path = (params.path ?? []).join("/");
  const file = Object.hasOwn(FILES, path) ? FILES[path] : undefined;
  if (!file) return notFound();
  const key = `models/${path}`;
  const common = {
    "Content-Type": file.type,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
  };
  const range = request.method === "HEAD" ? undefined : rangeOf(request.headers.get("range"), file.size);
  if (range) {
    const head = await env.PACKAGES.head(key);
    if (!head || head.size !== file.size) return notFound();
    if (range === "past")
      return new Response(null, {
        status: 416,
        headers: { ...common, "Content-Range": `bytes */${file.size}` },
      });
    const part = await env.PACKAGES.get(key, { range });
    if (!part || part.size !== file.size) return notFound();
    return new Response(part.body, {
      status: 206,
      headers: {
        ...common,
        "Content-Length": String(range.length),
        "Content-Range": `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`,
        ETag: part.httpEtag,
      },
    });
  }
  const object =
    request.method === "HEAD" ? await env.PACKAGES.head(key) : await env.PACKAGES.get(key);
  if (!object || object.size !== file.size) return notFound();
  return new Response(request.method === "HEAD" ? null : object.body, {
    headers: { ...common, "Content-Length": String(object.size), ETag: object.httpEtag },
  });
}

export const onRequestGet = serve;
export const onRequestHead = serve;
