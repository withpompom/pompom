// Which addresses the guarded fetcher may connect to (docs/capture-plan.md, section 12, and
// docs/preview-additions-plan.md, appendix A): only global unicast, never this Mac, the local network
// or any special-purpose range, in IPv4 or IPv6, judged on the bytes Node's `net` module parses, so
// no written form (decimal, hexadecimal, mapped) slips past. This Mac's own addresses are refused too,
// and every network this Mac is on (27 November 2026, security card S3).
import { BlockList, isIP } from "node:net";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";

const NOT_PUBLIC = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  NOT_PUBLIC.addSubnet(net, bits, "ipv4");

/**
 * IPv6: only global unicast (2000::/3), and of that nothing special. Everything outside it is refused
 * whole: this Mac (::1), unspecified, IPv4-mapped and -compatible, NAT64, unique local, link-local,
 * site-local, multicast; inside it, IETF protocol assignments and Teredo (2001::/23), documentation
 * (2001:db8::/32, 3fff::/20) and 6to4 (2002::/16), whose IPv4 inside could be anything.
 */
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  NOT_PUBLIC.addSubnet(net, bits, "ipv6");

/** Whether an address is on the public internet, never this computer or a local or special network. */
export function publicAddress(a: string): boolean {
  const kind = isIP(a);
  if (kind === 4) return !NOT_PUBLIC.check(a, "ipv4");
  if (kind === 6) return GLOBAL_V6.check(a, "ipv6") && !NOT_PUBLIC.check(a, "ipv6");
  return false;
}

/** This Mac's own addresses on every interface, read when a clip starts. */
export function ownAddresses(): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces()))
    for (const i of list ?? []) out.add(normal(i.address));
  return out;
}

/** An address written one way, so this Mac's own are matched whatever form they were given in. */
export function normal(a: string): string {
  const zone = a.indexOf("%");
  const bare = (zone >= 0 ? a.slice(0, zone) : a).toLowerCase();
  if (isIP(bare) !== 6) return bare;
  // Expanded to eight groups of four, so "::1" and "0:0:0:0:0:0:0:1" are one address.
  const [head = "", tail = ""] = bare.split("::");
  const h = head ? head.split(":") : [];
  const t = bare.includes("::") ? (tail ? tail.split(":") : []) : [];
  const fill = bare.includes("::") ? Array(8 - h.length - t.length).fill("0") : [];
  return [...h, ...fill, ...t].map((g) => g.padStart(4, "0")).join(":");
}

/** The interfaces of this computer, as Node reads them; tests give their own. */
export type Interfaces = () => NodeJS.Dict<NetworkInterfaceInfo[]>;

/** An address's bytes, 4 or 16, or null for anything else; a zone is left off. */
function bytesOf(a: string): number[] | null {
  const bare = a.split("%")[0] ?? "";
  const kind = isIP(bare);
  if (kind === 4) return bare.split(".").map(Number);
  if (kind !== 6) return null;
  // A dotted IPv4 tail (::ffff:1.2.3.4) written as the two groups it is.
  const cut = bare.lastIndexOf(":");
  const tail = bare.slice(cut + 1);
  const hex = tail.includes(".")
    ? (() => {
        const [p = 0, q = 0, r = 0, t = 0] = tail.split(".").map(Number);
        return `${bare.slice(0, cut + 1)}${((p << 8) | q).toString(16)}:${((r << 8) | t).toString(16)}`;
      })()
    : bare;
  return normal(hex)
    .split(":")
    .flatMap((g) => {
      const n = Number.parseInt(g, 16);
      return [n >> 8, n & 255];
    });
}

/**
 * Whether an address is on a network this computer is on: inside the network of any of its outside
 * interfaces, by the interface's own mask, and for IPv6 at /64 or wider, since a home network's
 * devices share the /64 the provider hands out (security card S3, 27 November 2026). Read again
 * at every call, so a network joined during a clip counts. The mask is applied byte by byte, so a
 * mask that is not contiguous (Node gives no prefix for one) counts as it is; an address is only
 * compared with interfaces of its own kind, IPv4 with IPv4. Internal interfaces are skipped: their
 * addresses are this computer's own, refused by ownAddresses and publicAddress. A mask of nothing at
 * all (0.0.0.0, or ::) counts as the address alone, or its /64, since it names no network. Two
 * stated exceptions remain: a VPN on public addresses, and another /64 of the
 * same home network.
 */
export function onOwnNetwork(a: string, interfaces: Interfaces = networkInterfaces): boolean {
  const to = bytesOf(a);
  if (!to) return false;
  for (const list of Object.values(interfaces()))
    for (const i of list ?? []) {
      if (i.internal) continue;
      const at = bytesOf(i.address);
      const given = bytesOf(i.netmask);
      if (!at || !given || at.length !== to.length || given.length !== to.length) continue;
      // IPv6 at /64 or wider: the mask's last eight bytes count for nothing, unless they are all it
      // has (a mask that is not contiguous), which is then taken as given (Codex recheck).
      const widened: number[] = to.length === 16 ? given.map((b, k) => (k < 8 ? b : 0)) : given;
      const mask: number[] = given.every((b) => b === 0)
        ? given.map((_, k) => (to.length === 4 || k < 8 ? 255 : 0))
        : widened.every((b) => b === 0)
          ? given
          : widened;
      if (to.every((b, k) => (b & (mask[k] ?? 0)) === ((at[k] ?? 0) & (mask[k] ?? 0)))) return true;
    }
  return false;
}
