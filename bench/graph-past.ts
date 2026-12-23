// How long the time slider's reading of history takes, on a generated vault with a long generated
// history: a first commit of every note, then one commit per edit, each adding a link (some also
// renaming a note, some deleting one). The plan's target is under a minute per 10,000 commits.
// Writes only to the system temp folder. Usage: pnpm bench:graph-past [notes] [commits]
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, Vault } from "@pompom/core";
import { generateVault } from "@pompom/testkit";
import { PastGraph } from "../packages/core/src/graph/past.ts";

const notes = Number(process.argv[2] ?? 10_000);
const commits = Number(process.argv[3] ?? 20_000);
const work = mkdtempSync(join(tmpdir(), "pompom-bench-past-"));
const root = join(work, "vault");
const cache = join(work, "cache");

try {
  generateVault({ out: root, notes, seed: 1 });
  const paths = new Vault(root).notes().map((f) => f.path);
  const text = new Map(paths.map((p) => [p, readFileSync(join(root, p), "utf8")]));
  const name = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/, "");
  // The history as one fast-import stream.
  let seed = 7;
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % n;
  };
  const parts: string[] = [];
  const data = (s: string) => `data ${Buffer.byteLength(s)}\n${s}\n`;
  const T = 1_700_000_000;
  const commit = (i: number, ops: string) =>
    parts.push(
      `commit refs/heads/main\ncommitter You <a@pompom.invalid> ${T + i * 600} +0000\n${data(`edit ${i}`)}${ops}`,
    );
  commit(0, [...text].map(([p, t]) => `M 100644 inline ${p}\n${data(t)}`).join(""));
  const alive = [...paths];
  for (let i = 1; i <= commits; i++) {
    const p = alive[rand(alive.length)] as string;
    const to = alive[rand(alive.length)] as string;
    const roll = rand(100);
    if (roll < 3 && alive.length > 10) {
      // A rename.
      const next = p.replace(/\.md$/, ` ${i}.md`);
      const t = text.get(p) as string;
      text.delete(p);
      text.set(next, t);
      alive[alive.indexOf(p)] = next;
      commit(i, `D ${p}\nM 100644 inline ${next}\n${data(t)}`);
    } else if (roll < 4 && alive.length > 10) {
      text.delete(p);
      alive.splice(alive.indexOf(p), 1);
      commit(i, `D ${p}\n`);
    } else {
      const t = `${text.get(p)}\nSee [[${name(to)}]] (${i}).\n`;
      text.set(p, t);
      commit(i, `M 100644 inline ${p}\n${data(t)}`);
    }
  }
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  let t = performance.now();
  execFileSync("git", ["-C", root, "fast-import", "--quiet"], {
    input: parts.join(""),
    maxBuffer: 1 << 30,
  });
  // Git's index as the last commit has it, so the commits below change nothing else.
  execFileSync("git", ["-C", root, "reset", "-q"]);
  console.log(
    `${notes.toLocaleString()} notes, ${commits.toLocaleString()} commits: history made in ${((performance.now() - t) / 1000).toFixed(1)} s`,
  );
  const ctx = new Context({ vault: root, cacheDir: cache });
  const past = new PastGraph(cache);
  t = performance.now();
  const r = await past.sync(ctx.history(), { hidden: () => new Set() });
  const took = (performance.now() - t) / 1000;
  console.log(
    `  read ${r.read.toLocaleString()} commits in ${took.toFixed(1)} s (${((took / Math.max(1, r.read - 1)) * 10_000).toFixed(1)} s per 10,000 after the first)`,
  );
  // Reading one more commit.
  execFileSync("git", ["-C", root, "commit", "-q", "--allow-empty", "-m", "one more"], {
    env: { ...process.env, GIT_AUTHOR_NAME: "You", GIT_AUTHOR_EMAIL: "a@pompom.invalid", GIT_COMMITTER_NAME: "You", GIT_COMMITTER_EMAIL: "a@pompom.invalid" },
  });
  t = performance.now();
  await past.sync(ctx.history(), { hidden: () => new Set(), now: Date.now() + 3_600_000 });
  console.log(`  one more commit                ${(performance.now() - t).toFixed(0)} ms`);
  const days = [0.1, 0.5, 0.9].map((f) => T * 1000 + f * commits * 600_000);
  for (const d of days) {
    t = performance.now();
    const day = past.day(past.seqAt(d), () => false);
    console.log(
      `  a day (${day.notes.length.toLocaleString()} notes, ${day.links.length.toLocaleString()} links)  ${(performance.now() - t).toFixed(0)} ms`,
    );
  }
  // As if every version had a record calling it public, for outside routes' candidates.
  past.db.exec("update notes set p = 'public'");
  execFileSync("git", ["-C", root, "commit", "-q", "--allow-empty", "-m", "and one more"], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "You",
      GIT_AUTHOR_EMAIL: "a@pompom.invalid",
      GIT_COMMITTER_NAME: "You",
      GIT_COMMITTER_EMAIL: "a@pompom.invalid",
    },
  });
  t = performance.now();
  await past.sync(ctx.history(), { hidden: () => new Set(), now: Date.now() + 3_600_000 });
  console.log(`  marking outside routes' candidates  ${(performance.now() - t).toFixed(0)} ms`);
  t = performance.now();
  const c = past.candidates();
  console.log(
    `  outside routes' candidates (${c.notes.length.toLocaleString()} versions)  ${(performance.now() - t).toFixed(0)} ms`,
  );
  past.close();
  ctx.close();
} finally {
  rmSync(work, { recursive: true, force: true });
}
