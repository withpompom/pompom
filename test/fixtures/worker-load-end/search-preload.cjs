// Instrument the real SQLite constructor as Node loads its CommonJS entry for the ESM worker.
const { createRequire, registerHooks } = require("node:module");
const { readFileSync } = require("node:fs");
const { pathToFileURL } = require("node:url");
const { workerData } = require("node:worker_threads");
const sqlite = pathToFileURL(createRequire(workerData.entry).resolve("better-sqlite3")).href;
registerHooks({
  load(url, context, next) {
    if (url !== sqlite) return next(url, context);
    return {
      format: "commonjs",
      shortCircuit: true,
      source:
        readFileSync(new URL(url), "utf8") +
        `
        module.exports = new Proxy(module.exports, {
          construct(target, args, receiver) {
            const db = Reflect.construct(target, args, receiver);
            Atomics.add(require('node:worker_threads').workerData.opened, 0, 1);
            return db;
          }
        });
      `,
    };
  },
});
void import(workerData.entry);
