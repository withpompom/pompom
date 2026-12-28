// The update fetch and the network (docs/update-resilience-plan.md, 1.10), over a stand-in network:
// a lookup that answers what a test says, and connections that behave as it says.
import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MACHINE_MONTHS, readOutbound } from "../outbound/log.ts";
import {
  FetchFailed,
  fetchLimited,
  guardedGet,
  publicAddress,
  updateFetchAddress,
} from "./stage.ts";

// Before the imports below: on Windows test/setup.ts has already loaded these modules, with the real
// network, and a module already loaded does not see vi.mock (the Windows 11 test machine, 9 November 2026).
vi.hoisted(() => vi.resetModules());

type Req = EventEmitter & { setTimeout: ReturnType<typeof vi.fn> };
type Behave = (req: Req & { destroy: (e: Error) => void }, respond: (r: unknown) => void) => void;

const net = vi.hoisted(() => ({
  addresses: [] as { address: string; family: number }[],
  behave: {} as Record<string, unknown>,
  tried: [] as string[],
  requests: [] as unknown[],
  /** Entries in the log when each lookup was asked: a call is recorded before its lookup. */
  recordedAtLookup: [] as number[],
  /** And when each connection was made. */
  recordedAtConnect: [] as number[],
  logDir: "",
  /** Each connection's options, as given. */
  options: [] as Record<string, unknown>[],
  /** A lookup that never answers. */
  hang: false,
}));

const entries = (dir: string) => {
  try {
    return readdirSync(dir)
      .filter((n) => n.startsWith("outbound-"))
      .flatMap((n) => readFileSync(join(dir, n), "utf8").split("\n").filter(Boolean));
  } catch {
    return [];
  }
};

vi.mock("node:dns/promises", async (actual) => ({
  ...(await actual<typeof import("node:dns/promises")>()),
  lookup: async () => {
    net.recordedAtLookup.push(entries(net.logDir).length);
    if (net.hang) return new Promise(() => {});
    return net.addresses;
  },
}));
vi.mock("node:https", async (actual) => {
  const { EventEmitter } = await import("node:events");
  return {
    ...(await actual<typeof import("node:https")>()),
    get: (
      _at: URL,
      o: {
        lookup: (h: string, q: object, cb: (e: null, l: { address: string }[]) => void) => void;
      },
      respond: (r: unknown) => void,
    ) => {
      const req = Object.assign(new EventEmitter(), {
        setTimeout: vi.fn(),
        destroy: (e: Error) => queueMicrotask(() => req.emit("error", e)),
      });
      net.requests.push(req);
      net.options.push(o as Record<string, unknown>);
      net.recordedAtConnect.push(entries(net.logDir).length);
      o.lookup("host", { all: true }, (_e, list) => {
        const a = (list[0] as { address: string }).address;
        net.tried.push(a);
        queueMicrotask(() => (net.behave[a] as (r: unknown, s: unknown) => void)(req, respond));
      });
      return req;
    },
  };
});

const V6 = "2606:4700::1";
const V4 = "104.21.1.1";
const at = (...a: string[]) => {
  net.addresses = a.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
};
const behave = (a: string, b: Behave) => {
  net.behave[a] = b;
};
const response = (statusCode = 200) =>
  Object.assign(new EventEmitter(), {
    statusCode,
    headers: {},
    destroy(e?: Error) {
      if (e) queueMicrotask(() => this.emit("error", e));
    },
  });
const coded = (code: string) => Object.assign(new Error(code), { code });
const redirectTo =
  (location: string): Behave =>
  (_req, respond) => {
    const res = response(302);
    res.headers = { location };
    respond(res);
  };
const refuses: Behave = (req) => req.emit("error", coded("ECONNREFUSED"));
const works: Behave = (_req, respond) => {
  const res = response();
  respond(res);
  queueMicrotask(() => {
    res.emit("data", Buffer.from("the file"));
    res.emit("end");
  });
};
const fetchIt = (url = "https://withpompom.com/release.json", more: object = {}) =>
  fetchLimited(url, {
    hosts: ["withpompom.com", "objects.githubusercontent.com"],
    maxBytes: 1024,
    log: { dir: net.logDir, kind: "update-check" },
    ...more,
  });
const failure = async () => {
  const e = await fetchIt().catch((x) => x);
  expect(e).toBeInstanceOf(FetchFailed);
  return e as FetchFailed;
};

beforeEach(() => {
  net.addresses = [];
  net.behave = {};
  net.tried = [];
  net.requests = [];
  net.recordedAtLookup = [];
  net.recordedAtConnect = [];
  net.options = [];
  net.hang = false;
  net.logDir = mkdtempSync(join(tmpdir(), "pompom-update-log-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(net.logDir, { recursive: true, force: true });
});

describe("every checked address, in turn", () => {
  it("goes on to the next address when one cannot be reached", async () => {
    at(V6, V4);
    behave(V6, refuses);
    behave(V4, works);
    expect((await fetchIt()).toString()).toBe("the file");
    expect(net.tried).toEqual([V6, V4]);
    // Two connections, two requests in the Call log, the second recorded before it (Codex).
    expect(entries(net.logDir)).toHaveLength(2);
    expect(net.recordedAtLookup).toEqual([1]);
    expect(net.recordedAtConnect).toEqual([1, 2]);
  });

  it("goes on when one gives no answer in 10 seconds", async () => {
    at(V6, V4);
    behave(V6, (req) => req.emit("timeout"));
    behave(V4, works);
    expect((await fetchIt()).toString()).toBe("the file");
  });

  it("when none can be reached, the network is said", async () => {
    at(V6, V4);
    behave(V6, refuses);
    behave(V4, refuses);
    expect((await failure()).network).toBe(true);
    expect(net.tried).toEqual([V6, V4]);
  });

  it("an answer that is a refusal is not asked again elsewhere", async () => {
    at(V6, V4);
    behave(V6, (_req, respond) => respond(response(404)));
    behave(V4, works);
    const e = await failure();
    expect(e.network).toBe(false);
    expect(e.message).toContain("404");
    expect(net.tried).toEqual([V6]);
  });

  it("a certificate that does not hold is a refusal, not the next address", async () => {
    at(V6, V4);
    behave(V6, (req) => req.emit("error", coded("CERT_HAS_EXPIRED")));
    behave(V4, works);
    expect((await failure()).network).toBe(false);
    expect(net.tried).toEqual([V6]);
  });
});

describe("a network that inspects traffic, and deadlines (docs/update-resilience-plan.md, 2.2 and 2.3)", () => {
  it("a certificate refused is tried once more with the system's roots as well, then works", async () => {
    at(V4);
    let tries = 0;
    behave(V4, (req, respond) => {
      tries += 1;
      if (tries === 1) req.emit("error", coded("SELF_SIGNED_CERT_IN_CHAIN"));
      else works(req, respond);
    });
    expect((await fetchIt()).toString()).toBe("the file");
    expect(net.options[0]?.ca).toBeUndefined();
    expect(Array.isArray(net.options[1]?.ca)).toBe(true);
  });

  it("only once: refused again, it is a refusal", async () => {
    at(V4);
    behave(V4, (req) => req.emit("error", coded("SELF_SIGNED_CERT_IN_CHAIN")));
    expect((await failure()).network).toBe(false);
    expect(net.options).toHaveLength(2);
  });

  it("a certificate that has expired is not tried again: the system's roots cannot change that", async () => {
    at(V4);
    behave(V4, (req) => req.emit("error", coded("CERT_HAS_EXPIRED")));
    await failure();
    expect(net.options).toHaveLength(1);
  });

  it("a lookup that never answers ends as a network not there", async () => {
    net.hang = true;
    const e = await fetchIt(undefined, { lookupMs: 20 }).catch((x) => x);
    expect(e).toBeInstanceOf(FetchFailed);
    expect((e as FetchFailed).network).toBe(true);
  });

  it("updates switched off meanwhile end the fetch", async () => {
    at(V4);
    behave(V4, works);
    const off = new AbortController();
    off.abort();
    const e = await fetchIt(undefined, { signal: off.signal }).catch((x) => x);
    expect((e as Error).message).toBe("Updates were switched off.");
    expect(net.options).toHaveLength(0);
  });
});

describe("once the response has begun", () => {
  it("a connection lost part way is the network, and starts over only at the next check", async () => {
    at(V6, V4);
    behave(V6, (_req, respond) => {
      const res = response();
      respond(res);
      queueMicrotask(() => {
        res.emit("data", Buffer.from("part"));
        res.emit("error", coded("ECONNRESET"));
      });
    });
    behave(V4, works);
    expect((await failure()).network).toBe(true);
    expect(net.tried).toEqual([V6]);
  });

  it("the 10-second limit stops", async () => {
    at(V4);
    behave(V4, works);
    await fetchIt();
    expect((net.requests[0] as Req).setTimeout).toHaveBeenCalledWith(0);
  });

  it("30 seconds without a byte is the network", async () => {
    vi.useFakeTimers();
    at(V4);
    behave(V4, (_req, respond) => respond(response()));
    const e = fetchIt().catch((x) => x);
    await vi.advanceTimersByTimeAsync(30_000);
    const got = (await e) as FetchFailed;
    expect(got.message).toBe("The download stalled.");
    expect(got.network).toBe(true);
  });

  it("a download larger than allowed is still a refusal", async () => {
    at(V4);
    behave(V4, (_req, respond) => {
      const res = response();
      respond(res);
      queueMicrotask(() => res.emit("data", Buffer.alloc(2048)));
    });
    expect((await failure()).network).toBe(false);
  });
});

describe("the update fetch's own address rule", () => {
  it.each([
    ["public IPv4", V4],
    ["public IPv6", V6],
    ["a fake-IP tool's first address", "198.18.0.1"],
    ["a fake-IP tool's last address", "198.19.255.254"],
    ["NAT64 written in groups", "64:ff9b::6815:101"],
    ["NAT64 written with dots", "64:ff9b::104.21.1.1"],
  ])("takes %s", (_name, a) => {
    expect(updateFetchAddress(a)).toBe(true);
  });

  it.each([
    ["this computer", "127.0.0.1"],
    ["the local network", "192.168.1.1"],
    ["NAT64 carrying this computer", "64:ff9b::7f00:1"],
    ["NAT64 carrying the local network", "64:ff9b::192.168.1.1"],
    ["NAT64 carrying a fake-IP address", "64:ff9b::198.18.0.1"],
    ["IPv6 loopback", "::1"],
    ["not an address", "withpompom.com"],
  ])("refuses %s", (_name, a) => {
    expect(updateFetchAddress(a)).toBe(false);
  });

  it("is the update fetch's alone: the shared rule still refuses both", () => {
    expect(publicAddress("198.18.0.1")).toBe(false);
    expect(publicAddress("64:ff9b::6815:101")).toBe(false);
  });

  it("connects to a fake-IP address, and pins that address", async () => {
    at("198.18.0.7");
    behave("198.18.0.7", works);
    expect((await fetchIt()).toString()).toBe("the file");
    expect(net.tried).toEqual(["198.18.0.7"]);
  });

  it("checks every address before any connection", async () => {
    at("198.18.0.7", "192.168.1.1");
    behave("198.18.0.7", works);
    expect((await failure()).message).toContain("public address");
    expect(net.tried).toEqual([]);
  });
});

// The log of what Pompom sends out, its second merge (docs/outbound-log-plan.md): the update check,
// an update's download and a model's download each record their site before their lookup.
describe("the Call log's record of updates and downloads", () => {
  const rows = () => readOutbound(net.logDir, Date.now(), MACHINE_MONTHS).rows;
  it("records each attempt before its lookup, by site alone, and a retry is a second request", async () => {
    at(V4);
    behave(V4, works);
    await fetchIt("https://withpompom.com/preview/secret-folder/release.json?key=abc#frag");
    await fetchIt("https://withpompom.com/preview/secret-folder/release.json?key=abc#frag");
    expect(net.recordedAtLookup).toEqual([1, 2]);
    expect(rows()).toMatchObject([{ kind: "update-check", site: "withpompom.com", requests: 2 }]);
    // Never the path, the query or the fragment.
    expect(entries(net.logDir).join("\n")).not.toMatch(/secret|key=|frag|release/);
  });

  it("a host that cannot be found is still a recorded try", async () => {
    at();
    await failure();
    expect(rows()).toMatchObject([{ site: "withpompom.com", requests: 1 }]);
  });

  it("each hop of a redirect is recorded at its own site", async () => {
    at(V4);
    let first = true;
    behave(V4, (req, respond) => {
      if (first) {
        first = false;
        redirectTo("https://objects.githubusercontent.com/a/b?sig=xyz")(req as never, respond);
      } else works(req as never, respond);
    });
    await fetchIt();
    expect(
      rows()
        .map((r) => [r.site, r.requests])
        .sort(),
    ).toEqual([
      ["objects.githubusercontent.com", 1],
      ["withpompom.com", 1],
    ]);
    expect(entries(net.logDir).join("\n")).not.toMatch(/sig=|\/a\/b/);
  });

  it("a refused address records nothing and its message keeps no path (fixed words)", async () => {
    at(V4);
    behave(V4, redirectTo("https://evil.example/private/path?token=1"));
    const e = await failure();
    expect(e.message).toBe("Pompom does not fetch updates from that address.");
    // The first hop was asked; the refused one never was.
    expect(rows()).toMatchObject([{ site: "withpompom.com", requests: 1 }]);
    expect(entries(net.logDir).join("\n")).not.toMatch(/evil|private|token/);
    for (const url of [
      "http://withpompom.com/x",
      "https://127.0.0.1/x",
      "https://other.example/x",
    ]) {
      const before = entries(net.logDir).length;
      const refused = await fetchIt(url).catch((x) => x);
      expect(refused.message, url).toBe("Pompom does not fetch updates from that address.");
      expect(entries(net.logDir).length, url).toBe(before);
    }
  });

  it("a log that cannot be written lets the update check go ahead, and the list says so", async () => {
    // A file where the log's folder should be.
    rmSync(net.logDir, { recursive: true, force: true });
    writeFileSync(net.logDir, "not a folder");
    at(V4);
    behave(V4, works);
    expect((await fetchIt()).toString()).toBe("the file");
    expect(readOutbound(net.logDir, Date.now(), MACHINE_MONTHS).incomplete).toBe(true);
  });

  it("an update's download is recorded as one", async () => {
    at(V4);
    behave(V4, works);
    await fetchIt(undefined, { log: { dir: net.logDir, kind: "update-download" } });
    expect(rows()).toMatchObject([{ kind: "update-download", site: "withpompom.com" }]);
  });

  it("a model's download records before its lookup; a refused address records nothing", async () => {
    at(V4);
    behave(V4, (_req, respond) => respond(response()));
    const get = (url: string) =>
      guardedGet(url, {
        hosts: ["withpompom.com"],
        prefix: "https://withpompom.com/models/",
        log: { dir: net.logDir, kind: "model-download" },
      });
    await get("https://withpompom.com/models/bge-m3-q8/abc/model_int8.onnx");
    expect(net.recordedAtLookup).toEqual([1]);
    expect(rows()).toMatchObject([{ kind: "model-download", site: "withpompom.com", requests: 1 }]);
    const refused = await get("https://withpompom.com/other/x?k=1").catch((x) => x);
    expect(refused.message).toBe("Pompom does not fetch files from that address.");
    expect(entries(net.logDir)).toHaveLength(1);
    expect(entries(net.logDir).join("\n")).not.toMatch(/models|onnx|other/);
    // Already stopped: nothing asked, nothing recorded (Fable).
    const stopped = new AbortController();
    stopped.abort();
    const none = await guardedGet("https://withpompom.com/models/x", {
      hosts: ["withpompom.com"],
      prefix: "https://withpompom.com/models/",
      signal: stopped.signal,
      log: { dir: net.logDir, kind: "model-download" },
    }).catch((x) => x);
    expect(none).toBeInstanceOf(FetchFailed);
    expect(entries(net.logDir)).toHaveLength(1);
  });
});

describe("what a request carries, and where it may be sent on to", () => {
  it("carries a fixed name and nothing about this computer", async () => {
    at(V4);
    behave(V4, works);
    await fetchIt();
    expect(net.options[0]?.headers).toEqual({ "user-agent": "Pompom", accept: "*/*" });
    expect(net.options[0]?.auth).toBeUndefined();
  });

  it("follows five redirects and no more", async () => {
    at(V4);
    behave(V4, redirectTo("https://withpompom.com/again"));
    await fetchIt().catch(() => {});
    expect(net.requests).toHaveLength(6);
  });

  it.each([
    ["another host", "https://example.com/release.json"],
    ["plain HTTP", "http://withpompom.com/release.json"],
    ["another port", "https://withpompom.com:8443/release.json"],
    // Put together here, so the export's one-contact-address check does not read it as an email address.
    ["an address with a name and password", `https://a:b${"@"}withpompom.com/release.json`],
  ])("is not sent on to %s", async (_name, to) => {
    at(V4);
    behave(V4, redirectTo(to));
    await expect(fetchIt()).rejects.toThrow("Pompom does not fetch updates from that address.");
    expect(net.requests).toHaveLength(1);
  });

  it("the friends' own folder: nothing outside it, and no redirect even inside it", async () => {
    at(V4);
    const friends = { prefix: "https://withpompom.com/folder/", redirects: false };
    for (const out of [
      "https://withpompom.com/release.json",
      "https://withpompom.com/folder/../release.json",
    ])
      await expect(fetchIt(out, friends)).rejects.toThrow(
        "does not fetch updates from that address",
      );
    expect(net.requests).toHaveLength(0);
    behave(V4, redirectTo("https://withpompom.com/folder/other.json"));
    await expect(fetchIt("https://withpompom.com/folder/release.json", friends)).rejects.toThrow(
      "sent Pompom elsewhere, which it does not follow",
    );
    expect(net.requests).toHaveLength(1);
  });
});
