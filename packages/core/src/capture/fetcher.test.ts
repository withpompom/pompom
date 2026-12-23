import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type NetworkInterfaceInfo, tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { readOutbound } from "../outbound/log.ts";
import { normal, onOwnNetwork, publicAddress } from "./address.ts";
import {
  Clip,
  type FetchRefused,
  fetchable,
  HeadWatch,
  headEnded,
  LIMITS,
  secretInAddress,
  TITLE_LIMITS,
  withoutTracking,
} from "./fetcher.ts";

describe("where a page's head really ends (ultrareview)", () => {
  test("a real </head> ends it; </header> and </heading> do not", () => {
    expect(headEnded("<html><head><title>a</title></head><body>")).toBe(true);
    expect(headEnded("<head>\n</head >")).toBe(true);
    expect(headEnded("<head><header></header><heading></heading><title>t")).toBe(false);
  });

  test("one inside a script, a style, a comment or the title does not", () => {
    const s = "<head><script>var x = '</head>';</script>";
    expect(headEnded(s)).toBe(false);
    expect(headEnded(`${s}<title>T</title></head>`)).toBe(true);
    expect(headEnded("<head><style>a::after{content:'</head>'}</style>")).toBe(false);
    expect(headEnded("<head><!-- </head> --><title>")).toBe(false);
    expect(headEnded("<head><title>About </head> tags</title>")).toBe(false);
    // A script not closed yet: still reading.
    expect(headEnded("<head><script>let a = 1; </head>")).toBe(false);
  });

  test("fed a byte at a time, it finds the same end, and a closer cut in two (Fable review)", () => {
    const page =
      "<head><!--> <script>x='</head>'</scr" + "ipt><!---><title>a</head> b</title></head><body>";
    const w = new HeadWatch();
    let at = -1;
    for (let i = 0; i < page.length; i++) if (w.feed(page[i] as string)) at = at < 0 ? i : at;
    expect(at).toBe(page.indexOf("</head><body>") + "</head".length);
    // "<!-->" closes at once, as browsers read it: the </head> after it counts.
    expect(headEnded("<head><!--></head>")).toBe(true);
  });

  test("read tag by tag: an end tag's name whole, quoted values, comments ended by --!> (Codex review)", () => {
    expect(headEnded('<head><script>const s="</scriptx></head>";')).toBe(false);
    expect(headEnded('<head><meta content="</head>"><title>t')).toBe(false);
    expect(headEnded('<head><meta content="<script>"><title>a</title></head>')).toBe(true);
    expect(headEnded("<head><!-- c --!><title>a</title></head>")).toBe(true);
    expect(headEnded("<head><template><template></template></template></head>")).toBe(true);
    // The same fed a byte at a time.
    for (const page of [
      '<head><meta content="<script>"><title>a</title></head>',
      "<head><!-- c --!><title>a</title></head>",
    ]) {
      const w = new HeadWatch();
      expect(
        [...page].some((c) => w.feed(c)),
        page,
      ).toBe(true);
    }
  });

  test("a long tag keeps its place, and a tag's name is read whole (Codex recheck)", () => {
    const long = `<head><script data-x="${"a".repeat(10_000)}">var s = "</head>";</script><title>t</title></head>`;
    expect(headEnded(long.slice(0, long.indexOf("<title>")))).toBe(false);
    expect(headEnded(long)).toBe(true);
    expect(headEnded("<head></head:extra><title>t</title>")).toBe(false);
    // Twelve 8 KB attributes fed a byte at a time: each byte read about once.
    const tag = `<head><meta ${Array.from({ length: 12 }, (_, i) => `a${i}="${"x".repeat(8000)}"`).join(" ")}></head>`;
    const w = new HeadWatch();
    const started = performance.now();
    let ended = false;
    for (const c of tag) ended = w.feed(c) || ended;
    expect(ended).toBe(true);
    // Read once, it takes about 0.1 s on a Mac and 0.5 to 0.6 s on the cloud Linux VM; read again with
    // every byte, it would take many seconds. The limit tells the two apart on a slow machine too.
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("knows the head's own <title>, never one in a script or a comment, however the pieces split it (Codex review, 16 November 2026)", () => {
    const fed = (pieces: string[]) => {
      const w = new HeadWatch();
      const ended = pieces.map((p) => w.feed(p)).some(Boolean);
      return [ended, w.titled];
    };
    expect(fed(['<html><head><script>"<title>Fake</title>"</script></head>'])).toEqual([
      true,
      false,
    ]);
    expect(fed(["<html><head><!-- <title>Fake</title> --></head>"])).toEqual([true, false]);
    expect(fed(["<html><head><title>Real</t", "it", "le>", "</head>"])).toEqual([true, true]);
    expect(fed(["<html><head><ti", "tle>Real</title></head>"])).toEqual([true, true]);
  });

  test("a page sent a few bytes at a time is scanned once, not again with every piece", () => {
    const w = new HeadWatch();
    const piece = "<meta name=a content=b>".repeat(4);
    const started = performance.now();
    // About 1 MB in 92-byte pieces; rescanning from the start each time took seconds.
    for (let i = 0; i < 11_000; i++) w.feed(piece);
    expect(w.feed("</head>")).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("the addresses the fetcher connects to", () => {
  test("never this Mac, the local network or a special range, in IPv4", () => {
    for (const a of [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.0.8",
      "192.0.2.1",
      "192.88.99.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.51.100.7",
      "203.0.113.9",
      "224.0.0.1",
      "239.255.255.250",
      "240.0.0.1",
      "255.255.255.255",
    ])
      expect(publicAddress(a), a).toBe(false);
    for (const a of ["1.1.1.1", "93.184.216.34", "8.8.8.8", "172.32.0.1", "100.128.0.1"])
      expect(publicAddress(a), a).toBe(true);
  });

  test("in IPv6, only global unicast, nothing special and nothing with an IPv4 inside", () => {
    for (const a of [
      "::",
      "::1",
      "0:0:0:0:0:0:0:1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::127.0.0.1",
      "64:ff9b::7f00:1",
      "64:ff9b:1::1",
      "100::1",
      "2001::1",
      "2001:0:4136:e378::1",
      "2001:db8::1",
      "2002:7f00:1::1",
      "3fff::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fec0::1",
      "ff02::1",
    ])
      expect(publicAddress(a), a).toBe(false);
    for (const a of ["2606:4700:4700::1111", "2a00:1450:4009:81f::200e", "2001:4860:4860::8888"])
      expect(publicAddress(a), a).toBe(true);
  });

  test("names and odd written forms are not addresses: they are looked up, never trusted", () => {
    for (const a of ["localhost", "2130706433", "0x7f000001", "017700000001", "127.1", ""])
      expect(publicAddress(a), a).toBe(false);
    expect(normal("::1")).toBe(normal("0:0:0:0:0:0:0:1"));
    expect(normal("FE80::1%en0")).toBe(normal("fe80::1"));
  });

  test("only http and https, on their own ports or one above 1023, with no name or password", () => {
    expect(fetchable(new URL("https://example.com/a"))).toBeNull();
    expect(fetchable(new URL("http://example.com:8080/a"))).toBeNull();
    expect(fetchable(new URL("ftp://example.com/a"))).not.toBeNull();
    expect(fetchable(new URL("file:///etc/passwd"))).not.toBeNull();
    expect(fetchable(new URL("https://example.com:22/"))).not.toBeNull();
    expect(fetchable(new URL("https://me:secret@example.com/"))).not.toBeNull();
  });
});

describe("the networks this computer is on (security card S3)", () => {
  const one =
    (family: "IPv4" | "IPv6", address: string, netmask: string, internal = false) =>
    () => ({
      en0: [
        {
          family,
          address,
          netmask,
          cidr: null,
          mac: "00:00:00:00:00:00",
          internal,
          ...(family === "IPv6" ? { scopeid: 0 } : {}),
        } as NetworkInterfaceInfo,
      ],
    });
  test("inside the network, and nothing just outside it", () => {
    const v4 = one("IPv4", "130.88.1.20", "255.255.0.0");
    expect(onOwnNetwork("130.88.255.1", v4)).toBe(true);
    expect(onOwnNetwork("130.89.0.1", v4)).toBe(false);
    const v6 = one("IPv6", "2a02:1234:5678:9abc::abcd", "ffff:ffff:ffff:ffff::");
    expect(onOwnNetwork("2a02:1234:5678:9abc:ffff::1", v6)).toBe(true);
    expect(onOwnNetwork("2a02:1234:5678:9abd::1", v6)).toBe(false);
  });
  test("IPv6 at /64 or wider: a /128 widened, a /48 kept", () => {
    const narrow = one(
      "IPv6",
      "2a02:1234:5678:9abc::abcd",
      "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    );
    expect(onOwnNetwork("2a02:1234:5678:9abc::1", narrow)).toBe(true);
    const wide = one("IPv6", "2a02:1234:5678:9abc::abcd", "ffff:ffff:ffff::");
    expect(onOwnNetwork("2a02:1234:5678:ffff::1", wide)).toBe(true);
    expect(onOwnNetwork("2a02:1234:5679::1", wide)).toBe(false);
  });
  test("a wide mask is kept, one that is not contiguous counts as it is (Codex review)", () => {
    const wide = one("IPv4", "130.88.1.20", "254.0.0.0");
    expect(onOwnNetwork("131.1.2.3", wide)).toBe(true);
    expect(onOwnNetwork("132.1.2.3", wide)).toBe(false);
    const odd = one("IPv4", "130.88.1.20", "255.255.0.255");
    expect(onOwnNetwork("130.88.7.20", odd)).toBe(true);
    expect(onOwnNetwork("130.88.7.21", odd)).toBe(false);
    // An IPv6 mask of its last half only is taken as given, never widened to everything.
    const low6 = one("IPv6", "2a02:1234:5678:9abc::1234", "::ffff:ffff:ffff:ffff");
    expect(onOwnNetwork("2a03:abcd:5678:9abc::1234", low6)).toBe(true);
    expect(onOwnNetwork("2a03:abcd:5678:9abc::1235", low6)).toBe(false);
  });
  test("a mask of nothing names no network: the address alone, or its /64", () => {
    const none = one("IPv4", "130.88.1.20", "0.0.0.0");
    expect(onOwnNetwork("93.184.216.34", none)).toBe(false);
    expect(onOwnNetwork("130.88.1.20", none)).toBe(true);
    const none6 = one("IPv6", "2a02:1234:5678:9abc::abcd", "::");
    expect(onOwnNetwork("2606:4700::1", none6)).toBe(false);
    expect(onOwnNetwork("2a02:1234:5678:9abc::1", none6)).toBe(true);
  });
  test("each kind with its own: an IPv4-compatible IPv6 interface refuses no IPv4 address (Codex review)", () => {
    // A tunnel's ::192.168.1.20/96 is ::/64 once widened; as one BlockList it matched every IPv4.
    const sit = one("IPv6", "::192.168.1.20", "ffff:ffff:ffff:ffff:ffff:ffff::");
    expect(onOwnNetwork("93.184.216.34", sit)).toBe(false);
    expect(onOwnNetwork("2606:4700::1", sit)).toBe(false);
    const v4 = one("IPv4", "130.88.1.20", "255.255.0.0");
    expect(onOwnNetwork("2a02:1234:5678:9abc::1", v4)).toBe(false);
  });
  test("internal interfaces and words that are not addresses count for nothing", () => {
    const lo = one("IPv4", "130.88.1.20", "255.255.0.0", true);
    expect(onOwnNetwork("130.88.7.7", lo)).toBe(false);
    expect(onOwnNetwork("neighbour.test", one("IPv4", "130.88.1.20", "255.255.0.0"))).toBe(false);
  });
});

describe("addresses that may carry a secret, and tracking", () => {
  test("tracking parameters go, the rest stays", () => {
    expect(
      withoutTracking("https://example.com/post?utm_source=x&utm_medium=y&fbclid=abc&page=2"),
    ).toBe("https://example.com/post?page=2");
    expect(withoutTracking("https://example.com/post?gclid=1")).toBe("https://example.com/post");
  });

  test("a query, a fragment or a long random part defaults the clip to private, with the reason", () => {
    expect(secretInAddress("https://en.wikipedia.org/wiki/Hamster")).toBeNull();
    // A Chinese title's percent codes are its words, not a key.
    expect(secretInAddress("https://zh.wikipedia.org/wiki/仓鼠")).toBeNull();
    expect(secretInAddress("https://zh.wikipedia.org/wiki/%E4%BB%93%E9%BC%A0")).toBeNull();
    expect(secretInAddress("https://example.com/post?utm_source=x")).toBeNull();
    expect(
      secretInAddress("https://medium.com/@someone/how-to-keep-a-hamster-happy-3f9a1c2b7d4e"),
    ).toBeNull();
    expect(secretInAddress("https://arxiv.org/abs/2401.12345")).toBeNull();
    expect(secretInAddress("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toMatch(/query/);
    expect(secretInAddress("https://example.com/reset#token=abc")).toMatch(/after #/);
    expect(
      secretInAddress("https://docs.google.com/document/d/1AbCdEfGh2IjKlMnOpQ3rStUvWxYz456/edit"),
    ).toMatch(/random/);
    expect(secretInAddress("https://www.notion.so/Plans-1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6")).toMatch(
      /random/,
    );
  });
});

describe("fetching, against a server of the test's own", () => {
  let server: Server;
  let badClosed = false;
  let slowAsked = 0;
  let port = 0;
  let dropped = 0;
  let served = 0;
  let splitWritten = false;
  const log = { dir: mkdtempSync(join(tmpdir(), "pompom-fetcher-log-")), kind: "clip" as const };
  afterAll(() => rmSync(log.dir, { recursive: true, force: true }));
  const big = Buffer.alloc(LIMITS.pageBytes + 10, 97);
  beforeAll(async () => {
    server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      served++;
      if (u.pathname === "/long") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(
          `<html><head><title>Long</title></head><body>${"x".repeat(600 * 1024)}</body></html>`,
        );
        return;
      }
      if (u.pathname === "/body-title") {
        res.writeHead(200, { "content-type": "text/html" });
        res.write(`<html><head><script>${"z".repeat(300 * 1024)}</script></head><body>`);
        setTimeout(() => {
          res.end(
            `<svg><title>Logo</title></svg>${"w".repeat(200 * 1024)}<title>In the body</title>${"v".repeat(400 * 1024)}</body></html>`,
          );
        }, 20);
        return;
      }
      if (u.pathname === "/script-title") {
        res.writeHead(200, { "content-type": "text/html" });
        res.write('<html><head><script>"<title>Fake</title>"</script></head>');
        setTimeout(() => res.end("<body><title>Real</title></body></html>"), 20);
        return;
      }
      if (u.pathname === "/title-pieces") {
        res.writeHead(200, { "content-type": "text/html" });
        const pieces = ["<html><head><title>Real</t", "it", "le>", "</head>"];
        let i = 0;
        const next = () => {
          if (i < pieces.length) {
            res.write(pieces[i++]);
            setTimeout(next, 20);
          } else res.write(`<body>${"q".repeat(64 * 1024)}`); // and never ends
        };
        next();
        return;
      }
      if (u.pathname === "/no-head") {
        res.writeHead(200, { "content-type": "text/html", "content-length": String(1400 * 1024) });
        res.end(`<title>Big</title>${"y".repeat(1400 * 1024 - 18)}`);
        return;
      }
      if (u.pathname === "/split-head") {
        res.writeHead(200, { "content-type": "text/html" });
        res.write("<html><head><title>Split</title></he");
        setTimeout(() => {
          res.write("ad><body>");
          splitWritten = true;
          // Held open: a read that stopped at the head does not wait for this.
        }, 50);
        return;
      }
      if (u.pathname === "/drop-once" && dropped++ === 0) {
        req.socket.destroy();
      } else if (u.pathname === "/page" || u.pathname === "/drop-once") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><title>Hi</title><p>Hello</p></html>");
      } else if (u.pathname === "/hop") {
        res.writeHead(302, { location: "/page" });
        res.end();
      } else if (u.pathname === "/to-private") {
        res.writeHead(302, { location: "http://inside.test/page" });
        res.end();
      } else if (u.pathname === "/to-neighbour") {
        res.writeHead(302, { location: "http://[2a02:1234:5678:9abc::1]/page" });
        res.end();
      } else if (u.pathname === "/loop") {
        res.writeHead(302, { location: "/loop" });
        res.end();
      } else if (u.pathname === "/big") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(big);
      } else if (u.pathname === "/bomb") {
        // Small on the wire, past the limit once opened.
        res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
        res.end(gzipSync(Buffer.alloc(LIMITS.pageBytes * 2, 0)));
      } else if (u.pathname === "/bad-gzip") {
        res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
        res.write(Buffer.from("not gzip at all, and more to come"));
        req.socket.once("close", () => {
          badClosed = true;
        });
      } else if (u.pathname.startsWith("/cut-")) {
        // Compressed, its length said, and the connection closed cleanly partway.
        const how = { gzip: gzipSync, deflate: deflateSync, br: brotliCompressSync };
        const coding = u.pathname.slice("/cut-".length) as keyof typeof how;
        const whole = how[coding](Buffer.from(`<p>${randomBytes(60_000).toString("hex")}`));
        res.writeHead(200, {
          "content-type": "text/html",
          "content-encoding": coding,
          "content-length": String(whole.length),
        });
        res.write(whole.subarray(0, 20_000), () => setTimeout(() => res.socket?.end(), 50));
      } else if (u.pathname.startsWith("/after-")) {
        // A whole compressed page with more bytes after it, then the reply's end or a cut.
        const [, coding, end] = /^\/after-(\w+)-(\w+)$/.exec(u.pathname) as unknown as [
          string,
          "gzip" | "deflate" | "br",
          string,
        ];
        const how = { gzip: gzipSync, deflate: deflateSync, br: brotliCompressSync };
        res.writeHead(200, { "content-type": "text/html", "content-encoding": coding });
        if (end === "huge") {
          res.end(Buffer.concat([deflateSync(Buffer.from("x")), Buffer.alloc(400_000)]));
          return;
        }
        const page = how[coding](Buffer.from("<p>whole</p>"));
        if (end === "together") {
          res.end(Buffer.concat([page, Buffer.alloc(40_000)]));
          return;
        }
        res.write(page);
        setTimeout(() => {
          res.write(Buffer.alloc(40_000));
          setTimeout(() => (end === "end" ? res.end() : res.socket?.end()), 50);
        }, 50);
      } else if (u.pathname === "/empty-blocks") {
        // A deflate stream's head, then empty stored blocks for as long as they are read.
        res.writeHead(200, { "content-type": "text/html", "content-encoding": "deflate" });
        res.write(Buffer.from([0x78, 0x01]));
        const blocks = Buffer.alloc(50_000, Buffer.from([0, 0, 0, 0xff, 0xff]));
        const more = setInterval(() => res.write(blocks), 20);
        res.on("close", () => clearInterval(more));
      } else if (u.pathname === "/slow") {
        slowAsked++;
        res.writeHead(200, { "content-type": "text/html" });
        res.write("<p>");
      } else if (u.pathname === "/busy" || u.pathname === "/down") {
        res.writeHead(u.pathname === "/busy" ? 429 : 503);
        res.end();
      } else if (u.pathname === "/signin") {
        res.writeHead(401);
        res.end();
      } else if (u.pathname === "/headers") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(req.headers));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  /** A clip that resolves the test's names to its own server, and lets only that through. */
  const clip = () =>
    new Clip({
      log,
      resolve: async (host) =>
        host === "site.test"
          ? [{ address: "127.0.0.1", family: 4 }]
          : host === "inside.test"
            ? [{ address: "10.0.0.5", family: 4 }]
            : host === "mixed.test"
              ? [
                  { address: "127.0.0.1", family: 4 },
                  { address: "192.168.1.1", family: 4 },
                ]
              : [],
      allowed: (a) => a === "127.0.0.1",
      own: new Set(),
    });
  const at = (path: string, host = "site.test") => `http://${host}:${port}${path}`;
  const refused = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return (e as FetchRefused).reason;
    }
    return "fetched";
  };

  test("a page, following a redirect, with every address on the way kept", async () => {
    const got = await clip().page(at("/hop"));
    expect(got.status).toBe(200);
    expect(got.type).toMatch(/text\/html/);
    expect(got.body.toString()).toContain("Hello");
    expect(got.chain).toEqual([at("/hop"), at("/page")]);
  });

  test("a redirect to the local network, too many redirects, a name with a private address among others", async () => {
    expect(await refused(clip().page(at("/to-private")))).toBe("address");
    expect(await refused(clip().page(at("/loop")))).toBe("blocked");
    expect(await refused(clip().page(at("/page", "mixed.test")))).toBe("address");
    expect(await refused(clip().page(at("/page", "nowhere.test")))).toBe("network");
  });

  test("this Mac's own address is refused though the rule would let it through", async () => {
    const mine = new Clip({
      log,
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      allowed: () => true,
      own: new Set([normal("127.0.0.1")]),
    });
    expect(await refused(mine.page(at("/page")))).toBe("address");
  });

  test("a neighbour on this computer's own network is refused, directly and by redirect (security card S3)", async () => {
    // A home network's IPv6 /64 and a public IPv4 /16, as an outside interface reports them.
    const interfaces = () => ({
      en0: [
        {
          family: "IPv6" as const,
          address: "2a02:1234:5678:9abc::abcd",
          netmask: "ffff:ffff:ffff:ffff::",
          cidr: "2a02:1234:5678:9abc::abcd/64",
          mac: "00:00:00:00:00:00",
          internal: false,
          scopeid: 0,
        },
        {
          family: "IPv4" as const,
          address: "130.88.1.20",
          netmask: "255.255.0.0",
          cidr: "130.88.1.20/16",
          mac: "00:00:00:00:00:00",
          internal: false,
        },
      ],
    });
    const near = (address: string, family: 4 | 6) =>
      new Clip({ log, resolve: async () => [{ address, family }], own: new Set(), interfaces });
    expect(await refused(near("2a02:1234:5678:9abc::1", 6).page("http://neighbour.test/"))).toBe(
      "address",
    );
    expect(await refused(near("130.88.7.7", 4).page("http://neighbour.test/"))).toBe("address");
    // A redirect from a page Pompom may fetch to the neighbour, written as an address.
    const hop = new Clip({
      log,
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      allowed: (a) => a === "127.0.0.1" || a.startsWith("2a02:"),
      own: new Set(),
      interfaces,
    });
    expect(await refused(hop.page(at("/to-neighbour")))).toBe("address");
  });

  test("a network joined while the request waits for its turn counts (security card S3)", async () => {
    // Four clips hold every place, so the neighbour's request waits in line. Nothing is near at its
    // look-up; the neighbour's network is joined while it waits, before a place frees.
    const holding = [clip(), clip(), clip(), clip()];
    const held = holding.map((c) => c.page(at("/slow")).catch(() => null));
    let near = false;
    let reads = 0;
    const interfaces = () => {
      reads++;
      return near
        ? {
            en0: [
              {
                family: "IPv4" as const,
                address: "130.88.1.20",
                netmask: "255.255.0.0",
                cidr: "130.88.1.20/16",
                mac: "00:00:00:00:00:00",
                internal: false,
              },
            ],
          }
        : {};
    };
    const late = new Clip({
      log,
      resolve: async () => [{ address: "130.88.7.7", family: 4 }],
      own: new Set(),
      interfaces,
    });
    const answer = refused(late.page("http://neighbour.test/"));
    try {
      // Checked at the look-up, then in line.
      while (reads === 0) await new Promise((r) => setTimeout(r, 5));
      near = true;
      holding[0]?.stop();
      expect(await answer).toBe("address");
    } finally {
      late.stop();
      for (const c of holding) c.stop();
      await Promise.all([...held, answer.catch(() => null)]);
    }
  });

  test("too large, as sent or once opened, and too slow", async () => {
    expect(await refused(clip().page(at("/big")))).toBe("too-large");
    expect(await refused(clip().page(at("/bomb")))).toBe("too-large");
    const started = Date.now();
    const slow = new Clip({
      log,
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      allowed: (a) => a === "127.0.0.1",
      own: new Set(),
    });
    const stopping = setTimeout(() => slow.stop(), 500);
    expect(["slow", "network"]).toContain(await refused(slow.page(at("/slow"))));
    clearTimeout(stopping);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 30_000);

  test("a look-up that never answers is stopped with the clip; bad compressed data closes its connection", async () => {
    const hung = new Clip({
      log,
      resolve: () => new Promise(() => {}),
      allowed: () => true,
      own: new Set(),
    });
    const started = Date.now();
    const stopping = setTimeout(() => hung.stop(), 300);
    expect(await refused(hung.page(at("/page")))).toBe("network");
    clearTimeout(stopping);
    expect(Date.now() - started).toBeLessThan(3_000);
    // The server's end of a page whose gzip is broken is closed, not left waiting for its limit.
    badClosed = false;
    expect(await refused(clip().page(at("/bad-gzip")))).toBe("network");
    await expect.poll(() => badClosed, { timeout: 2_000 }).toBe(true);
  }, 30_000);

  test("compressed pages cut off partway are refused at once and give their places back", async () => {
    const started = Date.now();
    // One more than the four places, so with a place kept the next page could not be read either.
    const cut = ["gzip", "deflate", "br", "gzip", "br"];
    expect(await Promise.all(cut.map((c) => refused(clip().page(at(`/cut-${c}`)))))).toEqual(
      cut.map(() => "network"),
    );
    expect(await refused(clip().page(at("/page")))).toBe("fetched");
    expect(Date.now() - started).toBeLessThan(10_000);
    // Every one of the four places is back: four pages that never end are all asked for at once.
    const before = slowAsked;
    const holders = Array.from({ length: LIMITS.atOnce }, clip);
    const held = holders.map((h) => refused(h.page(at("/slow"))));
    try {
      await expect.poll(() => slowAsked - before, { timeout: 5_000 }).toBe(LIMITS.atOnce);
    } finally {
      for (const h of holders) h.stop();
      await Promise.all(held);
    }
  }, 30_000);

  test("a compressed page done before its reply is whole only when the reply ends (Codex review)", async () => {
    for (const coding of ["gzip", "deflate", "br"]) {
      expect(await refused(clip().page(at(`/after-${coding}-cut`))), coding).toBe("network");
      // Bytes after the compressed part are not the page's: a server that sends some is read as before.
      if (coding !== "gzip")
        expect(await refused(clip().page(at(`/after-${coding}-end`))), coding).toBe("fetched");
    }
  }, 30_000);

  test("bytes after a compressed page count to its limit, sent with it or after it (Codex review)", async () => {
    for (const coding of ["deflate", "br"])
      for (const sent of ["together", "end"]) {
        const path = at(`/after-${coding}-${sent}`);
        expect(await refused(clip().icon(path, 32_000)), path).toBe("too-large");
        expect(await refused(clip().icon(path, 64_000)), path).toBe("fetched");
      }
    // A refused one is charged to its clip as well: one clip cannot ask for such pages for ever.
    const one = new Clip({
      log,
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      allowed: (a) => a === "127.0.0.1",
      own: new Set(),
      budget: "icon",
    });
    const answers: string[] = [];
    for (let i = 0; i < 2; i++)
      answers.push(await refused(one.icon(at("/after-deflate-huge"), 150_000)));
    answers.push(await refused(one.icon(at("/page"), 150_000)));
    expect(answers).toEqual(["too-large", "too-large", "too-large"]);
  }, 30_000);

  test("compressed bytes that open to nothing stop at the limit (Claude's review)", async () => {
    const started = Date.now();
    expect(await refused(clip().icon(at("/empty-blocks"), 32_000))).toBe("too-large");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 30_000);

  test("a clip waiting for one of the four places leaves the line when stopped", async () => {
    const own = () =>
      new Clip({
        log,
        resolve: async () => [{ address: "127.0.0.1", family: 4 }],
        allowed: (a) => a === "127.0.0.1",
        own: new Set(),
      });
    // Four clips hold the four places on a page that never finishes.
    const holders = Array.from({ length: LIMITS.atOnce }, own);
    const held = holders.map((h) => refused(h.page(at("/slow"))));
    await new Promise((r) => setTimeout(r, 300));
    const waiting = own();
    const started = Date.now();
    const stopping = setTimeout(() => waiting.stop(), 300);
    expect(await refused(waiting.page(at("/page")))).toBe("network");
    clearTimeout(stopping);
    expect(Date.now() - started).toBeLessThan(3_000);
    for (const h of holders) h.stop();
    await Promise.all(held);
  }, 30_000);

  test("a place given up goes to the clip waiting, and a late one cannot take it", async () => {
    const own = () =>
      new Clip({
        log,
        resolve: async () => [{ address: "127.0.0.1", family: 4 }],
        allowed: (a) => a === "127.0.0.1",
        own: new Set(),
      });
    const holders = Array.from({ length: LIMITS.atOnce }, own);
    const held = holders.map((h) => refused(h.page(at("/slow"))));
    await new Promise((r) => setTimeout(r, 300));
    // The fifth waits; nothing of it is fetched while the four hold their places.
    const order: string[] = [];
    const waiting = own()
      .page(at("/page"))
      .then(() => order.push("waiting"));
    await new Promise((r) => setTimeout(r, 300));
    expect(order).toEqual([]);
    // One place is given up: it goes to the waiting clip, ahead of one that arrives right after.
    holders[0]?.stop();
    const late = own()
      .page(at("/page"))
      .then(() => order.push("late"));
    await Promise.all([waiting, late]);
    expect(order[0]).toBe("waiting");
    for (const h of holders) h.stop();
    await Promise.all(held);
  }, 30_000);

  test("a sign-in page and a missing one say so", async () => {
    expect(await refused(clip().page(at("/signin")))).toBe("signin");
    expect(await refused(clip().page(at("/nothing")))).toBe("not-found");
  });

  test("a site that asks Pompom to wait, 429 or 503, is told apart from one that refuses it", async () => {
    expect(await refused(clip().page(at("/busy")))).toBe("wait");
    expect(await refused(clip().page(at("/down")))).toBe("wait");
  });

  test("it carries no cookie, no referrer and no credentials", async () => {
    const got = JSON.parse((await clip().page(at("/headers"))).body.toString()) as Record<
      string,
      string
    >;
    expect(got.cookie).toBeUndefined();
    expect(got.referer).toBeUndefined();
    expect(got.authorization).toBeUndefined();
  });

  test("not a web address at all", async () => {
    expect(await refused(clip().page("not an address"))).toBe("address");
    expect(await refused(clip().page("file:///etc/passwd"))).toBe("address");
  });

  describe("the start of a page, for its title (docs/link-titles-plan.md)", () => {
    const titled = (o: { gate?: () => void } = {}) =>
      new Clip({
        log,
        budget: "title",
        resolve: async () => [{ address: "127.0.0.1", family: 4 }],
        allowed: (a) => a === "127.0.0.1",
        own: new Set(),
        ...o,
      });

    test("a page larger than the limit is cut, not refused", async () => {
      const got = await titled().start(at("/no-head"));
      expect(got.body.length).toBe(TITLE_LIMITS.bytes);
      expect(got.body.toString()).toContain("<title>Big</title>");
    });

    test("reading stops at the end of the head, even split between two chunks", async () => {
      const started = Date.now();
      const got = await titled().start(at("/split-head"));
      expect(got.body.toString()).toContain("<title>Split</title>");
      expect(splitWritten).toBe(true);
      expect(Date.now() - started).toBeLessThan(TITLE_LIMITS.ms);
    });

    test("a head with no title reads on past a picture's title to the body's own (16 November 2026: YouTube's playlists)", async () => {
      const got = await titled().start(at("/body-title"));
      expect(got.body.toString()).toContain("<title>In the body</title>");
      expect(got.body.length).toBeLessThanOrEqual(TITLE_LIMITS.bytes);
    });

    test("a <title> inside the head's script does not end the read: the body's own is reached (Codex review, 16 November 2026)", async () => {
      const got = await titled().start(at("/script-title"));
      expect(got.body.toString()).toContain("<title>Real</title>");
    });

    test("a head title split over three pieces ends the read at the head, not at the limit or the timeout (Codex review, 16 November 2026)", async () => {
      const started = Date.now();
      const got = await titled().start(at("/title-pieces"));
      expect(got.body.toString()).toContain("<title>Real</title>");
      expect(got.body.length).toBeLessThan(64 * 1024);
      expect(Date.now() - started).toBeLessThan(TITLE_LIMITS.ms);
    });

    test("a long page gives its head and little more", async () => {
      const got = await titled().start(at("/long"));
      expect(got.body.toString()).toContain("<title>Long</title>");
      expect(got.body.length).toBeLessThanOrEqual(TITLE_LIMITS.bytes);
    });

    test("the gate is asked before each request, and stops the fetch with nothing sent", async () => {
      let asked = 0;
      const before = served;
      const c = titled({
        gate: () => {
          if (++asked === 3) throw new Error("became private");
        },
      });
      await expect(c.start(at("/hop"))).rejects.toThrow("became private");
      // Before the first request's look-up, before it connects, then before the redirect's look-up.
      expect(asked).toBe(3);
      expect(served - before).toBe(1);
    });

    test("eight requests at most", async () => {
      const c = titled();
      for (let i = 0; i < TITLE_LIMITS.requests; i++) await c.start(at("/page"));
      expect(await refused(c.start(at("/page")))).toBe("too-large");
    });
  });

  describe("what it records (docs/outbound-log-plan.md)", () => {
    let dir = "";
    const rows = () => readOutbound(dir).rows;
    const raw = () =>
      readdirSync(dir)
        .map((f) => readFileSync(join(dir, f), "utf8"))
        .join("");
    const recording = (resolve?: () => Promise<{ address: string; family: number }[]>) =>
      new Clip({
        log: { dir, kind: "clip" },
        resolve:
          resolve ??
          (async (host) =>
            host === "inside.test"
              ? [{ address: "10.0.0.5", family: 4 }]
              : [{ address: "127.0.0.1", family: 4 }]),
        allowed: (a) => a === "127.0.0.1",
        own: new Set(),
      });
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "pompom-fetcher-rec-"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    test("each attempt is written before its name is looked up", async () => {
      let seen = -1;
      await refused(
        recording(async () => {
          seen = rows().reduce((n, r) => n + r.requests, 0);
          return [];
        }).page(at("/page")),
      );
      expect(seen).toBe(1);
    });

    test("one clip is one row per site, entries equal to requests", async () => {
      const c = recording();
      const before = served;
      await c.page(at("/hop"));
      await c.picture(at("/page", "other.test"));
      await c.picture(at("/page", "other.test"));
      expect(
        rows()
          .map((r) => [r.site, r.requests])
          .sort(),
      ).toEqual([
        ["other.test", 2],
        ["site.test", 2],
      ]);
      expect(served - before).toBe(4);
    });

    test("a retry after a dropped connection is a second attempt", async () => {
      dropped = 0;
      await recording().page(at("/drop-once"));
      expect(dropped).toBe(2);
      expect(rows().map((r) => [r.site, r.requests])).toEqual([["site.test", 2]]);
    });

    test("a local number is refused unlooked-up and unrecorded; a name that turns out local is recorded", async () => {
      let looked = 0;
      const c = recording(async () => {
        looked++;
        return [{ address: "127.0.0.1", family: 4 }];
      });
      for (const a of ["http://10.1.2.3/x", "http://[fe80::1]/x", "http://2130706434/x"])
        expect(await refused(c.page(a)), a).toBe("address");
      expect(looked).toBe(0);
      expect(rows()).toEqual([]);
      expect(await refused(recording().page("http://inside.test/page"))).toBe("address");
      expect(rows().map((r) => r.site)).toEqual(["inside.test"]);
    });

    test("this Mac's own number, public by the rule, is refused the same way", async () => {
      const c = new Clip({
        log: { dir, kind: "clip" },
        resolve: async () => [],
        allowed: () => true,
        own: new Set([normal("93.184.216.34")]),
      });
      expect(await refused(c.page("http://93.184.216.34/x"))).toBe("address");
      expect(rows()).toEqual([]);
    });

    test("only the site is kept: no path, query or fragment, redirects included", async () => {
      await recording().page(`${at("/hop")}?key=SECRETQUERY#SECRETFRAGMENT`);
      expect(await refused(recording().page(at("/to-private")))).toBe("address");
      const text = raw();
      expect(text).toContain("site.test");
      expect(text).toContain("inside.test");
      for (const word of ["SECRETQUERY", "SECRETFRAGMENT", "/hop", "/page", "to-private"])
        expect(text).not.toContain(word);
    });

    test("an address refused before any request records nothing", async () => {
      expect(await refused(recording().page("file:///etc/passwd"))).toBe("address");
      expect(await refused(recording().page("http://a:b@site.test/x"))).toBe("address");
      expect(rows()).toEqual([]);
    });

    test("a log that cannot be written lets the page go ahead", async () => {
      const c = new Clip({
        log: { dir: join(log.dir, "\0not-a-folder"), kind: "clip" },
        resolve: async () => [{ address: "127.0.0.1", family: 4 }],
        allowed: (a) => a === "127.0.0.1",
        own: new Set(),
      });
      expect((await c.page(at("/page"))).status).toBe(200);
    });
  });
});
