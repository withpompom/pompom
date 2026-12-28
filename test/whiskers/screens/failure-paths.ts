// Every server call in the web app has a way to fail (7 December 2026, through Desk, after an
// outside review: "make things fail on purpose"). A `call(...)` whose rejection nobody handles
// leaves a screen on "Opening…", a button half done or an unhandled rejection when the local server
// blinks. This reads apps/web's sources with TypeScript's own parser and lists each `call(...)`
// whose promise has no failure path.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";

export interface Site {
  /** apps/web/src/... from the repository's root. */
  file: string;
  line: number;
  /** The enclosing function's name, or "" at the top. Stable across small edits, unlike lines. */
  where: string;
  /** How the promise is left. */
  kind: "then-no-reject" | "dropped" | "await-no-try";
}

// biome-ignore lint/suspicious/noExplicitAny: an ESTree node from the parser, read by its type.
type Node = any;
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const WRAPS = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "ChainExpression",
]);
// Handed on: returned, passed as an argument, kept in a variable or an array, or raced. Its
// receiver answers for it, so it is not judged here.
const HANDED = new Set([
  "ReturnStatement",
  "ArrowFunctionExpression",
  "CallExpression",
  "NewExpression",
  "VariableDeclarator",
  "ArrayExpression",
  "Property",
  "BinaryExpression",
  "LogicalExpression",
  "ConditionalExpression",
  "AssignmentExpression",
  "YieldExpression",
  "SpreadElement",
]);

/**
 * Callers known to take an arrow's promise and answer for its failure: a chain's link (whose own
 * result is then judged, since the arrow's promise joins it) and the app's wrappers that catch
 * (each read and checked; add one only after reading it).
 * Any other caller (useEffect, .finally, a listener, a timer) is taken to drop it: an allow-list,
 * so a new kind of caller is a site to judge, never a silent pass (Desk, 8 December 2026, after
 * the review found useEffect and .finally slipping past a list of droppers).
 */
const HANDLERS = new Set(["then", "catch"]);
/**
 * The app's own wrappers that run an arrow inside try/catch, by file and name, each read first. By
 * name only: a second function of that name in the same file would pass too (none today).
 */
const WRAPPERS = new Set([
  // act: try { await run() } catch { says it on the row } (8 December 2026).
  "apps/web/src/GuidelinesNeed.tsx:act",
  // untilRead: a read that fails is asked again, or rejects its own promise, which both of Today's
  // uses handle (18 December 2026).
  "apps/web/src/TodayPage.tsx:untilRead",
  // And the words left behind, kept and counted as unsaved if they are refused (19 December 2026).
  "apps/web/src/typed-ahead.ts:untilRead",
]);
/** Callers whose result is the arrows' promises, judged where that result goes. */
const PASSERS = new Set(["map", "flatMap"]);

/** A link of a chain that handles a rejection: .catch, or .then with a second argument. */
const handles = (link: Node, name: string) =>
  name === "catch" || (name === "then" && link.arguments.length >= 2);

/** Walks a promise chain upwards from `call(...)`: handled if any link catches. */
function judge(node: Node, parent: Map<Node, Node>, file = ""): Site["kind"] | undefined {
  let at = node;
  let sawThen = false;
  for (;;) {
    const p = parent.get(at);
    if (WRAPS.has(p?.type)) {
      at = p;
      continue;
    }
    if (p?.type === "MemberExpression" && p.object === at && !p.computed) {
      const link = parent.get(p);
      if (link?.type === "CallExpression" && link.callee === p) {
        const name = p.property.name as string;
        if (handles(link, name)) return undefined;
        if (name === "then") sawThen = true;
        at = link;
        continue;
      }
    }
    break;
  }
  // `ok && call()`, `ok ? call() : null`, `(a, call())`: the promise is the expression's value
  // when it stands in an arm, so it goes where the expression goes (Sonnet review, 8 December
  // 2026: an arrow body `() => ok && call()` passed as handed on).
  let top = at;
  for (;;) {
    const up = parent.get(top);
    const arm =
      (up?.type === "LogicalExpression" && up.right === top) ||
      (up?.type === "ConditionalExpression" && up.test !== top) ||
      (up?.type === "SequenceExpression" && up.expressions.at(-1) === top) ||
      WRAPS.has(up?.type);
    if (!arm) break;
    top = up;
  }
  const upTop = parent.get(top);
  if (upTop?.type === "ArrowFunctionExpression" || upTop?.type === "ExpressionStatement") at = top;
  const p = parent.get(at);
  // An arrow whose body is the promise hands it to whoever calls the arrow: a chain's link (the
  // promise joins that link's own, judged in turn) or a function that uses its value (map) does;
  // a handler, a timer or a listener drops it.
  if (p?.type === "ArrowFunctionExpression") {
    if (p.body !== at) return sawThen ? "then-no-reject" : "dropped";
    const holder = parent.get(p);
    const callee = holder?.type === "CallExpression" ? holder.callee : undefined;
    const named = callee?.type === "MemberExpression" ? callee.property?.name : callee?.name;
    // `.then(() => call())`, `.catch(() => call())`: a rejection of the arrow's promise becomes
    // the link's own, so the chain from the link answers for it (Sonnet review, 8 December 2026).
    if (holder?.type === "CallExpression" && HANDLERS.has(named))
      return judge(holder, parent, file);
    if (holder?.type === "CallExpression" && WRAPPERS.has(`${file}:${named}`)) return undefined;
    if (holder?.type === "CallExpression" && PASSERS.has(named)) return judge(holder, parent, file);
    if (holder?.type === "VariableDeclarator" || holder?.type === "ReturnStatement")
      return undefined;
    return sawThen ? "then-no-reject" : "dropped";
  }
  if (HANDED.has(p?.type)) return undefined;
  if (p?.type === "AwaitExpression") {
    let up = p;
    while (up && !FUNCTIONS.has(up.type)) {
      const above = parent.get(up);
      if (above?.type === "TryStatement" && above.block === up && above.handler) return undefined;
      up = above;
    }
    return "await-no-try";
  }
  return sawThen ? "then-no-reject" : "dropped";
}

function nameOf(n: Node, parent: Map<Node, Node>): string {
  for (let up = parent.get(n); up; up = parent.get(up)) {
    if ((up.type === "FunctionDeclaration" || up.type === "MethodDefinition") && up.id?.name)
      return up.id.name;
    if (up.type === "MethodDefinition" && up.key?.name) return up.key.name;
    if (
      up.type === "VariableDeclarator" &&
      up.id?.type === "Identifier" &&
      FUNCTIONS.has(up.init?.type)
    )
      return up.id.name;
  }
  return "";
}

/** `from`: where the parser is found, the repository itself unless told. */
export function sites(root: string, from = root): Site[] {
  // Vite's own parser (oxc), from the web app's dependencies: TypeScript 7 has no JS API.
  const { parseAst } = createRequire(join(from, "apps/web/package.json"))("vite") as {
    parseAst: (code: string, options: { lang: string }) => Node;
  };
  const dir = join(root, "apps/web/src");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !/\.(test|d)\.tsx?$/.test(e.name)) files.push(p);
    }
  };
  walk(dir);
  const out: Site[] = [];
  for (const f of files.sort()) {
    // Named with "/" on Windows too, as the known list is.
    const name = relative(root, f).split("\\").join("/");
    const text = readFileSync(f, "utf8");
    const ast = parseAst(text, { lang: f.endsWith(".tsx") ? "tsx" : "ts" });
    const parent = new Map<Node, Node>();
    const found: Node[] = [];
    // `call` under its own name, or under another as imported (`call as ask`).
    const names = new Set(["call"]);
    // `import * as api from "./api.ts"`, then `api.call(...)`.
    const spaces = new Set<string>();
    for (const d of ast.body)
      if (d.type === "ImportDeclaration" && /\/api(\.ts)?$/.test(d.source.value))
        for (const sp of d.specifiers) {
          if (sp.type === "ImportSpecifier" && sp.imported?.name === "call")
            names.add(sp.local.name);
          if (sp.type === "ImportNamespaceSpecifier") spaces.add(sp.local.name);
        }
    const visit = (n: Node) => {
      if (
        n.type === "CallExpression" &&
        ((n.callee?.type === "Identifier" && names.has(n.callee.name)) ||
          (n.callee?.type === "MemberExpression" &&
            n.callee.object?.type === "Identifier" &&
            spaces.has(n.callee.object.name) &&
            n.callee.property?.name === "call"))
      )
        found.push(n);
      for (const k of Object.keys(n)) {
        if (k === "parent") continue;
        const v = n[k];
        const kids = Array.isArray(v) ? v : [v];
        for (const c of kids)
          if (c && typeof c === "object" && typeof c.type === "string") {
            parent.set(c, n);
            visit(c);
          }
      }
    };
    visit(ast);
    const lineAt = (pos: number) => text.slice(0, pos).split("\n").length;
    for (const n of found) {
      const kind = judge(n, parent, name);
      if (kind)
        out.push({
          file: name,
          line: lineAt(n.start),
          where: nameOf(n, parent),
          kind,
        });
    }
  }
  return out;
}
