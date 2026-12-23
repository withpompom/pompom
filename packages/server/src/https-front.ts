// HTTPS per user, at the port (docs/https-plan.md, section 2). One port, and the first byte of each
// connection decides: TLS (a handshake starts with 22) goes to the HTTPS server, anything else to a
// plain-HTTP side that only says where Pompom went. Limits for every state a connection can be in,
// so no one can hold state open without end: another account can make Pompom slow, never leak.

import type { Server as HttpServer, IncomingMessage, ServerResponse } from "node:http";
import type { Server as HttpsServer } from "node:https";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { DRAFT_KEY_SOURCE } from "@pompom/core/draft-keys";

/** How many connections may be in each state at once, and for how long. */
export const LIMITS = {
  /** Waiting for their first byte. */
  waiting: 32,
  waitingMs: 5_000,
  /** In a TLS handshake. */
  handshakes: 64,
  handshakeMs: 10_000,
  /** On the plain side: a request, its answer, then closed. */
  plain: 16,
  plainMs: 5_000,
  /**
   * Past the handshake, on the TLS side: at most this many at once, leaving room for handshakes,
   * and each must send its first request's headers within `firstRequestMs`. Then Node's own
   * limits for a listening server: the headers of each request within `headersMs`, the whole
   * request within `requestMs`, and idle between requests for at most `keepAliveMs`.
   */
  secure: 192,
  firstRequestMs: 10_000,
  headersMs: 10_000,
  requestMs: 120_000,
  keepAliveMs: 5_000,
  /** All connections, of every kind. */
  all: 256,
};
export type Limits = typeof LIMITS;

/** What is in each state now, for tests. */
export interface FrontCounts {
  all: number;
  waiting: number;
  handshakes: number;
  plain: number;
  /** Past the handshake, on the TLS side. */
  secure: number;
}

/**
 * The handler for each new connection at the port, for every socket the server listens on (both
 * loopbacks, held or bound). Past a limit, a new connection is closed at once.
 */
export function splitFront(
  tls: HttpsServer,
  plain: HttpServer,
  limits: Limits = LIMITS,
): { onConnection: (socket: Socket) => void; counts: FrontCounts; closeAll: () => void } {
  const counts: FrontCounts = { all: 0, waiting: 0, handshakes: 0, plain: 0, secure: 0 };
  /** Every connection open now, so stopping closes them all. */
  const open = new Set<Socket>();
  /** Raw sockets still in a handshake, so each is counted out once. */
  const shaking = new Set<Socket>();
  const handshakeDone = (raw: Socket | undefined) => {
    if (raw && shaking.delete(raw)) counts.handshakes--;
  };
  // A TLS socket keeps the connection it wraps as its parent.
  const parentOf = (s: unknown) => (s as { _parent?: Socket })._parent;
  // Node checks a request's headers and whole time only on a server that listens, from the moment
  // it does; this one is handed its connections instead, so the checks are started here, with the
  // limits above (Codex, review 1).
  tls.headersTimeout = limits.headersMs;
  tls.requestTimeout = limits.requestMs;
  tls.keepAliveTimeout = limits.keepAliveMs;
  tls.emit("listening");
  /** Connections past the handshake that have not yet sent a whole first request. */
  const firstRequest = new WeakMap<object, NodeJS.Timeout>();
  const requestCame = (s: object) => {
    clearTimeout(firstRequest.get(s));
    firstRequest.delete(s);
  };
  tls.on("request", (req: IncomingMessage) => requestCame(req.socket));
  tls.on("upgrade", (req: IncomingMessage) => requestCame(req.socket));
  tls.on("secureConnection", (s) => {
    handshakeDone(parentOf(s));
    if (counts.secure >= limits.secure) return void s.destroy();
    counts.secure++;
    const t = setTimeout(() => s.destroy(), limits.firstRequestMs);
    t.unref();
    firstRequest.set(s, t);
    s.once("close", () => {
      counts.secure--;
      requestCame(s);
    });
  });
  tls.on("tlsClientError", (_e, s) => {
    handshakeDone(parentOf(s));
    s.destroy();
  });

  const onConnection = (socket: Socket) => {
    if (counts.all >= limits.all || counts.waiting >= limits.waiting) {
      socket.destroy();
      return;
    }
    counts.all++;
    counts.waiting++;
    open.add(socket);
    let waiting = true;
    const stopWaiting = () => {
      if (!waiting) return;
      waiting = false;
      counts.waiting--;
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      stopWaiting();
      socket.destroy();
    }, limits.waitingMs);
    timer.unref();
    socket.once("close", () => {
      stopWaiting();
      handshakeDone(socket);
      counts.all--;
      open.delete(socket);
    });
    socket.on("error", () => socket.destroy());
    const onReadable = () => {
      const first = socket.read(1) as Buffer | null;
      if (first === null) {
        socket.once("readable", onReadable);
        return;
      }
      stopWaiting();
      socket.unshift(first);
      if (first[0] === 22) {
        if (counts.handshakes >= limits.handshakes) return void socket.destroy();
        counts.handshakes++;
        shaking.add(socket);
        tls.emit("connection", socket);
      } else {
        if (counts.plain >= limits.plain) return void socket.destroy();
        counts.plain++;
        // The whole exchange within its time, and closed after the answer.
        const cut = setTimeout(() => socket.destroy(), limits.plainMs);
        cut.unref();
        socket.once("close", () => {
          counts.plain--;
          clearTimeout(cut);
        });
        plain.emit("connection", socket);
      }
    };
    socket.once("readable", onReadable);
  };
  const closeAll = () => {
    for (const s of open) s.destroy();
  };
  return { onConnection, counts, closeAll };
}

const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const page = (body: string) => `<!doctype html><meta charset="utf-8"><title>Pompom has moved</title>
<meta name="referrer" content="no-referrer">
<body style="font:17px/1.5 system-ui;margin:3em auto;max-width:36em;padding:0 1em">
${body}`;

/**
 * The path a bookmark to the old address keeps at the new one (docs/windows-https-plan.md, section
 * 6): taken from the request alone, only a plain path of Pompom's own (no `//` start, no `..`
 * part, nothing but the characters a path may hold), else the start page. Never a query: a
 * token there is refused before this.
 */
export function keptPath(path: string): string {
  if (!/^\/[A-Za-z0-9\-._~%!$'()*+,;=:@/]*$/.test(path) || path.startsWith("//")) return "/";
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return "/";
  }
  if (decoded.split(/[\\/]/).some((part) => part === ".." || part === ".")) return "/";
  if (/^[\\/]{2}/.test(decoded)) return "/";
  return path;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The moved page: where Pompom went, as a link, and never to go past a certificate warning. */
export const movedPage = (to: string, path = "/") => {
  const here = escapeHtml(`${to}${keptPath(path)}`);
  return page(`<h1 style="font-size:1.4em">Pompom has moved to <a href="${here}">${here}</a></h1>
<p>Pompom now uses HTTPS, so no other account on this computer can pose as it. Open the address above, and replace your bookmarks to Pompom and make the installed app again from there.</p>
<p><strong>If you ever see a certificate warning at Pompom's address, do not go past it.</strong> Something else is posing as Pompom: close the tab and run <code>pompom doctor</code> in Terminal.</p>
<div id="kept" hidden><p>This old address still keeps words that were not saved. Save them as a file on this computer before anything else; nothing is sent anywhere.</p>
<p><button id="save" type="button">Save them as a file</button></p>
<p id="after" hidden>Once the file is saved, forget them here, so nothing posing as Pompom at this old address can read them later. <button id="forget" type="button">Forget them here</button></p></div>
<p id="forgot" hidden>Forgotten here. The file you saved keeps them.</p>
<script src="/moved.js"></script>`);
};

/**
 * The moved page's one script: it finds words this old address still keeps in the browser that were
 * never saved (every draft name the editor has used, from the one pattern it writes by:
 * `@pompom/core/draft-keys`, so each editor's own copy is offered, two of one note included) and
 * offers them as a file. It reads this browser's storage only, and sends nothing anywhere.
 */
export const MOVED_SCRIPT = `(() => {
  const KEY = new RegExp(${JSON.stringify(DRAFT_KEY_SOURCE)});
  // Read when asked, never kept from the page's loading (Codex: words a tab saved after the page
  // opened were left out of the file, then forgotten).
  const read = () => {
    const out = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const m = k && KEY.exec(k);
        if (!m) continue;
        const raw = localStorage.getItem(k) || "";
        let text = raw;
        try {
          const d = JSON.parse(raw);
          if (d && typeof d.text === "string") text = d.text;
        } catch {}
        if (text.trim()) out.push({ k, path: m[2], raw, text });
      }
    } catch {}
    return out;
  };
  // Shown whenever words are kept here, also ones another tab at this old address keeps after
  // this page opened (a storage event from that tab, and a re-read every two seconds in case the
  // event never comes); never hidden while any are kept.
  let saved = [];
  // Words not in the last file saved (new, or changed since): the file must be saved again before
  // anything is forgotten, so the Forget step and its message go until then (Codex).
  const unsaved = (now) => now.filter((e) => !saved.some((s) => s.k === e.k && s.raw === e.raw));
  const show = () => {
    const now = read();
    if (!now.length) {
      // Another tab may have taken the last of them: nothing is offered then.
      document.getElementById("kept").hidden = true;
      return;
    }
    document.getElementById("kept").hidden = false;
    document.getElementById("forgot").hidden = true;
    if (unsaved(now).length) document.getElementById("after").hidden = true;
  };
  document.getElementById("save").addEventListener("click", () => {
    const now = read();
    if (!now.length) return;
    saved = now;
    // Two copies of one note (two tabs, or a copy offered back and one typed since) are both kept,
    // the second and later named as copies, so no words are dropped from the file.
    const seen = {};
    const text = saved
      .map((e) => {
        seen[e.path] = (seen[e.path] || 0) + 1;
        const name = seen[e.path] > 1 ? e.path + " (copy " + seen[e.path] + ")" : e.path;
        return "# " + name + "\\n\\n" + e.text + "\\n";
      })
      .join("\\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
    a.download = "Pompom unsaved notes.md";
    a.click();
    document.getElementById("after").hidden = false;
  });
  // Offered only once the file has been asked for; only what went into it is forgotten, and only
  // if it has not changed since, so newer words are never lost.
  document.getElementById("forget").addEventListener("click", () => {
    try {
      for (const e of saved) if (localStorage.getItem(e.k) === e.raw) localStorage.removeItem(e.k);
    } catch {}
    // "Forgotten here" only when nothing is left; words kept since are offered to save again.
    saved = [];
    const left = read().length > 0;
    document.getElementById("kept").hidden = !left;
    document.getElementById("after").hidden = true;
    document.getElementById("forgot").hidden = left;
  });
  show();
  try {
    addEventListener("storage", show);
  } catch {}
  setInterval(show, 2000);
})();
`;

/** The clip bookmark's old address: made again from Settings, never followed on. */
export const CLIP_NOTICE =
  page(`<h1 style="font-size:1.4em">Pompom's clip bookmark has a new address</h1>
<p>Make it again from Pompom's Settings. Nothing was clipped.</p>`);

/** The fixed answer to an API request at the old address: the web app moves the whole page. */
export const MOVED_JSON = JSON.stringify({
  error: { code: "moved", message: "Pompom has moved to HTTPS. Reload the page." },
});

/**
 * The plain-HTTP side: it gives out no note, session or anything stored, keeps nothing, and turns
 * away a token and an upgrade. `origin` gives Pompom's HTTPS address, fixed, never taken from the request.
 * `tokenSeen` is told of a request's Authorization before anything else, so a connected app's
 * token seen here cancels its app (Windows HTTPS plan, section 7); it is refused either way.
 */
export function movedHandler(
  origin: () => string,
  tokenSeen: (authorization: string) => void = () => {},
) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    const send = (
      status: number,
      type: string,
      body: string,
      extra: Record<string, string> = {},
    ) => {
      res.writeHead(status, {
        "Content-Type": type,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": PAGE_CSP,
        Connection: "close",
        ...extra,
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    // Whatever it carried is not looked at, let alone kept.
    req.resume();
    const authorization = req.headers.authorization;
    if (authorization !== undefined) {
      try {
        tokenSeen(authorization);
      } catch {
        // Refused below whatever the lookup did.
      }
    }
    if (authorization !== undefined || /[?&](code|token|k)=/.test(req.url ?? ""))
      return send(
        403,
        "application/json",
        JSON.stringify({
          error: { code: "refused", message: "Pompom takes no token over plain HTTP." },
        }),
      );
    // The signed-out page's Open Pompom here too: an old tab is answered moved and reloads.
    if (/^\/(api|guest|file|ws)(\/|$)/.test(path) || path === "/signin/open")
      return send(410, "application/json; charset=utf-8", MOVED_JSON);
    if (req.method !== "GET" && req.method !== "HEAD")
      return send(405, "text/plain; charset=utf-8", "Pompom has moved to HTTPS.", { Allow: "GET" });
    if (path === "/moved.js") return send(200, "text/javascript; charset=utf-8", MOVED_SCRIPT);
    if (/^\/clip(\/|$)/.test(path)) return send(200, "text/html; charset=utf-8", CLIP_NOTICE);
    return send(200, "text/html; charset=utf-8", movedPage(origin(), path));
  };
}

/** The plain side turns every upgrade away. */
export function refuseUpgrade(_req: IncomingMessage, socket: Duplex) {
  socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  socket.destroy();
}
