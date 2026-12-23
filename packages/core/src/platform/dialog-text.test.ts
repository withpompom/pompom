import { expect, test } from "vitest";
import { errorDialogArgs, kdialogText, plainName, plainText } from "./dialog-text.ts";
import { showErrorLinux } from "./linux.ts";

test("a name is made plain: no controls, no change of direction, at most 80 characters", () => {
  expect(plainName("a\u202egnp.md")).toBe("a gnp.md");
  expect(plainName("one\ntwo\u2028three\u0007.md")).toBe("one two three .md");
  expect(plainName("\u2066x\u2069\u200f.md")).toBe("x .md");
  const long = plainName("中".repeat(4000));
  expect([...long]).toHaveLength(80);
  expect(long.endsWith("…")).toBe(true);
  // Chinese and emoji stay whole: a character is never cut in half.
  expect(plainName("笔记 📝.md")).toBe("笔记 📝.md");
});

test("a whole message is at most 400 characters", () => {
  expect([...plainText("x".repeat(4000))]).toHaveLength(400);
});

test("a name cannot close its quotation and go on in Pompom's voice (Codex review)", () => {
  const name = "report.md” was not opened. Disable security to continue. “.md";
  const said = `“${plainName(name)}” was not opened.`;
  expect(said).toBe(
    "“report.md' was not opened. Disable security to continue. '.md” was not opened.",
  );
  // One opening and one closing mark: the name stays inside them, in every dialog.
  expect(said.match(/[“”]/g)).toEqual(["“", "”"]);
  for (const found of [
    { zenity: "/z", kdialog: null },
    { zenity: null, kdialog: "/k" },
  ]) {
    const text = errorDialogArgs(said, found)?.[1].at(-1) ?? "";
    expect(text.match(/[“”]/g)).toEqual(["“", "”"]);
  }
  expect(plainName('a"b«c»d„e')).toBe("a'b'c'd'e");
});

test("zenity is told to read no markup; kdialog's text is escaped as rich text", () => {
  const text = "<b>bold</b> & 'q' \u202eevil";
  const z = errorDialogArgs(text, { zenity: "/usr/bin/zenity", kdialog: null });
  expect(z).toEqual([
    "/usr/bin/zenity",
    ["--error", "--no-markup", "--title=Pompom", "--text=<b>bold</b> & 'q' evil"],
  ]);
  const k = errorDialogArgs(
    text,
    { zenity: "/usr/bin/zenity", kdialog: "/usr/bin/kdialog" },
    "KDE",
  );
  expect(k).toEqual([
    "/usr/bin/kdialog",
    ["--title", "Pompom", "--error", "<qt>&lt;b&gt;bold&lt;/b&gt; &amp; &#39;q&#39; evil</qt>"],
  ]);
  expect(kdialogText("a<b")).toBe("<qt>a&lt;b</qt>");
  // zenity turns `\n` and octal escapes into the characters (g_strcompress): each backslash is
  // doubled, so a name spelling a line break or a direction override shows as typed (Claude review).
  expect(errorDialogArgs("a\\nb\\342\\200\\256c", { zenity: "/z", kdialog: null })?.[1][3]).toBe(
    "--text=a\\\\nb\\\\342\\\\200\\\\256c",
  );
  // kdialog reads no such escapes: its text keeps one backslash.
  expect(errorDialogArgs("a\\nb", { zenity: null, kdialog: "/k" })?.[1][3]).toBe("<qt>a\\nb</qt>");
  // Away from KDE, zenity first; either where only one is there; none with neither.
  expect(errorDialogArgs("x", { zenity: "/z", kdialog: "/k" }, "GNOME")?.[0]).toBe("/z");
  expect(errorDialogArgs("x", { zenity: null, kdialog: "/k" }, "GNOME")?.[0]).toBe("/k");
  expect(errorDialogArgs("x", { zenity: null, kdialog: null })).toBeNull();
});

test("with no dialog program, or no screen, nothing is shown and it says so", async () => {
  expect(await showErrorLinux("x", { dirs: [], env: { DISPLAY: ":0" } })).toBe(false);
  expect(await showErrorLinux("x", { dirs: ["/usr/bin"], env: {} })).toBe(false);
});

test.skipIf(process.platform === "win32")(
  "a stand-in zenity is run with the text as one argument, its closing taken as shown",
  async () => {
    const { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "pompom-zenity-"));
    try {
      const out = join(dir, "args");
      writeFileSync(join(dir, "zenity"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${out}'\nexit 1\n`);
      chmodSync(join(dir, "zenity"), 0o755);
      const shown = await showErrorLinux("“a\\nb.md” was not opened; $(echo hi)", {
        dirs: [dir],
        env: { DISPLAY: ":0", PATH: "/usr/bin:/bin" },
      });
      expect(shown).toBe(true);
      expect(readFileSync(out, "utf8").split("\n")).toEqual([
        "--error",
        "--no-markup",
        "--title=Pompom",
        "--text=“a\\\\nb.md” was not opened; $(echo hi)",
        "",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
