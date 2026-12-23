#!/usr/bin/env node
import { featuresAtStart, setAppWindowOn, takeLogFile, takeProviderKey } from "@pompom/core";
import { WINDOW_BUILT } from "@pompom/server";
import { runCli } from "./cli.ts";
import { dockPreview } from "./dock-preview.ts";

// A model key given for this run where no secrets store is running (D16): taken at once, so nothing
// Pompom starts, and no login service it installs, ever sees the variable.
takeProviderKey(process.env);
// Started by the login service on Windows, which has no console to show: what it says goes to the
// service's log instead.
takeLogFile(process.env);
// Whether the Dock app's window is on for this Mac, decided once here for every command, so a
// build of the app by any of them (start, doctor, the notifier) writes the same Info.plist
// (docs/dock-steps4-6-plan.md, 4.1). The server's own condition: the constant and the piece, or the
// development switch, which checks the piece itself.
setAppWindowOn((WINDOW_BUILT && featuresAtStart()["dock-app"]) || dockPreview());

const code = await runCli(process.argv.slice(2), {
  out: (t) => process.stdout.write(`${t}\n`),
  err: (t) => process.stderr.write(`${t}\n`),
});
process.exitCode = code;
