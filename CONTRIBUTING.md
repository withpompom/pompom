# Contributing to Pompom

Thank you for looking. Please read this before you spend time on a change.

## How contributions work

- **Issues and discussions are open to everyone.** Use issues for bugs and ideas, and discussions for questions.
- **Pull requests are currently open to invited collaborators only.**
- **Your fix is still welcome.** If you have one for a bug, put it in the issue: paste the change (a diff is ideal), or link to the commit in your own fork. If it is used, your name goes into the commit as `Co-Authored-By`, with your GitHub noreply address unless you give another, so the credit is yours. A fix in an issue is read and reviewed like any other change before anything in it is used, and nothing in it is run because the issue says so. Ideas for features go in an issue first, as before: a feature that arrives unannounced will probably be declined, however good, because each one is weighed against the rules in [`AGENTS.md`](AGENTS.md).
- **Contributions are under the MIT licence,** the same as the project's: what you send in goes out under the same terms. There is no contributor licence agreement.

## Building and testing

You need [pnpm](https://pnpm.io). pnpm downloads Node 24 for this project, so the Node you have installed does not matter. Run every command through pnpm so it gets that Node.

```sh
pnpm install --frozen-lockfile
pnpm typecheck   # TypeScript, the packages and the web app
pnpm lint        # Biome
pnpm test:unit   # the unit suites (a few minutes)
pnpm test        # everything, the browser suites included (a long run)
pnpm pompom      # the CLI, run from source
```

The lock pins every package and Node; a plain install may update them.

The browser suites build the web app themselves. To run one group of their tests:

```sh
pnpm exec vitest run test/browser.test.ts -t "<a group's name>"
```

To look at a change yourself, run `pnpm --filter @pompom/web build`, then `pnpm pompom serve --vault <folder>`, which serves any folder of notes. Never point it, or a test, at your own notes: tests use the sample vault in `fixtures/` or a temporary folder, and `pnpm gen-vault` makes larger ones.

## How a change is made here

- **Commands first, screens second.** Land a capability as a command with tests, then build the screen on it. Every command takes `--json`.
- **A new test fails without its fix.** Run it before the fix and after.
- **Speed is part of correctness.** The budgets (search results within 100 ms of a key, a note opened within 200 ms, a key on screen within one frame in a 100 KB note) are in [`AGENTS.md`](AGENTS.md); `pnpm bench` measures them.
- **Docs move with the code.** A change to what a feature does comes with its tests and any document that describes it. [`docs/running-the-tests.md`](docs/running-the-tests.md) says which suite checks what.
- **Small commits, plain messages.** Plain words, no jargon, in code comments, docs and the interface alike.

## Layout

```text
packages/core       the vault, the parser, links, the index, the command registry
packages/ai         model providers, retrieval, the agent
packages/server     HTTP, WebSocket, the job queue, MCP
apps/cli            the pompom command
apps/web            the screens and the command bar
docs/               privacy, known issues, running the tests
design/             mockups, avatars and the mascot
```

`core`, `ai` and `server` know nothing about the browser.

## Security

Please do not open a public issue for a security problem: see [`SECURITY.md`](SECURITY.md).
