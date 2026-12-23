// What withpompom.com serves of the signed releases, read from the private R2 bucket: the files
// Pompom's update check asks for by name, the install scripts and sums only as a signed files.json
// names them, and packages only as a signed release.json names them. Shared by the friends' link
// (functions/preview) and the public channel's second address (functions/public,
// docs/update-resilience-plan.md 2.6). Anything else is a plain 404 that says nothing of what exists.

// What Pompom's update check asks for (docs/auto-update-plan.md), and the signed list of the
// install scripts and sums below, by these exact names only.
export const UPDATE_FILES = {
  "release.json": "application/json",
  "release.json.sig": "application/octet-stream",
  "files.json": "application/json",
  "files.json.sig": "application/octet-stream",
  "keys.json": "application/json",
  "keys.json.sig": "application/octet-stream",
};

// The release signing keys' public halves (packages/core/src/update/keys.ts, held equal by
// test/site-public.test.ts); a new one, named by the recovery key, is added here when the keys change.
export const SIGNING_KEYS = ["42Dlu4I1g13k6FXiAwkOET2yWf88lk4ugyZOIRpUMdw="];

export const notFound = () =>
  new Response("Not found.\n", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });

/** Whether these bytes carry an Ed25519 signature by one of the release signing keys. */
async function signedByUs(bytes, signature, signingKeys) {
  if (signature.length !== 64) return false;
  for (const k of signingKeys) {
    const raw = Uint8Array.from(atob(k), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    if (await crypto.subtle.verify({ name: "Ed25519" }, key, signature, bytes)) return true;
  }
  return false;
}

const hex = (buffer) =>
  [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A signed file beside the packages (release.json or files.json) in `folder`, read, or null. */
async function signedJson(env, folder, name, signingKeys) {
  const file = await env.PACKAGES.get(`${folder}${name}`);
  const sig = await env.PACKAGES.get(`${folder}${name}.sig`);
  if (!file || !sig) return null;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!(await signedByUs(bytes, new Uint8Array(await sig.arrayBuffer()), signingKeys))) return null;
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/**
 * Whether a signed list is still in force: its `expires` is a time still to come. A list without
 * one, or with one gone by, is refused, so an old genuine set cannot be put back to install an
 * older Pompom (card S6: files.json carried a version the server ignored, and no expiry).
 */
const inForce = (list, now) => {
  if (typeof list?.expires !== "string") return false;
  const ends = Date.parse(list.expires);
  return Number.isFinite(ends) && ends > now;
};

// The install scripts, the packages' sums and the friends' page run, vouch for or say what friends
// install, so they are served only as signed: named with their size and SHA-256 in
// files.json, which scripts/release/sign.ts signs with the release (Codex's audit, 18.1). The page
// is among them since the security review (area 6, card S6, 27 November 2026): a page changed in
// the bucket could add a hidden command to the line friends copy. They are small, so they are read
// whole and checked before a byte goes out.
const SIGNED_FILES = /\.(sh|ps1|sha256|html)$/;
const SIGNED_FILE_LIMIT = 1024 * 1024;

/**
 * The file `file` in the bucket's `folder` (ending in "/"), answered as signed, or a 404.
 * `types` maps the endings this address serves to their types, beside UPDATE_FILES' exact names.
 * With `listed`, the folder is one a signed files.json governs (the friends' link): everything but
 * the update files is served only while that list is in force, archives included.
 * @param {{ request: Request, env: { PACKAGES: any } }} context
 * @param {{ listed?: boolean, now?: number }} [options]
 */
export async function serveSigned({ request, env }, folder, file, signingKeys, types, options = {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file)) return notFound();
  // Own names only: `constructor` or `toString` must not find the object's inherited properties.
  const type =
    (Object.hasOwn(UPDATE_FILES, file) ? UPDATE_FILES[file] : undefined) ??
    Object.entries(types).find(([end]) => file.endsWith(end))?.[1];
  if (!type) return notFound();
  const key = `${folder}${file}`;
  const now = options.now ?? Date.now();
  let object;
  let body;
  // The update files carry their own signatures and are read by Pompom, which checks their expiry;
  // everything else in a listed folder waits on a files.json in force.
  const list =
    options.listed && !Object.hasOwn(UPDATE_FILES, file)
      ? await signedJson(env, folder, "files.json", signingKeys)
      : undefined;
  if (options.listed && !Object.hasOwn(UPDATE_FILES, file) && !inForce(list, now)) return notFound();
  if (SIGNED_FILES.test(file)) {
    const named = (list ?? (await signedJson(env, folder, "files.json", signingKeys)))?.files?.[file];
    if (
      !named ||
      !Number.isSafeInteger(named.size) ||
      named.size > SIGNED_FILE_LIMIT ||
      !/^[0-9a-f]{64}$/.test(named.sha256)
    )
      return notFound();
    const found = await env.PACKAGES.get(key);
    if (!found || found.size !== named.size) {
      await found?.body?.cancel();
      return notFound();
    }
    try {
      body = new Uint8Array(await found.arrayBuffer());
      if (hex(await crypto.subtle.digest("SHA-256", body)) !== named.sha256) return notFound();
    } catch {
      return notFound();
    }
    object = found;
  }
  // A package is served only if its name and size match the signed release, with its SHA-256.
  // Its bytes are not hashed here: a 45 MB hash on every download risks the Workers CPU limit
  // (Codex, 24 October 2026), and both readers check them against the same signed SHA-256 before
  // use: install.sh (itself served only as signed) and Pompom's updater. A replaced archive is
  // therefore refused where it would run, and site:deploy's check fetches it whole and compares.
  if (/\.(tar\.gz|zip)$/.test(file)) {
    // Signed by a release key, as Pompom checks it (Codex: an unsigned file naming any bytes was enough).
    const release = await signedJson(env, folder, "release.json", signingKeys);
    if (!release) return notFound();
    // In a listed folder the release must be in force too, and the one files.json was signed with:
    // a newer list in force must not carry an older release, run out, back in (Codex, d-sec6 r2).
    if (options.listed && (!inForce(release, now) || release.version !== list?.version))
      return notFound();
    const named = Object.values(release.packages ?? {});
    object = request.method === "HEAD" ? await env.PACKAGES.head(key) : await env.PACKAGES.get(key);
    const pkg = named.find((p) => p && p.name === file && p.size === object?.size);
    if (!object || !pkg || !/^[0-9a-f]{64}$/.test(pkg.sha256)) {
      await object?.body?.cancel();
      return notFound();
    }
  }
  object ??= request.method === "HEAD" ? await env.PACKAGES.head(key) : await env.PACKAGES.get(key);
  if (!object) return notFound();
  const headers = {
    "Content-Type": type,
    "Content-Length": String(object.size),
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
    ETag: object.httpEtag,
  };
  return new Response(request.method === "HEAD" ? null : (body ?? object.body), { headers });
}

