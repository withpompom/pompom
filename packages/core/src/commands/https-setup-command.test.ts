// The safe address's commands (docs/windows-https-plan.md, section 4): run only by the web
// screens' signed-in session, never an outside client, the terminal or MCP.
import { describe, expect, it } from "vitest";
import { httpsOffer, httpsSetup } from "./https-setup-command.ts";

describe("https offer and https setup", () => {
  it("are the browser's alone", () => {
    expect(httpsOffer.clients).toEqual(["browser"]);
    expect(httpsSetup.clients).toEqual(["browser"]);
    expect(httpsSetup.guest).toBeUndefined();
    expect(httpsSetup.local).toBeUndefined();
  });

  it("take nothing that could reach the window: only Not now", () => {
    expect(Object.keys(httpsSetup.input.shape)).toEqual(["notNow"]);
    expect(httpsSetup.input.safeParse({ vault: "C:\\elsewhere", command: "calc" }).data).toEqual(
      {},
    );
  });
});
