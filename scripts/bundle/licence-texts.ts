// Licence texts from their published sources, for the notices of the native parts that ship none
// (canvas-notices.ts, keyring-notices.ts).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A file that holds a licence, a notice or a copyright, at a source's top level. */
export const LICENCE_FILE =
  /^(LICEN[CS]E|COPYING|NOTICE|COPYRIGHT|UNLICENSE|AUTHORS?)([-._][\w.-]*)?$/i;

export async function get(url: string): Promise<Buffer> {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { headers: { "user-agent": "pompom-release-notices" } });
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    if (r.status === 404) throw new Error(`Not found: ${url}`);
    await new Promise((go) => setTimeout(go, 1_000 * (i + 1)));
  }
  throw new Error(`Could not fetch ${url}`);
}

/** A crate's licence files, from its published archive on crates.io; `more` names any deeper in it. */
export async function crateTexts(
  name: string,
  version: string,
  more: string[] = [],
): Promise<[string, string][]> {
  const dir = mkdtempSync(join(tmpdir(), "pompom-crate-"));
  try {
    const bytes = await get(`https://static.crates.io/crates/${name}/${name}-${version}.crate`);
    writeFileSync(join(dir, "c.tgz"), bytes);
    execFileSync("tar", ["-xzf", "c.tgz"], { cwd: dir });
    const top = join(dir, `${name}-${version}`);
    const own = readdirSync(top).filter((f) => LICENCE_FILE.test(f));
    return [...own.sort(), ...more].map((f) => [f, readFileSync(join(top, f), "utf8")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A licence's standard text, from SPDX's list. */
const spdxTexts = new Map<string, string>();
export async function spdx(id: string): Promise<string> {
  const known = spdxTexts.get(id);
  if (known) return known;
  const text = (
    await get(`https://raw.githubusercontent.com/spdx/license-list-data/main/text/${id}.txt`)
  ).toString("utf8");
  spdxTexts.set(id, text);
  return text;
}
/** The lines for a library with no licence file: the standard text of each licence it names. */
export async function standardTexts(licences: string): Promise<string[]> {
  const ids = licences.match(/[A-Za-z][\w.+-]*/g)?.filter((w) => !/^(AND|OR|WITH)$/.test(w));
  const out = [`(its source carries no licence file; the standard text of ${licences} follows)`];
  for (const id of new Set(ids ?? [])) out.push(`[${id}]`, (await spdx(id)).trim(), "");
  return out;
}

/** Licence texts written once: one given in full already is named, not repeated. */
export class Texts {
  /** Where each text was first given, by its hash. */
  private readonly given = new Map<string, string>();
  lines(library: string, texts: [string, string][]): string[] {
    return texts.flatMap(([file, text]) => {
      const key = createHash("sha256").update(text.trim()).digest("hex");
      const first = this.given.get(key);
      if (first) return [`[${file}] The same text as ${first} above.`, ""];
      this.given.set(key, `${library}'s ${file}`);
      return [`[${file}]`, text.trim(), ""];
    });
  }
}
