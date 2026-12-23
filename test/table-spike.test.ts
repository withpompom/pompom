// The table cell editor's tests run alone, for the typing timing in a cell on a quiet machine
// (test/table-cells.ts says how). On every branch they run inside the editing stage instead.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { beforeAll } from "vitest";
import "./table-cells.ts";

beforeAll(() => {
  execFileSync("pnpm", ["--filter", "@pompom/web", "build"], {
    cwd: join(import.meta.dirname, ".."),
    stdio: "ignore",
  });
}, 120_000);
