// Tar archives written by hand, byte by byte, for the tests of the release's private strings scan
// and the friends' check: headers tar itself would not write, to show each reader takes them as tar
// does or refuses them.
import { gzipSync } from "node:zlib";

/** One tar header, written by hand: ustar, with its checksum right unless told otherwise. */
export function header(
  name: string,
  o: { size?: number; type?: string; link?: string; magic?: string; sum?: number } = {},
): Buffer {
  const h = Buffer.alloc(512);
  const put = (at: number, len: number, s: string) => h.write(s, at, len, "utf8");
  const num = (at: number, len: number, n: number) =>
    put(at, len, `${n.toString(8).padStart(len - 1, "0")}\0`);
  put(0, 100, name);
  num(100, 8, 0o644);
  num(108, 8, 0);
  num(116, 8, 0);
  num(124, 12, o.size ?? 0);
  num(136, 12, 0);
  put(156, 1, o.type ?? "0");
  put(157, 100, o.link ?? "");
  put(257, 8, o.magic ?? "ustar\u000000");
  put(265, 32, "pompom");
  put(297, 32, "pompom");
  h.fill(0x20, 148, 156);
  const sum = o.sum ?? h.reduce((a, b) => a + b, 0);
  put(148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return h;
}
/** Contents padded to whole blocks. */
export const blocks = (b: Buffer) =>
  Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
/** A pax extended header with its records, each "<length> <key>=<value>\n". */
export function pax(records: Record<string, string>, type = "x"): Buffer {
  const body = Object.entries(records)
    .map(([k, v]) => {
      const rest = ` ${k}=${v}\n`;
      let n = rest.length + 1;
      while (`${n}${rest}`.length !== n) n++;
      return `${n}${rest}`;
    })
    .join("");
  const data = Buffer.from(body, "utf8");
  return Buffer.concat([header("PaxHeader", { size: data.length, type }), blocks(data)]);
}
/** A whole archive from its parts, ended as tar ends one, and gzipped. */
export const crafted = (...parts: Buffer[]) =>
  gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
