// What the "i" beside a setting says (9 December 2026: "pompom.yaml · theme" alone could not
// be understood): where the value is kept and how the terminal changes it, each a sentence.
import type { SettingEntry } from "../../../packages/core/src/settings/catalogue.ts";

type Kept = Pick<SettingEntry, "keptIn" | "change">;

/** "Kept in your vault, in pompom.yaml, as theme." from the catalogue's `keptIn`. */
export function keptSentence({ keptIn }: Kept): string | undefined {
  if (!keptIn) return undefined;
  const line = /^(pompom\.yaml) · ([a-z_]+)$/.exec(keptIn);
  if (line) return `Kept in your vault, in ${line[1]}, as ${line[2]}.`;
  if (/^Private\//.test(keptIn)) return `Kept in your vault, in ${keptIn}.`;
  if (/^your browser\b/.test(keptIn)) return `Kept by ${keptIn}.`;
  return `Kept in ${keptIn.replace(/^This computer/, "this computer")}.`;
}

/**
 * The words before the terminal's command, or the whole sentence when there is none to give. A
 * command that does something (gets a file, connects a program) changes no value, so says less.
 */
export function changeWords({ change }: Kept): string | undefined {
  if (!change) return undefined;
  if (change === "here") return "Change it here: the terminal can't.";
  return /^pompom settings set /.test(change)
    ? "Change it here, or in the terminal:"
    : "In the terminal:";
}
