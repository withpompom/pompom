// Just enough of Windows' shortcut format ([MS-SHLLINK]) to read what a browser wrote when Pompom
// was installed as an app: the program the shortcut starts and its arguments. Never runs anything;
// a file that is not a well-formed shortcut reads as undefined.

const HEADER_SIZE = 0x4c;
const LINK_CLSID = "0114020000000000c000000000000046";
const HAS_ID_LIST = 0x1;
const HAS_LINK_INFO = 0x2;
const HAS_NAME = 0x4;
const HAS_RELATIVE_PATH = 0x8;
const HAS_WORKING_DIR = 0x10;
const HAS_ARGUMENTS = 0x20;
const HAS_ICON = 0x40;
const IS_UNICODE = 0x80;

export interface ShellLink {
  /** The program, from the shortcut's own record of where it points, when it says. */
  target?: string;
  /** The arguments the shortcut gives the program. */
  args: string;
}

export function readShellLink(bytes: Buffer): ShellLink | undefined {
  try {
    if (bytes.length < HEADER_SIZE || bytes.readUInt32LE(0) !== HEADER_SIZE) return undefined;
    if (bytes.subarray(4, 20).toString("hex") !== LINK_CLSID) return undefined;
    const flags = bytes.readUInt32LE(0x14);
    let at = HEADER_SIZE;
    if (flags & HAS_ID_LIST) at += 2 + bytes.readUInt16LE(at);
    let target: string | undefined;
    if (flags & HAS_LINK_INFO) {
      const size = bytes.readUInt32LE(at);
      const headerSize = bytes.readUInt32LE(at + 4);
      const infoFlags = bytes.readUInt32LE(at + 8);
      // The block as the specification has it: its header 0x1C bytes, or 0x24 and more with the
      // UTF-16 offsets, within the block, which lies within the file.
      if (headerSize !== 0x1c && headerSize < 0x24) return undefined;
      if (size < headerSize || at + size > bytes.length) return undefined;
      const block = bytes.subarray(at, at + size);
      // VolumeIDAndLocalBasePath: the local path, in the system's code page or (newer) in UTF-16.
      if (infoFlags & 0x1) {
        const inBlock = (offset: number) => offset >= headerSize && offset < size;
        // The local path's offset is in every such block, and must lie within it (Codex).
        const ansiOffset = block.readUInt32LE(0x10);
        if (!inBlock(ansiOffset)) return undefined;
        if (headerSize >= 0x24) {
          const unicodeOffset = block.readUInt32LE(0x1c);
          if (unicodeOffset) {
            if (!inBlock(unicodeOffset)) return undefined;
            target = readUtf16z(block, unicodeOffset);
            if (target === undefined) return undefined;
          }
        }
        if (target === undefined) {
          target = readAsciiz(block, ansiOffset);
          if (target === undefined) return undefined;
        }
      }
      at += size;
    }
    const unicode = (flags & IS_UNICODE) !== 0;
    const readString = () => {
      const count = bytes.readUInt16LE(at);
      at += 2;
      const length = unicode ? count * 2 : count;
      if (at + length > bytes.length) throw new RangeError("past the end");
      const s = bytes.subarray(at, at + length).toString(unicode ? "utf16le" : "latin1");
      at += length;
      return s;
    };
    if (flags & HAS_NAME) readString();
    const relative = flags & HAS_RELATIVE_PATH ? readString() : undefined;
    if (flags & HAS_WORKING_DIR) readString();
    const args = flags & HAS_ARGUMENTS ? readString() : "";
    if (flags & HAS_ICON) readString();
    const program = target ?? relative;
    return program ? { target: program, args } : { args };
  } catch {
    return undefined;
  }
}

/** A string ended by a zero within `bytes`; undefined when it runs to the end unended. */
function readAsciiz(bytes: Buffer, from: number): string | undefined {
  const end = bytes.indexOf(0, from);
  return end < 0 ? undefined : bytes.subarray(from, end).toString("latin1");
}

function readUtf16z(bytes: Buffer, from: number): string | undefined {
  for (let end = from; end + 1 < bytes.length; end += 2)
    if (bytes[end] === 0 && bytes[end + 1] === 0)
      return bytes.subarray(from, end).toString("utf16le");
  return undefined;
}
