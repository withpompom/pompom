import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";

const slashed = (path: string) => path.replaceAll("\\", "/");

function testSources(dir: string, all = false): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", "dist", ".git"].includes(entry.name)) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return testSources(path, all);
    return entry.name.endsWith(all ? ".ts" : ".test.ts") ? [slashed(path)] : [];
  });
}

export function bareServerCloses(root: string) {
  const files = [
    ...testSources(join(root, "test"), true),
    ...testSources(join(root, "packages")),
    ...testSources(join(root, "apps")),
  ];
  const config = slashed(join(root, "test/.server-close-guard.json"));
  const api = new API({
    fs: {
      readFile: (file) =>
        slashed(file) === config
          ? JSON.stringify({
              compilerOptions: {
                target: "esnext",
                module: "nodenext",
                customConditions: ["source"],
                strictNullChecks: true,
                allowImportingTsExtensions: true,
                noEmit: true,
              },
              files,
            })
          : undefined,
      fileExists: (file) => (slashed(file) === config ? true : undefined),
    },
  });
  const snapshot = api.updateSnapshot({ openProjects: [config] });
  try {
    const project = snapshot.getProject(config);
    if (!project) throw new Error("Missing server-close guard project");
    const { checker, program } = project;
    const found: { file: string; line: number; start: number; end: number; receiver: string }[] =
      [];
    for (const file of files) {
      if (file === slashed(join(root, "test/close-server.ts"))) continue;
      const text = readFileSync(file, "utf8");
      if (!text.includes(".close")) continue;
      const source = program.getSourceFile(file);
      if (!source) throw new Error(`Missing guard source: ${file}`);
      const walk = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "close"
        ) {
          const receiver = node.expression.expression;
          const type = checker.getTypeAtLocation(receiver);
          const present = type && checker.getNonNullableType(type);
          if (present && checker.getPropertyOfType(present, "workersExited")) {
            const start = node.getStart(source);
            found.push({
              file: relative(root, file),
              line: text.slice(0, start).split("\n").length,
              start,
              end: node.end,
              receiver: receiver.getText(source),
            });
          }
        }
        node.forEachChild(walk);
      };
      walk(source);
    }
    return found;
  } finally {
    snapshot.dispose();
    api.close();
  }
}
