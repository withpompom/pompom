// Git for Windows may check out a symlink as its target text. Rebuild that fixture only in a
// temporary copy, never in the checkout, so the link boundary is exercised on every system.
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const sampleSource = join(import.meta.dirname, "../fixtures/sample-vault");
let copied: string | undefined;

export function sampleVault(): string {
  if (process.platform !== "win32") return sampleSource;
  if (copied) return copied;
  const home = process.env.POMPOM_HOME;
  if (!home) throw new Error("The sample vault requires the isolated test home.");
  mkdirSync(home, { recursive: true });
  const dir = mkdtempSync(join(home, "sample-"));
  const vault = join(dir, "vault");
  cpSync(sampleSource, vault, { recursive: true, verbatimSymlinks: true });
  const link = join(vault, "Attachments", "outside-link.md");
  const st = lstatSync(link);
  // Git for Windows writes the link's text; Git Bash's tar (the cloud runner) writes a copy of
  // its target, the repository's README.md.
  const target = join(sampleSource, "Attachments", "../../../README.md");
  const placeholder = (text: string) =>
    text === "../../../README.md" || text === readFileSync(target, "utf8");
  if (!st.isSymbolicLink() && (!st.isFile() || !placeholder(readFileSync(link, "utf8"))))
    throw new Error(
      "The outside-link fixture is neither its symlink nor its checkout placeholder.",
    );
  unlinkSync(link);
  const outside = join(dir, "outside.md");
  writeFileSync(outside, "Outside the sample vault. Never serve or index this file.\n");
  symlinkSync(outside, link, "file");
  copied = vault;
  return vault;
}
