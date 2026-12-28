// Zips made by hand, for tests: hostile ones no tool would make (a name that climbs out, a link, a
// size that lies). Used only by tests.
import { crc32, deflateRawSync } from "node:zlib";

export interface TestEntry {
  name: string | Buffer;
  data?: Buffer | string;
  stored?: boolean;
  link?: boolean;
  encrypted?: boolean;
  /** Claim another size than the real one, as a hostile zip would. */
  claim?: number;
  utf8Flag?: boolean;
}

/** A zip made by hand, so tests can make the hostile ones no tool would. */
export function makeZip(entries: TestEntry[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = typeof e.name === "string" ? Buffer.from(e.name, "utf8") : e.name;
    const data = Buffer.from(e.data ?? "");
    const body = e.stored ? data : deflateRawSync(data);
    const method = e.stored ? 0 : 8;
    const flags = (e.encrypted ? 0x1 : 0) | (e.utf8Flag === false ? 0 : 0x800);
    const crc = crc32(data);
    const size = e.claim ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(flags, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(((e.link ? 0o120777 : 0o100644) << 16) >>> 0, 38);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(entries.length, 0xffff), 8);
  end.writeUInt16LE(Math.min(entries.length, 0xffff), 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
