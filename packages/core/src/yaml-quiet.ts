/**
 * The one way Pompom's core reads YAML. The yaml package sends its warnings (an unresolved tag, a
 * collection used as a key) to process.emitWarning, and a warning quotes the note's own words, so a
 * private note's text could reach stderr and the service's log: a route the Private rule does not
 * list (A's hand-in from Codex's review of a-link-unwritten, 5 December 2026). Read here, a warning
 * is silent and an error still throws as before; a caller's own logLevel still wins.
 */
import * as Y from "yaml";

export * from "yaml";

const QUIET = { logLevel: "error" } as const;

type Options = Y.ParseOptions & Y.DocumentOptions & Y.SchemaOptions & Y.ToJSOptions;

/**
 * yaml also prints every token (LOG_TOKENS) or node (LOG_STREAM) it reads, the text included, to
 * stdout whenever either is set in the environment, whatever the logLevel (Codex's review): they are
 * the package's own debugging switches, so they are cleared before each read.
 */
const hush = () => {
  if (typeof process === "undefined") return;
  if (process.env.LOG_TOKENS !== undefined) delete process.env.LOG_TOKENS;
  if (process.env.LOG_STREAM !== undefined) delete process.env.LOG_STREAM;
};

/** yaml's parse, with warnings silent. */
export const parse: typeof Y.parse = (
  src: string,
  reviver?: ((key: unknown, value: unknown) => unknown) | Options,
  options?: Options,
) => {
  hush();
  return typeof reviver === "function"
    ? Y.parse(src, reviver, { ...QUIET, ...options })
    : Y.parse(src, { ...QUIET, ...(reviver ?? options) });
};

/** yaml's parseDocument, with warnings silent (also when the document is turned into values). */
export const parseDocument = ((src: string, options?: Options) => {
  hush();
  return Y.parseDocument(src, { ...QUIET, ...options });
}) as typeof Y.parseDocument;

/** yaml's parseAllDocuments, with warnings silent. */
export const parseAllDocuments = ((src: string, options?: Options) => {
  hush();
  return Y.parseAllDocuments(src, { ...QUIET, ...options });
}) as typeof Y.parseAllDocuments;
