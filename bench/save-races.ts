// The moment a safe save cannot close (hunt W, docs/hunts-plan.md; `write/lost-words.test.ts`
// describes it): between the writer's last look at a note and the rename that puts the new file in
// place, a version another app renames into place is written over unread. This counts how often,
// for real: a second process plays the other app, renaming its next version over one note every
// 20 to 180 ms, while the vault's writer saves the same note as fast as it can, each save over
// whatever it last read. Every version of the other app's that a save of Pompom's replaced must
// have been read by that save (and so kept in recent saves); the ones that were not are counted
// and timed. Nothing here is a budget: it is a measure, to judge a fix by (the system's own
// exchange of two names, which Node does not offer). Writes only to the system temp folder.
// Usage: pnpm bench:save-races [seconds, default 30]
// First figures, reference Mac, 14 November 2026, three runs: 0 of 344 replaced unread in 40 s,
// 2 of 264 in 30 s, 1 of 164 in 20 s; each time the other app's rename (0.4 to 0.7 ms) was under
// way as the writer made its last checks, so the moment is as wide as that rename, not as narrow
// as the writer's own few millionths of a second.
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256, Vault, VaultWriter, WriteConflict } from "@pompom/core";

const first = (text: string) => text.split("\n")[0] as string;

/** The other app, in a process of its own: its next version renamed over the note, again and again. */
function otherApp(dir: string): void {
  const note = join(dir, "vault", "Note.md");
  const log = join(dir, "other.log");
  const lines: string[] = [];
  for (let k = 1; !existsSync(join(dir, "stop")); k++) {
    const tmp = join(dir, `sync-${k}`);
    writeFileSync(tmp, `theirs-${k}\n${"x".repeat(2000)}\n`);
    let found = "";
    try {
      found = first(readFileSync(note, "utf8"));
    } catch {
      // Between two names for a moment: nothing found.
    }
    const began = process.hrtime.bigint();
    renameSync(tmp, note);
    lines.push(`${k}\t${found}\t${began}\t${process.hrtime.bigint()}`);
    if (lines.length >= 200) appendFileSync(log, `${lines.splice(0).join("\n")}\n`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + Math.random() * 160);
  }
  if (lines.length) appendFileSync(log, `${lines.join("\n")}\n`);
}

async function main(seconds: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pompom-save-races-"));
  const root = join(dir, "vault");
  mkdirSync(root);
  writeFileSync(join(root, "Note.md"), "start\n");
  const steps = new Map<string, bigint>();
  const writer = new VaultWriter(new Vault(root), join(dir, "cache"), {
    hold: true,
    at: (step) => steps.set(step, process.hrtime.bigint()),
  });
  try {
    const child = spawn(
      process.execPath,
      [...process.execArgv, new URL(import.meta.url).pathname, "--other-app", dir],
      { stdio: "inherit" },
    );
    const end = Date.now() + seconds * 1000;
    /** Each save made: what it had read, and when it began its last checks and was in place. */
    const made = new Map<string, { read: string; checks: bigint; inPlace: bigint }>();
    let tries = 0;
    let conflicts = 0;
    let changedAfter = 0;
    while (Date.now() < end) {
      let read: Buffer;
      try {
        read = readFileSync(join(root, "Note.md"));
      } catch {
        continue;
      }
      tries++;
      try {
        const r = writer.write({
          path: "Note.md",
          content: `mine-${tries}\n${"y".repeat(2000)}\n`,
          expected: sha256(read),
          author: "you",
          reason: "Edited",
        });
        made.set(`mine-${tries}`, {
          read: first(read.toString("utf8")),
          checks: steps.get("before-rename") as bigint,
          inPlace: steps.get("renamed") as bigint,
        });
        if (r.changedAfter) changedAfter++;
      } catch (error) {
        if (!(error instanceof WriteConflict)) throw error;
        conflicts++;
      }
    }
    writeFileSync(join(dir, "stop"), "");
    await new Promise((r) => child.on("exit", r));
    const seen = readFileSync(join(dir, "other.log"), "utf8")
      .trim()
      .split("\n")
      .map((l) => l.split("\t") as [string, string, string, string]);
    const readBySaves = new Set([...made.values()].map((v) => v.read));
    const kept = new Set(
      writer.records
        .versions("Note.md")
        .map((v) => first(writer.records.content(v.id)?.toString("utf8") ?? "")),
    );
    // The other app's version k was replaced by Pompom if, at its next turn, the other app found
    // a save of Pompom's in the note's place.
    let replaced = 0;
    const unread: string[] = [];
    for (let i = 0; i + 1 < seen.length; i++) {
      const [k, , began, ended] = seen[i] as [string, string, string, string];
      if (!/^mine-/.test((seen[i + 1] as [string, string, string, string])[1])) continue;
      replaced++;
      const name = `theirs-${k}`;
      if (readBySaves.has(name)) continue;
      const over = [...made.entries()]
        .filter(([, v]) => v.inPlace > BigInt(ended))
        .sort((a, b) => Number(a[1].inPlace - b[1].inPlace))[0];
      const ms = (a: bigint, b: bigint) => (Number(a - b) / 1e6).toFixed(2);
      unread.push(
        `${name}: its rename took ${ms(BigInt(ended), BigInt(began))} ms; written over by ${over?.[0]}, which had read ${over?.[1].read} and began its last checks ${over ? ms(BigInt(began), over[1].checks) : "?"} ms before that rename began; in recent saves: ${kept.has(name)}`,
      );
    }
    console.log(
      `${seconds} s: Pompom tried ${tries} saves, made ${made.size}, was refused ${conflicts} as conflicts, and was told ${changedAfter} times of a change just after.`,
    );
    console.log(
      `The other app put ${seen.length} versions in place; Pompom replaced ${replaced} of them, ${unread.length} unread.`,
    );
    for (const u of unread) console.log(`  ${u}`);
  } finally {
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--other-app") otherApp(process.argv[3] as string);
else await main(Number(process.argv[2] ?? 30));
