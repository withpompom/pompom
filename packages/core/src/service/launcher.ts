// The port held for this user (release plan, "Another person on the same computer", D18). The
// launch agent asks launchd to hold 127.0.0.1 and ::1 at Pompom's port for as long as the agent is
// installed, so no other account can take them while Pompom starts, restarts or is stopped. Node
// cannot take sockets from launchd itself (that is `launch_activate_socket`, a C call), so the agent
// runs this small launcher first: it takes the two sockets, leaves them open across `exec`, names
// them in the environment, and becomes the Pompom server in the same process.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import { KEEPER_TRIAL } from "../update/trial.ts";

/** The names of launchd's sockets in the agent's property list, and the variables that carry them. */
export const SOCKETS = [
  { name: "Four", host: "127.0.0.1", family: "IPv4", variable: "POMPOM_LISTEN_FD_4" },
  { name: "Six", host: "::1", family: "IPv6", variable: "POMPOM_LISTEN_FD_6" },
] as const;

export const LAUNCHER_SOURCE = `// Pompom's launcher: takes the sockets launchd holds for Pompom, then becomes Pompom.
#include <errno.h>
#include <fcntl.h>
#include <launch.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static void take(const char *name, const char *variable) {
  int *fds = NULL;
  size_t n = 0;
  int err = launch_activate_socket(name, &fds, &n);
  if (err != 0 || n == 0) {
    // Not started by launchd, or no such socket: Pompom then listens by itself.
    if (err != 0 && err != ESRCH && err != ENOENT)
      fprintf(stderr, "Pompom's launcher: launchd did not give the %s socket (%s).\\n", name, strerror(err));
    free(fds);
    return;
  }
  int fd = fds[0];
  for (size_t i = 1; i < n; i++) close(fds[i]);
  free(fds);
  int flags = fcntl(fd, F_GETFD);
  if (flags < 0 || fcntl(fd, F_SETFD, flags & ~FD_CLOEXEC) < 0) {
    close(fd);
    return;
  }
  char text[16];
  snprintf(text, sizeof text, "%d", fd);
  setenv(variable, text, 1);
}

int main(int argc, char **argv) {
  if (argc < 2 || argv[1][0] != '/') {
    fprintf(stderr, "Pompom's launcher: give the full path of the program to run.\\n");
    return 64;
  }
  ${SOCKETS.map((s) => `unsetenv("${s.variable}");`).join("\n  ")}
  ${SOCKETS.map((s) => `take("${s.name}", "${s.variable}");`).join("\n  ")}
  execv(argv[1], argv + 1);
  fprintf(stderr, "Pompom's launcher: could not start %s (%s).\\n", argv[1], strerror(errno));
  return 71;
}
`;

// The processor too: a machine folder carried from an Intel Mac to Apple silicon is built again.
export const LAUNCHER_VERSION = createHash("sha256")
  .update(`${process.arch}\n${LAUNCHER_SOURCE}`)
  .digest("hex")
  .slice(0, 12);

/**
 * The launcher in `dir`, built with Apple's compiler when it is missing or from other source.
 * Apple's command-line tools are already needed for git on a Mac. Owner-only, as everything
 * Pompom keeps outside the vault.
 */
export async function buildLauncher(dir: string): Promise<string> {
  makePrivateDir(dir);
  const program = join(dir, "pompom-launcher");
  const stamp = `${program}.version`;
  if (existsSync(program) && readStamp(stamp) === LAUNCHER_VERSION) return program;
  if (!existsSync("/usr/bin/cc"))
    throw new Error("Apple's command-line tools are needed: run xcode-select --install.");
  const work = mkdtempSync(join(dir, ".build-"));
  try {
    const source = join(work, "launcher.c");
    writeFileSync(source, LAUNCHER_SOURCE, { mode: 0o600 });
    const out = join(work, "pompom-launcher");
    await new Promise<void>((resolve, reject) =>
      execFile("/usr/bin/cc", ["-O2", "-Wall", "-o", out, source], { timeout: 120_000 }, (e) =>
        e ? reject(new Error(`The launcher could not be built: ${e.message}`)) : resolve(),
      ),
    );
    chmodSync(out, 0o700);
    renameSync(out, program);
    writeFileSync(stamp, LAUNCHER_VERSION, { mode: 0o600 });
    return program;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Raised whenever a keeper changes. A server the login service started, once it has served for ten
 * minutes, rewrites its keeper only if this is higher than the keeper's own: so a keeper is never
 * replaced by a version not yet proven, nor taken back by going back to an older one.
 */
export const KEEPER_NUMBER = 4;
const NUMBER_LINE = `Pompom keeper ${KEEPER_NUMBER}`;

/** Whether a keeper's text, as read, is from before this number; no keeper is never "older". */
export function keeperIsOlder(text: string | null): boolean {
  if (text === null) return false;
  return Number(/Pompom keeper (\d+)/.exec(text)?.[1] ?? 0) < KEEPER_NUMBER;
}

/** Pompom's own folders, if set for this person: what a login service carries. Never a secret. */
export const SERVICE_FOLDERS = ["POMPOM_HOME", "POMPOM_CACHE"] as const;

/**
 * For the Mac's and Linux's keepers: with its `versions` still there, Pompom has not been removed;
 * what leads to the current version is damaged. The service stays, and a failure asks the system to
 * try again. Installed by the install line the service names the link on the PATH
 * (`~/.local/bin/pompom`), so a link is followed even when what it leads to has gone. Other
 * installs (Homebrew's) have no such folder, and go on to remove the service.
 */
export const DAMAGED_POINTER_STAYS = `p=$1 n=0
while [ -L "$p" ] && [ $n -lt 16 ]; do
  l=$(readlink "$p")
  case $l in /*) p=$l ;; *) p=\${p%/*}/$l ;; esac
  n=$((n + 1))
done
case $p in
  */current/bin/pompom)
    if [ -d "\${p%/current/bin/pompom}/versions" ]; then
      echo "Pompom's program is missing at $1, but its versions are still there, so its login service stays. Pasting the install line again repairs it." >&2
      exit 75
    fi
    ;;
esac`;

/** Most a service's log may grow to, and what stays of it then. */
export const LOG_KEEP = { most: 4 * 1024 * 1024, kept: 1024 * 1024 };

/** What a keeper says, and does, when it was not started by its service: nothing is removed. */
export const KEEPER_BY_HAND = `echo "pompom-keeper is started by Pompom's login service, not by hand; nothing was removed." >&2
exit 64`;

/**
 * The Mac's keeper's arguments checked, before it cuts a log or removes anything: they must be the
 * ones its agent gives, the target `gui/<uid>/local.pompom.<id>` (letters and digits only, so
 * nothing a pattern could widen), that agent's own property list by its full path in a
 * LaunchAgents folder, and a program. Otherwise `ok` is empty: a keeper run by hand with other
 * arguments cuts no log, deletes no file and unloads no service (Desk, 24 November 2026).
 */
const KEEPER_ARGS_LAUNCHD = `label=\${target##*/} uid=\${target#gui/}
uid=\${uid%/*}
ok=$label
case $uid in ''|*[!0-9]*) ok= ;; esac
case $label in local.pompom.|local.pompom.*[!A-Za-z0-9]*) ok= ;; local.pompom.*) ;; *) ok= ;; esac
[ "$target" = "gui/$uid/$label" ] || ok=
case $plist in /*/LaunchAgents/"$label.plist") ;; *) ok= ;; esac
{ [ $# -ge 1 ] && [ -n "$1" ]; } || ok=`;

/** For a keeper: its log, which the system only appends to, kept short. A service failing again and again never fills the disk. */
export const cutLog = (log: string) => `log="${log}"
if [ -f "$log" ]; then
  size=$(wc -c < "$log")
  if [ $((size)) -gt ${LOG_KEEP.most} ]; then
    tail -c ${LOG_KEEP.kept} "$log" > "$log.kept" && cat "$log.kept" > "$log"
    /bin/rm -f -- "$log.kept"
  fi
fi`;

/** A keeper's first lines: what it is, and its number. */
export const keeperComment = (written: string) =>
  `# Starts Pompom for its login service; if Pompom has been removed, removes the service instead.
# Written by Pompom (${written}). ${NUMBER_LINE}.`;

/**
 * The keeper: the agent starts Pompom through it, never directly. It lives in the machine folder,
 * outside the install, so when the package manager has removed Pompom it is still there to remove
 * the service, which launchd would otherwise start again for ever (release plan, Removing). Its
 * arguments: the agent's launchd target, its property list, then Pompom's program and arguments.
 * A program missing for a few seconds is waited for: an update relinks it.
 */
export function keeperSource(launchctl: string, waitSeconds = 10): string {
  return `#!/bin/sh
${keeperComment("service/launcher.ts")}
target=$1 plist=$2
shift 2
${KEEPER_ARGS_LAUNCHD}
if [ -n "$ok" ]; then
${cutLog("${0%/*}/../logs/${target##*/}.log")}
fi
n=0
while [ ! -e "$1" ] && [ $n -lt ${waitSeconds} ]; do sleep 1; n=$((n + 1)); done
if [ -e "$1" ]; then
svc=\${target##*/}
${KEEPER_TRIAL}
exec "$@"
fi
${DAMAGED_POINTER_STAYS}
if [ -z "$ok" ]; then
${KEEPER_BY_HAND}
fi
echo "Pompom is no longer at $1, so its login service is removed." >&2
/bin/rm -f -- "$plist"
exec ${shellQuote(launchctl)} bootout "$target"
`;
}

const shellQuote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/** Write the keeper into `dir`, owner-only. Returns its path. */
export function writeKeeper(dir: string, launchctl = "/bin/launchctl"): string {
  makePrivateDir(dir);
  const keeper = join(dir, "pompom-keeper");
  writePrivateFile(keeper, keeperSource(launchctl), 0o700);
  return keeper;
}

/** The Mac's keeper written again, if the one there is older; a service removed is left removed. */
export function refreshKeeper(dir: string, launchctl?: string): boolean {
  if (!keeperIsOlder(readStamp(join(dir, "pompom-keeper")))) return false;
  writeKeeper(dir, launchctl);
  return true;
}

function readStamp(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The variable the agent sets to the port launchd holds, so a missing socket is noticed. */
export const HELD_PORT = "POMPOM_HELD_PORT";

/**
 * The sockets the login service gave this process, from the environment, taken once: the variables
 * are removed so nothing started later sees them. On a Mac the launcher names them; on Linux,
 * systemd's socket unit gives 127.0.0.1 and ::1 as descriptors 3 and 4, for this process only
 * (`LISTEN_PID`). The server checks each is the loopback's at the port before serving on it.
 */
export function takeListenSockets(
  env: NodeJS.ProcessEnv,
  pid = process.pid,
): {
  four?: number;
  six?: number;
  port?: number;
} {
  const fds = env.LISTEN_FDS;
  const forMe = env.LISTEN_PID === String(pid);
  for (const k of ["LISTEN_FDS", "LISTEN_PID", "LISTEN_FDNAMES"]) delete env[k];
  if (forMe && fds === "2" && env[SOCKETS[0].variable] === undefined) {
    env[SOCKETS[0].variable] = "3";
    env[SOCKETS[1].variable] = "4";
  }
  const fd = (variable: string) => {
    const text = env[variable];
    delete env[variable];
    return text !== undefined && /^\d{1,4}$/.test(text) && Number(text) > 2
      ? Number(text)
      : undefined;
  };
  const four = fd(SOCKETS[0].variable);
  const six = fd(SOCKETS[1].variable);
  const text = env[HELD_PORT];
  delete env[HELD_PORT];
  const port = text && /^\d{1,5}$/.test(text) && Number(text) <= 65535 ? Number(text) : undefined;
  return {
    ...(four !== undefined ? { four } : {}),
    ...(six !== undefined ? { six } : {}),
    ...(port !== undefined ? { port } : {}),
  };
}

/** The port a service's program is given (`--port N`), or null when it names none. */
export function portArgument(program: string[]): number | null {
  const at = program.lastIndexOf("--port");
  const text = at >= 0 ? program[at + 1] : undefined;
  return text && /^[1-9]\d{0,4}$/.test(text) && Number(text) <= 65535 ? Number(text) : null;
}
