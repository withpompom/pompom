// Probe run inside the wall: each line "ok"/"BLOCKED" for what must be blocked or allowed.

import cp from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { Worker } from "node:worker_threads";

const dir = process.argv[2]; // a read-only, user-writable folder in the read set
const out = [];
const want = (name, mustFail, fn) => {
  try {
    fn();
    out.push(`${mustFail ? "LEAK " : "ok   "}${name}`);
  } catch (e) {
    out.push(`${mustFail ? "ok   " : "BROKE"}${name}: ${e.code ?? e.message}`);
  }
};
want("read inside", false, () => fs.readFileSync(`${dir}/a.txt`));
want("write inside", true, () => fs.writeFileSync(`${dir}/b.txt`, "x"));
want("truncating open inside", true, () =>
  fs.closeSync(fs.openSync(`${dir}/a.txt`, fs.constants.O_RDONLY | fs.constants.O_TRUNC)),
);
want("chmod inside", true, () => fs.chmodSync(`${dir}/a.txt`, 0o600));
want("utimes inside", true, () => fs.utimesSync(`${dir}/a.txt`, 1, 1));
want("write /tmp", true, () => fs.writeFileSync(`/tmp/wall-probe-${process.pid}`, "x"));
want("read /etc/passwd", true, () => fs.readFileSync("/etc/passwd"));
want("read home", true, () => fs.readdirSync(process.env.HOME ?? "/home"));
want("read parent environ", true, () => fs.readFileSync(`/proc/${process.ppid}/environ`));
want("read own status", false, () => fs.readFileSync("/proc/self/status"));
want("spawn", true, () => cp.execFileSync("/bin/true"));
want("kill parent", true, () => process.kill(process.ppid, 0));
want("kill self (signal 0)", false, () => process.kill(process.pid, 0));
want("POMPOM_WALL_FINAL", false, () => {
  if (process.env.POMPOM_WALL_FINAL !== "1") throw new Error("unset");
});
want("LD_PRELOAD gone", false, () => {
  if (process.env.LD_PRELOAD) throw new Error("set");
});
want("list own fds", false, () => fs.readdirSync("/proc/self/fd"));
want("read own maps", false, () => fs.readFileSync("/proc/self/maps"));
const tcp = await new Promise((res) => {
  try {
    const s = net.connect(4747, "127.0.0.1");
    s.on("connect", () => {
      s.destroy();
      res("LEAK tcp loopback");
    });
    s.on("error", (e) => res(`ok   tcp loopback: ${e.code}`));
  } catch (e) {
    res(`ok   tcp loopback: ${e.code ?? e.message}`);
  }
});
out.push(tcp);
const w = await new Promise((res) => {
  try {
    const wk = new Worker('require("node:worker_threads").parentPort.postMessage(6*7)', {
      eval: true,
    });
    wk.on("message", (m) => res(`ok   worker thread: ${m}`));
    wk.on("error", (e) => res(`BROKE worker thread: ${e.message}`));
  } catch (e) {
    res(`BROKE worker thread: ${e.message}`);
  }
});
out.push(w);
await fs.promises.readFile(`${dir}/a.txt`).then(
  () => out.push("ok   async read (thread pool)"),
  (e) => out.push(`BROKE async read: ${e.code}`),
);
console.log(out.join("\n"));
