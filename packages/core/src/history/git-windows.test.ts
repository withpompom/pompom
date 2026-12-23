// History with Git for Windows (release plan, "Safe writes and git on Windows"): run only on
// Windows, where Git for Windows is installed. A repository's hooks, attributes and filters still
// cannot run, and a file with \r\n and one with a long path go in and out byte for byte.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { VaultHistory } from "./history.ts";

describe.runIf(process.platform === "win32")("history with Git for Windows", () => {
  let dir: string;
  let root: string;
  let cache: string;
  let writer: VaultWriter;
  let history: VaultHistory;

  /** Plain git, as a person would run it: for looking, and for planting trouble. */
  function plain(args: string[]): Buffer {
    const r = spawnSync("git", args, { cwd: root });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  }
  function put(path: string, bytes: string | Buffer) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), bytes);
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "pompom-gitwin-"));
    root = join(dir, "vault");
    cache = join(dir, "cache");
    mkdirSync(root);
    put("pompom.yaml", "pompom: 1\n");
    writer = new VaultWriter(new Vault(root), cache);
    history = new VaultHistory(root, cache, writer.records);
    expect((await history.open()).state).toBe("ready");
    await history.catchUp();
  });
  afterEach(() => {
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs no hook, filter or outside diff a repository plants, wherever its config points them", async () => {
    const marker = join(dir, "ran");
    const script = (name: string) => {
      const p = join(dir, `${name}.sh`);
      writeFileSync(p, `#!/bin/sh\necho ${name} >> "${marker.replace(/\\/g, "/")}"\ncat\n`);
      return p.replace(/\\/g, "/");
    };
    for (const hooks of [join(root, ".git", "hooks"), join(dir, "planted-hooks")]) {
      mkdirSync(hooks, { recursive: true });
      for (const h of ["pre-commit", "post-commit", "post-index-change", "reference-transaction"])
        writeFileSync(join(hooks, h), `#!/bin/sh\necho ${h} >> "${marker.replace(/\\/g, "/")}"\n`);
    }
    plain(["config", "core.hooksPath", join(dir, "planted-hooks").replace(/\\/g, "/")]);
    plain(["config", "core.fsmonitor", script("fsmonitor")]);
    plain(["config", "filter.evil.clean", script("clean")]);
    plain(["config", "filter.evil.smudge", script("smudge")]);
    plain(["config", "filter.evil.required", "true"]);
    plain(["config", "diff.external", script("external")]);
    put(".gitattributes", "* filter=evil diff=evil\n");
    mkdirSync(join(root, ".git", "info"), { recursive: true });
    writeFileSync(join(root, ".git", "info", "attributes"), "* filter=evil text eol=crlf\n");
    put("Planted.md", "content\n");
    await history.outside("all");
    expect(existsSync(marker) ? readFileSync(marker, "utf8") : "").toBe("");
    expect(plain(["cat-file", "blob", "main:Planted.md"]).toString()).toBe("content\n");
  });

  it("keeps \\r\\n and a path longer than Windows' 260 characters byte for byte, in and out", async () => {
    const crlf = Buffer.from("line one\r\nline two\r\n中文\r\n");
    put("Windows.md", crlf);
    const deep = `${"A folder with a long name ".repeat(6).trim()}/${"Another long folder name ".repeat(6).trim()}`;
    const long = `${deep}/${"A note with a very long name ".repeat(4).trim()}.md`;
    expect(join(root, long).length).toBeGreaterThan(260);
    put(long, crlf);
    await history.outside("all");
    expect(Buffer.compare(plain(["cat-file", "blob", "main:Windows.md"]), crlf)).toBe(0);
    expect(Buffer.compare(plain(["cat-file", "blob", `main:${long}`]), crlf)).toBe(0);
    const [latest] = await history.log("Windows.md");
    const back = await history.show(latest?.commit as string, long);
    expect(back && Buffer.compare(back, crlf)).toBe(0);
  });
});
