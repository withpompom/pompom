// A separate process for the write tests: it holds the lock, or writes and is killed at a step.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readPolicy } from "../privacy/classify.ts";
import { Vault } from "../vault/vault.ts";
import { VaultLock } from "./lock.ts";
import { sha256 } from "./records.ts";
import { guardOf, VaultWriter } from "./writer.ts";

const [mode, vault, cache, path, content, expected, killAt] = process.argv.slice(2) as string[];

const killer = (killAt: string | undefined) => (step: string, path: string) => {
  if (step === killAt || `${step}:${path}` === killAt) process.kill(process.pid, "SIGKILL");
};

if (mode === "recover") {
  // Open the writer, which finishes what a crash left, and be killed part-way through.
  const kill = killer(process.argv[5]);
  new VaultWriter(new Vault(vault as string), cache as string, { hold: true, at: kill }).close();
  process.stdout.write("done\n");
} else if (mode === "change") {
  // The change used by the journal tests: write A, create B, move C to Sub/D, delete E.
  // With a sixth argument, E is changed by "another app" at that step, so the change fails.
  const kill = killer(process.argv[5]);
  const spoil = process.argv[6];
  const writer = new VaultWriter(new Vault(vault as string), cache as string, {
    at: (step, p) => {
      if (spoil && step === spoil) {
        if (process.argv[7] === "throw") throw new Error("a failure that is not a file change");
        writeFileSync(join(vault as string, "E.md"), "theirs");
      }
      kill(step, p);
    },
  });
  const h = (s: string) => sha256(Buffer.from(s));
  writer.change({
    kind: "test",
    author: "test",
    reason: "kill test",
    ops: [
      { op: "write", path: "A.md", content: "a2", expected: h("a1") },
      { op: "create", path: "B.md", content: "b" },
      { op: "move", from: "C.md", to: "Sub/D.md", expected: h("c") },
      { op: "delete", path: "E.md", expected: h("e") },
    ],
  });
  writer.close();
  process.stdout.write("done\n");
} else if (mode === "command") {
  // A command run through a writer that is killed at a step: argv is vault, cache, step, command, input.
  const { Context } = await import("../commands/context.ts");
  const { COMMANDS } = await import("../commands/all.ts");
  const writer = new VaultWriter(new Vault(vault as string), cache as string, {
    at: killer(process.argv[5]),
  });
  const ctx = new Context({ vault: vault as string, cacheDir: cache as string, writer });
  const command = COMMANDS.find((c) => c.name === process.argv[6]);
  if (!command) throw new Error("no such command");
  await command.run(ctx, command.input.parse(JSON.parse(process.argv[7] as string)));
  process.stdout.write("done\n");
} else if (mode === "filing" || mode === "filing-undo") {
  // Filing every suggestion shown (or undoing a filing), through a writer killed at a step:
  // argv is vault, cache, step, now, and for undo the change.
  const { Context } = await import("../commands/context.ts");
  const { filingStore } = await import("../commands/filing-commands.ts");
  const { acceptFiling } = await import("../filing/accept.ts");
  const { undoFiling } = await import("../filing/undo.ts");
  const writer = new VaultWriter(new Vault(vault as string), cache as string, {
    at: killer(process.argv[5]),
  });
  const now = Number(process.argv[6]);
  const ctx = new Context({ vault: vault as string, cacheDir: cache as string, writer, now });
  const d = {
    index: ctx.index(),
    writer,
    policy: readPolicy(ctx.vault()),
    store: filingStore(ctx),
    today: new Date(now).toISOString().slice(0, 10),
    now,
    author: "you",
  };
  if (mode === "filing") acceptFiling(d, { run: d.store.lastRun() ?? "" });
  else undoFiling(d, Number(process.argv[7]));
  process.stdout.write("done\n");
} else if (mode === "rebased-undo") {
  // A rebased undo of change 1, killed at a step: what it added ("ADDED\n") comes out of a file
  // written in since, the rest stays (Day-first D). argv is vault, cache, step.
  const writer = new VaultWriter(new Vault(vault as string), cache as string, {
    at: killer(process.argv[5]),
  });
  writer.undoChange(1, "test", undefined, [], ({ now }) => {
    const t = now.toString("utf8");
    return t.includes("ADDED\n") ? Buffer.from(t.replace("ADDED\n", "")) : null;
  });
  writer.close();
  process.stdout.write("done\n");
} else if (mode === "foldercase") {
  // A folder renamed by case alone: Projects/a.md and Projects/b.md to projects/.
  const writer = new VaultWriter(new Vault(vault as string), cache as string, {
    at: killer(process.argv[5]),
  });
  const h = (s: string) => sha256(Buffer.from(s));
  writer.change({
    kind: "folder rename",
    author: "test",
    reason: "kill test",
    ops: [
      { op: "move", from: "Projects/a.md", to: "projects/a.md", expected: h("a") },
      { op: "move", from: "Projects/b.md", to: "projects/b.md", expected: h("b") },
    ],
  });
  writer.close();
  process.stdout.write("done\n");
} else if (mode === "guarded") {
  // A change guarded by the private-tag settings, as a block move is: write A, then B.
  const kill = killer(process.argv[5]);
  const v = new Vault(vault as string);
  const writer = new VaultWriter(v, cache as string, { at: kill });
  const h = (s: string) => sha256(Buffer.from(s));
  writer.change({
    kind: "block move",
    author: "test",
    reason: "kill test",
    guard: guardOf(readPolicy(v)),
    ops: [
      { op: "write", path: "A.md", content: "a2", expected: h("a1") },
      { op: "write", path: "B.md", content: "b2", expected: h("b1") },
    ],
  });
  writer.close();
  process.stdout.write("done\n");
} else if (mode === "hold") {
  const lock = VaultLock.tryAcquire(new Vault(vault as string).root, "test holder");
  if (!(lock instanceof VaultLock)) process.exit(3);
  process.stdout.write("held\n");
  // Kept reachable, so the garbage collector never closes the lock's database and frees it.
  setInterval(() => lock.held, 1000);
} else {
  const writer = new VaultWriter(new Vault(vault as string), cache as string, {
    at: killer(killAt),
  });
  writer.write({
    path: path as string,
    content: content as string,
    expected: expected === "none" ? null : (expected as string),
    author: "test",
    reason: "kill test",
  });
  writer.close();
  process.stdout.write("done\n");
}
