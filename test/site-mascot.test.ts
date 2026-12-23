import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { llmsFiles } from "../scripts/site/llms.ts";

const pub = join(import.meta.dirname, "../site/public");
const read = (file: string) => readFileSync(join(pub, file), "utf8");
const page = () => read("mascot/index.html");
const moods =
  "content writing reading studying curious celebrating happy gentle tea sleepy secret surprised worried searching exploring tinkering alert focusing".split(
    " ",
  );
const sharp = createRequire(join(pub, "../../packages/core/package.json"))("sharp");
const packs = [
  ["avatars", "png", "1_0"],
  ["emoji", "png", "1_0"],
  ["stickers", "png", "1_0"],
  ["animations", "gif", "1_1"],
] as const;
const python = process.platform === "win32" ? "python" : "python3";
// The site is built and deployed on a Mac. Only a Windows computer without Python skips the packs.
const noPython =
  process.platform === "win32" &&
  spawnSync(python, ["--version"], { timeout: 20_000 }).status !== 0;

const logos = "pompom_logo_v1_2.zip";
const kit = "Pompom_print_kit_v1_0_1.zip";
const prints = ["Pompom_colour_v1_0.3mf", kit, "Pompom_v1_0.stl"];
const manifest: Record<string, { size: number; sha256: string }> = JSON.parse(
  read("../mascot-files.json"),
);
const builder = join(pub, "../../scripts/site/mascot-packs.py");
const output = mkdtempSync(join(tmpdir(), "mascot-packs-"));
afterAll(() => rmSync(output, { recursive: true, force: true }));

// Skip colour tables and length-prefixed data blocks. Compressed pixels may
// contain the same byte sequences as frame headers and delays.
function gifTiming(data: Buffer) {
  const palette = (flags: number) => (flags & 128 ? 6 << (flags & 7) : 0);
  let offset = 13 + palette(data[10]);
  let frames = 0;
  let delay = 0;
  while (data[offset] !== 0x3b) {
    const block = data[offset++];
    if (block === 0x21) {
      if (data[offset++] === 0xf9) delay += data.readUInt16LE(offset + 2);
    } else {
      expect(block).toBe(0x2c);
      frames++;
      offset += 10 + palette(data[offset + 8]);
    }
    while (data[offset]) offset += 1 + data[offset];
    offset++;
  }
  return { frames, delay };
}

// Use a real ZIP reader. Check the directory (including duplicates), decompress
// every member and verify its CRC, then compare the individual downloads.
function checkZip(name: string, members: Record<string, string | null>) {
  execFileSync(
    python,
    [
      "-c",
      String.raw`
import json, sys, zipfile, re
from pathlib import Path
archive, files = sys.argv[1], json.loads(sys.argv[2])
with zipfile.ZipFile(archive) as z:
    assert sorted(z.namelist()) == sorted(files), z.namelist()
    for member, source in files.items():
        data = z.read(member)
        assert data, member
        if source:
            assert data == Path(source).read_bytes(), member
        if member.endswith(('.txt', '.html', '.xml', '.model', '.rels')):
            # The offline viewer contains a gzip stream encoded as base64.
            text = re.sub(r'(<script type="application/octet-stream" id="model">)[a-zA-Z0-9+/=]+', r'\1', data.decode())
            assert not re.search(r'\bH[u](go)?\b|/Users/|Mos[c]ot', text), member
        if member.endswith(('LICENCE.txt', 'LICENSE.txt')):
            assert b'Pompom, withpompom.com' in data
            assert b'own project' in data
            assert b'https://creativecommons.org/licenses/by/4.0/' in data
        if member == 'README.txt':
            assert b'Pompom' in data and b'18' in data
`,
      name,
      JSON.stringify(members),
    ],
    { cwd: join(pub, "mascot") },
  );
}

describe("the mascot page", () => {
  it("is in the phone menu and the guide index, not in the footer", () => {
    const home = read("index.html");
    expect(home.match(/<details class="menu">[\s\S]*?<\/details>/)?.[0]).toContain(
      'href="/mascot/"',
    );
    const footer = home.match(/<footer>[\s\S]*?<\/footer>/)?.[0];
    expect(footer).toContain('class="dedication"');
    expect(footer).not.toContain('href="/mascot/"');
    expect(llmsFiles()["llms.txt"]).toContain("https://withpompom.com/mascot/");
  });

  it("is a button in the home page's bar, and offers Install in its own", () => {
    const bar = (html: string) => html.match(/<header class="nav">[\s\S]*?<\/header>/)?.[0] ?? "";
    expect(bar(read("index.html")).match(/<nav\b[\s\S]*?<\/nav>/)?.[0]).toMatch(
      /<a class="to-mascot" href="\/mascot\/">.*Mascot<\/a>/,
    );
    expect(bar(page())).toMatch(/<a class="button go" href="\/preview\/">Install<\/a>/);
  });

  it("links to the official logos from the home footer and the mascot navigation", () => {
    expect(read("index.html").match(/<footer>[\s\S]*?<\/footer>/)?.[0]).toContain(
      'href="/mascot/#logos"',
    );
    expect(page()).toContain('href="#logos"');
    const section = page().match(/<section id="logos"[\s\S]*?<\/section>/)?.[0];
    expect(section).toContain(`href="/mascot/${logos}" download`);
    expect(section).toContain('href="/mascot/logos/pompom_profile_circle_v1_1.png" download');
  });

  it("keeps the logo guidance separate from the artwork licence and identical in the pack", () => {
    const terms = page().match(/<section id="usage"[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(page()).toContain('href="#usage"');
    expect(terms).toContain("Hamster pictures and 3D print files");
    expect(terms.match(/<p>(.*?)<\/p>/)?.[1].replace(/<[^>]+>/g, "")).toBe(
      "Feel free to use and share them under CC BY 4.0. Please don’t use the Pompom name or hamster as your own project’s logo.",
    );
    expect(terms).toContain("https://creativecommons.org/licenses/by/4.0/");
    const guidance = read("mascot/logos/LOGO-USAGE.txt").trim().split("\n\n");
    expect(guidance).toHaveLength(2);
    expect(guidance[0]).toBe("Pompom logos");
    expect(guidance[1]).toContain("Please keep the design intact.");
    expect(guidance[1]).toContain("Pompom endorses you");
    expect(terms).toContain(`<h3>${guidance[0]}</h3>`);
    expect(terms).toContain(`<p>${guidance[1]}</p>`);
  });

  it("resolves every local link and fragment, including the viewer, fonts and downloads", () => {
    const seen = new Set<string>();
    for (const path of ["/mascot/", "/mascot/model/"]) {
      const html = read(`${path}index.html`);
      for (const [, ref] of html.matchAll(
        /(?:\b(?:src|href|data-model)="|url\(|content="(?=https:))([^")]+)[")]/g,
      )) {
        const url = new URL(ref, `https://withpompom.com${path}`);
        if (url.origin !== "https://withpompom.com") {
          expect([
            "https://creativecommons.org/licenses/by/4.0/",
            "https://discord.gg/GYVYFKv8v",
            "https://www.robonaissance.com/",
            "https://x.com/withpompom_com",
          ]).toContain(ref);
          seen.add(ref);
          continue;
        }
        // The preview page is served by its own function, from outside the public folder.
        if (ref === "/preview/") {
          expect(existsSync(join(pub, "..", "functions", "preview", "[[path]].js"))).toBe(true);
          continue;
        }
        const file = url.pathname.endsWith("/") ? `${url.pathname}index.html` : url.pathname;
        if (file !== `/mascot/${basename(file)}` || !Object.hasOwn(manifest, basename(file)))
          expect(statSync(join(pub, file)).isFile(), file).toBe(true);
        if (url.hash) expect(read(file)).toContain(`id="${url.hash.slice(1)}"`);
      }
      for (const [link] of html.matchAll(/<a [^>]*href="https:[^>]+>/g)) {
        expect(link).toContain('target="_blank"');
        expect(link).toMatch(/rel="[^"]*noopener/);
      }
    }
    expect(seen.size).toBe(4);
  });

  it("offers the right formats for every mood, with labelled pictures and reserved space", () => {
    const html = page();
    const tiles = [...html.matchAll(/<li class="mood">([\s\S]*?)<\/li>/g)];
    expect(tiles).toHaveLength(18);
    for (const [i, name] of moods.entries()) {
      const tile = tiles.find(([s]) => s.includes(`/emoji/pompom_${name}_`))?.[0] ?? "";
      expect(tile).toContain('alt="Pompom the white hamster ');
      for (const [dir, ext, v] of packs)
        expect(tile).toContain(`href="/mascot/${dir}/pompom_${name}_v${v}.${ext}" download`);
      expect(tile.includes(`href="/mascot/svg/pompom_${name}_v1_0.svg" download`)).toBe(i < 16);
    }
    for (const [tag] of html.matchAll(/<img\b[^>]*>/g)) {
      expect(tag).toMatch(/ alt="[^"]+"/);
      expect(tag).toMatch(/ width="\d+"/);
      expect(tag).toMatch(/ height="\d+"/);
      if (tag.includes("/emoji/") || tag.includes(".webp")) expect(tag).toContain('loading="lazy"');
    }
  });

  it("puts both named avatar downloads first under Copy picture", () => {
    expect(page()).toMatch(
      /Copy picture<\/button>\s*<p id="status" role="status"><\/p>\s*<div class="formats">/,
    );
    expect(page()).toMatch(/\.formats \{[^}]*grid-template-columns: 1fr 1fr/);
    for (const mood of moods) {
      const tile = [...page().matchAll(/<template>([\s\S]*?)<\/template>/g)].find(([html]) =>
        html.includes(`/emoji/pompom_${mood}_`),
      );
      const links = [...(tile?.[1] ?? "").matchAll(/<a [^>]+>.*?<\/a>/g)].map(([a]) => a);
      const base = `/mascot/avatars/pompom_${mood}`;
      expect(links.slice(0, 2), mood).toEqual([
        `<a href="${base}_v1_0.png" download>Avatar <small>1024 px, colour</small></a>`,
        `<a href="${base}_transparent_v1_0.png" download>Avatar <small>1024 px, transparent</small></a>`,
      ]);
      expect(links[2]).toContain(">Emoji ");
    }
    expect(page()).toContain("<b>Avatars</b>36 PNGs · 1024 × 1024");
  });

  it.each(moods)("has matching solid and transparent %s avatars inside a round crop", (mood) => {
    const load = (suffix: string) => {
      const file = `mascot/avatars/pompom_${mood}${suffix}_v1_0.png`;
      const data = readFileSync(join(pub, file));
      expect(data.length, file).toBeLessThanOrEqual(250_000);
      const png = PNG.sync.read(data);
      expect([png.width, png.height]).toEqual([1024, 1024]);
      return png.data;
    };
    const solid = load("");
    const clear = load("_transparent");
    for (const corner of [0, 1023, 1023 * 1024, 1024 * 1024 - 1]) {
      expect(solid.readUInt32BE(corner * 4)).toBe(solid.readUInt32BE(0));
      expect(clear[corner * 4 + 3]).toBe(0);
    }
    let ink = 0;
    let soft = 0;
    for (let i = 0; i < clear.length; i += 4) {
      const alpha = clear[i + 3];
      if (solid[i + 3] !== 255) throw new Error("Colour avatar has a hole");
      if (alpha > 0) {
        ink++;
        if (alpha < 255) soft++;
        const x = ((i / 4) % 1024) - 511.5;
        const y = Math.floor(i / 4096) - 511.5;
        if (x * x + y * y > 500 ** 2) throw new Error("Drawing too close to the crop");
      }
      for (let c = 0; c < 3; c++) {
        const mixed = (clear[i + c] * alpha + solid[c] * (255 - alpha)) / 255;
        if (Math.abs(solid[i + c] - mixed) > 1)
          throw new Error("Avatars differ in colour or position");
      }
    }
    expect(ink).toBeGreaterThan(380_000);
    expect(soft).toBeGreaterThan(1000);
  });

  it("plays soft-edged WebPs with the same frames and delays as the GIF downloads", async () => {
    for (const mood of moods) {
      const base = join(pub, "mascot/animations", `pompom_${mood}_v1_1`);
      const download = sharp(`${base}.gif`, { animated: true });
      const gif = await download.metadata();
      const preview = sharp(`${base}.webp`, { animated: true });
      expect(await preview.metadata(), mood).toMatchObject({
        format: "webp",
        width: 320,
        pageHeight: 320,
        pages: gif.pages,
        delay: gif.delay,
        loop: 0,
        hasAlpha: true,
      });
      const original: Buffer = await download.extractChannel(3).raw().toBuffer();
      const alpha: Buffer = await preview.extractChannel(3).raw().toBuffer();
      const frame = 320 * 320;
      for (let i = 0; i < alpha.length; i += frame) {
        const a = alpha.subarray(i, i + frame);
        expect(a[0]).toBe(0);
        expect(a[160 * 320 + 160]).toBe(255);
        // The soft edge can shift the silhouette slightly, especially at the whiskers.
        let soft = 0;
        let changed = 0;
        for (let j = 0; j < frame; j++) {
          if (a[j] > 32 && a[j] < 224) soft++;
          if (a[j] >= 128 !== original[i + j] >= 128) changed++;
        }
        expect(soft, mood).toBeGreaterThan(500);
        expect(changed, mood).toBeLessThan(frame * 0.01);
      }
    }
  });

  it("lists eight accurate download sizes and supplies the model download headers", () => {
    const links = [
      ...page().matchAll(
        /<a href="(\/mascot\/[^"]+\.(?:zip|3mf|stl))" download[^>]*>([\s\S]*?)<\/a>/g,
      ),
    ];
    expect(links).toHaveLength(8);
    expect(links.map(([, file]) => file).sort()).toEqual(
      Object.keys(manifest)
        .sort()
        .map((name) => `/mascot/${name}`),
    );
    for (const [, file, body] of links) {
      const { size } = manifest[basename(file)];
      expect(size).toBeLessThan(24_000_000);
      expect(body).toContain(
        size < 1e6 ? `${Math.round(size / 1000)} KB` : `${(size / 1e6).toFixed(1)} MB`,
      );
      expect(file).toMatch(/_v\d+_\d+(?:_\d+)?\./);
      if (!file.endsWith(".zip")) {
        const block = read("_headers")
          .split("\n\n")
          .find((s) => s.startsWith(`${file}\n`));
        expect(block).toContain(`Content-Type: model/${file.split(".").pop()}`);
        expect(block).toContain(`Content-Disposition: attachment; filename="${basename(file)}"`);
      }
    }
  });

  it("pins the external print files even when this checkout has no models", () => {
    expect(Object.keys(manifest).sort()).toEqual(
      [...prints, logos, ...packs.map(([dir, , v]) => `pompom_${dir}_v${v}.zip`)].sort(),
    );
    // Pin the reviewed names, byte counts and hashes independently of the rounded labels.
    const rows = prints.map((name) => `${name} ${manifest[name].size} ${manifest[name].sha256}\n`);
    expect(createHash("sha256").update(rows.join("")).digest("hex")).toBe(
      "f22f0fc3edcff16099546e608941057a4d3a6dcc05c0713351879ad9eae4a4d9",
    );
  });

  it("says how to use the packs in Discord, Slack, WhatsApp and WeChat", () => {
    expect(page()).toMatch(
      /Discord<\/b>.*Server Settings.*Emoji.*animations both go under Stickers/,
    );
    expect(page()).toMatch(/Slack<\/b>.*Add Emoji.*Upload Image.*emoji pack fits/);
    expect(page()).toMatch(/WhatsApp<\/b>.*sticker tray/);
    expect(page()).toMatch(/WeChat<\/b>.*Sticker Gallery.*Custom Stickers/);
  });

  it.each(packs.filter(([dir]) => dir !== "avatars"))(
    "keeps %s within the upload limits",
    (dir, ext, v) => {
      for (const mood of moods) {
        const data = readFileSync(join(pub, "mascot", dir, `pompom_${mood}_v${v}.${ext}`));
        expect(data.length, mood).toBeLessThanOrEqual(dir === "emoji" ? 128_000 : 512_000);
        if (ext === "png") {
          expect(data.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
          const side = dir === "emoji" ? 128 : 320;
          expect([data.readUInt32BE(16), data.readUInt32BE(20)], mood).toEqual([side, side]);
        } else {
          expect(data.toString("ascii", 0, 6)).toBe("GIF89a");
          expect([data.readUInt16LE(6), data.readUInt16LE(8)], mood).toEqual([320, 320]);
          const { frames, delay } = gifTiming(data);
          expect(frames).toBeGreaterThan(1);
          expect(frames).toBeLessThanOrEqual(50);
          expect(delay).toBeGreaterThan(0);
          expect(delay, mood).toBeLessThan(500);
        }
      }
    },
  );

  describe.skipIf(noPython)("the picture packs built from Git alone", () => {
    beforeAll(() => {
      execFileSync(python, [builder, "--pictures-only", "--output", output]);
    });
    it("matches the six logo downloads to the contents of the logo pack", () => {
      const files: Record<string, string> = { "LOGO-USAGE.txt": "logos/LOGO-USAGE.txt" };
      for (const suffix of ["", "_transparent", "_horizontal"]) {
        for (const extension of ["png", "svg"]) {
          const file = `pompom_logo${suffix}_v1_1.${extension}`;
          files[file] = `logos/${file}`;
          expect(page()).toContain(`href="/mascot/logos/${file}" download`);
        }
      }
      checkZip(join(output, logos), files);
    });

    it.each(packs)("unpacks exactly the %s pack and its terms", (dir, ext, v) => {
      const files: Record<string, string | null> = { "README.txt": null, "LICENCE.txt": null };
      for (const mood of moods) {
        if (dir === "avatars")
          files[`pompom_${mood}_transparent.png`] = `avatars/pompom_${mood}_transparent_v${v}.png`;
        files[`pompom_${mood}.${ext}`] = `${dir}/pompom_${mood}_v${v}.${ext}`;
      }
      const name = `pompom_${dir}_v${v}.zip`;
      const path = join(output, name);
      checkZip(path, files);
      const data = readFileSync(path);
      expect(manifest[name]).toEqual({
        size: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
      });
    });
  });

  it.runIf(existsSync(join(pub, "mascot", kit)))(
    "unpacks the licensed kit and the four-colour model",
    () => {
      for (const name of prints) {
        const data = readFileSync(join(pub, "mascot", name));
        expect(manifest[name]).toEqual({
          size: data.length,
          sha256: createHash("sha256").update(data).digest("hex"),
        });
      }
      const files: Record<string, string | null> = {};
      for (const part of ["01_Ivory", "02_Blush_pink", "03_Charcoal", "04_Warm_taupe"])
        files[`Pompom_v1_0/Colour_parts/${part}_v1_0.stl`] = null;
      for (const file of [
        "LICENSE.txt",
        "Print_notes_v1_0.txt",
        "Pompom_preview_v1_0.html",
        "Pompom_v1_0.png",
        "Pompom_v1_0.stl",
        "Pompom_colour_v1_0.3mf",
      ])
        files[`Pompom_v1_0/${file}`] = /\.(stl|3mf)$/.test(file) ? file : null;
      checkZip(kit, files);
      checkZip("Pompom_colour_v1_0.3mf", {
        "[Content_Types].xml": null,
        "_rels/.rels": null,
        "3D/3dmodel.model": null,
        "Metadata/thumbnail.png": null,
      });
    },
  );

  it("fits the file limit and has a 1200 by 630 share picture", () => {
    const files = globSync("mascot/**/*", { cwd: pub });
    expect(files.length).toBeGreaterThan(70);
    for (const file of files) expect(statSync(join(pub, file)).size, file).toBeLessThan(24_000_000);
    const jpg = readFileSync(join(pub, "mascot/share.jpg"));
    const sof = jpg.indexOf(Buffer.from([255, 192]));
    expect([jpg.readUInt16BE(sof + 7), jpg.readUInt16BE(sof + 5)]).toEqual([1200, 630]);
    expect(page()).toContain('content="https://withpompom.com/mascot/share.jpg"');
  });

  it("uses only local external scripts under the site's policy, with no automatic animations or model", () => {
    expect(read("_headers")).toContain(
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'",
    );
    for (const html of [page(), read("mascot/model/index.html")]) {
      expect(html).not.toMatch(
        /\son\w+=|javascript:|<script(?! src="\/mascot\/[^"]+"[^>]*><\/script>)|(?:src="|url\()(?!\/(?!\/))/i,
      );
      expect(html).toContain("<script ");
    }
    expect(page()).not.toMatch(/src="[^"]*\.gif|src="[^"]*\/(?:animations|avatars|model)\//);
    expect(page()).toContain("prefers-reduced-motion: no-preference");
    const js = read("mascot/mascot.js");
    expect(js).toContain("prefers-reduced-motion: reduce");
    expect(js).toContain("motion.matches");
    expect(js).toContain('".webp"');
    expect(js).toContain("on ? animationURL(formats)");
    expect(js).toContain("const animation = animationURL(links)");
    expect(js).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|localStorage|document.cookie/);
  });
});

// Keep the normal site suite independent of a browser installation.
it.runIf(process.env.POMPOM_MASCOT_BROWSER === "1")(
  "fits a phone, loads only stills and waits for Play under reduced motion",
  async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({
      args: ["--single-process", "--in-process-gpu", "--no-zygote"],
    });
    try {
      const phone = await browser.newPage({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        reducedMotion: "reduce",
      });
      const requests: string[] = [];
      const errors: string[] = [];
      let bytes = 0;
      const policy = read("_headers").match(/Content-Security-Policy: (.+)/)?.[1] ?? "";
      const origin = "https://site.invalid";
      phone.on("pageerror", (error) => errors.push(error.message));
      phone.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });
      await phone.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        const file = url.pathname.endsWith("/") ? `${url.pathname}index.html` : url.pathname;
        requests.push(file);
        const path = join(pub, file);
        bytes += statSync(path).size;
        return route.fulfill({
          path,
          headers: { "Content-Security-Policy": policy, "X-Content-Type-Options": "nosniff" },
        });
      });
      await phone.goto(`${origin}/mascot/`);
      await phone.evaluate(() => document.fonts.ready);
      expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      expect(await phone.evaluate(() => document.getAnimations().length)).toBe(0);
      expect(requests.filter((f) => f.startsWith("/mascot/logos/") && f.endsWith(".png"))).toEqual(
        [],
      );
      expect(bytes).toBeLessThan(500_000);
      const first = phone.locator(".mood button").first();
      await first.hover();
      await first.focus();
      await first.tap();
      const preview = phone.locator("dialog img");
      await preview.evaluate((img) => (img as HTMLImageElement).decode());
      expect(requests.filter((f) => /\/(model|animations|avatars)\//.test(f))).toEqual([]);
      const links = phone.locator("dialog a[download]");
      expect(await links.count()).toBe(6);
      for (const [i, kind] of ["colour", "transparent"].entries()) {
        const label = `Avatar 1024 px, ${kind}`;
        expect(await links.nth(i).innerText()).toContain(kind);
        expect(await phone.getByRole("link", { name: label, exact: true }).isVisible()).toBe(true);
      }
      const boxes = await links.evaluateAll((nodes) =>
        nodes.map((n) => n.getBoundingClientRect().toJSON()),
      );
      expect(boxes[0].y).toBe(boxes[1].y);
      expect(boxes[1].right).toBeLessThanOrEqual(390);
      expect(boxes[1].bottom).toBeLessThan(boxes[2].top);
      await phone.getByRole("button", { name: /Play animation/ }).tap();
      await preview.evaluate((img) => (img as HTMLImageElement).decode());
      expect(requests.filter((f) => f.includes("/animations/"))).toEqual([
        "/mascot/animations/pompom_content_v1_1.webp",
      ]);
      await phone.getByRole("button", { name: /Stop animation/ }).tap();
      expect(await preview.getAttribute("src")).toContain("/stickers/");
      await phone.keyboard.press("Escape");
      expect(await phone.locator("dialog").isVisible()).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30_000,
);
