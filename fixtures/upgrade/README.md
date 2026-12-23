# Upgrade fixtures (card L, docs/test-patterns-plan.md section 8)

One small vault, its cache and Pompom's home per old alpha, made once and offline by
`scripts/upgrade-fixtures/make-fixture.sh` in the Linux VM `pompom-ubuntu`, as a user of its own
(`cardl`), from the Linux arm64 packages kept with the private run notes. The suite never
runs an old bundle; it opens these with the build under test.

- alpha.25: the oldest package friends still have.
- alpha.27: before cache schemas 29 and 30.
- alpha.28: just before cache schema 30 and parser 7 (the last format change friends met).
- alpha.29: the package before the newest.
- alpha.31: the last package friends got (uploaded Sunday 29 November 2026; alpha.30 was built
  but never uploaded, so friends never had it). Made with the VM's clock set to that afternoon,
  14:00 UTC, so the task's reminder for 1 December was still ahead (an alpha refuses a reminder
  whose time has passed, and "monday" asked on a Monday is ambiguous).

Each `alpha.<N>.tgz` holds `vault/` (with its git history), `cache/` (index, records with recent
saves, trash), `home/.pompom/` (the capture queue, a leftover `kept-0.1.0-alpha.<N>/` folder),
`grants/` (the terminal's grant to see Private notes), and what the alpha itself said it held:
`expect-files.txt` (sha256 of every file), `expect-git.txt` (every commit), and its JSON answers for
captures, settings, history, changes, trash, pins and reminders.

`test/upgrade-alphas.test.ts` opens each one: the index, every listed answer compared field by
field (shapes have moved since), the server's start, every kept file byte for byte and the git
history as the alpha left it at the start of today's.

Paths inside are the VM's, `/home/cardl/w-<N>`; the test puts them at its own folder first, as the
same install would find them.

Not in them: pending proposals (no store of their own before 0.2; an agent's change to your words is
a filing suggestion, made only with a model, and the fixtures have no provider key), the update
state (`update set` refuses outside an installed copy; Stream D's card M), At hand's record and
opened files (both made only through the screens or macOS's panel).
