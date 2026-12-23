# Security

Pompom keeps people's private notes, so a security problem matters more here than in most notebooks.

## Reporting a problem

Please report it privately, through GitHub's private vulnerability reporting: the **Report a vulnerability** button on this repository's **Security** tab, or write to **security@withpompom.com**. Do not open a public issue or discussion for it.

Say what you found, how to reproduce it, and what it lets someone do. A reply comes within a week, and you will hear when it is fixed. Thank you for helping to keep people's notes safe. We'd love to thank you by name in the release notes, too: just tell us if you'd like that.

## What is in scope

- **The server:** it must listen only on this computer (`127.0.0.1` and `::1`), check the address it is reached by, and serve nothing to a page or program without a session.
- **The Private rule:** text from private notes must never leave Pompom's own screens by a route you did not choose, whether through embeds, search, Ask, exports, printing or a connected app. The routes you can choose are in [`AGENTS.md`](AGENTS.md), rule 8.
- **The fetcher:** clipping a page must never reach this computer or the local network.
- **The sanitiser:** HTML in a note, a clipped page or an import must never run, load anything or cover Pompom's own screens.
- **Safe writes:** Pompom must never overwrite a note that changed underneath it, lose a version, or write outside the notes folder.
- **The cache's permissions:** Pompom's own folder and files must be readable by your account only.
- **Secrets:** an API key must stay in the system's secret store, never in a file or a log.
- **The install script and the bundle:** what they fetch must be checked before it runs.

Out of scope: something that needs an attacker already running as your account, and an AI agent you gave shell access to your notes folder (outside Pompom's control by design).

## Supported versions

Only the latest release gets security fixes while Pompom is before 1.0.
