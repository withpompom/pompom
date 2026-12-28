// Small made-up Mach-O files for the bundle check's tests (scripts/friends/macho.ts): just a header
// and load commands, each field placed by hand, so every way a file can be wrong can be made.

export const ARM64 = 0x0100000c;
export const X86_64 = 0x01000007;
export const LC_BUILD_VERSION = 0x32;
export const LC_VERSION_MIN_MACOSX = 0x24;

export const packed = (major: number, minor = 0, patch = 0) => (major << 16) | (minor << 8) | patch;

export interface Command {
  cmd: number;
  /** The words after cmd and cmdsize, each four bytes. */
  words: number[];
  /** Write this cmdsize in place of the true one. */
  size?: number;
}

export const build = (minos: number, platform = 1, ntools = 0): Command => ({
  cmd: LC_BUILD_VERSION,
  words: [platform, minos, minos, ntools, ...Array(ntools * 2).fill(0)],
});
export const legacy = (version: number): Command => ({
  cmd: LC_VERSION_MIN_MACOSX,
  words: [version, version],
});

/** A thin 64-bit Mach-O file, little-endian unless `big`. */
export function thin(
  cpu: number,
  commands: Command[],
  o: { big?: boolean; ncmds?: number; sizeofcmds?: number; wide?: boolean; sub?: number } = {},
): Buffer {
  const wide = o.wide ?? true;
  const header = wide ? 32 : 28;
  const bodies = commands.map((c) => {
    const b = Buffer.alloc(8 + c.words.length * 4);
    const w = (at: number, v: number) => (o.big ? b.writeUInt32BE(v, at) : b.writeUInt32LE(v, at));
    w(0, c.cmd);
    w(4, c.size ?? b.length);
    c.words.forEach((v, i) => {
      w(8 + i * 4, v);
    });
    return b;
  });
  const cmds = Buffer.concat(bodies);
  const h = Buffer.alloc(header);
  const w = (at: number, v: number) => (o.big ? h.writeUInt32BE(v, at) : h.writeUInt32LE(v, at));
  w(0, wide ? 0xfeedfacf : 0xfeedface);
  w(4, cpu);
  w(8, o.sub ?? 0);
  w(12, 6);
  w(16, o.ncmds ?? commands.length);
  w(20, o.sizeofcmds ?? cmds.length);
  return Buffer.concat([h, cmds, Buffer.alloc(128)]);
}

const PAGE = 16384;

export interface Slice {
  cpu: number;
  /** The processor subtype; arm64e is 2. */
  sub?: number;
  body: Buffer;
  offset?: number;
  size?: number;
  align?: number;
}

/** A universal file holding these slices, each on a 16 KiB page (arm64's) unless told. */
export function fat(
  slices: Slice[],
  o: { wide?: boolean; count?: number; tableSize?: number } = {},
): Buffer {
  const wide = o.wide ?? false;
  const entry = wide ? 32 : 20;
  const parts: Buffer[] = [];
  const table = Buffer.alloc(o.tableSize ?? 8 + slices.length * entry);
  table.writeUInt32BE(wide ? 0xcafebabf : 0xcafebabe, 0);
  table.writeUInt32BE(o.count ?? slices.length, 4);
  let at = PAGE;
  slices.forEach((s, i) => {
    const e = 8 + i * entry;
    const offset = s.offset ?? at;
    table.writeUInt32BE(s.cpu, e);
    table.writeUInt32BE(s.sub ?? 0, e + 4);
    if (wide) {
      table.writeBigUInt64BE(BigInt(offset), e + 8);
      table.writeBigUInt64BE(BigInt(s.size ?? s.body.length), e + 16);
      table.writeUInt32BE(s.align ?? 14, e + 24);
    } else {
      table.writeUInt32BE(offset, e + 8);
      table.writeUInt32BE(s.size ?? s.body.length, e + 12);
      table.writeUInt32BE(s.align ?? 14, e + 16);
    }
    parts.push(s.body);
    at += Math.ceil(s.body.length / PAGE) * PAGE;
  });
  const out = Buffer.alloc(Math.max(at, PAGE));
  let place = PAGE;
  slices.forEach((s, i) => {
    const offset = s.offset ?? place;
    parts[i]?.copy(out, offset);
    place += Math.ceil(s.body.length / PAGE) * PAGE;
  });
  // The table last, so a slice placed over it (a broken file) cannot hide it.
  table.copy(out, 0);
  return out;
}
