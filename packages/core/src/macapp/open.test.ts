// Open's parts found when read (macapp/open.ts withOpenParts): a server or command started before
// the app was built has them once it is there, the same ones each time.
import { describe, expect, it } from "vitest";
import type { Chooser } from "../opened/choose.ts";
import { withOpenParts } from "./open.ts";

describe("Open's parts, found when read", () => {
  it("are none until the app is built, then found, and the same ones kept", () => {
    let built = false;
    let made = 0;
    const find = () => {
      if (!built) return {};
      made++;
      const chooser: Chooser = async () => undefined;
      return { chooser };
    };
    const options = withOpenParts({ vault: "/v" }, ["chooser", "defaultApps"], undefined, find);
    expect((options as { chooser?: Chooser }).chooser).toBeUndefined();
    built = true;
    const first = (options as { chooser?: Chooser }).chooser;
    expect(first).toBeDefined();
    // One panel at a time holds across requests only with the same chooser.
    expect((options as { chooser?: Chooser }).chooser).toBe(first);
    expect(made).toBe(1);
    expect(options.vault).toBe("/v");
  });
});
