# withpompom.com

Pompom’s website is a set of static pages. The scripts, pictures and fonts all come from the site itself. There are no cookies or analytics. The maintainers deploy the site.

## See the site locally

From the repository root, run this with Python 3.

```sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory site/public
```

Open [the home page](http://127.0.0.1:8080/) and choose **Mascot** in the top bar or phone menu to see [the hamster collection](http://127.0.0.1:8080/mascot/). Edit the HTML, save and refresh. Press Ctrl+C in the terminal to stop the server.

You can try the pages without building the app. The local server skips Cloudflare’s headers, redirects and functions. Individual hamster pictures are in the repository. The four picture packs, the logo pack and three print downloads are assembled separately.

## Find a page

Paths here are relative to `site/`.

- `public/` holds the pages as served. Start with `index.html` for the home page, `mascot/index.html` for the collection or `404.html` for a missing page. Each page contains its own styles. `_headers` sets the security policy and `_redirects` holds short links.
- Inside `public/`, `shots/` holds app screenshots, `mockups/` shows proposed designs and `moods/` holds the little hamsters beside the text. The font licences sit beside the fonts in `fonts/`.
- `intro/` holds the original drawing in `intro.html`. If you change it, update the wide and tall versions on the home page, including the description for screen readers.
- `preview/` holds the installer page template.
- `functions/` serves preview packages, public updates and model downloads. The preview and public update functions share the signature checks in `lib/signed-files.js`. `wrangler.toml` configures Cloudflare Pages.
- `mascot-files.json` lists the size and SHA-256 of each of the eight downloads. Build the picture and logo packs for a local preview with `python3 scripts/site/mascot-packs.py --pictures-only` from the repository root.

## Privacy

Publish `/privacy/` with the Day 0 site change on 24 December 2026. Its GitHub links and uninstall commands depend on the public release. The home footer and the `llms.txt` generator link to it. The deploy check includes the page and its local files.

Keep `public/privacy/index.html` in step with the public repository’s `docs/privacy.md`. The page works without JavaScript. With it, `public/privacy/copy.js` copies a fixed command only if the line shown matches. Homebrew starts with `pompom stop` before the line to copy.

At 390 px, check both themes. Each table row should read as a block with three labels. Check that a screen reader still announces the column headings, that only the command lines scroll sideways and that each Copy button copies its line exactly.

## Change a page

Keep scripts local and in separate files. When you change one, change its `?v=` value on every page that loads it so browsers fetch the new copy.

Regenerate pictures from their sources. Use [site-shots.ts](../scripts/site-shots.ts) for app screenshots and the [site scripts](../scripts/site/) for the home page share picture, hamster avatars and animated previews.

Give each informative picture alt text that tells readers what it shows. Use `alt=""` for decoration. The hamster picture packs use the alt text on the collection page for their descriptions.

Check both colour schemes on a phone and a wide screen. With reduced motion on, the Command Bar and hamster previews should wait for **Play**.

## Check a change

Run the relevant test from the repository root. This command checks the home page.

```sh
pnpm exec vitest run test/site-page.test.ts
```

For other checks, replace the filename after `test/`.

- `site-page.test.ts` checks the home page, drawing, links and Command Bar.
- `site-mascot.test.ts` checks pictures, links and downloads. The pack checks need Python 3.
- `preview-copy.test.ts` and `preview-packages.test.ts` check the Copy buttons and preview downloads.
- `site-public.test.ts` and `site-models.test.ts` check update and model downloads.
- `site-llms.test.ts` checks the generated agent guide. `site-no-name.test.ts` checks for personal names. `site-deploy.test.ts` uses a simulated site.

## Credit the hamster

The hamster pictures and print files are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit them as “Pompom, withpompom.com”. The name and the hamster identify Pompom. Please don’t use them as your own project’s logo.

The official logos have separate usage guidance. Keep the text in the mascot page’s `#usage` section and `public/mascot/logos/LOGO-USAGE.txt` identical. The logo ZIP includes this file and the six PNG and SVG originals.
