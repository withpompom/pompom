// The Linux desktop entry and icons (docs/markdown-reader-step4-plan.md, part 3).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  DESKTOP_ID,
  dataHome,
  desktopEntry,
  desktopState,
  entryCommand,
  execArg,
  iconPlaces,
  isOwnEntry,
  removeDesktop,
  sha256,
  writeDesktop,
} from "./linux-desktop.ts";

let dir: string;
const shippedFile = (p: string) => Buffer.from(`shipped ${p}`);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-desktop-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "the data folder is $XDG_DATA_HOME when a full path, else ~/.local/share",
  () => {
    expect(dataHome("/home/person", {})).toBe("/home/person/.local/share");
    expect(dataHome("/home/person", { XDG_DATA_HOME: "/data/person" })).toBe("/data/person");
    expect(dataHome("/home/person", { XDG_DATA_HOME: "relative" })).toBe(
      "/home/person/.local/share",
    );
  },
);

test("the entry names the stable command, opens Markdown, and is marked as Pompom's", () => {
  const text = desktopEntry("/home/person/.local/share/pompom/current/bin/pompom");
  expect(text).toBe(
    [
      "[Desktop Entry]",
      "Type=Application",
      "Name=Pompom",
      "Comment=Read and write your notes",
      "Icon=pompom",
      "Exec=/home/person/.local/share/pompom/current/bin/pompom open --launched -- %F",
      "MimeType=text/markdown;text/x-markdown;",
      "Categories=Office;TextEditor;",
      "Terminal=false",
      "X-Pompom-Install=1",
      "",
    ].join("\n"),
  );
  expect(isOwnEntry(text as string)).toBe(true);
});

test("Exec's quoting follows the specification: spaces, quotes, $, backslashes and % kept whole", () => {
  expect(execArg("/a/b")).toBe("/a/b");
  expect(execArg("/home/my notes/pompom")).toBe('"/home/my notes/pompom"');
  expect(execArg('/a"b$c`d\\e')).toBe('"/a\\\\"b\\\\$c\\\\`d\\\\\\\\e"');
  expect(execArg("/100%/pompom")).toBe("/100%%/pompom");
  expect(execArg("/a\nb")).toBeNull();
  expect(execArg("")).toBeNull();
  // Each read back as the command it was.
  for (const c of ["/a/b", "/home/my notes/pompom", '/a"b$c`d\\e', "/100%/pompom", "/中文 路径/p"])
    expect(entryCommand(desktopEntry(c) as string)).toBe(c);
});

test("an entry is Pompom's only with the install key in its main group", () => {
  expect(isOwnEntry("[Desktop Entry]\nName=Pompom\n")).toBe(false);
  expect(isOwnEntry("[Desktop Entry]\nName=P\n[Desktop Action x]\nX-Pompom-Install=1\n")).toBe(
    false,
  );
  expect(isOwnEntry("[Desktop Entry]\nName=P\nX-Pompom-Install = 1\n")).toBe(true);
});

test("written where absent, rewritten when it names something else, and a hand-made one left", () => {
  const data = join(dir, "share");
  const file = join(data, "applications", DESKTOP_ID);
  let r = writeDesktop({ data, command: "/old/pompom", shippedFile, written: {} });
  expect(r.entry).toBe("written");
  expect(desktopState(data, "/old/pompom")).toBe("ok");
  expect(desktopState(data, "/new/pompom")).toBe("older");
  r = writeDesktop({ data, command: "/old/pompom", shippedFile, written: r.icons });
  expect(r.entry).toBe("same");
  r = writeDesktop({ data, command: "/new/pompom", shippedFile, written: r.icons });
  expect(r.entry).toBe("written");
  expect(entryCommand(readFileSync(file, "utf8"))).toBe("/new/pompom");
  // Made by hand: never written over, its icons left too.
  writeFileSync(file, "[Desktop Entry]\nName=Mine\nExec=/mine %F\n");
  r = writeDesktop({ data, command: "/new/pompom", shippedFile, written: r.icons });
  expect(r.entry).toBe("hand-made");
  expect(readFileSync(file, "utf8")).toContain("Name=Mine");
  expect(desktopState(data, "/new/pompom")).toBe("hand-made");
  expect(desktopState(join(dir, "none"), "/x")).toBe("missing");
});

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "icons: written at each size and drawn, a replaced one left, removal only of Pompom's",
  () => {
    const data = join(dir, "share");
    const places = iconPlaces(data);
    expect(places.map((p) => p.to.slice(data.length))).toEqual([
      "/icons/hicolor/48x48/apps/pompom.png",
      "/icons/hicolor/128x128/apps/pompom.png",
      "/icons/hicolor/256x256/apps/pompom.png",
      "/icons/hicolor/scalable/apps/pompom.svg",
    ]);
    const first = writeDesktop({ data, command: "/p", shippedFile, written: {} });
    for (const { to, from } of places) {
      expect(readFileSync(to, "utf8")).toBe(`shipped ${from}`);
      expect(first.icons[to]).toBe(sha256(`shipped ${from}`));
    }
    // Someone's own icon at one size: kept, and no longer recorded as Pompom's.
    const mine = places[1]?.to as string;
    writeFileSync(mine, "my own icon");
    const again = writeDesktop({ data, command: "/p", shippedFile, written: first.icons });
    expect(readFileSync(mine, "utf8")).toBe("my own icon");
    expect(again.icons[mine]).toBeUndefined();
    // A hand-made icon where none was recorded is left too.
    const fresh = join(dir, "fresh");
    mkdirSync(join(fresh, "icons", "hicolor", "48x48", "apps"), { recursive: true });
    writeFileSync(join(fresh, "icons", "hicolor", "48x48", "apps", "pompom.png"), "theirs");
    writeDesktop({ data: fresh, command: "/p", shippedFile, written: {} });
    expect(
      readFileSync(join(fresh, "icons", "hicolor", "48x48", "apps", "pompom.png"), "utf8"),
    ).toBe("theirs");
    // Removed: the entry and Pompom's icons; the replaced icon stays.
    const gone = removeDesktop({ data, written: again.icons });
    expect(gone.kept).toEqual([mine]);
    expect(gone.removed).toHaveLength(4);
    expect(desktopState(data, "/p")).toBe("missing");
    // A hand-made entry is never removed.
    const file = join(data, "applications", DESKTOP_ID);
    mkdirSync(join(data, "applications"), { recursive: true });
    writeFileSync(file, "[Desktop Entry]\nName=Mine\n");
    expect(removeDesktop({ data, written: {} }).kept).toContain(file);
    expect(readFileSync(file, "utf8")).toContain("Mine");
  },
);

test("a command an Exec line cannot carry writes nothing", () => {
  const data = join(dir, "share");
  expect(writeDesktop({ data, command: "/a\nb", shippedFile, written: {} }).entry).toBe(
    "unwritable",
  );
  expect(desktopState(data, "/a\nb")).toBe("missing");
});

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "refreshed for the installed command only, its icons recorded one to a line",
  async () => {
    const { readIconRecord, refreshDesktop, RECORD } = await import("./linux-desktop.ts");
    const machine = join(dir, "machine");
    const env = { XDG_DATA_HOME: join(dir, "share") };
    expect(refreshDesktop({ home: dir, env, machine, shippedFile })).toBe("no install");
    mkdirSync(join(machine, "current", "bin"), { recursive: true });
    writeFileSync(join(machine, "current", "bin", "pompom"), "");
    expect(refreshDesktop({ home: dir, env, machine, shippedFile })).toBe("written");
    expect(desktopState(join(dir, "share"), join(machine, "current", "bin", "pompom"))).toBe("ok");
    const record = readFileSync(join(machine, RECORD), "utf8");
    expect(record.split("\n").filter((l) => /^ {4}"\/.*": "[0-9a-f]{64}",?$/.test(l))).toHaveLength(
      4,
    );
    expect(Object.keys(readIconRecord(machine))).toHaveLength(4);
    expect(refreshDesktop({ home: dir, env, machine, shippedFile })).toBe("same");
  },
);

// Linux desktop integration uses POSIX paths and never runs on Windows.
test.skipIf(process.platform === "win32")(
  "the applications folder's mime cache is rebuilt until it lists Pompom, so GLib's Open With sees it",
  async () => {
    const { refreshDesktop } = await import("./linux-desktop.ts");
    const machine = join(dir, "machine");
    const env = { XDG_DATA_HOME: join(dir, "share") };
    const apps = join(dir, "share", "applications");
    mkdirSync(join(machine, "current", "bin"), { recursive: true });
    writeFileSync(join(machine, "current", "bin", "pompom"), "");
    const asked: string[] = [];
    // A stand-in for update-desktop-database: the first time it fails, as on a system without it.
    const updateCache = (folder: string) => {
      asked.push(folder);
      if (asked.length === 1) throw new Error("ENOENT");
      writeFileSync(
        join(folder, "mimeinfo.cache"),
        "[MIME Cache]\ntext/markdown=pompom.desktop;\n",
      );
    };
    expect(refreshDesktop({ home: dir, env, machine, shippedFile, updateCache })).toBe("written");
    expect(asked).toEqual([apps]);
    // Asked again at the next refresh while the cache does not name Pompom, then no more.
    expect(refreshDesktop({ home: dir, env, machine, shippedFile, updateCache })).toBe("same");
    expect(refreshDesktop({ home: dir, env, machine, shippedFile, updateCache })).toBe("same");
    expect(asked).toEqual([apps, apps]);
    // A cache that lists Pompom only for another type is rebuilt.
    writeFileSync(join(apps, "mimeinfo.cache"), "[MIME Cache]\ntext/plain=pompom.desktop;\n");
    refreshDesktop({ home: dir, env, machine, shippedFile, updateCache });
    expect(asked).toHaveLength(3);
    // Another app whose id ends in Pompom's is not Pompom (Claude review).
    writeFileSync(
      join(apps, "mimeinfo.cache"),
      "[MIME Cache]\ntext/markdown=foo-pompom.desktop;\n",
    );
    refreshDesktop({ home: dir, env, machine, shippedFile, updateCache });
    expect(asked).toHaveLength(4);
  },
);

test("an install path with = writes nothing, as Exec cannot name it (Codex review)", () => {
  expect(desktopEntry("/home/person/apps=pompom/pompom")).toBeNull();
});

test.skipIf(process.platform === "win32")(
  "an icon folder linked elsewhere, an entry that is a link, or an unreadable one is left (Codex review)",
  async () => {
    const { chmodSync, symlinkSync } = await import("node:fs");
    const data = join(dir, "share");
    // The 48 px folder is a link to a folder of the user's own pictures.
    const pictures = join(dir, "Pictures");
    mkdirSync(pictures, { recursive: true });
    writeFileSync(join(pictures, "pompom.png"), "a picture");
    mkdirSync(join(data, "icons", "hicolor", "48x48"), { recursive: true });
    symlinkSync(pictures, join(data, "icons", "hicolor", "48x48", "apps"));
    const r = writeDesktop({ data, command: "/p", shippedFile, written: {} });
    expect(readFileSync(join(pictures, "pompom.png"), "utf8")).toBe("a picture");
    const linked = join(data, "icons", "hicolor", "48x48", "apps", "pompom.png");
    expect(r.icons[linked]).toBeUndefined();
    // Removal, even with a record naming the picture by its hash, keeps it.
    const gone = removeDesktop({ data, written: { [linked]: sha256("a picture") } });
    expect(gone.kept).toContain(linked);
    expect(readFileSync(join(pictures, "pompom.png"), "utf8")).toBe("a picture");
    // An entry that is a link to a file elsewhere is not Pompom's to write through.
    const other = join(dir, "data2");
    const mine = join(dir, "my.desktop");
    writeFileSync(mine, "[Desktop Entry]\nX-Pompom-Install=1\n");
    mkdirSync(join(other, "applications"), { recursive: true });
    symlinkSync(mine, join(other, "applications", DESKTOP_ID));
    expect(writeDesktop({ data: other, command: "/p", shippedFile, written: {} }).entry).toBe(
      "hand-made",
    );
    expect(readFileSync(mine, "utf8")).toBe("[Desktop Entry]\nX-Pompom-Install=1\n");
    // Unreadable: never taken as absent.
    if (process.getuid?.() !== 0) {
      const third = join(dir, "data3");
      const entry = join(third, "applications", DESKTOP_ID);
      mkdirSync(dirname(entry), { recursive: true });
      writeFileSync(entry, "[Desktop Entry]\nName=Mine\n");
      chmodSync(entry, 0o000);
      try {
        expect(writeDesktop({ data: third, command: "/p", shippedFile, written: {} }).entry).toBe(
          "hand-made",
        );
      } finally {
        chmodSync(entry, 0o644);
      }
      expect(readFileSync(entry, "utf8")).toBe("[Desktop Entry]\nName=Mine\n");
    }
  },
);
