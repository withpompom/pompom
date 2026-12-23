// The `pompom` command a Mac or Linux package ships (scripts/bundle/launcher.ts), run for real with
// a stand-in Node.
import { execFile, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixLauncher } from "../scripts/bundle/launcher.ts";

describe.skipIf(process.platform === "win32")(
  "the pompom command of a Mac or Linux package",
  () => {
    let dir: string;
    const script = () => join(dir, "bin/pompom");
    const made = () => join(dir, "ran");
    const env = { PATH: "/usr/bin:/bin", HOME: "/nowhere" };

    beforeEach(() => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "pompom-launcher-")));
      for (const f of ["bin", "libexec", "lib"]) mkdirSync(join(dir, f));
      writeFileSync(script(), posixLauncher("1.2.3", "NODE_OPTIONS"));
      chmodSync(script(), 0o755);
      writeFileSync(join(dir, "lib/main.js"), "");
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    const node = (body: string) => {
      writeFileSync(join(dir, "libexec/node"), `#!/bin/sh\n${body}\n`);
      chmodSync(join(dir, "libexec/node"), 0o755);
    };
    /** As an updater asks: its pipe read to the end. */
    const ask = (args = ["version"]) =>
      new Promise<{ code: number; out: string; err: string; ms: number }>((done) => {
        const t = Date.now();
        execFile(script(), args, { env, timeout: 10_000, encoding: "utf8" }, (e, out, err) =>
          done({ code: e ? ((e.code as number) ?? -1) : 0, out, err, ms: Date.now() - t }),
        );
      });

    it("answers with Node's own answer", async () => {
      node("echo 1.2.3");
      const r = await ask();
      expect(r).toMatchObject({ code: 0, out: "1.2.3\n" });
      expect(r.ms).toBeLessThan(3000);
    });

    it("passes on Node's own failure", async () => {
      node("exit 3");
      const r = await ask();
      expect(r.code).toBe(3);
      expect(r.out).toBe("");
    });

    it("anything else goes straight to Node, with its output", () => {
      node('echo "said $2 $3"');
      const r = spawnSync(script(), ["version", "--check"], { env, encoding: "utf8" });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("said version --check\n");
    });

    it("clears what would change how Node runs, for the question too", async () => {
      node(`echo "[$NODE_OPTIONS]" > '${made()}'`);
      await new Promise<void>((done) => {
        execFile(script(), ["version"], { env: { ...env, NODE_OPTIONS: "--x" } }, () => done());
      });
      expect(spawnSync("cat", [made()], { encoding: "utf8" }).stdout).toBe("[]\n");
    });

    it("works when reached through a link", () => {
      node("echo 1.2.3");
      const link = join(dir, "link");
      spawnSync("ln", ["-s", script(), link]);
      const r = spawnSync(link, ["version"], { env, encoding: "utf8" });
      expect(r.stdout).toBe("1.2.3\n");
    });
  },
);
