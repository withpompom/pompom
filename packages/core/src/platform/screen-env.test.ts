// The desktop's environment for the default app never waits on the user manager (Codex recheck).
import { expect, test } from "vitest";
import { desktopEnv } from "./screen-env.ts";

test("from the user manager, only the desktop's name and XDG folders; at a terminal, its own", () => {
  const read = () => "XDG_CURRENT_DESKTOP=KDE\nXDG_DATA_HOME=/d\nLD_PRELOAD=/x.so\nPATH=/evil\n";
  const env = desktopEnv({ INVOCATION_ID: "x", PATH: "/usr/bin" }, read);
  expect(env).toEqual({
    INVOCATION_ID: "x",
    PATH: "/usr/bin",
    XDG_CURRENT_DESKTOP: "KDE",
    XDG_DATA_HOME: "/d",
  });
  expect(desktopEnv({ XDG_CURRENT_DESKTOP: "GNOME" }, () => "XDG_CURRENT_DESKTOP=KDE")).toEqual({
    XDG_CURRENT_DESKTOP: "GNOME",
  });
});
