// On this Mac: a file Pompom's own search found opens at once outside the places macOS guards, and
// inside them the panel starts at the file, saying why (26 November 2026, decision 7 "b",
// docs/markdown-reader-plan.md, "Finding and choosing files from Pompom"). The report the same
// day: clicking a found file showed the macOS panel instead of opening it.
//
// The real server and page; Spotlight and the panel are stand-ins. The file outside the guarded
// places has to be in the home folder (On this Mac lists nothing else), so the check makes its own
// folder there and removes it after. The guarded row's folder is never made: only its name is
// judged, so nothing in Documents is looked at.
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const home = realpathSync.native(homedir());
const tag = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const outside = join(home, `Pompom Whiskers ${tag}`);
const outsideFile = join(outside, `Otterlantern ${tag}.md`);
const guardedFile = join(
  home,
  "Documents",
  `Pompom Whiskers ${tag}`,
  `Otterlantern diary ${tag}.md`,
);

const line = (path: string) =>
  `${path}   kMDItemLastUsedDate = (null)   kMDItemContentModificationDate = (null)   kMDItemContentType = net.daringfireball.markdown\0`;

/** Spotlight's stand-in: the two rows, whatever is asked. */
const spotlight = (_program: string, _args: string[]) => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    kill: () => true,
  });
  setImmediate(() => {
    child.stdout.write(line(outsideFile) + line(guardedFile));
    setImmediate(() => {
      child.exitCode = 0;
      child.emit("close", 0);
    });
  });
  return child as unknown as ChildProcess;
};

/** What the panel was asked; Cancel always. */
const asked: { at?: string; message: string; pick?: string }[] = [];

let h: Harness;
let work: string;
describe.runIf(process.platform === "darwin")(
  "On this Mac opens a found file (decision 7 b)",
  () => {
    beforeAll(async () => {
      mkdirSync(outside);
      writeFileSync(outsideFile, "# Otterlantern\n\nThe lantern for the otter's den.\n");
      work = mkdtempSync(join(tmpdir(), "pompom-whiskers-mac-"));
      h = await startHarness({
        server: {
          spotlight,
          chooser: async (o) => {
            asked.push(o);
            return undefined;
          },
          guardedFolders: {
            home: work,
            statePath: join(work, "guarded.json"),
            read: async () => [],
            openSettings: async () => {},
          },
        },
      });
    }, 180_000);
    afterAll(async () => {
      await h?.close();
      rmSync(outside, { recursive: true, force: true });
      if (work) rmSync(work, { recursive: true, force: true });
    });

    /** The command bar with the two rows found. */
    const find = async () => {
      const w = await watchedPage(h);
      await w.page.keyboard.press("Meta+k");
      await w.page.locator(".bar-input").waitFor();
      await w.page.keyboard.type("Otterlantern");
      await expect.poll(() => w.page.locator(".bar-mac-row").count(), { timeout: 10_000 }).toBe(2);
      return w;
    };

    test("a file outside the guarded places opens at once, with no panel", async () => {
      const w = await find();
      try {
        await w.page.locator(".bar-mac-open", { hasText: `Otterlantern ${tag}.md` }).click();
        await expect.poll(() => w.page.url(), { timeout: 10_000 }).toMatch(/#\/opened\/[^/]+$/);
        await w.page
          .locator(".live-editor .cm-content", { hasText: "lantern for the otter" })
          .waitFor();
        await settled(w.page);
        expect(asked).toEqual([]);
        // No "Choose a file" line flashed for a window that never opened.
        expect(await w.page.getByText("Choose a file in the window that opened").count()).toBe(0);
        expect(w.problems).toEqual([]);
      } finally {
        await w.page.close();
      }
    }, 60_000);

    test("a file in Documents keeps the panel, at its folder with the file picked, saying why", async () => {
      const w = await find();
      try {
        await w.page.locator(".bar-mac-open", { hasText: `Otterlantern diary ${tag}.md` }).click();
        await expect.poll(() => asked.length, { timeout: 10_000 }).toBe(1);
        expect(asked[0]).toEqual({
          at: join(home, "Documents", `Pompom Whiskers ${tag}`),
          message: `macOS guards your Documents folder: press Open to let Pompom open “Otterlantern diary ${tag}.md”`,
          ifFree: true,
          pick: `Otterlantern diary ${tag}.md`,
        });
        // Cancel opens nothing.
        expect(w.page.url()).not.toMatch(/#\/opened\//);
        expect(w.problems).toEqual([]);
      } finally {
        await w.page.close();
      }
    }, 60_000);
  },
);
