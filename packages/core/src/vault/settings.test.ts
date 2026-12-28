import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { VaultWriter, WriteConflict } from "../write/writer.ts";
import {
  checkSetting,
  ensureVaultId,
  noteId,
  readSettings,
  SETTINGS_FILE,
  setSetting,
  vaultId,
  withNoteId,
} from "./settings.ts";
import { Vault } from "./vault.ts";

const home = mkdtempSync(join(tmpdir(), "pompom-home-"));
process.env.POMPOM_HOME = home;
let dir: string;
let vaultDir: string;
const file = () => readFileSync(join(vaultDir, SETTINGS_FILE), "utf8");
const put = (text: string) => writeFileSync(join(vaultDir, SETTINGS_FILE), text);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-settings-"));
  vaultDir = join(dir, "vault");
  mkdirSync(vaultDir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("readSettings", () => {
  it("reads known settings, and drops the # from private tags", () => {
    put(`version: 1\nid: ${"a".repeat(16)}\nprivate_tags: ["#health", money]\n`);
    const r = readSettings(new Vault(vaultDir));
    expect(r.problems).toEqual([]);
    expect(r.settings).toEqual({
      version: 1,
      quiet_hours: "off",
      morning_notice: "09:00",
      pins: [],
      not_private: [],
      migrations: [],
      id: "a".repeat(16),
      private_tags: ["health", "money"],
      theme: "system",
      ask_model: "claude-sonnet-5-5",
      notifications: "on",
      dim_the_rest: "off",
      spelling: "on",
      fix_typos: "on",
      complete_words: "on",
      complete_phrases: "on",
      complete_pinyin: "on",
      english: "british",
      emoji_skin_tone: "none",
      at_hand_remember: "on",
      screenshots_to_cloud: "off",
      captures_copy: "on",
    });
  });

  it("Always copy captures is on unless the vault set it off (6 December 2026)", () => {
    put("version: 1\n");
    expect(readSettings(new Vault(vaultDir)).settings.captures_copy).toBe("on");
    put("version: 1\ncaptures_copy: off\n");
    expect(readSettings(new Vault(vaultDir)).settings.captures_copy).toBe("off");
    put("version: 1\ncaptures_copy: on\n");
    expect(readSettings(new Vault(vaultDir)).settings.captures_copy).toBe("on");
  });

  it("reads the theme, and falls back to the Mac's for one that makes no sense", () => {
    put("version: 1\ntheme: dark\n");
    expect(readSettings(new Vault(vaultDir)).settings.theme).toBe("dark");
    put("version: 1\ntheme: purple\n");
    const r = readSettings(new Vault(vaultDir));
    expect(r.settings.theme).toBe("system");
    expect(r.problems.join(" ")).toMatch(/theme.*makes no sense/);
  });

  it("reads dim_the_rest as written by hand, off when missing, and refuses what makes no sense", () => {
    put("version: 1\n");
    expect(readSettings(new Vault(vaultDir)).settings.dim_the_rest).toBe("off");
    put("version: 1\ndim_the_rest: on\n");
    expect(readSettings(new Vault(vaultDir)).settings.dim_the_rest).toBe("on");
    put("version: 1\ndim_the_rest: true\nnotifications: false\n");
    const b = readSettings(new Vault(vaultDir));
    expect(b.settings.dim_the_rest).toBe("on");
    expect(b.settings.notifications).toBe("off");
    expect(b.problems).toEqual([]);
    put("version: 1\ndim_the_rest: sometimes\n");
    const r = readSettings(new Vault(vaultDir));
    expect(r.settings.dim_the_rest).toBe("off");
    expect(r.problems.join(" ")).toMatch(/dim_the_rest.*makes no sense/);
  });

  it("says a mistake in plain words: the values it can take, or nothing more", () => {
    put("version: 1\ntheme: purple\nspelling: maybe\nprivate_tags: health\n");
    expect(readSettings(new Vault(vaultDir)).problems).toEqual([
      '"theme" makes no sense as written (it can be system, light or dark); the usual value is used until it is fixed.',
      '"spelling" makes no sense as written (it can be on or off); the usual value is used until it is fixed.',
      '"private_tags" makes no sense as written; the usual value is used until it is fixed.',
    ]);
    put(
      "version: 2\nquiet_hours: 22-07\nmorning_notice: 19:00\nmigrations:\n  - {id: 0000-0000, label: a, source: 0123456789abcdef, at: 1, files: 1, from: nowhere}\n",
    );
    expect(readSettings(new Vault(vaultDir)).problems).toEqual([
      '"version" makes no sense as written (it can only be 1); the usual value is used until it is fixed.',
      '"quiet_hours" makes no sense as written (it can be off, or hours such as 22:00-07:30); the usual value is used until it is fixed.',
      '"morning_notice" makes no sense as written (it can be off, or a time before 18:00 such as 09:00); the usual value is used until it is fixed.',
      '"migrations" makes no sense as written; the usual value is used until it is fixed.',
    ]);
    expect(() => checkSetting("theme", "purple")).toThrow(
      '"theme" cannot be "purple": it can be system, light or dark.',
    );
    expect(() => checkSetting("private_tags", "health")).toThrow(
      '"private_tags" cannot be "health".',
    );
  });

  it("reports what makes no sense, uses the usual value, and never changes the file", () => {
    const text = "# mine\nversion: 1\nprivate_tags: health\ncolour: blue\n";
    put(text);
    const r = readSettings(new Vault(vaultDir));
    expect(r.settings.private_tags).toEqual([]);
    expect(r.problems).toHaveLength(2);
    expect(r.problems.join(" ")).toMatch(/private_tags.*makes no sense/);
    expect(r.problems.join(" ")).toMatch(/colour.*not a setting/);
    expect(file()).toBe(text);
  });

  it("passes over a setting Pompom no longer keeps, in silence, and leaves it in the file", () => {
    // echoes_by_meaning: the Settings row the user dropped on 25 November 2026.
    const text = "version: 1\nechoes_by_meaning: off\n";
    put(text);
    const r = readSettings(new Vault(vaultDir));
    expect(r.problems).toEqual([]);
    expect(r.settings).not.toHaveProperty("echoes_by_meaning");
    expect(file()).toBe(text);
  });

  it("reports a file that does not parse, and a missing file", () => {
    put("version: [1\n");
    expect(readSettings(new Vault(vaultDir)).problems[0]).toMatch(/could not be read/);
    // Where it went wrong, said in a sentence of its own, not ending on the parser's colon.
    put("theme: dark\nfoo: : bar\n");
    const said = readSettings(new Vault(vaultDir)).problems[0] ?? "";
    expect(said).toMatch(/at line 2, column \d+\)/);
    expect(said).not.toMatch(/:\)/);
    rmSync(join(vaultDir, SETTINGS_FILE));
    expect(readSettings(new Vault(vaultDir)).problems[0]).toMatch(/missing/);
  });
});

describe("changing settings", () => {
  it("changes one setting and keeps comments, order and unknown settings", () => {
    put("# Pompom vault settings\nversion: 1\ncolour: blue # mine\n");
    const w = new VaultWriter(new Vault(vaultDir), join(dir, "cache"));
    setSetting(w, "private_tags", ["health"], { author: "you" });
    const text = file();
    expect(text).toContain("# Pompom vault settings");
    expect(text).toContain("colour: blue # mine");
    expect(parse(text).private_tags).toEqual(["health"]);
    expect(w.records.versions(SETTINGS_FILE)).toHaveLength(1);
    w.close();
  });

  it("refuses a value that makes no sense, and an edit made meanwhile", () => {
    put("version: 1\n");
    const w = new VaultWriter(new Vault(vaultDir), join(dir, "cache"));
    expect(() => setSetting(w, "private_tags", "health", { author: "you" })).toThrow(/cannot be/);
    expect(() =>
      setSetting(w, "private_tags", ["x"], { author: "you", expected: "0".repeat(64) }),
    ).toThrow(WriteConflict);
    expect(file()).toBe("version: 1\n");
    w.close();
  });

  it("gives a vault an id once, and keeps it", () => {
    put("# settings\nversion: 1\n");
    const w = new VaultWriter(new Vault(vaultDir), join(dir, "cache"));
    const id = ensureVaultId(w);
    expect(id).toMatch(/^[0-9a-z]{16}$/);
    expect(ensureVaultId(w)).toBe(id);
    expect(file()).toContain("# settings");
    w.close();
  });
});

describe("ids", () => {
  it("are made from an alphabet without look-alike letters", () => {
    for (let i = 0; i < 200; i++) {
      expect(noteId()).toMatch(/^[0-9a-hjkmnp-tv-z]{10}$/);
      expect(vaultId()).toMatch(/^[0-9a-hjkmnp-tv-z]{16}$/);
    }
  });

  it("add an id to a note's properties, keeping what is there", () => {
    expect(withNoteId("Hello", "abc").text).toBe("---\nid: abc\n---\n\nHello");
    expect(withNoteId("---\ntags: [a] # mine\n---\nHello", "abc").text).toBe(
      "---\nid: abc\ntags: [a] # mine\n---\nHello",
    );
    expect(withNoteId("---\n---\nHello", "abc").text).toBe("---\nid: abc\n---\nHello");
    // Nothing goes above properties no line closes, a private tag among them (Stream C's reading).
    for (const yaml of [
      '{"id":1,"tags":["a"]}',
      '{"draft":true,"tags":["a"]}',
      "&a !!str tags: [a]",
    ])
      expect(withNoteId(`---\n${yaml}\n\nHi`, "abc")).toEqual({
        text: `---\n${yaml}\n\nHi`,
        id: "",
      });
    // An id that is no text is left: a second id line would make the block unreadable.
    for (const t of [
      "\uFEFF---\nid: 123\nscreenshot: true\n---\nHi",
      "---\nid:\ntags: [a]\n---\nHi",
    ])
      expect(withNoteId(t, "abc")).toEqual({ text: t, id: "" });
    expect(withNoteId("---\r\ntags: a\r\n---\r\nHi", "abc").text).toBe(
      "---\r\nid: abc\r\ntags: a\r\n---\r\nHi",
    );
    expect(withNoteId("---\nid: keep\n---\nHi", "abc")).toEqual({
      text: "---\nid: keep\n---\nHi",
      id: "keep",
    });
    expect(() => withNoteId("---\n- a\n---\nHi")).toThrow(/properties/);
  });
});

it("writes a setting into an empty settings file in block style", () => {
  put("");
  const w = new VaultWriter(new Vault(vaultDir), join(dir, "cache"));
  setSetting(w, "private_tags", ["health"], { author: "you" });
  expect(file()).toBe("private_tags:\n  - health\n");
  w.close();
});

describe("the vault id", () => {
  it("is made only when missing; one written wrong is reported, never replaced", async () => {
    const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { Vault } = await import("./vault.ts");
    const { VaultWriter } = await import("../write/writer.ts");
    const { ensureVaultId } = await import("./settings.ts");
    const dir = mkdtempSync(join(tmpdir(), "pompom-vaultid-"));
    try {
      writeFileSync(join(dir, "pompom.yaml"), "version: 1\nid: not-a-good-id\n");
      const w = new VaultWriter(new Vault(dir), `${dir}-cache`);
      expect(() => ensureVaultId(w)).toThrow(/Put back the id it had/);
      expect(readFileSync(join(dir, "pompom.yaml"), "utf8")).toBe(
        "version: 1\nid: not-a-good-id\n",
      );
      writeFileSync(join(dir, "pompom.yaml"), "version: 1\n");
      expect(ensureVaultId(w)).toMatch(/^[0-9a-z]{16}$/);
      w.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(`${dir}-cache`, { recursive: true, force: true });
    }
  });
});
