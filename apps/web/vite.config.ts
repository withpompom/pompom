import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig, type Plugin } from "vite";

const devServer = process.env.POMPOM_DEV_SERVER ?? "http://127.0.0.1:4747";

/**
 * The fonts most words use are asked for as the page's HTML arrives, beside its script, instead of
 * once the script runs: the first screen waits for them (main.tsx, "fonts first"; 27 November
 * 2026), so the earlier they come, the shorter that wait. Latin files only; the rest load as used.
 */
const FIRST_FONTS = [
  /^newsreader-latin-400-normal-[^/]*\.woff2$/,
  /^ibm-plex-sans-latin-400-normal-[^/]*\.woff2$/,
  /^ibm-plex-sans-latin-500-normal-[^/]*\.woff2$/,
];
const preloadFonts = (): Plugin => ({
  name: "pompom-preload-fonts",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler(_html, ctx) {
      const files = Object.keys(ctx.bundle ?? {});
      return FIRST_FONTS.flatMap((re) => {
        const file = files.find((f) => re.test(f.split("/").pop() ?? ""));
        return file
          ? [
              {
                tag: "link",
                attrs: {
                  rel: "preload",
                  as: "font",
                  type: "font/woff2",
                  crossorigin: "",
                  href: `/${file}`,
                },
                injectTo: "head" as const,
              },
            ]
          : [];
      });
    },
  },
});

export default defineConfig({
  plugins: [react(), preloadFonts()],
  // Workspace packages shared with core (@pompom/emoji) are built from their source.
  resolve: { conditions: ["source", ...defaultClientConditions] },
  // The page's workers (find's pattern and replace workers) have no document: a package with a
  // build for the page that uses one (micromark's character references, through core's parser)
  // gets its build for workers instead. Without it the replace worker failed as it loaded and every
  // Replace was planned on the page (found in Codex's review of find step 7).
  worker: {
    plugins: () => [
      {
        name: "pompom-worker-no-dom",
        enforce: "pre",
        async resolveId(id, importer, options) {
          if (id !== "decode-named-character-reference") return null;
          const found = await this.resolve(id, importer, { ...options, skipSelf: true });
          return found ? { ...found, id: found.id.replace(/index\.dom\.js$/, "index.js") } : null;
        },
      },
    ],
  },
  // Assets are never inlined as data: URLs, which the app's content security policy does not allow.
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 3000,
    assetsInlineLimit: 0,
  },
  server: {
    // Development only: the API comes from a running `pompom serve`, by default one on plain HTTP
    // at 4747. Once this Mac's own Pompom has moved to HTTPS, run a development server of its own
    // (another POMPOM_HOME and port) and name it in POMPOM_DEV_SERVER.
    proxy: {
      "/api": { target: devServer, changeOrigin: true },
      "/file": { target: devServer, changeOrigin: true },
    },
  },
});
