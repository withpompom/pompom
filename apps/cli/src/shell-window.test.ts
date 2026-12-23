import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

const { preview, start } = vi.hoisted(() => ({ preview: vi.fn(), start: vi.fn() }));
vi.mock("./dock-preview.ts", () => ({ dockPreview: preview }));
vi.mock("@pompom/server", () => ({ startServer: start }));

import { SHELL } from "./shell.ts";

afterEach(() => vi.clearAllMocks());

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
