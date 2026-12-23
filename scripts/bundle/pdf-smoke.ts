// A bundle reads a PDF (capture step 4, packaging): in a fresh home and vault, the bundle's own
// command captures a two-page PDF, reads its text in the PDF process and draws its first page with
// the canvas's native part for this system, as a friend's Pompom would; then the testkit's mixed
// paper, Chinese in a font not in the PDF (its CMaps and fonts from pdf.js's folder, drawn through
// Pompom's own canvas factory), and the home folder's name has a space in it. Run by the release
// workflow on each system after the bundle is built, and by hand on a bundle folder.
//
//   pnpm exec tsx --conditions=source scripts/bundle/pdf-smoke.ts build/bundle/pompom-<version>-<target>
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { makePdf, paperPdf } from "@pompom/testkit";

const bundle = process.argv[2] ? resolve(process.argv[2]) : undefined;
if (!bundle) throw new Error("Give the bundle's folder.");
const windows = process.platform === "win32";
// A space and other letters in the folder's name, as "Application Support" and a person's own have.
const home = mkdtempSync(join(tmpdir(), "pompom pdf smoke 中-"));
try {
  const vault = join(home, "Notes");
  mkdirSync(vault);
  const pdf = join(home, "smoke.pdf");
  writeFileSync(
    pdf,
    makePdf({
      info: { Title: "Smoke test" },
      pages: [
        { lines: ["Grasp success rises with chunk length."] },
        { lines: ["Page two words."] },
      ],
    }),
  );
  // Nothing of this computer's: its own home, no variables but the system's own.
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
  pompom("init", vault, "--no-service", "--no-open", "--json");
  const submitted = JSON.parse(
    pompom("capture", "submit", "--from", pdf, "--vault", vault, "--json"),
  );
  const id = submitted.id as string;
  const shown = JSON.parse(pompom("capture", "show", id, "--vault", vault, "--json"));
  const problems: string[] = [];
  if (shown.pages !== 2) problems.push(`pages: ${shown.pages}, not 2`);
  if (!String(shown.text).includes("Grasp success rises with chunk length"))
    problems.push("the first page's text was not read");
  if (!shown.picture || shown.picture.width !== 1440)
    problems.push(`no first page's picture 1,440 wide: ${JSON.stringify(shown.picture)}`);
  if (shown.privacy !== "clear") problems.push(`privacy ${shown.privacy}: ${shown.reasons}`);
  const paper = join(home, "paper.pdf");
  writeFileSync(paper, paperPdf());
  const mixed = JSON.parse(pompom("capture", "submit", "--from", paper, "--vault", vault, "--json"))
    .id as string;
  const seen = JSON.parse(pompom("capture", "show", mixed, "--vault", vault, "--json"));
  if (seen.pages !== 24) problems.push(`paper pages: ${seen.pages}, not 24`);
  if (!String(seen.text).includes("我们研究动作分块"))
    problems.push("the paper's Chinese text was not read");
  if (!seen.picture || seen.picture.width !== 1440)
    problems.push(`no picture of the paper's first page: ${JSON.stringify(seen.picture)}`);
  if (problems.length) throw new Error(`The bundle did not read the PDF:\n${problems.join("\n")}`);
  console.log(
    `The bundle read a PDF: 2 pages, its text, its first page drawn ${shown.picture.width}x${shown.picture.height}; and the 24-page mixed paper, Chinese and its picture.`,
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}
