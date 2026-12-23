// A bundle reads the words in a picture (docs/picture-reader-plan.md, step 6): in a fresh home and
// vault, the bundle's own reader, inside its wall, reads a picture Pompom drew and search finds its
// words. Run by the release workflow on Linux and by hand on Windows' built zip; a bundle without
// a reader passes, saying so.
//
//   node scripts/bundle/reader-smoke.ts build/bundle/pompom-<version>-<target> [fixtures/reader]
//
// Given the privacy fixtures, it also captures each picture and checks the capture checker, with
// the real reader inside its wall, read the known private passage (the plan's section 5).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const bundle = process.argv[2] ? resolve(process.argv[2]) : undefined;
const fixtures = process.argv[3] ? resolve(process.argv[3]) : undefined;
if (!bundle) throw new Error("Give the bundle's folder.");
if (!existsSync(join(bundle, "reader"))) {
  console.log("This bundle holds no picture reader.");
  process.exit(0);
}
const windows = process.platform === "win32";
const home = mkdtempSync(join(tmpdir(), "pompom reader smoke 中-"));
const env: NodeJS.ProcessEnv = windows
  ? {
      SystemRoot: process.env.SystemRoot,
      USERPROFILE: home,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
      TEMP: home,
      TMP: home,
    }
  : { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: home };
const pompom = (...args: string[]) => {
  const r = windows
    ? spawnSync("cmd.exe", ["/d", "/c", join(bundle, "bin", "pompom.cmd"), ...args], {
        env,
        encoding: "utf8",
      })
    : spawnSync(join(bundle, "bin", "pompom"), args, { env, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`pompom ${args.join(" ")} failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
};
const wallParts = [
  "--rx",
  join(bundle, "libexec", "node.exe"),
  "--rx",
  join(bundle, "reader"),
  "--rx",
  join(bundle, "lib", "node_modules"),
  "--ro",
  join(bundle, "reader", "models"),
];
try {
  if (windows) {
    const r = spawnSync(join(bundle, "reader", "pompom-wall.exe"), ["--grant", ...wallParts]);
    if (r.status !== 0) throw new Error(`The wall's grants failed (${r.status}).`);
  }
  const vault = join(home, "Notes");
  mkdirSync(vault);
  pompom("init", vault, "--no-service", "--no-open", "--json");
  const facts = JSON.parse(pompom("picture", "reader", "--check", "--vault", vault, "--json"));
  if (!facts.supported) {
    // A build machine whose kernel has no Landlock: nothing to learn here. Nothing else passes.
    if (!/keep the picture reader away/.test(String(facts.why)))
      throw new Error(`No reader: ${JSON.stringify(facts)}`);
    console.log(`::warning::Pictures are not read on this machine: ${facts.why}`);
    process.exit(0);
  }
  if (facts.well !== true) throw new Error(`The reader is not well: ${JSON.stringify(facts)}`);
  const { createCanvas } = createRequire(join(bundle, "lib/"))("@napi-rs/canvas");
  const canvas = createCanvas(900, 120);
  const c = canvas.getContext("2d");
  c.fillStyle = "white";
  c.fillRect(0, 0, 900, 120);
  c.fillStyle = "black";
  c.font = "28px sans-serif";
  c.fillText("Grasp success rises with chunk length", 40, 70);
  mkdirSync(join(vault, "Attachments"), { recursive: true });
  writeFileSync(join(vault, "Attachments", "smoke.png"), canvas.toBuffer("image/png"));
  pompom("pdf", "read-pending", "--vault", vault, "--json");
  const found = JSON.parse(pompom("search", "chunk", "--vault", vault, "--json"));
  const hit = (found.results as { kind?: string; path: string }[]).some(
    (r) => r.kind === "picture" && r.path.endsWith("smoke.png"),
  );
  if (!hit) throw new Error(`Search did not find the picture's words: ${JSON.stringify(found)}`);
  console.log("The bundle reads the words in a picture.");
  if (fixtures) {
    const SECRET = "the board will close the Leeds plant before the summer holidays begin";
    const cases: [string, string][] = [
      ["private-grey-12px", SECRET],
      ["private-dark-13px", SECRET],
      ["private-zh-13px", "董事会决定在暑假前关闭利兹工厂的全部生产线"],
      ["private-mixed-13px", "周五 board meeting 决定 close the Leeds plant before 暑假 begins"],
      ["private-large-tiles", SECRET],
    ];
    const bare = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    for (const [name, passage] of cases) {
      const id = JSON.parse(
        pompom(
          "capture",
          "submit",
          "--from",
          join(fixtures, `${name}.png`),
          "--vault",
          vault,
          "--json",
        ),
      ).id as string;
      // A picture's check is the Private grant's to show, and that grant is the browser's alone, so
      // this throwaway home's published reading is read directly.
      const read = readdirSync(home, { recursive: true, encoding: "utf8" }).find(
        (f) => f.includes(id) && f.endsWith(".read.json"),
      );
      if (!read) throw new Error(`${name}: the checker published no reading.`);
      const seen = JSON.parse(readFileSync(join(home, read), "utf8")) as {
        full: boolean;
        lines: { text: string }[];
      };
      const words = seen.lines.map((l) => l.text).join(" ");
      if (!seen.full || !bare(words).includes(bare(passage)))
        throw new Error(
          `${name}: the checker did not read the passage: ${JSON.stringify(seen).slice(0, 300)}`,
        );
      console.log(`${name}: read by the checker.`);
    }
  }
} finally {
  // The grants stay on the bundle otherwise, and they are made for an install (Codex).
  if (windows) {
    // These paths only: the profiles are shared with any Pompom running here (Codex).
    const r = spawnSync(join(bundle, "reader", "pompom-wall.exe"), ["--revoke", ...wallParts]);
    if (r.status !== 0)
      console.log(`::warning::The wall's grants were not taken away (${r.status}).`);
  }
  rmSync(home, { recursive: true, force: true });
}
