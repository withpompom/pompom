// Make Pompom's update keys, once, on the development Mac (docs/auto-update-plan.md, section 2). Run it in
// your own Terminal, never through Claude: it prints the recovery key's private half once.
//
//   pnpm release:keys
//
// The signing key's private half goes into the login Keychain, trusting no app, so each use asks
// for your password. The recovery key's private half is printed here once and never written to
// disk: save it in your password manager and on paper, then clear the terminal. Both public halves
// are written into packages/core/src/update/keys.ts, to be committed.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ACCOUNT = "pompom-release-signing";
const SERVICE = "Pompom release signing key";

if (process.platform !== "darwin") throw new Error("Make the keys on the development Mac.");
try {
  execFileSync("security", ["find-generic-password", "-a", ACCOUNT, "-s", SERVICE], {
    stdio: "ignore",
  });
  console.error("A signing key is in the Keychain already. Nothing was changed.");
  process.exit(1);
} catch {
  // None yet: made below.
}

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    secret: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    raw: publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64"),
  };
};
const signing = pair();
const recovery = pair();

// -T "" trusts no application: every read asks for the login password (or Touch ID where offered).
// Given to `security -i` on its input, never in a program's arguments, which other processes can
// read (Codex); a failure says nothing of the key.
try {
  execFileSync("security", ["-i"], {
    input: `add-generic-password -a ${ACCOUNT} -s "${SERVICE}" -T "" -w ${signing.secret}\n`,
    stdio: ["pipe", "ignore", "ignore"],
  });
  execFileSync("security", ["find-generic-password", "-a", ACCOUNT, "-s", SERVICE], {
    stdio: "ignore",
  });
} catch {
  console.error("The signing key could not be put in the Keychain. Nothing was written.");
  process.exit(1);
}

writeFileSync(
  join(import.meta.dirname, "../../packages/core/src/update/keys.ts"),
  `// The update keys' public halves, built into every copy of Pompom (docs/auto-update-plan.md,
// section 2). Written by \`pnpm release:keys\` on the development Mac on ${new Date().toISOString().slice(0, 10)}; the private halves are never
// in the repository: the signing key's is in a Keychain, the recovery key's offline.
import type { Trust } from "./release.ts";

export const BUILT_IN_TRUST: Trust | undefined = {
  recovery: "${recovery.raw}",
  generation: 1,
  signing: { k1: "${signing.raw}" },
};
`,
);

console.log(`
Pompom's update keys are made.

The signing key is in your login Keychain as "${SERVICE}".
Each release you sign asks for your password.

The RECOVERY KEY is below. It is shown this once and kept nowhere on this Mac.
Save it in your password manager and write or print it on paper, then clear this
terminal (Cmd-K). You need it only if the signing key is ever lost or stolen.

  ${recovery.secret}

Then commit packages/core/src/update/keys.ts (it holds only the public halves).
`);
