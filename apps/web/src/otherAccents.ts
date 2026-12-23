import { CommandFailed } from "./api.ts";

/**
 * Accents put together with their letters, and Korean letters into syllables. A sign NFC would swap
 * for another by itself, as the Kelvin sign for K, is left as it is: it may tell two notes apart.
 */
const together = (p: string) =>
  p.replace(/\P{M}\p{M}+|[\u1100-\u11ff]+/gu, (s) =>
    [...s].every((c) => c === c.normalize("NFC")) ? s.normalize("NFC") : s,
  );

/**
 * An address whose note's name has its accents written as separate characters (as some apps write
 * them) names no note on a disk that tells the two spellings apart (Windows, Linux), though the
 * note is there under the usual one. The page then goes to that note's own address, and only as it
 * opens, so every save, move and delete after it names the note by its exact path (Stream A, 15
 * December 2026). Answers the path to open: the usual spelling, or the one asked for when it has
 * come meanwhile; or nothing, when no note is there under either, or the difference is in a
 * folder's name, where two folders could be meant. A question that fails in passing fails here
 * too, to be asked again.
 */
export async function noteInUsualAccents(
  path: string,
  /** The path of the note with exactly this path, as Pompom answers it; refused when there is none. */
  ask: (path: string) => Promise<string>,
): Promise<string | undefined> {
  const usual = together(path);
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  if (usual === path || folder !== together(folder)) return undefined;
  const there = (p: string) =>
    ask(p).catch((e: unknown) => {
      if (e instanceof CommandFailed && e.code === "not_found") return undefined;
      throw e;
    });
  if ((await there(usual)) !== usual) return undefined;
  return (await there(path)) === undefined ? usual : path;
}
