# Privacy

Pompom runs on your computer and keeps your notes there. There is no account, and no one who makes Pompom can see your notes or how you use it.

## What never happens

- **No telemetry.** No usage reports, no crash reports, no counting.
- **Pompom listens only to your own computer.** Other computers cannot reach it.
- **Nothing leaves by surprise.** Each request below is there because you asked for it or left a setting on.

## What leaves your computer, and when

| When | What is sent | To |
| --- | --- | --- |
| Once a day, to look for a new version. On at first; switch it off in Settings | Only the request: no version, no account, nothing about you or your notes. A new version is then fetched the same way | GitHub, or withpompom.com if GitHub has not answered for seven days |
| You ask for search by meaning or related notes | Only the request for a one-time download of the models' files. The models then run on your computer | withpompom.com |
| You clip a web page, or ask for a link's title | The page's address; for a clip, its pictures' addresses; for a title, its site's icon's | That website, and the sites its pictures or icon are on |
| You add a model provider and ask a question | Your question, earlier questions and answers in the same conversation, today's date, and passages from your notes that may answer it, never from private ones. **Check key** in Settings sends one short fixed message | The provider you chose |
| You connect an AI app to Pompom | What the app asks for and you allowed. Private notes only if you allowed that app to see them. What it does with them is between you and its maker | That app |

As with any web request, the server on the other side sees your internet address.

Settings lists what Pompom sent, under **What Pompom sent**: what kind of request, when, and to which site.

## Private notes

Notes in the **Private** folder, or with a tag you marked private, stay on Pompom's own screens. They leave only when you send a passage yourself, export or print a note, or allow one named app to see them.

This version has [a few known gaps](known-issues.md#private-notes).

## Your files

Your notes are ordinary Markdown files in the folder you chose, with their history beside them. API keys are in your system's own secret store, never in a file. [The README](../README.md#where-pompom-keeps-things) lists every place Pompom uses.

A program you run as yourself can read your files, Pompom's included, as it can with any app. If your notes folder is inside a synced folder, such as iCloud Drive, that service has a copy.

## Removing Pompom

Your notes stay where they are.

- **Mac or Linux**, installed with the script:

  ```sh
  curl --proto '=https' --tlsv1.2 -fsSL https://withpompom.com/install.sh | sh -s -- --uninstall
  ```

- **Homebrew**: `pompom stop`, then `brew uninstall pompom`.
- **Windows**, in PowerShell:

  ```powershell
  & ([scriptblock]::Create((irm https://withpompom.com/install.ps1))) -Uninstall
  ```

On a Mac or Linux the script asks whether to delete Pompom's own records too (its search index, a week of undo, captures you have not kept, its logs). Otherwise they stay in the folder the README names until you delete them. Any API key stays in your system's secret store, under Pompom, until you remove it there.

## Questions

Write to security@withpompom.com. [SECURITY.md](../SECURITY.md) says how to report a security problem.
