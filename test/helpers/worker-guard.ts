import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as ts from "typescript/unstable/ast";
import { API, type Checker, type Snapshot } from "typescript/unstable/sync";

// TypeScript 7 exposes its compiler through the native API. Keep source-string fixtures in a
// virtual project, with no writes to product files and no imported files in the binding analysis.
// The compiler names every path with forward slashes, Windows' too (C:/Users/...): keep the virtual
// files under that spelling, or a Windows lookup never finds them (Windows run, 1 December 2026).
const slashed = (path: string) => path.replaceAll("\\", "/");
const configDir = slashed(join(process.cwd(), "test/.worker-guard"));
let previousConfig: string | undefined;
const virtual = new Map<string, string>();
const api = new API({
  fs: {
    readFile: (file) => virtual.get(slashed(file)),
    fileExists: (file) => (virtual.has(slashed(file)) ? true : undefined),
    directoryExists: (dir) => (slashed(dir) === configDir ? true : undefined),
  },
});
const snapshots: Snapshot[] = [];
const contexts = new WeakMap<ts.SourceFile, Checker>();
export function pathEndsWith(file: string, suffix: string): boolean {
  return file.replaceAll("\\", "/").endsWith(suffix);
}
export function closeCompiler() {
  for (const snapshot of snapshots) snapshot.dispose();
  api.close();
}

function parse(onDisk: string, text = readFileSync(onDisk, "utf8")) {
  const file = slashed(onDisk);
  const config = `${configDir}/tsconfig-${snapshots.length}.json`;
  virtual.set(file, text);
  virtual.set(
    config,
    JSON.stringify({
      compilerOptions: { noResolve: true, noLib: true, allowJs: true },
      files: [file],
    }),
  );
  const snapshot = api.updateSnapshot({
    openProjects: [config],
    closeProjects: previousConfig ? [previousConfig] : [],
    fileChanges: { invalidateAll: true },
  });
  snapshots.push(snapshot);
  previousConfig = config;
  const project = snapshot.getProject(config);
  if (!project) throw new Error(`Missing guard project: ${config}`);
  const source = project.program.getSourceFile(file);
  if (!source) throw new Error(`Missing guard source: ${file}`);
  const diagnostics = project.program.getSyntacticDiagnostics(file);
  if (diagnostics.length)
    throw new Error(`${file}: cannot parse: ${JSON.stringify(diagnostics[0])}`);
  contexts.set(source, project.checker);
  return source;
}
function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}
function imports(source: ts.SourceFile): string[] {
  const specs: string[] = [];
  walk(source, (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (
        (ts.isExportDeclaration(node) && node.isTypeOnly) ||
        (ts.isImportDeclaration(node) &&
          node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword)
      )
        return;
      if (
        ts.isImportDeclaration(node) &&
        node.importClause?.namedBindings &&
        ts.isNamedImports(node.importClause.namedBindings) &&
        !node.importClause.name &&
        node.importClause.namedBindings.elements.length > 0 &&
        node.importClause.namedBindings.elements.every((e) => e.isTypeOnly)
      )
        return;
      if (node.moduleSpecifier && ts.isStringLiteralLikeNode(node.moduleSpecifier))
        specs.push(node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      const spec = node.arguments[0];
      if (!spec || !ts.isStringLiteralLikeNode(spec))
        throw new Error(`${source.fileName}: non-literal import: ${node.getText(source)}`);
      specs.push(spec.text);
    }
  });
  return specs;
}
function resolveImport(spec: string, from: string): string {
  // Use the source export for workspace packages even after tsc has made a dist directory.
  if (!spec.startsWith("@pompom/")) {
    try {
      return realpathSync(createRequire(from).resolve(spec));
    } catch {
      /* Try import-only exports. */
    }
  }
  try {
    const url = execFileSync(
      process.execPath,
      [
        "--conditions=source",
        "--experimental-import-meta-resolve",
        "--input-type=module",
        "-e",
        "console.log(import.meta.resolve(process.argv[1], process.argv[2]))",
        spec,
        pathToFileURL(from).href,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 },
    ).trim();
    return realpathSync(fileURLToPath(url));
  } catch {
    throw new Error(`${from}: cannot resolve ${spec}`);
  }
}

function packageRoot(file: string): string | undefined {
  for (let dir = dirname(file); dirname(dir) !== dir; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
  }
}
function hasBinary(dir: string): boolean {
  return readdirSync(dir, { withFileTypes: true }).some(
    (e) =>
      e.name !== "node_modules" &&
      (e.isDirectory() ? hasBinary(join(dir, e.name)) : pathEndsWith(e.name, ".node")),
  );
}

/** Node resolution follows pnpm links. All first-party imports, plus package entries and their
 * direct dependency metadata, are checked. Package internals' literal imports are resolved too;
 * their own dependency packages are inspected one level deep, bounding the third-party walk. */
export function nativeIn(entry: string, inline?: string): string | null {
  const seen = new Set<string>();
  const packages = new Set<string>();
  function metadata(dir: string, depth: number): string | null {
    if (packages.has(dir)) return null;
    packages.add(dir);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if ("binary" in pkg || "gypfile" in pkg || pkg.os || pkg.cpu || hasBinary(dir))
      return pkg.name ?? dir;
    if (depth <= 0) return null;
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      // Resolve metadata even for platform packages that deliberately export no JS entry.
      let file: string;
      try {
        file = resolveImport(`${dep}/package.json`, join(dir, "package.json"));
      } catch {
        try {
          file = resolveImport(dep, join(dir, "package.json"));
        } catch (error) {
          // Platform alternatives absent on this machine are still native candidates.
          if (
            dep in (pkg.optionalDependencies ?? {}) &&
            /(?:darwin|linux|win32|android|arm64|x64|musl)/.test(dep)
          )
            return `${pkg.name} > ${dep}`;
          throw error;
        }
      }
      const next = packageRoot(file);
      if (!next) throw new Error(`${dir}: no package directory for ${dep}`);
      const hit = metadata(next, depth - 1);
      if (hit) return `${pkg.name} > ${hit}`;
    }
    return null;
  }
  function visit(file: string, text?: string, packageDepth = 0): string | null {
    if (pathEndsWith(file, ".node")) return file;
    if (seen.has(file)) return null;
    seen.add(file);
    if (pathEndsWith(file, ".json")) return null;
    const thirdParty =
      file.includes(`${join("node_modules", ".pnpm")}`) || /[/\\]node_modules[/\\]/.test(file);
    if (thirdParty) {
      const dir = packageRoot(file);
      if (!dir) throw new Error(`${file}: no package directory`);
      const hit = metadata(dir, 1);
      if (hit) return hit;
    }
    const specs = imports(parse(file, text));
    for (const spec of specs) {
      if (isBuiltin(spec)) continue;
      if (pathEndsWith(spec, ".node")) return `${file} > ${spec}`;
      const next = resolveImport(spec, file);
      if (!spec.startsWith(".") && !spec.startsWith("/") && !spec.startsWith("@pompom/")) {
        const dir = packageRoot(next);
        if (!dir) throw new Error(`${file}: no package directory for ${spec}`);
        const hit = metadata(dir, 1);
        if (hit) return hit;
      }
      // Inspect a package entry and its immediate imports. First-party files have no depth cap.
      if (thirdParty && packageDepth >= 1) {
        if (pathEndsWith(next, ".node")) return next;
        const dir = packageRoot(next);
        if (dir) {
          const hit = metadata(dir, 1);
          if (hit) return hit;
        }
        continue;
      }
      const hit = visit(next, undefined, thirdParty ? packageDepth + 1 : 0);
      if (hit) return hit;
    }
    return null;
  }
  return visit(entry, inline);
}

const enders = new Set(["endWorker", "endModelWorker", "stopStuckNativeWorker", "stopPlainWorker"]);
const socketStatements = new Set([
  "for (const [s, id] of sockets) if (gone.has(id)) s.terminate();",
  "if (!sessions.current(id)) s.terminate();",
  "for (const ws of sockets.keys()) ws.terminate();",
  'ws.on("error", () => ws.terminate());',
]);

/** Check bindings, aliases, fields, function returns and arguments within one host source.
 * Unknown worker forms fail closed so they require an explicit extension of this checker. */
export function workerViolations(file: string, text = readFileSync(file, "utf8")): string[] {
  if (!/Worker|terminate/.test(text)) return [];
  const source = parse(file, text);
  const context = contexts.get(source);
  if (!context) throw new Error(`Missing guard checker: ${file}`);
  const checker: Checker = context;
  const errors: string[] = [];
  const nodes: ts.Node[] = [];
  walk(source, (node) => nodes.push(node));
  const ids = new Map<object, number>();
  const parents: number[] = [];
  function id(key: object): number {
    let value = ids.get(key);
    if (value === undefined) {
      value = parents.length;
      ids.set(key, value);
      parents.push(value);
    }
    return value;
  }
  function group(n: number): number {
    const parent = parents[n];
    if (parent === undefined) throw new Error("Missing binding");
    if (parent !== n) parents[n] = group(parent);
    return parents[n] as number;
  }
  function union(a: number, b: number) {
    parents[group(a)] = group(b);
  }
  function binding(node: ts.Node): number {
    const symbol = checker.getSymbolAtLocation(
      ts.isPropertyAccessExpression(node) ? node.name : node,
    );
    return id(symbol ?? node);
  }
  function fn(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent)
      if (ts.isFunctionLikeDeclaration(n) && "body" in n) return n as ts.FunctionLikeDeclaration;
  }
  function value(node: ts.Expression): number {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node)
    )
      return value(node.expression);
    if (ts.isCallExpression(node)) {
      if (node.expression.getText(source) === "watchLoaded" && node.arguments[0])
        return value(node.arguments[0]);
      const signature = checker.getResolvedSignature(node);
      const declaration = signature?.declaration?.resolve();
      if (declaration && "body" in declaration) return id(declaration);
    }
    return binding(node);
  }
  const callsByFunction = new Map<
    ts.FunctionLikeDeclaration,
    (ts.CallExpression | ts.NewExpression)[]
  >();
  for (const node of nodes) {
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) continue;
    const declaration = checker.getResolvedSignature(node)?.declaration?.resolve();
    if (
      declaration &&
      ts.isFunctionLikeDeclaration(declaration) &&
      declaration.getSourceFile() === source &&
      "body" in declaration &&
      declaration.body
    ) {
      const calls = callsByFunction.get(declaration) ?? [];
      calls.push(node);
      callsByFunction.set(declaration, calls);
    }
  }
  // Only a single call site can equate an argument with a local parameter. Multiple calls
  // must not make distinct workers borrow each other's watch, ending or native imports.
  for (const [declaration, calls] of callsByFunction) {
    const call = calls[0];
    if (calls.length !== 1 || !call) continue;
    declaration.parameters.forEach((p, i) => {
      if (call.arguments?.[i]) union(binding(p.name), value(call.arguments[i]));
    });
  }
  // Data flow links retain symbol identity: two functions' `worker` locals never match by name.
  for (const node of nodes) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      !ts.isArrowFunction(node.initializer) &&
      !ts.isFunctionExpression(node.initializer)
    )
      union(binding(node.name), value(node.initializer));
    if (
      ts.isBinaryExpression(node) &&
      [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken].includes(
        node.operatorToken.kind,
      )
    )
      union(value(node.left), value(node.right));
    const enclosingFunction = fn(node);
    if (ts.isReturnStatement(node) && node.expression && enclosingFunction)
      union(id(enclosingFunction), value(node.expression));
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) union(id(node), value(node.body));
    if (ts.isObjectLiteralExpression(node)) {
      const type = checker.getContextualType(node);
      for (const prop of node.properties) {
        if (!ts.isShorthandPropertyAssignment(prop) && !ts.isPropertyAssignment(prop)) continue;
        const symbol = type && checker.getPropertyOfType(type, prop.name.getText(source));
        if (symbol)
          union(
            id(symbol),
            ts.isShorthandPropertyAssignment(prop)
              ? id(checker.getShorthandAssignmentValueSymbol(prop) ?? prop)
              : value(prop.initializer),
          );
      }
    }
  }
  const same = (a: number, b: number) => group(a) === group(b);
  for (const node of nodes) {
    if (
      (ts.isPropertyAccessExpression(node) && node.name.text === "terminate") ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLikeNode(node.argumentExpression) &&
        node.argumentExpression.text === "terminate")
    ) {
      let allowed = false;
      if (pathEndsWith(file, "/packages/server/src/server.ts"))
        for (let n: ts.Node | undefined = node; n; n = n.parent)
          if (
            socketStatements.has(n.getText(source)) ||
            (ts.isIfStatement(n) &&
              `if (${n.expression.getText(source)}) ${n.thenStatement.getText(source)}` ===
                "if (!sessions.current(id)) s.terminate();")
          )
            allowed = true;
      if (!allowed) errors.push(`termination reference: ${node.getText(source)}`);
    }
  }
  for (const node of nodes) {
    if (
      ts.isBindingElement(node) &&
      (node.propertyName ?? node.name)?.getText(source) === "terminate"
    )
      errors.push(`termination reference: ${node.getText(source)}`);
  }
  const creations = nodes.filter(
    (n): n is ts.NewExpression =>
      ts.isNewExpression(n) && n.expression.getText(source) === "Worker",
  );
  const stops = nodes.filter(
    (n): n is ts.CallExpression =>
      ts.isCallExpression(n) && enders.has(n.expression.getText(source)),
  );
  const owners = new Set<number>();
  for (const creation of creations) {
    const key = value(creation);
    owners.add(group(key));
    const parent = creation.parent;
    const wrapped =
      ts.isCallExpression(parent) &&
      parent.expression.getText(source) === "watchLoaded" &&
      parent.arguments[0] === creation;
    let assigned: ts.Node = wrapped ? parent : creation;
    while (ts.isParenthesizedExpression(assigned.parent)) assigned = assigned.parent;
    const statement = assigned.parent;
    const assignedBinding = ts.isVariableDeclaration(statement)
      ? binding(statement.name)
      : ts.isBinaryExpression(statement) &&
          statement.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? binding(statement.left)
        : undefined;
    let watched = wrapped;
    // Also allow the immediately following statement in the same function.
    let enclosing: ts.Node = statement;
    while (enclosing.parent && !ts.isBlock(enclosing.parent) && !ts.isSourceFile(enclosing.parent))
      enclosing = enclosing.parent;
    if (enclosing.parent && (ts.isBlock(enclosing.parent) || ts.isSourceFile(enclosing.parent))) {
      const statements = enclosing.parent.statements;
      const next = statements[statements.indexOf(enclosing as ts.Statement) + 1];
      if (
        next &&
        ts.isExpressionStatement(next) &&
        ts.isCallExpression(next.expression) &&
        next.expression.expression.getText(source) === "watchLoaded" &&
        next.expression.arguments[0]
      )
        watched ||=
          assignedBinding !== undefined &&
          assignedBinding === binding(next.expression.arguments[0]);
    }
    if (!watched)
      errors.push(
        `Worker at ${source.getLineAndCharacterOfPosition(creation.getStart()).line + 1}: missing immediate watchLoaded on its binding`,
      );
    const ends = stops.filter((call) => call.arguments[0] && same(key, value(call.arguments[0])));
    if (!ends.length) errors.push(`Worker at ${creation.getStart()}: no end on its binding`);
    if (ends.some((call) => call.expression.getText(source) === "stopPlainWorker")) {
      try {
        for (const entry of workerEntries(creation, checker, source)) {
          const hit = nativeIn(entry.file, entry.inline);
          if (hit) errors.push(`stopPlainWorker loads native: ${hit}`);
        }
      } catch (error) {
        errors.push(String(error));
      }
    }
  }
  for (const [declaration, calls] of callsByFunction) {
    if (
      calls.length > 1 &&
      calls.some((call) =>
        call.arguments?.some(
          (argument, i) => declaration.parameters[i] && owners.has(group(value(argument))),
        ),
      )
    ) {
      const name =
        declaration.name?.getText(source) ??
        (ts.isVariableDeclaration(declaration.parent)
          ? declaration.parent.name.getText(source)
          : "<anonymous>");
      errors.push(
        `ambiguous worker flow through ${name}: pass one worker per helper, or end it where it is made`,
      );
    }
  }
  for (const stop of stops)
    if (!stop.arguments[0] || !owners.has(group(value(stop.arguments[0]))))
      errors.push(`untracked ending: ${stop.getText(source)}`);
  return errors.map((error) => `${file}: ${error}`);
}

function workerEntries(
  creation: ts.NewExpression,
  checker: Checker,
  source: ts.SourceFile,
): { file: string; inline?: string }[] {
  function resolve(node: ts.Expression): ts.Expression {
    if (!ts.isIdentifier(node)) return node;
    const decl = checker.getSymbolAtLocation(node)?.valueDeclaration?.resolve();
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer)
      return resolve(decl.initializer);
    throw new Error(`${source.fileName}: unknown worker entry ${node.getText(source)}`);
  }
  const argument = creation.arguments?.[0];
  if (!argument) throw new Error(`${source.fileName}: missing worker entry`);
  const entry = resolve(argument);
  const options = creation.arguments?.[1];
  const evalWorker =
    options &&
    ts.isObjectLiteralExpression(options) &&
    options.properties.some(
      (p) =>
        ts.isPropertyAssignment(p) &&
        p.name.getText(source) === "eval" &&
        p.initializer.kind === ts.SyntaxKind.TrueKeyword,
    );
  if (evalWorker && ts.isStringLiteralLikeNode(entry))
    return [{ file: source.fileName, inline: entry.text }];
  if (
    ts.isNewExpression(entry) &&
    entry.expression.getText(source) === "URL" &&
    entry.arguments?.[0]
  ) {
    return paths(entry.arguments[0]);
  }
  throw new Error(`${source.fileName}: cannot resolve worker entry ${entry.getText(source)}`);

  function paths(path: ts.Expression): { file: string }[] {
    if (ts.isConditionalExpression(path))
      return [...paths(path.whenTrue), ...paths(path.whenFalse)];
    let spec: string;
    if (ts.isStringLiteralLikeNode(path)) spec = path.text;
    else if (
      ts.isTemplateExpression(path) &&
      path.templateSpans.length === 1 &&
      path.templateSpans[0].expression.getText(source) === "ext"
    )
      spec = `${path.head.text}ts${path.templateSpans[0].literal.text}`;
    else throw new Error(`${source.fileName}: unknown worker URL ${path.getText(source)}`);
    if (spec.startsWith(".") && pathEndsWith(spec, ".js")) {
      // Built workers sit beside their hosts: inspect the matching TypeScript source AND a
      // JavaScript file that exists at the URL itself (Codex recheck 3: a plain worker.ts must
      // not hide a native worker.js the URL really loads). Neither found fails.
      const found: { file: string }[] = [];
      for (const candidate of [`${spec.slice(0, -3)}.ts`, spec]) {
        try {
          found.push({ file: resolveImport(candidate, source.fileName) });
        } catch {
          /* Not there: the other candidate may be. */
        }
      }
      if (found.length) return found;
    }
    return [{ file: resolveImport(spec, source.fileName) }];
  }
}

export function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return /^(node_modules|dist|fixtures|__tests__)$/.test(entry.name) ? [] : sources(path);
    return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) ? [path] : [];
  });
}
