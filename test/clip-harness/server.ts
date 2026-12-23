/**
 * The harness's throwaway servers (docs/clip-bookmark-plan.md, section 8): a stand-in for Pompom
 * (the prototype clip window, a sign-in cookie, the clip call) on `localhost`, and the fixture
 * pages on `127.0.0.1` (the site) and `[::1]` (another site, for frames). Loopback only.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { extract } from "../../packages/core/src/capture/extract.ts";
import { bookmarkScript } from "./bookmark.ts";
import { fixturePage, MARKER } from "./fixtures.ts";
import { clipWindowPage } from "./window.ts";

export const INSTALLATION = "harness-installation-1";
const CALL_LIMIT = 16 * 1024 * 1024;

export interface Received {
  url: string;
  base: string;
  title: string;
  selection: string;
  htmlBytes: number;
  part: boolean;
  article: { ok: boolean; chars: number; marker: boolean; message?: string };
}

export interface Harness {
  pompom: string;
  site: string;
  other: string;
  dead: string;
  received: Received[];
  statusCalls: { cookie: boolean }[];
  close(): Promise<void>;
}

function listen(handler: http.RequestListener): Promise<{ port: number; close(): Promise<void> }> {
  return new Promise((resolve) => {
    const v4 = http.createServer(handler);
    v4.listen(0, "127.0.0.1", () => {
      const port = (v4.address() as AddressInfo).port;
      const v6 = http.createServer(handler);
      v6.listen(port, "::1", () =>
        resolve({
          port,
          close: () =>
            Promise.all([v4, v6].map((s) => new Promise<void>((r) => s.close(() => r())))).then(
              () => undefined,
            ),
        }),
      );
    });
  });
}

function readLimited(req: http.IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        req.destroy();
        resolve(null);
      } else parts.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(parts)));
    req.on("error", () => resolve(null));
  });
}

function signedIn(req: http.IncomingMessage): boolean {
  return /(?:^|;\s*)sid=ok(?:;|$)/.test(req.headers.cookie ?? "");
}

export async function startHarness(): Promise<Harness> {
  const received: Received[] = [];
  const statusCalls: { cookie: boolean }[] = [];
  const origins = { pompom: "", site: "", other: "", dead: "" };

  const pompom = await listen(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/login") {
      res.writeHead(200, {
        "set-cookie": "sid=ok; Path=/; HttpOnly; SameSite=Strict",
        "content-type": "text/html; charset=utf-8",
      });
      // Tells a waiting clip window in this browser that someone signed in (plan section 4).
      return res.end(
        `<!doctype html><title>Signed in</title><script>localStorage.setItem("pompom-signed-in", String(Date.now()));</script>Signed in`,
      );
    }
    if (path === "/api/status") {
      statusCalls.push({ cookie: signedIn(req) });
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(JSON.stringify({ signedIn: signedIn(req) }));
    }
    if (path === "/api/clip" && req.method === "POST") {
      if (!signedIn(req)) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: false, message: "Signed out" }));
      }
      const body = await readLimited(req, CALL_LIMIT);
      if (!body) {
        res.writeHead(413, { "content-type": "application/json", connection: "close" });
        return res.end(JSON.stringify({ ok: false, message: "Too large" }));
      }
      const d = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      const html = typeof d.html === "string" ? d.html : "";
      let article: Received["article"] = {
        ok: false,
        chars: 0,
        marker: false,
        message: "part page",
      };
      if (html) {
        const a = await extract({ html, url: String(d.base ?? d.url) });
        article = a.ok
          ? { ok: true, chars: a.markdown.length, marker: a.markdown.includes(MARKER) }
          : { ok: false, chars: 0, marker: false, message: a.message };
      }
      received.push({
        url: String(d.url),
        base: String(d.base),
        title: String(d.title),
        selection: String(d.selection),
        htmlBytes: Buffer.byteLength(html),
        part: d.part === true,
        article,
      });
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (path.startsWith("/fx/")) {
      const page = fixturePage(path.slice(4), origins);
      if (page) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...page.headers });
        return res.end(page.html);
      }
    }
    if (path === "/" || path === "/elsewhere") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      return res.end(clipWindowPage(INSTALLATION));
    }
    res.writeHead(404).end();
  });
  origins.pompom = `http://localhost:${pompom.port}`;

  // A port nothing listens on, for "Pompom is not running".
  const gone = await listen((_q, r) => r.end());
  origins.dead = `http://localhost:${gone.port}`;
  await gone.close();

  const site = await listen((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const script = (o: string, i: string) => {
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
      res.end(bookmarkScript(o, i));
    };
    if (path === "/bookmark.js") return script(origins.pompom, INSTALLATION);
    if (path === "/bookmark-other.js") return script(origins.pompom, "another-installation");
    if (path === "/bookmark-dead.js") return script(origins.dead, INSTALLATION);
    if (path.startsWith("/fx/")) {
      const page = fixturePage(path.slice(4), origins);
      if (page) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...page.headers });
        return res.end(page.html);
      }
    }
    res.writeHead(404).end();
  });
  origins.site = `http://127.0.0.1:${site.port}`;
  origins.other = `http://[::1]:${site.port}`;

  return {
    ...origins,
    received,
    statusCalls,
    close: async () => {
      await pompom.close();
      await site.close();
    },
  };
}
