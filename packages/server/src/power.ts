// Whether this computer runs on its battery, for the background reading of the vault's pictures,
// which waits for the mains except for private pictures (docs/capture-step5-plan.md, part B item 2;
// docs/picture-reader-plan.md, item 10). Asked at most once a minute, in the background, so asking
// never waits; false where it cannot be told (a desktop, a program missing), so the job reads as
// before. Until the first answer comes it counts as on battery, so a start on battery never reads
// a public picture first (Codex review of merge 2a, finding 6).
//
// A Mac asks `pmset`; Linux reads `/sys/class/power_supply`; Windows keeps a PowerShell process,
// started when asked and ended a few minutes after it was last asked, which the job does only while
// a picture is waiting.
import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { platform, powershellEnv, powershellLineArgs, powershellPath } from "@pompom/core";

const EVERY_MS = 60_000;
/** An answer older than this says nothing: the job asks only while a picture waits (Claude review). */
const STALE_MS = 3 * EVERY_MS;

type Ask = (done: (battery: boolean) => void) => void;

export class PowerSource {
  #battery = false;
  #answeredAt = Number.NEGATIVE_INFINITY;
  #at = Number.NEGATIVE_INFINITY;
  #asking = false;
  readonly #ask: Ask | null;
  readonly #close: () => void;

  constructor(
    ask?: Ask,
    system: NodeJS.Platform = platform().system,
    close: () => void = () => {},
  ) {
    this.#close = close;
    if (ask) {
      this.#ask = ask;
    } else if (system === "win32") {
      const watch = new WindowsPower();
      this.#ask = (done) => watch.ask(done);
      this.#close = () => watch.close();
    } else {
      this.#ask = defaultAsk(system);
    }
  }

  /** On battery as last seen; looked at again in the background when a minute has passed. */
  onBattery(now = Date.now()): boolean {
    if (!this.#ask) return false;
    if (!this.#asking && now - this.#at >= EVERY_MS) {
      this.#asking = true;
      this.#at = now;
      this.#ask((battery) => {
        this.#asking = false;
        this.#answeredAt = now;
        this.#battery = battery;
      });
    }
    return now - this.#answeredAt < STALE_MS ? this.#battery : true;
  }

  /** Nothing of this left running. */
  close(): void {
    this.#close();
  }
}

function defaultAsk(system: NodeJS.Platform): Ask | null {
  if (system === "darwin")
    return (done) =>
      execFile("/usr/bin/pmset", ["-g", "ps"], { timeout: 5_000 }, (_e, out) =>
        done(batteryIn(String(out ?? ""))),
      );
  if (system === "linux")
    return (done) => {
      void readSupplies().then(
        (s) => done(onBatteryFrom(s)),
        () => done(false),
      );
    };
  return null;
}

/** `pmset -g ps` says "Now drawing from 'Battery Power'" on battery. */
export function batteryIn(out: string): boolean {
  return /drawing from 'Battery Power'/.test(out);
}

/** One entry of `/sys/class/power_supply`, each value as the kernel writes it. */
export interface Supply {
  type: string;
  online?: string | undefined;
  status?: string | undefined;
  scope?: string | undefined;
}

/**
 * On battery: this computer has a battery of its own (not a mouse's: scope `Device`) and nothing is
 * feeding it. A machine that lists no mains or USB supply says so by the battery discharging.
 */
export function onBatteryFrom(supplies: Supply[]): boolean {
  const own = supplies.filter((s) => s.scope?.toLowerCase() !== "device");
  const batteries = own.filter((s) => s.type === "Battery");
  if (batteries.length === 0) return false;
  const lines = own.filter((s) => s.type !== "Battery");
  if (lines.length > 0) return !lines.some((s) => s.online === "1");
  return batteries.some((s) => s.status === "Discharging");
}

/** What `/sys/class/power_supply` holds; none where there is no such folder. */
export async function readSupplies(root = "/sys/class/power_supply"): Promise<Supply[]> {
  const value = (dir: string, name: string) =>
    readFile(join(dir, name), "utf8").then(
      (s) => s.trim(),
      () => undefined,
    );
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return [];
  }
  return Promise.all(
    names.map(async (n) => {
      const dir = join(root, n);
      const [type, online, status, scope] = await Promise.all(
        ["type", "online", "status", "scope"].map((f) => value(dir, f)),
      );
      return { type: type ?? "", online, status, scope };
    }),
  );
}

// One line asked, one line answered; its input closing (Pompom gone) ends it.
const POWER_SCRIPT = `Add-Type -AssemblyName System.Windows.Forms
while ($null -ne [Console]::In.ReadLine()) {
  [Console]::Out.WriteLine([string][System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus)
  [Console]::Out.Flush()
}`;

/** An answer can take this long: an antivirus reads PowerShell the first time it starts. */
const ANSWER_MS = 60_000;
/** Ended this long after the last question: the job asks each minute while a picture waits. */
const LINGER_MS = 3 * 60_000;

/** Windows: the PowerShell process that says whether the mains is on, while it is wanted. */
export class WindowsPower {
  #child: ChildProcessWithoutNullStreams | null = null;
  #waiting: ((battery: boolean) => void) | null = null;
  #answerTimer: NodeJS.Timeout | undefined;
  #lingerTimer: NodeJS.Timeout | undefined;
  #buffer = "";
  #closed = false;
  readonly #start: () => ChildProcessWithoutNullStreams;

  constructor(
    start: () => ChildProcessWithoutNullStreams = () =>
      spawn(powershellPath(), powershellLineArgs(POWER_SCRIPT), {
        env: powershellEnv(),
        stdio: "pipe",
        windowsHide: true,
      }),
  ) {
    this.#start = start;
  }

  get running(): boolean {
    return this.#child !== null;
  }

  ask(done: (battery: boolean) => void): void {
    // A job's last step can ask after Pompom has closed this: nothing is started for it.
    if (this.#closed) {
      done(false);
      return;
    }
    this.#waiting = done;
    clearTimeout(this.#lingerTimer);
    this.#lingerTimer = setTimeout(() => this.#end(), LINGER_MS);
    this.#lingerTimer.unref?.();
    clearTimeout(this.#answerTimer);
    this.#answerTimer = setTimeout(() => this.#stop(), ANSWER_MS);
    this.#answerTimer.unref?.();
    try {
      (this.#child ?? this.#open()).stdin.write("\n");
    } catch {
      this.#stop();
    }
  }

  close(): void {
    this.#closed = true;
    this.#end();
  }

  /** Nothing running, until the next question. */
  #end(): void {
    clearTimeout(this.#lingerTimer);
    this.#stop();
  }

  #open(): ChildProcessWithoutNullStreams {
    const child = this.#start();
    this.#child = child;
    this.#buffer = "";
    const gone = () => {
      if (this.#child === child) this.#stop();
    };
    child.on("error", gone);
    child.on("exit", gone);
    child.stdin.on("error", gone);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      if (this.#child !== child) return;
      this.#buffer += text;
      const end = this.#buffer.indexOf("\n");
      if (end < 0) return;
      const line = this.#buffer.slice(0, end).trim();
      this.#buffer = this.#buffer.slice(end + 1);
      clearTimeout(this.#answerTimer);
      this.#answer(line === "Offline");
    });
    child.stderr.resume();
    return child;
  }

  #answer(battery: boolean): void {
    const done = this.#waiting;
    this.#waiting = null;
    done?.(battery);
  }

  /** Its process ended; a question still waiting is answered as it is where nothing can be told. */
  #stop(): void {
    clearTimeout(this.#answerTimer);
    const child = this.#child;
    this.#child = null;
    if (child) {
      child.stdin.destroy();
      child.kill();
    }
    this.#answer(false);
  }
}
