// Who sent a request on the control socket (docs/markdown-reader-step3-plan.md, "The server checks
// the sender"): only the genuine Open may say Finder sent its files. Node cannot read a socket's
// peer, so a helper is handed the connection as file descriptor 3 and answers one line, "yes" or
// "no". Anything else, an error, or no answer within two seconds is a no.
import { spawn } from "node:child_process";
import type { Socket } from "node:net";

/**
 * Whether the genuine Open is at the other end of this connection; with `pid`, only as that very
 * process (the window copy the server started, docs/dock-step2-plan.md 2.2), never another holding
 * the same socket.
 */
export type PeerCheck = (connection: Socket, o?: { pid?: number }) => Promise<boolean>;

/** No helper on this computer (yet, or not a Mac): nothing is the genuine Open. */
export const noPeer: PeerCheck = async () => false;

/**
 * The check through a helper program (`pompom-peer`), given the connection as descriptor 3, and
 * `args` (Open's requirement and its program's path) read at each check, since a rebuild may change
 * them; no arguments means nothing to check against, so a no.
 */
export function helperPeerCheck(
  program: string,
  o: { timeoutMs?: number; args?: () => string[] | undefined } = {},
): PeerCheck {
  return (connection, at) =>
    new Promise<boolean>((resolve) => {
      const named = o.args ? o.args() : [];
      if (named === undefined) return resolve(false);
      if (at?.pid !== undefined && !(Number.isSafeInteger(at.pid) && at.pid > 0))
        return resolve(false);
      const args = at?.pid !== undefined ? [...named, String(at.pid)] : named;
      let said = "";
      let done = false;
      const settle = (yes: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (child.exitCode === null) child.kill("SIGKILL");
        resolve(yes);
      };
      // The connection's descriptor by number, never the Socket itself: Node stops reading a
      // stream handed to a child's stdio, for good, so every frame the copy wrote after its hello
      // was never read (found on the test account, dock-step3-plan 3.12, 20 November 2026). Only
      // a stream with no descriptor (none on a Mac) is handed over as it is, and stops being read:
      // a real helper on Linux or Windows would need the descriptor too (Opus review, nit).
      const handle = (
        connection as unknown as {
          _handle?: { fd?: unknown; setBlocking?: (blocking: boolean) => number };
        }
      )._handle;
      const fd = handle?.fd;
      const shared =
        typeof fd === "number" && Number.isSafeInteger(fd) && fd >= 0 ? fd : connection;
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(program, args, {
          stdio: ["ignore", "pipe", "ignore", shared],
          env: {},
        });
      } finally {
        // On a Mac, libuv's spawn clears O_NONBLOCK on each descriptor it hands a child, and the
        // flag belongs to the open socket, so the server's own end turned blocking: a write the
        // copy did not read would then stop the whole server (Codex xhigh, 3.12). Set back at once.
        if (shared !== connection) handle?.setBlocking?.(false);
      }
      const timer = setTimeout(() => settle(false), o.timeoutMs ?? 2000);
      child.on("error", () => settle(false));
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => {
        said += d;
        // One short line, nothing more.
        if (said.length > 16) settle(false);
      });
      child.on("close", (code) => settle(code === 0 && said === "yes\n"));
    });
}
