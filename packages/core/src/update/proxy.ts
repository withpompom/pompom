// The proxy an update goes through, when this computer is set to use one (docs/update-resilience-plan.md,
// decision 4): from the environment (`HTTPS_PROXY`, `NO_PROXY`), else from macOS's network settings
// (`scutil --proxy`) or Windows' (the Internet Settings in the registry). Linux has only the
// environment. An automatic proxy file (PAC) is not read, and a proxy's password comes only from the
// environment's address. What makes a package trusted is its signature, which a proxy cannot change.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { platform } from "../platform/platform.ts";

const run = promisify(execFile);

/** A proxy reached over plain HTTP, asked to CONNECT to the host. */
export interface ProxyAddress {
  host: string;
  port: number;
  /** `user:password`, from the environment's address only. */
  auth?: string;
}

/** A proxy and the hosts that go around it. */
export interface ProxySetting {
  proxy: ProxyAddress;
  bypass: string[];
}

/** `http://host:port`, `host:port` or `http://user:password@host:port`; undefined if it is none. */
export function parseProxy(text: string | undefined): ProxyAddress | undefined {
  const t = text?.trim();
  if (!t) return undefined;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`);
  } catch {
    return undefined;
  }
  // A proxy spoken to in plain HTTP only: the connection through it is still HTTPS to the host.
  if (u.protocol !== "http:" || !u.hostname) return undefined;
  const port = u.port ? Number(u.port) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  const host = u.hostname.replace(/^\[(.*)\]$/, "$1");
  const auth = u.username ? `${decoded(u.username)}:${decoded(u.password)}` : undefined;
  return { host, port, ...(auth ? { auth } : {}) };
}

/** A user name or password as written, when it is not a whole escape (a lone `%`): never throws. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** From the environment: `HTTPS_PROXY` (or `https_proxy`), and `NO_PROXY` (or `no_proxy`). */
export function proxyFromEnv(env: NodeJS.ProcessEnv): ProxySetting | undefined {
  // An empty value is none, so the other spelling is still read (Claude review).
  const proxy = parseProxy(env.HTTPS_PROXY || env.https_proxy);
  if (!proxy) return undefined;
  return { proxy, bypass: noProxy(env) };
}

/** `NO_PROXY` (or `no_proxy`): the hosts that go around any proxy, the system's too. */
function noProxy(env: NodeJS.ProcessEnv): string[] {
  return (env.NO_PROXY || env.no_proxy || "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** From `scutil --proxy`'s answer: the HTTPS proxy, if it is switched on, and its exceptions. */
export function proxyFromScutil(text: string): ProxySetting | undefined {
  const value = (key: string) => new RegExp(`^\\s*${key} : (.+)$`, "m").exec(text)?.[1]?.trim();
  if (value("HTTPSEnable") !== "1") return undefined;
  const host = value("HTTPSProxy");
  const port = Number(value("HTTPSPort") ?? "80");
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  const list = /ExceptionsList : <array> \{([\s\S]*?)\}/.exec(text)?.[1] ?? "";
  const bypass = [...list.matchAll(/^\s*\d+ : (.+)$/gm)].map((m) => (m[1] as string).trim());
  return { proxy: { host, port }, bypass };
}

/**
 * From `reg query` of Windows' Internet Settings: ProxyEnable, ProxyServer (`host:port`, or one per
 * scheme, `http=...;https=...`) and ProxyOverride (`;`-separated, `<local>` for names with no dot).
 */
export function proxyFromRegistry(text: string): ProxySetting | undefined {
  const value = (name: string) =>
    new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(.*)$`, "m").exec(text)?.[1]?.trim();
  const enabled = value("ProxyEnable");
  if (!enabled || Number(enabled) === 0) return undefined;
  const server = value("ProxyServer");
  if (!server) return undefined;
  let address = server;
  if (server.includes("=")) {
    const parts = Object.fromEntries(
      server.split(";").map((p) => {
        const [k, v] = p.split("=");
        return [(k ?? "").trim().toLowerCase(), (v ?? "").trim()];
      }),
    );
    const https = parts.https ?? parts.http;
    if (!https) return undefined;
    address = https;
  }
  const proxy = parseProxy(address);
  if (!proxy) return undefined;
  const bypass = (value("ProxyOverride") ?? "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  return { proxy: { host: proxy.host, port: proxy.port }, bypass };
}

/**
 * Whether a host goes around the proxy: `*` (all), a name or `.name` matching the host or its
 * ending, or a pattern with `*` in it. Addresses written as numbers and `<local>` never match the
 * names updates are fetched from, so they are passed over.
 */
export function bypasses(host: string, list: string[]): boolean {
  const h = host.toLowerCase();
  return list.some((raw) => {
    const e = raw.toLowerCase().replace(/:\d+$/, "");
    if (e === "*") return true;
    if (e.includes("*")) {
      const pattern = e.replace(/[.+?^$(){}|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
      return new RegExp(`^${pattern}$`).test(h);
    }
    const name = e.replace(/^\./, "");
    return name !== "" && (h === name || h.endsWith(`.${name}`));
  });
}

/** This computer's proxy setting: the environment first, then the system's own. Never throws. */
export async function systemProxy(
  env: NodeJS.ProcessEnv = process.env,
  system = platform().system,
): Promise<ProxySetting | undefined> {
  const fromEnv = proxyFromEnv(env);
  if (fromEnv) return fromEnv;
  const fromSystem = await systemSetting(system);
  // The environment's NO_PROXY holds for the system's proxy too (Claude review).
  return fromSystem && { ...fromSystem, bypass: [...fromSystem.bypass, ...noProxy(env)] };
}

/** macOS's or Windows' own proxy setting; Linux has none Pompom reads. */
async function systemSetting(system: string): Promise<ProxySetting | undefined> {
  try {
    if (system === "darwin") {
      const { stdout } = await run("/usr/sbin/scutil", ["--proxy"], { timeout: 5000 });
      return proxyFromScutil(stdout);
    }
    if (system === "win32") {
      const reg = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\reg.exe`;
      const { stdout } = await run(
        reg,
        ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
        { timeout: 5000, windowsHide: true },
      );
      return proxyFromRegistry(stdout);
    }
  } catch {
    // No setting that can be read: no proxy.
  }
  return undefined;
}

/** How long the system's setting, once read, serves every fetch of a check (ultrareview). */
const SETTING_KEPT_MS = 60 * 1000;
let kept: { at: number; setting: Promise<ProxySetting | undefined> } | undefined;

/** systemProxy, read once a minute at most: a check's five or so fetches ask for it once. */
export function systemProxyKept(now = Date.now()): Promise<ProxySetting | undefined> {
  if (!kept || now - kept.at > SETTING_KEPT_MS || now < kept.at)
    kept = { at: now, setting: systemProxy() };
  return kept.setting;
}

/** The proxy for one host, or undefined to go straight there. */
export async function proxyFor(
  host: string,
  setting: Promise<ProxySetting | undefined> = systemProxyKept(),
): Promise<ProxyAddress | undefined> {
  const s = await setting;
  return s && !bypasses(host, s.bypass) ? s.proxy : undefined;
}
