// The Linux and Mac install script (release/install.sh) run for real on stand-in archives, from a folder
// as its test-only source: installing and updating with the version before kept, and refusing an
// archive with a bad checksum, cut short, or holding an entry that escapes its folder (`..`, an
// absolute path, a link or a hard link pointing out), each before anything is changed. Then the
// release's copy: the test-only part taken out and placeholders refused. Also: the folders above
// Pompom's checked before anything is fetched, a planted `current` refused, removal that never
// takes a notebook, the note about an old git, and every documented install line over HTTPS only.
// On a Mac: its own folders, the oldest macOS refused, a copy from a folder (--from) with the
// downloaded mark taken off, Apple's command-line tools asked for, the PATH offered, and removal
// that stops launchd's agent first.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  chownSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MIN_GIT } from "../packages/core/src/history/git.ts";
import { ALIAS_SOURCE } from "../packages/core/src/macapp/applications-entry.ts";
import { GIT_DIRS } from "../packages/core/src/platform/linux.ts";
import { unitWord } from "../packages/core/src/service/systemd.ts";
import { copyShared } from "../scripts/bundle/shared.ts";
import { stampInstallScript } from "../scripts/install/stamp.ts";

const TEMPLATE = readFileSync(join(import.meta.dirname, "../release/install.sh"), "utf8");
const ARCH = process.arch === "arm64" ? "arm64" : "x64";

type Entry = {
  name: string;
  type?: "file" | "dir" | "symlink" | "hardlink";
  body?: string;
  link?: string;
  mode?: number;
};

/** A ustar archive, written by hand so a test can put in it what no tar program would. */
function tar(entries: Entry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const body = Buffer.from(e.body ?? "");
    const h = Buffer.alloc(512);
    const put = (s: string, at: number, len: number) => h.write(s, at, len, "utf8");
    const octal = (n: number, at: number, len: number) =>
      put(`${n.toString(8).padStart(len - 1, "0")}\0`, at, len);
    // A name over 100 bytes goes in two fields, parted at a slash, as the format has it.
    const cut = Buffer.byteLength(e.name) > 100 ? e.name.lastIndexOf("/", e.name.length - 2) : -1;
    put(e.name.slice(cut + 1), 0, 100);
    if (cut > 0) put(e.name.slice(0, cut), 345, 155);
    const type = e.type ?? "file";
    octal(e.mode ?? (type === "dir" ? 0o755 : 0o644), 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(type === "file" ? body.length : 0, 124, 12);
    octal(1_760_000_000, 136, 12);
    h.write("        ", 148, 8, "latin1");
    put({ file: "0", dir: "5", symlink: "2", hardlink: "1" }[type], 156, 1);
    put(e.link ?? "", 157, 100);
    put("ustar\0", 257, 6);
    put("00", 263, 2);
    put("pompom", 265, 32);
    put("pompom", 297, 32);
    let sum = 0;
    for (const b of h) sum += b;
    put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
    blocks.push(h);
    if (type === "file") {
      blocks.push(body, Buffer.alloc((512 - (body.length % 512)) % 512));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

/** A Pompom bundle's archive in miniature: its folder, VERSION and a command that runs. */
function bundle(version: string, extra: Entry[] = [], os = "linux"): Buffer {
  const top = `pompom-${version}-${os}-${ARCH}`;
  return tar([
    { name: `${top}/`, type: "dir" },
    { name: `${top}/VERSION`, body: `${version}\n` },
    { name: `${top}/bin/`, type: "dir" },
    { name: `${top}/bin/pompom`, body: "#!/bin/sh\nexit 0\n", mode: 0o755 },
    ...extra,
  ]);
}

/** A package carrying a library's README.md, as every real one does (Air, 23 November 2026). */
const withReadme = (v: string, extra: Entry[] = []) =>
  bundle(v, [
    { name: `pompom-${v}-linux-${ARCH}/lib/`, type: "dir" },
    { name: `pompom-${v}-linux-${ARCH}/lib/node_modules/`, type: "dir" },
    { name: `pompom-${v}-linux-${ARCH}/lib/node_modules/@img/`, type: "dir" },
    { name: `pompom-${v}-linux-${ARCH}/lib/node_modules/@img/sharp/`, type: "dir" },
    { name: `pompom-${v}-linux-${ARCH}/lib/node_modules/@img/sharp/README.md`, body: "# sharp\n" },
    ...extra,
  ]);

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

let dir: string;
let home: string;
let source: string;

// Fixtures must not inherit group-write access from the runner.
const savedUmask = process.umask(0o022);
afterAll(() => {
  process.umask(savedUmask);
});

/**
 * Users and groups as a test says, read instead of the system's (Pompom's own-group rule). By
 * default this user's group has another member too, so a folder its group can change is open to
 * others on every system, as wherever the group is not the user's alone.
 */
function groupFiles(
  o: {
    members?: string;
    nsswitch?: string;
    list?: "none" | "acl";
    services?: string[];
    fs?: "ext4" | "nfs";
    container?: "mark" | "userns" | "overlay";
    holder?: boolean;
    hidepid?: boolean;
    sameName?: boolean;
    passwdExtra?: string;
    groupExtra?: string;
    userdb?: boolean;
    /** More processes' status, each as the kernel writes Uid, Gid and Groups. */
    tasks?: { uid: string; gid: string; groups: string }[];
    mountOptions?: string;
    /** Leave python, proc and fstype to the system's own (a Linux runner). */
    real?: boolean;
  } = {},
): string {
  const g = mkdtempSync(join(dir, "groups-"));
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  writeFileSync(
    join(g, "passwd"),
    `root:x:0:0:root:/root:/bin/sh\nme:x:${uid}:${gid}:Me:/home/me:/bin/sh\n${o.sameName ? `me:x:${uid + 2}:${gid + 2}::/h:/bin/sh\n` : ""}${o.passwdExtra ?? ""}`,
  );
  writeFileSync(
    join(g, "group"),
    `root:x:0:\nme:x:${gid}:${o.members ?? "me,ann"}\nsudo:x:27:me\n${o.groupExtra ?? ""}`,
  );
  if (o.userdb) {
    mkdirSync(join(g, "userdb"));
    writeFileSync(join(g, "userdb", "ann:me.membership"), "");
  }
  if (o.container === "mark") writeFileSync(join(g, "dockerenv"), "");
  writeFileSync(
    join(g, "nsswitch.conf"),
    o.nsswitch ??
      "passwd:         files systemd\ngroup:          files systemd\nhosts: files dns\n",
  );
  if (o.real) return g;
  // Stands in for Python's listing of a folder's attributes: the number of system ones.
  writeFileSync(join(g, "python"), `#!/bin/sh\necho ${o.list === "acl" ? 1 : 0}\n`, {
    mode: 0o755,
  });
  // Stands in for stat -f -c %t: a file system's type in hex.
  writeFileSync(
    join(g, "fstype"),
    `#!/bin/sh\nif [ "$1" = / ]; then echo ${o.container === "overlay" ? "794c7630" : "ef53"}; else echo ${o.fs === "nfs" ? "6969" : "ef53"}; fi\n`,
    { mode: 0o755 },
  );
  if (o.services) {
    mkdirSync(join(g, "services"));
    for (const name of o.services) writeFileSync(join(g, "services", name), "");
  }
  // A /proc of this process and one other account's, as a quiet system has.
  mkdirSync(join(g, "proc", "self"), { recursive: true });
  writeFileSync(
    join(g, "proc", "self", "uid_map"),
    o.container === "userns"
      ? "         0       1000          1\n"
      : "         0          0 4294967295\n",
  );
  writeFileSync(
    join(g, "proc", "self", "mountinfo"),
    `22 1 0:21 / /proc rw,nosuid shared:12 - proc proc rw${o.hidepid ? ",hidepid=invisible" : ""}${o.mountOptions ?? ""}\n`,
  );
  const task = (pid: number, u: number, gg: number, more: string) => {
    mkdirSync(join(g, "proc", String(pid)));
    writeFileSync(
      join(g, "proc", String(pid), "status"),
      `Name:\tbash\nUid:\t${u}\t${u}\t${u}\t${u}\nGid:\t${gg}\t${gg}\t${gg}\t${gg}\nGroups:\t${more}\n`,
    );
  };
  task(1, 0, 0, "");
  task(100, uid, gid, `${gid} 27`);
  task(200, uid + 5, uid + 5, o.holder ? `${uid + 5} ${gid}` : `${uid + 5}`);
  for (const [i, t] of (o.tasks ?? []).entries()) {
    mkdirSync(join(g, "proc", String(300 + i)));
    writeFileSync(
      join(g, "proc", String(300 + i), "status"),
      `Name:\tx\nUid:\t${t.uid}\nGid:\t${t.gid}\nGroups:\t${t.groups}\n`,
    );
  }
  return g;
}
let sharedGroups: string;

beforeEach(() => {
  // Its real path: the script names folders as they really are (on a Mac, /var is a link).
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pompom-install-")));
  sharedGroups = groupFiles();
  home = join(dir, "home");
  source = join(dir, "source");
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(source);
  // A deterministic process table: the sandbox cannot run ps. Each test names just the
  // processes it models, so another developer's Pompom cannot affect these disposable installs.
  const programs = join(dir, "programs");
  mkdirSync(programs);
  writeFileSync(
    join(programs, "ps"),
    '#!/bin/sh\n[ "$POMPOM_TEST_PS_FAIL" != yes ] || exit 1\ncase "$*" in *pid=*) printf "%s\\n" "$POMPOM_TEST_PIDS" ;; *) printf "%s\\n" "$POMPOM_TEST_COMMANDS" ;; esac\n',
    { mode: 0o755 },
  );
  // macOS's own Quit stood in for in every test: an uninstall never quits this Mac's own Pompom.
  writeFileSync(
    join(programs, "osascript"),
    `#!/bin/sh\nprintf 'osascript %s\\n' "$*" >> '${dir}/osascript.log'\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(programs, "lsregister"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in for the system's git, saying it is `version` (none: no git at all). */
function fakeGit(version: string | null): string {
  const d = join(dir, `git-${version ?? "none"}`);
  mkdirSync(d, { recursive: true });
  if (version)
    writeFileSync(join(d, "git"), `#!/bin/sh\necho 'git version ${version}'\n`, { mode: 0o755 });
  return d;
}

/** A stand-in for Apple's xcode-select: the command-line tools there or not; noting each call. */
function tools(there: boolean): string {
  const f = join(dir, `xcode-select-${there}`);
  writeFileSync(
    f,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${dir}/xcode-select.log'\ncase $1 in -p) ${there ? "echo /Library/Developer/CommandLineTools" : "exit 2"} ;; esac\n`,
    { mode: 0o755 },
  );
  return f;
}

/** A system's description, as /etc/os-release says it. */
function osRelease(id: string, version: string): string {
  const f = join(dir, `os-release-${id}-${version}`);
  writeFileSync(f, `NAME="${id}"\nID=${id}\nVERSION_ID="${version}"\n`);
  return f;
}

/** Serve an archive as a version's, and run that version's script (stamped for a test). */
function install(
  version: string,
  archive: Buffer,
  o: {
    sum?: string;
    args?: string[];
    env?: Record<string, string>;
    mac?: boolean;
    notBuilt?: boolean;
  } = {},
) {
  const built = o.notBuilt ? {} : { [ARCH]: o.sum ?? sha(archive) };
  const os = o.mac ? "darwin" : "linux";
  writeFileSync(join(source, `pompom-${version}-${os}-${ARCH}.tar.gz`), archive);
  const script = join(dir, `install-${version}.sh`);
  writeFileSync(
    script,
    stampInstallScript(TEMPLATE, {
      version,
      repo: "withpompom/pompom",
      ...(o.mac ? { sums: {}, darwin: built, mac: true } : { sums: built }),
      test: true,
    }),
  );
  return spawnSync("sh", [script, "--no-init", ...(o.args ?? [])], {
    encoding: "utf8",
    // No terminal: every question is answered no.
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      HOME: home,
      POMPOM_INSTALL_TEST_SOURCE: source,
      POMPOM_INSTALL_TEST_GIT_DIRS: fakeGit("2.43.0"),
      POMPOM_INSTALL_TEST_OS_RELEASE: osRelease("ubuntu", "24.04"),
      POMPOM_INSTALL_TEST_SYSTEM: o.mac ? "Darwin" : "Linux",
      POMPOM_INSTALL_TEST_GROUP_FILES: sharedGroups,
      POMPOM_INSTALL_TEST_LSREGISTER: join(dir, "programs", "lsregister"),
      ...(o.mac
        ? { POMPOM_INSTALL_TEST_MACOS: "15.1", POMPOM_INSTALL_TEST_XCODE_SELECT: tools(true) }
        : {}),
      ...o.env,
      PATH: `${join(dir, "programs")}:${o.env?.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin"}`,
    },
    detached: true,
  });
}

const data = () => join(home, ".local/share/pompom");
const versions = () =>
  existsSync(join(data(), "versions")) ? readdirSync(join(data(), "versions")).sort() : [];

/** A PATH with every program of this system's own folders but ps, as a minimal container has. */
function pathWithoutPs(): string {
  const d = join(dir, "no-ps");
  if (!existsSync(d)) {
    mkdirSync(d);
    for (const from of ["/usr/bin", "/bin", "/usr/sbin", "/sbin"])
      for (const name of existsSync(from) ? readdirSync(from) : [])
        if (name !== "ps" && !existsSync(join(d, name)))
          symlinkSync(join(from, name), join(d, name));
  }
  return d;
}

// These Mac or Linux shell scripts never run on Windows.
describe.skipIf(process.platform === "win32")(
  "after an update, the install script opens Pompom again",
  () => {
    /**
     * A bundle whose pompom writes each command it is given, with its POMPOM_VAULT and the folder
     * it runs in, to a file, and answers open as asked.
     */
    const recording = (
      version: string,
      os = "linux",
      extra: { name: string; body: string; mode: number }[] = [],
    ) =>
      bundle(
        version,
        [
          {
            name: `pompom-${version}-${os}-${ARCH}/bin/pompom`,
            body: '#!/bin/sh\n[ -z "${POMPOM_TEST_LOCK-}" ] || cat "$POMPOM_TEST_LOCK/pid" >> "$POMPOM_TEST_LOCK_SEEN"\nprintf "%s %s %s\\n" "$1" "${POMPOM_VAULT-none}" "$(pwd)" >> "$POMPOM_TEST_CALLS"\ncase $1 in\n  open) [ -n "${POMPOM_TEST_OPEN_HANG-}" ] && exec sleep 30; [ -f "$POMPOM_TEST_CALLS.started" ] && exit 0; exit "${POMPOM_TEST_OPEN_EXIT:-0}" ;;\n  start) : > "$POMPOM_TEST_CALLS.started" ;;\nesac\nexit 0\n',
            mode: 0o755,
          },
          ...extra,
        ],
        os,
      );
    const lines = () => {
      const f = join(dir, "calls");
      return existsSync(f)
        ? readFileSync(f, "utf8")
            .split("\n")
            .filter((c) => /^(open|start) /.test(c))
        : [];
    };
    const calls = () => lines().map((l) => l.slice(0, l.indexOf(" ")));
    const env = (more: Record<string, string> = {}) => ({
      POMPOM_TEST_CALLS: join(dir, "calls"),
      ...more,
    });
    /** A notebook set up here, as config.json holds it (JSON-escaped). */
    const register = (name = "Notes", folder = data()) => {
      const vault = join(home, name);
      mkdirSync(vault, { recursive: true });
      writeFileSync(
        join(folder, "config.json"),
        `{\n  "defaultVault": ${JSON.stringify(vault)}\n}\n`,
      );
      return vault;
    };
    const units = () => {
      const u = join(home, ".config/systemd/user");
      mkdirSync(u, { recursive: true });
      return u;
    };
    /** A login service's unit as Pompom writes it for a vault (systemd.ts's unitWord). */
    const unit = (vault: string) =>
      `[Service]\nExecStart=${["/x/pompom", "serve", "--vault", vault, "--no-open"].map(unitWord).join(" ")}\n`;
    const notRunning = () => env({ POMPOM_TEST_OPEN_EXIT: "3" });

    it("opens nothing on a first install, nor on an update with no notebook set up", () => {
      expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
      expect(install("0.2.0", recording("0.2.0"), { env: env() }).status).toBe(0);
      expect(calls()).toEqual([]);
    });

    it("opens the notebook set up here after an update, whatever notebook the line was pasted in", () => {
      expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
      register();
      // Run from / with no POMPOM_VAULT: Pompom then takes the notebook config.json names.
      const r = install("0.2.0", recording("0.2.0"), {
        env: env({ POMPOM_VAULT: join(home, "Other") }),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(lines()).toEqual(["open none /"]);
    });

    it("starts Pompom first when it is not running and starts at login for that notebook, and never otherwise", () => {
      expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
      const vault = register();
      // Not running, with no login service: told by pompom open, nothing started.
      expect(install("0.2.0", recording("0.2.0"), { env: notRunning() }).status).toBe(0);
      expect(calls()).toEqual(["open"]);
      rmSync(join(dir, "calls"));
      // A login service for another notebook: pompom start would set one up for this notebook,
      // which the user never chose, so nothing is started.
      writeFileSync(join(units(), "pompom-0123456789ab.service"), unit(join(home, "Notes2")));
      expect(install("0.3.0", recording("0.3.0"), { env: notRunning() }).status).toBe(0);
      expect(calls()).toEqual(["open"]);
      rmSync(join(dir, "calls"));
      writeFileSync(join(units(), "pompom-ba9876543210.service"), unit(vault));
      expect(install("0.4.0", recording("0.4.0"), { env: notRunning() }).status).toBe(0);
      expect(lines()).toEqual(["open none /", "start none /", "open none /"]);
    });

    it("finds the login service by the notebook's path as Pompom writes it, and only that path", () => {
      expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
      // systemd's doubled % and $, and a quote and a backslash escaped.
      const vault = register('R & D 100% $x "q" \\b');
      writeFileSync(join(units(), "pompom-0123456789ab.service"), unit(vault));
      expect(install("0.2.0", recording("0.2.0"), { env: notRunning() }).status).toBe(0);
      expect(calls()).toEqual(["open", "start", "open"]);
      rmSync(join(dir, "calls"));
      rmSync(join(dir, "calls.started"));
      // A service for /…/100% is not one for /…/100%%, though the unit spells the first that way.
      rmSync(join(units(), "pompom-0123456789ab.service"));
      writeFileSync(join(units(), "pompom-0123456789ab.service"), unit(join(home, "100%")));
      register("100%%");
      expect(install("0.3.0", recording("0.3.0"), { env: notRunning() }).status).toBe(0);
      expect(calls()).toEqual(["open"]);
    });

    describe.skipIf(process.platform !== "darwin")(
      "on a Mac, a Mac's address first (docs/local-name-plan.md)",
      () => {
        /** Every command the stand-in was given, in order. */
        const all = () =>
          existsSync(join(dir, "calls"))
            ? readFileSync(join(dir, "calls"), "utf8")
                .split("\n")
                .filter(Boolean)
                .map((l) => l.slice(0, l.indexOf(" ")))
                // The script's own check that the new version runs, and a first install's question
                // about search by meaning's file (its own tests below).
                .filter((c) => c !== "--help" && c !== "meaning")
            : [];
        const macData = () => join(home, "Library/Application Support/Pompom");
        /** Anything that opens, so the terminal's place can be stood in for. */
        const tty = () => {
          const f = join(dir, "tty");
          writeFileSync(f, "");
          return f;
        };
        const mac = (version: string, more: Record<string, string> = {}, args: string[] = []) =>
          install(version, recording(version, "darwin"), {
            mac: true,
            args,
            env: env({ POMPOM_INSTALL_TEST_TTY: tty(), ...more }),
          });

        it("offers it before opening, from / with no POMPOM_VAULT", () => {
          expect(mac("0.1.0").status).toBe(0);
          register("Notes", macData());
          const r = mac("0.2.0", { POMPOM_VAULT: join(home, "Other") });
          expect(r.status, r.stderr).toBe(0);
          expect(all()).toEqual(["local-name", "open"]);
          expect(readFileSync(join(dir, "calls"), "utf8")).toContain("local-name none /\n");
        });

        it("does not ask again after a no, nor with no terminal, nor with --no-open", () => {
          expect(mac("0.1.0").status).toBe(0);
          register("Notes", macData());
          writeFileSync(join(macData(), "local-name.json"), "{}");
          expect(mac("0.2.0").status).toBe(0);
          expect(all()).toEqual(["open"]);
          rmSync(join(dir, "calls"));
          rmSync(join(macData(), "local-name.json"));
          const away = mac("0.3.0", { POMPOM_INSTALL_TEST_TTY: join(dir, "absent", "tty") });
          expect(away.status).toBe(0);
          // Checked before the attempt, so the user never sees the shell's own error.
          expect(away.stderr).not.toContain("absent");
          expect(all()).toEqual(["open"]);
          rmSync(join(dir, "calls"));
          expect(mac("0.4.0", {}, ["--no-open"]).status).toBe(0);
          expect(all()).toEqual([]);
        });

        it("a local-name that fails or is unknown never stops the update, and open still runs", () => {
          expect(mac("0.1.0").status).toBe(0);
          register("Notes", macData());
          const failing = bundle(
            "0.2.0",
            [
              {
                name: `pompom-0.2.0-darwin-${ARCH}/bin/pompom`,
                body: '#!/bin/sh\nprintf "%s x\\n" "$1" >> "$POMPOM_TEST_CALLS"\n[ "$1" = local-name ] && exit 9\nexit 0\n',
                mode: 0o755,
              },
            ],
            "darwin",
          );
          const r = install("0.2.0", failing, {
            mac: true,
            env: env({ POMPOM_INSTALL_TEST_TTY: tty() }),
          });
          expect(r.status, r.stderr).toBe(0);
          expect(all()).toEqual(["local-name", "open"]);
        });

        it("does not run it on Linux", () => {
          expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
          register();
          expect(
            install("0.2.0", recording("0.2.0"), {
              env: env({ POMPOM_INSTALL_TEST_TTY: tty() }),
            }).status,
          ).toBe(0);
          expect(all()).toEqual(["open"]);
        });
      },
    );

    it("never fails the update when Pompom cannot be opened, and opens nothing with --no-open", () => {
      expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
      register();
      const away = install("0.2.0", recording("0.2.0"), {
        env: env({ POMPOM_TEST_OPEN_EXIT: "4" }),
      });
      expect(away.status, away.stderr).toBe(0);
      expect(calls()).toEqual(["open"]);
      rmSync(join(dir, "calls"));
      const quiet = install("0.3.0", recording("0.3.0"), { args: ["--no-open"], env: env() });
      expect(quiet.status, quiet.stderr).toBe(0);
      expect(calls()).toEqual([]);
    });

    describe("a damaged update setting (docs/update-resilience-plan.md, 1.6)", () => {
      const file = () => join(data(), "update.json");
      const off = '{"enabled": false, "channel": "public", "base": "https://example.com/x"}\n';
      const again = () => install("0.2.0", recording("0.2.0"), { env: env() });

      it.each([
        ["empty", ""],
        ["cut off", '{"enabled": true, "channel": "pub'],
        ["not an object", "[1]"],
        ["with no address", '{"enabled": true, "channel": "public"}'],
      ])("replaces one that is %s", (_n, text) => {
        expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
        writeFileSync(file(), text);
        expect(again().status).toBe(0);
        expect(JSON.parse(readFileSync(file(), "utf8")).enabled).toBe(true);
      });

      it("replaces one the shell could mistake for good but the updater could not read (Codex)", () => {
        expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
        writeFileSync(file(), off.replace('x"}', 'x",}'));
        const node = {
          name: `pompom-0.2.0-linux-${ARCH}/libexec/node`,
          body: `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
          mode: 0o755,
        };
        expect(install("0.2.0", recording("0.2.0", "linux", [node]), { env: env() }).status).toBe(
          0,
        );
        expect(JSON.parse(readFileSync(file(), "utf8")).enabled).toBe(true);
      });

      it("never removes a folder of that name, and whatever is in it (Codex)", () => {
        expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
        rmSync(file());
        mkdirSync(file());
        writeFileSync(join(file(), "note.md"), "mine");
        const r = again();
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout + r.stderr).toContain("it is a folder");
        expect(readFileSync(join(file(), "note.md"), "utf8")).toBe("mine");
      });

      it("keeps one that says off", () => {
        expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
        writeFileSync(file(), off);
        expect(again().status).toBe(0);
        expect(readFileSync(file(), "utf8")).toBe(off);
      });
    });

    describe("the install lock (docs/update-resilience-plan.md, 1.1)", () => {
      const lock = () => join(data(), ".install-lock");
      const hold = (owner?: string, minutesOld = 0) => {
        mkdirSync(lock());
        if (owner !== undefined) writeFileSync(join(lock(), "pid"), owner);
        const then = new Date(Date.now() - minutesOld * 60_000);
        utimesSync(lock(), then, then);
      };
      const again = () => install("0.2.0", recording("0.2.0"), { env: env() });
      const first = () =>
        expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
      const refused = (r: ReturnType<typeof again>) => {
        expect(r.status).not.toBe(0);
        expect(r.stderr + r.stdout).toContain("another install or update of Pompom is running");
        expect(r.stderr + r.stdout).not.toMatch(/remove .*install-lock/);
      };

      it("names its own process while it works, and removes the lock with what is in it", () => {
        first();
        register();
        const seen = join(dir, "lock-seen");
        const r = install("0.2.0", recording("0.2.0"), {
          env: env({ POMPOM_TEST_LOCK: lock(), POMPOM_TEST_LOCK_SEEN: seen }),
        });
        expect(r.status, r.stderr).toBe(0);
        expect(readFileSync(seen, "utf8")).toContain(String(r.pid));
        expect(existsSync(lock())).toBe(false);
      });

      it("takes over from a process that has gone", () => {
        first();
        hold(spawnSync("/bin/sh", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim());
        const r = again();
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(lock())).toBe(false);
      });

      const gone = () =>
        spawnSync("/bin/sh", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();

      it("leaves a dead lock to the one already taking it away (Codex)", () => {
        first();
        const owner = gone();
        hold(owner);
        mkdirSync(`${lock()}-taking`);
        refused(again());
        expect(readFileSync(join(lock(), "pid"), "utf8")).toBe(owner);
      });

      it("is not held for ever by a guard a crash left behind", () => {
        first();
        hold(gone());
        mkdirSync(`${lock()}-taking`);
        const then = new Date(Date.now() - 3 * 60_000);
        utimesSync(`${lock()}-taking`, then, then);
        const r = again();
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(lock())).toBe(false);
        expect(existsSync(`${lock()}-taking`)).toBe(false);
      });

      it("clears a guard whose taker has gone, at once (option b)", () => {
        first();
        hold(gone());
        mkdirSync(`${lock()}-taking`);
        writeFileSync(join(`${lock()}-taking`, `owner-${gone()}`), "");
        const r = again();
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(lock())).toBe(false);
        expect(existsSync(`${lock()}-taking`)).toBe(false);
      });

      it("never clears a guard whose taker is alive, however old (Codex r3)", () => {
        first();
        const owner = gone();
        hold(owner);
        const guard = `${lock()}-taking`;
        mkdirSync(guard);
        writeFileSync(join(guard, `owner-${process.pid}`), "");
        const then = new Date(Date.now() - 60 * 60_000);
        utimesSync(guard, then, then);
        refused(again());
        expect(readdirSync(guard)).toEqual([`owner-${process.pid}`]);
        expect(readFileSync(join(lock(), "pid"), "utf8")).toBe(owner);
      });

      it("waits for a process that is still there, and leaves its lock alone", () => {
        first();
        hold(String(process.pid));
        refused(again());
        expect(readFileSync(join(lock(), "pid"), "utf8")).toBe(String(process.pid));
      });

      it("ends any trial when it installs, so a version installed again by hand is not sent back by an old trial's counts (2.1)", () => {
        first();
        for (const name of [
          "update-trial",
          "update-count-0123456789abcdef-local.pompom.0123456789ab",
          "update-count-0123456789abcdef-pompom-0123456789ab",
          "update-back-0123456789abcdef",
          "update-proven-0123456789abcdef",
        ])
          writeFileSync(join(data(), name), "");
        const r = again();
        expect(r.status, r.stderr).toBe(0);
        expect(
          readdirSync(data()).filter((n) => /^update-(trial|count|back|proven)/.test(n)),
        ).toEqual([]);
      });

      it("leaves a file of yours whose name only begins like an update trial's (12 December 2026)", () => {
        first();
        const mine = [
          "update-back-outline.md",
          "update-back-0123456789abcdef.md",
          "update-count-notes.txt",
          "update-count-0123456789abcdef-draft.md",
          "update-count-0123456789abcdef-pompom-0123456789ab.md",
          "update-proven-ideas",
        ];
        for (const name of mine) writeFileSync(join(data(), name), "mine");
        const r = again();
        expect(r.status, r.stderr).toBe(0);
        expect(
          readdirSync(data())
            .filter((n) => /^update-(count|back|proven)/.test(n))
            .sort(),
        ).toEqual(mine.sort());
      });

      it.each([false, true])(
        "a reinstall stopped between the old copy's move and the new one's leaves the old copy working (notes in it: %s)",
        (notes) => {
          first();
          const old = join(data(), "versions", "0.1.0");
          writeFileSync(join(old, "old-copy"), "");
          if (notes) {
            mkdirSync(join(old, "Notes"));
            writeFileSync(join(old, "Notes", "pompom.yaml"), "id: x\n");
            writeFileSync(join(old, "Notes", "Mine.md"), "words");
          }
          // Stands in for Ctrl-C at that moment: the move out is made, then the installer is told to stop.
          const shim = join(dir, "programs", "mv");
          writeFileSync(
            shim,
            `#!/bin/sh\n/bin/mv "$@" || exit $?\ncase $1 in */versions/0.1.0) touch '${dir}/stopped'; kill -INT "$PPID" ;; esac\n`,
            { mode: 0o755 },
          );
          try {
            const r = install("0.1.0", recording("0.1.0"), { env: env() });
            expect(r.status).not.toBe(0);
          } finally {
            rmSync(shim);
          }
          expect(existsSync(join(dir, "stopped"))).toBe(true);
          expect(existsSync(join(old, "old-copy"))).toBe(true);
          if (notes) expect(readFileSync(join(old, "Notes", "Mine.md"), "utf8")).toBe("words");
          expect(readdirSync(data()).filter((n) => /^(kept-|\.install\.)/.test(n))).toEqual([]);
          expect(spawnSync(join(data(), "current", "bin", "pompom"), ["--help"]).status).toBe(0);
        },
      );

      it("puts back a version folder that was a link, though it leads nowhere from where it was moved (Codex, 12 December 2026)", () => {
        first();
        const versions = join(data(), "versions");
        renameSync(join(versions, "0.1.0"), join(versions, "elsewhere"));
        symlinkSync("elsewhere", join(versions, "0.1.0"));
        const shim = join(dir, "programs", "mv");
        writeFileSync(
          shim,
          `#!/bin/sh\n/bin/mv "$@" || exit $?\ncase $1 in */versions/0.1.0) touch '${dir}/stopped'; kill -INT "$PPID" ;; esac\n`,
          { mode: 0o755 },
        );
        try {
          expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).not.toBe(0);
        } finally {
          rmSync(shim);
        }
        expect(existsSync(join(dir, "stopped"))).toBe(true);
        expect(readlinkSync(join(versions, "0.1.0"))).toBe("elsewhere");
        expect(spawnSync(join(data(), "current", "bin", "pompom"), ["--help"]).status).toBe(0);
      });

      it("leaves alone a lock naming another person's process that is still there (2.8 b)", () => {
        first();
        // The system's first process, never this account's: kill -0 is refused, yet it is there.
        hold("1");
        // As ps lists it: there, though not this account's.
        refused(install("0.2.0", recording("0.2.0"), { env: env({ POMPOM_TEST_PIDS: "1" }) }));
        expect(readFileSync(join(lock(), "pid"), "utf8")).toBe("1");
      });

      it("takes over a lock made in an earlier start of this computer, whatever process it names (2.8 b)", () => {
        first();
        // A number that is in use now, as one may be again after a restart.
        hold(String(process.pid));
        writeFileSync(join(lock(), "boot"), "an-earlier-start");
        const r = again();
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(lock())).toBe(false);
      });

      it("leaves a lock made in this start by a process still there, however old it looks (2.8 b)", () => {
        first();
        hold(String(process.pid), 60 * 24 * 365);
        const boot = spawnSync("/bin/sh", [
          "-c",
          "cat /proc/sys/kernel/random/boot_id 2>/dev/null || sysctl -n kern.bootsessionuuid",
        ])
          .stdout.toString()
          .trim();
        writeFileSync(join(lock(), "boot"), boot);
        refused(again());
      });

      it.each([
        ["no owner", undefined],
        ["an empty owner", ""],
        ["zero", "0"],
        ["words", "abc"],
      ])("goes by the lock's age with %s", (_name, owner) => {
        first();
        hold(owner, 1);
        refused(again());
        rmSync(lock(), { recursive: true });
        hold(owner, 31);
        const r = again();
        expect(r.status, r.stderr).toBe(0);
      });
    });

    it("gives Pompom a bounded time to open, so the update always ends and lets go of its lock", () => {
      expect(install("0.1.0", recording("0.1.0"), { env: env() }).status).toBe(0);
      register();
      const t = Date.now();
      const r = install("0.2.0", recording("0.2.0"), {
        env: env({ POMPOM_TEST_OPEN_HANG: "1", POMPOM_INSTALL_TEST_OPEN_WAIT: "2" }),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(Date.now() - t).toBeLessThan(20_000);
      expect(r.stdout).toContain("Pompom is taking a while to answer");
      expect(existsSync(join(data(), ".install-lock"))).toBe(false);
    });

    it.skipIf(process.platform !== "darwin")(
      "on a Mac, finds the login agent by the notebook's path as its property list escapes it",
      { timeout: 30_000 },
      () => {
        const macData = join(home, "Library/Application Support/Pompom");
        const mac = { mac: true, env: notRunning() };
        expect(install("0.1.0", recording("0.1.0", "darwin"), mac).status).toBe(0);
        const vault = register("R & D <1>", macData);
        const agents = join(home, "Library/LaunchAgents");
        mkdirSync(agents, { recursive: true });
        const esc = vault.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        writeFileSync(
          join(agents, "local.pompom.0123456789ab.plist"),
          `<plist><dict><key>ProgramArguments</key><array>\n<string>--vault</string>\n<string>${esc}</string>\n</array></dict></plist>\n`,
        );
        expect(install("0.2.0", recording("0.2.0", "darwin"), mac).status).toBe(0);
        expect(calls()).toEqual(["open", "start", "open"]);
      },
    );
  },
);

// These Mac or Linux shell scripts never run on Windows.
describe.skipIf(process.platform === "win32")("the Linux install script", () => {
  it("with no ps on the system, refuses to uninstall and names what is missing, and keeps every older version", () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    expect(install("0.2.0", bundle("0.2.0")).status).toBe(0);
    const env = { PATH: pathWithoutPs() };
    // The test's own stand-in ps goes too.
    rmSync(join(dir, "programs", "ps"));
    // Updating with no process list: 0.1.0 may be running, so it is not removed.
    const third = install("0.3.0", bundle("0.3.0"), { env });
    expect(third.status, third.stderr).toBe(0);
    expect(versions()).toEqual(["0.1.0", "0.2.0", "0.3.0"]);
    const removed = install("0.3.0", bundle("0.3.0"), {
      args: ["--uninstall"],
      env: { ...env, POMPOM_INSTALL_TEST_ANSWER: "yes" },
    });
    expect(removed.status).not.toBe(0);
    expect(removed.stderr).toMatch(
      /this system has no ps command \(on Fedora: sudo dnf install procps-ng/,
    );
    expect(removed.stderr).toMatch(/Nothing was removed\./);
    expect(versions()).toEqual(["0.1.0", "0.2.0", "0.3.0"]);
  });

  it("never puts an older version over a newer one unasked, before fetching anything; --rollback does it on purpose (security review, area 6)", () => {
    expect(install("0.1.0-alpha.9", bundle("0.1.0-alpha.9")).status).toBe(0);
    expect(install("0.1.0-alpha.10", bundle("0.1.0-alpha.10")).status).toBe(0);
    const current = () => readlinkSync(join(data(), "current"));
    expect(current()).toBe("versions/0.1.0-alpha.10");
    // An old genuine installer, run again: refused, nothing fetched (its archive is not even there).
    const old = install("0.1.0-alpha.9", Buffer.from("never fetched"), { sum: "0".repeat(64) });
    expect(old.status).not.toBe(0);
    expect(old.stderr).toMatch(
      /Pompom 0\.1\.0-alpha\.10 is installed, newer than this installer's 0\.1\.0-alpha\.9\. Nothing was changed\. To go back to 0\.1\.0-alpha\.9 on purpose, run this installer again with --rollback\. If you pasted one line ending in \| sh, end it with \| sh -s -- --rollback instead\./,
    );
    expect(old.stderr).not.toMatch(/checksum|SHA-256|could not fetch/);
    expect(current()).toBe("versions/0.1.0-alpha.10");
    // A release comes after its pre-releases: 0.1.0 over alpha.10 is an update, alpha.10 over it is not.
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    expect(install("0.1.0-alpha.10", bundle("0.1.0-alpha.10")).status).not.toBe(0);
    expect(current()).toBe("versions/0.1.0");
    // The same version again is a repair, never refused.
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    // Asked for: the older version is installed and current, the newer one kept.
    const back = install("0.1.0-alpha.9", bundle("0.1.0-alpha.9"), { args: ["--rollback"] });
    expect(back.status, back.stderr).toBe(0);
    expect(current()).toBe("versions/0.1.0-alpha.9");
    expect(versions()).toContain("0.1.0");
  });

  it("orders releases in sh as install.ps1 and Pompom do: pre-release parts as numbers or as text (Claude's review of d-sec6)", () => {
    const from = TEMPLATE.indexOf("version_before() {");
    const to = TEMPLATE.indexOf("RELEASE_NAME=");
    expect(from).toBeGreaterThan(0);
    const pairs = [
      ["0.1.0-alpha.29", "0.1.0-alpha.30", "yes"],
      ["0.1.0-alpha.30", "0.1.0-alpha.29", "no"],
      ["0.1.0-alpha.9", "0.1.0-alpha.10", "yes"],
      ["0.1.0-alpha.30", "0.1.0", "yes"],
      ["0.1.0", "0.1.0-alpha.30", "no"],
      ["0.1.0", "0.1.0", "no"],
      ["0.10.0", "0.9.0", "no"],
      ["1.0.0-alpha", "1.0.0-alpha.1", "yes"],
      ["1.0.0-alpha.1", "1.0.0-beta", "yes"],
      // Parts awk would read as numbers though they are not all digits: compared as text.
      ["1.0.0-1e5", "1.0.0-2e3", "yes"],
      ["1.0.0-2e3", "1.0.0-1e5", "no"],
    ];
    const script = `${TEMPLATE.slice(from, to)}
${pairs.map(([a, b]) => `if version_before '${a}' '${b}'; then echo yes; else echo no; fi`).join("\n")}
`;
    const r = spawnSync("sh", ["-c", script], { encoding: "utf8" });
    expect(r.stdout.trim(), r.stderr).toBe(pairs.map((p) => p[2]).join("\n"));
  });

  it("an update keeps every older version when ps is there but cannot list commands (Codex)", () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    expect(install("0.2.0", bundle("0.2.0")).status).toBe(0);
    const third = install("0.3.0", bundle("0.3.0"), { env: { POMPOM_TEST_PS_FAIL: "yes" } });
    expect(third.status, third.stderr).toBe(0);
    expect(versions()).toEqual(["0.1.0", "0.2.0", "0.3.0"]);
  });

  it.each(["success", "failure", "missing", "not executable"])(
    "removes HTTPS trust before the program, preserving recovery records on %s",
    (outcome) => {
      expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
      const certs = join(data(), "https");
      const inventory = join(data(), "https.json");
      mkdirSync(certs);
      writeFileSync(join(certs, "authority.pem"), "public authority");
      writeFileSync(inventory, "authority inventory");
      const command = join(data(), "current", "bin", "pompom");
      const calls = join(dir, "https-remove-calls");
      if (outcome === "missing") rmSync(command);
      else {
        writeFileSync(
          command,
          `#!/bin/sh
printf '%s\\n' "$* in $POMPOM_HOME" >> '${calls}'
[ -d '${data()}/versions' ] && [ -e '${inventory}' ] || exit 9
exit ${outcome === "failure" ? 1 : 0}
`,
        );
        chmodSync(command, outcome === "not executable" ? 0o600 : 0o700);
      }
      // No real process inventory: this test account has no server running.
      const tools = join(dir, "test-tools");
      mkdirSync(tools);
      writeFileSync(join(tools, "ps"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      const removed = install("0.1.0", bundle("0.1.0"), {
        args: ["--uninstall"],
        env: {
          POMPOM_INSTALL_TEST_ANSWER: "yes",
          PATH: `${tools}:/usr/bin:/bin:/usr/sbin:/sbin`,
          POMPOM_HOME: join(dir, "another install"),
        },
      });
      expect(removed.status, removed.stderr).toBe(0);
      if (outcome === "success" || outcome === "failure")
        expect(readFileSync(calls, "utf8")).toBe(`https remove in ${data()}\n`);
      else expect(existsSync(calls)).toBe(false);
      // What may be left is said, with the way to take it out.
      const left = /certificate or its key may still be on this computer.*install Pompom again/;
      if (outcome === "success") expect(removed.stdout).not.toMatch(left);
      else {
        expect(removed.stdout).toMatch(left);
        expect(removed.stdout).toContain(`Keep ${data()} until then`);
      }
      expect(existsSync(join(data(), "versions"))).toBe(false);
      expect(existsSync(inventory)).toBe(outcome !== "success");
      expect(existsSync(certs)).toBe(outcome !== "success");
      if (outcome !== "success") {
        expect(readFileSync(inventory, "utf8")).toBe("authority inventory");
        expect(readFileSync(join(certs, "authority.pem"), "utf8")).toBe("public authority");
      }
    },
  );

  it("refuses uninstall for a direct Node launch recorded in this records folder, regardless of its command line", async () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "serve"], {
      stdio: "ignore",
    });
    try {
      const cache = join(data(), "vaults", "0123456789abcdef");
      mkdirSync(cache, { recursive: true });
      writeFileSync(
        join(cache, "server.json"),
        JSON.stringify({ pid: child.pid, socket: join(data(), "run", "test.sock") }),
      );
      const r = install("0.1.0", bundle("0.1.0"), {
        args: ["--uninstall"],
        env: {
          POMPOM_INSTALL_TEST_ANSWER: "yes",
          POMPOM_TEST_PIDS: String(child.pid),
          POMPOM_TEST_COMMANDS: "node /other/build/lib/main.js serve",
        },
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/Pompom is still running/);
      expect(versions()).toEqual(["0.1.0"]);
      expect(existsSync(join(cache, "server.json"))).toBe(true);
    } finally {
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    }
  });
  it.each(["pompom serve", "/opt/node /DATA/versions/0.1.0/lib/main.js serve"])(
    "refuses uninstall for %s with no record in this folder (review: records and socket elsewhere)",
    (command) => {
      expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
      const r = install("0.1.0", bundle("0.1.0"), {
        args: ["--uninstall"],
        env: {
          POMPOM_INSTALL_TEST_ANSWER: "yes",
          POMPOM_TEST_COMMANDS: command.replace("/DATA/", `${data()}/`),
        },
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/Pompom is still running/);
      expect(versions()).toEqual(["0.1.0"]);
    },
  );
  it("installs a version, links the command through current, and keeps the one before on update", () => {
    const first = install("0.1.0", bundle("0.1.0"));
    expect(first.status, first.stderr).toBe(0);
    expect(readlinkSync(join(data(), "current"))).toBe("versions/0.1.0");
    expect(readlinkSync(join(home, ".local/bin/pompom"))).toBe(join(data(), "current/bin/pompom"));
    expect(first.stdout).toMatch(/is not on your PATH/);
    // A new terminal does not find it on Ubuntu until the next sign-in, so the whole path is said.
    expect(first.stdout).toMatch(/Sign out and in again/);
    expect(first.stdout).toMatch(/To set up your notebook, run: ~\/\.local\/bin\/pompom init\n/);
    // Only you can read or run it.
    expect(lstatSync(join(data(), "versions/0.1.0/bin/pompom")).mode & 0o777).toBe(0o700);
    expect(lstatSync(data()).mode & 0o777).toBe(0o700);

    const second = install("0.2.0", bundle("0.2.0"));
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toMatch(/updated to 0\.2\.0 \(from 0\.1\.0, which is kept\)/);
    expect(readlinkSync(join(data(), "current"))).toBe("versions/0.2.0");
    expect(versions()).toEqual(["0.1.0", "0.2.0"]);

    expect(install("0.3.0", bundle("0.3.0")).status).toBe(0);
    expect(versions()).toEqual(["0.2.0", "0.3.0"]);
    // Nothing of the install's own work is left behind.
    expect(readdirSync(data()).sort()).toEqual(["current", "update.json", "versions"]);
  });

  // docs/auto-update-plan.md: the link is replaced in one step, so it always leads to a whole version.
  it("stopped just as it moves current, leaves the version before in use, and the next run finishes", () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    const mv = join(dir, "programs", "mv");
    // Ctrl-C's moment: the first try at the move stops the script itself, and moves nothing.
    writeFileSync(
      mv,
      '#!/bin/sh\nif [ "$1" = -T ]; then kill -TERM "$PPID"; exit 1; fi\nexec /bin/mv "$@"\n',
      { mode: 0o755 },
    );
    const stopped = install("0.2.0", bundle("0.2.0"));
    expect(stopped.status, stopped.stderr).toBe(130);
    const current = join(data(), "current");
    expect(readlinkSync(current)).toBe("versions/0.1.0");
    expect(spawnSync(join(current, "bin", "pompom"), ["--help"]).status).toBe(0);
    expect(readdirSync(data()).filter((n) => n.startsWith(".install"))).toEqual([]);
    rmSync(mv);
    const again = install("0.2.0", bundle("0.2.0"));
    expect(again.status, again.stderr).toBe(0);
    expect(readlinkSync(current)).toBe("versions/0.2.0");
    expect(versions()).toEqual(["0.1.0", "0.2.0"]);
  });

  it("where mv cannot replace a link (a Mac's), the new version's Node does, and current is never taken away first", () => {
    const withNode = (v: string) =>
      bundle(v, [
        { name: `pompom-${v}-linux-${ARCH}/libexec/`, type: "dir" },
        {
          name: `pompom-${v}-linux-${ARCH}/libexec/node`,
          body: `#!/bin/sh\nexec '${process.execPath}' "$@"\n`,
          mode: 0o755,
        },
      ]);
    const log = join(dir, "removed.log");
    writeFileSync(
      join(dir, "programs", "mv"),
      '#!/bin/sh\n[ "$1" != -T ] || exit 1\nexec /bin/mv "$@"\n',
      { mode: 0o755 },
    );
    writeFileSync(
      join(dir, "programs", "rm"),
      `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\nexec /bin/rm "$@"\n`,
      { mode: 0o755 },
    );
    for (const v of ["0.1.0", "0.2.0"]) {
      const r = install(v, withNode(v));
      expect(r.status, r.stderr).toBe(0);
      expect(readlinkSync(join(data(), "current"))).toBe(`versions/${v}`);
    }
    const removed = readFileSync(log, "utf8").split("\n");
    expect(removed.length).toBeGreaterThan(1);
    expect(removed).not.toContain(join(data(), "current"));
  });

  it("keeps a public install up to date by default, says so plainly, and keeps a choice made in Settings", () => {
    const first = install("0.1.0", bundle("0.1.0"));
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toMatch(
      /Pompom keeps itself up to date: it checks GitHub for a new version once a day and sends nothing else\. Switch it off in Settings\./,
    );
    const file = join(data(), "update.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      enabled: true,
      channel: "public",
      base: "https://github.com/withpompom/pompom/releases/latest/download",
    });
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    // Switched off in Settings: an update leaves that as it is, and says nothing of it.
    writeFileSync(file, '{"enabled": false, "channel": "public", "base": "https://x"}\n');
    const second = install("0.2.0", bundle("0.2.0"));
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).not.toMatch(/keeps itself up to date/);
    expect(JSON.parse(readFileSync(file, "utf8")).enabled).toBe(false);
  });

  it("keeps an old version that holds notes when removing the older ones", () => {
    // A notebook an earlier install let be made among the versions, its note named in capitals.
    mkdirSync(join(data(), "versions/Notes"), { recursive: true });
    writeFileSync(join(data(), "versions/Notes/Today.MD"), "my words");
    const r = install("0.1.0", bundle("0.1.0"));
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(data(), "versions/Notes/Today.MD"), "utf8")).toBe("my words");
    expect(r.stdout).toMatch(/Kept, because they hold notes/);
    expect(install("0.2.0", bundle("0.2.0")).status).toBe(0);
    expect(install("0.3.0", bundle("0.3.0")).status).toBe(0);
    expect(versions()).toEqual(["0.2.0", "0.3.0", "Notes"]);
  });

  it("removes old versions whose only markdown files are the packages' own (Air, 23 November 2026)", () => {
    // Every package carries its libraries' README.md files; they are not notes. A notebook's own
    // mark inside the packages still counts.
    expect(install("0.1.0", withReadme("0.1.0")).status).toBe(0);
    expect(install("0.2.0", withReadme("0.2.0")).status).toBe(0);
    const r = install("0.3.0", withReadme("0.3.0"));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/Kept, because they hold notes/);
    expect(versions()).toEqual(["0.2.0", "0.3.0"]);
    // A vault's mark among the packages is still kept.
    mkdirSync(join(data(), "versions/0.2.0/lib/node_modules/Mine"), { recursive: true });
    writeFileSync(join(data(), "versions/0.2.0/lib/node_modules/Mine/pompom.yaml"), "");
    const s = install("0.4.0", withReadme("0.4.0"));
    expect(s.status, s.stderr).toBe(0);
    expect(s.stdout).toMatch(/Kept, because they hold notes/);
    expect(versions()).toEqual(["0.2.0", "0.3.0", "0.4.0"]);
  });

  it("keeps a version with a note of its own beside the packages' READMEs, and reinstalls one with only READMEs in place", () => {
    expect(install("0.1.0", withReadme("0.1.0")).status).toBe(0);
    writeFileSync(join(data(), "versions/0.1.0/Today.md"), "my words");
    expect(install("0.2.0", withReadme("0.2.0")).status).toBe(0);
    const r = install("0.3.0", withReadme("0.3.0"));
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(data(), "versions/0.1.0/Today.md"), "utf8")).toBe("my words");
    expect(r.stdout).toMatch(/Kept, because they hold notes/);
    // The same version again, with only its packages' READMEs: replaced, never set aside.
    const again = install("0.3.0", withReadme("0.3.0"));
    expect(again.status, again.stderr).toBe(0);
    expect(readdirSync(data()).filter((n) => n.startsWith("kept-"))).toEqual([]);
  });

  it("removes a copy an earlier install set aside only for its packages' READMEs, never one with notes", () => {
    expect(install("0.1.0", withReadme("0.1.0")).status).toBe(0);
    // As the bug left them: the same version set aside, once with READMEs only, once with a note.
    const only = join(data(), "kept-0.1.0.aaaaaa/0.1.0/lib/node_modules/@img/sharp");
    mkdirSync(only, { recursive: true });
    writeFileSync(join(only, "README.md"), "# sharp\n");
    const mine = join(data(), "kept-0.1.0.bbbbbb/0.1.0/Notes");
    mkdirSync(mine, { recursive: true });
    writeFileSync(join(mine, "Today.md"), "my words");
    const r = install("0.2.0", withReadme("0.2.0"));
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(data(), "kept-0.1.0.aaaaaa"))).toBe(false);
    expect(readFileSync(join(mine, "Today.md"), "utf8")).toBe("my words");
  });

  it("uninstalls versions whose only markdown files are the packages' own", () => {
    expect(install("0.1.0", withReadme("0.1.0")).status).toBe(0);
    expect(install("0.2.0", withReadme("0.2.0")).status).toBe(0);
    const r = install("0.2.0", withReadme("0.2.0"), { args: ["--uninstall"] });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(data(), "versions"))).toBe(false);
    expect(r.stdout).not.toMatch(/Kept, because they hold notes/);
  });

  it("takes no version for one that holds notes because of the example notes it ships: installed again, tidied, uninstalled", () => {
    // The files as the package's build lays them out, with their names and folders.
    const laid = join(dir, "laid");
    copyShared(join(import.meta.dirname, ".."), laid, ["packages/core/examples"]);
    const withExamples = (v: string) => {
      const top = `pompom-${v}-linux-${ARCH}`;
      const found = readdirSync(laid, { recursive: true, encoding: "utf8" }).sort();
      expect(found.filter((f) => f.includes("/Examples/")).length).toBeGreaterThan(30);
      return bundle(
        v,
        found.map((f): Entry => {
          const name = `${top}/${f}`;
          return statSync(join(laid, f)).isDirectory()
            ? { name: `${name}/`, type: "dir" }
            : { name, body: readFileSync(join(laid, f), "utf8") };
        }),
      );
    };
    const run = (v: string, args: string[] = []) => {
      const r = install(v, withExamples(v), { args });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toMatch(/Kept, because they hold notes/);
    };
    run("0.1.0");
    // The same version again: replaced, never set aside.
    run("0.1.0");
    expect(readdirSync(data()).filter((n) => n.startsWith("kept-"))).toEqual([]);
    run("0.2.0");
    run("0.3.0");
    expect(versions()).toEqual(["0.2.0", "0.3.0"]);
    // A note of the person's beside the examples still keeps its version.
    const mine = join(
      data(),
      "versions/0.2.0/share/packages/core/examples/Examples/My own note.md",
    );
    writeFileSync(mine, "my words");
    const r = install("0.4.0", withExamples("0.4.0"));
    expect(r.stdout).toMatch(/Kept, because they hold notes/);
    expect(readFileSync(mine, "utf8")).toBe("my words");
    rmSync(mine);
    run("0.4.0", ["--uninstall"]);
    expect(existsSync(join(data(), "versions"))).toBe(false);
  });

  it("moves a version installed again aside, and keeps it, when it holds notes", () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    mkdirSync(join(data(), "versions/0.1.0/Notes"));
    writeFileSync(join(data(), "versions/0.1.0/Notes/Today.md"), "my words");
    const r = install("0.1.0", bundle("0.1.0"));
    expect(r.status, r.stderr).toBe(0);
    const aside = readdirSync(data()).filter((n) => n.startsWith("kept-0.1.0."));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(data(), aside[0] as string, "0.1.0/Notes/Today.md"), "utf8")).toBe(
      "my words",
    );
    expect(r.stdout).toMatch(/Kept, because they hold notes/);
    // The fresh copy is in place.
    expect(existsSync(join(data(), "versions/0.1.0/Notes"))).toBe(false);
    expect(readlinkSync(join(data(), "current"))).toBe("versions/0.1.0");
  });

  /** Refused, with these words, and nothing installed or written outside. */
  function refused(r: ReturnType<typeof install>, words: RegExp) {
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^Pompom was not installed: /m);
    expect(r.stderr).toMatch(words);
    expect(existsSync(join(data(), "current"))).toBe(false);
    expect(versions()).toEqual([]);
    expect(existsSync(join(dir, "escaped"))).toBe(false);
    expect(existsSync(join(home, ".local/bin/pompom"))).toBe(false);
  }

  it("refuses an archive whose checksum is not the one written into the script", () => {
    refused(
      install("0.1.0", bundle("0.1.0"), { sum: "0".repeat(64) }),
      /not the one this script was made for/,
    );
  });

  it("refuses a download cut short, by its checksum or, if that matched, by the archive itself", () => {
    const whole = bundle("0.1.0");
    refused(
      install("0.1.0", whole.subarray(0, whole.length - 300), { sum: sha(whole) }),
      /not the one/,
    );
    const cut = whole.subarray(0, Math.floor(whole.length / 2));
    refused(install("0.1.0", cut, { sum: sha(cut) }), /incomplete or damaged/);
  });

  it("refuses an entry that escapes its folder with ..", () => {
    const top = `pompom-0.1.0-linux-${ARCH}`;
    refused(
      install("0.1.0", bundle("0.1.0", [{ name: `${top}/../../escaped`, body: "x" }])),
      /leads out of its folder/,
    );
  });

  it("refuses an absolute path, and any entry outside the bundle's one folder", () => {
    refused(
      install("0.1.0", bundle("0.1.0", [{ name: join(dir, "escaped"), body: "x" }])),
      /outside its folder/,
    );
    refused(
      install("0.1.0", bundle("0.1.0", [{ name: "escaped", body: "x" }])),
      /outside its folder/,
    );
  });

  it("refuses a link pointing out, and a hard link, before unpacking anything", () => {
    const top = `pompom-0.1.0-linux-${ARCH}`;
    refused(
      install(
        "0.1.0",
        bundle("0.1.0", [
          { name: `${top}/out`, type: "symlink", link: dir },
          { name: `${top}/out/escaped`, body: "x" },
        ]),
      ),
      /a link or a special file/,
    );
    refused(
      install(
        "0.1.0",
        bundle("0.1.0", [{ name: `${top}/passwd`, type: "hardlink", link: "/etc/passwd" }]),
      ),
      /a link or a special file/,
    );
  });

  it("refuses an archive of another version, or one that does not run", () => {
    refused(install("0.1.0", retitled()), /not Pompom 0\.1\.0/);
    const top = `pompom-0.1.0-linux-${ARCH}`;
    const broken = tar([
      { name: `${top}/`, type: "dir" },
      { name: `${top}/VERSION`, body: "0.1.0\n" },
      { name: `${top}/bin/pompom`, body: "#!/bin/sh\nexit 3\n", mode: 0o755 },
    ]);
    refused(install("0.1.0", broken), /does not run on this computer/);
  });

  it("removes the program, the current link and the command, and keeps Pompom's records", () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    mkdirSync(join(data(), "vaults/abc"), { recursive: true });
    writeFileSync(join(data(), "vaults/abc/records.db"), "records");
    const r = install("0.1.0", bundle("0.1.0"), { args: ["--uninstall"] });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(data(), "versions"))).toBe(false);
    expect(existsSync(join(data(), "current"))).toBe(false);
    expect(existsSync(join(home, ".local/bin/pompom"))).toBe(false);
    // Nobody to ask: the records stay.
    expect(readFileSync(join(data(), "vaults/abc/records.db"), "utf8")).toBe("records");
    expect(r.stdout).toMatch(/Kept .*pompom/);
  });

  it("deletes the records on a yes, only Pompom's own parts, never a notebook inside its folder", () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    const cacheA = join(data(), "vaults", "0123456789abcdef");
    const cacheB = join(data(), "vaults", "fedcba9876543210");
    mkdirSync(cacheA, { recursive: true });
    writeFileSync(join(cacheA, "index.db"), "index");
    // A cache that somehow holds a note, and a notebook in a logs folder, are kept.
    mkdirSync(cacheB, { recursive: true });
    writeFileSync(join(cacheB, "stray.md"), "a note");
    mkdirSync(join(data(), "logs/Notes"), { recursive: true });
    writeFileSync(join(data(), "logs/Notes/pompom.yaml"), "");
    // A notebook made inside Pompom's folder (before init refused one), registered as the default.
    const vault = join(data(), "Notes");
    mkdirSync(join(vault, ".git"), { recursive: true });
    writeFileSync(join(vault, "pompom.yaml"), "");
    writeFileSync(join(vault, "Today.md"), "my words");
    writeFileSync(join(data(), "config.json"), `{\n  "defaultVault": "${vault}"\n}\n`);
    mkdirSync(join(data(), "run"));
    mkdirSync(join(data(), "grants"));
    writeFileSync(join(data(), "grants/claude.json"), "{}");
    // A guard a crashed taker left beside the lock goes too (Fable review).
    mkdirSync(join(data(), ".install-lock-taking"));
    writeFileSync(join(data(), ".install-lock-taking/owner-999999"), "");

    const r = install("0.1.0", bundle("0.1.0"), {
      args: ["--uninstall"],
      env: { POMPOM_INSTALL_TEST_ANSWER: "yes" },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(vault, "Today.md"), "utf8")).toBe("my words");
    expect(existsSync(join(vault, ".git"))).toBe(true);
    expect(existsSync(cacheA)).toBe(false);
    expect(readFileSync(join(cacheB, "stray.md"), "utf8")).toBe("a note");
    expect(existsSync(join(data(), "logs/Notes/pompom.yaml"))).toBe(true);
    for (const gone of [
      "config.json",
      "run",
      "grants",
      "versions",
      "current",
      ".install-lock-taking",
    ])
      expect(existsSync(join(data(), gone)), gone).toBe(false);
    expect(r.stdout).toMatch(/Kept, because they hold notes/);
    expect(r.stdout).toMatch(/Left in .* what is not Pompom's own/);
  });

  it("counts a note or a mark in any case as notes when deleting the records", () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    mkdirSync(join(data(), "logs/Imported"), { recursive: true });
    writeFileSync(join(data(), "logs/Imported/Today.MD"), "my words");
    mkdirSync(join(data(), "run/Old"), { recursive: true });
    writeFileSync(join(data(), "run/Old/Pompom.YAML"), "");
    mkdirSync(join(data(), "locks/Repo/.GIT"), { recursive: true });
    const r = install("0.1.0", bundle("0.1.0"), {
      args: ["--uninstall"],
      env: { POMPOM_INSTALL_TEST_ANSWER: "yes" },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(data(), "logs/Imported/Today.MD"), "utf8")).toBe("my words");
    expect(existsSync(join(data(), "run/Old/Pompom.YAML"))).toBe(true);
    expect(existsSync(join(data(), "locks/Repo/.GIT"))).toBe(true);
    expect(r.stdout).toMatch(/Kept, because they hold notes/);
  });

  it("puts the default app back, then removes the desktop entry and icons only while still Pompom's (step 4, part 3)", () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    const share = join(home, ".local/share");
    const entry = join(share, "applications", "pompom.desktop");
    const icon = (size: string) =>
      join(share, "icons/hicolor", size, "apps", size === "scalable" ? "pompom.svg" : "pompom.png");
    const put = (path: string, body: string) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    };
    const sum = (body: string) => createHash("sha256").update(body).digest("hex");
    put(entry, "[Desktop Entry]\nName=Pompom\nX-Pompom-Install=1\n");
    put(icon("48x48"), "ours");
    put(icon("scalable"), "ours drawn");
    // Replaced since Pompom wrote it: kept.
    put(icon("128x128"), "someone's own");
    // A record changed by hand to name a file of the user's: never removed, though its hash matches.
    const elsewhere = join(home, "Pictures", "pompom.png");
    put(elsewhere, "mine");
    const icons = {
      [icon("48x48")]: sum("ours"),
      [icon("scalable")]: sum("ours drawn"),
      [icon("128x128")]: sum("what Pompom wrote"),
      [elsewhere]: sum("mine"),
    };
    writeFileSync(join(data(), "linux-desktop.json"), `${JSON.stringify({ icons }, null, 2)}\n`);
    writeFileSync(join(data(), "default-app.json"), '{"v":1,"types":{}}');
    // The CLI stand-in says what it put back, and that the entry was still there when it did.
    writeFileSync(
      join(data(), "current", "bin", "pompom"),
      `#!/bin/sh\n[ "$*" = "default-app restore" ] || exit 9\n[ -f '${entry}' ] && echo 'text/markdown: put back Text Editor.'\n`,
      { mode: 0o755 },
    );
    // Given with a slash at the end, as a person may set it: the recorded places still match.
    let r = install("0.1.0", bundle("0.1.0"), {
      args: ["--uninstall"],
      env: { XDG_DATA_HOME: `${share}/` },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/put back Text Editor/);
    expect(existsSync(entry)).toBe(false);
    expect(existsSync(icon("48x48"))).toBe(false);
    expect(existsSync(icon("scalable"))).toBe(false);
    expect(readFileSync(icon("128x128"), "utf8")).toBe("someone's own");
    expect(readFileSync(elsewhere, "utf8")).toBe("mine");
    // An entry made by hand stays, though an action of its own carries the key (Codex review);
    // with no CLI, the default is said to be the desktop's to ask.
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    put(
      entry,
      "[Desktop Entry]\nName=My Pompom\nExec=/opt/pompom %F\n\n[Desktop Action new]\nX-Pompom-Install=1\n",
    );
    // An icon folder that is a link to a folder of the user's: what is there is never removed, though
    // a record names it with its hash (Codex review).
    const pictures = join(home, "Pictures", "apps");
    put(join(pictures, "pompom.png"), "a picture");
    rmSync(join(share, "icons/hicolor/48x48/apps"), { recursive: true, force: true });
    symlinkSync(pictures, join(share, "icons/hicolor/48x48/apps"));
    writeFileSync(
      join(data(), "linux-desktop.json"),
      `${JSON.stringify({ icons: { [icon("48x48")]: sum("a picture") } }, null, 2)}\n`,
    );
    writeFileSync(join(data(), "default-app.json"), '{"v":1,"types":{}}');
    writeFileSync(join(data(), "current", "bin", "pompom"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    r = install("0.1.0", bundle("0.1.0"), { args: ["--uninstall"] });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(entry, "utf8")).toContain("My Pompom");
    expect(readFileSync(join(pictures, "pompom.png"), "utf8")).toBe("a picture");
    expect(r.stdout).toMatch(/your desktop will ask which app to use next time/);
  });

  describe("with a login service installed", () => {
    const name = "pompom-0123456789ab";
    const units = () => join(home, ".config/systemd/user");

    /** Units as `pompom start` writes them, a stand-in systemctl, and the kernel's port table. */
    function setUp(systemctl: "ok" | "nobus" | "stuck", listening = false) {
      expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
      mkdirSync(units(), { recursive: true });
      writeFileSync(join(units(), `${name}.service`), "[Service]\n");
      writeFileSync(
        join(units(), `${name}.socket`),
        "[Socket]\nListenStream=127.0.0.1:4799\nListenStream=[::1]:4799\n",
      );
      const fake = join(dir, "fake-systemctl");
      mkdirSync(fake, { recursive: true });
      writeFileSync(
        join(fake, "systemctl"),
        `#!/bin/sh
printf '%s\\n' "$*" >> '${dir}/systemctl.log'
case ${systemctl} in nobus) echo 'Failed to connect to bus: No medium found' >&2; exit 1 ;; esac
case $2 in is-active) case ${systemctl} in stuck) echo active; exit 0 ;; *) echo inactive; exit 3 ;; esac ;; esac
exit 0
`,
        { mode: 0o755 },
      );
      const net = join(dir, "net");
      mkdirSync(net, { recursive: true });
      const head =
        "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
      writeFileSync(
        join(net, "tcp"),
        `${head}   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000   501        0 1\n${
          listening
            ? "   1: 0100007F:12BF 00000000:0000 0A 00000000:00000000 00:00000000 00000000   501        0 2\n"
            : ""
        }`,
      );
      writeFileSync(join(net, "tcp6"), head);
      return {
        PATH: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin`,
        POMPOM_INSTALL_TEST_PROC_NET: net,
        POMPOM_INSTALL_TEST_ANSWER: "yes",
      };
    }

    /** Nothing removed: the units, the program, the command and the records all still there. */
    function nothingRemoved(r: ReturnType<typeof install>, words: RegExp) {
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/^Pompom was not removed: /m);
      expect(r.stderr).toMatch(words);
      expect(existsSync(join(units(), `${name}.service`))).toBe(true);
      expect(existsSync(join(units(), `${name}.socket`))).toBe(true);
      expect(readlinkSync(join(data(), "current"))).toBe("versions/0.1.0");
      expect(versions()).toEqual(["0.1.0"]);
      expect(existsSync(join(home, ".local/bin/pompom"))).toBe(true);
    }

    it("stops the service and the socket, checks they stopped and the port is free, then removes", () => {
      const env = setUp("ok");
      const r = install("0.1.0", bundle("0.1.0"), { args: ["--uninstall"], env });
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(units(), `${name}.service`))).toBe(false);
      expect(existsSync(data())).toBe(false);
      const calls = readFileSync(join(dir, "systemctl.log"), "utf8").split("\n");
      const stop = calls.indexOf(`--user stop ${name}.socket ${name}.service`);
      expect(stop).toBeGreaterThan(-1);
      expect(calls.indexOf(`--user is-active ${name}.service`)).toBeGreaterThan(stop);
      expect(calls.indexOf(`--user disable ${name}.socket ${name}.service`)).toBeGreaterThan(stop);
    });

    it("removes nothing, and says how to run it, when the user session cannot be reached", () => {
      const env = setUp("nobus");
      const r = install("0.1.0", bundle("0.1.0"), { args: ["--uninstall"], env });
      nothingRemoved(r, /cannot reach your systemd user session/);
      expect(r.stderr).toMatch(
        /then the same uninstall again:\n {2}export XDG_RUNTIME_DIR=\/run\/user\/\d+\n/,
      );
      expect(r.stderr).not.toMatch(/sh install\.sh/);
    });

    it("removes nothing, the units included, when there is no ps, and says what is missing (Codex)", () => {
      const env = setUp("ok");
      rmSync(join(dir, "programs", "ps"));
      const r = install("0.1.0", bundle("0.1.0"), {
        args: ["--uninstall"],
        env: { ...env, PATH: `${join(dir, "fake-systemctl")}:${pathWithoutPs()}` },
      });
      nothingRemoved(r, /this system has no ps command \(on Fedora: sudo dnf install procps-ng/);
      // Checked before anything was stopped.
      expect(existsSync(join(dir, "systemctl.log"))).toBe(false);
    });

    it("removes nothing, the units included, when a ps cannot list processes", () => {
      const env = setUp("ok");
      const r = install("0.1.0", bundle("0.1.0"), {
        args: ["--uninstall"],
        env: { ...env, POMPOM_TEST_PS_FAIL: "yes" },
      });
      nothingRemoved(r, /could not check whether Pompom is running/);
    });

    it("keeps the units when a server started by hand is found after the service stopped (Codex)", () => {
      const env = setUp("ok");
      const r = install("0.1.0", bundle("0.1.0"), {
        args: ["--uninstall"],
        env: { ...env, POMPOM_TEST_COMMANDS: "/usr/bin/pompom serve" },
      });
      nothingRemoved(r, /started with pompom serve, perhaps/);
      expect(readFileSync(join(dir, "systemctl.log"), "utf8")).not.toMatch(/disable/);
    });

    it("removes nothing while the service is still running", () => {
      const env = setUp("stuck");
      nothingRemoved(
        install("0.1.0", bundle("0.1.0"), { args: ["--uninstall"], env }),
        /is still active after being asked to stop/,
      );
    });

    it("removes nothing while something still listens on Pompom's port, or when that cannot be told", () => {
      const env = setUp("ok", true);
      nothingRemoved(
        install("0.1.0", bundle("0.1.0"), { args: ["--uninstall"], env }),
        /still listens on Pompom's port 4799/,
      );
      nothingRemoved(
        install("0.1.0", bundle("0.1.0"), {
          args: ["--uninstall"],
          env: { ...env, POMPOM_INSTALL_TEST_PROC_NET: join(dir, "no-proc") },
        }),
        /could not check that Pompom's port 4799 is free/,
      );
      // An IPv6 table there but not readable is not "free" (Codex).
      const off = setUp("ok", false);
      chmodSync(join(off.POMPOM_INSTALL_TEST_PROC_NET as string, "tcp6"), 0o000);
      nothingRemoved(
        install("0.1.0", bundle("0.1.0"), { args: ["--uninstall"], env: off }),
        /could not check that Pompom's port 4799 is free/,
      );
    });
  });

  it("deletes the whole folder on a yes when only Pompom's records are in it", () => {
    expect(install("0.1.0", bundle("0.1.0")).status).toBe(0);
    mkdirSync(join(data(), "vaults/0123456789abcdef/git"), { recursive: true });
    mkdirSync(join(data(), "logs"));
    writeFileSync(join(data(), "config.json"), "{}\n");
    const r = install("0.1.0", bundle("0.1.0"), {
      args: ["--uninstall"],
      env: { POMPOM_INSTALL_TEST_ANSWER: "yes" },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(data())).toBe(false);
  });

  /** Refused before anything is fetched: Pompom's folder not made, nothing written. */
  function refusedEarly(r: ReturnType<typeof install>, words: RegExp) {
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^Pompom was not installed: /m);
    expect(r.stderr).toMatch(words);
    expect(existsSync(data())).toBe(false);
    expect(existsSync(join(home, ".local/bin/pompom"))).toBe(false);
  }

  it("stops before fetching anything when folders above Pompom's are open to its group, with the command", () => {
    mkdirSync(join(home, ".local/share"), { recursive: true });
    mkdirSync(join(home, ".config"));
    for (const d of [".local", ".local/share", ".config"]) chmodSync(join(home, d), 0o775);
    const r = install("0.1.0", bundle("0.1.0"));
    refusedEarly(r, /others in your group can change folders above Pompom's/);
    expect(r.stderr).toContain(
      `chmod go-w '${home}/.config' '${home}/.local' '${home}/.local/share'`,
    );
    // Changed nothing unasked.
    expect(lstatSync(join(home, ".local")).mode & 0o777).toBe(0o775);
  });

  it("leaves folders open only to a group of the user's own alone as they are, and asks nothing (Ubuntu)", () => {
    // 11 November 2026: as Pompom's own start-up check, a group with no one else in it.
    mkdirSync(join(home, ".local/share"), { recursive: true });
    mkdirSync(join(home, ".config"));
    for (const d of [".local", ".local/share", ".config"]) {
      chownSync(join(home, d), process.getuid?.() ?? 0, process.getgid?.() ?? 0);
      chmodSync(join(home, d), 0o775);
    }
    for (const members of ["", "me"]) {
      rmSync(data(), { recursive: true, force: true });
      const r = install("0.1.0", bundle("0.1.0"), {
        env: { POMPOM_INSTALL_TEST_GROUP_FILES: groupFiles({ members }) },
      });
      expect(r.status, r.stderr).toBe(0);
      expect(`${r.stdout}${r.stderr}`).not.toMatch(/chmod go-w|can change these folders/);
      expect(lstatSync(join(home, ".local")).mode & 0o777).toBe(0o775);
      expect(readlinkSync(join(data(), "current"))).toBe("versions/0.1.0");
    }
  });

  it.each([
    ["an access list on a folder", { members: "", list: "acl" as const }],
    [
      "users from a directory service",
      { members: "", nsswitch: "passwd: files sss\ngroup: files sss\n" },
    ],
    ["a systemd service that answers for users", { members: "", services: ["io.systemd.Home"] }],
    [
      "a colonless nsswitch line",
      { members: "", nsswitch: "passwd: files\ngroup: files\ninitgroups files sss\n" },
    ],
    ["NFS, which may hide an access list", { members: "", fs: "nfs" as const }],
    ["a container (a mark)", { members: "", container: "mark" as const }],
    ["a container (ids mapped)", { members: "", container: "userns" as const }],
    ["a container (an overlay root)", { members: "", container: "overlay" as const }],
    ["another account's process holding the group", { members: "", holder: true }],
    ["others' processes hidden", { members: "", hidepid: true }],
    ["another account of the user's name", { members: "", sameName: true }],
    [
      "the user's id named twice",
      {
        members: "",
        passwdExtra: `again:x:${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}::/h:/bin/sh\n`,
      },
    ],
    [
      "another account with it as its primary group",
      {
        members: "",
        passwdExtra: `ann:x:${(process.getuid?.() ?? 0) + 9}:${process.getgid?.() ?? 0}::/h:/bin/sh\n`,
      },
    ],
    ["a + line in passwd", { members: "", passwdExtra: "+@admins\n" }],
    ["a passwd line not plain", { members: "", passwdExtra: "odd:x:12a:12::/h:/bin/sh\n" }],
    ["the group listed twice", { members: "", groupExtra: `me2:x:${process.getgid?.() ?? 0}:\n` }],
    [
      "nsswitch naming passwd twice",
      { members: "", nsswitch: "passwd: files\npasswd: files\ngroup: files\n" },
    ],
    ["nsswitch without passwd", { members: "", nsswitch: "group: files\n" }],
    ["nsswitch with no sources", { members: "", nsswitch: "passwd:\ngroup: files\n" }],
    [
      "nsswitch with a vertical tab",
      { members: "", nsswitch: "\u000bpasswd: sss\npasswd: files\ngroup: files\n" },
    ],
    ["systemd user records", { members: "", userdb: true }],
    [
      "another's setuid program run by the user",
      {
        members: "",
        tasks: [
          {
            uid: `${process.getuid?.() ?? 0}\t4321\t4321\t4321`,
            gid: "0\t0\t0\t0",
            groups: `${process.getgid?.() ?? 0}`,
          },
        ],
      },
    ],
    [
      "a status not in the kernel's shape",
      { members: "", tasks: [{ uid: "4321", gid: "4321\t4321\t4321\t4321", groups: "" }] },
    ],
    ["processes limited to a subset", { members: "", mountOptions: ",subset=pid" }],
  ])("still stops for a group of the user's own when there is %s", (_, o) => {
    mkdirSync(join(home, ".local/share"), { recursive: true });
    for (const d of [".local", ".local/share"]) {
      chownSync(join(home, d), process.getuid?.() ?? 0, process.getgid?.() ?? 0);
      chmodSync(join(home, d), 0o775);
    }
    const r = install("0.1.0", bundle("0.1.0"), {
      env: { POMPOM_INSTALL_TEST_GROUP_FILES: groupFiles(o) },
    });
    refusedEarly(r, new RegExp(`chmod go-w '${home}/.local' '${home}/.local/share'`));
  });

  it("counts root's own process holding the group (the login manager's worker) as no one else's", () => {
    mkdirSync(join(home, ".local/share"), { recursive: true });
    for (const d of [".local", ".local/share"]) {
      chownSync(join(home, d), process.getuid?.() ?? 0, process.getgid?.() ?? 0);
      chmodSync(join(home, d), 0o775);
    }
    const gid = process.getgid?.() ?? 0;
    const r = install("0.1.0", bundle("0.1.0"), {
      env: {
        POMPOM_INSTALL_TEST_GROUP_FILES: groupFiles({
          members: "",
          tasks: [{ uid: "0\t0\t0\t0", gid: `${gid}\t${gid}\t${gid}\t${gid}`, groups: `${gid}` }],
        }),
      },
    });
    expect(r.status, r.stderr).toBe(0);
  });

  it("stops when a later listing of the processes fails, not only the first", () => {
    mkdirSync(join(home, ".local/share"), { recursive: true });
    for (const d of [".local", ".local/share"]) {
      chownSync(join(home, d), process.getuid?.() ?? 0, process.getgid?.() ?? 0);
      chmodSync(join(home, d), 0o775);
    }
    // A cat that, reading the first status, leaves the process folder searchable but no longer
    // listable (as Codex's /proc of mode 0511): the second listing finds nothing at all.
    const groups = groupFiles({ members: "" });
    const proc = join(groups, "proc");
    const fake = join(dir, "fake-cat");
    mkdirSync(fake);
    writeFileSync(
      join(fake, "cat"),
      `#!/bin/sh\ncase "$*" in *'${proc}/'*/status) chmod 311 '${proc}' ;; esac\nexec /bin/cat "$@"\n`,
      { mode: 0o755 },
    );
    let r!: ReturnType<typeof install>;
    try {
      r = install("0.1.0", bundle("0.1.0"), {
        env: {
          POMPOM_INSTALL_TEST_GROUP_FILES: groups,
          PATH: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin`,
        },
      });
      // The fake really ran, and only after the first listing.
      expect((statSync(proc).mode & 0o777).toString(8)).toBe("311");
    } finally {
      chmodSync(proc, 0o755);
    }
    refusedEarly(r, new RegExp(`chmod go-w '${home}/.local' '${home}/.local/share'`));
  });

  /**
   * A /proc where reading one process's status starts another (as on a computer building something
   * large): each listing finds one more process, up to `count` of them in all, and only once `after`
   * exists when it is given. A stand-in `sleep` notes each pause instead of waiting.
   */
  function busyProc(
    groups: string,
    count: number,
    after?: string,
  ): { path: string; pauses: () => string } {
    const proc = join(groups, "proc");
    const me = process.getuid?.() ?? 0;
    const gid = process.getgid?.() ?? 0;
    const fake = mkdtempSync(join(dir, "busy-"));
    const pauses = join(fake, "pauses");
    writeFileSync(pauses, "");
    writeFileSync(
      join(fake, "cat"),
      `#!/bin/sh
for a; do f=$a; done
case $f in
  '${proc}/'*/status)
    p=\${f%/status}; p=\${p##*/}; n=''
    if [ "$p" = 200 ]; then n=1000; elif [ "$p" -ge 1000 ] 2>/dev/null; then n=$((p + 1)); fi
    ${after ? `[ -e '${after}' ] || n=''` : ""}
    if [ -n "$n" ] && [ "$n" -lt ${1000 + count} ] && [ ! -e '${proc}/'"$n" ]; then
      mkdir '${proc}/'"$n"
      printf 'Name:\\tx\\nUid:\\t${me}\\t${me}\\t${me}\\t${me}\\nGid:\\t${gid}\\t${gid}\\t${gid}\\t${gid}\\nGroups:\\t${gid}\\n' > '${proc}/'"$n/status"
    fi
    ;;
esac
exec /bin/cat "$@"
`,
      { mode: 0o755 },
    );
    writeFileSync(join(fake, "sleep"), `#!/bin/sh\necho "$*" >> '${pauses}'\n`, { mode: 0o755 });
    return {
      path: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin`,
      pauses: () => readFileSync(pauses, "utf8"),
    };
  }
  /** ~/.local and ~/.local/share, the user's own, open to their group (Ubuntu's umask 002). */
  function openToOwnGroup() {
    mkdirSync(join(home, ".local/share"), { recursive: true });
    for (const d of [".local", ".local/share"]) {
      chownSync(join(home, d), process.getuid?.() ?? 0, process.getgid?.() ?? 0);
      chmodSync(join(home, d), 0o775);
    }
  }
  const both = () => `'${home}/.local' '${home}/.local/share'`;

  it("says it could not tell who uses the group, not that others can change the folders, when the processes never settle", () => {
    openToOwnGroup();
    const groups = groupFiles({ members: "" });
    const busy = busyProc(groups, 100_000);
    const r = install("0.1.0", bundle("0.1.0"), {
      env: { POMPOM_INSTALL_TEST_GROUP_FILES: groups, PATH: busy.path },
    });
    refusedEarly(
      r,
      /new programs kept starting on this computer while the script looked at who else uses your group, so it could not tell whether anyone else can change folders above Pompom's/,
    );
    expect(r.stderr).not.toMatch(/others in your group can change/i);
    // The way out it names: again in a moment, or close them (they are open to the group).
    expect(r.stderr).toMatch(/Run this script again in a moment/);
    expect(r.stderr).toContain(`chmod go-w ${both()}`);
    expect(r.stdout).toMatch(/looking again in a moment/);
    // Looked at three times, each to its ninth listing (eight new processes a look), a pause of a
    // second between; the second folder took the first's answer instead of three more looks.
    expect(existsSync(join(groups, "proc", "1023"))).toBe(true);
    expect(existsSync(join(groups, "proc", "1024"))).toBe(false);
    expect(busy.pauses()).toBe("1\n1\n");
  });

  it("says it could not tell, without looking again at once, when the pause itself fails", () => {
    openToOwnGroup();
    const groups = groupFiles({ members: "" });
    const busy = busyProc(groups, 100_000);
    writeFileSync(join(busy.path.split(":")[0] as string, "sleep"), "#!/bin/sh\nexit 1\n", {
      mode: 0o755,
    });
    const r = install("0.1.0", bundle("0.1.0"), {
      env: { POMPOM_INSTALL_TEST_GROUP_FILES: groups, PATH: busy.path },
    });
    refusedEarly(r, /could not tell whether anyone else can change folders above Pompom's/);
    // One look only: its eight new processes, none from a second.
    expect(existsSync(join(groups, "proc", "1007"))).toBe(true);
    expect(existsSync(join(groups, "proc", "1008"))).toBe(false);
  });

  it("looks again after a pause when the processes did not settle, and installs once they do", () => {
    openToOwnGroup();
    const groups = groupFiles({ members: "" });
    // Eight new ones keep the first look from settling; four more, and the second look settles.
    const busy = busyProc(groups, 12);
    const r = install("0.1.0", bundle("0.1.0"), {
      env: { POMPOM_INSTALL_TEST_GROUP_FILES: groups, PATH: busy.path },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(`${r.stdout}${r.stderr}`).not.toMatch(/chmod go-w|could not tell whether anyone else/);
    expect(existsSync(join(groups, "proc", "1011"))).toBe(true);
    expect(busy.pauses()).toBe("1\n");
  });

  it("closes them on a yes when it could not tell, and only then installs", () => {
    openToOwnGroup();
    const groups = groupFiles({ members: "" });
    const busy = busyProc(groups, 100_000);
    const r = install("0.1.0", bundle("0.1.0"), {
      env: {
        POMPOM_INSTALL_TEST_GROUP_FILES: groups,
        PATH: busy.path,
        POMPOM_INSTALL_TEST_ANSWER: "yes",
      },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/could not tell whether anyone else can change them/);
    expect(lstatSync(join(home, ".local")).mode & 0o777).toBe(0o755);
    expect(lstatSync(join(home, ".local/share")).mode & 0o777).toBe(0o755);
  });

  it("says it could not tell, not that a folder is still open, when only the second look is busy", () => {
    openToOwnGroup();
    const groups = groupFiles({ members: "" });
    // Quiet while the folders are first walked; busy once Pompom's own folder is made.
    const busy = busyProc(groups, 100_000, join(home, ".local/share/pompom"));
    const r = install("0.1.0", bundle("0.1.0"), {
      env: { POMPOM_INSTALL_TEST_GROUP_FILES: groups, PATH: busy.path },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(
      /could not tell whether anyone else can change .*Nothing was installed\. Run this script again in a moment/,
    );
    expect(r.stderr).not.toMatch(/still open to others/);
    expect(existsSync(join(home, ".local/bin/pompom"))).toBe(false);
  });

  it("still says others can change the folders when the group is shared, however busy the computer", () => {
    openToOwnGroup();
    // ann is in the group: the files settle it before any process is looked at.
    let groups = groupFiles({});
    let busy = busyProc(groups, 100_000);
    let r = install("0.1.0", bundle("0.1.0"), {
      env: { POMPOM_INSTALL_TEST_GROUP_FILES: groups, PATH: busy.path },
    });
    refusedEarly(r, new RegExp(`others in your group can change[^]*chmod go-w ${both()}`));
    expect(r.stderr).not.toMatch(/could not tell whether anyone else/);

    // Another account's process holds the group: found at the first look, with no second.
    groups = groupFiles({ members: "", holder: true });
    busy = busyProc(groups, 100_000);
    r = install("0.1.0", bundle("0.1.0"), {
      env: { POMPOM_INSTALL_TEST_GROUP_FILES: groups, PATH: busy.path },
    });
    refusedEarly(r, new RegExp(`others in your group can change[^]*chmod go-w ${both()}`));
    expect(r.stderr).not.toMatch(/could not tell whether anyone else/);
    expect(existsSync(join(groups, "proc", "1000"))).toBe(true);
    expect(existsSync(join(groups, "proc", "1001"))).toBe(false);
    expect(busy.pauses()).toBe("");

    // An access list on the folders: shared whatever the processes say.
    groups = groupFiles({ members: "", list: "acl" });
    busy = busyProc(groups, 100_000);
    r = install("0.1.0", bundle("0.1.0"), {
      env: { POMPOM_INSTALL_TEST_GROUP_FILES: groups, PATH: busy.path },
    });
    refusedEarly(r, new RegExp(`others in your group can change[^]*chmod go-w ${both()}`));
    expect(r.stderr).not.toMatch(/could not tell whether anyone else/);
    expect(existsSync(join(groups, "proc", "1023"))).toBe(true);
    expect(existsSync(join(groups, "proc", "1024"))).toBe(false);
  });

  it("counts a root program the user ran (sudo) as the user's own", () => {
    mkdirSync(join(home, ".local/share"), { recursive: true });
    for (const d of [".local", ".local/share"]) {
      chownSync(join(home, d), process.getuid?.() ?? 0, process.getgid?.() ?? 0);
      chmodSync(join(home, d), 0o775);
    }
    const me = process.getuid?.() ?? 0;
    const gid = process.getgid?.() ?? 0;
    const r = install("0.1.0", bundle("0.1.0"), {
      env: {
        POMPOM_INSTALL_TEST_GROUP_FILES: groupFiles({
          members: "",
          tasks: [
            { uid: `${me}\t0\t0\t0`, gid: `${gid}\t${gid}\t${gid}\t${gid}`, groups: `${gid}` },
          ],
        }),
      },
    });
    expect(r.status, r.stderr).toBe(0);
  });

  it.skipIf(process.platform !== "linux")(
    "runs the system's own checks on Linux (stat, python, /proc) and asks nothing for a group of one's own",
    () => {
      // Users and groups still from the test's files; the file system, attributes and processes real.
      mkdirSync(join(home, ".local/share"), { recursive: true });
      for (const d of [".local", ".local/share"]) {
        chownSync(join(home, d), process.getuid?.() ?? 0, process.getgid?.() ?? 0);
        chmodSync(join(home, d), 0o775);
      }
      const r = install("0.1.0", bundle("0.1.0"), {
        env: { POMPOM_INSTALL_TEST_GROUP_FILES: groupFiles({ members: "", real: true }) },
      });
      expect(r.status, r.stderr).toBe(0);
      expect(`${r.stdout}${r.stderr}`).not.toMatch(/chmod go-w/);
    },
  );

  it("still stops for a folder everyone can change, whoever its group is", () => {
    mkdirSync(join(home, ".local/share"), { recursive: true });
    chownSync(join(home, ".local"), process.getuid?.() ?? 0, process.getgid?.() ?? 0);
    chmodSync(join(home, ".local"), 0o777);
    const r = install("0.1.0", bundle("0.1.0"), {
      env: { POMPOM_INSTALL_TEST_GROUP_FILES: groupFiles({ members: "" }) },
    });
    refusedEarly(r, new RegExp(`chmod go-w '${home}/.local'`));
  });

  it("closes them on a yes, and only then installs", () => {
    mkdirSync(join(home, ".local/share"), { recursive: true });
    for (const d of [".local", ".local/share"]) chmodSync(join(home, d), 0o775);
    const r = install("0.1.0", bundle("0.1.0"), { env: { POMPOM_INSTALL_TEST_ANSWER: "yes" } });
    expect(r.status, r.stderr).toBe(0);
    expect(lstatSync(join(home, ".local")).mode & 0o777).toBe(0o755);
    expect(lstatSync(join(home, ".local/share")).mode & 0o777).toBe(0o755);
    expect(readlinkSync(join(data(), "current"))).toBe("versions/0.1.0");
  });

  it("counts ~/.local/bin, and where a linked one leads, among the folders that must be closed", () => {
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    chmodSync(join(home, ".local/bin"), 0o775);
    refusedEarly(install("0.1.0", bundle("0.1.0")), new RegExp(`chmod go-w '${home}/.local/bin'`));

    rmSync(join(home, ".local/bin"), { recursive: true });
    mkdirSync(join(home, "shared"), { mode: 0o700 });
    chmodSync(join(home, "shared"), 0o777);
    mkdirSync(join(home, "shared/bin"), { mode: 0o700 });
    symlinkSync(join(home, "shared/bin"), join(home, ".local/bin"));
    refusedEarly(install("0.1.0", bundle("0.1.0")), /shared/);
  });

  it("walks the folders above where any link on the way leads, not only a linked folder itself", () => {
    // ~/.local/share kept in a folder open to everyone: Pompom's folder is not a link, but a
    // folder above it is.
    mkdirSync(join(home, "shared/share"), { recursive: true });
    chmodSync(join(home, "shared"), 0o777);
    mkdirSync(join(home, ".local"), { mode: 0o755 });
    symlinkSync(join(home, "shared/share"), join(home, ".local/share"));
    refusedEarly(install("0.1.0", bundle("0.1.0")), new RegExp(`chmod go-w '${home}/shared'`));

    // A link to a link, given as a relative path: both are followed, and the open folder found.
    rmSync(join(home, ".local/share"));
    mkdirSync(join(home, "hop"), { mode: 0o755 });
    symlinkSync("../shared/share", join(home, "hop/share"));
    symlinkSync("../hop/share", join(home, ".local/share"));
    refusedEarly(install("0.1.0", bundle("0.1.0")), new RegExp(`chmod go-w '${home}/shared'`));

    // Closed, the same links pass.
    chmodSync(join(home, "shared"), 0o755);
    const r = install("0.1.0", bundle("0.1.0"));
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(home, "shared/share/pompom/current"))).toBe(true);
  });

  it("refuses a current that is not its own link, before fetching, and leaves it", () => {
    mkdirSync(join(data(), "current/bin"), { recursive: true });
    writeFileSync(join(data(), "current/bin/pompom"), "#!/bin/sh\necho planted\n");
    const r = install("0.1.0", bundle("0.1.0"));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/current is a folder or a file, not a link this script made/);
    expect(readFileSync(join(data(), "current/bin/pompom"), "utf8")).toMatch(/planted/);
    expect(versions()).toEqual([]);
    expect(existsSync(join(home, ".local/bin/pompom"))).toBe(false);

    rmSync(join(data(), "current"), { recursive: true });
    symlinkSync("/tmp", join(data(), "current"));
    expect(install("0.1.0", bundle("0.1.0")).stderr).toMatch(/not a link this script made/);
    expect(readlinkSync(join(data(), "current"))).toBe("/tmp");
  });

  it("says when this system's git is too old for history, and how to get a newer one, and still installs", () => {
    const old = install("0.1.0", bundle("0.1.0"), {
      env: {
        POMPOM_INSTALL_TEST_GIT_DIRS: fakeGit("2.34.1"),
        POMPOM_INSTALL_TEST_OS_RELEASE: osRelease("ubuntu", "22.04"),
      },
    });
    expect(old.status, old.stderr).toBe(0);
    expect(old.stdout).toMatch(/This system's git is 2\.34; .* git 2\.41 or later/);
    expect(old.stdout).toContain("sudo add-apt-repository ppa:git-core/ppa");
    expect(readlinkSync(join(data(), "current"))).toBe("versions/0.1.0");

    const none = install("0.2.0", bundle("0.2.0"), {
      env: {
        POMPOM_INSTALL_TEST_GIT_DIRS: fakeGit(null),
        POMPOM_INSTALL_TEST_OS_RELEASE: osRelease("fedora", "44"),
      },
    });
    expect(none.status, none.stderr).toBe(0);
    expect(none.stdout).toMatch(/git is not installed here/);
    expect(none.stdout).toContain("sudo dnf install git");

    // Going on to set up a notebook: said here, and init told not to say it again (seen on Fedora).
    const heard = join(dir, "git-said");
    const listening = (version: string) =>
      bundle(version, [
        {
          name: `pompom-${version}-linux-${ARCH}/bin/pompom`,
          body: `#!/bin/sh\n[ "$1" != init ] || printf '%s' "$POMPOM_GIT_SAID" > '${heard}'\nexit 0\n`,
          mode: 0o755,
        },
      ]);
    const setUp = install("0.2.1", listening("0.2.1"), {
      args: ["--init"],
      env: { POMPOM_INSTALL_TEST_GIT_DIRS: fakeGit(null) },
    });
    expect(setUp.status, setUp.stderr).toBe(0);
    expect(setUp.stdout.match(/git is not installed here/g)).toHaveLength(1);
    expect(readFileSync(heard, "utf8")).toBe("1");
    // Nothing said here: init is left to say what it finds, whatever the terminal had set.
    const quiet = install("0.2.2", listening("0.2.2"), {
      args: ["--init"],
      env: { POMPOM_GIT_SAID: "1" },
    });
    expect(quiet.status, quiet.stderr).toBe(0);
    expect(quiet.stdout).not.toMatch(/git/);
    expect(readFileSync(heard, "utf8")).toBe("");

    // A recent one: nothing said.
    const fine = install("0.3.0", bundle("0.3.0"));
    expect(fine.stdout).not.toMatch(/git/);
  });

  it("looks for git where Pompom does, and asks for the version Pompom's history needs", () => {
    expect(TEMPLATE).toContain(`GIT_DIRS='${GIT_DIRS.join(" ")}'`);
    expect(TEMPLATE).toContain(`GIT_MIN_MAJOR=${MIN_GIT[0]} GIT_MIN_MINOR=${MIN_GIT[1]}`);
  });

  it("leaves a pompom command that is not its own link alone", () => {
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    writeFileSync(join(home, ".local/bin/pompom"), "someone else's");
    const r = install("0.1.0", bundle("0.1.0"));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Left .* as it is/);
    // Told to run this install's own, never the file that was there.
    expect(r.stdout).toContain(`run: '${join(data(), "current/bin/pompom")}' init\n`);
    expect(r.stdout).not.toContain("~/.local/bin/pompom");
    expect(readFileSync(join(home, ".local/bin/pompom"), "utf8")).toBe("someone else's");
  });
});

// On a Mac only: the folder check asks macOS's ls for access lists (ls -lde).
describe.skipIf(process.platform !== "darwin")(
  "the install script on a Mac",
  { timeout: 30_000 },
  () => {
    const macData = () => join(home, "Library/Application Support/Pompom");
    const mac = (version: string) => bundle(version, [], "darwin");

    it("says honestly per macOS whether Apple's git can get newer, and still installs", () => {
      // The Air: macOS 14, Apple's git 2.39, and no newer Apple git before macOS 15.6.
      const air = install("0.1.0", mac("0.1.0"), {
        mac: true,
        env: {
          POMPOM_INSTALL_TEST_GIT_DIRS: fakeGit("2.39.5"),
          POMPOM_INSTALL_TEST_MACOS: "14.6.1",
        },
      });
      expect(air.status, air.stderr).toBe(0);
      expect(air.stdout).toMatch(/This system's git is 2\.39;/);
      expect(air.stdout).toMatch(
        /Apple's git stops at 2\.39; a newer one needs macOS 15\.6 or later/,
      );
      expect(air.stdout).not.toMatch(/Software Update|pompom doctor to check/);

      const newer = install("0.2.0", mac("0.2.0"), {
        mac: true,
        env: { POMPOM_INSTALL_TEST_GIT_DIRS: fakeGit("2.39.5"), POMPOM_INSTALL_TEST_MACOS: "15.6" },
      });
      expect(newer.status, newer.stderr).toBe(0);
      expect(newer.stdout).toMatch(
        /update Apple's command-line tools in System Settings, Software Update/,
      );
      expect(newer.stdout).toMatch(/pompom doctor to check that history is on/);
      expect(newer.stdout).not.toMatch(/stops at 2\.39/);
    });

    it("installs into Pompom's Mac folder, links the command, and keeps the one before on update", () => {
      const r = install("0.1.0", mac("0.1.0"), { mac: true });
      expect(r.status, r.stderr).toBe(0);
      expect(readlinkSync(join(macData(), "current"))).toBe("versions/0.1.0");
      expect(readlinkSync(join(home, ".local/bin/pompom"))).toBe(
        join(macData(), "current/bin/pompom"),
      );
      expect(lstatSync(macData()).mode & 0o777).toBe(0o700);
      expect(existsSync(join(home, ".local/share/pompom"))).toBe(false);
      expect(install("0.2.0", mac("0.2.0"), { mac: true }).status).toBe(0);
      expect(readdirSync(join(macData(), "versions")).sort()).toEqual(["0.1.0", "0.2.0"]);
    });

    it("refuses a macOS older than 13.5 before anything is made, and takes 13.5 and 26", () => {
      for (const old of ["12.7.4", "13.4.1", "13"]) {
        const r = install("0.1.0", mac("0.1.0"), {
          mac: true,
          env: { POMPOM_INSTALL_TEST_MACOS: old },
        });
        expect(r.status, old).toBe(1);
        expect(r.stderr).toMatch(/needs macOS 13\.5/);
        expect(existsSync(macData())).toBe(false);
      }
      for (const ok of ["13.5", "26"]) {
        const r = install("0.1.0", mac("0.1.0"), {
          mac: true,
          env: { POMPOM_INSTALL_TEST_MACOS: ok },
        });
        expect(r.status, `${ok}: ${r.stderr}`).toBe(0);
      }
    });

    it("asks for Apple's command-line tools when they are missing, and leaves init until they are there", () => {
      const r = install("0.1.0", mac("0.1.0"), {
        mac: true,
        args: ["--init"],
        env: { POMPOM_INSTALL_TEST_XCODE_SELECT: tools(false), POMPOM_INSTALL_TEST_ANSWER: "yes" },
      });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/needs Apple's command-line tools/);
      expect(r.stdout).toMatch(/run the same install line again to set up your notebook/);
      expect(readFileSync(join(dir, "xcode-select.log"), "utf8")).toMatch(/^--install$/m);
      expect(r.stdout).not.toMatch(/git is not installed/);
    });

    it("says a release has no build for this Mac before anything is fetched", () => {
      const r = install("0.1.0", mac("0.1.0"), { mac: true, notBuilt: true });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(
        /this release has no build for (an Intel Mac|a Mac with Apple silicon)\. Nothing was changed\./,
      );
      expect(r.stdout).not.toMatch(/Fetching/);
      expect(existsSync(macData())).toBe(false);
    });

    it("offers the notebook when the line is run again with the tools there and no notebook yet", () => {
      const first = install("0.1.0", mac("0.1.0"), {
        mac: true,
        env: { POMPOM_INSTALL_TEST_XCODE_SELECT: tools(false) },
      });
      expect(first.status, first.stderr).toBe(0);
      const again = install("0.1.0", mac("0.1.0"), { mac: true });
      expect(again.status, again.stderr).toBe(0);
      // These runs pass --no-init, so the offer shows as the line saying how.
      expect(again.stdout).toMatch(/To set up your notebook, run: ~\/\.local\/bin\/pompom init\n/);
      const found = install("0.1.0", mac("0.1.0"), {
        mac: true,
        env: { PATH: `${join(home, ".local/bin")}:/usr/bin:/bin:/usr/sbin:/sbin` },
      });
      expect(found.stdout).toMatch(/To set up your notebook, run: pompom init\n/);
      const update = install("0.2.0", mac("0.2.0"), { mac: true });
      expect(update.stdout).not.toMatch(/To set up your notebook/);
    });

    it("offers to put ~/.local/bin on the PATH in ~/.zprofile, once", () => {
      const env = { POMPOM_INSTALL_TEST_ANSWER: "yes", SHELL: "/bin/zsh" };
      expect(install("0.1.0", mac("0.1.0"), { mac: true, env }).status).toBe(0);
      const profile = join(home, ".zprofile");
      expect(readFileSync(profile, "utf8")).toBe(
        '\n# Pompom\nexport PATH="$HOME/.local/bin:$PATH"\n',
      );
      const again = install("0.2.0", mac("0.2.0"), { mac: true, env });
      expect(again.stdout).toMatch(/already find the pompom command/);
      expect(readFileSync(profile, "utf8").match(/# Pompom/g)).toHaveLength(1);
    });

    it("installs from a folder with --from, checked by its SHA-256, in a release's copy too", () => {
      const archive = mac("0.1.0");
      const kit = join(dir, "kit with spaces");
      mkdirSync(kit);
      writeFileSync(join(kit, `pompom-0.1.0-darwin-${ARCH}.tar.gz`), archive);
      if (process.platform === "darwin")
        spawnSync("xattr", [
          "-w",
          "com.apple.quarantine",
          "0081;00000000;Safari;",
          join(kit, `pompom-0.1.0-darwin-${ARCH}.tar.gz`),
        ]);
      const script = join(kit, "install.sh");
      const stamp = (sum: string) =>
        stampInstallScript(TEMPLATE, {
          version: "0.1.0",
          repo: "withpompom/pompom",
          sums: {},
          darwin: { x64: sum, arm64: sum },
          mac: true,
        });
      // Stand-ins for uname and sw_vers (a Mac), and curl (never to be asked).
      const fake = join(dir, "fake");
      mkdirSync(fake);
      writeFileSync(
        join(fake, "uname"),
        `#!/bin/sh\ncase $1 in -s) echo Darwin ;; *) echo ${ARCH === "arm64" ? "arm64" : "x86_64"} ;; esac\n`,
        { mode: 0o755 },
      );
      writeFileSync(join(fake, "sw_vers"), "#!/bin/sh\necho 15.1\n", { mode: 0o755 });
      writeFileSync(join(fake, "curl"), `#!/bin/sh\ntouch '${dir}/curl-asked'\nexit 22\n`, {
        mode: 0o755,
      });
      const run = () =>
        spawnSync("sh", [script, "--no-init", "--from", kit], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: { HOME: home, PATH: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin` },
        });
      writeFileSync(script, stamp("c".repeat(64)));
      const bad = run();
      expect(bad.status).toBe(1);
      expect(bad.stderr).toMatch(/not the one this script was made for/);
      expect(existsSync(join(macData(), "current"))).toBe(false);
      writeFileSync(script, stamp(sha(archive)));
      const r = run();
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/Checked that the copy is complete and unchanged/);
      expect(existsSync(join(dir, "curl-asked"))).toBe(false);
      expect(readlinkSync(join(macData(), "current"))).toBe("versions/0.1.0");
      if (process.platform === "darwin") {
        const marked = spawnSync("xattr", ["-r", join(macData(), "versions")], {
          encoding: "utf8",
        });
        expect(marked.stdout).not.toMatch(/quarantine/);
      }
      // A relative folder, with CDPATH set as some shells' setups do.
      const relative = spawnSync("sh", [script, "--no-init", "--from", "kit with spaces"], {
        encoding: "utf8",
        cwd: dir,
        env: { HOME: home, PATH: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin`, CDPATH: "." },
      });
      expect(relative.status, relative.stderr).toBe(0);
      const missing = spawnSync("sh", [script, "--no-init", "--from", join(dir, "nowhere")], {
        encoding: "utf8",
        env: { HOME: home, PATH: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin` },
      });
      expect(missing.stderr).toMatch(/is not a folder/);
    });

    it("refuses a folder above Pompom's that an access list lets others change, and takes one that only denies", () => {
      const library = join(home, "Library");
      mkdirSync(library, { mode: 0o700 });
      spawnSync("chmod", ["+a", "group:everyone deny delete", library]);
      expect(install("0.1.0", mac("0.1.0"), { mac: true }).status).toBe(0);
      spawnSync("chmod", [
        "+a",
        "group:everyone allow add_file,add_subdirectory,delete_child",
        library,
      ]);
      const r = install("0.2.0", mac("0.2.0"), { mac: true });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/access list lets others change .*Library\. .*chmod -N/);
      expect(readlinkSync(join(macData(), "current"))).toBe("versions/0.1.0");
      spawnSync("chmod", ["-N", library]);
    });

    describe("with a login agent installed", () => {
      const label = "local.pompom.0123456789ab";
      const agents = () => join(home, "Library/LaunchAgents");

      /** An agent's plist as `pompom start` writes it, and stand-ins for launchctl and lsof. */
      function setUp(listening: boolean | "error", launchd: "ok" | "unreachable" = "ok") {
        expect(install("0.1.0", mac("0.1.0"), { mac: true }).status).toBe(0);
        mkdirSync(agents(), { recursive: true });
        writeFileSync(
          join(agents(), `${label}.plist`),
          `<plist><dict><key>Label</key><string>${label}</string><key>Sockets</key><dict><key>Listener4</key>
    <dict>
      <key>SockServiceName</key>
      <string>4799</string>
    </dict></dict></dict></plist>\n`,
        );
        writeFileSync(join(agents(), "com.example.other.plist"), "<plist/>\n");
        const fake = join(dir, "fake-launchctl");
        mkdirSync(fake, { recursive: true });
        writeFileSync(
          join(fake, "launchctl"),
          `#!/bin/sh
printf '%s\\n' "$*" >> '${dir}/launchctl.log'
case $1 in
  bootout) touch '${dir}/booted-out' ;;
  print)
    ${launchd === "unreachable" ? "echo 'Bad request.'; echo 'Domain does not support specified action'; exit 113" : ""}
    [ ! -e '${dir}/booted-out' ] && exit 0
    echo 'Bad request.'; echo "Could not find service "x" in domain for user gui: 501"; exit 113 ;;
esac
`,
          { mode: 0o755 },
        );
        writeFileSync(
          join(fake, "lsof"),
          `#!/bin/sh\nprintf '%s\\n' "$*" >> '${dir}/lsof.log'\n${listening === "error" ? "case \" $* \" in *' +w '*) echo 'lsof: WARNING: cannot stat file system' >&2 ;; esac; exit 1" : listening ? "echo 4242" : "exit 1"}\n`,
          { mode: 0o755 },
        );
        return { PATH: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin`, POMPOM_INSTALL_TEST_ANSWER: "no" };
      }

      it("stops the agent with bootout, checks it went and the port is free, then removes", () => {
        const env = setUp(false);
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        const calls = readFileSync(join(dir, "launchctl.log"), "utf8");
        expect(calls).toMatch(new RegExp(`^bootout gui/\\d+/${label.replace(/\./g, "\\.")}$`, "m"));
        expect(readFileSync(join(dir, "lsof.log"), "utf8")).toMatch(/-iTCP:4799/);
        expect(existsSync(join(agents(), `${label}.plist`))).toBe(false);
        expect(existsSync(join(agents(), "com.example.other.plist"))).toBe(true);
        expect(existsSync(join(macData(), "current"))).toBe(false);
        expect(existsSync(join(home, ".local/bin/pompom"))).toBe(false);
        expect(r.stdout).toMatch(/Keychain/);
      });

      /**
       * A vault's cache holding the window copy's hashes, a socket file for its server, and curl
       * standing in for the server: asked to quit the copy it answers, refuses, or hangs for as long
       * as curl is let wait; asked whether Pompom runs, it finds the socket refused, as after the bootout.
       */
      function windowCopyAt(
        env: Record<string, string>,
        server: "answers" | "none" | "refuses" | "hangs",
      ) {
        const quit = {
          answers: `printf '{"copy":"quit"}'; exit 0`,
          // A server with no copy, such as another vault's: it answers at once, and says so.
          none: `printf '{"copy":"none"}'; exit 0`,
          refuses: "exit 22",
          // Waits out the --max-time it was given, as a server that never answers would.
          hangs: `m=; p=; for a in "$@"; do [ "$p" = --max-time ] && m=$a; p=$a; done; printf 'max-time %s\\n' "$m" >> '${dir}/launchctl.log'; sleep "$m"; exit 28`,
        }[server];
        const data = macData();
        mkdirSync(join(data, "vaults", "0123456789abcdef"), { recursive: true });
        const hashes = join(data, "vaults", "0123456789abcdef", "window-attach.json");
        writeFileSync(hashes, "{}");
        mkdirSync(join(data, "run"), { recursive: true });
        // Bound by its short name from its folder: a socket's whole path may not be this long.
        const bound = spawnSync(
          "/usr/bin/python3",
          ["-c", "import socket; socket.socket(socket.AF_UNIX).bind('0123abcd.sock')"],
          { cwd: join(data, "run") },
        );
        expect(bound.status, bound.stderr?.toString()).toBe(0);
        writeFileSync(
          join(dir, "fake-launchctl", "curl"),
          `#!/bin/sh
case "$*" in
  *window/quit*) printf 'window quit %s\\n' "$*" >> '${dir}/launchctl.log'; ${quit} ;;
  *) exit 7 ;;
esac
`,
          { mode: 0o755 },
        );
        return { ...env, hashes };
      }

      it("asks each server to quit the Dock app's window copy before the bootout, and removes its hashes (2.7)", () => {
        const { hashes, ...env } = windowCopyAt(setUp(false), "answers");
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        const calls = readFileSync(join(dir, "launchctl.log"), "utf8");
        expect(calls).toMatch(/^window quit .*--unix-socket .*0123abcd\.sock .*-X POST/m);
        expect(calls.indexOf("window quit")).toBeLessThan(calls.indexOf("bootout"));
        expect(existsSync(hashes)).toBe(false);
        // A server answered, so macOS's own Quit is never sent.
        expect(existsSync(join(dir, "osascript.log"))).toBe(false);
      });

      it("never removes a window-attach.json through a linked cache folder, or one not named as a cache (Codex, 2.7)", () => {
        const { hashes, ...env } = windowCopyAt(setUp(false), "answers");
        const data = macData();
        const elsewhere = join(dir, "elsewhere");
        mkdirSync(elsewhere);
        writeFileSync(join(elsewhere, "window-attach.json"), "{}");
        symlinkSync(elsewhere, join(data, "vaults", "fedcba9876543210"));
        mkdirSync(join(data, "vaults", "notacache"));
        writeFileSync(join(data, "vaults", "notacache", "window-attach.json"), "{}");
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(hashes)).toBe(false);
        expect(existsSync(join(elsewhere, "window-attach.json"))).toBe(true);
        expect(existsSync(join(data, "vaults", "notacache", "window-attach.json"))).toBe(true);
      });

      it("with no server answering, sends the copy macOS's own Quit by its bundle id, only if it runs (2.7)", () => {
        const { hashes, ...env } = windowCopyAt(setUp(false), "refuses");
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        const quit = readFileSync(join(dir, "osascript.log"), "utf8");
        expect(quit).toContain('if application id "local.pompom.app" is running then');
        expect(quit).toContain('tell application id "local.pompom.app" to quit');
        // Within the same 10 seconds as the servers were asked in, never a fresh 10 (Codex).
        expect(quit).not.toMatch(/with timeout of (1\d|[2-9]\d) seconds/);
        expect(existsSync(hashes)).toBe(false);
      });

      it("a server with no copy (another vault's) is no answer: macOS's own Quit is still sent (Codex, Fable, 2.8)", () => {
        const { hashes, ...env } = windowCopyAt(setUp(false), "none");
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        expect(readFileSync(join(dir, "launchctl.log"), "utf8")).toMatch(/^window quit /m);
        const quit = readFileSync(join(dir, "osascript.log"), "utf8");
        expect(quit).toContain('tell application id "local.pompom.app" to quit');
        expect(existsSync(hashes)).toBe(false);
      });

      it("with a server that hangs, still sends macOS's own Quit within the same 10 seconds (Codex; 17 November 2026)", () => {
        const { hashes, ...env } = windowCopyAt(setUp(false), "hangs");
        const started = Date.now();
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        // The servers are let wait 6 seconds at most, never the whole 10.
        const waits = [
          ...readFileSync(join(dir, "launchctl.log"), "utf8").matchAll(/^max-time (\d+)$/gm),
        ];
        expect(waits.length).toBe(1);
        expect(Number(waits[0]?.[1])).toBeLessThanOrEqual(6);
        // So the Quit is still sent, with some of the 10 seconds left for it.
        const quit = readFileSync(join(dir, "osascript.log"), "utf8");
        expect(quit).toContain('tell application id "local.pompom.app" to quit');
        const timeout = Number(/with timeout of (\d+) seconds/.exec(quit)?.[1]);
        expect(timeout).toBeGreaterThanOrEqual(1);
        expect(timeout).toBeLessThanOrEqual(4);
        expect(existsSync(hashes)).toBe(false);
        // The servers' 6 seconds and the Quit's stand-in: well inside a minute, never a hang.
        expect(Date.now() - started).toBeLessThan(60_000);
      });

      it("with launchd out of reach, never quits the copy or removes its hashes before removing nothing (Fable, 2.8)", () => {
        const { hashes, ...env } = windowCopyAt(setUp(false, "unreachable"), "answers");
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/could not ask launchd.*Nothing was removed/);
        expect(readFileSync(join(dir, "launchctl.log"), "utf8")).not.toMatch(/^window quit /m);
        expect(existsSync(join(dir, "osascript.log"))).toBe(false);
        expect(existsSync(hashes)).toBe(true);
      });

      it("removes the Dock window state, its kept Quit and its staging folder from the machine folder, leaving other files alone (6.5)", () => {
        const env = setUp(false);
        const data = macData();
        writeFileSync(join(data, "window-state.json"), '{"version":1,"slots":{}}');
        writeFileSync(join(data, "my-window-state.json"), "keep");
        // The user's kept Quit (6.1) and the staging folder with a file left in it (4.2, 6.5).
        writeFileSync(join(data, "window-quit.json"), '{"v":1,"login":null,"at":1}');
        mkdirSync(join(data, "window-staging", "ask-1"), { recursive: true });
        writeFileSync(join(data, "window-staging", "ask-1", "List.txt"), "a list");
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(join(data, "window-state.json"))).toBe(false);
        expect(existsSync(join(data, "window-quit.json"))).toBe(false);
        expect(existsSync(join(data, "window-staging"))).toBe(false);
        expect(readFileSync(join(data, "my-window-state.json"), "utf8")).toBe("keep");
      });

      describe("the Applications entry at uninstall", () => {
        let aliasRoot: string;
        let aliasHelper: string;
        beforeAll(() => {
          if (!existsSync("/usr/bin/swiftc")) return;
          aliasRoot = mkdtempSync(join(tmpdir(), "pompom-uninstall-alias-"));
          aliasHelper = join(aliasRoot, "pompom-alias");
          const source = join(aliasRoot, "alias.swift");
          writeFileSync(source, ALIAS_SOURCE);
          execFileSync("/usr/bin/swiftc", ["-o", aliasHelper, source], { timeout: 120_000 });
        }, 150_000);
        afterAll(() => {
          if (aliasRoot) rmSync(aliasRoot, { recursive: true, force: true });
        });

        function entrySetup() {
          const env = setUp(false);
          // Every system write is stood in for, including the registry's absolute program.
          for (const name of ["tccutil", "security"])
            writeFileSync(join(dir, "fake-launchctl", name), "#!/bin/sh\nexit 0\n", {
              mode: 0o755,
            });
          mkdirSync(join(home, "Applications"));
          return {
            env,
            entry: join(home, "Applications", "Pompom.app"),
            app: join(macData(), "Pompom.app"),
          };
        }

        it.each(["current", "relative", "stale", "missing parent"])(
          "removes our %s link when no alias helper could be built",
          (kind) => {
            const { env, entry, app } = entrySetup();
            mkdirSync(app);
            const target =
              kind === "relative"
                ? "../Library/Application Support/Pompom/Pompom.app"
                : kind === "stale"
                  ? join(macData(), "old.app")
                  : kind === "missing parent"
                    ? join(macData(), "old", "Pompom.app")
                    : app;
            symlinkSync(target, entry);
            const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
            expect(r.status, r.stderr).toBe(0);
            expect(() => lstatSync(entry)).toThrow();
            expect(r.stdout).toContain("Removed ~/Applications/Pompom.app.");
          },
        );

        it.each(["file", "folder", "link", "dangling", "sibling", "escaped", "live in machine"])(
          "keeps a foreign %s",
          (kind) => {
            const { env, entry } = entrySetup();
            const other = join(home, "other.app");
            mkdirSync(other);
            if (kind === "file") writeFileSync(entry, "not Pompom");
            else if (kind === "folder") mkdirSync(entry);
            else if (kind === "escaped") {
              symlinkSync(other, join(macData(), "escape"));
              symlinkSync(join(macData(), "escape", "missing.app"), entry);
            } else if (kind === "live in machine") {
              mkdirSync(join(macData(), "other.app"));
              symlinkSync(join(macData(), "other.app"), entry);
            } else
              symlinkSync(
                kind === "dangling"
                  ? `${other}-gone`
                  : kind === "sibling"
                    ? `${macData()}-other/missing.app`
                    : other,
                entry,
              );
            const before = lstatSync(entry).ino;
            const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
            expect(r.status, r.stderr).toBe(0);
            expect(lstatSync(entry).ino).toBe(before);
            expect(r.stdout).toContain("Left ~/Applications/Pompom.app as it is");
          },
        );

        it
          .skipIf(!existsSync("/usr/bin/swiftc"))
          .each(["current", "stale", "foreign", "dangling foreign"])(
          "judges a real %s Finder alias before removing the built app",
          (kind) => {
            const { env, entry, app } = entrySetup();
            mkdirSync(app);
            mkdirSync(join(macData(), "bin"), { recursive: true });
            cpSync(aliasHelper, join(macData(), "bin", "pompom-alias"));
            const target =
              kind === "current"
                ? app
                : kind === "stale"
                  ? join(macData(), "old.app")
                  : join(home, "other.app");
            if (kind !== "current") mkdirSync(target);
            execFileSync(aliasHelper, ["make", target, entry]);
            if (kind === "stale" || kind === "dangling foreign")
              rmSync(target, { recursive: true });
            const before = readFileSync(entry);
            const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
            expect(r.status, r.stderr).toBe(0);
            if (kind === "foreign" || kind === "dangling foreign")
              expect(readFileSync(entry)).toEqual(before);
            else expect(() => lstatSync(entry)).toThrow();
            expect(existsSync(join(macData(), "bin", "pompom-alias"))).toBe(false);
          },
        );
      });

      it("removes the Pompom app: the default app put back, permissions reset, keychain and password gone", () => {
        const env = setUp(false);
        const fake = join(dir, "fake-launchctl");
        // Stand-ins, so no test ever resets this Mac's own permissions or touches its Keychain.
        for (const name of ["tccutil", "security"])
          writeFileSync(
            join(fake, name),
            `#!/bin/sh\nprintf '%s %s\\n' ${name} "$*" >> '${dir}/mac.log'\n`,
            { mode: 0o755 },
          );
        const data = macData();
        const app = join(data, "Pompom.app");
        mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
        // Open's own restore, since the CLI stand-in in this bundle cannot.
        writeFileSync(
          join(app, "Contents", "MacOS", "Pompom"),
          `#!/bin/sh\nprintf 'open %s\\n' "$*" >> '${dir}/mac.log'\n`,
          { mode: 0o755 },
        );
        // The CLI is asked first; here it fails, as with Node already gone, so Open does it.
        writeFileSync(
          join(data, "current", "bin", "pompom"),
          `#!/bin/sh\nprintf 'cli %s\\n' "$*" >> '${dir}/mac.log'\nexit 1\n`,
          { mode: 0o700 },
        );
        writeFileSync(join(data, "default-app.json"), '{"v":1,"types":{}}');
        writeFileSync(join(data, "app.json"), "{}");
        mkdirSync(join(data, "signing", "home"), { recursive: true });
        mkdirSync(join(data, "bin"), { recursive: true });
        symlinkSync(join(app, "x"), join(data, "bin", "pompom-launcher"));
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        const log = readFileSync(join(dir, "mac.log"), "utf8");
        expect(log).toMatch(/^cli default-app restore$/m);
        expect(log).toMatch(/^open --restore-default --from-record$/m);
        for (const id of ["app", "service", "notifier"])
          expect(log).toContain(`tccutil reset All local.pompom.${id}`);
        expect(log).not.toContain("local.pompom.peer");
        // The password named from this folder's real path, as Pompom names it.
        const account = `signing-keychain-${createHash("sha256")
          .update(join(realpathSync(data), "signing"))
          .digest("hex")
          .slice(0, 12)}`;
        expect(log).toContain(`security delete-generic-password -s Pompom -a ${account}`);
        // The default app before the permissions, the permissions while the app is there.
        expect(log.indexOf("open --restore-default")).toBeLessThan(log.indexOf("tccutil"));
        for (const gone of ["Pompom.app", "app.json", "signing", "bin/pompom-launcher"])
          expect(existsSync(join(data, gone)), gone).toBe(false);
        expect(r.stdout).toMatch(/Removed the Pompom app/);
      });

      it("removes the signing keychain with no app, and an older notifier's real folder, to the end", () => {
        const env = setUp(false);
        const fake = join(dir, "fake-launchctl");
        for (const name of ["tccutil", "security"])
          writeFileSync(
            join(fake, name),
            `#!/bin/sh\nprintf '%s %s\\n' ${name} "$*" >> '${dir}/mac.log'\n`,
            { mode: 0o755 },
          );
        const data = macData();
        mkdirSync(join(data, "signing", "home"), { recursive: true });
        mkdirSync(join(data, "Notifier", "Pompom.app", "Contents"), { recursive: true });
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(join(data, "signing"))).toBe(false);
        expect(existsSync(join(data, "Notifier", "Pompom.app"))).toBe(false);
        const log = readFileSync(join(dir, "mac.log"), "utf8");
        expect(log).toMatch(
          /^security delete-generic-password -s Pompom -a signing-keychain-[0-9a-f]{12}$/m,
        );
        // No app, so no permissions to reset.
        expect(log).not.toContain("tccutil");
      });

      it("never removes through a linked folder, and says what the CLI put back type by type", () => {
        const env = setUp(false);
        const fake = join(dir, "fake-launchctl");
        for (const name of ["tccutil", "security"])
          writeFileSync(join(fake, name), "#!/bin/sh\n", { mode: 0o755 });
        const data = macData();
        // Notifier is a link to a folder of the user's own, holding an app of the same name.
        const own = join(dir, "Applications");
        mkdirSync(join(own, "Pompom.app", "Contents"), { recursive: true });
        symlinkSync(own, join(data, "Notifier"));
        writeFileSync(join(data, "default-app.json"), '{"v":1,"types":{}}');
        writeFileSync(
          join(data, "current", "bin", "pompom"),
          `#!/bin/sh\nprintf 'cli %s\\n' "$*" >> '${dir}/mac.log'\necho 'net.daringfireball.markdown: Typora is not installed any more.'\n`,
          { mode: 0o700 },
        );
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status, r.stderr).toBe(0);
        expect(existsSync(join(own, "Pompom.app", "Contents"))).toBe(true);
        expect(r.stdout).toMatch(/Typora is not installed any more/);
        expect(r.stdout).not.toMatch(/Put back the app/);
      });

      it("removes nothing when launchd cannot be asked, or lsof fails, rather than taking either as stopped", () => {
        for (const [l, d, words] of [
          [false, "unreachable", /could not ask launchd/],
          ["error", "ok", /could not check that Pompom's port 4799 is free/],
        ] as const) {
          rmSync(join(dir, "booted-out"), { force: true });
          const env = setUp(l, d);
          const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
          expect(r.status, String(d)).toBe(1);
          expect(r.stderr).toMatch(words);
          expect(existsSync(join(agents(), `${label}.plist`))).toBe(true);
          expect(readlinkSync(join(macData(), "current"))).toBe("versions/0.1.0");
        }
      });

      it("removes nothing while something still listens on Pompom's port", () => {
        const env = setUp(true);
        const r = install("0.1.0", mac("0.1.0"), { mac: true, args: ["--uninstall"], env });
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/still listens on Pompom's port 4799/);
        expect(existsSync(join(agents(), `${label}.plist`))).toBe(true);
        expect(readlinkSync(join(macData(), "current"))).toBe("versions/0.1.0");
      });
    });
  },
);

/** A bundle whose VERSION says another version than its name. */
function retitled(): Buffer {
  const top = `pompom-0.1.0-linux-${ARCH}`;
  return tar([
    { name: `${top}/`, type: "dir" },
    { name: `${top}/VERSION`, body: "0.0.9\n" },
    { name: `${top}/bin/pompom`, body: "#!/bin/sh\nexit 0\n", mode: 0o755 },
  ]);
}

// These Mac or Linux shell scripts never run on Windows.
describe.skipIf(process.platform === "win32")("the release's copy of the script", () => {
  const sums = { x64: "a".repeat(64), arm64: "b".repeat(64) };

  it("is stamped the same from a CRLF checkout (Gemini, 12 December 2026)", () => {
    const s = { version: "0.1.0", repo: "withpompom/pompom", sums };
    expect(stampInstallScript(TEMPLATE.replaceAll("\n", "\r\n"), s)).toBe(
      stampInstallScript(TEMPLATE, s),
    );
  });

  it("has the test-only part taken out and every placeholder filled", () => {
    const text = stampInstallScript(TEMPLATE, {
      version: "0.1.0",
      repo: "withpompom/pompom",
      sums,
    });
    expect(text).not.toMatch(/POMPOM_INSTALL_TEST_SOURCE|test only|@POMPOM_/);
    expect(text).toMatch(/^VERSION='0\.1\.0'$/m);
    expect(text).toMatch(/^SHA256_LINUX_ARM64='b{64}'$/m);
    // The source is always GitHub's.
    expect(text).toMatch(/^TEST_SOURCE='' TEST_ANSWER='' TEST_WIDTH=''$/m);
    expect(text.match(/TEST_SOURCE=/g)).toHaveLength(1);
  });

  it("ignores the test variable once stamped for a release, and fetches from GitHub over HTTPS", () => {
    const archive = bundle("0.1.0");
    writeFileSync(join(source, `pompom-0.1.0-linux-${ARCH}.tar.gz`), archive);
    // Stand-ins for curl (which notes what it was asked for, and fails) and uname (Linux).
    const fake = join(dir, "fake");
    mkdirSync(fake);
    writeFileSync(
      join(fake, "curl"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/curl-asked'\nexit 22\n`,
      {
        mode: 0o755,
      },
    );
    writeFileSync(
      join(fake, "uname"),
      `#!/bin/sh\ncase $1 in -s) echo Linux ;; *) echo ${ARCH === "arm64" ? "aarch64" : "x86_64"} ;; esac\n`,
      { mode: 0o755 },
    );
    const script = join(dir, "release.sh");
    writeFileSync(
      script,
      stampInstallScript(TEMPLATE, {
        version: "0.1.0",
        repo: "withpompom/pompom",
        sums: { x64: sha(archive), arm64: sha(archive) },
      }),
    );
    const r = spawnSync("sh", [script, "--no-init"], {
      encoding: "utf8",
      env: {
        HOME: home,
        PATH: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin`,
        POMPOM_INSTALL_TEST_SOURCE: source,
        TEST_SOURCE: source,
      },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(
      /could not fetch https:\/\/github\.com\/withpompom\/pompom\/releases\/download\/v0\.1\.0\//,
    );
    const asked = readFileSync(join(dir, "curl-asked"), "utf8").split("\n");
    expect(asked).toContain("=https");
    expect(asked.at(-2)).toBe(
      `https://github.com/withpompom/pompom/releases/download/v0.1.0/pompom-0.1.0-linux-${ARCH}.tar.gz`,
    );
    expect(existsSync(join(data(), "current"))).toBe(false);
  });

  it("stamped with the friends' link, fetches the archive from beside it over HTTPS, and refuses any other address", () => {
    const fake = join(dir, "fake");
    mkdirSync(fake);
    writeFileSync(
      join(fake, "curl"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/curl-asked'\nexit 22\n`,
      {
        mode: 0o755,
      },
    );
    writeFileSync(
      join(fake, "uname"),
      `#!/bin/sh\ncase $1 in -s) echo Linux ;; *) echo ${ARCH === "arm64" ? "aarch64" : "x86_64"} ;; esac\n`,
      { mode: 0o755 },
    );
    const script = join(dir, "friends.sh");
    const link = "https://withpompom.com/preview/0123abcd";
    writeFileSync(
      script,
      stampInstallScript(TEMPLATE, {
        version: "0.1.0",
        repo: "withpompom/pompom",
        sums,
        source: link,
      }),
    );
    const r = spawnSync("sh", [script, "--no-init"], {
      encoding: "utf8",
      env: { HOME: home, PATH: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin` },
    });
    expect(r.status).toBe(1);
    const asked = readFileSync(join(dir, "curl-asked"), "utf8").split("\n");
    expect(asked).toContain("=https");
    expect(asked.at(-2)).toBe(`${link}/pompom-0.1.0-linux-${ARCH}.tar.gz`);
    for (const bad of [
      "http://withpompom.com/x",
      "https://withpompom.com/x/",
      "https://a/b?c",
      "https://a/b'c",
    ])
      expect(() =>
        stampInstallScript(TEMPLATE, { version: "0.1.0", repo: "a/b", sums, source: bad }),
      ).toThrow(/Not an https/);
    expect(stampInstallScript(TEMPLATE, { version: "0.1.0", repo: "a/b", sums })).toMatch(
      /^SOURCE=''$/m,
    );
  });

  it("names no plain http:// address, and a template that does is refused", () => {
    const text = stampInstallScript(TEMPLATE, {
      version: "0.1.0",
      repo: "withpompom/pompom",
      sums,
    });
    expect(text).not.toMatch(/http:\/\//);
    const plain = TEMPLATE.replace("url=https://github.com/$REPO", "url=http://github.com/$REPO");
    expect(() =>
      stampInstallScript(plain, { version: "0.1.0", repo: "withpompom/pompom", sums }),
    ).toThrow(/plain http/);
  });

  it("is fetched over HTTPS alone in every install line written down", () => {
    const root = join(import.meta.dirname, "..");
    const releasePlan = "docs/release-plan.md";
    const places = [
      "release/install.sh",
      "README.md",
      ...[releasePlan, "docs/friends-preview.md", "docs/linux-build.md"].filter((file) =>
        existsSync(join(root, file)),
      ),
    ];
    let lines = 0;
    for (const place of places)
      for (const line of readFileSync(join(root, place), "utf8").split("\n")) {
        for (const m of line.matchAll(/curl [^`|]*install\.sh/g)) {
          lines++;
          expect(m[0], `${place}: ${m[0]}`).toMatch(
            /^curl --proto '=https' --tlsv1\.2 -fsSL https:\/\/\S+\/install\.sh$/,
          );
        }
      }
    // The installer and README contain five lines. The release plan adds two.
    expect(lines).toBeGreaterThanOrEqual(places.includes(releasePlan) ? 7 : 5);
  });

  it("is refused without both archives, with a bad checksum, or from a template left unfilled", () => {
    expect(() =>
      stampInstallScript(TEMPLATE, { version: "0.1.0", repo: "a/b", sums: { x64: sums.x64 } }),
    ).toThrow(/both/);
    expect(() =>
      stampInstallScript(TEMPLATE, { version: "0.1.0", repo: "a/b", sums: { ...sums, x64: "zz" } }),
    ).toThrow(/Not a SHA-256/);
    const t = join(dir, "template.sh");
    writeFileSync(t, TEMPLATE);
    const r = spawnSync("sh", [t, "--no-init"], {
      encoding: "utf8",
      env: { HOME: home, PATH: "/usr/bin:/bin", POMPOM_INSTALL_TEST_SOURCE: source },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/template/);
  });
});

// Search by meaning's file (docs/search-by-meaning-plan.md, section 4, step 8): asked once on a
// first install, Return is yes, the answer kept by the command; never on an update, and never with
// nobody to ask.
describe.skipIf(process.platform === "win32")(
  "the install script asks about search by meaning's file",
  () => {
    /** A pompom that answers `meaning offer` as told and writes down every call it gets. */
    const asking = (version: string) =>
      bundle(version, [
        {
          name: `pompom-${version}-linux-${ARCH}/bin/pompom`,
          body: `#!/bin/sh\nprintf '%s\\n' "$*" >> "$POMPOM_TEST_CALLS"\ncase "$*" in\n  "meaning offer --json") [ -n "$POMPOM_TEST_HANG" ] && exec sleep 30; if [ -n "$POMPOM_TEST_LINGER" ]; then sleep 30 & fi; printf '{"ask":%s,"offer":true,"question":"Search by meaning: let Pompom understand what your notes mean, not just their words, in any language. One-time download of a 585 MB model file; it runs on this computer. Download it? (suggested)"}\\n' "\${POMPOM_TEST_ASK:-true}"; [ -z "$POMPOM_TEST_FAIL" ] || exit 3 ;;\nesac\nexit 0\n`,
          mode: 0o755,
        },
      ]);
    const said = () => {
      const f = join(dir, "calls");
      return existsSync(f)
        ? readFileSync(f, "utf8")
            .split("\n")
            .filter((l) => l.startsWith("meaning"))
        : [];
    };
    const env = (more: Record<string, string> = {}) => ({
      POMPOM_TEST_CALLS: join(dir, "calls"),
      ...more,
    });

    it("a first install asks, in the command's words, and keeps the yes", () => {
      const r = install("0.1.0", asking("0.1.0"), {
        env: env({ POMPOM_INSTALL_TEST_ANSWER: "yes" }),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(
        "Search by meaning: let Pompom understand what your notes mean, not just their words, in any language. One-time download of a 585 MB model file; it runs on this computer. Download it? (suggested) [Y/n] yes",
      );
      expect(said()).toEqual(["meaning offer --json", "meaning offer --answer yes"]);
      expect(r.stdout).toContain(
        "The download starts when Pompom first opens. Settings, under Search by meaning, shows how far it is.",
      );
    });

    it("breaks its lines between words to fit the window, and keeps a line to copy whole", () => {
      const r = install("0.1.0", asking("0.1.0"), {
        env: env({ POMPOM_INSTALL_TEST_ANSWER: "yes", POMPOM_INSTALL_TEST_WIDTH: "40" }),
      });
      expect(r.status, r.stderr).toBe(0);
      const lines = r.stdout.split("\n");
      const from = lines.findIndex((l) => l.startsWith("Search by meaning:"));
      const to = lines.findIndex((l) => l.endsWith("[Y/n] yes"));
      const question = lines.slice(from, to + 1);
      expect(question.length).toBeGreaterThan(4);
      expect(question.every((l) => l.length <= 40)).toBe(true);
      expect(question.join(" ")).toContain("One-time download of a 585 MB model file; it runs on");
      // A line to copy is never broken, however long.
      const from2 = TEMPLATE.indexOf("wrapped() {");
      const fn = TEMPLATE.slice(from2, TEMPLATE.indexOf("\n}\n", from2) + 3);
      for (const copy of [
        "  sudo add-apt-repository ppa:git-core/ppa and more",
        "To install it, run: sudo dnf install git",
        'run pompom serve "/Users/me/My notes" in a window',
        "run pompom serve --port 0 in a window of its own",
        "Kept /Users/me/Library/Application Support/Pompom/x",
      ])
        expect(
          execFileSync("/bin/sh", ["-c", `WIDTH=30\n${fn}\nwrapped "$1"`, "sh", copy], {
            encoding: "utf8",
          }),
        ).toBe(`${copy}\n`);
    });

    it("a no is kept too, so the bar waits a week", () => {
      const r = install("0.1.0", asking("0.1.0"), {
        env: env({ POMPOM_INSTALL_TEST_ANSWER: "no" }),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(said()).toEqual(["meaning offer --json", "meaning offer --answer no"]);
      expect(r.stdout).not.toContain("The download starts");
    });

    it("not asked when the command says it was answered, on an update, or with nobody to ask", () => {
      const answered = install("0.1.0", asking("0.1.0"), {
        env: env({ POMPOM_INSTALL_TEST_ANSWER: "yes", POMPOM_TEST_ASK: "false" }),
      });
      expect(answered.status, answered.stderr).toBe(0);
      expect(answered.stdout).not.toContain("search find notes");
      expect(said()).toEqual(["meaning offer --json"]);
      const update = install("0.2.0", asking("0.2.0"), {
        env: env({ POMPOM_INSTALL_TEST_ANSWER: "yes" }),
      });
      expect(update.status, update.stderr).toBe(0);
      expect(said()).toEqual(["meaning offer --json"]);
    });

    /** The terminal, stood in for by a file holding what is typed. */
    const typed = (text: string) => {
      const f = join(dir, "typed");
      writeFileSync(f, text);
      return f;
    };

    it("Return alone, typed at the terminal, is yes; n is no (Codex finding 10)", () => {
      const yes = install("0.1.0", asking("0.1.0"), {
        env: env({ POMPOM_INSTALL_TEST_TTY: typed("\n") }),
      });
      expect(yes.status, yes.stderr).toBe(0);
      expect(yes.stdout).toContain(
        "One-time download of a 585 MB model file; it runs on this computer. Download it? (suggested) [Y/n]",
      );
      expect(said()).toEqual(["meaning offer --json", "meaning offer --answer yes"]);
    });

    it("n typed at the terminal is kept as a no", () => {
      const r = install("0.1.0", asking("0.1.0"), {
        env: env({ POMPOM_INSTALL_TEST_TTY: typed("n\n") }),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(said()).toEqual(["meaning offer --json", "meaning offer --answer no"]);
    });

    it("a terminal that closes before an answer (Ctrl-D) keeps nothing, never a no (Codex finding 4)", () => {
      const r = install("0.1.0", asking("0.1.0"), {
        env: env({ POMPOM_INSTALL_TEST_TTY: typed("") }),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(said()).toEqual(["meaning offer --json"]);
    });

    it("a pompom that never answers the offer does not hold the install up (Codex finding 6)", () => {
      const started = Date.now();
      const r = install("0.1.0", asking("0.1.0"), {
        env: env({
          POMPOM_INSTALL_TEST_ANSWER: "yes",
          POMPOM_TEST_HANG: "1",
          POMPOM_INSTALL_TEST_MEANING_DEADLINE: "1",
        }),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(r.stdout).not.toContain("search find notes");
      expect(said()).toEqual(["meaning offer --json"]);
    });

    it("a pompom that answers and then fails is no answer (Codex recheck)", () => {
      const r = install("0.1.0", asking("0.1.0"), {
        env: env({ POMPOM_INSTALL_TEST_ANSWER: "yes", POMPOM_TEST_FAIL: "1" }),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain("search find notes");
      expect(said()).toEqual(["meaning offer --json"]);
    });

    it("something the pompom leaves running never keeps the install waiting (Codex recheck)", () => {
      const started = Date.now();
      const r = install("0.1.0", asking("0.1.0"), {
        env: env({ POMPOM_INSTALL_TEST_ANSWER: "yes", POMPOM_TEST_LINGER: "1" }),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(said()).toEqual(["meaning offer --json", "meaning offer --answer yes"]);
    });

    it("with nobody at the terminal, a first install asks nothing and keeps nothing", () => {
      const r = install("0.1.0", asking("0.1.0"), { env: env() });
      expect(r.status, r.stderr).toBe(0);
      expect(said()).toEqual([]);
    });
  },
);

describe.skipIf(process.platform === "win32")(
  "the build attestation of a release's archive",
  () => {
    // The check's own lines, run by sh with a stand-in gh first on PATH.
    const check = TEMPLATE.slice(
      TEMPLATE.indexOf('if [ -n "$FROM" ]; then\n  say "Checked that the copy'),
      TEMPLATE.indexOf("# 4. Every entry a plain file or folder"),
    );
    const run = (token: number, verify: number, status = 1) => {
      const work = mkdtempSync(join(tmpdir(), "pompom-attest-"));
      try {
        // `auth status` fails, as it does for an expired second account or another host.
        writeFileSync(
          join(work, "gh"),
          `#!/bin/sh\ncase "$1 $2" in\n"auth token") [ "$3 $4" = "--hostname github.com" ] && exit ${token} ;;\n"auth status") [ "$3 $4" = "--hostname github.com" ] && exit ${status} ;;\n"attestation verify") echo "verify on $GH_HOST" >> "${work}/asked"; exit ${verify} ;;\nesac\nexit 1\n`,
        );
        chmodSync(join(work, "gh"), 0o755);
        const r = spawnSync(
          "/bin/sh",
          [
            "-euc",
            `say() { echo "$1"; }\nfail() { echo "STOP: $1"; exit 1; }\nFROM='' TEST_SOURCE='' SOURCE='' REPO=withpompom/pompom WORK=/w ARCHIVE=a\n${check}\necho went on`,
          ],
          { encoding: "utf8", env: { PATH: `${work}:/usr/bin:/bin`, GH_HOST: "git.example" } },
        );
        const asked = existsSync(join(work, "asked"))
          ? readFileSync(join(work, "asked"), "utf8")
          : "";
        return `${r.stdout}${r.stderr}${asked}`;
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    };

    it("is checked whenever gh is signed in to github.com, though another account's sign-in has expired (Codex, 12 December 2026)", () => {
      expect(check.length).toBeGreaterThan(400);
      expect(run(0, 0)).toBe(
        "Checked its SHA-256 and GitHub's build attestation.\nwent on\nverify on github.com\n",
      );
    });

    it("stops the install when it cannot be confirmed, and goes without only when gh has no sign-in there", () => {
      const refused = run(0, 1);
      expect(refused).toContain("STOP: gh could not confirm GitHub's build attestation");
      expect(refused).not.toContain("went on");
      const out = run(1, 0);
      expect(out).toContain("not signed in to github.com");
      expect(out).toContain("went on");
      expect(out).not.toContain("verify on");
    });

    it("stops when gh is signed in but too old to say its token, never going on with the checksum alone (Codex, 12 December 2026)", () => {
      const old = run(1, 0, 0);
      expect(old).toContain("STOP: this gh is too old");
      expect(old).not.toContain("went on");
    });
  },
);
