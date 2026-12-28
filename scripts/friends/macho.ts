// The minimum macOS every native file in a Mac bundle declares (docs/release-mac-fallback-plan.md,
// part 2). A release may be built on more than one kind of GitHub Mac; what it ships must still run
// on Pompom's own minimum, macOS 14.0, so every Mach-O file, wherever it lies, is read here and must
// say so. This reads what each file declares (its deployment target); that the bundle truly runs on
// macOS 14 is shown by the by-hand checks on a macOS 14 Mac, not by this.
//
// A file is recognised by its first bytes, never its name. A file with a Mach-O start whose
// structure does not hold is a finding, never skipped. A Mach-O file inside an archive inside the
// bundle is not seen: the allowlist admits no archive names, but it checks paths, not contents.

/** Pompom's own minimum macOS, packed as Mach-O packs it (xxxx.yy.zz). */
export const MIN_MACOS = 14 << 16;

const CPU_X86_64 = 0x01000007;
const CPU_ARM64 = 0x0100000c;
const CPUS: Record<string, number> = { x64: CPU_X86_64, arm64: CPU_ARM64 };
const CPU_NAME: Record<number, string> = { [CPU_X86_64]: "x86_64", [CPU_ARM64]: "arm64" };

const LC_VERSION_MIN_MACOSX = 0x24;
/** The other platforms' old commands: iOS, tvOS, watchOS. */
const LC_VERSION_MIN_OTHER = new Set([0x25, 0x2f, 0x30]);
const LC_BUILD_VERSION = 0x32;
const PLATFORM_MACOS = 1;
/** Mac Catalyst: allowed only beside macOS in one file ("zippered"), as Apple's own libraries are. */
const PLATFORM_MACCATALYST = 6;
/** Each slice starts on its processor's page, as macOS requires: 16 KiB on arm64, 4 KiB on Intel. */
const PAGE: Record<number, number> = { [CPU_ARM64]: 16384, [CPU_X86_64]: 4096 };
/** The arm64 subtypes Node for arm64 loads: ALL and v8, never arm64e (2). */
const ARM64_PLAIN = new Set([0, 1]);
/** Whether a process for `cpu` loads an image of this processor and subtype. */
const loadable = (cpu: number, imageCpu: number, sub: number) =>
  imageCpu === cpu && (cpu !== CPU_ARM64 || ARM64_PLAIN.has(sub));

/** At most this many sentences about one file: a hostile file cannot fill memory with them. */
const MAX_PROBLEMS = 12;

/** At most this many slices in a universal file: a Mac file holds one or two. */
const MAX_SLICES = 8;

export const version = (v: number) => `${v >>> 16}.${(v >>> 8) & 0xff}.${v & 0xff}`;

/** Whether these first bytes start a Mach-O file, thin or universal, in any form. */
export function looksMachO(b: Buffer): boolean {
  if (b.length < 4) return false;
  const m = b.readUInt32BE(0);
  return [
    0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xcafebabf, 0xbebafeca, 0xbfbafeca,
  ].includes(m);
}

/** Whether these first bytes start a Linux program or library (ELF), which no Mac bundle holds. */
export const looksElf = (b: Buffer) => b.length >= 4 && b.readUInt32BE(0) === 0x7f454c46;

/**
 * Files a Mac bundle holds that must be Mach-O: Node, and every native part, whatever system its
 * name gives, so another system's prebuild in a Mac bundle is refused, not skipped.
 */
export const mustBeMachO = (rel: string) =>
  rel === "libexec/node" || /\.(node|dylib|so(\.[\d.]*)?|dll|exe)$/.test(rel);

/**
 * What is wrong with one file of a Mac bundle for the processor `arch` ("arm64" or "x64"), as plain
 * sentences; empty when it is not Mach-O or declares what it must.
 */
export function machoProblems(b: Buffer, arch: string, rel = ""): string[] {
  const cpu = CPUS[arch];
  if (cpu === undefined) return [`no Mac processor called ${arch}`];
  if (looksElf(b)) return ["a Linux program (ELF), which a Mac bundle never holds"];
  if (!looksMachO(b))
    return mustBeMachO(rel) ? ["is not a Mach-O file, though a Mac bundle's native part"] : [];
  const magic = b.readUInt32BE(0);
  if (magic === 0xbebafeca || magic === 0xbfbafeca)
    return ["a universal file in little-endian form, which macOS does not load"];
  if (magic === 0xcafebabe || magic === 0xcafebabf) return universal(b, cpu, magic === 0xcafebabf);
  const s = slice(b, 0, b.length);
  if (typeof s === "string") return [s];
  const out = s.problems;
  if (s.cpu !== cpu)
    out.unshift(`built for ${CPU_NAME[s.cpu] ?? `processor 0x${s.cpu.toString(16)}`}, not ${arch}`);
  else if (!s.loads) out.unshift(LOADS);
  else if (!loadable(cpu, s.cpu, s.sub))
    out.unshift(`built for arm64 subtype ${s.sub}, not plain arm64`);
  return out.slice(0, MAX_PROBLEMS);
}

const LOADS = "a 32-bit or big-endian image, which a 64-bit Mac does not load";

function universal(b: Buffer, cpu: number, wide: boolean): string[] {
  if (b.length < 8) return ["a universal file cut short before its slice count"];
  let n = b.readUInt32BE(4);
  if (n < 1 || n > MAX_SLICES) return [`a universal file naming ${n} slices`];
  const entry = wide ? 32 : 20;
  if (8 + n * entry > b.length) return ["a universal file whose slice table runs past its end"];
  // macOS also loads one plain arm64 entry (ALL or v8, read as written) just past a 32-bit table's
  // count, left from early iPhone tools: such an entry is a slice like any other, checked the same way.
  if (
    !wide &&
    8 + (n + 1) * entry <= b.length &&
    b.readUInt32BE(8 + n * entry) === CPU_ARM64 &&
    ARM64_PLAIN.has(b.readUInt32BE(8 + n * entry + 4))
  )
    n++;
  if (n > MAX_SLICES) return [`a universal file naming ${n} slices`];
  const tableEnd = 8 + n * entry;
  const out: string[] = [];
  const spans: [number, number][] = [];
  let found = false;
  const kinds: string[] = [];
  for (let i = 0; i < n; i++) {
    const at = 8 + i * entry;
    const sliceCpu = b.readUInt32BE(at);
    // arm64 and arm64e are one processor type with two subtypes, and Apple ships both in one file.
    const sub = b.readUInt32BE(at + 4) & 0x00ffffff;
    const kind = `${sliceCpu}:${sub}`;
    const offset = wide ? Number(b.readBigUInt64BE(at + 8)) : b.readUInt32BE(at + 8);
    const size = wide ? Number(b.readBigUInt64BE(at + 16)) : b.readUInt32BE(at + 12);
    const align = b.readUInt32BE(at + (wide ? 24 : 16));
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || size === 0) {
      out.push(`slice ${i + 1} has an impossible place or size`);
      continue;
    }
    if (offset < tableEnd || offset + size > b.length) {
      out.push(`slice ${i + 1} lies outside the file`);
      continue;
    }
    if (align > 15 || offset % 2 ** align !== 0) {
      out.push(`slice ${i + 1} is not aligned as its table says`);
      continue;
    }
    const page = PAGE[sliceCpu];
    if (page !== undefined && offset % page !== 0) {
      out.push(`slice ${i + 1} does not start on a ${page / 1024} KiB page, as macOS needs`);
      continue;
    }
    if (spans.some(([a, z]) => offset < z && a < offset + size)) {
      out.push(`slice ${i + 1} overlaps another`);
      continue;
    }
    spans.push([offset, offset + size]);
    if (sliceCpu !== CPU_ARM64 && sliceCpu !== CPU_X86_64) {
      out.push(`slice ${i + 1} is for processor 0x${sliceCpu.toString(16)}, not a Mac's`);
      continue;
    }
    if (kinds.includes(kind)) out.push(`two slices for ${CPU_NAME[sliceCpu]}`);
    kinds.push(kind);
    if (loadable(cpu, sliceCpu, sub)) found = true;
    const s = slice(b, offset, size);
    if (typeof s === "string") {
      out.push(`slice ${i + 1}: ${s}`);
      continue;
    }
    if (s.cpu !== sliceCpu || s.sub !== sub)
      out.push(`slice ${i + 1}'s own header names another processor`);
    else if (!s.loads) out.push(`slice ${i + 1}: ${LOADS}`);
    for (const p of s.problems) out.push(`slice ${i + 1} (${CPU_NAME[sliceCpu]}): ${p}`);
    if (out.length >= MAX_PROBLEMS) break;
  }
  if (!out.length && !found) out.push(`no slice for ${CPU_NAME[cpu]}`);
  return out.slice(0, MAX_PROBLEMS);
}

/** One thin Mach-O image at `start`, `size` bytes long: its processor and what is wrong with it. */
function slice(
  whole: Buffer,
  start: number,
  size: number,
): string | { cpu: number; sub: number; loads: boolean; problems: string[] } {
  const b = whole.subarray(start, start + size);
  if (b.length < 28) return "cut short before its header ends";
  const le = b.readUInt32LE(0);
  const be = b.readUInt32BE(0);
  let little: boolean;
  let wide: boolean;
  if (le === 0xfeedface || le === 0xfeedfacf) {
    little = true;
    wide = le === 0xfeedfacf;
  } else if (be === 0xfeedface || be === 0xfeedfacf) {
    little = false;
    wide = be === 0xfeedfacf;
  } else return "not a Mach-O image";
  const u32 = (at: number) => (little ? b.readUInt32LE(at) : b.readUInt32BE(at));
  const header = wide ? 32 : 28;
  if (b.length < header) return "cut short before its header ends";
  const cpu = u32(4);
  const sub = u32(8) & 0x00ffffff;
  const ncmds = u32(16);
  const sizeofcmds = u32(20);
  if (header + sizeofcmds > b.length) return "its load commands run past its end";
  const align = wide ? 8 : 4;
  const problems: string[] = [];
  const add = (p: string) => {
    if (problems.length < MAX_PROBLEMS && !problems.includes(p)) problems.push(p);
  };
  // The first minimum, the first that differs from it, and the first past Pompom's: all a verdict
  // needs, so a file of many commands keeps nothing more.
  let first: number | undefined;
  let other: number | undefined;
  let late: number | undefined;
  const min = (m: number) => {
    if (first === undefined) first = m;
    else if (m !== first && other === undefined) other = m;
    if (m > MIN_MACOS && late === undefined) late = m;
  };
  let catalyst = false;
  let at = header;
  for (let i = 0; i < ncmds; i++) {
    if (at + 8 > header + sizeofcmds)
      return `load command ${i + 1} of ${ncmds} lies past sizeofcmds`;
    const cmd = u32(at);
    const cmdsize = u32(at + 4);
    if (cmdsize < 8 || cmdsize % align !== 0 || at + cmdsize > header + sizeofcmds)
      return `load command ${i + 1} has a size that does not fit`;
    if (cmd === LC_BUILD_VERSION) {
      if (cmdsize < 24) return "a build version command cut short";
      const ntools = u32(at + 20);
      if (cmdsize !== 24 + 8 * ntools)
        return "a build version command whose tool count does not fit";
      const platform = u32(at + 8);
      if (platform === PLATFORM_MACOS) min(u32(at + 12));
      else if (platform === PLATFORM_MACCATALYST) catalyst = true;
      else add(`built for platform ${platform}, not macOS`);
    } else if (cmd === LC_VERSION_MIN_MACOSX) {
      if (cmdsize !== 16) return "a minimum macOS command of the wrong size";
      min(u32(at + 8));
    } else if (LC_VERSION_MIN_OTHER.has(cmd)) add("built for an Apple system other than macOS");
    at += cmdsize;
  }
  if (at !== header + sizeofcmds)
    return `its ${ncmds} load commands do not fill sizeofcmds exactly`;
  if (catalyst && first === undefined) add("built for Mac Catalyst alone, not macOS");
  if (first === undefined && !problems.length) add("names no minimum macOS");
  if (first !== undefined && other !== undefined)
    add(`names two minimums: ${version(first)} and ${version(other)}`);
  if (late !== undefined) add(`needs macOS ${version(late)}, later than ${version(MIN_MACOS)}`);
  return { cpu, sub, loads: little && wide, problems };
}
