// The keyring's native parts for Linux and Windows (@napi-rs/keyring-<system>) ship no licence text
// and no list of what is built into them, and their project publishes no Cargo.lock. This writes
// release/licences/@napi-rs__keyring-native.txt: the licence files of every Rust crate in them, of
// libdbus (the C library inside the Linux part) and of Rust's own standard library.
//
//   pnpm exec tsx --conditions=source scripts/bundle/keyring-notices.ts
//
// When @napi-rs/keyring changes version, make the list below again. In a copy of the project at its
// tag, resolve as on the day it was published, at the versions the parts name in their own strings
// (builtInto):
//   cargo generate-lockfile, then cargo update -p <crate> --precise <version> for each
//   cargo tree --locked --target <target> -e normal,no-proc-macro --prefix none -f '{p} {l}'
// for x86_64-unknown-linux-gnu, aarch64-unknown-linux-gnu and x86_64-pc-windows-msvc. This refuses
// a list that lacks a crate a part names, and so does the friends' check (scripts/friends/check.ts).
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { crateTexts, get, standardTexts, Texts } from "./licence-texts.ts";
import { builtInto, fetchedPackage, isWindows, keyringPart, TARGETS } from "./sources.ts";

const ROOT = join(import.meta.dirname, "../..");
const OUT = join(ROOT, "release/licences/@napi-rs__keyring-native.txt");

/** The version the list below was made for. */
const KEYRING = "2.1.0";
/** The Rust it was built with (1.98.1): the commit its strings name. */
const RUST = "48a229ceaefd4985c50990b14116b6d856af0985";

/** The crates built into the parts: name, version, licence. */
const CRATES: Record<"both" | "linux" | "windows", string> = {
  both: `
anyhow 1.0.104 MIT OR Apache-2.0
bitflags 2.13.2 MIT OR Apache-2.0
ctor 1.0.13 Apache-2.0 OR MIT
futures 0.3.34 MIT OR Apache-2.0
futures-channel 0.3.34 MIT OR Apache-2.0
futures-core 0.3.34 MIT OR Apache-2.0
futures-executor 0.3.34 MIT OR Apache-2.0
futures-io 0.3.34 MIT OR Apache-2.0
futures-sink 0.3.34 MIT OR Apache-2.0
futures-task 0.3.34 MIT OR Apache-2.0
futures-util 0.3.34 MIT OR Apache-2.0
keyring-core 1.0.0 MIT OR Apache-2.0
libloading 0.9.0 ISC
log 0.4.34 MIT OR Apache-2.0
memchr 2.8.3 Unlicense OR MIT
napi 3.12.4 MIT
napi-sys 3.3.1 MIT
nohash-hasher 0.2.0 Apache-2.0 OR MIT
pin-project-lite 0.2.17 Apache-2.0 OR MIT
rustc-hash 2.1.3 Apache-2.0 OR MIT
slab 0.4.12 MIT
zeroize 1.9.0 Apache-2.0 OR MIT`,
  linux: `
aes 0.8.4 MIT OR Apache-2.0
aes 0.9.3 MIT OR Apache-2.0
async-broadcast 0.7.2 MIT OR Apache-2.0
async-channel 2.5.0 Apache-2.0 OR MIT
async-executor 1.14.0 Apache-2.0 OR MIT
async-io 2.6.0 Apache-2.0 OR MIT
async-lock 3.4.2 Apache-2.0 OR MIT
async-process 2.5.0 Apache-2.0 OR MIT
async-signal 0.2.14 Apache-2.0 OR MIT
async-task 4.7.1 Apache-2.0 OR MIT
atomic-waker 1.1.2 Apache-2.0 OR MIT
block-buffer 0.10.4 MIT OR Apache-2.0
block-buffer 0.12.1 MIT OR Apache-2.0
block-padding 0.3.3 MIT OR Apache-2.0
block-padding 0.4.2 MIT OR Apache-2.0
blocking 1.7.0 Apache-2.0 OR MIT
cbc 0.1.2 MIT OR Apache-2.0
cbc 0.2.1 MIT OR Apache-2.0
cfg-if 1.0.4 MIT OR Apache-2.0
cipher 0.4.4 MIT OR Apache-2.0
cipher 0.5.2 MIT OR Apache-2.0
cmov 0.5.4 Apache-2.0 OR MIT
concurrent-queue 2.5.0 Apache-2.0 OR MIT
const-oid 0.10.2 Apache-2.0 OR MIT
cpubits 0.1.1 MIT OR Apache-2.0
cpufeatures 0.2.17 MIT OR Apache-2.0
cpufeatures 0.3.1 MIT OR Apache-2.0
crossbeam-utils 0.8.23 MIT OR Apache-2.0
crypto-common 0.1.7 MIT OR Apache-2.0
crypto-common 0.2.2 MIT OR Apache-2.0
ctutils 0.4.2 Apache-2.0 OR MIT
dbus 0.9.12 Apache-2.0 OR MIT
dbus-secret-service 4.1.0 MIT OR Apache-2.0
dbus-secret-service-keyring-store 1.0.1 MIT OR Apache-2.0
digest 0.10.7 MIT OR Apache-2.0
digest 0.11.3 MIT OR Apache-2.0
endi 1.1.1 MIT
enumflags2 0.7.12 MIT OR Apache-2.0
errno 0.3.14 MIT OR Apache-2.0
event-listener 5.4.2 Apache-2.0 OR MIT
event-listener-strategy 0.5.4 Apache-2.0 OR MIT
fastrand 2.5.0 Apache-2.0 OR MIT
futures-lite 2.6.1 Apache-2.0 OR MIT
generic-array 0.14.7 MIT
getrandom 0.4.3 MIT OR Apache-2.0
hex 0.4.3 MIT OR Apache-2.0
hkdf 0.12.4 MIT OR Apache-2.0
hkdf 0.13.0 MIT OR Apache-2.0
hmac 0.12.1 MIT OR Apache-2.0
hmac 0.13.0 MIT OR Apache-2.0
hybrid-array 0.4.15 MIT OR Apache-2.0
inout 0.1.4 MIT OR Apache-2.0
inout 0.2.2 MIT OR Apache-2.0
libc 0.2.189 MIT OR Apache-2.0
libdbus-sys 0.2.7 Apache-2.0 OR MIT
linux-keyutils 0.2.5 Apache-2.0 OR MIT
linux-keyutils-keyring-store 1.0.0 MIT OR Apache-2.0
linux-raw-sys 0.12.1 Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT
num 0.4.3 MIT OR Apache-2.0
num-bigint 0.4.8 MIT OR Apache-2.0
num-complex 0.4.6 MIT OR Apache-2.0
num-integer 0.1.47 MIT OR Apache-2.0
num-iter 0.1.46 MIT OR Apache-2.0
num-rational 0.4.2 MIT OR Apache-2.0
num-traits 0.2.19 MIT OR Apache-2.0
once_cell 1.21.4 MIT OR Apache-2.0
ordered-stream 0.2.0 MIT OR Apache-2.0
parking 2.2.1 Apache-2.0 OR MIT
piper 0.2.5 MIT OR Apache-2.0
polling 3.11.0 Apache-2.0 OR MIT
proc-macro2 1.0.107 MIT OR Apache-2.0
quote 1.0.47 MIT OR Apache-2.0
rustix 1.1.4 Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT
secret-service 5.2.0 MIT OR Apache-2.0
serde 1.0.230 MIT OR Apache-2.0
serde_core 1.0.230 MIT OR Apache-2.0
sha2 0.10.9 MIT OR Apache-2.0
sha2 0.11.0 MIT OR Apache-2.0
signal-hook-registry 1.4.8 MIT OR Apache-2.0
subtle 2.6.1 BSD-3-Clause
syn 3.0.5 MIT OR Apache-2.0
tracing 0.1.44 MIT
tracing-core 0.1.36 MIT
typenum 1.20.1 MIT OR Apache-2.0
unicode-ident 1.0.24 (MIT OR Apache-2.0) AND Unicode-3.0
uuid 1.26.1 Apache-2.0 OR MIT
winnow 1.0.4 MIT
zbus 5.19.0 MIT
zbus_names 4.3.4 MIT
zcheapstr 1.1.0 MIT
zvariant 5.15.0 MIT
zvariant_utils 4.2.0 MIT`,
  windows: `
aho-corasick 1.1.5 Unlicense OR MIT
byteorder 1.5.0 Unlicense OR MIT
regex 1.13.1 MIT OR Apache-2.0
regex-automata 0.4.18 MIT OR Apache-2.0
regex-syntax 0.8.11 MIT OR Apache-2.0
windows 0.62.2 MIT OR Apache-2.0
windows-collections 0.3.2 MIT OR Apache-2.0
windows-core 0.62.2 MIT OR Apache-2.0
windows-future 0.3.2 MIT OR Apache-2.0
windows-link 0.2.1 MIT OR Apache-2.0
windows-native-keyring-store 1.1.0 MIT OR Apache-2.0
windows-numerics 0.3.1 MIT OR Apache-2.0
windows-result 0.4.1 MIT OR Apache-2.0
windows-strings 0.5.1 MIT OR Apache-2.0
windows-sys 0.61.2 MIT OR Apache-2.0
windows-threading 0.2.1 MIT OR Apache-2.0`,
};

/**
 * The crates Rust's standard library brings into the parts, at the versions its library/Cargo.lock
 * names: all of them on Linux; cfg-if, hashbrown and rustc-demangle on Windows.
 */
const STANDARD = `
addr2line 0.25.1 Apache-2.0 OR MIT
adler2 2.0.1 0BSD OR MIT OR Apache-2.0
gimli 0.32.3 MIT OR Apache-2.0
hashbrown 0.17.1 MIT OR Apache-2.0
libc 0.2.185 MIT OR Apache-2.0
memchr 2.7.6 Unlicense OR MIT
miniz_oxide 0.8.9 MIT OR Zlib OR Apache-2.0
object 0.37.3 Apache-2.0 OR MIT
rustc-demangle 0.1.27 MIT/Apache-2.0`;

/** Licence files a crate keeps outside its top level. */
const MORE: Record<string, string[]> = {
  "libdbus-sys": ["vendor/dbus/COPYING", "vendor/dbus/AUTHORS"],
  "regex-syntax": ["src/unicode_tables/LICENSE-UNICODE"],
  "tracing-core": ["src/spin/LICENSE"],
};

/** Crates published without the licence file their repository has: where it is. */
const NAPI = "https://raw.githubusercontent.com/napi-rs/napi-rs/napi-v3.12.4/LICENSE";
const ELSEWHERE: Record<string, string> = { napi: NAPI, "napi-sys": NAPI };

interface Crate {
  name: string;
  version: string;
  licence: string;
  where: string;
}
const read = (list: string, where: string): Crate[] =>
  list
    .trim()
    .split("\n")
    .map((line) => {
      const [name = "", version = "", ...licence] = line.split(" ");
      return { name, version, licence: licence.join(" "), where };
    });

const need = createRequire(join(ROOT, "packages/core/package.json"));
const keyring = JSON.parse(readFileSync(need.resolve("@napi-rs/keyring/package.json"), "utf8")) as {
  version: string;
};
if (keyring.version !== KEYRING)
  throw new Error(`@napi-rs/keyring is ${keyring.version}; the list here is ${KEYRING}'s.`);

const crates = [
  ...read(CRATES.both, "Linux and Windows"),
  ...read(CRATES.linux, "Linux"),
  ...read(CRATES.windows, "Windows"),
  ...read(STANDARD, "through Rust's standard library"),
].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1));

const listed = new Set(["libdbus 1.14.4", ...crates.map((c) => `${c.name} ${c.version}`)]);
for (const target of TARGETS) {
  if (target.startsWith("darwin-")) continue;
  const dir = await fetchedPackage(keyringPart(target), KEYRING);
  const file = `keyring.${target}-${isWindows(target) ? "msvc" : "gnu"}.node`;
  const { libraries, rust } = builtInto(readFileSync(join(dir, file)));
  const missing = [...libraries.filter((l) => !listed.has(l)), ...rust.filter((r) => r !== RUST)];
  rmSync(dirname(dir), { recursive: true, force: true });
  if (missing.length) throw new Error(`${target}'s part holds ${missing.join(", ")}: not listed.`);
}

const written = new Texts();
const section = (title: string, lines: string[]) => ["", title, "-".repeat(title.length), ...lines];
const fetched = async (base: string, files: string[]): Promise<[string, string][]> =>
  Promise.all(
    files.map(async (f): Promise<[string, string]> => [f, (await get(`${base}${f}`)).toString()]),
  );

const own = readFileSync(
  join(dirname(need.resolve("@napi-rs/keyring/package.json")), "LICENSE"),
  "utf8",
);
const parts = [
  `@napi-rs/keyring ${KEYRING}'s native parts for Linux and Windows, and the libraries built into them`,
  "",
  "Generated by scripts/bundle/keyring-notices.ts. The parts are built by the napi-rs project from https://github.com/Brooooooklyn/keyring-node, under the module's own licence, which comes first. The licence files of each library built into them follow, taken from its published source at the version named.",
  ...section(
    `@napi-rs/keyring ${KEYRING} (MIT)`,
    written.lines("@napi-rs/keyring", [["LICENSE", own]]),
  ),
  ...section("libdbus 1.14.4 (AFL-2.1 OR GPL-2.0-or-later)", [
    "The D-Bus project's C library, in the Linux parts only, built from the copy inside the crate libdbus-sys 0.2.7; Pompom passes it on under the Academic Free License 2.1, unmodified. That licence asks that you agree to it: by using or passing on this copy of libdbus you accept its terms. They and the library's authors are given with that crate, below.",
    "Source: https://crates.io/crates/libdbus-sys/0.2.7 and https://dbus.freedesktop.org/releases/dbus/dbus-1.14.4.tar.xz",
  ]),
  ...section("Rust's standard library 1.98.1 (MIT OR Apache-2.0)", [
    `Source: https://github.com/rust-lang/rust/tree/${RUST}/library`,
    ...written.lines(
      "Rust's standard library",
      await fetched(`https://raw.githubusercontent.com/rust-lang/rust/${RUST}/`, [
        "COPYRIGHT",
        "LICENSE-APACHE",
        "LICENSE-MIT",
        "LICENSES/Unicode-3.0.txt",
        "library/compiler-builtins/LICENSE.txt",
      ]),
    ),
  ]),
];
for (const c of crates) {
  let texts = await crateTexts(c.name, c.version, MORE[c.name]);
  const elsewhere = ELSEWHERE[c.name];
  if (elsewhere) texts = [["LICENSE", (await get(elsewhere)).toString()]];
  parts.push(
    ...section(`${c.name} ${c.version} (${c.licence})`, [
      `Source: https://crates.io/crates/${c.name}/${c.version} (${c.where})`,
      ...(texts.length
        ? written.lines(`${c.name} ${c.version}`, texts)
        : await standardTexts(c.licence)),
    ]),
  );
}
writeFileSync(OUT, `${parts.join("\n").replace(/\r/g, "").trim()}\n`);
console.log(`${OUT}: ${crates.length} crates`);
