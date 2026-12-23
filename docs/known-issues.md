# Known issues

What we know is not right yet in Pompom 0.1.0, what it means for you, and what to do meanwhile. Where a fix is planned, it says so.

Found something that is not here? Please open an issue; for a security problem, see [`SECURITY.md`](../SECURITY.md) instead.

## Saving and History

- **A sync app saving at the same instant.** A sync app writing the same note at the very instant Pompom saves it can lose the sync's version. Your own words are kept. (A fix is planned.)
- **Putting back an old change.** Putting back or undoing an old change in History can, in rare cases, take a line out of a note's properties that the change did not put there, or bring back a property's old value that was saved while Pompom could not read which tags are private. Check the note's properties afterwards; its other versions stay in History. (A fix is planned.)
- **An odd name in History.** After an ordinary Undo, History can name the saved version "Undoing a change that could not finish", though the Undo worked. No words are lost. (Clearer words are planned.)
- **The browser's storage is full.** If your browser's storage for Pompom is full, words you typed but that were never saved may not be offered back when you open the note by one of its other names. They are still kept; opening the note again once there is room offers them. (A fix is planned.)
- **The version of git.** Pompom keeps your notes' history with git 2.41 or later. With an older git, or none, Pompom works but keeps each note's saves for the last 7 days only. On Windows, install Git for Windows. On Ubuntu 22.04, the system's git is too old; the installer says how to get a newer one. On a Mac, Pompom uses Apple's own git, which is new enough from macOS 15.6; git from Homebrew is not used.
- **A save whose answer is lost.** Rarely, a save reaches the disk but Pompom does not hear back, and if you then type the note back to exactly how it was last saved, Pompom can say it is saved while it shows the shorter text. The words are in the note's History: open History soon (these saves are kept 7 days), choose the newest row and press "Put this version back". (A fix is planned.)
- **Undo of a capture while another app changes the note.** If you undo a capture while another app is changing the same note, and type straight away, Pompom may ask which version to keep. Nothing is dropped; choose the one with your words. (A fix is planned.)
- Captures may say ‘tomorrow’ for items expiring later today. Save anything you want to keep now. Expired captures don’t go to Recently discarded.

## Private notes

- **Putting back a version from before the note was private.** Putting back a whole earlier version of a note, or a save point, can quietly make a private note no longer private, when that version had no private tag. Ask and the AI tools you connect could then read it. Check that the note is still private afterwards, or keep it in the Private folder. (A fix is planned.)
- **A deleted private note's name.** A link's words can name a private note. Ask and notifications hide them while that note exists, from the moment Pompom has read it (usually within a second), but once you delete it, Pompom takes the link for one to a note not written yet and its words stay, so the deleted note's name can go to the model or show in a notification. Change the link too if the name matters. (Hiding it while the note is in Pompom's trash is planned.)
- **A private note's name outside an ordinary link.** A private note's name may still go to Ask's model, or show in a notification, when you typed it in a public note inside HTML, code (a link between backticks is code) or a half-written link, as a bare address with no link around it, as an address of Pompom's or of another app, or in a table as a link whose bar has no backslash before it. Ordinary links to private notes are hidden.
- **Making a note private during a conversation with Ask.** If you make a note private in the middle of a conversation with Ask, an earlier answer in that conversation may already name it, and your next question there sends that answer to the model again. Press "New question" to start a fresh conversation without it. (Checking earlier answers again before they are sent is planned.)
- **Moving a passage between notes.** When you move a passage to another note, Pompom judges once whether its words are private. If what is private changes in that very moment, or Pompom stops in the middle of the move, it does not judge them again. (A fix is planned.)
- **Dragging words into another app.** Dragging selected words out of a note into another app can carry the words of a private note shown inside it. Copying them does not. (A fix is planned.)
- **Sounds and other files.** When no private note shows a sound or another file (not a picture or PDF) any more, because the note was deleted or its link was taken out, Pompom stops counting that file as private, without asking. A terminal you have not allowed to see private notes can then see its name, not what it holds. The same happens when such a terminal adds a task that shows the file by its exact name. The terminal, and agents you connect, can then see its name, folder and size, not what it holds. Put such a file in the Private folder to keep all of this private. (A fix for the second case is planned.)
- **A public note named like a private file.** When a note that is not private has exactly the same name as a private file, ending included (a note called `Plan.pdf` and a private `Plan.pdf`), an agent you have not allowed to see private notes can tell that the file exists. It never sees what is in it. Give the note another name to avoid this. (A fix is planned.)
- **A computer you share.** On a computer you share, a notes folder that was already there when you chose it, or that an earlier preview made, may be readable by the computer's other accounts. A folder Pompom makes on a Mac or on Linux opens only for you, unless it is made inside a shared folder that passes on its own access list, or on a disk that ignores who owns its files: keep it in your home folder. On Windows, a notes folder Pompom makes takes the access of the folder it is in: keep it inside your own user folder. (A check and a one-click fix are planned.)
- **An answer put into a note.** An answer put into one of your notes follows that note. If a note the answer came from becomes private later, make that note private too, or take the answer out.

## Ask and AI tools

- **An agent that uses your terminal.** An AI agent that you let use your terminal can change your notes with Pompom's commands, and History shows those changes as yours. The earlier version is kept. Agents you connect to Pompom can only read your notes or add new ones of their own.
- **PDFs and pictures.** In 0.1, Ask and connected agents do not read your PDFs or pictures, unless you let an agent into your private notes. Search on your own screen does. A command in the terminal can read one you have captured while it waits to be kept. Words you copied from a PDF into a note, or that Pompom copied when you kept it, belong to that note and follow its privacy. Other files, such as sound, are named to a connected agent only when a note that is not private shows them, or no note does.
- **Search inside tables.** An AI agent you connect to Pompom gets no search results from words inside tables. Nothing private is shown; results are only missing. Pompom's own search finds them. (A fix is planned.)

## Writing

- **Pausing while choosing a Chinese character.** If you stop for more than a second while choosing a Chinese character, the letters typed so far can be saved in the note's file until you choose. The next save puts it right, and no words are lost. (A fix is planned.)
- **Typing straight under a table.** A letter typed on the line straight under a table can join the table about a second later, as a new row. (A fix is planned.)
- **Typing at the end of a note.** In a note that ends with a drawn block, such as a table or a diagram, a key typed at the very end of the note can land on that block's own line. (A fix is planned.)
- **Backspace in a list.** In a list, pressing Backspace at the start of an item below an empty one can put its words into the empty item. Undo brings them back, one press at a time. (A fix is planned.)
- **A line that moves up.** A single "-" typed at the start of a line, below a list and an empty line, can move that line up slightly. (A fix is planned.)
- **A lost click in Safari.** In Safari, a click on a button of the bar over selected words may sometimes be lost. Click again. (A fix is planned.)
- **Typing with a picture selected.** With a picture selected, typing Chinese can leave stray English letters before the word. Click on a line of text first, then type. If stray letters appear, one Undo takes them out. (A fix is planned.)
- **Enter in the / menu.** In the / menu, an Enter pressed before the menu shows can start a new line instead of choosing the row. Press Backspace, wait for the menu, then press Enter. (A fix is planned.)

## Tasks and Today

- **A task with a plain date link.** A task dated with a plain date link, such as `[[2026-12-23]]`, gets no reminder and is not in Today until that day's note has been started, and not at all if another note of that name lies outside Daily. For a reminder that works in every case, write `(@2026-12-23 09:00)` at the task's end.
- **A reminder that falls due while a page opens.** If a reminder falls due in the moment a page is still opening, that page's bell may not show it until something in your notes changes or you reload the page. The reminder is not lost. In the same way, a note changed elsewhere in that moment may show its older words; Pompom does not save over the newer ones. (A fix is planned.)
- **The Echoes card.** The Echoes card on Today works out what is waiting when you open it, so it can take a moment on a large notes folder. (Preparing it ahead is planned.)
- **Codes in task lines.** A repeating task or a reminder carries a short code in its line, such as `r84md5 · 2026-12-17` or `(@2026-12-18 09:00)`. The note and To do hide it, but Backlinks, Unlinked mentions, search results, the command bar and folder pages can show it, and a screen reader can read it out. It is part of the task; leave it as it is. (A fix is planned.)

## Opening, moving and deleting notes

- **Back after a move.** After a note is moved from the top of your notes folder into another folder, Back says there is no note there, and offers to find it. (A fix is planned.)
- **A slow rename or move.** If a rename or move finishes late, after you have opened another note, Pompom can take you back to the first note. No words are lost. (A fix is planned.)
- **A move just after another app's edit.** If you move a note moments after another program has changed a note that links to it, that link can keep pointing to the old place. No words are lost. Choose the note again in the link to mend it. (A fix is planned.)
- **A note moved, then deleted elsewhere.** If a note is renamed or moved and then deleted elsewhere straight away, before Pompom has opened it at its new place, words not yet saved leave the screen. They are kept, not lost. (A fix is planned.)
- **A note with a diagram.** When a note opens with a diagram, the words below it can jump down once as the diagram is drawn. (A fix is planned.)
- **A note with many large pictures.** A note with many large pictures loads them all at full size when it opens, which uses a lot of memory. On a computer short of memory, such a note may be slow. (A fix is planned.)
- **A preview in a narrow window.** In a narrow window, where the side rail is folded, a preview of a note asked for with Shift-Enter does not appear. Open the side rail to see it. (A fix is planned.)

## Importing

- **Notion pages with pages inside.** A Notion page with sub-pages, files or pictures of its own comes in as a folder of its name, with the note inside it. (A tidier layout is planned.)
- **Very large zip files.** Importing a zip other than a Notion export has no limit yet on how large it may be once opened, so a huge or damaged export can fill the computer's memory or disk. Import only exports you made yourself. (A fix is planned.)

## Windows

- **Not signed yet.** On Windows, Pompom is not yet signed. Windows may warn before it runs, and where Smart App Control is On, Windows does not let it run. Please leave Smart App Control on and wait for a signed build.
- **A note slow to open.** On a busy Windows PC, a note can show "Opening…" or an empty page for 10 seconds or more before its words appear. The note is safe, and it fills in by itself. Wait for the words before you type: what you type before then may not be kept.
- **Search a moment behind.** On Windows, a saved change can now and then take up to two seconds to show in search and backlinks.
- **A short pause on opening a file.** On Windows, the first time Pompom reads a file you open from the computer, it can stop answering for about a second. (A fix is planned.)
- **A file swapped during a save.** On Windows, one of the checks that a file was not swapped while Pompom saves it can miss a swap in rare cases. The contents are checked as well. (A fix is planned.)

## Mac

- **A note deleted outside Pompom.** On a Mac, a note Pompom made or moved, and you have not changed in Pompom since, can stay listed until Pompom restarts when something outside Pompom deletes it for good, such as a sync app or a command in the terminal. (Moving it to the Bin in Finder is noticed.) Today can keep showing it too, and deleting today's note outside Pompom brings a blank one back. Delete notes in Pompom to avoid this. (A fix is planned.)
- **A picture of only your desktop.** On a Mac, a picture taken before you have allowed screen recording may show only your desktop. Allow Pompom in System Settings, Privacy & Security, Screen & System Audio Recording, then capture again.
- **A notice that names "node".** On macOS 15, a notice after your first allowed screen capture names "node" instead of Pompom. Node is the program Pompom runs on; press Allow to go on capturing.
- **Apple's command-line tools that do not match.** If the parts of Apple's command-line tools on a Mac do not match each other, Pompom's helper app is not built there. The key and buttons for capturing the screen, opening files from Finder, reminder notifications and reading the text in pictures are then missing, and `pompom doctor` says the app is not built. Updating or reinstalling those tools, then running `pompom doctor --fix` and restarting the Mac, should put it right (not yet tried).
- **Intel Macs.** Intel Macs are best effort: a release does not wait for checks on one, as it does for Apple silicon. On an Intel Mac, search by meaning and Related run on a slower built-in engine.

## Linux and Windows

- **Text inside pictures.** On Linux and Windows, the text inside pictures and scanned pages is not read yet, so search does not find it. On a Mac it is.
- **Capturing the screen.** Capturing the screen is on a Mac only for now. Clipping pages and adding files work everywhere.
- **Linux on a real desktop.** On Linux, Pompom has been tried on Ubuntu and Fedora machines without a desktop, not yet on a real desktop computer. Signing in to a desktop, the app menu entry, notifications, opening files from the file manager and your own browser are untried there. Fedora was tried on Arm only.
- **A locked keyring on Linux.** If your keyring (where the desktop keeps passwords) is locked and Pompom was set up without starting at login, `pompom open` waits instead of opening Pompom. Unlock the keyring (log in at the desktop, or open its Passwords and Keys app), then run `pompom open`. `pompom doctor` says what Pompom is waiting for.
- **No keyring on Linux.** Where no keyring runs (some lighter desktops, a server), Pompom cannot keep your Claude key, and stays on plain HTTP on this computer. `pompom doctor` says so.

## Installing and releases

- **Notes kept inside Pompom's own install folder.** Do not keep notes inside Pompom's own install folder: an update removes old versions with everything in them. On a Mac it is `~/Library/Application Support/Pompom`, on Linux `~/.local/share/pompom`, and on Windows `%LOCALAPPDATA%\Programs\Pompom`. Keep your notes folder anywhere else, such as your home folder. (A fix is planned.)
- **Where GitHub is blocked or very slow.** The installer gets Pompom from GitHub, so where GitHub cannot be reached, or only just, Pompom may not install. On a Mac or on Linux, someone who can reach it can send you the install script and the package from the release page: put both in one folder and run `sh install.sh --from .` there. Take them only from someone you trust as you would the program itself: the script checks the package against a sum written inside it, so a changed script could pass a changed package. (Taking the package from withpompom.com when GitHub does not answer is planned.)
- **A download that hangs.** The installer does not yet limit how large a download may be or how long it may take, so a broken download server can make an install hang until you stop it. (A fix is planned.)
- **How releases are approved.** Releases are approved for signing by GitHub's record of the build that made them; a stricter check tied to each file's own tests is planned.
