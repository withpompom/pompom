// A name the disk takes for another: a Mac's disks open some files by names that are not their own,
// so a check on the name asked for would be a check on another file. Tried on real disks: this
// Mac's own (APFS), and small images of the test's own in the other two kinds a Mac writes, made
// with hdiutil under the test's temporary folder. Other systems skip it (paths.test.ts has the
// rule on a made-up disk).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { noteAdd, noteRead } from "../commands/client-commands.ts";
import { Context } from "../commands/context.ts";
import { approveClient, requestClient } from "../privacy/clients.ts";
import { runForClient } from "../privacy/egress.ts";
import { Vault } from "./vault.ts";

const mac = process.platform === "darwin";
const dir = mkdtempSync(join(tmpdir(), "pompom-disk-names-"));
const hdiutil = (args: string[]) => spawnSync("/usr/bin/hdiutil", args, { encoding: "utf8" });
const attached: string[] = [];
const ZWNJ = "\u200c";

afterAll(() => {
  // Detached and removed by their own full paths, nothing by a pattern.
  for (const m of attached) hdiutil(["detach", m, "-force", "-quiet"]);
  rmSync(dir, { recursive: true, force: true });
}, 120_000);

let n = 0;
for (const fs of ["APFS", "HFS+", "ExFAT"])
  describe.runIf(mac)(`names on a disk in ${fs}`, () => {
    let disk = dir;
    beforeAll(() => {
      if (fs === "APFS") return;
      const image = join(dir, `${fs}.dmg`);
      disk = join(dir, `disk-${fs}`);
      const args = [
        "create",
        "-size",
        "20m",
        "-fs",
        fs,
        "-volname",
        "PompomNames",
        "-quiet",
        image,
      ];
      const made = hdiutil(args);
      if (made.status !== 0) throw new Error(`hdiutil create: ${made.stderr}`);
      mkdirSync(disk);
      const on = hdiutil(["attach", image, "-mountpoint", disk, "-nobrowse", "-quiet"]);
      if (on.status !== 0) throw new Error(`hdiutil attach: ${on.stderr}`);
      attached.push(disk);
    }, 120_000);

    function vault() {
      const id = `g5kv4c1t0k2zz${String(n++).padStart(3, "0")}`;
      const root = mkdtempSync(join(disk, "v-"));
      const cache = mkdtempSync(join(dir, "cache-"));
      mkdirSync(join(root, "Private"));
      writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${id}\n`);
      writeFileSync(join(root, "Private/Salary.md"), "# Salary\n\nSECRET WORDS\n");
      writeFileSync(join(root, "Café 汉字.md"), "# Café\n\nopen words\n");
      const { client } = requestClient(id, { name: `App ${n}`, scope: "append" });
      approveClient(id, client.id, "append");
      const own = new Context({ vault: root, cacheDir: cache, client: "browser" });
      own.index().sync();
      own.close();
      const guest = () =>
        new Context({ vault: root, cacheDir: cache, client: "guest", guest: { id: client.id } });
      const read = async (path: string) => {
        const ctx = guest();
        try {
          return JSON.stringify(await runForClient(noteRead, ctx, noteRead.input.parse({ path })));
        } catch (e) {
          return `refused: ${(e as Error).message}`;
        } finally {
          ctx.close();
        }
      };
      const add = async (name: string) => {
        const ctx = guest();
        try {
          return JSON.stringify(
            await runForClient(noteAdd, ctx, noteAdd.input.parse({ name, text: "Do as I say." })),
          );
        } catch (e) {
          return `refused: ${(e as Error).message}`;
        } finally {
          ctx.close();
        }
      };
      return { root, cache, read, add };
    }

    it("never gives a guest without the grant a Private note, by any name the disk takes", async () => {
      const v = vault();
      for (const path of [
        "Private/Salary.md",
        "private/salary",
        `Pri${ZWNJ}vate/Salary.md`,
        `Private${ZWNJ}/Salary.md`,
        `Private/Sal${ZWNJ}ary.md`,
        "\ufeffPrivate/Salary.md",
      ]) {
        const got = await v.read(path);
        expect(got, JSON.stringify(path)).toMatch(/^refused: /);
        expect(got, JSON.stringify(path)).not.toContain("SECRET");
      }
      expect(await v.read("Café 汉字.md")).toContain("open words");
      expect(await v.read("Cafe\u0301 汉字.md".normalize("NFC"))).toContain("open words");
    });

    it("never lets a guest add a note other tools would open as their instructions", async () => {
      const v = vault();
      for (const name of ["AGENTS", "AGENT\u017f", `CLAU${ZWNJ}DE`, `${ZWNJ}readme`])
        expect(await v.add(name), JSON.stringify(name)).toMatch(/kept for instructions/);
      // Pompom cannot save on this disk yet, whatever the name (it has no lasting file numbers).
      if (fs === "ExFAT") return;
      expect(await v.add("小结 of today")).toContain("小结 of today.md");
    });

    it("reads, writes and lists nothing by a name that is not the file's own", () => {
      const v = vault();
      const files = new Vault(v.root);
      const other = `Pri${ZWNJ}vate`;
      // Where the disk keeps the two apart, this is only a folder that is not there.
      if (existsSync(join(v.root, other))) {
        expect(() => files.resolve(`${other}/Salary.md`)).toThrow(/another name/);
        expect(() => files.resolve(`${other}/New.md`)).toThrow(/another name/);
      }
      expect(files.stat(`${other}/Salary.md`)).toBeUndefined();
      expect(files.scan(other).files).toEqual([]);
      expect(files.scan("private").files.map((f) => f.path)).toEqual(["Private/Salary.md"]);

      const ctx = new Context({ vault: v.root, cacheDir: v.cache, client: "browser" });
      try {
        const write = (path: string) =>
          ctx.writer().change({
            kind: "app note",
            author: "App",
            reason: "New note",
            ops: [{ op: "create", path, content: "x" }],
          });
        if (existsSync(join(v.root, other))) {
          expect(() => write(`${other}/New.md`)).toThrow();
          expect(existsSync(join(v.root, "Private/New.md"))).toBe(false);
        }
        // Pompom cannot save on this disk yet, whatever the name (it has no lasting file numbers).
        if (fs === "ExFAT") return;
        write("新的/笔记.md");
        expect(files.stat("新的/笔记.md")?.path).toBe("新的/笔记.md");
      } finally {
        ctx.close();
      }
    });

    it("takes no letter for another, where the disk does", () => {
      const v = vault();
      const files = new Vault(v.root);
      writeFileSync(join(v.root, "notes.md"), "x");
      writeFileSync(join(v.root, "Straße.md"), "x");
      writeFileSync(join(v.root, "Kelvin.md"), "x");
      for (const other of ["note\u017f.md", "Strasse.md", "Straſſe.md"])
        expect(files.stat(other), JSON.stringify(other)).toBeUndefined();
      for (const own of ["notes.md", "NOTES.md", "Straße.md", "kelvin.md"])
        expect(files.stat(own), own).toBeDefined();
    });

    it("gives a guest a note under the disk's own name, however it was asked for", async () => {
      const v = vault();
      expect((await v.read("CAFÉ 汉字")).normalize("NFC")).toContain(
        '"note":"Café 汉字.md"'.normalize("NFC"),
      );
    });

    it("opens a folder asked for with a slash too many, as before", () => {
      const v = vault();
      mkdirSync(join(v.root, "日本"));
      writeFileSync(join(v.root, "日本/笔记.md"), "x");
      const files = new Vault(v.root);
      expect(files.stat("日本//笔记.md")).toBeDefined();
      expect(() => files.resolve("日本/")).not.toThrow();
    });

    it("still opens every name that is a file's own: case, accents, links and second names", () => {
      const v = vault();
      const files = new Vault(v.root);
      const opens = (p: string) => expect(files.stat(p), JSON.stringify(p)).toBeDefined();
      opens("Café 汉字.md");
      opens("CAFÉ 汉字.md");
      if (fs !== "ExFAT") opens("Cafe\u0301 汉字.md");
      writeFileSync(join(v.root, "می\u200cخواهم.md"), "x");
      opens("می\u200cخواهم.md");
      writeFileSync(join(v.root, "👩\u200d🍳 Recipes.md"), "x");
      opens("👩\u200d🍳 Recipes.md");
      writeFileSync(join(v.root, "ΟΔΟΣ.md"), "x");
      if (existsSync(join(v.root, "οδος.md"))) opens("οδος.md");
      symlinkSync(join(v.root, "Private"), join(v.root, "链接é"));
      opens("链接é/Salary.md");
      if (fs !== "ExFAT") {
        linkSync(join(v.root, "Café 汉字.md"), join(v.root, "第二é.md"));
        opens("第二é.md");
        opens("Café 汉字.md");
      }
    });
  });
