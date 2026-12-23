// The parse uses TypeScript 7's preview API (`typescript/unstable/*`, 7.0.2 as pinned in the root
// package.json): 7 has no createSourceFile. A TypeScript bump may move it; fix the imports then.
import { resolve } from "node:path";
import fc from "fast-check";
import { isStringLiteral, isVariableDeclaration, type Node } from "typescript/unstable/ast";
import { createVirtualFileSystem } from "typescript/unstable/fs";
import { API, type Program } from "typescript/unstable/sync";
import { expect, test } from "vitest";
import { arbNote } from "./note.ts";
import { arbStepsFree } from "./steps.ts";
import { toTest } from "./to-test.ts";

// TypeScript 7 removed createSourceFile. Parse a fresh in-memory project for each draw so
// compiler snapshots cannot retain a prior virtual file's contents. No fixture is written.
function parse(source: string, inspect: (program: Program, file: string) => void) {
  // Forward slashes: the virtual file system splits and keys paths on "/" only, and TypeScript asks
  // for files that way, so on Windows a backslashed key is never found and no project opens
  // (the Windows Server test machine, 29 November 2026).
  const config = resolve("walk-reproduction/tsconfig.json").replaceAll("\\", "/");
  const file = resolve("walk-reproduction/repro.ts").replaceAll("\\", "/");
  const fs = createVirtualFileSystem({
    [config]: JSON.stringify({ compilerOptions: { noLib: true, types: [] }, files: [file] }),
    [file]: source,
  });
  const api = new API({ fs });
  try {
    const snapshot = api.updateSnapshot({ openProjects: [config] });
    try {
      const program = snapshot.getProject(config)?.program;
      expect(program).toBeDefined();
      if (program) inspect(program, file);
    } finally {
      snapshot.dispose();
    }
  } finally {
    api.close();
  }
}

test("reproduction parses as TypeScript and its literals round-trip exactly", () => {
  fc.assert(
    fc.property(
      arbNote({ maxBytes: 2048 }),
      arbStepsFree({ max: 6 }),
      fc.string(),
      (drawn, steps, title) => {
        const note = { ...drawn, text: `${drawn.text}\n\` \${oops} \\ \uFEFF\r\n\u2028\u2029` };
        const source = toTest(note, steps, title);
        parse(source, (program, file) => {
          expect(program.getSyntacticDiagnostics(file)).toEqual([]);
          const parsed = program.getSourceFile(file);
          expect(parsed).toBeDefined();
          const literals: string[] = [];
          const declarations: string[] = [];
          const visit = (node: Node) => {
            if (isStringLiteral(node)) literals.push(JSON.parse(node.getText()));
            if (isVariableDeclaration(node) && node.initializer) {
              const name = node.name.getText();
              declarations.push(name);
              if (name === "note") expect(JSON.parse(node.initializer.getText())).toEqual(note);
              if (name === "steps") expect(JSON.parse(node.initializer.getText())).toEqual(steps);
            }
            node.forEachChild(visit);
          };
          if (parsed) visit(parsed);
          expect(declarations).toEqual(["note", "steps"]);
          expect(literals).toContain(note.text);
          expect(literals).toContain(title);
          expect(source).toContain("await walk(note, steps)");
          for (const p of note.pictures) expect(literals).toContain(p.name);
        });
      },
    ),
    { seed: 17, numRuns: 30 },
  );
  parse("const broken = ;", (program, file) => {
    expect(program.getSyntacticDiagnostics(file).length).toBeGreaterThan(0);
  });
});
