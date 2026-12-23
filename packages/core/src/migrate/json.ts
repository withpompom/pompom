// JSON exports can be larger than memory. Only one record is assembled before JSON.parse.
import { LIMITS } from "./limits.ts";
import { SourceError } from "./source.ts";

function* tokens(chunks: Iterable<Buffer>): Generator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  const scan = function* (end: boolean): Generator<string> {
    while (pending) {
      const space = /^\s+/.exec(pending)?.[0].length ?? 0;
      if (space) {
        pending = pending.slice(space);
        continue;
      }
      if (/^[{}[\]:,]/.test(pending)) {
        yield pending[0] as string;
        pending = pending.slice(1);
        continue;
      }
      let to = 0;
      if (pending[0] === '"') {
        for (let i = 1; i < pending.length; i++) {
          if (pending[i] === "\\") i++;
          else if (pending[i] === '"') {
            to = i + 1;
            break;
          }
        }
      } else {
        const at = /[\s{}[\]:,]/.exec(pending)?.index;
        to = at ?? (end ? pending.length : 0);
      }
      if (!to) return;
      yield pending.slice(0, to);
      pending = pending.slice(to);
    }
  };
  for (const chunk of chunks) {
    pending += decoder.decode(chunk, { stream: true });
    yield* scan(false);
    if (Buffer.byteLength(pending) > LIMITS.input)
      throw new SourceError("A JSON record is too large.");
  }
  pending += decoder.decode();
  yield* scan(true);
  if (pending) throw new SourceError("The JSON ends in an unfinished value.");
}

/** Members of the root's record objects, regardless of their order in the export. */
export function* jsonRecords(
  chunks: Iterable<Buffer>,
): Generator<{ section: string; key: string; value: unknown }> {
  const stream = tokens(chunks);
  try {
    let token = stream.next().value;
    const next = () => {
      token = stream.next().value;
    };
    const expect = (wanted: string) => {
      if (token !== wanted) throw new SourceError("The export is not a supported JSON object.");
      next();
    };
    const key = () => {
      if (typeof token !== "string" || !token.startsWith('"'))
        throw new SourceError("The JSON has an invalid key.");
      const result = JSON.parse(token) as string;
      next();
      expect(":");
      return result;
    };
    const value = () => {
      const parts: string[] = [];
      let depth = 0;
      let bytes = 0;
      let nodes = 0;
      do {
        if (token === undefined) throw new SourceError("The JSON ends in an unfinished record.");
        const part = token;
        parts.push(part);
        bytes += Buffer.byteLength(part);
        if (bytes > LIMITS.input) throw new SourceError("A JSON record is too large.");
        if (part === "{" || part === "[") depth++;
        if (part === "}" || part === "]") depth--;
        if (depth > LIMITS.depth || ++nodes > LIMITS.nodes)
          throw new SourceError("A JSON record has too much nesting or too many values.");
        next();
      } while (depth > 0);
      return JSON.parse(parts.join("")) as unknown;
    };
    const seen = new Set<string>();
    expect("{");
    if (token !== "}")
      while (true) {
        const section = key();
        if (seen.has(section)) throw new SourceError("The JSON repeats a top-level key.");
        seen.add(section);
        if (["notes", "folders", "accounts"].includes(section)) {
          expect("{");
          if (token !== "}")
            while (true) {
              const id = key();
              yield { section, key: id, value: value() };
              if (token !== ",") break;
              next();
            }
          expect("}");
        } else value();
        if (token !== ",") break;
        next();
      }
    expect("}");
    if (token !== undefined || !["notes", "folders", "accounts"].every((s) => seen.has(s)))
      throw new SourceError("The JSON is not a supported Apple Cloud Notes Parser export.");
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError)
      throw new SourceError("The export is not readable UTF-8 JSON.");
    throw error;
  } finally {
    stream.return(undefined);
  }
}
