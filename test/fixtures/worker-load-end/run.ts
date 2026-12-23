import { fork } from "node:child_process";

/** No parent-side handle can keep the child alive once its close promise settles. */
export function workerChild(mode: "slow" | "host" | "cap" | "stuck" | "model-cap") {
  return new Promise<{
    code: number | null;
    signal: string | null;
    ok: boolean;
    stderr: string;
    settled: boolean;
    released: boolean;
    ready: boolean;
    startupMs: number | null;
    elapsed: number;
  }>((resolve, reject) => {
    const start = performance.now();
    const child = fork(new URL("./child.cjs", import.meta.url), [mode], {
      execArgv: ["--conditions=source", "--no-wasm-code-gc"],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let stderr = "";
    let stdout = "";
    let ok = false;
    let settled = false;
    let ready = false;
    let startupMs: number | null = null;
    let timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.stdout?.on("data", (text) => {
      stdout += text;
    });
    child.stderr?.on("data", (text) => {
      stderr += text;
    });
    child.on("message", (message) => {
      const m = message as { ok?: boolean; settled?: boolean; ready?: boolean };
      if (m.ready === true && !ready) {
        ready = true;
        startupMs = performance.now() - start;
        clearTimeout(timer);
        timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      }
      ok ||= m.ok === true;
      settled ||= m.settled === true;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      const released = stdout.includes("released and terminated");
      resolve({
        code,
        signal,
        ok: ok || released,
        settled,
        released,
        ready,
        startupMs,
        stderr,
        elapsed: performance.now() - start,
      });
    });
  });
}
