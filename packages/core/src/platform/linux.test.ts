// The Linux side's notifications and dialogs, with stand-ins for notify-send, zenity and kdialog:
// the system's own programs are never run here. The real ones are checked in Linux virtual machines.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chooseLinux,
  dialogArgs,
  findProgram,
  linux,
  NO_DIALOG,
  notifyLinux,
  notifySendArgs,
  updateDesktopCache,
} from "./linux.ts";

/** Another system's code, with POSIX paths or stand-ins, so not run on Windows itself (Windows CI 41877444024). */
const otherSystemsOnly = process.platform === "win32";

let dir: string;
let bin: string;
let calls: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-linux-"));
  bin = join(dir, "bin");
  mkdirSync(bin);
  calls = join(dir, "calls");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in program that writes each argument on its own line, then does `then`. */
function standIn(name: string, then = "exit 0") {
  const file = join(bin, name);
  writeFileSync(
    file,
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> "${calls}"; done\n${then}\n`,
  );
  chmodSync(file, 0o755);
}
const argv = () => readFileSync(calls, "utf8").split("\n").slice(0, -1);
const session = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" };
const screen = { DISPLAY: ":0" };

describe("notifications on Linux", () => {
  it.skipIf(otherSystemsOnly)(
    "go through notify-send with the title and text as data after --, never through a shell",
    async () => {
      standIn("notify-send");
      const odd = '-- Buy milk; $(touch /tmp/x) "quoted" `id` 中文';
      await notifyLinux("--title?", odd, { dirs: [bin], env: session });
      expect(argv()).toEqual(["--app-name=Pompom", "--", "--title?", odd]);
      expect(notifySendArgs("/usr/bin/notify-send", "t", "b")).toEqual([
        "/usr/bin/notify-send",
        ["--app-name=Pompom", "--", "t", "b"],
      ]);
    },
  );

  it("show nothing, and fail nothing, where there is no session to show them on", async () => {
    standIn("notify-send");
    await notifyLinux("t", "b", { dirs: [bin], env: {} });
    await notifyLinux("t", "b", { dirs: [join(dir, "none")], env: session });
    expect(() => readFileSync(calls)).toThrow();
  });

  it.skipIf(otherSystemsOnly)(
    "count a session with no notification service as nothing to show, but say when one fails",
    async () => {
      standIn(
        "notify-send",
        'echo "GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name is not activatable" >&2; exit 1',
      );
      await expect(notifyLinux("t", "b", { dirs: [bin], env: session })).resolves.toBeUndefined();
      standIn("notify-send", "echo 'something else' >&2; exit 1");
      await expect(notifyLinux("t", "b", { dirs: [bin], env: session })).rejects.toThrow(
        "The notification could not be shown.",
      );
    },
  );

  it("never run the system's own program under the test runner", async () => {
    await expect(notifyLinux("t", "b")).rejects.toThrow(/never the system's/);
    await expect(linux.notify("t", "b")).rejects.toThrow(/never the system's/);
  });
});

describe("choosing a notebook on Linux", () => {
  it("asks zenity, or kdialog on KDE, with the prompt as one argument", () => {
    const found = { zenity: "/usr/bin/zenity", kdialog: "/usr/bin/kdialog" };
    const prompt = 'Choose "the" vault; $(x)';
    expect(dialogArgs({ kind: "folder", prompt }, found, "GNOME", "/home/a")).toEqual([
      "/usr/bin/zenity",
      ["--file-selection", "--directory", `--title=${prompt}`],
    ]);
    expect(dialogArgs({ kind: "zip", prompt }, found, "ubuntu:GNOME", "/home/a")).toEqual([
      "/usr/bin/zenity",
      ["--file-selection", `--title=${prompt}`, "--file-filter=Zip | *.zip"],
    ]);
    expect(dialogArgs({ kind: "folder", prompt }, found, "KDE", "/home/a")).toEqual([
      "/usr/bin/kdialog",
      ["--title", prompt, "--getexistingdirectory", "/home/a"],
    ]);
    expect(
      dialogArgs({ kind: "zip", prompt }, { zenity: null, kdialog: "/k" }, "GNOME", "/h"),
    ).toEqual(["/k", ["--title", prompt, "--getopenfilename", "/h", "*.zip|Zip"]]);
    expect(dialogArgs({ kind: "zip", prompt }, { zenity: null, kdialog: null })).toBeNull();
  });

  it.skipIf(otherSystemsOnly)(
    "gives the path chosen, as the dialog printed it, without a trailing slash",
    async () => {
      standIn("zenity", "printf '/home/a/My Vault 中文/\\n'");
      expect(await chooseLinux({ kind: "folder", prompt: "p" }, { dirs: [bin], env: screen })).toBe(
        "/home/a/My Vault 中文",
      );
    },
  );

  it.skipIf(otherSystemsOnly)("gives nothing when the user cancels", async () => {
    standIn("zenity", "exit 1");
    expect(
      await chooseLinux({ kind: "folder", prompt: "p" }, { dirs: [bin], env: screen }),
    ).toBeNull();
  });

  it("says to give the path instead where no dialog can be shown", async () => {
    standIn("zenity");
    // No screen, over SSH, in WSL, or no dialog program.
    for (const env of [{}, { ...screen, SSH_CONNECTION: "x" }, { ...screen, WSL_DISTRO_NAME: "U" }])
      await expect(
        chooseLinux({ kind: "folder", prompt: "p" }, { dirs: [bin], env }),
      ).rejects.toThrow(NO_DIALOG);
    await expect(
      chooseLinux({ kind: "zip", prompt: "p" }, { dirs: [join(dir, "none")], env: screen }),
    ).rejects.toThrow(NO_DIALOG);
  });

  it("never runs the system's own dialog under the test runner", async () => {
    await expect(linux.chooseSource({ kind: "folder", prompt: "p" })).rejects.toThrow(
      /never the system's/,
    );
  });
});

describe("programs on Linux", () => {
  it("are found in fixed folders only, in order, never from a variable", () => {
    standIn("git");
    const other = join(dir, "other");
    mkdirSync(other);
    writeFileSync(join(other, "git"), "");
    expect(findProgram("git", [join(dir, "none"), bin, other])).toBe(join(bin, "git"));
    expect(findProgram("nothing", [bin])).toBeNull();
    expect(linux.git.program()).toMatch(
      /^\/(usr\/bin|usr\/local\/bin|home\/linuxbrew\/\.linuxbrew\/bin)\/git$/,
    );
  });

  it.skipIf(otherSystemsOnly)(
    "rebuild the applications folder's mime cache in the background, given the folder alone",
    async () => {
      const apps = join(dir, "share", "applications");
      // Without the program, nothing is run and nothing thrown.
      expect(() => updateDesktopCache(apps, [bin])).not.toThrow();
      standIn("update-desktop-database");
      updateDesktopCache(apps, [bin]);
      // Never waited for: the call returns before the program has run.
      for (let i = 0; i < 100 && !readFileSync(calls, { flag: "a+" }).length; i++)
        await new Promise((r) => setTimeout(r, 20));
      expect(argv()).toEqual([apps]);
      // A folder that is not a full path is never passed (it could read as an option).
      updateDesktopCache("-x", [bin]);
      await new Promise((r) => setTimeout(r, 200));
      expect(argv()).toEqual([apps]);
      // Under the test runner the system's own is never run.
      expect(() => updateDesktopCache(apps)).toThrow(/own programs/);
    },
  );
});
