// Serve a fresh copy of the sample vault, so you can try Pompom, edits included, without touching
// the test fixtures. Each run starts from a clean copy. Ctrl-C stops it.
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../apps/cli/src/cli.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-try-"));
const vault = join(work, "vault");
cpSync(join(import.meta.dirname, "../fixtures/sample-vault"), vault, {
  recursive: true,
  verbatimSymlinks: true,
});
// Locks and the socket for this throwaway vault stay out of the real Application Support folder.
process.env.POMPOM_HOME = join(work, "home");
process.stderr.write(`Trying Pompom on a copy of the sample vault at ${vault}\n`);
const code = await runCli(
  ["serve", "--vault", vault, "--cache-dir", join(work, "cache"), ...process.argv.slice(2)],
  { out: (t) => process.stdout.write(`${t}\n`), err: (t) => process.stderr.write(`${t}\n`) },
);
process.exit(code);
