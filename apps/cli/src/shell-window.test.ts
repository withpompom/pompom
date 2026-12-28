import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

const { preview, start } = vi.hoisted(() => ({ preview: vi.fn(), start: vi.fn() }));
vi.mock("./dock-preview.ts", () => ({ dockPreview: preview }));
vi.mock("@pompom/server", () => ({ startServer: start }));

import { SHELL, wrapWords } from "./shell.ts";

afterEach(() => vi.clearAllMocks());

test("a sentence is broken between words to fit the window, a line to copy never", () => {
  const said = "Pompom is running, and starts automatically whenever you turn on your computer.";
  const lines = wrapWords(said, 30).split("\n");
  expect(lines.length).toBeGreaterThan(2);
  expect(lines.every((l) => l.length <= 30)).toBe(true);
  expect(lines.join(" ")).toBe(said);
  for (const copy of [
    "  sudo add-apt-repository ppa:git-core/ppa and more words",
    'Start it with pompom serve "/Users/me/My notes" in a window',
    "Its log: /Users/me/Library/Application Support/Pompom/log",
    "Start it with pompom serve --port 0 in a window of its own",
  ])
    expect(wrapWords(copy, 30)).toBe(copy);
  // The command and its word on one line, as init's own line for a notebook not started at login.
  const serve =
    "Pompom will not start automatically. To use it, run pompom serve and keep that window open.";
  for (let w = 20; w < 100; w++) expect(wrapWords(serve, w)).toContain("pompom serve");
  expect(wrapWords(said, undefined)).toBe(said);
});

test.each([false, true])(
  "the CLI passes the constants' stand-ins only from the honoured reader: %s",
  async (honoured) => {
    preview.mockReturnValue(honoured);
    const home = process.env.POMPOM_HOME as string;
    const log = vi.fn();
    await SHELL.startServer({
      vault: join(home, "vault"),
      cacheDir: join(home, "cache"),
      port: 0,
      log,
    });
    expect(preview).toHaveBeenCalledExactlyOnceWith({ log });
    expect(start).toHaveBeenCalledTimes(1);
    const options = start.mock.calls[0]?.[0];
    expect(options.log).toBe(log);
    if (honoured) {
      expect(options.windowBuilt).toBe(true);
      expect(options.webkitGatePassed).toBe(true);
    } else {
      expect(options).not.toHaveProperty("windowBuilt");
      expect(options).not.toHaveProperty("webkitGatePassed");
    }
  },
);
