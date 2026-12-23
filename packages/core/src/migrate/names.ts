import { portableName } from "../files/names.ts";

/** Leave room for numbering and an extension, counting UTF-8 bytes for mixed-language names. */
export function shortName(text: string, limit = 180): string {
  let name = "";
  let bytes = 0;
  for (const char of portableName(text)) {
    bytes += Buffer.byteLength(char);
    if (bytes > limit) break;
    name += char;
  }
  return portableName(name);
}
