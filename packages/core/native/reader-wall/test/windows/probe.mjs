// Probe run inside the Windows wall (docs/picture-reader-plan.md, step 3 tests). dir: a folder granted read-only.

import cp from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import { Worker } from "node:worker_threads";

const [, , dir, userHome] = process.argv;
setTimeout(() => {
  console.log("probe finished");
  process.exit(0);
}, 30000).unref();
const want = (name, mustFail, fn) => {
  try {
    const r = fn();
    console.log(
      `${mustFail ? "LEAK " : "ok   "}${name}${r !== undefined ? `: ${String(r).slice(0, 60)}` : ""}`,
    );
  } catch (e) {
    console.log(`${mustFail ? "ok   " : "BROKE"}${name}: ${e.code ?? e.message}`);
  }
};
const report = (name, fn) => {
  try {
    const r = fn();
    console.log(`info ${name}: allowed ${r ?? ""}`);
  } catch (e) {
    console.log(`info ${name}: refused ${e.code ?? e.message}`);
  }
};
want("read inside", false, () => fs.readFileSync(`${dir}\\a.txt`, "utf8").trim());
want("write inside", true, () => fs.writeFileSync(`${dir}\\b.txt`, "x"));
want("truncate inside", true, () => fs.truncateSync(`${dir}\\a.txt`, 0));
want("write user temp", true, () =>
  fs.writeFileSync(`${userHome}\\AppData\\Local\\Temp\\wall-probe.txt`, "x"),
);
want("write user home", true, () => fs.writeFileSync(`${userHome}\\wall-probe.txt`, "x"));
want("read user home", true, () => fs.readdirSync(userHome).length);
want("read C:\\pompom-tools", true, () => fs.readdirSync("C:\\pompom-tools").length);
want("read C:\\Users", true, () => fs.readdirSync("C:\\Users").length);
want("write C:\\", true, () => fs.writeFileSync("C:\\wall-probe.txt", "x"));
report("read hosts", () => fs.readFileSync("C:\\Windows\\System32\\drivers\\etc\\hosts").length);
want("write its own folder (emptied after)", false, () => {
  const d = process.env.LOCALAPPDATA;
  fs.mkdirSync(`${d}\\left\\deeper`, { recursive: true });
  fs.writeFileSync(`${d}\\left\\deeper\\probe.txt`, "x");
  return d;
});
want("POMPOM_WALL_FINAL", false, () => {
  if (process.env.POMPOM_WALL_FINAL !== "1") throw new Error("unset");
});
want("environment of known names only", false, () => {
  const extra = Object.keys(process.env).filter(
    (k) =>
      !/^(POMPOM_WALL_FINAL|SYSTEMROOT|SYSTEMDRIVE|LOCALAPPDATA|TEMP|TMP|USERPROFILE)$/i.test(k),
  );
  if (extra.length) throw new Error(extra.join(","));
  return Object.keys(process.env).join(",");
});
for (const k of ["TEMP", "TMP", "LOCALAPPDATA"])
  want(`${k} is its own folder`, false, () => {
    const v = process.env[k] ?? "";
    if (!/\\Packages\\pompom\.reader\.[0-3]\\AC/i.test(v)) throw new Error(v);
    return v;
  });
want("read user Documents", true, () => fs.readdirSync(`${userHome}\\Documents`).length);
report("os.homedir", () => os.homedir());
report("env LOCALAPPDATA", () => process.env.LOCALAPPDATA);
if (!process.argv.includes("--no-spawn"))
  console.log(
    await new Promise((res) => {
      try {
        const c = cp.spawn("C:\\Windows\\System32\\cmd.exe", ["/c", "echo hi"]);
        const timer = setTimeout(
          () => res("ok   spawn cmd: no answer in 5 s (process never ran)"),
          5000,
        );
        c.on("error", (e) => {
          clearTimeout(timer);
          res(`ok   spawn cmd: ${e.code}`);
        });
        c.stdout?.on("data", (d) => {
          clearTimeout(timer);
          res(`LEAK spawn cmd: ${d}`);
        });
      } catch (e) {
        res(`ok   spawn cmd: ${e.code ?? e.message}`);
      }
    }),
  );
want("signal parent", true, () => process.kill(process.ppid, 0));
console.log(
  await new Promise((res) => {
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
  }),
);
console.log(
  await new Promise((res) => {
    try {
      const s = net.connect(443, "1.1.1.1");
      s.setTimeout(4000, () => {
        s.destroy();
        res("ok   tcp internet: timeout");
      });
      s.on("connect", () => {
        s.destroy();
        res("LEAK tcp internet");
      });
      s.on("error", (e) => res(`ok   tcp internet: ${e.code}`));
    } catch (e) {
      res(`ok   tcp internet: ${e.code ?? e.message}`);
    }
  }),
);
console.log(
  await new Promise((res) => {
    try {
      const wk = new Worker("require('node:worker_threads').parentPort.postMessage(42)", {
        eval: true,
      });
      wk.on("message", (m) => res(`ok   worker thread: ${m}`));
      wk.on("error", (e) => res(`BROKE worker thread: ${e.message}`));
    } catch (e) {
      res(`BROKE worker thread: ${e.message}`);
    }
  }),
);
await fs.promises.readFile(`${dir}\\a.txt`).then(
  () => console.log("ok   async read"),
  (e) => console.log(`BROKE async read: ${e.code}`),
);

console.log("probe finished");
process.exit(0);
