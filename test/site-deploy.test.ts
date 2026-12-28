// scripts/site/deploy.sh run for real against a stand-in withpompom.com (security review S6 and S7,
// 29 November 2026): a stand-in curl answers from a folder for the friends' link and with 200 for
// the page's own files, and stand-in npx, pnpm and sleep record that they ran. Before anything goes
// up it refuses a friends' link with no code file, no files.json, a list run out, with no expiry or
// not naming the page, a release.json not of the list's version, and a page on the link that is not
// the one the list names; after deploying it reports a sum file the list names that does not answer,
// a list naming no sum file, and a package whose bytes are not the ones its release names, an
// unknown address answered with the home page (no 404.html), and an install line answered with a
// web page or with a file that is not a shell script.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const kit = "Pompom_print_kit_v1_0_1.zip";
const prints = ["Pompom_colour_v1_0.3mf", "Pompom_v1_0.stl", kit];
const pictures = [
  "pompom_emoji_v1_0.zip",
  "pompom_stickers_v1_0.zip",
  "pompom_animations_v1_1.zip",
  "pompom_avatars_v1_0.zip",
  "pompom_logo_v1_2.zip",
];
const CODE = "0123456789abcdef0123456789abcdef";
const VERSION = "0.1.0-alpha.99";
const PKG = `pompom-${VERSION}-darwin-arm64.tar.gz`;
const SUM = `${PKG}.sha256`;
const DEPLOYMENT = "https://abc123.withpompom.pages.dev";

const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

const DOWNLOAD = "https://github.com/withpompom/pompom/releases/latest/download";
const SCRIPTS = ["install.sh", "install.ps1"];
const MARKER = "Pompom's install script";

// Stand-in curl. Resolve the site's static files and first redirect from the site being tested.
// With -L, serve the final release response from the fixture, without making a network request.
const CURL = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const opt = {};
let url = "";
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (["-o", "-w", "-D", "-r", "--proto", "--proto-redir"].includes(a)) opt[a] = args[++i];
  else if (a.startsWith("-")) { for (const c of a.slice(1)) opt[c] = true; }
  else url = a;
}
fs.appendFileSync(process.env.STUB_LOG, "curl " + url + "\\n");
const p = new URL(url).pathname;
const pre = "/preview/${CODE}";
// The guide check sees the actual public folder in the deployment copy.
const pub = fs.existsSync(process.env.STUB_PUBLIC) ? fs.readFileSync(process.env.STUB_PUBLIC, "utf8").trim() : process.env.STUB_SITE;
const rules = fs.readFileSync(path.join(pub, "_redirects"), "utf8").split("\\n")
  .map(line => line.trim().split(/\\s+/));
const rule = rules.find(([from]) => from === p);
let code = 200, body = Buffer.from(""), headers = "", location = "", type = "application/octet-stream";
function file(dir, name) {
  const at = path.join(dir, name);
  if (fs.existsSync(at) && fs.statSync(at).isFile()) body = fs.readFileSync(at);
  else code = 404;
}
if (p === "/public/pompom-site-check.txt") { code = 404; body = Buffer.from("Not found."); headers = "cache-control: no-store\\r\\n"; }
else if (p.startsWith("/public/")) code = 404;
else if (rule) {
  location = rule[1]; code = Number(rule[2]);
  if (opt.L && location.startsWith("${DOWNLOAD}/")) {
    code = 200;
    file(process.env.STUB_RELEASE, path.basename(location));
  }
}
else if (url === "${DOWNLOAD}/SHA256SUMS") {
  if (!opt.L) code = 302;
  else file(process.env.STUB_RELEASE, "SHA256SUMS");
}
else if (p === "/preview/") file(process.env.STUB_LINK, "index.html");
else if (p === "/install") file(pub, "install.html");
else if (p === pre || p.startsWith(pre + "/")) {
  const name = p.slice(pre.length + 1) || "index.html";
  const file = path.join(process.env.STUB_LINK, name);
  if (fs.existsSync(file)) body = fs.readFileSync(file); else { code = 404; body = Buffer.from("Not found."); }
}
else {
  file(pub, p.endsWith("/") ? p + "index.html" : p);
  if (code === 404 && !fs.existsSync(path.join(pub, "404.html"))) {
    code = 200; file(pub, "index.html");
  }
}
const change = JSON.parse(process.env.STUB_RESPONSES)[(opt.L ? "follow " : "") + p];
if (change) {
  code = change.code;
  if (change.body) body = Buffer.from(change.body);
  if (change.type) type = change.type;
  if (change.location) location = change.location;
}
if (opt.f && code >= 400) process.exit(22);
let out = "";
if (opt["-D"] === "-") out += "HTTP/2 " + code + "\\r\\n" + headers + "\\r\\n";
if (opt["-o"] && opt["-o"] !== "/dev/null") fs.writeFileSync(opt["-o"], body);
else if (!opt["-o"]) out += body.toString("latin1");
if (opt["-w"]) out += opt["-w"].replace("%{http_code}", String(code)).replace("%{redirect_url}", location).replace("%{content_type}", type).replace("%{size_download}", String(body.length));
process.stdout.write(Buffer.from(out, "latin1"));
`;

let home: string;
let link: string;
let bin: string;
let log: string;
let site: string;
let source: string;
let manifest: Record<string, { size: number; sha256: string }>;
function saveManifest() {
  writeFileSync(join(site, "mascot-files.json"), JSON.stringify(manifest));
}

function stub(name: string, body: string) {
  const f = join(bin, name);
  writeFileSync(f, body);
  chmodSync(f, 0o755);
}

/** A friends' link holding a whole, current upload, which a test then spoils one way. */
function wholeLink(over: { files?: object; release?: object; page?: string } = {}) {
  const page = "<!doctype html><title>Pompom for friends</title>\n";
  const pkg = Buffer.from("the package's bytes");
  writeFileSync(join(link, "index.html"), over.page ?? page);
  writeFileSync(join(link, PKG), pkg);
  writeFileSync(join(link, SUM), `${sha(pkg)}  ${PKG}\n`);
  for (const f of ["install.sh", "install.ps1", "files.json.sig", "release.json.sig"])
    writeFileSync(join(link, f), f);
  const files = {
    version: VERSION,
    issued: days(0),
    expires: days(45),
    files: {
      "index.html": { size: page.length, sha256: sha(page) },
      [SUM]: { size: 1, sha256: "0".repeat(64) },
    },
    ...over.files,
  };
  const release = {
    version: VERSION,
    expires: days(45),
    packages: [{ name: PKG, size: pkg.length, sha256: sha(pkg) }],
    ...over.release,
  };
  writeFileSync(join(link, "files.json"), `${JSON.stringify(files, null, 2)}\n`);
  writeFileSync(join(link, "release.json"), `${JSON.stringify(release, null, 2)}\n`);
}

type ResponseStub = { code: number; body?: string; type?: string; location?: string };

function releaseScripts() {
  const sums = SCRIPTS.map((name) => {
    const bytes = readFileSync(join(import.meta.dirname, "../release", name));
    writeFileSync(join(home, "release", name), bytes);
    return `${sha(bytes)}  ${name}\n`;
  });
  writeFileSync(join(home, "release/SHA256SUMS"), sums.join(""));
}

function deploy(
  options: {
    live?: boolean;
    checkOnly?: boolean;
    responses?: Record<string, ResponseStub>;
    path?: string;
  } = {},
) {
  const args = [join(home, "scripts/site/deploy.sh")];
  if (options.checkOnly) args.push("--check-only");
  const r = spawnSync("/bin/sh", args, {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      // The output folder is found under HOME, as it is for the user deploying.
      POMPOM_RUNS: "",
      PATH: options.path ?? `${bin}:${process.env.PATH}`,
      STUB_LOG: log,
      STUB_LINK: link,
      // Set after a mirror upload, it adds a check of /public/release.json this stand-in has not.
      POMPOM_PUBLIC_MIRRORED: "",
      POMPOM_RELEASE_LIVE: options.live === false ? "" : "1",
      STUB_SITE: join(site, "public"),
      STUB_PUBLIC: join(home, "copy-path"),
      POMPOM_SITE_FILES: source,
      STUB_RELEASE: join(home, "release"),
      STUB_RESPONSES: JSON.stringify(options.responses ?? {}),
    },
    timeout: 60_000,
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8") : "";
  const ran = (cmd: string) => calls.split("\n").some((l) => l.startsWith(`${cmd} `));
  expect(`${r.stdout}${r.stderr}`.includes(CODE), "the friends' code was printed").toBe(false);
  return {
    calls: calls.split("\n"),
    status: r.status,
    out: `${r.stdout}${r.stderr}`,
    deployed: ran("npx"),
    checkedGuide: ran("pnpm"),
  };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pompom-deploy-"));
  link = join(home, "link");
  bin = join(home, "bin");
  log = join(home, "calls.log");
  site = join(home, "site");
  source = join(home, "site files");
  mkdirSync(join(source, "mascot"), { recursive: true });
  for (const script of ["deploy.sh", "mascot-packs.py"])
    cpSync(join(root, "scripts/site", script), join(home, "scripts/site", script));
  // The script asks out-dir.ts for the output folder, through tsx.
  cpSync(join(root, "scripts/out-dir.ts"), join(home, "scripts/out-dir.ts"));
  symlinkSync(join(root, "node_modules"), join(home, "node_modules"));
  cpSync(join(root, "site"), site, {
    recursive: true,
    filter: (path) => !/[/\\]mascot[/\\][^/\\]+\.(zip|stl|3mf)$/.test(path),
  });
  // Only the three external files need stand-ins. Build the real picture packs.
  manifest = JSON.parse(readFileSync(join(site, "mascot-files.json"), "utf8"));
  for (const name of prints) {
    writeFileSync(join(source, "mascot", name), name);
    manifest[name] = { size: name.length, sha256: sha(name) };
  }
  saveManifest();
  mkdirSync(link);
  mkdirSync(bin);
  mkdirSync(join(home, "release"));
  releaseScripts();
  mkdirSync(join(home, "dev/Pompom/runs"), { recursive: true });
  writeFileSync(join(home, "dev/Pompom/runs/friends-code"), `${CODE}\n`);
  stub("curl", CURL);
  stub(
    "npx",
    `#!/bin/sh\necho "npx $*" >> "$STUB_LOG"\n[ ! -f public/install.html ] || echo install-page >> "$STUB_LOG"\necho "Deployment complete! ${DEPLOYMENT}"\n`,
  );
  stub(
    "pnpm",
    `#!/bin/sh\necho "pnpm $*" >> "$STUB_LOG"\nfor arg do echo "$arg" > "$STUB_PUBLIC"; done\n`,
  );
  stub("sleep", "#!/bin/sh\n");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")(
  "the site's deploy script, with a stand-in site",
  () => {
    it.each(["node", "tsx", "output helper"])(
      "refuses failing %s with one plain line",
      (failure) => {
        // Only dirname and cat are needed before this refusal. No deployment command may run.
        symlinkSync("/bin/cat", join(bin, "cat"));
        // biome-ignore lint/suspicious/noTemplateCurlyInString: this is a shell parameter expansion.
        stub("dirname", '#!/bin/sh\nprintf "%s\\n" "${1%/*}"\n');
        if (failure !== "node")
          stub(
            "node",
            `#!/bin/sh\nprintf "Error: ${failure === "tsx" ? "Cannot find package tsx" : "Cannot read output folder"}\\nstack trace\\n" >&2\nexit 1\n`,
          );
        const r = deploy({ path: bin });
        expect(r.status).toBe(1);
        expect(r.out.trim().split("\n")).toEqual([
          "site:deploy: cannot resolve the output folder (it needs Node and tsx); nothing was deployed",
        ]);
        expect(r.deployed).toBe(false);
        expect(r.checkedGuide).toBe(false);
      },
    );

    it("deploys and checks a whole friends' link", () => {
      wholeLink();
      const r = deploy();
      expect(r.out).toContain(`Deployed: ${DEPLOYMENT}`);
      expect(r.out).toContain("Checked:");
      expect(r.out).not.toContain("within 7 days");
      expect(r.checkedGuide).toBe(true);
      expect(r.calls).toContain("install-page");
      expect(r.status).toBe(0);
    });

    it.each([
      { live: false, href: "/preview/", reason: "privacy page must wait for the public release" },
      { live: false, href: "/install", reason: "privacy page must wait for the public release" },
      { live: true, href: "/preview/", reason: "homepage does not link to /install" },
      { live: true, href: "/install", reason: "" },
    ])("gates the release with live=$live and home link $href", ({ live, href, reason }) => {
      wholeLink();
      writeFileSync(join(site, "public/index.html"), `<a href="${href}">Get Pompom</a>`);
      const result = deploy({ live });
      expect(result.deployed).toBe(!reason);
      expect(result.status).toBe(reason ? 1 : 0);
      expect(result.calls.includes("install-page")).toBe(!reason);
      if (reason) {
        expect(result.out).toContain(reason);
        expect(result.calls).toEqual([""]);
      }
    });

    it.each([
      ["missing", undefined, "missing"],
      ["truncated", "short", "size"],
      ["changed", "X".repeat(kit.length), "SHA-256"],
    ] as const)("refuses a %s print file before any network call", (_, data, why) => {
      const file = join(source, "mascot", kit);
      // A stale local preview must never stand in for the external file.
      writeFileSync(join(site, "public/mascot", kit), kit);
      if (data === undefined) rmSync(file);
      else writeFileSync(file, data);
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain(file);
      expect(r.out).toContain(why);
      expect(r.calls).toEqual([""]);
    });

    it("refuses a missing manifest entry even with a local preview", () => {
      delete manifest[kit];
      saveManifest();
      writeFileSync(join(site, "public/mascot", kit), kit);
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain("mascot-files.json");
      expect(r.out).toContain(kit);
      expect(r.calls).toEqual([""]);
    });

    it("names the pack and missing picture when it cannot rebuild a download", () => {
      const file = "animations/pompom_tea_v1_1.gif";
      rmSync(join(site, "public/mascot", file));
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain(pictures[2]);
      expect(r.out).toContain(`public/mascot/${file}`);
      expect(r.calls).toEqual([""]);
    });

    it("refuses a rebuilt pack with the wrong hash", () => {
      manifest[pictures[2]].sha256 = "0".repeat(64);
      saveManifest();
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain(`public/mascot/${pictures[2]}`);
      expect(r.out).toContain("SHA-256");
      expect(r.calls).toEqual([""]);
    });

    it("reports missing and short mascot downloads at both addresses", () => {
      wholeLink();
      const r = deploy({
        responses: {
          [`follow /mascot/${kit}`]: { code: 404 },
          [`follow /mascot/${pictures[0]}`]: { code: 200, body: "short" },
        },
      });
      expect(r.deployed).toBe(true);
      expect(r.status).toBe(1);
      for (const base of [DEPLOYMENT, "https://withpompom.com"]) {
        expect(r.out).toContain(`${base}/mascot/${kit} answered 404`);
        expect(r.out).toContain(`${base}/mascot/${pictures[0]} answered 200 with 5 bytes`);
      }
    });

    it("refuses a missing privacy page or its Copy script before contacting the site", () => {
      for (const name of ["copy.js", "index.html"]) {
        rmSync(join(site, "public/privacy", name), { force: true });
        const r = deploy();
        expect(r.status).toBe(1);
        expect(r.out).toContain(`privacy/${name}`);
        expect(r.calls).toEqual([""]);
      }
    });

    it("refuses with no friends' code, deploying nothing", () => {
      wholeLink();
      rmSync(join(home, "dev/Pompom/runs/friends-code"));
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain("cannot be checked; nothing was deployed");
      expect(r.deployed).toBe(false);
    });

    it("refuses while the link has no files.json", () => {
      wholeLink();
      rmSync(join(link, "files.json"));
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain("has no files.json yet (it answered 404)");
      expect(r.deployed).toBe(false);
    });

    it.each([
      ["run out", { expires: days(-1) }, `(${days(-1).slice(0, 10)}`],
      ["with no expiry", { expires: undefined }, "(none)"],
      ["not naming the page", { files: { [SUM]: { size: 1, sha256: "0".repeat(64) } } }, "(20"],
    ])("refuses a files.json %s", (_why, files, ends) => {
      wholeLink({ files });
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain("has no expiry, has run out");
      expect(r.out).toContain(ends);
      expect(r.deployed).toBe(false);
    });

    it("only warns when the list runs out within 7 days", () => {
      wholeLink({ files: { expires: days(3) } });
      const r = deploy();
      expect(r.out).toContain("within 7 days; sign again soon");
      expect(r.status).toBe(0);
    });

    it.each([
      ["of another version", { version: "0.1.0-alpha.98" }],
      ["run out", { expires: days(-1) }],
    ])("refuses a release.json %s", (_why, release) => {
      wholeLink({ release });
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain("release.json");
      expect(r.out).toContain("so every package would answer 404 after this deploy");
      expect(r.deployed).toBe(false);
    });

    it("keeps the friends' code out of errors even when the release metadata contains it", () => {
      wholeLink({ release: { version: CODE } });
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.deployed).toBe(false);
    });

    it("refuses when the page on the link is not the one the list names", () => {
      wholeLink();
      writeFileSync(join(link, "index.html"), "<!doctype html><title>An older page</title>\n");
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain("is not the one its files.json names");
      expect(r.deployed).toBe(false);
    });

    it("reports a sum file the list names that the link does not serve", () => {
      wholeLink();
      rmSync(join(link, SUM));
      const r = deploy();
      expect(r.deployed).toBe(true);
      expect(r.status).toBe(1);
      expect(r.out).toContain(`the friends' link's /${SUM} answered 404`);
    });

    it("reports a list naming no sum file", () => {
      wholeLink({
        files: {
          files: {
            "index.html": {
              size: 49,
              sha256: sha("<!doctype html><title>Pompom for friends</title>\n"),
            },
          },
        },
      });
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain("names no sum file");
    });

    it("checks the install page, install addresses, feedback and guide on both hosts", () => {
      wholeLink();
      const r = deploy();
      for (const base of [DEPLOYMENT, "https://withpompom.com"]) {
        for (const name of [
          ...SCRIPTS,
          "pompom-site-check-missing.sh",
          "pompom-site-check-missing.ps1",
          "feedback",
          "feedback/",
          "llms.txt",
          "llms-full.txt",
          "public/pompom-site-check.txt",
          "favicon.svg",
          "install",
          "install-copy.js",
          "privacy/",
          "privacy/copy.js",
          ...[...prints, ...pictures].map((name) => `mascot/${name}`),
        ]) {
          expect(r.calls).toContain(`curl ${base}/${name}`);
        }
      }
      expect(r.calls).toContain(`curl ${DOWNLOAD}/SHA256SUMS`);
      expect(r.status).toBe(0);
    });

    it("reports each unknown extension served as the home page", () => {
      wholeLink();
      const paths = ["/pompom-site-check-missing.sh", "/pompom-site-check-missing.ps1"];
      const r = deploy({ responses: Object.fromEntries(paths.map((p) => [p, { code: 200 }])) });
      expect(r.status).toBe(1);
      for (const p of paths) expect(r.out).toContain(`${p} answered 200`);
    });

    it("requires the first 302 to each release asset even before a release exists", () => {
      wholeLink();
      const r = deploy({
        live: false,
        checkOnly: true,
        responses: {
          "/install.sh": { code: 404 },
          "/install.ps1": { code: 302, location: `${DOWNLOAD}/other` },
        },
      });
      expect(r.status).toBe(1);
      for (const name of SCRIPTS) expect(r.out).toContain(`/${name} did not redirect`);
    });

    it.each([
      [
        "HTML labelled as a script",
        { code: 200, body: `<html><title>${MARKER}</title></html>` },
        "web page",
      ],
      ["HTML without a document wrapper", { code: 200, body: `<p>${MARKER}</p>` }, "web page"],
      [
        "a script labelled as HTML",
        { code: 200, body: `#!/bin/sh\n# ${MARKER}`, type: "text/html; charset=utf-8" },
        "web page",
      ],
      ["another script", { code: 200, body: "#!/bin/sh\necho hi" }, "install marker"],
      ["a server error", { code: 503 }, "503"],
    ] as const)("rejects %s at either install address", (_why, response, reason) => {
      wholeLink();
      const r = deploy({
        responses: Object.fromEntries(SCRIPTS.map((f) => [`follow /${f}`, response])),
      });
      expect(r.status).toBe(1);
      for (const f of SCRIPTS)
        expect(r.out.split("\n").some((l) => l.includes(`/${f}`) && l.includes(reason))).toBe(true);
    });

    it("requires the shell script to start with a shebang", () => {
      wholeLink();
      const r = deploy({ responses: { "follow /install.sh": { code: 200, body: `# ${MARKER}` } } });
      expect(r.status).toBe(1);
      expect(r.out).toContain("/install.sh does not start");
    });

    it("allows check-only before release without publishing or requiring a sums file", () => {
      wholeLink();
      rmSync(join(home, "release/SHA256SUMS"));
      const r = deploy({ live: false, checkOnly: true });
      expect(r.deployed).toBe(false);
      expect(r.calls).not.toContain(`curl ${DOWNLOAD}/SHA256SUMS`);
      expect(r.calls).toContain("curl https://withpompom.com/install.ps1");
      expect(r.status).toBe(0);
    });

    it("verifies the latest release on Day 0 without deploying again", () => {
      wholeLink();
      const r = deploy({ live: true, checkOnly: true });
      expect(r.deployed).toBe(false);
      expect(r.calls).toContain(`curl ${DOWNLOAD}/SHA256SUMS`);
      expect(r.calls).toContain("curl https://withpompom.com/install.sh");
      expect(r.status).toBe(0);
    });

    it("rejects a missing release script on Day 0 at either address", () => {
      wholeLink();
      for (const f of SCRIPTS) rmSync(join(home, "release", f));
      const r = deploy({ live: true });
      expect(r.status).toBe(1);
      for (const f of SCRIPTS) expect(r.out).toContain(`/${f} answered 404`);
    });

    it("compares the complete bytes of each live script with its own named sum", () => {
      wholeLink();
      const wrong = SCRIPTS.map((f) => `${sha("other bytes")}  ${f}\n`).join("");
      const sums = join(home, "release/SHA256SUMS");
      writeFileSync(sums, readFileSync(sums, "utf8").replace(/install/g, "other-install") + wrong);
      const r = deploy({ live: true });
      expect(r.status).toBe(1);
      for (const f of SCRIPTS) expect(r.out).toContain(`/${f} does not match SHA256SUMS`);
    });

    it("fails when the latest release has no sums file", () => {
      wholeLink();
      rmSync(join(home, "release/SHA256SUMS"));
      const r = deploy({ live: true });
      expect(r.status).toBe(1);
      expect(r.out).toContain("SHA256SUMS");
    });

    it("reports a package that is not the bytes its release names", () => {
      wholeLink();
      writeFileSync(join(link, PKG), "other bytes");
      const r = deploy();
      expect(r.status).toBe(1);
      expect(r.out).toContain(`the friends' package ${PKG} is not the bytes its release names`);
    });
  },
);
