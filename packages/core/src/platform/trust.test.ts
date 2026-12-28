// Trusting Pompom's authority, with stand-ins for Apple's `security` and NSS's `certutil`: the
// exact commands asked for, the stores found on Linux, and what is left when a store cannot be
// reached. The real keychain, trust settings and NSS databases are never touched.

import { X509Certificate } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeAuthority, makeServer } from "../https/certs.ts";
import {
  linuxTrust,
  macTrust,
  nssDatabases,
  nssNickname,
  sha1Of,
  WINDOWS_ROOT,
  windowsTrust,
} from "./trust.ts";
import { powershellInput } from "./windows-programs.ts";

let dir: string;
let calls: string;
let authority: { file: string; fingerprint: string };

/**
 * The stand-ins (security, certutil, PowerShell) are shell scripts, which Windows cannot run
 * (Windows CI 41857365581: every one failed); Windows itself runs the real PowerShell in the
 * by-hand passes on the Windows 11 test machine.
 */
const standInsRun = process.platform !== "win32";
/** A test that runs a stand-in, so not on Windows itself. */
const itStandIn = standInsRun ? it : it.skip;

/** A stand-in program: logs its arguments, one call a line, and exits with the code in `codes`. */
function standIn(name: string, script = ""): string {
  const file = join(dir, name);
  writeFileSync(
    file,
    `#!/bin/sh
echo "${name} $*" >> "${calls}"
${script}
code=$(cat "${dir}/${name}.code" 2>/dev/null || echo 0)
exit "$code"
`,
  );
  chmodSync(file, 0o755);
  return file;
}
const exits = (name: string, code: number) =>
  writeFileSync(join(dir, `${name}.code`), String(code));
const called = () => readFileSync(calls, "utf8").trim().split("\n").filter(Boolean);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-trust-"));
  const ca = await makeAuthority({ host: "pompom-test.localhost" });
  authority = { file: join(dir, "authority.pem"), fingerprint: ca.fingerprint };
  writeFileSync(authority.file, ca.cert);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  calls = join(dir, `calls-${Math.random().toString(16).slice(2)}`);
  writeFileSync(calls, "");
  for (const n of ["security", "certutil"]) rmSync(join(dir, `${n}.code`), { force: true });
});

describe.skipIf(!standInsRun)("on a Mac", () => {
  const keychain = () => join(dir, "test.keychain-db");

  it("adds the authority to the login keychain as a root for web servers, this user only", async () => {
    const security = standIn("security");
    const r = await macTrust.add(authority, { security, keychain: keychain() });
    expect(r).toEqual({ reached: [`keychain:${keychain()}`], failed: [] });
    // No -d (the whole computer's settings): this user's own, for SSL only.
    expect(called()).toEqual([
      `security add-trusted-cert -r trustRoot -p ssl -k ${keychain()} ${authority.file}`,
    ]);
  });

  it("says plainly when macOS did not add it (the password window declined)", async () => {
    const security = standIn(
      "security",
      'echo "SecTrustSettingsSetTrustSettings: The authorization was canceled by the user." >&2',
    );
    exits("security", 1);
    const r = await macTrust.add(authority, { security, keychain: keychain() });
    expect(r.reached).toEqual([]);
    expect(r.failed[0]?.why).toMatch(/macOS did not add it \(.*canceled by the user/);
  });

  it("checks the server certificate with the system's own trust, never as a root itself", async () => {
    const security = standIn("security");
    const server = { file: join(dir, "server.pem"), host: "pompom-test.localhost", authority };
    expect(await macTrust.trusts(server, { security })).toBe(true);
    expect(called()).toEqual([
      `security verify-cert -c ${server.file} -p ssl -s pompom-test.localhost`,
    ]);
    exits("security", 1);
    expect(await macTrust.trusts(server, { security })).toBe(false);
  });

  it("removes the trust setting and the certificate with its own setting, by its SHA-1, then checks it is gone", async () => {
    const security = standIn(
      "security",
      `if [ "$1" = trust-settings-export ]; then echo "<plist/>" > "$2"; fi`,
    );
    const store = `keychain:${keychain()}`;
    expect(await macTrust.remove(authority, [store], { security })).toEqual({
      removed: [store],
      left: [],
    });
    const sha1 = sha1Of(readFileSync(authority.file, "utf8"));
    expect(sha1).toMatch(/^[0-9A-F]{40}$/);
    const c = called();
    expect(c.slice(0, 3)).toEqual([
      `security remove-trusted-cert ${authority.file}`,
      `security delete-certificate -t -Z ${sha1} ${keychain()}`,
      `security find-certificate -a -Z ${keychain()}`,
    ]);
    expect(c[3]).toMatch(/^security trust-settings-export \S+trust\.plist$/);
  });

  it("keeps the authority listed, deleting nothing, when the password window is cancelled", async () => {
    const security = standIn(
      "security",
      `if [ "$1" = remove-trusted-cert ]; then echo "SecTrustSettingsRemoveTrustSettings: The authorization was canceled by the user." >&2; exit 1; fi`,
    );
    const store = `keychain:${keychain()}`;
    expect(await macTrust.remove(authority, [store], { security })).toEqual({
      removed: [],
      left: [store],
    });
    expect(called()).toEqual([`security remove-trusted-cert ${authority.file}`]);
  });

  it("goes on when there was no trust setting to remove", async () => {
    const security = standIn(
      "security",
      `if [ "$1" = remove-trusted-cert ]; then echo "SecTrustSettingsRemoveTrustSettings: The specified item could not be found in the keychain." >&2; exit 1; fi
if [ "$1" = trust-settings-export ]; then echo "No Trust Settings were found." >&2; exit 1; fi`,
    );
    const store = `keychain:${keychain()}`;
    expect((await macTrust.remove(authority, [store], { security })).removed).toEqual([store]);
  });

  it("keeps the authority listed while the keychain or the trust settings still name it", async () => {
    const sha1 = sha1Of(readFileSync(authority.file, "utf8"));
    const store = `keychain:${keychain()}`;
    const inKeychain = standIn(
      "security",
      `if [ "$1" = find-certificate ]; then echo "SHA-1 hash: ${sha1}"; fi`,
    );
    expect((await macTrust.remove(authority, [store], { security: inKeychain })).left).toEqual([
      store,
    ]);
    const inSettings = standIn(
      "security",
      `if [ "$1" = trust-settings-export ]; then printf '<plist><dict><key>trustList</key><dict><key>${sha1}</key><dict/></dict></dict></plist>' > "$2"; fi`,
    );
    expect((await macTrust.remove(authority, [store], { security: inSettings })).left).toEqual([
      store,
    ]);
  });

  it("keeps a store listed when the certificate could not be taken out", async () => {
    const security = standIn("security", 'echo "something else went wrong" >&2');
    exits("security", 1);
    const store = `keychain:${keychain()}`;
    expect(await macTrust.remove(authority, [store, "nss:/elsewhere"], { security })).toEqual({
      removed: [],
      left: [store, "nss:/elsewhere"],
    });
  });

  it("refuses to run the system's own security program under the test runner", async () => {
    await expect(macTrust.add(authority, { keychain: keychain() })).rejects.toThrow(
      /stand-in for security/,
    );
  });
});

describe.skipIf(!standInsRun)("on a Linux desktop", () => {
  let home: string;
  const profile = (p: string) => {
    mkdirSync(p, { recursive: true });
    writeFileSync(join(p, "cert9.db"), "");
    return p;
  };

  beforeEach(() => {
    home = mkdtempSync(join(dir, "home-"));
  });

  it("finds each of Chrome's NSS databases that exists, and every Firefox profile", () => {
    const older = profile(join(home, ".pki", "nssdb"));
    expect(nssDatabases({ home, env: {} })).toEqual([older]);
    const newer = profile(join(home, ".local", "share", "pki", "nssdb"));
    const plain = profile(join(home, ".mozilla", "firefox", "abc.default-release"));
    const snap = profile(
      join(home, "snap", "firefox", "common", ".mozilla", "firefox", "x.default"),
    );
    const flatpak = profile(
      join(home, ".var", "app", "org.mozilla.firefox", ".mozilla", "firefox", "y.default"),
    );
    // A folder without a database is not a profile.
    mkdirSync(join(home, ".mozilla", "firefox", "Crash Reports"), { recursive: true });
    // The older one too: a Chromium that finds it keeps using it, beside the newer one (Codex).
    expect(nssDatabases({ home, env: {} })).toEqual([newer, older, plain, snap, flatpak]);
  });

  it("follows XDG_DATA_HOME for Chrome's database when it is an absolute path", () => {
    const data = join(home, "data");
    const db = profile(join(data, "pki", "nssdb"));
    expect(nssDatabases({ home, env: { XDG_DATA_HOME: data } })).toEqual([db]);
    expect(nssDatabases({ home, env: { XDG_DATA_HOME: "relative" } })).toEqual([]);
  });

  it("adds the authority to each as one for web servers only", async () => {
    const certutil = standIn("certutil");
    const chrome = profile(join(home, ".pki", "nssdb"));
    const firefox = profile(join(home, ".mozilla", "firefox", "p.default"));
    const r = await linuxTrust.add(authority, { certutil, home, env: {} });
    expect(r).toEqual({ reached: [`nss:${chrome}`, `nss:${firefox}`], failed: [] });
    const nick = nssNickname(authority.fingerprint);
    expect(called()).toEqual([
      `certutil -A -d sql:${chrome} -n ${nick} -t C,, -i ${authority.file}`,
      `certutil -A -d sql:${firefox} -n ${nick} -t C,, -i ${authority.file}`,
    ]);
  });

  /**
   * A certutil that answers `-L` with a listing (`listing.txt`) and `-L -n … -a` with the PEM
   * kept for it (`listed.pem`), as NSS does.
   */
  const listingCertutil = (listing: string, pem: string) => {
    writeFileSync(join(dir, "listing.txt"), listing);
    writeFileSync(join(dir, "listed.pem"), pem);
    return standIn(
      "certutil",
      `case "$*" in *" -a"*) cat "${dir}/listed.pem";; *"-L"*) cat "${dir}/listing.txt";; esac`,
    );
  };
  const listingOf = (nick: string, flags: string) =>
    `\nCertificate Nickname                                         Trust Attributes\n                                                             SSL,S/MIME,JAR/XPI\n\nSome Other CA                                                 CT,C,C\n${nick.padEnd(60)} ${flags}\n`;

  it("trusts only this very authority, held for web servers, in every store", async () => {
    const chrome = profile(join(home, ".pki", "nssdb"));
    const firefox = profile(join(home, ".mozilla", "firefox", "p.default"));
    const nick = nssNickname(authority.fingerprint);
    const pem = readFileSync(authority.file, "utf8");
    const server = { file: "s.pem", host: "pompom-test.localhost", authority };
    const o = { home, env: {} };
    expect(
      await linuxTrust.trusts(server, {
        ...o,
        certutil: listingCertutil(listingOf(nick, "C,,"), pem),
      }),
    ).toBe(true);
    expect(called()).toEqual([
      `certutil -L -d sql:${chrome}`,
      `certutil -L -d sql:${chrome} -n ${nick} -a`,
      `certutil -L -d sql:${firefox}`,
      `certutil -L -d sql:${firefox} -n ${nick} -a`,
    ]);
    // Its trust taken away: listed still, by name, but browsers refuse it (Codex).
    for (const flags of [",,", "c,,", ",C,"])
      expect(
        await linuxTrust.trusts(server, {
          ...o,
          certutil: listingCertutil(listingOf(nick, flags), pem),
        }),
      ).toBe(false);
    // Another certificate under the same name: its whole fingerprint does not match.
    const other = (await makeAuthority({ host: "pompom-test.localhost" })).cert;
    expect(
      await linuxTrust.trusts(server, {
        ...o,
        certutil: listingCertutil(listingOf(nick, "C,,"), other),
      }),
    ).toBe(false);
    // Not listed at all.
    expect(
      await linuxTrust.trusts(server, {
        ...o,
        certutil: listingCertutil(listingOf("Other", "C,,"), pem),
      }),
    ).toBe(false);
  });

  it("says how to install certutil when it is missing, and when no browser store is found", async () => {
    profile(join(home, ".pki", "nssdb"));
    const r = await linuxTrust.add(authority, {
      certutil: join(dir, "no-such-certutil"),
      home,
      env: {},
    });
    expect(r.failed[0]?.why).toMatch(/libnss3-tools/);
    const none = await linuxTrust.add(authority, {
      certutil: standIn("certutil"),
      home: mkdtempSync(join(dir, "empty-")),
      env: {},
    });
    expect(none.failed[0]?.why).toMatch(/open Chrome or Firefox once/);
  });

  it("removes it from each listed store, and keeps one it cannot reach now listed", async () => {
    const certutil = standIn("certutil");
    const chrome = profile(join(home, ".pki", "nssdb"));
    const gone = join(home, "removed-disk", "profile");
    expect(
      await linuxTrust.remove(authority, [`nss:${chrome}`, `nss:${gone}`], { certutil }),
    ).toEqual({ removed: [`nss:${chrome}`], left: [`nss:${gone}`] });
    // Nothing of Pompom's listed there: already gone, so nothing is deleted.
    expect(called()).toEqual([`certutil -L -d sql:${chrome}`]);
    // A database that cannot be listed cannot be checked: it stays listed.
    exits("certutil", 255);
    expect(await linuxTrust.remove(authority, [`nss:${chrome}`], { certutil })).toEqual({
      removed: [],
      left: [`nss:${chrome}`],
    });
  });

  /**
   * A certutil standing in for NSS with several of Pompom's authorities in one database. Each name
   * holds one certificate; `-L -n … -a` exports every certificate in the named one's group (NSS's
   * subject), as NSS does for certificates sharing a subject; `-D -n` deletes the named one.
   */
  function nssCertutil(
    db: string,
    held: { name: string; trust: string; group: string; pem: string }[],
  ) {
    const state = join(dir, "nss.json");
    writeFileSync(state, JSON.stringify(held));
    const file = join(dir, "certutil");
    writeFileSync(
      file,
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, "certutil " + args.join(" ") + "\\n");
if (args[2] !== "sql:" + ${JSON.stringify(db)}) process.exit(255);
let held = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, "utf8"));
const n = args.indexOf("-n") >= 0 ? args[args.indexOf("-n") + 1] : undefined;
const one = held.find((h) => h.name === n);
if (args[0] === "-D") {
  if (!one) { console.error("could not find certificate named " + n); process.exit(255); }
  held = held.filter((h) => h !== one);
  fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(held));
} else if (n) {
  if (!one) process.exit(255);
  process.stdout.write(held.filter((h) => h.group === one.group).map((h) => h.pem).join(""));
} else {
  process.stdout.write("\\nCertificate Nickname   Trust Attributes\\n\\n" + held.map((h) => h.name.padEnd(60) + " " + h.trust + "\\n").join(""));
}
`,
    );
    chmodSync(file, 0o755);
    return {
      certutil: file,
      held: () => JSON.parse(readFileSync(state, "utf8")) as { name: string }[],
    };
  }

  it("finds an authority by its whole fingerprint among others sharing its subject, and takes only an old one out (Codex)", async () => {
    const db = profile(join(home, ".pki", "nssdb"));
    const pem = readFileSync(authority.file, "utf8");
    const older = await makeAuthority({ host: "pompom-test.localhost" });
    const old = { file: join(dir, "old.pem"), fingerprint: older.fingerprint };
    writeFileSync(old.file, older.cert);
    const oldName = nssNickname(older.fingerprint);
    const newName = nssNickname(authority.fingerprint);
    // Both under one subject, as two authorities made before each had a name of its own.
    const fake = nssCertutil(db, [
      { name: "Some Other CA", trust: "CT,C,C", group: "x", pem: "" },
      { name: oldName, trust: "C,,", group: "pompom", pem: older.cert },
      { name: newName, trust: "C,,", group: "pompom", pem },
    ]);
    const o = { home, env: {}, certutil: fake.certutil };
    const server = { file: "s.pem", host: "pompom-test.localhost", authority };
    // Exported together, the new one is still found, so the move goes on to take the old out.
    expect(await linuxTrust.trusts(server, o)).toBe(true);
    expect(await linuxTrust.remove(old, [`nss:${db}`], o)).toEqual({
      removed: [`nss:${db}`],
      left: [],
    });
    expect(fake.held().map((h) => h.name)).toEqual(["Some Other CA", newName]);
    expect(await linuxTrust.trusts(server, o)).toBe(true);
    // Held under another of Pompom's names (NSS keeps one name per subject): found and taken out.
    const stray = nssCertutil(db, [
      { name: newName, trust: "C,,", group: "pompom", pem: older.cert },
    ]);
    expect(await linuxTrust.trusts(server, { ...o, certutil: stray.certutil })).toBe(false);
    expect(await linuxTrust.remove(old, [`nss:${db}`], { ...o, certutil: stray.certutil })).toEqual(
      {
        removed: [`nss:${db}`],
        left: [],
      },
    );
    expect(stray.held()).toEqual([]);
  });

  it("never takes a neighbour's trust for this authority's, nor an unread export for its absence (Codex)", async () => {
    const db = profile(join(home, ".pki", "nssdb"));
    const pem = readFileSync(authority.file, "utf8");
    const older = await makeAuthority({ host: "pompom-test.localhost" });
    const newName = nssNickname(authority.fingerprint);
    // Sharing a subject: the old one trusted, this one not. The old name exports both.
    const fake = nssCertutil(db, [
      { name: nssNickname(older.fingerprint), trust: "C,,", group: "pompom", pem: older.cert },
      { name: newName, trust: ",,", group: "pompom", pem },
    ]);
    const server = { file: "s.pem", host: "pompom-test.localhost", authority };
    expect(await linuxTrust.trusts(server, { home, env: {}, certutil: fake.certutil })).toBe(false);
    // Listed, but its export fails: the store stays listed, never counted as done.
    writeFileSync(join(dir, "listing.txt"), listingOf(newName, "C,,"));
    const failing = standIn(
      "certutil",
      `case "$*" in *" -a"*) exit 255;; *"-L"*) cat "${dir}/listing.txt";; esac`,
    );
    expect(await linuxTrust.remove(authority, [`nss:${db}`], { certutil: failing })).toEqual({
      removed: [],
      left: [`nss:${db}`],
    });
    expect(called().some((c) => c.includes(" -D "))).toBe(false);
  });
});

describe("on Windows", () => {
  // A stand-in PowerShell that answers each call in turn from `answers`, keeping each call's
  // arguments and input, so a test sees which fixed script ran with which data.
  let serverFile: string;
  let wdir: string;
  beforeAll(async () => {
    const ca = await makeAuthority({ host: "pompom-test.localhost" });
    const server = await makeServer(ca, { host: "pompom-test.localhost" });
    serverFile = join(dir, "server-win.pem");
    writeFileSync(serverFile, server.cert);
  });
  beforeEach(() => {
    wdir = mkdtempSync(join(dir, "ps-"));
  });

  interface Answer {
    answer?: unknown;
    code?: number;
    /** Seconds to wait before answering, as a window nobody answers. */
    waits?: number;
  }
  function powershellAnswering(answers: Answer[]): string {
    const file = join(wdir, "powershell");
    answers.forEach((a, i) => {
      writeFileSync(join(wdir, `answer-${i}`), powershellInput(a.answer ?? null));
      writeFileSync(join(wdir, `code-${i}`), String(a.code ?? 0));
      writeFileSync(join(wdir, `waits-${i}`), String(a.waits ?? 0));
    });
    writeFileSync(
      file,
      `#!/bin/sh
n=$(cat "${wdir}/n" 2>/dev/null || echo 0)
echo $((n + 1)) > "${wdir}/n"
: > "${wdir}/args-$n"
for a in "$@"; do printf '%s\\n' "$a" >> "${wdir}/args-$n"; done
cat > "${wdir}/input-$n"
w=$(cat "${wdir}/waits-$n" 2>/dev/null || echo 0)
if [ "$w" != 0 ]; then
  # Waits as an unanswered window does, until ended; nothing left behind holds the answer's pipes.
  trap 'exit 143' TERM
  sleep "$w" </dev/null >/dev/null 2>&1 &
  wait $!
  exit 9
fi
cat "${wdir}/answer-$n" 2>/dev/null
exit $(cat "${wdir}/code-$n" 2>/dev/null || echo 9)
`,
    );
    chmodSync(file, 0o755);
    return file;
  }
  const callCount = () => Number(readFileSync(join(wdir, "n"), "utf8").trim());
  const argsOf = (n: number) =>
    readFileSync(join(wdir, `args-${n}`), "utf8")
      .split("\n")
      .slice(0, -1);
  const inputOf = (n: number) =>
    JSON.parse(Buffer.from(readFileSync(join(wdir, `input-${n}`), "utf8"), "base64").toString());
  const scriptOf = (n: number) => {
    const a = argsOf(n);
    return Buffer.from(a[a.indexOf("-EncodedCommand") + 1] as string, "base64").toString("utf16le");
  };
  const thumb = () => sha1Of(readFileSync(authority.file, "utf8"));
  const der = (file: string) =>
    Buffer.from(new X509Certificate(readFileSync(file, "utf8")).raw).toString("base64");
  const looked = (o: { root: boolean; disallowed?: boolean; thumbprint?: string }) => [
    { thumbprint: o.thumbprint ?? thumb(), root: o.root, disallowed: o.disallowed ?? false },
  ];

  it("never runs the system's own PowerShell under the test runner", async () => {
    await expect(windowsTrust.add(authority)).rejects.toThrow(/stand-in/);
    await expect(
      windowsTrust.trusts({ file: serverFile, host: "pompom-test.localhost", authority }),
    ).rejects.toThrow(/stand-in/);
    await expect(windowsTrust.remove(authority, [WINDOWS_ROOT])).rejects.toThrow(/stand-in/);
  });

  it("names the current user's Root store, and only it", () => {
    expect(windowsTrust.stores()).toEqual([WINDOWS_ROOT]);
  });

  itStandIn(
    "adds the authority with the certificate on the input only, in a window's apartment, then reads the store",
    async () => {
      const ps = powershellAnswering([
        { answer: { done: true } },
        { answer: looked({ root: true }) },
      ]);
      const r = await windowsTrust.add(authority, { powershell: ps });
      expect(r).toEqual({ reached: [WINDOWS_ROOT], failed: [] });
      expect(callCount()).toBe(2);
      // The add: Windows' window needs a single-threaded apartment; the certificate is DER only.
      expect(argsOf(0)).toContain("-STA");
      expect(scriptOf(0)).toContain("X509Store 'Root','CurrentUser'");
      expect(scriptOf(0)).not.toContain("LocalMachine");
      expect(inputOf(0)).toEqual({ op: "add", der: der(authority.file) });
      expect(argsOf(0).join(" ")).not.toContain(der(authority.file).slice(0, 40));
      expect(JSON.stringify(inputOf(0))).not.toContain("PRIVATE KEY");
      // The look: by Windows' thumbprint (SHA-1, upper case), no window.
      expect(argsOf(1)).not.toContain("-STA");
      expect(inputOf(1)).toEqual({ thumbprints: [thumb()] });
      expect(thumb()).toMatch(/^[0-9A-F]{40}$/);
    },
  );

  itStandIn(
    "says Windows was told No, and reads nothing more, when the window is declined",
    async () => {
      const ps = powershellAnswering([{ answer: { cancelled: true } }]);
      expect(await windowsTrust.add(authority, { powershell: ps })).toEqual({
        reached: [],
        failed: [{ store: WINDOWS_ROOT, why: "Windows was told No" }],
      });
      expect(callCount()).toBe(1);
    },
  );

  itStandIn(
    "goes by the store, not the window: a Yes that landed counts even when the script failed",
    async () => {
      const ps = powershellAnswering([{ code: 1 }, { answer: looked({ root: true }) }]);
      expect(await windowsTrust.add(authority, { powershell: ps })).toEqual({
        reached: [WINDOWS_ROOT],
        failed: [],
      });
    },
  );

  itStandIn("ends a window nobody answers after the time given, then reads the store", async () => {
    const ps = powershellAnswering([{ waits: 30 }, { answer: looked({ root: false }) }]);
    const started = Date.now();
    // Long enough for the stand-in to have counted its call on a busy Mac.
    const r = await windowsTrust.add(authority, { powershell: ps, askingMs: 2000 });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r).toEqual({
      reached: [],
      failed: [{ store: WINDOWS_ROOT, why: "Windows did not add it" }],
    });
    expect(callCount()).toBe(2);
  });

  itStandIn(
    "says when Windows answered yes but did not keep it (the computer's settings)",
    async () => {
      const ps = powershellAnswering([
        { answer: { done: true } },
        { answer: looked({ root: false }) },
      ]);
      const r = await windowsTrust.add(authority, { powershell: ps });
      expect(r.reached).toEqual([]);
      expect(r.failed[0]?.why).toMatch(/did not keep it/);
      // Shown inside "This computer's settings do not let…", so it never says settings again.
      expect(r.failed[0]?.why).not.toMatch(/settings|\(/);
      // The computer's own settings, so a move before anything moved records blocked.
      expect(r.failed[0]?.bySettings).toBe(true);
    },
  );

  itStandIn(
    "says the computer's settings refused when Windows denies the add at once, with no window (the Windows 11 test machine, ProtectedRoots)",
    async () => {
      const ps = powershellAnswering([
        { answer: { denied: true } },
        { answer: looked({ root: false }) },
      ]);
      const r = await windowsTrust.add(authority, { powershell: ps });
      expect(r.reached).toEqual([]);
      expect(r.failed[0]?.why).toMatch(/refused at once, by a policy/);
      expect(r.failed[0]?.why).not.toMatch(/settings/);
      expect(r.failed[0]?.bySettings).toBe(true);
    },
  );

  itStandIn(
    "checks for Windows' access denied by its number, never by its words, in the change script",
    async () => {
      const ps = powershellAnswering([{ answer: { cancelled: true } }]);
      await windowsTrust.add(authority, { powershell: ps });
      expect(scriptOf(0)).toContain("GetBaseException().HResult -eq -2147024891");
    },
  );

  itStandIn(
    "blames nothing on the computer's settings when the store cannot be read after Yes",
    async () => {
      const ps = powershellAnswering([{ answer: { done: true } }, { code: 1 }]);
      const r = await windowsTrust.add(authority, { powershell: ps });
      expect(r.reached).toEqual([]);
      expect(r.failed[0]?.why).toMatch(/could not be read just now/);
      expect(r.failed[0]?.bySettings).toBeUndefined();
    },
  );

  itStandIn("says plainly when the certificate file cannot be read, running nothing", async () => {
    const ps = powershellAnswering([]);
    const r = await windowsTrust.add(
      { file: join(dir, "missing.pem"), fingerprint: "00" },
      { powershell: ps },
    );
    expect(r.failed[0]?.why).toMatch(/could not be read/);
    expect(() => callCount()).toThrow();
  });

  itStandIn(
    "says before Windows' window why it sounds alarming, to choose Yes and that No is already chosen, and nothing more",
    () => {
      expect(windowsTrust.asks?.(authority)).toEqual([
        "Windows' warning sounds alarming only because Pompom made this certificate on this computer.",
        "Choose Yes. No is already chosen, so don't just press Return.",
      ]);
      expect(macTrust.asks).toBeUndefined();
      expect(linuxTrust.asks).toBeUndefined();
    },
  );

  describe("a window left open", () => {
    itStandIn(
      "is recorded by its process number and start while it shows, and the record goes after",
      async () => {
        const windowRecord = join(wdir, "window.json");
        // The stand-in copies the record while it runs, as Windows' window would be open then.
        // Pompom writes the record once spawn reports the process started, which can come after
        // the stand-in's first line runs, so on the first call it waits for the record (up to 5 seconds) first:
        // without the wait a busy machine copied nothing (seen-0 missing, five Linux runs 13-25 Nov).
        const ps = powershellAnswering([
          { answer: { done: true } },
          { answer: looked({ root: true }) },
        ]);
        const copying = join(wdir, "powershell-copying");
        writeFileSync(
          copying,
          `#!/bin/sh\ni=0; [ -e "${wdir}/n" ] && i=100; while [ ! -s "${windowRecord}" ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done\ncp "${windowRecord}" "${wdir}/seen-$(cat "${wdir}/n" 2>/dev/null || echo 0)" 2>/dev/null\nexec "${ps}" "$@"\n`,
        );
        chmodSync(copying, 0o755);
        const before = Date.now();
        await windowsTrust.add(authority, { powershell: copying, windowRecord });
        const seen = JSON.parse(readFileSync(join(wdir, "seen-0"), "utf8"));
        expect(Number.isInteger(seen.pid) && seen.pid > 0).toBe(true);
        expect(seen.started).toBeGreaterThanOrEqual(before);
        expect(() => readFileSync(windowRecord)).toThrow();
      },
    );

    itStandIn(
      "left by a crash is ended first, by its number and start, before a new window shows",
      async () => {
        const windowRecord = join(wdir, "window.json");
        writeFileSync(windowRecord, JSON.stringify({ pid: 4242, started: 1_800_000_000_000 }));
        const ps = powershellAnswering([
          { answer: { ended: true } },
          { answer: { done: true } },
          { answer: looked({ root: true }) },
        ]);
        expect(await windowsTrust.add(authority, { powershell: ps, windowRecord })).toEqual({
          reached: [WINDOWS_ROOT],
          failed: [],
        });
        expect(inputOf(0)).toEqual({ pid: 4242, started: 1_800_000_000_000 });
        expect(scriptOf(0)).toContain("Stop-Process");
        expect(scriptOf(0)).toContain("GetOwnerSid");
        expect(scriptOf(0)).toContain("CreationDate");
        expect(argsOf(0)).not.toContain("-STA");
        expect(inputOf(1).op).toBe("add");
        expect(() => readFileSync(windowRecord)).toThrow();
      },
    );

    itStandIn(
      "is not looked for when the record is unreadable or nonsense, and the record goes",
      async () => {
        for (const junk of ["not json", JSON.stringify({ pid: -1, started: 1 }), "{}"]) {
          wdir = mkdtempSync(join(dir, "ps-"));
          const windowRecord = join(wdir, "window.json");
          writeFileSync(windowRecord, junk);
          const ps = powershellAnswering([{ answer: { cancelled: true } }]);
          await windowsTrust.add(authority, { powershell: ps, windowRecord });
          expect(callCount()).toBe(1);
          expect(inputOf(0).op).toBe("add");
          expect(() => readFileSync(windowRecord)).toThrow();
        }
      },
    );
  });

  describe("Windows' own check by name", () => {
    const server = () => ({ file: serverFile, host: "pompom-test.localhost", authority });
    const checked = (o: Record<string, unknown> = {}) => ({
      built: true,
      policy: 0,
      end: authority.fingerprint,
      thumbprint: thumb(),
      ...o,
    });

    itStandIn(
      "trusts when the SSL policy passes for the name, the chain ends at Pompom's authority, in Root and not Disallowed",
      async () => {
        const ps = powershellAnswering([{ answer: checked() }, { answer: looked({ root: true }) }]);
        expect(await windowsTrust.trusts(server(), { powershell: ps })).toBe(true);
        expect(inputOf(0)).toEqual({ der: der(serverFile), host: "pompom-test.localhost" });
        expect(scriptOf(0)).toContain("CertVerifyCertificateChainPolicy");
        expect(scriptOf(0)).toContain("1.3.6.1.5.5.7.3.1");
        expect(inputOf(1)).toEqual({ thumbprints: [thumb()] });
      },
    );

    itStandIn.each([
      [
        "the SSL policy fails (another name, a name limit, a use not allowed)",
        { policy: 0x800b010f },
      ],
      ["the policy could not be asked", { policy: 0xffffffff }],
      ["no chain was built", { built: false }],
      ["the chain ends at another authority", { end: "ab".repeat(32) }],
      ["no end is given", { end: undefined }],
    ])("does not trust when %s", async (_why, o) => {
      const ps = powershellAnswering([{ answer: checked(o) }, { answer: looked({ root: true }) }]);
      expect(await windowsTrust.trusts(server(), { powershell: ps })).toBe(false);
    });

    itStandIn(
      "does not trust an authority that is in a Disallowed store, or not in the current user's Root",
      async () => {
        for (const l of [looked({ root: true, disallowed: true }), looked({ root: false }), []]) {
          wdir = mkdtempSync(join(dir, "ps-"));
          const ps = powershellAnswering([{ answer: checked() }, { answer: l }]);
          expect(await windowsTrust.trusts(server(), { powershell: ps })).toBe(false);
        }
      },
    );

    itStandIn("does not trust when PowerShell fails or says nothing", async () => {
      const ps = powershellAnswering([{ code: 1 }]);
      expect(await windowsTrust.trusts(server(), { powershell: ps })).toBe(false);
      wdir = mkdtempSync(join(dir, "ps-"));
      const quiet = powershellAnswering([{ answer: null }]);
      expect(await windowsTrust.trusts(server(), { powershell: quiet })).toBe(false);
      expect(
        await windowsTrust.trusts(
          { ...server(), file: join(dir, "missing.pem") },
          { powershell: quiet },
        ),
      ).toBe(false);
    });
  });

  itStandIn(
    "tells a check that said no from one that could not run, for the move's refusal",
    async () => {
      const server = { file: serverFile, host: "pompom-test.localhost", authority };
      const checked = { built: true, policy: 0, end: authority.fingerprint, thumbprint: thumb() };
      const cases: Array<[Array<Record<string, unknown>>, string]> = [
        [[{ answer: checked }, { answer: looked({ root: true }) }], "trusted"],
        [[{ answer: { ...checked, policy: 0x800b010f } }], "untrusted"],
        [[{ answer: checked }, { answer: looked({ root: true, disallowed: true }) }], "untrusted"],
        [[{ code: 1 }], "unknown"],
        [[{ answer: { ...checked, policy: 0xffffffff } }], "unknown"],
        [[{ answer: null }], "unknown"],
        [[{ answer: checked }, { code: 1 }], "unknown"],
        [[{ answer: { ...checked, thumbprint: undefined } }], "unknown"],
      ];
      for (const [answers, want] of cases) {
        wdir = mkdtempSync(join(dir, "ps-"));
        const ps = powershellAnswering(answers as Parameters<typeof powershellAnswering>[0]);
        expect(await windowsTrust.checkTrust?.(server, { powershell: ps }), want).toBe(want);
      }
    },
  );

  itStandIn(
    "lists Pompom's authorities in the store by whole fingerprint, for doctor to name one from another computer",
    async () => {
      const fp = "ab".repeat(32);
      const ps = powershellAnswering([
        {
          answer: [
            { fingerprint: fp, name: "Pompom on this computer 9a891a6b" },
            { fingerprint: "short", name: "Pompom on this computer 00000000" },
            { name: "no fingerprint" },
          ],
        },
      ]);
      expect(await windowsTrust.pompomAuthorities?.({ powershell: ps })).toEqual([
        { fingerprint: fp, name: "Pompom on this computer 9a891a6b" },
      ]);
      expect(scriptOf(0)).toContain("X509Store 'Root','CurrentUser'");
      expect(scriptOf(0)).toContain("^Pompom on this computer [0-9a-f]{8}$");
      expect(scriptOf(0)).not.toContain("ReadWrite");
      wdir = mkdtempSync(join(dir, "ps-"));
      const failing = powershellAnswering([{ code: 1 }]);
      expect(await windowsTrust.pompomAuthorities?.({ powershell: failing })).toBeNull();
      expect(macTrust.pompomAuthorities).toBeUndefined();
    },
  );

  describe("removing", () => {
    itStandIn("removes by thumbprint through Windows' window, then checks it is gone", async () => {
      const ps = powershellAnswering([
        { answer: looked({ root: true }) },
        { answer: { done: true } },
        { answer: looked({ root: false }) },
      ]);
      // Said once, after the look found it there and before Windows' window.
      const before: number[] = [];
      expect(
        await windowsTrust.remove(authority, [WINDOWS_ROOT], {
          powershell: ps,
          beforeRemoval: () => before.push(callCount()),
        }),
      ).toEqual({ removed: [WINDOWS_ROOT], left: [] });
      expect(before).toEqual([1]);
      expect(inputOf(1)).toEqual({ op: "remove", thumbprint: thumb() });
      expect(argsOf(1)).toContain("-STA");
    });

    itStandIn("keeps it listed when Windows is told No, or the store cannot be read", async () => {
      const no = powershellAnswering([
        { answer: looked({ root: true }) },
        { answer: { cancelled: true } },
        { answer: looked({ root: true }) },
      ]);
      expect(await windowsTrust.remove(authority, [WINDOWS_ROOT], { powershell: no })).toEqual({
        removed: [],
        left: [WINDOWS_ROOT],
      });
      wdir = mkdtempSync(join(dir, "ps-"));
      const unsure = powershellAnswering([
        { answer: looked({ root: true }) },
        { answer: { done: true } },
        { code: 1 },
      ]);
      expect(await windowsTrust.remove(authority, [WINDOWS_ROOT], { powershell: unsure })).toEqual({
        removed: [],
        left: [WINDOWS_ROOT],
      });
    });

    itStandIn(
      "asks nothing when it is already gone, and leaves a store it does not know",
      async () => {
        const ps = powershellAnswering([{ answer: looked({ root: false }) }]);
        const beforeRemoval = vi.fn();
        expect(
          await windowsTrust.remove(authority, [WINDOWS_ROOT, "nss:/somewhere"], {
            powershell: ps,
            beforeRemoval,
          }),
        ).toEqual({ removed: [WINDOWS_ROOT], left: ["nss:/somewhere"] });
        expect(beforeRemoval).not.toHaveBeenCalled();
        expect(callCount()).toBe(1);
      },
    );
  });
});
