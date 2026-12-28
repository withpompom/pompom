# Changes

In plain words, one section per release.

## 0.1.2

There is no 0.1.1: its number was used up by a release that was never published.

Mends to 0.1.0, most of them to keep every word you write, and a few things that are easier to use.

**When you update:** Pompom reads all your notes again, once, the first time 0.1.2 starts. You can open notes and write meanwhile; search, backlinks and Files fill in as it goes, and files that are not notes are kept from connected AI tools until it is done. If your notes are on a drive that is not always connected, connect it before you update.

### New

- **Example notes:** a new notes folder comes with an Examples folder of about 30 linked notes to look around in. Delete the folder in Files when you have finished with it. A notes folder you already have gets nothing.
- **The Trash** is a sheet of its own, with a preview and search, where you can choose several notes at once.
- **History** shows a note's earlier save points, thirty more at a time. It says a property's change in words, and can put a changed or removed property back in its place, showing you first when something would be lost.
- **Settings** are in a clearer order, in seven groups. The key that captures the screen is there, under Captures.
- **Previews** show beside a note even when the side rail is folded, and beside a day too.
- **Setting up asks less:** `pompom init` no longer asks about opening Markdown files. Settings says which kinds Pompom opens, and changes it.

### Mended: your words

- **Leaving a note** with a half-filled + New row, or while a picture is still being added, asks once before anything is lost.
- **Closing a file from outside your notes** just after typing saves the last words first.
- **Cancelling Move to another note** no longer stops the note saving.
- **Today:** To do shows at once, before the day's note is open, and words typed or dropped in while Today opens are kept, once.
- **A new note** keeps its words, and is made once, when Pompom restarts under it.
- **Changed in two places:** when a note was changed here and elsewhere, no choice loses words. "Use the other version" goes on only once this browser has kept yours.
- **A save whose answer was lost,** or words typed around a capture's Undo: when Pompom cannot tell which words are the newest, you choose. Nothing goes without a word.
- **Undoing an agent's change** gives back the text before it, properties and words together, and leaves what you or another app wrote since.
- **Words never save into a note's properties,** and changing part of a note keeps its properties whole.
- **Importing and backing up:** five rare faults that could lose words or copies. A day you only opened no longer stands in the way of the daily note you bring in.
- **A file in UTF-16** with no mark at its start is never written over as UTF-8.

### Mended: writing

- **Lists:** Backspace and Enter keep what an item holds together and never turn words into code. Copied lines pasted on an empty line or item take the level of that place. Wide numbers are seen whole. Enter in the middle of an item is undone by one Cmd-Z (Ctrl-Z).
- **Tables:** + New row adds only what you asked for, a long table no longer moves the page when it is drawn again, and Cmd-Z never spreads a selection of cells to other rows. A link typed in a cell opens at once.
- **Pictures** dropped together become one row, and one dropped at the very top goes under the note's properties. Words typed beside a picture get a paragraph of their own.
- **Embeds:** Backspace on a note embedded among words takes the embed, not the paragraph.
- **Lines wrapped by other apps:** a note opens when a link's title runs over two lines, and a picture is drawn when its words do.
- **Links:** a link to a daily note with no words of its own is a link again while you write. A web address ends at Chinese punctuation.
- **Chinese and other input methods:** Pompom's own saves wait for the word you are composing, for up to ten seconds, so half-typed letters do not reach the note.
- **The @ and / menus:** a quick Enter takes the row you named.
- **The command bar:** Enter on a button or a link in it does what that button or link says. In 0.1.0, Enter on the x beside quoted words could send them to Ask.
- **Back, and other tabs,** follow a note after you move it.

### Mended: tasks and reminders

- **A task with a plain date link,** such as `[[2026-12-23]]`, has that date before the day's note is made.
- **Reminders:** eight faults mended, from late and double notices to ones that never came. A reminder read from your words says how it read them, and the morning notice goes once what it says is no longer so.
- **A date inside a task's brackets** becomes its link where it stands, and the words round it stay.
- **The codes in repeating tasks and reminders** no longer show in Backlinks or in search.
- **Not dated,** in To do, leaves out boxes from clipped pages and saved answers.

### Mended: private notes

- **On a Mac drive formatted as Mac OS Extended or exFAT,** a connected app without access to private notes could read a note in the Private folder by another spelling of its name. It no longer can.
- **Ask:** if you make a note private in the middle of a conversation, a later question no longer carries its name to the model. The same goes for a link to a private note that is in Pompom's trash. A conversation begun before this update can still name one: press "New question".
- **Two files of the same name** in a private note: the second now counts as private as the first does. A file linked in HTML can still be missed; [known issues](docs/known-issues.md) says when, and what to do.
- **Undoing a change** asks the Private rule about each line it would bring back, not only the piece that changed.
- **A card number** at the end of a sentence is taken as private too.

### Mended: installing, updating and starting

- **A damaged database of Pompom's own** is named in one plain sentence, in place of "Something went wrong", with what to do next. Your notes are not touched.
- **Updates** never remove an old version's folder that holds notes, and remove nothing when Pompom cannot tell which version is current.
- **On Windows,** if a new version will not start at all, Pompom goes back to the one before.
- **On Linux,** a locked or missing keyring is said as it is, never as a lost key.
- **Installing** breaks its lines between words, and says when the search model's download starts and where to watch it.
- **Capturing the screen on a Mac:** a notification says so when macOS refuses, and which setting to change.
- **Clipping a web page:** the page is read apart from the rest of Pompom, so a page made to do harm can no longer close it. Lists more than 20 levels deep, and a very large table, are kept in a simpler form.
- **A very wide table with few words in it** no longer uses up the computer's memory. Every word in it still shows. Today does not look for dates in such a table.
- **The picture library** (sharp) is 0.35.6, with its security fixes, and a picture is read only when its contents are the kind of picture Pompom shows.

### Known risks

[All known issues](docs/known-issues.md) is up to date for 0.1.2. The risks listed under 0.1.0 below still stand, except the plain date link, and the parts of "A private note's name" named above. One is new here:

- On macOS 13, search by meaning may run more slowly on a Mac with Apple silicon. macOS 14 or later is recommended.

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
