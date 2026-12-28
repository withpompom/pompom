// Moving an install made before HTTPS (docs/https-plan.md, section 4), from the terminal only:
// `pompom open` and `pompom doctor --fix` run these steps, each safe to run again after a crash.
// The keys are made, the system's own password window trusts the authority, the move waits behind
// the moving gate, `moved` is written and synced before anything else changes, and the server is
// restarted in place. The same steps repair a moved install whose key was lost.
import { CommandError, PlainError } from "../commands/registry.ts";
import type { AuthorityFile, TrustOptions, TrustStore } from "../platform/trust.ts";
import type { SecretStore, SystemName } from "../platform/types.ts";
import { FIRST_PORT, knownPort } from "../service/port.ts";
import { HOST } from "./certs.ts";
import type { NotebooksFound } from "./notebooks.ts";
import {
  checkKeys,
  currentAuthority,
  type HttpsFile,
  type HttpsState,
  keyNames,
  makeKeys,
  readHttps,
  readHttpsFile,
  removeOldAuthorities,
  renewHeld,
  secretsKeep,
  serverFile,
  withHttpsLock,
  writeHttpsFile,
} from "./state.ts";

export interface MoveOptions {
  machine: string;
  secrets: SecretStore;
  system: SystemName;
  trust: TrustStore;
  trustOptions?: TrustOptions;
  /** The name the certificates are for: `pompom.localhost`, or a test's own. */
  host?: string;
  /**
   * The running server's port, asked when the address is said (a server may stop during a
   * prompt); this person's kept port when none runs.
   */
  port?(): number | undefined;
  /** A line for the user at the terminal. */
  say(line: string): void;
  /** Nobody reads what is said (a file opened from the desktop): see the old certificates below. */
  unread?: boolean;
  /** A question at the terminal; null when no one can be asked (then it is not asked). */
  ask?(question: string, fallback: string): Promise<string | null>;
  /** Other Pompom servers running for this user, by vault: all must move together. */
  otherServers(): Promise<string[]>;
  /**
   * Windows, where every notebook's keeper runs its server: every server for this user, each
   * proving its instance, looked for under the HTTPS lock; a refusal names the one in the way.
   * The gate (`tabsSaved`, `holdRestart`) then covers every server found.
   */
  notebooks?(): Promise<NotebooksFound>;
  /** Windows: asked just before `moved` is written; what to say when any server changed. */
  notebooksChanged?(): Promise<string | undefined>;
  /**
   * Asked just before `moved` is written: whether every server running cancels a connected app's
   * token seen at the browser's address, so connected apps may keep their tokens (Windows HTTPS
   * plan, section 7). Unasked or false: every token from before the move is cancelled.
   */
  appsKept?(): Promise<boolean>;
  /**
   * The names of this notebook's outside clients the move cancels (every one, or every one but
   * the connected apps when they keep their tokens), said so they can be connected again.
   */
  clientsCancelled?(keepApps: boolean): string[];
  /**
   * Waits until no open tab of this vault's server holds unsaved words, and says whether they are
   * all saved. True when no server runs.
   */
  tabsSaved(): Promise<boolean>;
  /** Hold new commands after an atomic quiet check, until released or this terminal disappears. */
  holdRestart(): Promise<boolean>;
  releaseRestart(): Promise<void>;
  /** How this vault's server serves now: a crash after `moved` was written leaves it plain. */
  serving(): Promise<"https" | "plain" | "none">;
  /**
   * Restart this vault's server in place, so it starts again in `moved`. `not back`: asked, but no
   * new server proved itself serving HTTPS in time (Windows), already said with what to do.
   */
  restart(): Promise<"restarted" | "by hand" | "none" | "not back">;
  /**
   * Whether this terminal is at the computer's own screen. Not (over SSH, or Linux with no
   * desktop, left out of 0.1): nothing is made or trusted, since the system's window and the
   * browsers it trusts for are the screen's.
   */
  atScreen?: boolean;
  /**
   * A first setup (`pompom init`, with no Pompom run on this computer before): when nothing of
   * HTTPS was ever made here, no browser has opened Pompom yet, so the move is said in plain words
   * and the tabs question is left out.
   */
  firstSetup?: boolean;
  /**
   * `pompom doctor --fix`: try again on a computer whose settings refused the move before
   * (`blocked`). Elsewhere a blocked install is left as it is, so its window is not shown at
   * every open.
   */
  retryBlocked?: boolean;
  /** The plain address the server is at now, for the words said when Windows refuses. */
  plainAddress?: string;
  /** Whether Firefox is installed, so its restart is only mentioned to someone who has it. */
  firefox?: boolean;
  /**
   * Windows: whether Firefox is the default browser and running now. Firefox reads the current
   * user's Root store only when it starts, so the user is asked to restart it once Windows'
   * window has trusted a new authority (Windows HTTPS plan, section 4).
   */
  firefoxOpen?(): Promise<boolean>;
  now?: () => number;
}

export interface MoveResult {
  /** `unknown`: no keyring runs here, so no one can tell whether this user moved before. */
  state: HttpsState | "unknown";
  /** Whether this run changed anything. */
  changed: boolean;
  /** How the server was restarted to serve HTTPS, when it had to be. */
  restarted?: "restarted" | "by hand" | "none" | "not back";
  /** Moved, but the system does not trust the certificate now (the trust window declined). */
  untrusted?: true;
}

/** The secrets store did not answer: no one can tell yet whether this user has moved. */
const NO_ANSWER =
  "The system's secrets store did not answer, so Pompom cannot tell whether it has moved to HTTPS. Unlock your keychain or keyring if the system asks, then try again.";

/** Said where no keyring can keep Pompom's HTTPS key (Linux, D16). */
export const NO_KEYRING =
  "Pompom stays on plain HTTP: its HTTPS key must be kept in a keyring, and none is running here (or none is set up to keep things in). Most desktops start one (GNOME Keyring, KWallet) when you log in; then run pompom open again.";

/** Said where the keyring is locked: Pompom never unlocks it itself. */
const KEYRING_LOCKED =
  "The keyring is locked, so Pompom cannot keep its HTTPS key there yet. Unlock it (log in at the desktop, or open its Passwords and Keys app), then run pompom open again.";

const SYSTEM_ASKS: Record<SystemName, string> = {
  darwin: "macOS will now ask for your password, once",
  linux: "your browsers' certificate stores will be changed",
  win32: 'Windows will now ask whether to trust "Pompom on this computer"',
};

/**
 * The same on a first setup, in plain words: what is about to be asked, why, and on a Mac that the
 * password goes to macOS alone (wording final, 23 November 2026, through Desk).
 */
const FIRST_ASKS: Record<SystemName, (host: string) => string> = {
  darwin: (host) =>
    `Next, macOS asks for your password to install Pompom's certificate, so your browser can trust Pompom's address, ${host}. You type it into macOS's own password window; Pompom never sees it.`,
  linux: (host) =>
    `Next, Pompom installs its certificate in your browsers, so they can trust Pompom's address, ${host}.`,
  win32: (host) =>
    `Next, Windows asks you to confirm installing Pompom's certificate, "Pompom on this computer", so your browser can trust Pompom's address, ${host}.`,
};

/** Asked on Windows when Firefox, the default browser, runs while a new authority is trusted. */
export const FIREFOX_RESTART =
  "Firefox reads Pompom's new certificate when it starts. Close Firefox, then press Return.";

/** Waits for Firefox to be closed, where someone can answer; says it once more if it still runs. */
async function restartFirefox(o: MoveOptions): Promise<void> {
  const answer = await o.ask?.(FIREFOX_RESTART, "");
  if (answer === undefined || answer === null) {
    o.say(FIREFOX_RESTART.replace(", then press Return.", " and open it again."));
    return;
  }
  if (await o.firefoxOpen?.())
    o.say(
      "Firefox is still open, so it warns at Pompom's address until it starts again. Close it and open it again.",
    );
}

/**
 * Take this user from wherever they are to `moved`. Stops short, with the state kept, when the
 * system's trust is declined or a tab still holds unsaved words; refuses while another Pompom
 * server runs for this user.
 */
export async function moveToHttps(o: MoveOptions): Promise<MoveResult> {
  const now = o.now ?? Date.now;
  const host = o.host ?? HOST;
  if (process.env.VITEST && host === HOST)
    throw new Error("Tests must use a name of their own, never pompom.localhost.");
  return withHttpsLock<MoveResult>(o.machine, async () => {
    const found = await readHttps(o.machine, o.secrets, { record: true, held: true });
    // A system with no secrets store: HTTPS waits for one, and everything stays as it was.
    if (found.noStore) return { state: "plain", changed: false };
    // No keyring runs here (D16): the key has nowhere to live, so nothing can move; doctor says
    // what the server, which waits, needs.
    if (found.state === "unknown" && found.unavailable === "none") {
      o.say(NO_KEYRING);
      return { state: "unknown", changed: false };
    }
    if (found.state === "unknown" && found.unavailable !== "traces")
      // In Pompom's own words, so the terminal shows what to do rather than "Something went wrong".
      throw new PlainError("failed", found.unavailable === "locked" ? KEYRING_LOCKED : NO_ANSWER);
    // Refused by this computer's settings before (Windows, section 5): left on plain HTTP, and
    // tried again only by doctor --fix, once the settings may have changed.
    if (found.state === "blocked" && o.retryBlocked !== true)
      return { state: "blocked", changed: false };
    let file: HttpsFile | undefined = found.file;
    let changed = false;
    /** A new key, or `moved` just written: the server must start again to serve it. */
    let restartDue = file?.restartDue === true;
    /** Windows' window was answered Yes in this run: a running Firefox has not read it yet. */
    let windowTook = false;
    const write = (f: HttpsFile) => {
      writeHttpsFile(o.machine, f);
      file = f;
      changed = true;
    };
    /** The outside clients this move cancels, named once Pompom is at its new address. */
    let cancelledNames: string[] = [];
    /** Windows' own refusal of the key or the authority, by its settings, in this run. */
    let refusal: string | undefined;
    /**
     * Windows refused, by its settings, before anything moved (section 5): Pompom's keys are taken
     * out of the Credential Manager first, so a lost file with no key is never read as moved, the
     * authority stays listed (it may have been added), and only then `blocked` is written. A key
     * that cannot be removed leaves the state as it was, to try again.
     */
    const block = async (why: string): Promise<MoveResult> => {
      const names = keyNames(o.machine);
      try {
        await o.secrets.delete(names.authority);
        await o.secrets.delete(names.server);
      } catch {
        o.say(
          "This computer's settings refused Pompom's safe address, and its key could not be removed. Run pompom doctor --fix to try again.",
        );
        return { state: (file as HttpsFile | undefined)?.state ?? "plain", changed };
      }
      const { restartDue: _due, ...rest } = (file as HttpsFile | undefined) ?? {
        v: 1 as const,
        state: "plain" as const,
        host,
        authorities: [],
      };
      write({ ...rest, state: "blocked", blockedWhy: why });
      o.say(
        `This computer's settings do not let Pompom's address be made safe, so Pompom stays at ${o.plainAddress ?? "its plain address"}.`,
      );
      return { state: "blocked", changed };
    };
    // The store holds no key but the certificates are here: it may have moved before, so it is
    // taken as moved, and new keys are made (never plain again).
    const moved = found.state === "moved" || found.unavailable === "traces";
    // Nothing of HTTPS made before (at most `plain` recorded), so nothing has an old address.
    const first =
      o.firstSetup === true &&
      !moved &&
      (found.file === undefined ||
        (found.file.state === "plain" && found.file.authorities.length === 0));
    if (o.atScreen === false) {
      o.say(
        o.system === "linux"
          ? "HTTPS on a Linux computer with no desktop is not part of this version, so Pompom stays as it is here."
          : "Pompom moves to HTTPS from a terminal at this computer's own screen, where the system can ask you; nothing was changed from here.",
      );
      return { state: found.state, changed };
    }
    if (!moved) {
      // Linux with no keyring running, or none set up to keep things in (D16): the key has nowhere
      // to live (rule 10), so Pompom stays on plain HTTP and says why; a locked one is unlocked first.
      const keeps = await secretsKeep(o.secrets);
      if (keeps === "none") {
        o.say(NO_KEYRING);
        return { state: found.state, changed };
      }
      if (keeps === "locked") throw new PlainError("failed", KEYRING_LOCKED);
      // Every server for this user serves HTTPS once moved, so they move together: on Windows
      // each notebook's keeper keeps one running, so each must answer and is gated; elsewhere
      // the move refuses while another runs.
      const notebooks = o.system === "win32" ? await o.notebooks?.() : undefined;
      if (notebooks && "refused" in notebooks) throw new CommandError("refused", notebooks.refused);
      const others = notebooks ? [] : await o.otherServers();
      if (others.length)
        throw new CommandError(
          "refused",
          `Pompom is also running for ${others.join(", ")}. Stop ${others.length === 1 ? "it" : "them"} first: every Pompom on this computer moves to HTTPS together.`,
        );
    }

    const trustCertificate = async (f0: HttpsFile, authority: AuthorityFile, certFile: string) => {
      // 3. Trust, from the terminal: the system's own window, then a check that it took.
      const server = { file: certFile, host, authority };
      let trusted = await o.trust.trusts(server, o.trustOptions);
      const current = f0.authorities.find((a) => a.current);
      const missing = o.trust.stores(o.trustOptions).filter((s) => !current?.stores.includes(s));
      if (!trusted || missing.length) {
        o.say(
          first
            ? FIRST_ASKS[o.system](host)
            : `To trust Pompom's own certificate, ${SYSTEM_ASKS[o.system]}. It vouches for ${host} only, for you only.`,
        );
        for (const line of o.trust.asks?.(authority) ?? []) o.say(line);
        // Listed as maybe reached before the window shows, so a crash while it is open never
        // leaves a trusted authority off the list; the answer, once known, replaces it.
        write({
          ...f0,
          authorities: f0.authorities.map((a) =>
            a.current
              ? {
                  ...a,
                  maybe: [...new Set([...(a.maybe ?? []), ...o.trust.stores(o.trustOptions)])],
                }
              : a,
          ),
        });
        const r = await o.trust.add(authority, o.trustOptions);
        write({
          ...f0,
          authorities: f0.authorities.map((a) => {
            if (!a.current) return a;
            // A store reached moves to the list; one not reached stays maybe, since a window
            // cancelled now may follow an earlier add that took (Codex's recheck): only removal,
            // which checks, ever takes a store off.
            const { maybe: _maybe, ...rest } = a;
            const left = [
              ...new Set([...(a.maybe ?? []), ...o.trust.stores(o.trustOptions)]),
            ].filter((s) => !r.reached.includes(s));
            return {
              ...rest,
              stores: [...new Set([...a.stores, ...r.reached])],
              ...(left.length ? { maybe: left } : {}),
            };
          }),
        });
        for (const failed of r.failed) o.say(`Not trusted in ${failed.store}: ${failed.why}.`);
        // Where the store can tell a check that ran and said no from one that could not run
        // (Windows), only the first counts towards a refusal (Codex, step 6).
        const check = async () =>
          o.trust.checkTrust
            ? await o.trust.checkTrust(server, o.trustOptions)
            : (await o.trust.trusts(server, o.trustOptions))
              ? "trusted"
              : "untrusted";
        const afterYes = await check();
        trusted = afterYes === "trusted";
        // Windows, before anything moved: refused by its settings when it said so, or when the
        // authority is in the store after Yes yet Windows' check says no twice (a Disallowed list,
        // a policy), never for a No, a time-out or a check that could not run (section 5).
        if (!trusted && !moved && o.system === "win32") {
          const bySettings = r.failed.find((f) => f.bySettings);
          if (bySettings) refusal = bySettings.why;
          else if (r.reached.length) {
            const second = await check();
            trusted = second === "trusted";
            if (afterYes === "untrusted" && second === "untrusted")
              refusal = "Windows does not trust Pompom's certificate though it was added";
          }
          if (refusal) return false;
        }
        if (!trusted) {
          o.say(
            moved
              ? "The new certificate is not trusted yet. Run pompom doctor --fix to try again."
              : "Pompom stays on plain HTTP for now. Run pompom doctor --fix to try again.",
          );
          return false;
        }
        if (o.system === "darwin" && o.firefox !== false)
          o.say("Firefox reads the new certificate when it next starts: restart it if it is open.");
        windowTook = true;
      }
      return true;
    };

    // 2. The keys and certificates, made if there are none, or replaced if one was lost or they do
    // not belong together (a crash part way through making them). A server certificate alone out
    // of step is only renewed: no new authority, no password.
    let wrong: { authority?: string; server?: string } = {};
    try {
      wrong = file ? await checkKeys(o.machine, file, o.secrets) : { authority: "none yet" };
    } catch {
      throw new PlainError("failed", NO_ANSWER);
    }
    // An authority within a year of its end is replaced here, as doctor says pompom open does
    // (Codex: only a missing or mismatched one ever was).
    const ending = file?.authorities.find((a) => a.current)?.notAfter;
    if (!wrong.authority && ending !== undefined && ending - now() < 365 * 24 * 60 * 60 * 1000)
      wrong = { ...wrong, authority: "ending within a year" };
    // A moved install's keys are replaced only once a restart may follow at once (Codex: replaced
    // first and refused the restart, the server went on with a certificate no longer trusted).
    if (
      moved &&
      (wrong.authority || wrong.server) &&
      (await o.serving()) !== "none" &&
      (!(await o.tabsSaved()) || !(await o.holdRestart()))
    ) {
      o.say(
        "A Pompom tab still holds words it has not saved, or Pompom is busy. Save them, then run pompom open again.",
      );
      return { state: (file as HttpsFile | undefined)?.state ?? "moved", changed };
    }
    if (!wrong.authority && wrong.server) {
      write({ ...(file as HttpsFile), restartDue: true });
      await renewHeld({ machine: o.machine, secrets: o.secrets, host: (file as HttpsFile).host });
      restartDue = true;
      changed = true;
    }
    if (wrong.authority) {
      const base: HttpsFile | undefined =
        file ??
        (moved
          ? // Moved, but the file is gone: written again as moved, so it is never plain again.
            { v: 1, state: "moved", host, movedAt: now(), authorities: [] }
          : undefined);
      if (!first)
        o.say(
          moved
            ? wrong.authority === "ending within a year"
              ? "Pompom's HTTPS authority ends within a year, so Pompom makes a new one and trusts it instead."
              : "Pompom's HTTPS key cannot be read, so Pompom makes a new one and trusts it instead."
            : "Pompom is moving to HTTPS, so no other account on this computer can pose as it.",
        );
      restartDue = true;
      let approved = !moved;
      let made: HttpsFile;
      try {
        made = await makeKeys({
          machine: o.machine,
          secrets: o.secrets,
          host,
          ...(base ? { file: { ...base, restartDue: true } } : {}),
          now: now(),
          stores: o.trust.stores(o.trustOptions),
          ...(moved
            ? {
                beforeReplace: async (
                  candidate: HttpsFile,
                  authority: AuthorityFile,
                  certFile: string,
                ) => {
                  write(candidate);
                  // Refused before anything changed: the old certificate is still served and still
                  // trusted, so Pompom opens as it is (review: it said the browser would warn).
                  if (!(await trustCertificate(candidate, authority, certFile))) {
                    o.say(
                      "The new certificate was not trusted, so Pompom keeps the one it has. Run pompom open again to try once more.",
                    );
                    return undefined;
                  }
                  if (!(await o.tabsSaved()) || !(await o.holdRestart())) {
                    o.say(
                      "Pompom is busy or has unsaved changes. Save them, then run pompom open again.",
                    );
                    return undefined;
                  }
                  approved = true;
                  return file as HttpsFile;
                },
              }
            : {}),
        });
      } catch (error) {
        // Windows' Credential Manager refused to keep the key, by its own answer (not a time-out
        // or a store that cannot be reached), before anything moved: blocked (section 5).
        if (o.system === "win32" && !moved && (error as Error)?.name === "CredentialsError") {
          const now = readHttpsFile(o.machine);
          if (typeof now !== "string") file = now;
          return block("Windows' Credential Manager did not keep Pompom's key");
        }
        throw error;
      }
      if (!approved) return { state: (file as HttpsFile).state, changed };
      write(made);
    }
    const f0 = file as HttpsFile;
    const authority = currentAuthority(o.machine, f0);
    if (!authority) throw new Error("No current authority after making the keys.");
    if (!(await trustCertificate(f0, authority, serverFile(o.machine)))) {
      if (refusal) return block(refusal);
      return {
        state: (file as HttpsFile).state,
        changed,
        ...(moved ? { untrusted: true as const } : {}),
      };
    }
    if ((file as HttpsFile).state === "keyed") write({ ...(file as HttpsFile), state: "trusted" });

    if (!moved) {
      // 4. The moving gate: no tab holding unsaved words. Nothing is held yet: a hold kept through
      // the question below would refuse the very saves it asks for (review); it is taken after.
      if (!(await o.tabsSaved())) {
        o.say(
          "A Pompom tab still holds words it has not saved. Pompom stays on plain HTTP: save them, then run pompom open again.",
        );
        return { state: "trusted", changed };
      }
      // Until every tab says when it holds unsaved words, the user is asked (when someone can be),
      // unless this is a first setup: no browser has opened Pompom yet, so there is no tab.
      const answer = first
        ? undefined
        : await o.ask?.("Close Pompom's tabs once your notes are saved, then press Return.", "");
      if (answer !== undefined && answer !== null && /^(n|no|stop)$/i.test(answer.trim())) {
        o.say("Not moved yet. Run pompom open again when you are ready.");
        return { state: "trusted", changed };
      }
      if (!(await o.tabsSaved()) || !(await o.holdRestart())) {
        o.say(
          "A Pompom tab still holds words it has not saved, or Pompom is busy. Pompom stays on plain HTTP: run pompom open again when it is free.",
        );
        return { state: "trusted", changed };
      }
      // Windows: every server asked again, so none started or ended unseen since the gate.
      const changedNotebooks = await o.notebooksChanged?.();
      if (changedNotebooks) {
        o.say(`${changedNotebooks} Pompom stays on plain HTTP for now.`);
        return { state: "trusted", changed };
      }
      // 5. `moved`, synced to disk, before anything else changes: from here a restart can only
      // serve HTTPS.
      const keepApps = (await o.appsKept?.()) === true;
      cancelledNames = o.clientsCancelled?.(keepApps) ?? [];
      write({
        ...(file as HttpsFile),
        state: "moved",
        movedAt: now(),
        ...(keepApps ? { keepApps: true as const } : {}),
        restartDue: true,
      });
      restartDue = true;
    }

    // 6. The server restarted in place, to start again in `moved`. One still serving plain HTTP
    // after `moved` was written (a crash, or a key found without a file) waits behind the gate first.
    const leftPlain = (await o.serving()) === "plain";
    // Any restart of an install already moved (a repair, a renewal) waits behind the gate too
    // (Codex: a repair restarted a server mid-save); a first move passed it in step 4.
    if (
      moved &&
      (restartDue || leftPlain) &&
      (!(await o.tabsSaved()) || !(await o.holdRestart()))
    ) {
      o.say(
        "A Pompom tab still holds words it has not saved. Save them, then run pompom open again.",
      );
      return { state: (file as HttpsFile).state, changed };
    }
    let how: MoveResult["restarted"];
    if (restartDue || leftPlain) {
      write({ ...(file as HttpsFile), restartDue: true });
      how = await o.restart();
      if (how === "by hand")
        o.say(
          moved && !leftPlain
            ? "Stop pompom serve with Ctrl-C, then start it again to use the new HTTPS certificate."
            : "pompom serve stops by itself now that Pompom has moved: start it again, and it serves HTTPS.",
        );
      if ((!moved || leftPlain) && !first) {
        o.say(
          `Pompom is now at https://${host}:${o.port?.() ?? knownPort(o.machine) ?? FIRST_PORT}. Make the installed app and the clip bookmark again from the new address, and delete any old bookmark to Pompom.`,
        );
        // Named before `moved` was written: the restarted server has cancelled them since.
        const names = cancelledNames;
        if (names.length)
          o.say(
            `Connect again, since their tokens were cancelled at the move: ${names.join(", ")} (pompom client connect, or Settings for an app).`,
          );
        o.say("If you ever see a certificate warning at Pompom's address, do not go past it.");
      } else if (first)
        // Kept on a first setup, in plain words: refusing the warning is what stops an impostor.
        o.say("If your browser ever warns that Pompom's address is not safe, do not go past it.");
    }
    // The running server may still have the old certificate loaded. Keep its authority trusted
    // until a restart actually followed; a refused or manual restart is retried by the next open.
    if (
      how !== "by hand" &&
      how !== "not back" &&
      (how === "restarted" || (await o.serving()) === "none" || !restartDue)
    ) {
      if ((file as HttpsFile).restartDue) {
        const { restartDue: _due, ...done } = file as HttpsFile;
        write(done);
      }
      // Windows asks about each old one in a window of its own. With nobody told why, it waits for
      // the next pompom open at a terminal; doctor names it meanwhile. After a No it would
      // otherwise be asked, unexplained, at every file opened (Claude's review, 19 December 2026).
      if (!(o.unread && o.system === "win32")) {
        const old = await removeOldAuthorities({
          machine: o.machine,
          file: file as HttpsFile,
          trust: o.trust,
          trustOptions: {
            ...o.trustOptions,
            // Left from before (a No at an earlier removal, or a replaced key): Windows asks with no
            // word of its own on why (the PC check, 19 December 2026).
            beforeRemoval: () =>
              o.say(
                "Windows now asks to delete an old Pompom certificate that is no longer used: choose Yes.",
              ),
          },
        });
        if (
          old.file.authorities.length !== (file as HttpsFile).authorities.length ||
          old.left.length
        )
          write(old.file);
        for (const store of old.left)
          o.say(
            `An old Pompom certificate is still trusted in ${store}; pompom doctor names it until it is gone.`,
          );
      }
    }
    // Windows: asked at the end, once the tabs are saved and moved (never before the gate, since
    // closing Firefox would close a tab still holding words), and before the browser is opened.
    if (o.system === "win32" && windowTook && (await o.firefoxOpen?.())) await restartFirefox(o);
    return { state: (file as HttpsFile).state, changed, ...(how ? { restarted: how } : {}) };
  }).finally(() => o.releaseRestart());
}
