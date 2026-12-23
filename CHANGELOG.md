# Changes

In plain words, one section per release.

## 0.1.0

The first preview, for macOS, Linux and Windows.

### What is in it

- **Today,** where you write without deciding where anything belongs, with your tasks, dates and reminders.
- **Echoes:** when a paragraph in the day's note belongs in another note, Pompom suggests showing it there too. The words stay in the day you wrote them.
- **Notes as one page:** a note opens at rest, drawn whole; a click in the words starts writing. Pictures, tables, code, maths, diagrams, callouts, footnotes and embeds are set as a page is.
- **Writing:** lists, tables you edit in place, emoji, spelling, and the rest of a word or a name offered from your own notes, in English and Chinese. You can do all of it from the keyboard.
- **Tasks** with a day, a time or a repeat, written in any note, which remind you when they are due.
- **Search** as you type, in English, Chinese and mixed text, with typos forgiven. Search by meaning, and related notes beside a note, use search models that run on your own computer, downloaded once when you say yes (585 MB and 135 MB).
- **The Graph:** a map of your notes that stays put, with named topics, ways in, why two notes connect, and a time slider through their history.
- **The Files panel and Contents** beside every note, and a trash you can search.
- **Captures:** clip a web page, add a file or a PDF, or capture the screen on a Mac. Each waits for you to keep it or let it go.
- **Ask:** answers from your own notes, citing them, using your own Claude key. Other cloud models, and models on your own computer, come in later releases.
- **History:** every save kept for a week, so you can go back to any of them. For longer, the notes folder's own git repository keeps a version each time you finish writing in a note, when a note is renamed, moved, put in the trash or put back, after an AI tool's work, and before a change to many notes at once (with git 2.41 or later; on a Mac, from macOS 15.6).
- **The Private rule:** notes in the Private folder, or with a private tag, never leave Pompom's own screens unless you send a passage yourself, export or print a note, or give one named client access.
- **Moving in** from Obsidian, Notion, Apple Notes, Evernote, Google Keep, a folder of Markdown, or a document. It is a copy: what you had stays as it is.
- **Any Markdown file,** opened and edited where it is, without moving it into your notes.
- **Your AI tools:** Claude Desktop, Codex and any tool that speaks MCP, once you connect them, can read your notes, never the private ones unless you say so, and add notes of their own, marked as theirs and undone in one click. They never change yours. A new notes folder tells AI tools that work in it to read your `AGENTS.md` first, Claude Code included.
- **Updates:** Pompom looks for a new version once a day, sending nothing but the request. You can switch that off in Settings.

### Known risks

The ones most worth knowing before you start. [All known issues](docs/known-issues.md) has each in full, and the smaller ones.

- **Saving with a sync app:** if a sync app writes the same note at the very instant Pompom saves it, the sync's version can be lost. Your own words are kept.
- **Putting back an old version** can quietly make a private note no longer private, when that version had no private tag, so that Ask and connected AI tools could read it. Check it afterwards, or keep the note in the Private folder.
- **A private note's name** can still reach Ask's model, or show in a notification, in a few cases: when you typed it in a public note outside an ordinary link, when the private note has been deleted, or when you make a note private in the middle of a conversation with Ask.
- **Dragging words** into another app can carry the words of a private note shown inside them. Copying does not.
- **On a computer you share,** a notes folder that was already there may be readable by the other accounts. One that Pompom makes on a Mac or on Linux, in your home folder, is not.
- **An AI agent you let use your terminal** can change your notes, and History shows those changes as yours. The earlier version is kept.
- **A task with a plain date link,** such as `[[2026-12-23]]`, may get no reminder. Write `(@2026-12-23 09:00)` at the task's end instead.
- **Windows:** Pompom is not yet signed, so Windows may warn before it runs, and does not run it where Smart App Control is On. Please leave Smart App Control on and wait for a signed build.
- **Linux:** Pompom has not yet been tried on a real desktop computer, only on Ubuntu and Fedora machines without a desktop.
- **A busy Windows PC** can take 10 seconds or more to show a note's words. Wait for them before you type: what you type before then may not be kept.
- Captures may say ‘tomorrow’ for items expiring later today. Save anything you want to keep now. Expired captures don’t go to Recently discarded.

### Thank you

To the friends who tried Pompom before anyone else, and said what they found. Pompom is better for it.
