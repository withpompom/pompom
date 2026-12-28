// Trusting Pompom's own authority for this user only (docs/https-plan.md, section 1): on a Mac the
// login keychain, on a Linux desktop the NSS databases Chrome and every Firefox profile read, on
// Windows the current user's Root store (docs/windows-https-plan.md, section 1). Run
// from the terminal only, since the system shows its own password window. Every program is run
// without a shell, and every one can be replaced by a stand-in, so tests never touch the real
// keychain, trust settings or NSS databases.
import { execFile } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { underTests } from "./test-guard.ts";
import { powershell } from "./windows-programs.ts";

/** Where trust is kept, and stand-ins for the system's own programs and places in tests. */
export interface TrustOptions {
  /** The user's home; tests give a folder of their own. */
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** macOS: Apple's `security` program; tests give a stand-in. */
  security?: string;
  /** macOS: the keychain an authority goes into; the login keychain unless a test gives another. */
  keychain?: string;
  /** Linux: NSS's `certutil` (from libnss3-tools); tests give a stand-in. */
  certutil?: string;
  /** Windows: PowerShell; tests give a stand-in. */
  powershell?: string;
  /** Windows: how long Windows' own window may wait for an answer before it is closed. */
  askingMs?: number;
  /**
   * Windows: where the PowerShell showing Windows' window is recorded (its number and when it
   * started) while the window is open, so a move after a crash first ends one left over.
   */
  windowRecord?: string;
  /**
   * Windows: called just before its own window asks to delete an authority, so the terminal can say
   * what is asked; not when the store says the authority is already gone, as no window shows then.
   */
  beforeRemoval?: () => void;
}

/** An authority as the trust store needs it: its certificate file, and its fingerprint. */
export interface AuthorityFile {
  /** A PEM file of the certificate. */
  file: string;
  /** SHA-256 of the certificate, hex. */
  fingerprint: string;
}

export interface TrustResult {
  /** Stores the authority is now in, by name. */
  reached: string[];
  /**
   * Stores it could not be put in, each with why, in plain words. `bySettings`: the system itself
   * refused it (the computer's settings), not a person's No or a time-out.
   */
  failed: Array<{ store: string; why: string; bySettings?: true }>;
}

/** This user's trust in Pompom's authority: added from the terminal, checked, removed. */
export interface TrustStore {
  /** The stores an authority goes into on this computer now, by name (found, not assumed). */
  stores(o?: TrustOptions): string[];
  /**
   * What the user should know before the system's own window shows, one line each, when the
   * window alone would mislead (Windows' warning, with No already chosen). None elsewhere.
   */
  asks?(authority: AuthorityFile): string[];
  /**
   * Every authority of Pompom's this user's store holds, by its whole SHA-256 fingerprint, so
   * doctor can name one this computer did not make (Windows' roaming profiles carry the store to
   * other computers). Null when the store could not be read; not offered where no store roams.
   */
  pompomAuthorities?(
    o?: TrustOptions,
  ): Promise<Array<{ fingerprint: string; name: string }> | null>;
  /** Add an authority to every store. The system may show its own password window. */
  add(authority: AuthorityFile, o?: TrustOptions): Promise<TrustResult>;
  /** Whether the system now trusts a server certificate (a PEM file) for the name. */
  trusts(
    server: { file: string; host: string; authority: AuthorityFile },
    o?: TrustOptions,
  ): Promise<boolean>;
  /**
   * Windows: the same check, telling a check that ran and said no (`untrusted`) from one that could
   * not run or read the store (`unknown`), which never counts as Windows' settings refusing.
   */
  checkTrust?(
    server: { file: string; host: string; authority: AuthorityFile },
    o?: TrustOptions,
  ): Promise<"trusted" | "untrusted" | "unknown">;
  /** Take an authority out of the stores named; those that could not be reached are given back. */
  remove(
    authority: AuthorityFile,
    stores: string[],
    o?: TrustOptions,
  ): Promise<{ removed: string[]; left: string[] }>;
}

/** How long the user may take over the system's password window. */
const ASKING_MS = 5 * 60 * 1000;

interface Ran {
  code: number;
  out: string;
  err: string;
  missing?: boolean;
}

/** One run of a system program, without a shell. */
function run(program: string, args: string[], timeout = 30_000): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(
      program,
      args,
      { timeout, encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, out, err) => {
        const e = error as (NodeJS.ErrnoException & { code?: unknown }) | null;
        if (e && e.code === "ENOENT") return resolve({ code: -1, out: "", err: "", missing: true });
        resolve({
          code: e ? (typeof e.code === "number" ? e.code : -1) : 0,
          out: String(out ?? ""),
          err: String(err ?? ""),
        });
      },
    );
  });
}

/**
 * The program to run: the stand-in a test gives, or the system's own. Under the test runner the
 * system's own is never used: a test that forgets its stand-in fails here instead of changing
 * this user's trust.
 */
function programOf(given: string | undefined, system: string, what: string): string {
  if (given) return given;
  if (underTests())
    throw new Error(`Tests must give a stand-in for ${what}, never the system's own.`);
  return system;
}

/** The first line of what a program said, for a message. */
const said = (r: Ran) => (r.err || r.out).trim().split("\n")[0]?.slice(0, 200) ?? "";

/** SHA-1 of a certificate, upper-case hex, as `security delete-certificate -Z` takes it. */
export function sha1Of(pem: string): string {
  return createHash("sha1").update(new X509Certificate(pem).raw).digest("hex").toUpperCase();
}

// --- macOS ---------------------------------------------------------------------------------------

const loginKeychain = (o: TrustOptions) =>
  o.keychain ?? join(o.home ?? homedir(), "Library", "Keychains", "login.keychain-db");

/** What `security` says when there is no trust setting to remove. */
const NO_TRUST_SETTING = /could not be found|No Trust Settings/i;

/**
 * Whether an authority is gone from this user's keychain and trust settings: `find-certificate`
 * no longer lists its SHA-1, and the user's trust settings, exported to a file of their own, no
 * longer name it. Unsure is not gone.
 */
async function macGone(security: string, sha1: string, keychain: string): Promise<boolean> {
  const found = await run(security, ["find-certificate", "-a", "-Z", keychain]);
  if (found.missing || (found.code !== 0 && found.out.trim())) return false;
  if (found.out.toUpperCase().includes(sha1)) return false;
  const dir = mkdtempSync(join(tmpdir(), "pompom-trust-"));
  try {
    const plist = join(dir, "trust.plist");
    const ex = await run(security, ["trust-settings-export", plist]);
    if (ex.code !== 0) return /No Trust Settings/i.test(said(ex));
    let text: string;
    try {
      text = readFileSync(plist, "utf8");
    } catch {
      return false;
    }
    return !text.toUpperCase().includes(sha1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const macTrust: TrustStore = {
  stores: (o = {}) => [`keychain:${loginKeychain(o)}`],

  async add(authority, o = {}) {
    const security = programOf(o.security, "/usr/bin/security", "security");
    const store = `keychain:${loginKeychain(o)}`;
    // Trusted as a root for web servers only, in this user's own settings (no -d, which is the
    // whole computer's); macOS shows its own password window.
    const r = await run(
      security,
      ["add-trusted-cert", "-r", "trustRoot", "-p", "ssl", "-k", loginKeychain(o), authority.file],
      ASKING_MS,
    );
    if (r.code === 0) return { reached: [store], failed: [] };
    return {
      reached: [],
      failed: [
        {
          store,
          why: r.missing
            ? "macOS's security program is missing"
            : `macOS did not add it (${said(r) || `code ${r.code}`})`,
        },
      ],
    };
  },

  async trusts(server, o = {}) {
    const security = programOf(o.security, "/usr/bin/security", "security");
    // Without -r: the system's own trust decides, as Safari's does.
    const r = await run(security, [
      "verify-cert",
      "-c",
      server.file,
      "-p",
      "ssl",
      "-s",
      server.host,
    ]);
    return r.code === 0;
  },

  async remove(authority, stores, o = {}) {
    const security = programOf(o.security, "/usr/bin/security", "security");
    const removed: string[] = [];
    const left: string[] = [];
    for (const store of stores) {
      if (!store.startsWith("keychain:")) {
        left.push(store);
        continue;
      }
      const keychain = store.slice("keychain:".length);
      let sha1: string;
      try {
        sha1 = sha1Of(readFileSync(authority.file, "utf8"));
      } catch {
        left.push(store);
        continue;
      }
      // The trust setting first (macOS asks for the password). None there is fine; anything else,
      // such as the password window cancelled, leaves the authority trusted, so it stays listed.
      const t = await run(security, ["remove-trusted-cert", authority.file], ASKING_MS);
      if (t.code !== 0 && (t.missing || !NO_TRUST_SETTING.test(said(t)))) {
        left.push(store);
        continue;
      }
      // Then the certificate, with any trust setting still on it for this user (-t).
      const d = await run(security, ["delete-certificate", "-t", "-Z", sha1, keychain], ASKING_MS);
      if (d.code !== 0 && !/Unable to delete certificate matching/i.test(said(d))) {
        left.push(store);
        continue;
      }
      // Counted as removed only once really gone: not in the keychain, no trust setting left.
      if (await macGone(security, sha1, keychain)) removed.push(store);
      else left.push(store);
    }
    return { removed, left };
  },
};

// --- Linux ---------------------------------------------------------------------------------------

/**
 * The NSS databases Chrome and Firefox read for this user, found rather than assumed: each of
 * Chromium's places that exists (`$XDG_DATA_HOME/pki/nssdb` or `~/.local/share/pki/nssdb`, and the
 * older `~/.pki/nssdb`); and every Firefox profile, plain, Snap and Flatpak.
 */
export function nssDatabases(o: TrustOptions = {}): string[] {
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  const out: string[] = [];
  const data = env.XDG_DATA_HOME?.startsWith("/")
    ? env.XDG_DATA_HOME
    : join(home, ".local", "share");
  // Every one of Chromium's places that exists: a Chromium that finds the older one keeps using it
  // even where the newer one exists too (Chromium's docs/linux/cert_management.md), and which one a
  // given Chromium reads cannot be told from here, so the authority goes into each.
  for (const d of [
    join(data, "pki", "nssdb"),
    join(home, ".local", "share", "pki", "nssdb"),
    join(home, ".pki", "nssdb"),
  ])
    if (existsSync(join(d, "cert9.db"))) out.push(d);
  for (const firefox of [
    join(home, ".mozilla", "firefox"),
    join(home, "snap", "firefox", "common", ".mozilla", "firefox"),
    join(home, ".var", "app", "org.mozilla.firefox", ".mozilla", "firefox"),
  ]) {
    let names: string[];
    try {
      names = readdirSync(firefox);
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const profile = join(firefox, name);
      if (existsSync(join(profile, "cert9.db"))) out.push(profile);
    }
  }
  return [...new Set(out)];
}

/** The name an authority has in an NSS database: one per authority, so an old one can be found. */
export const nssNickname = (fingerprint: string) => `Pompom ${fingerprint.slice(0, 16)}`;

/**
 * NSS's certutil, from fixed places only (as `findProgram` in linux.ts), never the PATH, so nothing
 * in the environment chooses the program that changes this user's trust. Null when it is missing.
 */
function systemCertutil(): string | null {
  for (const dir of ["/usr/bin", "/bin", "/usr/local/bin"])
    if (existsSync(join(dir, "certutil"))) return join(dir, "certutil");
  return null;
}

/** The certutil to run: a test's stand-in, the system's own, or a name that is reported missing. */
const certutilOf = (o: TrustOptions) =>
  programOf(o.certutil, systemCertutil() ?? "/usr/bin/certutil", "certutil");

const MISSING_CERTUTIL =
  "certutil is missing: install it with sudo apt install libnss3-tools (or your system's nss-tools)";

/** One line of `certutil -L`: a nickname, then its trust attributes, SSL first (`C,,`). */
const NSS_LINE = /^(.*\S)\s+([a-zA-Z]*),([a-zA-Z]*),([a-zA-Z]*)$/;

/** Pompom's names in one NSS database, from `certutil -L`, each with its SSL trust; null if it cannot be read. */
async function nssPompomNames(certutil: string, db: string): Promise<Map<string, string> | null> {
  const listed = await run(certutil, ["-L", "-d", `sql:${db}`]);
  if (listed.code !== 0) return null;
  const names = new Map<string, string>();
  for (const line of listed.out.split("\n")) {
    const m = NSS_LINE.exec(line.trimEnd());
    if (m?.[1]?.startsWith("Pompom ")) names.set(m[1], `${names.get(m[1]) ?? ""}${m[2] ?? ""}`);
  }
  return names;
}

/**
 * The certificates NSS exports under a name, by their whole fingerprints (NSS exports every
 * certificate sharing the named one's subject), or null when the export fails, so a failure is
 * never read as "not held".
 */
async function nssExported(certutil: string, db: string, name: string): Promise<string[] | null> {
  const pem = await run(certutil, ["-L", "-d", `sql:${db}`, "-n", name, "-a"]);
  if (pem.code !== 0) return null;
  const out: string[] = [];
  for (const c of pem.out.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ??
    []) {
    try {
      out.push(new X509Certificate(c).fingerprint256.replace(/:/g, "").toLowerCase());
    } catch {
      return null;
    }
  }
  return out;
}

/**
 * Pompom's names in one database under which this very authority is held, its own name first; null
 * when any name's export cannot be read, so removal never counts an unread store as done.
 */
async function nssHolders(
  certutil: string,
  db: string,
  names: Map<string, string>,
  fingerprint: string,
): Promise<string[] | null> {
  const own = nssNickname(fingerprint);
  const want = fingerprint.toLowerCase();
  const order = [...names.keys()].sort((a, b) => Number(b === own) - Number(a === own));
  const out: string[] = [];
  for (const name of order) {
    const held = await nssExported(certutil, db, name);
    if (!held) return null;
    if (held.includes(want)) out.push(name);
  }
  return out;
}

/**
 * Whether one NSS database holds this very authority (its whole fingerprint, under any of Pompom's
 * names) and trusts it as an authority for web servers: `C` in the SSL column of the database's
 * listing (`c` alone is a valid authority, not a trusted one).
 */
async function nssTrusts(certutil: string, db: string, authority: AuthorityFile): Promise<boolean> {
  const names = await nssPompomNames(certutil, db);
  if (!names) return false;
  const own = nssNickname(authority.fingerprint);
  const want = authority.fingerprint.toLowerCase();
  for (const [name, trust] of names) {
    if (!trust.includes("C")) continue;
    const held = await nssExported(certutil, db, name);
    if (!held?.includes(want)) continue;
    // A name's trust is its own certificate's: under its own name, this authority's; under an older
    // shared-subject name, only when that name exports this certificate alone, so a neighbour's
    // trust is never taken for this one's.
    if (name === own || held.length === 1) return true;
  }
  return false;
}

/**
 * Take this very authority out of one NSS database, found by its whole fingerprint under whatever
 * name holds it, and checked gone afterwards. False when it is still there or cannot be checked.
 */
async function nssRemove(certutil: string, db: string, fingerprint: string): Promise<boolean> {
  for (let round = 0; round < 4; round++) {
    const names = await nssPompomNames(certutil, db);
    if (!names) return false;
    const holders = await nssHolders(certutil, db, names, fingerprint);
    if (!holders) return false;
    if (!holders.length) return true;
    // Its own name first, alone: another name exporting it too may hold a different authority
    // sharing its subject, so that one is deleted only once its own name no longer holds it.
    const own = nssNickname(fingerprint);
    for (const name of holders.includes(own) ? [own] : holders)
      await run(certutil, ["-D", "-d", `sql:${db}`, "-n", name]);
  }
  return false;
}

export const linuxTrust: TrustStore = {
  stores: (o = {}) => nssDatabases(o).map((d) => `nss:${d}`),

  async add(authority, o = {}) {
    const certutil = certutilOf(o);
    const reached: string[] = [];
    const failed: TrustResult["failed"] = [];
    const stores = linuxTrust.stores(o);
    if (!stores.length)
      failed.push({
        store: "nss",
        why: "no browser's certificate store was found; open Chrome or Firefox once, then try again",
      });
    for (const store of stores) {
      const db = store.slice("nss:".length);
      // An authority for web servers ("C"), nothing more.
      const r = await run(certutil, [
        "-A",
        "-d",
        `sql:${db}`,
        "-n",
        nssNickname(authority.fingerprint),
        "-t",
        "C,,",
        "-i",
        authority.file,
      ]);
      if (r.code === 0) reached.push(store);
      else
        failed.push({
          store,
          why: r.missing ? MISSING_CERTUTIL : `certutil did not add it (${said(r) || r.code})`,
        });
      if (r.missing) break;
    }
    return { reached, failed };
  },

  async trusts(server, o = {}) {
    const certutil = certutilOf(o);
    const stores = linuxTrust.stores(o);
    if (!stores.length) return false;
    // Every store Chrome and Firefox read holds this very authority (its whole fingerprint, not
    // only its name) as one trusted for web servers (C in the SSL column): a certificate listed
    // with its trust taken away is listed still, and browsers refuse it.
    for (const store of stores)
      if (!(await nssTrusts(certutil, store.slice("nss:".length), server.authority))) return false;
    return true;
  },

  async remove(authority, stores, o = {}) {
    const certutil = certutilOf(o);
    const removed: string[] = [];
    const left: string[] = [];
    for (const store of stores) {
      const db = store.startsWith("nss:") ? store.slice("nss:".length) : "";
      // A database no longer there (a profile deleted, a disk removed) stays listed.
      if (!db || !existsSync(db)) {
        left.push(store);
        continue;
      }
      if (await nssRemove(certutil, db, authority.fingerprint)) removed.push(store);
      else left.push(store);
    }
    return { removed, left };
  },
};

// --- Windows -------------------------------------------------------------------------------------

/** The one store Pompom's authority goes into on Windows: the current user's Root store. */
export const WINDOWS_ROOT = "windows:CurrentUser\\Root";

/** How long Windows' Security Warning may wait: then its PowerShell is ended, which ends it. */
const WINDOWS_ASKING_MS = 2 * 60 * 1000;

/** A certificate's DER, base64, from its PEM, for a script's input. */
const derOf = (pem: string) => Buffer.from(new X509Certificate(pem).raw).toString("base64");

/** The SHA-1 thumbprint Windows keys its stores by, from a certificate file. */
function thumbprintOf(file: string): string | null {
  try {
    return sha1Of(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Add or remove one certificate in the current user's Root store. Either shows Windows' own window
 * (Security Warning, or Root Certificate Store when deleting); the answer is `done`, `cancelled`
 * (No), `denied` (refused by the computer's settings, with no window), or `failed`. Single-threaded apartment, as a window wants. The certificate comes on the
 * input, never on a command line.
 */
const STORE_SCRIPT = `$s = New-Object System.Security.Cryptography.X509Certificates.X509Store 'Root','CurrentUser'
try {
  $s.Open('ReadWrite')
  if ($data.op -eq 'add') {
    $c = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 (,[Convert]::FromBase64String($data.der))
    $s.Add($c)
  } else {
    $found = @($s.Certificates | Where-Object { $_.Thumbprint -eq $data.thumbprint })
    foreach ($c in $found) { $s.Remove($c) }
  }
  Out-Pompom @{ done = $true }
} catch {
  $m = [string]$_.Exception.Message
  if ($_.Exception.InnerException) { $m = $m + ' ' + [string]$_.Exception.InnerException.Message }
  # Access denied (0x80070005) at once, with no window: this computer's settings stop people
  # trusting their own authorities (the Windows 11 test machine, ProtectedRoots).
  $denied = $_.Exception.GetBaseException().HResult -eq -2147024891
  if ($m -match 'cancel+ed by the user') { Out-Pompom @{ cancelled = $true } }
  elseif ($denied) { Out-Pompom @{ denied = $true } }
  else { Out-Pompom @{ failed = $true } }
} finally { $s.Close() }
`;

/** Which of these thumbprints are in the current user's Root store, and in either Disallowed store. */
const LOOK_SCRIPT = `function In($name, $where, $t) {
  $s = New-Object System.Security.Cryptography.X509Certificates.X509Store $name,$where
  try { $s.Open('ReadOnly'); return [bool]@($s.Certificates | Where-Object { $_.Thumbprint -eq $t }).Count } finally { $s.Close() }
}
$out = @()
foreach ($t in @($data.thumbprints)) {
  $out += @{ thumbprint = $t; root = (In 'Root' 'CurrentUser' $t); disallowed = ((In 'Disallowed' 'CurrentUser' $t) -or (In 'Disallowed' 'LocalMachine' $t)) }
}
Out-Pompom $out
`;

/**
 * Windows' own check of a server certificate for a name: the chain Windows builds (revocation not
 * asked, since a local authority has no list), its SSL policy for that server name, which checks
 * the name and that every certificate in the chain may be used for a web server, and the chain's
 * end, by its whole SHA-256, with whether it sits in the current user's Root store and in neither
 * Disallowed store (docs/windows-https-plan.md, section 1).
 */
const CHECK_SCRIPT = `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class PompomSsl {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SslPara { public uint cbSize; public uint dwAuthType; public uint fdwChecks; public string pwszServerName; }
  [StructLayout(LayoutKind.Sequential)]
  struct PolicyPara { public uint cbSize; public uint dwFlags; public IntPtr pvExtraPolicyPara; }
  [StructLayout(LayoutKind.Sequential)]
  struct PolicyStatus { public uint cbSize; public uint dwError; public int lChainIndex; public int lElementIndex; public IntPtr pvExtraPolicyStatus; }
  [DllImport("crypt32.dll", SetLastError = true)]
  static extern bool CertVerifyCertificateChainPolicy(IntPtr policy, IntPtr chain, ref PolicyPara para, ref PolicyStatus status);
  public static uint Check(IntPtr chain, string name) {
    var ssl = new SslPara { cbSize = (uint)Marshal.SizeOf(typeof(SslPara)), dwAuthType = 2, fdwChecks = 0, pwszServerName = name };
    IntPtr extra = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SslPara)));
    try {
      Marshal.StructureToPtr(ssl, extra, false);
      var para = new PolicyPara { cbSize = (uint)Marshal.SizeOf(typeof(PolicyPara)), dwFlags = 0, pvExtraPolicyPara = extra };
      var status = new PolicyStatus { cbSize = (uint)Marshal.SizeOf(typeof(PolicyStatus)) };
      if (!CertVerifyCertificateChainPolicy(new IntPtr(4), chain, ref para, ref status)) return 0xFFFFFFFF;
      return status.dwError;
    } finally { Marshal.FreeHGlobal(extra); }
  }
}
'@
$c = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 (,[Convert]::FromBase64String($data.der))
$ch = New-Object System.Security.Cryptography.X509Certificates.X509Chain
$ch.ChainPolicy.RevocationMode = 'NoCheck'
$null = $ch.ChainPolicy.ApplicationPolicy.Add((New-Object System.Security.Cryptography.Oid '1.3.6.1.5.5.7.3.1'))
$built = $ch.Build($c)
$policy = [PompomSsl]::Check($ch.ChainContext, [string]$data.host)
$end = $ch.ChainElements[$ch.ChainElements.Count - 1].Certificate
$sha = New-Object System.Security.Cryptography.SHA256Managed
$fp = ([BitConverter]::ToString($sha.ComputeHash($end.RawData))).Replace('-', '').ToLowerInvariant()
Out-Pompom @{ built = $built; policy = [long]$policy; end = $fp; thumbprint = $end.Thumbprint }
`;

/**
 * End a PowerShell left showing Windows' window by a move that crashed: only the process with that
 * number that is this user's Windows PowerShell and started within seconds of the time recorded,
 * so a number reused by another program is never ended.
 */
const LEFTOVER_SCRIPT = `$ended = $false
$p = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$data.pid)"
if ($p -and $p.Name -ieq 'powershell.exe') {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $owner = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
  $at = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$data.started).UtcDateTime
  if ($owner.Sid -eq $me -and [Math]::Abs(($p.CreationDate.ToUniversalTime() - $at).TotalSeconds) -lt 10) {
    Stop-Process -Id $p.ProcessId -Force
    $ended = $true
  }
}
Out-Pompom @{ ended = $ended }
`;

/** A recorded window's PowerShell: its number and when it started, or null when none is recorded. */
function recordedWindow(file: string): { pid: number; started: number } | null {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown; started?: unknown };
    if (Number.isSafeInteger(r.pid) && (r.pid as number) > 0 && Number.isFinite(r.started))
      return { pid: r.pid as number, started: r.started as number };
  } catch {
    // None, or unreadable: nothing to end.
  }
  return null;
}

/** End a window left over from a crashed move, if one is recorded; the record goes either way. */
async function endLeftOver(o: TrustOptions): Promise<void> {
  if (!o.windowRecord) return;
  const left = recordedWindow(o.windowRecord);
  if (left) {
    try {
      await powershell(LEFTOVER_SCRIPT, left, {
        ...(o.powershell ? { program: o.powershell } : {}),
      });
    } catch {
      // Not run: the window, if any, is the user's to close; a second one may show.
    }
  }
  rmSync(o.windowRecord, { force: true });
}

/**
 * Pompom's authorities in the current user's Root store: those whose subject is Pompom's own
 * ("Pompom on this computer" and its random part, organisation Pompom), with each one's SHA-256.
 */
const LIST_SCRIPT = `$s = New-Object System.Security.Cryptography.X509Certificates.X509Store 'Root','CurrentUser'
$sha = New-Object System.Security.Cryptography.SHA256Managed
$out = @()
try {
  $s.Open('ReadOnly')
  foreach ($c in @($s.Certificates)) {
    $cn = $c.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if ($cn -notmatch '^Pompom on this computer [0-9a-f]{8}$') { continue }
    $fp = ([BitConverter]::ToString($sha.ComputeHash($c.RawData))).Replace('-', '').ToLowerInvariant()
    $out += @{ fingerprint = $fp; name = $cn }
  }
} finally { $s.Close() }
Out-Pompom $out
`;

interface Looked {
  thumbprint: string;
  root: boolean;
  disallowed: boolean;
}

/** Where each thumbprint is, or null when PowerShell could not say. */
async function windowsLook(thumbprints: string[], o: TrustOptions): Promise<Looked[] | null> {
  try {
    const r = await powershell(
      LOOK_SCRIPT,
      { thumbprints },
      { ...(o.powershell ? { program: o.powershell } : {}) },
    );
    if (r.code !== 0 || !Array.isArray(r.answer)) return null;
    return (r.answer as Looked[]).filter((l) => typeof l?.thumbprint === "string");
  } catch {
    return null;
  }
}

/**
 * Change the store, through Windows' own window. A window not answered in time is closed by ending
 * its PowerShell (step 0: ending it ends the window), and then the store itself says what happened.
 */
async function windowsChange(
  data: { op: "add"; der: string } | { op: "remove"; thumbprint: string },
  o: TrustOptions,
): Promise<"done" | "cancelled" | "denied" | "failed"> {
  await endLeftOver(o);
  const record = o.windowRecord;
  try {
    const r = await powershell(STORE_SCRIPT, data, {
      ...(o.powershell ? { program: o.powershell } : {}),
      sta: true,
      timeoutMs: o.askingMs ?? WINDOWS_ASKING_MS,
      ...(record
        ? {
            onStart: (pid: number) => {
              // Only a number and a time: nothing in it is secret. Not written, the window still
              // shows; only a crash's left-over window would then not be ended by the next move.
              try {
                writeFileSync(record, `${JSON.stringify({ pid, started: Date.now() })}\n`);
              } catch {}
            },
          }
        : {}),
    });
    const a = (r.answer ?? {}) as { done?: boolean; cancelled?: boolean; denied?: boolean };
    if (r.code === 0 && a.done === true) return "done";
    if (r.code === 0 && a.cancelled === true) return "cancelled";
    if (r.code === 0 && a.denied === true) return "denied";
    return "failed";
  } catch {
    // Ended for taking too long, or not run: the store is read afterwards to tell.
    return "failed";
  } finally {
    if (record) rmSync(record, { force: true });
  }
}

export const windowsTrust: TrustStore = {
  stores: () => [WINDOWS_ROOT],

  asks: () => [
    "Windows' warning sounds alarming only because Pompom made this certificate on this computer.",
    "Choose Yes. No is already chosen, so don't just press Return.",
  ],

  async pompomAuthorities(o = {}) {
    programOf(o.powershell, "powershell", "PowerShell");
    try {
      const r = await powershell(LIST_SCRIPT, null, {
        ...(o.powershell ? { program: o.powershell } : {}),
      });
      if (r.code !== 0 || !Array.isArray(r.answer)) return null;
      return (r.answer as Array<{ fingerprint?: unknown; name?: unknown }>)
        .filter(
          (a): a is { fingerprint: string; name: string } =>
            typeof a?.fingerprint === "string" &&
            /^[0-9a-f]{64}$/.test(a.fingerprint) &&
            typeof a.name === "string",
        )
        .map((a) => ({ fingerprint: a.fingerprint, name: a.name }));
    } catch {
      return null;
    }
  },

  async add(authority, o = {}) {
    programOf(o.powershell, "powershell", "PowerShell");
    const thumbprint = thumbprintOf(authority.file);
    if (!thumbprint)
      return {
        reached: [],
        failed: [{ store: WINDOWS_ROOT, why: "Pompom's certificate file could not be read" }],
      };
    const der = derOf(readFileSync(authority.file, "utf8"));
    const said = await windowsChange({ op: "add", der }, o);
    if (said === "cancelled")
      return { reached: [], failed: [{ store: WINDOWS_ROOT, why: "Windows was told No" }] };
    // Gone by what the store holds, not by what the window said: a late Yes counts.
    const looked = await windowsLook([thumbprint], o);
    const there = looked?.find((l) => l.thumbprint === thumbprint);
    if (there?.root) return { reached: [WINDOWS_ROOT], failed: [] };
    // The store could not be read: nothing is known, so nothing is blamed on the settings, and the
    // next move tries again (Codex, step 6).
    if (looked === null)
      return {
        reached: [],
        failed: [{ store: WINDOWS_ROOT, why: "Windows' store could not be read just now" }],
      };
    return {
      reached: [],
      failed: [
        {
          store: WINDOWS_ROOT,
          why:
            // Said after "This computer's settings do not let…" (the move, doctor), so never
            // "settings" again (the Windows 11 test machine, 5 November).
            said === "denied"
              ? "Windows refused at once, by a policy that stops you trusting your own certificates"
              : said === "done"
                ? "Windows said yes but did not keep it"
                : "Windows did not add it",
          // Yes was answered and Windows said done, yet the store does not hold it; or Windows
          // refused at once, with no window: either way its settings.
          ...(said === "done" || said === "denied" ? { bySettings: true as const } : {}),
        },
      ],
    };
  },

  async trusts(server, o = {}) {
    return (await windowsTrust.checkTrust?.(server, o)) === "trusted";
  },

  async checkTrust(server, o = {}) {
    programOf(o.powershell, "powershell", "PowerShell");
    let der: string;
    try {
      der = derOf(readFileSync(server.file, "utf8"));
    } catch {
      return "unknown";
    }
    try {
      const r = await powershell(
        CHECK_SCRIPT,
        { der, host: server.host },
        { ...(o.powershell ? { program: o.powershell } : {}) },
      );
      // PowerShell failing, timing out or saying nothing: nothing is known.
      if (r.code !== 0 || !r.answer || typeof r.answer !== "object") return "unknown";
      const a = r.answer as {
        built?: unknown;
        policy?: unknown;
        end?: unknown;
        thumbprint?: unknown;
      };
      // 0xFFFFFFFF: the policy check itself failed to run, which says nothing about trust.
      if (a.policy === 0xffffffff || typeof a.policy !== "number") return "unknown";
      if (a.built !== true || a.policy !== 0) return "untrusted";
      if (typeof a.end !== "string" || a.end !== server.authority.fingerprint.toLowerCase())
        return "untrusted";
      if (typeof a.thumbprint !== "string") return "unknown";
      const looked = await windowsLook([a.thumbprint], o);
      if (looked === null) return "unknown";
      const there = looked.find((l) => l.thumbprint === a.thumbprint);
      return there && there.root && !there.disallowed ? "trusted" : "untrusted";
    } catch {
      return "unknown";
    }
  },

  async remove(authority, stores, o = {}) {
    programOf(o.powershell, "powershell", "PowerShell");
    const removed: string[] = [];
    const left: string[] = [];
    for (const store of stores) {
      const thumbprint = store === WINDOWS_ROOT ? thumbprintOf(authority.file) : null;
      if (!thumbprint) {
        left.push(store);
        continue;
      }
      const before = await windowsLook([thumbprint], o);
      if (before && !before.find((l) => l.thumbprint === thumbprint)?.root) {
        removed.push(store);
        continue;
      }
      o.beforeRemoval?.();
      await windowsChange({ op: "remove", thumbprint }, o);
      // Counted as removed only once the store no longer holds it; No, or unsure, keeps it listed.
      const after = await windowsLook([thumbprint], o);
      if (after && !after.find((l) => l.thumbprint === thumbprint)?.root) removed.push(store);
      else left.push(store);
    }
    return { removed, left };
  },
};

/** The fixed scripts, for trying them by hand on a Windows machine (docs/windows-build.md). */
export const WINDOWS_TRUST_SCRIPTS = {
  store: STORE_SCRIPT,
  look: LOOK_SCRIPT,
  check: CHECK_SCRIPT,
  list: LIST_SCRIPT,
  leftover: LEFTOVER_SCRIPT,
} as const;
