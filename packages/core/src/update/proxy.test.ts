// Updates through a proxy (docs/update-resilience-plan.md, decision 4): the setting read from the
// environment, macOS's scutil and Windows' registry, the hosts that go around it, and the fetch
// going through a stand-in proxy on this computer, which sees only CONNECT and the host's name.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bypasses,
  parseProxy,
  proxyFor,
  proxyFromEnv,
  proxyFromRegistry,
  proxyFromScutil,
  systemProxy,
  systemProxyKept,
} from "./proxy.ts";
import { FetchFailed, fetchLimited } from "./stage.ts";

describe("the proxy setting", () => {
  it("reads an address with or without its scheme, a port and a password; refuses others", () => {
    expect(parseProxy("http://proxy.corp:3128")).toEqual({ host: "proxy.corp", port: 3128 });
    expect(parseProxy("proxy.corp:8080")).toEqual({ host: "proxy.corp", port: 8080 });
    expect(parseProxy("http://a%40b:p%3Ass@10.0.0.1:80")).toEqual({
      host: "10.0.0.1",
      port: 80,
      auth: "a@b:p:ss",
    });
    expect(parseProxy("http://[::1]:9")).toEqual({ host: "::1", port: 9 });
    // A lone % is no escape: the password is kept as written, and nothing throws (ultrareview).
    expect(parseProxy("http://user:p%ss@proxy:8080")).toEqual({
      host: "proxy",
      port: 8080,
      auth: "user:p%ss",
    });
    for (const bad of ["", "  ", "socks5://p:1080", "https://p:443", "http://:80", "http://p:0"])
      expect(parseProxy(bad), bad).toBeUndefined();
  });

  it("the system's setting is read once for a check's fetches, then again a minute on (ultrareview)", () => {
    const t = 1_000_000;
    const first = systemProxyKept(t);
    expect(systemProxyKept(t + 30_000)).toBe(first);
    expect(systemProxyKept(t + 61_000)).not.toBe(first);
  });

  it("takes HTTPS_PROXY and NO_PROXY from the environment, either case", () => {
    expect(proxyFromEnv({ https_proxy: "p:1", no_proxy: "a.com, .b.org" })).toEqual({
      proxy: { host: "p", port: 1 },
      bypass: ["a.com", ".b.org"],
    });
    expect(proxyFromEnv({ HTTPS_PROXY: "p:2" })).toEqual({
      proxy: { host: "p", port: 2 },
      bypass: [],
    });
    // An empty one is none: the other spelling is still read.
    expect(
      proxyFromEnv({ HTTPS_PROXY: "", https_proxy: "p:4", NO_PROXY: "", no_proxy: "c.net" }),
    ).toEqual({
      proxy: { host: "p", port: 4 },
      bypass: ["c.net"],
    });
    // HTTP_PROXY alone is for plain HTTP, which updates never use.
    expect(proxyFromEnv({ HTTP_PROXY: "p:3" })).toBeUndefined();
  });

  it("reads macOS's HTTPS proxy only while it is switched on, with its exceptions", () => {
    const on = `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
    2 : withpompom.com
  }
  FTPPassive : 1
  HTTPEnable : 1
  HTTPPort : 80
  HTTPProxy : web.corp
  HTTPSEnable : 1
  HTTPSPort : 3128
  HTTPSProxy : proxy.corp
}`;
    expect(proxyFromScutil(on)).toEqual({
      proxy: { host: "proxy.corp", port: 3128 },
      bypass: ["*.local", "169.254/16", "withpompom.com"],
    });
    expect(proxyFromScutil(on.replace("HTTPSEnable : 1", "HTTPSEnable : 0"))).toBeUndefined();
    expect(proxyFromScutil("<dictionary> {\n  HTTPEnable : 0\n}")).toBeUndefined();
  });

  it("reads Windows' proxy, one for all or one per scheme, only while it is switched on", () => {
    const reg = (server: string, enable = "0x1") => `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    ${enable}
    ProxyServer    REG_SZ    ${server}
    ProxyOverride    REG_SZ    <local>;*.corp;github.com
`;
    expect(proxyFromRegistry(reg("proxy.corp:8080"))).toEqual({
      proxy: { host: "proxy.corp", port: 8080 },
      bypass: ["<local>", "*.corp", "github.com"],
    });
    expect(proxyFromRegistry(reg("http=web.corp:80;https=secure.corp:443"))?.proxy).toEqual({
      host: "secure.corp",
      port: 443,
    });
    expect(proxyFromRegistry(reg("http=web.corp:80"))?.proxy).toEqual({
      host: "web.corp",
      port: 80,
    });
    expect(proxyFromRegistry(reg("proxy.corp:8080", "0x0"))).toBeUndefined();
    expect(proxyFromRegistry(reg("ftp=f:21"))).toBeUndefined();
  });

  it("sends a host around the proxy by name, ending, pattern or star", () => {
    expect(bypasses("github.com", ["github.com"])).toBe(true);
    expect(bypasses("objects.githubusercontent.com", [".githubusercontent.com"])).toBe(true);
    expect(bypasses("objects.githubusercontent.com", ["githubusercontent.com"])).toBe(true);
    expect(bypasses("withpompom.com", ["*.com"])).toBe(true);
    expect(bypasses("withpompom.com", ["*"])).toBe(true);
    expect(bypasses("withpompom.com", ["pompom.com", "<local>", "169.254/16"])).toBe(false);
    expect(bypasses("GitHub.com", ["github.COM:443"])).toBe(true);
  });

  it("the environment comes first; with none, a system with no setting reader has no proxy", async () => {
    expect(await systemProxy({ HTTPS_PROXY: "p:1" }, "darwin")).toEqual({
      proxy: { host: "p", port: 1 },
      bypass: [],
    });
    expect(await systemProxy({}, "linux")).toBeUndefined();
    const setting = Promise.resolve({ proxy: { host: "p", port: 1 }, bypass: ["github.com"] });
    expect(await proxyFor("github.com", setting)).toBeUndefined();
    expect(await proxyFor("withpompom.com", setting)).toEqual({ host: "p", port: 1 });
  });
});

describe("a fetch through a proxy", () => {
  let server: Server;
  let port: number;
  let logDir: string;
  const seen: { url?: string; auth?: string; hello?: Buffer }[] = [];
  let answer: "407" | "tunnel" | "plain" = "tunnel";

  beforeEach(async () => {
    seen.length = 0;
    logDir = mkdtempSync(join(tmpdir(), "pompom-proxy-"));
    server = createServer((_req, res) => res.writeHead(200).end("not a proxy"));
    server.on("connect", (req, socket: Socket) => {
      const one: (typeof seen)[number] = {
        url: req.url ?? "",
        ...(req.headers["proxy-authorization"] ? { auth: req.headers["proxy-authorization"] } : {}),
      };
      seen.push(one);
      if (answer === "407") {
        socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
        return;
      }
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      // The far end: no real host, so it keeps the first bytes the client sends (TLS's hello,
      // naming the host it is for) and closes.
      socket.once("data", (b: Buffer) => {
        one.hello = b;
        socket.destroy();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
    rmSync(logDir, { recursive: true, force: true });
  });

  const fetchVia = (auth?: string) =>
    fetchLimited("https://withpompom.com/preview/x/release.json", {
      hosts: ["withpompom.com"],
      maxBytes: 1024,
      log: { dir: logDir, kind: "update-check" },
      proxyFor: async () => ({ host: "127.0.0.1", port, ...(auth ? { auth } : {}) }),
    });

  it("asks the proxy to CONNECT to the host on 443, then speaks TLS to that host through it", async () => {
    await expect(fetchVia()).rejects.toBeInstanceOf(FetchFailed);
    expect(seen[0]?.url).toBe("withpompom.com:443");
    // The hello names the host, never the proxy: TLS runs end to end, checked as without one.
    expect(seen[0]?.hello?.includes(Buffer.from("withpompom.com"))).toBe(true);
    expect(seen[0]?.auth).toBeUndefined();
  });

  it("gives the environment's password as Basic, and says a refusal plainly, not as offline", async () => {
    answer = "407";
    const error = await fetchVia("me:secret").catch((e) => e);
    answer = "tunnel";
    expect(error).toBeInstanceOf(FetchFailed);
    expect(error.message).toBe("The proxy would not reach withpompom.com (it answered 407).");
    expect(error.network).toBe(false);
    expect(seen[0]?.auth).toBe(`Basic ${Buffer.from("me:secret").toString("base64")}`);
  });

  it("a proxy that is not there is a network away, asked again soon", async () => {
    await new Promise((r) => server.close(r));
    const error = await fetchVia().catch((e) => e);
    expect(error).toBeInstanceOf(FetchFailed);
    expect(error.message).toMatch(/^The proxy could not be reached/);
    expect(error.network).toBe(true);
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  });
});
