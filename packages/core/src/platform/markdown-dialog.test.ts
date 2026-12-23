import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { chooseMarkdownLinux } from "./linux.ts";
import { dialogEnv, markdownDialogArgs, oneAnswer, type ScreenProbe } from "./markdown-dialog.ts";
import { NoDialog } from "./types.ts";
import { CHOOSE_SCRIPT, MARKDOWN_FILTER } from "./windows.ts";

const MANAGER = [
  "DISPLAY=:0",
  "WAYLAND_DISPLAY=wayland-0",
  "XDG_RUNTIME_DIR=/run/user/1000",
  "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus",
  "XAUTHORITY=/run/user/1000/gdm/Xauthority",
  "XDG_CURRENT_DESKTOP=ubuntu:GNOME",
  "LANG=zh_CN.UTF-8",
  "LD_PRELOAD=/tmp/evil.so",
  "PATH=/tmp/evil",
].join("\n");

/** A desktop signed in as uid 1000: its runtime folder, sockets and authority file there and theirs. */
const SIGNED_IN: ScreenProbe = {
  uid: 1000,
  ownerOf: (p) =>
    [
      "/run/user/1000",
      join("/run/user/1000", "wayland-0"),
      "/run/user/1000/gdm/Xauthority",
      "/tmp/.X11-unix/X0",
    ].includes(p)
      ? p.startsWith("/tmp/")
        ? 0
        : 1000
      : undefined,
};

test("a server started by its login service takes the screen from the user manager, as it is now", () => {
  let reads = 0;
  const read = () => {
    reads++;
    return MANAGER;
  };
  const env = dialogEnv(
    { INVOCATION_ID: "x", PATH: "/usr/bin:/bin", HOME: "/home/person" },
    read,
    SIGNED_IN,
  );
  expect(reads).toBe(1);
  expect(env).toEqual({
    PATH: "/usr/bin:/bin",
    HOME: "/home/person",
    DISPLAY: ":0",
    WAYLAND_DISPLAY: "wayland-0",
    XDG_RUNTIME_DIR: "/run/user/1000",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    XAUTHORITY: "/run/user/1000/gdm/Xauthority",
    XDG_CURRENT_DESKTOP: "ubuntu:GNOME",
    LANG: "zh_CN.UTF-8",
  });
  // Read again at the next dialog: the desktop may have signed in meanwhile.
  dialogEnv({ INVOCATION_ID: "x" }, read, SIGNED_IN);
  expect(reads).toBe(2);
});

test("from the user manager, a screen is taken only while it is there and this person's (Codex review)", () => {
  const only = (env: NodeJS.ProcessEnv) =>
    Object.fromEntries(
      ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XAUTHORITY"]
        .filter((k) => env[k] !== undefined)
        .map((k) => [k, env[k]]),
    );
  // Signed out since: no sockets, so no screen and no dialog.
  const gone: ScreenProbe = {
    uid: 1000,
    ownerOf: (p) => (p === "/run/user/1000" ? 1000 : undefined),
  };
  expect(only(dialogEnv({ INVOCATION_ID: "x" }, () => MANAGER, gone))).toEqual({
    XDG_RUNTIME_DIR: "/run/user/1000",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
  });
  // Another person's runtime folder, sockets and authority file: none used, nor their X server.
  const theirs: ScreenProbe = { ...SIGNED_IN, uid: 1001 };
  expect(only(dialogEnv({ INVOCATION_ID: "x" }, () => MANAGER, theirs))).toEqual({});
  // No authority file named: the X server is used with ~/.Xauthority, as X does.
  const noAuthority = MANAGER.replace(/^XAUTHORITY=.*$/m, "");
  expect(only(dialogEnv({ INVOCATION_ID: "x" }, () => noAuthority, theirs))).toEqual({
    DISPLAY: ":0",
  });
  // Another computer's X server, whoever set it.
  const remote = MANAGER.replace("DISPLAY=:0", "DISPLAY=elsewhere:0");
  expect(only(dialogEnv({ INVOCATION_ID: "x" }, () => remote, SIGNED_IN)).DISPLAY).toBeUndefined();
  expect(dialogEnv({ DISPLAY: "10.0.0.2:0" }, () => "", SIGNED_IN).DISPLAY).toBeUndefined();
  // A Wayland name with a slash is never looked for outside the runtime folder.
  const climbing = MANAGER.replace(
    "WAYLAND_DISPLAY=wayland-0",
    "WAYLAND_DISPLAY=../1001/wayland-0",
  );
  expect(
    only(dialogEnv({ INVOCATION_ID: "x" }, () => climbing, SIGNED_IN)).WAYLAND_DISPLAY,
  ).toBeUndefined();
});

test("a server started at a terminal uses its own screen, never the user manager's", () => {
  const env = dialogEnv(
    { DISPLAY: ":1", PATH: "/usr/bin", LD_PRELOAD: "/x.so", LC_ALL: "en_GB.UTF-8" },
    () => {
      throw new Error("not asked");
    },
  );
  expect(env).toEqual({ DISPLAY: ":1", PATH: "/usr/bin", LC_ALL: "en_GB.UTF-8" });
});

test("a quoted or long value is left out, and SSH is kept so no dialog is shown over it", () => {
  const env = dialogEnv({ INVOCATION_ID: "x", SSH_CONNECTION: "1 2 3 4" }, () =>
    ["DISPLAY=$'\\n:0'", `XAUTHORITY=${"a".repeat(300)}`].join("\n"),
  );
  expect(env).toEqual({ SSH_CONNECTION: "1 2 3 4" });
});

test("zenity's and kdialog's arguments for a file and a folder, each one argument", () => {
  const at = '/home/person/My "notes" 笔记';
  const found = { zenity: "/usr/bin/zenity", kdialog: "/usr/bin/kdialog" };
  expect(
    markdownDialogArgs(
      { kind: "file", at, message: "Open a Markdown file" },
      found,
      "GNOME",
      "/home/person",
    ),
  ).toEqual([
    "/usr/bin/zenity",
    [
      "--file-selection",
      "--title=Open a Markdown file",
      `--filename=${at}/`,
      "--file-filter=Markdown | *.md *.markdown *.mdown *.mkd",
    ],
  ]);
  expect(
    markdownDialogArgs(
      { kind: "folder", message: "Open a folder" },
      found,
      "GNOME",
      "/home/person",
    ),
  ).toEqual([
    "/usr/bin/zenity",
    ["--file-selection", "--title=Open a folder", "--filename=/home/person/", "--directory"],
  ]);
  expect(
    markdownDialogArgs(
      { kind: "file", at, message: "Open a Markdown file" },
      found,
      "KDE",
      "/home/person",
    ),
  ).toEqual([
    "/usr/bin/kdialog",
    [
      "--title",
      "Open a Markdown file",
      "--getopenfilename",
      at,
      "*.md *.markdown *.mdown *.mkd|Markdown",
    ],
  ]);
  expect(
    markdownDialogArgs({ kind: "folder", message: "Open a folder" }, found, "KDE", "/home/person"),
  ).toEqual([
    "/usr/bin/kdialog",
    ["--title", "Open a folder", "--getexistingdirectory", "/home/person"],
  ]);
  // A dropped name in the title is made plain.
  const t = markdownDialogArgs(
    { kind: "file", message: "Choose “a\u202eb.md” to open it in Pompom" },
    found,
    "",
    "/home/person",
  );
  expect(t?.[1][1]).toBe("--title=Choose “a b.md” to open it in Pompom");
  expect(
    markdownDialogArgs({ kind: "file", message: "x" }, { zenity: null, kdialog: null }, "", "/h"),
  ).toBeNull();
});

test("the answer is read as one path: a line break or control inside, or a relative path, refused", () => {
  const full = (p: string) => p.startsWith("/");
  expect(oneAnswer("/home/person/a b.md\n", full)).toBe("/home/person/a b.md");
  expect(oneAnswer("/home/person/a.md\r\n", full)).toBe("/home/person/a.md");
  expect(oneAnswer("/home/person/a.md", full)).toBe("/home/person/a.md");
  expect(oneAnswer("", full)).toBeUndefined();
  expect(oneAnswer("\n", full)).toBeUndefined();
  expect(oneAnswer("/home/person/a.md\n/etc/passwd\n", full)).toBeNull();
  expect(oneAnswer("/home/person/a\u0007.md\n", full)).toBeNull();
  expect(oneAnswer("notes/a.md\n", full)).toBeNull();
});

test("Windows' dialog starts where asked and filters Markdown", () => {
  expect(MARKDOWN_FILTER).toBe(
    "Markdown files (*.md;*.markdown;*.mdown;*.mkd)|*.md;*.markdown;*.mdown;*.mkd",
  );
  expect(CHOOSE_SCRIPT).toMatch(/\$d\.InitialDirectory = \[string\]\$data\.at/);
  expect(CHOOSE_SCRIPT).toMatch(/\$d\.SelectedPath = \[string\]\$data\.at/);
  expect(CHOOSE_SCRIPT).toMatch(/\$owner\.TopMost = \$true/);
});

const dir = mkdtempSync(join(tmpdir(), "pompom-choose-md-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in zenity printing `answer`, keeping its arguments and environment. */
function standIn(answer: string, code = 0) {
  const own = mkdtempSync(join(dir, "z-"));
  writeFileSync(
    join(own, "zenity"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${own}/args'\nenv > '${own}/env'\nprintf '%s' '${answer}'\nexit ${code}\n`,
  );
  chmodSync(join(own, "zenity"), 0o755);
  return own;
}

test.skipIf(process.platform === "win32")(
  "a stand-in zenity's answer is the path; cancel is nothing; two lines are refused",
  async () => {
    const env = { DISPLAY: ":0", PATH: "/usr/bin:/bin", HOME: "/home/person", SECRET: "kept out" };
    const one = standIn("/home/person/笔记 a.md\n");
    expect(
      await chooseMarkdownLinux(
        { kind: "file", message: "Open a Markdown file" },
        { dirs: [one], env },
      ),
    ).toBe("/home/person/笔记 a.md");
    // Only the dialog's variables reach it.
    expect(readFileSync(join(one, "env"), "utf8")).not.toMatch(/SECRET/);
    const cancelled = standIn("", 1);
    expect(
      await chooseMarkdownLinux({ kind: "file", message: "x" }, { dirs: [cancelled], env }),
    ).toBeUndefined();
    const two = standIn("/home/person/a.md\n/home/person/b.md\n");
    await expect(
      chooseMarkdownLinux({ kind: "file", message: "x" }, { dirs: [two], env }),
    ).rejects.toThrow(/not one full path/);
  },
);

test.skipIf(process.platform === "win32")("no screen, or no program, is NoDialog", async () => {
  await expect(
    chooseMarkdownLinux({ kind: "file", message: "x" }, { dirs: [standIn("/a.md")], env: {} }),
  ).rejects.toBeInstanceOf(NoDialog);
  await expect(
    chooseMarkdownLinux({ kind: "file", message: "x" }, { dirs: [], env: { DISPLAY: ":0" } }),
  ).rejects.toBeInstanceOf(NoDialog);
  await expect(
    chooseMarkdownLinux(
      { kind: "file", message: "x" },
      { dirs: [standIn("/a.md")], env: { DISPLAY: ":0", SSH_CONNECTION: "1 2 3 4" } },
    ),
  ).rejects.toBeInstanceOf(NoDialog);
});
