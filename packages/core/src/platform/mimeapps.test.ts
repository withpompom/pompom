// The Linux default app by the freedesktop rules (docs/markdown-reader-step4-plan.md, part 3).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  defaultAppStatus,
  readDefaultApp,
  restoreDefaultApp,
  setDefaultApp,
} from "../opened/default-app.ts";
import { Changed, writeAtomic } from "./linux-desktop.ts";
import {
  defaultFor,
  editList,
  linuxDefaultApps,
  listFiles,
  type MimeDirs,
  mimeDirs,
  NotTheirs,
  StillChanging,
  withDefault,
} from "./mimeapps.ts";

let dir: string;
let d: MimeDirs;
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const app = (folder: string, id: string, extra = "MimeType=text/markdown;text/plain;\n") =>
  put(
    join(folder, "applications", id),
    `[Desktop Entry]\nType=Application\nName=${id.split(".")[0]}\n${extra}`,
  );
const read = (p: string) => readFileSync(p, "utf8");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-mimeapps-"));
  d = {
    configHome: join(dir, "config"),
    configDirs: [join(dir, "etc-xdg")],
    dataHome: join(dir, "data"),
    dataDirs: [join(dir, "usr-local"), join(dir, "usr")],
    desktops: ["gnome"],
  };
  app(join(dir, "usr"), "org.gnome.TextEditor.desktop");
  app(join(dir, "usr"), "vim.desktop");
  app(d.dataHome, "pompom.desktop", "MimeType=text/markdown;text/x-markdown;\n");
  put(
    join(dir, "usr", "applications", "gnome-mimeapps.list"),
    "[Default Applications]\ntext/markdown=org.gnome.TextEditor.desktop;\n",
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "the environment's folders, with the specification's defaults",
  () => {
    expect(mimeDirs("/home/person", { XDG_CURRENT_DESKTOP: "ubuntu:GNOME" })).toEqual({
      configHome: "/home/person/.config",
      configDirs: ["/etc/xdg"],
      dataHome: "/home/person/.local/share",
      dataDirs: ["/usr/local/share", "/usr/share"],
      desktops: ["ubuntu", "gnome"],
    });
    expect(
      mimeDirs("/h", { XDG_CONFIG_DIRS: "/a:relative:/b", XDG_DATA_DIRS: "", XDG_CONFIG_HOME: "x" })
        .configDirs,
    ).toEqual(["/a", "/b"]);
  },
);

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "the files in order: each folder's desktop lists before its own, the user's first",
  () => {
    expect(listFiles(d).map((f) => [f.path.slice(dir.length), f.own])).toEqual([
      ["/config/gnome-mimeapps.list", true],
      ["/config/mimeapps.list", true],
      ["/etc-xdg/gnome-mimeapps.list", false],
      ["/etc-xdg/mimeapps.list", false],
      ["/data/applications/gnome-mimeapps.list", true],
      ["/data/applications/mimeapps.list", true],
      ["/usr-local/applications/gnome-mimeapps.list", false],
      ["/usr-local/applications/mimeapps.list", false],
      ["/usr/applications/gnome-mimeapps.list", false],
      ["/usr/applications/mimeapps.list", false],
    ]);
  },
);

test("a default named only in a system file is the app shown, and the one to put back", () => {
  const r = defaultFor("text/markdown", d, (p) => {
    try {
      return read(p);
    } catch {
      return null;
    }
  });
  expect(r.id).toBe("org.gnome.TextEditor.desktop");
  expect(r.name).toBe("org");
  expect(r.file?.own).toBe(false);
});

const reader = (p: string) => {
  try {
    return read(p);
  } catch {
    return null;
  }
};

test("a list of several entries: the first installed one that handles the type wins", () => {
  put(
    join(d.configHome, "mimeapps.list"),
    "[Default Applications]\ntext/markdown=gone.desktop;org.gnome.TextEditor.desktop;vim.desktop;\n",
  );
  expect(defaultFor("text/markdown", d, reader).id).toBe("org.gnome.TextEditor.desktop");
  // One that does not handle the type is passed over, unless an association adds it.
  app(join(dir, "usr"), "paint.desktop", "MimeType=image/png;\n");
  put(
    join(d.configHome, "mimeapps.list"),
    "[Default Applications]\ntext/markdown=paint.desktop;vim.desktop;\n",
  );
  expect(defaultFor("text/markdown", d, reader).id).toBe("vim.desktop");
  put(
    join(d.configHome, "mimeapps.list"),
    "[Added Associations]\ntext/markdown=paint.desktop;\n[Default Applications]\ntext/markdown=paint.desktop;vim.desktop;\n",
  );
  expect(defaultFor("text/markdown", d, reader).id).toBe("paint.desktop");
});

test("a removed association passes an app over, in its file and those after", () => {
  put(
    join(d.configHome, "mimeapps.list"),
    "[Removed Associations]\ntext/markdown=org.gnome.TextEditor.desktop;\n",
  );
  // The system's default names the removed app, so no line decides: the first app associated
  // decides, the user's own folder first (Pompom's entry there).
  expect(defaultFor("text/markdown", d, reader).id).toBe("pompom.desktop");
  // A removal in a folder before the one declaring the app bars it even for the user's own
  // default (Codex review).
  put(
    join(dir, "etc-xdg", "mimeapps.list"),
    "[Removed Associations]\ntext/markdown=vim.desktop;\n",
  );
  put(
    join(d.configHome, "gnome-mimeapps.list"),
    "[Default Applications]\ntext/markdown=vim.desktop;\n",
  );
  expect(defaultFor("text/markdown", d, reader).id).toBe("pompom.desktop");
});

test("a default from the user's data folder, and a desktop's own list deciding first", () => {
  put(
    join(d.dataHome, "applications", "mimeapps.list"),
    "[Default Applications]\ntext/markdown=vim.desktop;\n",
  );
  expect(defaultFor("text/markdown", d, reader)).toMatchObject({
    id: "vim.desktop",
    file: { own: true },
  });
  put(
    join(d.configHome, "gnome-mimeapps.list"),
    "[Default Applications]\ntext/markdown=org.gnome.TextEditor.desktop\n",
  );
  expect(defaultFor("text/markdown", d, reader).file?.path).toBe(
    join(d.configHome, "gnome-mimeapps.list"),
  );
  // A hidden entry is as if not installed.
  app(join(d.dataHome), "org.gnome.TextEditor.desktop", "MimeType=text/markdown;\nHidden=true\n");
  expect(defaultFor("text/markdown", d, reader).id).toBe("vim.desktop");
});

test("an id with dashes is found in a subfolder, as the specification names them", () => {
  app(join(dir, "usr"), "kde/org.kate.desktop");
  put(
    join(d.configHome, "mimeapps.list"),
    "[Default Applications]\ntext/markdown=kde-org.kate.desktop;\n",
  );
  expect(defaultFor("text/markdown", d, reader).id).toBe("kde-org.kate.desktop");
});

test("setting one line keeps every other byte, comments, other groups and Windows line ends", () => {
  const text =
    "# mine\n[Added Associations]\ntext/plain=vim.desktop;\n\n[Default Applications]\nimage/png=eog.desktop\ntext/markdown=vim.desktop;\n\n[Removed Associations]\n";
  expect(withDefault(text, "text/markdown", "pompom.desktop;")).toBe(
    text.replace("text/markdown=vim.desktop;", "text/markdown=pompom.desktop;"),
  );
  expect(withDefault(text, "text/markdown", null)).toBe(
    text.replace("text/markdown=vim.desktop;\n", ""),
  );
  // A line added after the group's last, before its blank line.
  expect(withDefault(text, "text/x-markdown", "pompom.desktop;")).toBe(
    text.replace(
      "text/markdown=vim.desktop;\n",
      "text/markdown=vim.desktop;\ntext/x-markdown=pompom.desktop;\n",
    ),
  );
  // No group: added at the end; no file: the group alone.
  expect(withDefault("[Added Associations]\na=b\n", "t/m", "p;")).toBe(
    "[Added Associations]\na=b\n\n[Default Applications]\nt/m=p;\n",
  );
  expect(withDefault("", "t/m", "p;")).toBe("[Default Applications]\nt/m=p;\n");
  expect(withDefault("[Added Associations]\na=b\n", "t/m", null)).toBe(
    "[Added Associations]\na=b\n",
  );
  const crlf = "[Default Applications]\r\ntext/markdown=vim.desktop;\r\n";
  expect(withDefault(crlf, "text/markdown", "p;")).toBe(
    "[Default Applications]\r\ntext/markdown=p;\r\n",
  );
});

test("a file changed between read and rename is read again and the change made again", () => {
  const path = join(dir, "list");
  let text = "[Default Applications]\n";
  const written: string[] = [];
  let tries = 0;
  editList(path, (t) => withDefault(t, "text/markdown", "pompom.desktop;"), {
    read: () => Buffer.from(text),
    write: (_, data, was) => {
      // The desktop's settings wrote once after Pompom's read: the write's last check says so.
      if (tries++ === 0) {
        text = "[Default Applications]\nimage/png=eog.desktop\n";
        throw new Changed("list");
      }
      expect(was?.toString("utf8")).toBe(text);
      written.push(data);
    },
  });
  expect(written).toEqual([
    "[Default Applications]\nimage/png=eog.desktop\ntext/markdown=pompom.desktop;\n",
  ]);
  // Changing every time: refused, nothing written.
  expect(() =>
    editList(path, (t) => `${t}x`, {
      read: () => Buffer.from("x"),
      write: () => {
        throw new Changed("list");
      },
    }),
  ).toThrow(StillChanging);
  expect(written).toHaveLength(1);
});

test("the last check: a file changed or made meanwhile is never written over (Codex review)", () => {
  const path = join(dir, "f");
  writeFileSync(path, "theirs now");
  expect(() => writeAtomic(path, "pompom's", 0o644, Buffer.from("as read"))).toThrow(Changed);
  expect(() => writeAtomic(path, "pompom's", 0o644, null)).toThrow(Changed);
  expect(read(path)).toBe("theirs now");
  writeAtomic(path, "pompom's", 0o644, Buffer.from("theirs now"));
  expect(read(path)).toBe("pompom's");
  writeAtomic(join(dir, "new"), "made", 0o644, null);
  expect(read(join(dir, "new"))).toBe("made");
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "an unreadable list is never taken as absent and written over (Codex review)",
  async () => {
    const { chmodSync } = await import("node:fs");
    const path = join(dir, "config", "mimeapps.list");
    put(path, "[Default Applications]\ntext/markdown=vim.desktop;\n");
    chmodSync(path, 0o000);
    try {
      expect(() => editList(path, (t) => withDefault(t, "text/markdown", "p;"))).toThrow();
    } finally {
      chmodSync(path, 0o644);
    }
    expect(read(path)).toContain("vim.desktop");
  },
);

test.skipIf(process.platform === "win32")(
  "a list linked to a file outside the user's folders is left (Codex review)",
  async () => {
    const { symlinkSync } = await import("node:fs");
    const outside = join(dir, "elsewhere", "mimeapps.list");
    put(outside, "[Default Applications]\n");
    mkdirSync(d.configHome, { recursive: true });
    symlinkSync(outside, join(d.configHome, "mimeapps.list"));
    expect(() =>
      editList(join(d.configHome, "mimeapps.list"), (t) => withDefault(t, "a/b", "p;"), {
        within: [d.configHome, d.dataHome],
      }),
    ).toThrow(NotTheirs);
    expect(read(outside)).toBe("[Default Applications]\n");
  },
);

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "set and put back through the record: the system's app before, then none before",
  async () => {
    const machine = join(dir, "machine");
    const apps = linuxDefaultApps(() => d, reader);
    expect(await defaultAppStatus(apps, machine)).toEqual([
      { ext: "md", type: "text/markdown", pompom: false, app: "org" },
      { ext: "markdown", type: "text/markdown", pompom: false, app: "org" },
      { ext: "mdown", type: "text/markdown", pompom: false, app: "org" },
      { ext: "mkd", type: "text/markdown", pompom: false, app: "org" },
    ]);
    expect(await setDefaultApp(apps, machine, 1)).toEqual({ set: ["text/markdown"], failed: [] });
    // Written in the user's own file, the system's left as it was.
    expect(read(join(d.configHome, "mimeapps.list"))).toBe(
      "[Default Applications]\ntext/markdown=pompom.desktop;\n",
    );
    expect(read(join(dir, "usr", "applications", "gnome-mimeapps.list"))).toContain("TextEditor");
    expect(readDefaultApp(machine).types["text/markdown"]?.before?.bundle).toBe(
      "org.gnome.TextEditor.desktop",
    );
    expect((await defaultAppStatus(apps, machine))[0]).toMatchObject({
      pompom: true,
      before: "org",
    });
    // Put back: Pompom's line taken out, so the system's file decides again; nothing written for it.
    expect(await restoreDefaultApp(apps, machine)).toEqual([
      { type: "text/markdown", result: "restored", app: "org" },
    ]);
    expect(read(join(d.configHome, "mimeapps.list"))).toBe("[Default Applications]\n");
    expect(defaultFor("text/markdown", d, reader).id).toBe("org.gnome.TextEditor.desktop");
    // With no default line anywhere, the specification's first app is Pompom's own entry, but GLib
    // sees it only once a mimeinfo.cache lists it (gio said vim, or no app, on the VMs): Pompom is
    // never said to be the default without a line, and Set writes one.
    rmSync(join(dir, "usr", "applications", "gnome-mimeapps.list"));
    expect(defaultFor("text/markdown", d, reader).id).toBe("pompom.desktop");
    expect((await defaultAppStatus(apps, machine))[0]).toMatchObject({ pompom: false, app: "org" });
    expect(await setDefaultApp(apps, machine, 2)).toEqual({ set: ["text/markdown"], failed: [] });
    expect(read(join(d.configHome, "mimeapps.list"))).toBe(
      "[Default Applications]\ntext/markdown=pompom.desktop;\n",
    );
    expect((await defaultAppStatus(apps, machine))[0]).toMatchObject({ pompom: true });
    // Put back by a line too, so the desktop cannot fall back to Pompom's entry.
    expect(await restoreDefaultApp(apps, machine)).toEqual([
      { type: "text/markdown", result: "restored", app: "org" },
    ]);
    expect(read(join(d.configHome, "mimeapps.list"))).toBe(
      "[Default Applications]\ntext/markdown=org.gnome.TextEditor.desktop;\n",
    );
    expect((await defaultAppStatus(apps, machine))[0]).toMatchObject({ pompom: false, app: "org" });
  },
);

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "Put back keeps what else the user's line names, and an app shown only in other desktops counts (Codex review)",
  async () => {
    const machine = join(dir, "machine");
    const apps = linuxDefaultApps(() => d, reader);
    app(join(dir, "usr"), "kate.desktop", "MimeType=text/markdown;\nOnlyShowIn=KDE;\n");
    const own = join(d.configHome, "mimeapps.list");
    put(own, "[Default Applications]\ntext/markdown=vim.desktop;\n");
    await setDefaultApp(apps, machine, 1);
    // The user adds Kate after Pompom; Put back gives Vim back in front, Kate kept.
    put(own, "[Default Applications]\ntext/markdown=pompom.desktop;kate.desktop;\n");
    expect(await restoreDefaultApp(apps, machine)).toEqual([
      { type: "text/markdown", result: "restored", app: "vim" },
    ]);
    expect(read(own)).toBe("[Default Applications]\ntext/markdown=vim.desktop;kate.desktop;\n");
    // Kate, on GNOME though shown only in KDE's menus, is still the default its line names.
    put(own, "[Default Applications]\ntext/markdown=kate.desktop;\n");
    expect(defaultFor("text/markdown", d, reader).id).toBe("kate.desktop");
  },
);

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "set takes Pompom out of the user's own removals, which would bar it (Codex review)",
  async () => {
    const machine = join(dir, "machine");
    const apps = linuxDefaultApps(() => d, reader);
    const own = join(d.configHome, "mimeapps.list");
    put(own, "[Removed Associations]\ntext/markdown=pompom.desktop;vim.desktop;\n");
    expect(await setDefaultApp(apps, machine, 1)).toEqual({ set: ["text/markdown"], failed: [] });
    expect(read(own)).toBe(
      "[Removed Associations]\ntext/markdown=vim.desktop;\n\n[Default Applications]\ntext/markdown=pompom.desktop;\n",
    );
  },
);

test("an id is found wherever its dashes stand for folders (Codex review)", () => {
  app(join(dir, "usr"), "foo-bar/baz.desktop");
  put(
    join(d.configHome, "mimeapps.list"),
    "[Default Applications]\ntext/markdown=foo-bar-baz.desktop;\n",
  );
  expect(defaultFor("text/markdown", d, reader).id).toBe("foo-bar-baz.desktop");
});

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "a default the user's own file named before is written back there; one changed by hand is left",
  async () => {
    const machine = join(dir, "machine");
    const apps = linuxDefaultApps(() => d, reader);
    const own = join(d.configHome, "gnome-mimeapps.list");
    put(own, "# kept\n[Default Applications]\ntext/markdown=vim.desktop;\n");
    await setDefaultApp(apps, machine, 1);
    expect(read(own)).toBe(
      "# kept\n[Default Applications]\ntext/markdown=pompom.desktop;vim.desktop;\n",
    );
    expect(await restoreDefaultApp(apps, machine)).toEqual([
      { type: "text/markdown", result: "restored", app: "vim" },
    ]);
    expect(read(own)).toBe("# kept\n[Default Applications]\ntext/markdown=vim.desktop;\n");
    // Set again, then the desktop's settings choose another app: Put back leaves that choice.
    await setDefaultApp(apps, machine, 2);
    put(own, "# kept\n[Default Applications]\ntext/markdown=org.gnome.TextEditor.desktop;\n");
    expect(await restoreDefaultApp(apps, machine)).toEqual([
      { type: "text/markdown", result: "changed since" },
    ]);
    expect(read(own)).toContain("org.gnome.TextEditor.desktop");
  },
);

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "set goes in front of the user's own list, and Put back gives the list back whole (Claude review)",
  async () => {
    const machine = join(dir, "machine");
    const apps = linuxDefaultApps(() => d, reader);
    const own = join(d.configHome, "mimeapps.list");
    put(own, "[Default Applications]\ntext/markdown=vim.desktop;org.gnome.TextEditor.desktop;\n");
    await setDefaultApp(apps, machine, 1);
    expect(read(own)).toBe(
      "[Default Applications]\ntext/markdown=pompom.desktop;vim.desktop;org.gnome.TextEditor.desktop;\n",
    );
    await restoreDefaultApp(apps, machine);
    expect(read(own)).toBe(
      "[Default Applications]\ntext/markdown=vim.desktop;org.gnome.TextEditor.desktop;\n",
    );
  },
);

test("an app added in a later file still handles the type (Claude review)", () => {
  app(join(dir, "usr"), "paint.desktop", "MimeType=image/png;\n");
  put(
    join(d.configHome, "mimeapps.list"),
    "[Default Applications]\ntext/markdown=paint.desktop;\n",
  );
  put(
    join(dir, "usr", "applications", "mimeapps.list"),
    "[Added Associations]\ntext/markdown=paint.desktop;\n",
  );
  expect(defaultFor("text/markdown", d, reader).id).toBe("paint.desktop");
});

test.skipIf(process.platform === "win32")(
  "a list kept through a link is edited where it is, its mode kept (Claude review)",
  async () => {
    const { chmodSync, lstatSync, statSync, symlinkSync } = await import("node:fs");
    const real = join(dir, "dotfiles", "mimeapps.list");
    put(real, "[Default Applications]\n");
    chmodSync(real, 0o600);
    const link = join(d.configHome, "mimeapps.list");
    mkdirSync(d.configHome, { recursive: true });
    symlinkSync(real, link);
    editList(link, (t) => withDefault(t, "text/markdown", "pompom.desktop;"));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(read(real)).toBe("[Default Applications]\ntext/markdown=pompom.desktop;\n");
    expect(statSync(real).mode & 0o777).toBe(0o600);
  },
);

test("an app a person's folder defines without the type gains it from no later addition (Codex recheck)", () => {
  app(d.dataHome, "foo.desktop", "MimeType=image/png;\n");
  put(
    join(dir, "usr", "applications", "mimeapps.list"),
    "[Added Associations]\ntext/markdown=foo.desktop;\n",
  );
  put(join(d.configHome, "mimeapps.list"), "[Default Applications]\ntext/markdown=foo.desktop;\n");
  expect(defaultFor("text/markdown", d, reader).id).toBe("org.gnome.TextEditor.desktop");
});

test("an entry deep in folders is found, at any depth (Codex recheck)", () => {
  app(join(dir, "usr"), "a/b/c/d/e/editor.desktop");
  put(
    join(d.configHome, "mimeapps.list"),
    "[Default Applications]\ntext/markdown=a-b-c-d-e-editor.desktop;\n",
  );
  expect(defaultFor("text/markdown", d, reader).id).toBe("a-b-c-d-e-editor.desktop");
});

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "Put back leaves a choice the desktop's settings made meanwhile (Codex recheck)",
  async () => {
    const machine = join(dir, "machine");
    const own = join(d.configHome, "mimeapps.list");
    put(own, "[Default Applications]\ntext/markdown=vim.desktop;\n");
    await setDefaultApp(
      linuxDefaultApps(() => d, reader),
      machine,
      1,
    );
    // The settings write Kate between Pompom's look and its edit.
    app(join(dir, "usr"), "kate.desktop");
    const racing = linuxDefaultApps(
      () => d,
      reader,
      (path, change, io) => {
        put(own, "[Default Applications]\ntext/markdown=kate.desktop;\n");
        return editList(path, change, io);
      },
    );
    expect(await restoreDefaultApp(racing, machine)).toEqual([
      { type: "text/markdown", result: "not installed", app: "vim" },
    ]);
    expect(read(own)).toBe("[Default Applications]\ntext/markdown=kate.desktop;\n");
  },
);

test.skipIf(process.platform === "win32")(
  "a new list in a folder linked outside the user's folders is not made there (Codex recheck)",
  async () => {
    const { symlinkSync } = await import("node:fs");
    const outside = join(dir, "elsewhere");
    mkdirSync(outside, { recursive: true });
    mkdirSync(d.dataHome, { recursive: true });
    symlinkSync(outside, join(d.dataHome, "applications2"));
    expect(() =>
      editList(
        join(d.dataHome, "applications2", "mimeapps.list"),
        (t) => withDefault(t, "a/b", "p;"),
        {
          within: [d.configHome, join(d.dataHome, "applications")],
        },
      ),
    ).toThrow(NotTheirs);
  },
);
