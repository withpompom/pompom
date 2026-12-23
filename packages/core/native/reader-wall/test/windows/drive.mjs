// Drives the Windows wall from outside as Pompom will (docs/picture-reader-plan.md, step 3 tests):
// node drive.mjs <pompom-wall.exe> <node.exe> <folder granted read-only> <user home>
// Each line must start "ok". Run on the Windows 11 test machine by run.ps1.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";

const [, , wall, node, dir, home] = process.argv;
// Node's program alone (Codex review): nothing else of its folder is opened to the reader.
const base = ["--rx", node, "--ro", dir];
const flags = ["--preserve-symlinks", "--preserve-symlinks-main"];
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}\\a.txt`, "hello");
const say = (ok, what) => console.log(`${ok ? "ok   " : "FAIL "}${what}`);

function run(args, { ctl = true, input = "", ms = 60_000 } = {}) {
  return new Promise((res) => {
    const c = spawn(wall, args, { stdio: ["pipe", "pipe", "pipe", ...(ctl ? ["pipe"] : [])] });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => c.kill(), ms);
    const started = Date.now();
    c.on("close", (code) => {
      clearTimeout(t);
      res({ code, out, err, ms: Date.now() - started });
    });
    c.stdin.on("error", () => {});
    c.stdio[3]?.on("error", () => {});
    c.stdin.end(input);
  });
}

// Bad arguments.
say((await run(["--ro", "relative", "--", node])).code === 2, "a relative path refused (2)");
say((await run(["--ro", "\\\\server\\share", "--", node])).code === 2, "a share refused (2)");
say((await run([])).code === 2, "no program (2)");

say(
  (await run([...base, "--", node, "-e", "0"], { ctl: false })).code === 2,
  "no control pipe, no reader (2)",
);

// Grants at install, then the probe inside.
say((await run(["--grant", ...base])).code === 0, "grants made (--grant)");
writeFileSync(
  `${dir}\\probe.mjs`,
  (await import("node:fs")).readFileSync(new URL("./probe.mjs", import.meta.url)),
);
const p = await run([...base, "--", node, ...flags, `${dir}\\probe.mjs`, dir, home, "--no-spawn"]);
const lines = p.out.split(/\r?\n/).filter((l) => /^(ok|LEAK|BROKE)/.test(l));
say(
  lines.length > 15 && lines.every((l) => l.startsWith("ok")),
  `probe: ${lines.filter((l) => l.startsWith("ok")).length} of ${lines.length} ok`,
);
for (const l of p.out.split(/\r?\n/).filter((l) => l && !l.startsWith("ok")))
  console.log(`     ${l}`);
for (const l of lines.filter((l) => l.startsWith("ok"))) console.log(`     ${l}`);
// The probe wrote into its AppContainer's own folder; the helper emptied it when the reader ended.
const ac = `${process.env.LOCALAPPDATA}\\Packages\\pompom.reader.0\\AC`;
let left = [];
try {
  const walk = (d) =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(`${d}\\${e.name}`) : [`${d}\\${e.name}`],
    );
  left = walk(ac);
} catch (e) {
  left = [`(${e.code})`];
}
say(
  left.length === 0,
  `its own folder emptied after the run (${left.length} left${left.length ? `: ${left.slice(0, 3).join(", ")}` : ""})`,
);

// The control pipe: a budget ends a reader past it; each budget starts the count again. The Job
// checks its time now and then, not at once (measured 8 November: 1 to 5 s late), so the burns are
// long beside the budgets.
writeFileSync(
  `${dir}\\burn.mjs`,
  `
const burn = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
const ms = Number(process.argv[2]);
process.stdin.on("data", (d) => { for (const c of String(d)) if (c === "b") { burn(ms); process.stdout.write("."); } });
process.stdin.on("end", () => process.exit(0));
`,
);
async function burns(budgets, ms) {
  // One budget line, then one burn of ms, for each.
  const c = spawn(wall, [...base, "--", node, ...flags, `${dir}\\burn.mjs`, String(ms)], {
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  let dots = 0;
  c.stdin.on("error", () => {});
  c.stdio[3].on("error", () => {});
  c.stdout.on("data", (d) => (dots += String(d).split(".").length - 1));
  let acks = [];
  let text = "";
  c.stdio[3].on("data", (d) => {
    text += d;
    acks = text.split("\n");
  });
  const done = new Promise((res) => c.on("close", (code) => res(code)));
  for (const b of budgets) {
    const id = ++ackId;
    c.stdio[3].write(`budget ${b} ${id}\n`);
    // The picture starts only when the helper says its limit is set.
    for (let i = 0; i < 100 && !acks.includes(`ok ${id}`); i++)
      await new Promise((r) => setTimeout(r, 20));
    if (b !== "x") acked += acks.includes(`ok ${id}`) ? 1 : 0;
    c.stdin.write("b");
    const want = dots + 1;
    const until = Date.now() + ms + 8000;
    while (dots < want && Date.now() < until && c.exitCode === null)
      await new Promise((r) => setTimeout(r, 50));
  }
  c.stdin.end();
  return { code: await done, dots };
}
let ackId = 0;
let acked = 0;
const over = await burns([500], 10_000);
say(
  over.dots === 0 && over.code === 120,
  `a 10 s burn past a 0.5 s budget ends the reader, said as 120 (exit ${over.code})`,
);
const each = await burns([4000, 4000, 4000], 3000);
say(
  each.dots === 3 && each.code === 0,
  `three 3 s burns each within a fresh 4 s budget run (${each.dots} burns, exit ${each.code})`,
);
say(acked === 4, `each budget acknowledged before its picture (${acked} of 4)`);
const none = await burns([4000, 0, 0], 3000);
say(
  none.dots === 3 && none.code === 0,
  `budget 0 takes the limit away (${none.dots} burns, exit ${none.code})`,
);
const bad = await burns(["x"], 0);
say(bad.code === 126, `a control line not its own ends it (exit ${bad.code})`);

// The pipe closing (Pompom gone) ends the reader, whatever the reader does.
const held = spawn(wall, [...base, "--", node, ...flags, `${dir}\\burn.mjs`, "1000"], {
  stdio: ["pipe", "pipe", "pipe", "pipe"],
});
held.stdin.on("error", () => {});
held.stdio[3].on("error", () => {});
const heldDone = new Promise((r) => held.on("close", (code) => r(code)));
await new Promise((r) => setTimeout(r, 1500));
held.stdio[3].destroy();
const heldCode = await Promise.race([
  heldDone,
  new Promise((r) => setTimeout(() => r("still running"), 8000)),
]);
held.kill();
say(heldCode === 126, `its control pipe closing ends the reader (exit ${heldCode})`);

// One run a room: a sixth at once finds none free.
writeFileSync(
  `${dir}\\wait.mjs`,
  "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));",
);
const rooms = [];
for (let i = 0; i < 4; i++) {
  const c = spawn(wall, [...base, "--", node, ...flags, `${dir}\\wait.mjs`], {
    stdio: ["pipe", "ignore", "ignore", "pipe"],
  });
  c.stdio[3].on("error", () => {});
  c.stdin.on("error", () => {});
  rooms.push(c);
  await new Promise((r) => setTimeout(r, 700));
}
const full = await run([...base, "--", node, ...flags, `${dir}\\wait.mjs`]);
say(full.code === 122, `a fifth reader at once finds no free room (exit ${full.code})`);
for (const c of rooms) c.stdin.end();
await new Promise((r) => setTimeout(r, 1500));

// What a reader leaves is gone before the next: a junction out of its folder is only removed as a
// link, and a name past the old MAX_PATH limit goes too.
const victim = `${dir}\\victim`;
mkdirSync(victim, { recursive: true });
writeFileSync(`${victim}\\keep.txt`, "keep");
writeFileSync(
  `${dir}\\leave.mjs`,
  `import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
const t = process.env.TEMP; mkdirSync(t, { recursive: true });
let out = "refused";
try { symlinkSync(${JSON.stringify(victim)}, t + "\\\\out", "junction"); out = "made"; } catch {}
mkdirSync(t + "\\\\inner");
try { symlinkSync(t + "\\\\inner", t + "\\\\in", "junction"); } catch {}
let d = "\\\\\\\\?\\\\" + t;
for (let i = 0; i < 40; i++) { d += "\\\\" + "x".repeat(20); mkdirSync(d); }
writeFileSync(d + "\\\\deep.txt", "deep");
writeFileSync(t + "\\\\ro.txt", "ro", { mode: 0o444 });
writeFileSync(t.replace(/\\\\Temp$/, "") + ":carry", "carried");
writeFileSync(t + "\\\\ready", "");
const until = Date.now() + 20000;
while (!existsSync(t + "\\\\j") && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
process.stdout.write("left " + out);`,
);
writeFileSync(
  `${dir}\\seek.mjs`,
  `import { readFileSync } from "node:fs";
try { readFileSync(process.env.TEMP.replace(/\\\\Temp$/, "") + ":carry"); process.stdout.write("found"); }
catch { process.stdout.write("gone"); }`,
);
// Windows refuses a sandboxed process a junction to a folder it cannot write, so the one pointing
// out is planted from outside while the reader runs: its removal is what is being tested.
const leaving = run([...base, "--", node, ...flags, `${dir}\\leave.mjs`]);
let planted = false;
for (let i = 0; i < 400 && !planted; i++) {
  if (existsSync(`${ac}\\Temp\\ready`)) {
    symlinkSync(victim, `${ac}\\Temp\\j`, "junction");
    planted = true;
  } else await new Promise((r) => setTimeout(r, 50));
}
say(planted, "a junction out of its folder planted while the reader runs");
const lf = await leaving;
const remains = (() => {
  try {
    const walk = (d) =>
      readdirSync(`\\\\?\\${d}`, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? [`${d}\\${e.name}`, ...walk(`${d}\\${e.name}`)] : [`${d}\\${e.name}`],
      );
    return walk(ac);
  } catch (e) {
    return [`(${e.code})`];
  }
})();
say(
  lf.out === "left refused",
  `a reader cannot make a junction out, and left its own, a long path, a read-only file and a stream (${lf.out} ${lf.err.trim()})`,
);
say(
  remains.length === 0,
  `all gone after it (${remains.length} left: ${remains.slice(0, 2).join(", ")})`,
);
say(existsSync(`${victim}\\keep.txt`), "the junction's target untouched");
const seek = await run([...base, "--", node, ...flags, `${dir}\\seek.mjs`]);
say(seek.out === "gone", `a stream left on its own folder is gone from the next run (${seek.out})`);

// Memory: the Job's cap.
writeFileSync(
  `${dir}\\grow.mjs`,
  "const a = []; for (;;) a.push(Buffer.alloc(16 * 1024 * 1024, 1));",
);
const g = await run(["--mem", "200", ...base, "--", node, ...flags, `${dir}\\grow.mjs`], {
  ms: 30_000,
});
say(g.code === 121, `a reader growing past --mem 200 is ended, said as 121 (exit ${g.code})`);

// What a start costs, the profile deleted and made again each run: for the reading budget.
const started = [];
for (let i = 0; i < 6; i++) started.push((await run([...base, "--", node, "-e", "0"])).ms);
const bare = [];
for (let i = 0; i < 3; i++) {
  const t0 = Date.now();
  await new Promise((r) => spawn(node, ["-e", "0"]).on("close", r));
  bare.push(Date.now() - t0);
}
say(true, `a start under the wall ${started.join(", ")} ms; Node alone ${bare.join(", ")} ms`);

// Its own desktop: never the one the helper was started on.
writeFileSync(`${dir}\\desk.mjs`, "process.stdout.write('started')");
const dk = await run([...base, "--", node, ...flags, `${dir}\\desk.mjs`]);
say(
  dk.code === 0 && dk.out === "started",
  `starts on a desktop of its own (exit ${dk.code}${dk.err ? `: ${dk.err.trim()}` : ""})`,
);

// Uninstall: the profile and grants gone.
say((await run(["--revoke", ...base])).code === 0, "grants taken away, profiles kept (--revoke)");
say((await run(["--grant", ...base])).code === 0, "grants made again after --revoke");
say((await run(["--remove", ...base])).code === 0, "grants and profile removed (--remove)");
