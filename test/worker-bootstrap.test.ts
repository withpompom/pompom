import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";

it.each([false, true])(
  "bootstraps worker ACL state before entry (simulate Windows: %s)",
  async (simulateWindows) => {
    const acl = new URL("./worker-acl.ts", import.meta.url).href;
    const windows = new URL("../packages/core/src/platform/windows.ts", import.meta.url).href;
    const entry = `
    import { parentPort } from "node:worker_threads";
    (async () => {
      const { useAclAnswer } = await import(${JSON.stringify(windows)});
      const initial = useAclAnswer(undefined);
      // Exercise the Windows branch on this Mac too, within this disposable worker only.
      Object.defineProperty(process, "platform", { value: "win32" });
      await (await import(${JSON.stringify(acl)})).testWorkerAcl();
      const answer = useAclAnswer(undefined);
      parentPort.postMessage({
        bootstrapped: !!initial,
        preload: process.execArgv.some((arg) => arg.endsWith("/test/worker-bootstrap.ts")),
        acl: answer?.(["test-folder"]),
      });
    })();
  `;
    // Node's CommonJS eval worker skips --import; use an ESM entry, like the native workers.
    const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(entry)}`), {
      ...(simulateWindows
        ? {
            execArgv: [
              ...process.execArgv.filter((arg) => arg !== "--no-wasm-code-gc"),
              "--import",
              'data:text/javascript,Object.defineProperty(process,"platform",{value:"win32"})',
            ],
          }
        : {}),
    });
    const gone = once(worker, "exit");
    const [message] = await once(worker, "message");
    await gone;
    expect(message).toEqual({
      bootstrapped: simulateWindows || process.platform === "win32",
      preload: true,
      acl: {
        me: "S-1-5-21-0-0-0-1000",
        acls: [
          {
            path: "test-folder",
            owner: "S-1-5-21-0-0-0-1000",
            rules: [["S-1-5-21-0-0-0-1000", "Allow", 0x1f01ff, 0]],
          },
        ],
      },
    });
  },
);
