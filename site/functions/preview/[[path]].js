// The friends' packages and their page: /preview/<code>/<file>, read from the private R2 bucket at
// the same key; /preview/<code>/ is its index.html, served only as the signed files.json names it.
// The code is 32 hex characters, given only to the friends; anything else, or a file not there, is
// a plain 404 that says nothing of what exists.
// Never listed, never cached, never indexed.

import { notFound, SIGNING_KEYS, serveSigned } from "../../lib/signed-files.js";

const TYPES = {
  ".sh": "text/plain; charset=utf-8",
  ".ps1": "text/plain; charset=utf-8",
  ".tar.gz": "application/gzip",
  ".zip": "application/zip",
  ".sha256": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
};

// _headers covers the site's own files, not what a function returns, so the page brings its own;
// no referrer, so its link never leaves in a request for the feedback form.
const PAGE_HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
};

/** @param {{ request: Request, params: { path?: string[] }, env: { PACKAGES: any } }} context */
async function serve({ request, params, env }, signingKeys) {
  const parts = (params.path ?? []).filter(Boolean);
  // /preview/ itself goes to the friends' page, made public on 23 October 2026. Which code it
  // goes to is kept in R2 (preview/landing), not here, so a new link needs no deploy.
  if (parts.length === 0) {
    const landing = (await (await env.PACKAGES.get("preview/landing"))?.text())?.trim() ?? "";
    if (!/^[0-9a-f]{32}$/.test(landing)) return notFound();
    return new Response(null, {
      status: 302,
      headers: { Location: `/preview/${landing}/`, "Cache-Control": "no-store" },
    });
  }
  if (parts.length === 1 && /^[0-9a-f]{32}$/.test(parts[0])) {
    const url = new URL(request.url);
    if (!url.pathname.endsWith("/")) {
      return new Response(null, { status: 301, headers: { Location: `${url.pathname}/`, "Cache-Control": "no-store" } });
    }
    parts.push("index.html");
  }
  if (parts.length !== 2) return notFound();
  const [code, file] = parts;
  if (!/^[0-9a-f]{32}$/.test(code) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file)) return notFound();
  // Everything here waits on the folder's signed files.json being in force, the page included.
  const answer = await serveSigned({ request, env }, `preview/${code}/`, file, signingKeys, TYPES, {
    listed: true,
  });
  if (!file.endsWith(".html") || answer.status !== 200) return answer;
  for (const [name, value] of Object.entries(PAGE_HEADERS)) answer.headers.set(name, value);
  return answer;
}

// Tests use generated keys; the deployed entry points always use the pinned release public keys.
export const createPreviewHandler = (signingKeys) => (context) => serve(context, signingKeys);
export const onRequestGet = createPreviewHandler(SIGNING_KEYS);
export const onRequestHead = onRequestGet;
