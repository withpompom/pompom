// The public channel's second address (docs/update-resilience-plan.md, 2.6): /public/<file>, read
// from the private R2 bucket at public/<file>. A Pompom whose public updates have not reached GitHub
// for seven days in a row also asks here for the same signed files, which `pnpm release:mirror`
// copies byte for byte from each public release on GitHub: release.json and keys.json with their
// signatures, and the packages release.json names. A package is served only as the release's signed
// release.json names it (lib/signed-files.js). Never a redirect (Pompom refuses one from this
// address), never listed, cached or indexed; anything else is a plain 404.

import { notFound, SIGNING_KEYS, serveSigned, UPDATE_FILES } from "../../lib/signed-files.js";

// Of the update files, only the public channel's: files.json names the friends' install scripts,
// which this address never serves.
const PUBLIC_UPDATE_FILES = new Set(["release.json", "release.json.sig", "keys.json", "keys.json.sig"]);

const TYPES = {
  ".tar.gz": "application/gzip",
  ".zip": "application/zip",
};

/** @param {{ request: Request, params: { path?: string[] }, env: { PACKAGES: any } }} context */
async function serve({ request, params, env }, signingKeys) {
  const parts = (params.path ?? []).filter(Boolean);
  if (parts.length !== 1) return notFound();
  if (Object.hasOwn(UPDATE_FILES, parts[0]) && !PUBLIC_UPDATE_FILES.has(parts[0])) return notFound();
  return serveSigned({ request, env }, "public/", parts[0], signingKeys, TYPES);
}

// Tests use generated keys; the deployed entry points always use the pinned release public keys.
export const createPublicHandler = (signingKeys) => (context) => serve(context, signingKeys);
export const onRequestGet = createPublicHandler(SIGNING_KEYS);
export const onRequestHead = onRequestGet;
