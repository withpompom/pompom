# Running the tests

You need [pnpm](https://pnpm.io). It downloads the Node version this project uses, so run everything through it.

```sh
pnpm install
pnpm exec playwright install chromium   # once, for the suites that open a browser
pnpm typecheck && pnpm lint
pnpm test:unit
```

Every change needs those to pass, and the suites for whatever it touches.

## The suites

| Command | What it checks | When to run it |
| --- | --- | --- |
| `pnpm exec vitest run <file>` | One test file. Add `-t "<words>"` for tests whose name holds those words | While you work |
| `pnpm test:unit` | Everything beside the code in `packages/` and `apps/`, and the checks in `test/` that need no long browser run | Every change |
| `pnpm exec vitest run test/browser.test.ts` | The screens, in a real browser | A change to a screen |
| `pnpm exec vitest run test/editing.test.ts` | Writing: keys, input methods, undo, the caret's place | A change to the editor |
| `pnpm exec vitest run test/rendering.test.ts` | How notes are drawn, untidy and Chinese notes included | A change to Markdown or to how notes look |
| `pnpm whiskers` | The checks for what your branch changed, many of them made from bugs found by hand | Before you send a change to a screen or the editor |
| `pnpm test` | The unit tests and every browser suite, one at a time | Before a large change; it takes a long while |
| `pnpm test:webkit` | Rendering and editing in Safari's engine (`pnpm exec playwright install webkit` first) | A change to the editor's keys or layout |
| `pnpm bench` | The speed budgets, against large made-up vaults | A change to search, the index or typing |

## Good to know

- **Run one suite at a time.** Several tests time a key or a save, and a busy computer makes them fail. If one fails on time alone, run its file again by itself.
- **The browser suites build the web app first.** For a look of your own, run `pnpm --filter @pompom/web build`, then `pnpm pompom serve --vault <folder>`.
- **Never use your own notes.** Tests use `fixtures/` or a temporary folder. `pnpm gen-vault` makes larger vaults, and `--messy` one shaped like a real export.
- **A new test must fail without its fix.** Run it on the old code first.
- **Some tests are for one system** and skip themselves on the others.

Where a feature's tests are: beside its code as `<name>.test.ts`, in `test/` for what crosses packages, and in `test/whiskers/` for what a person would notice on a screen.
