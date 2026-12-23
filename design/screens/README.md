# Pictures of every screen

`pnpm screens` takes a picture of every screen, and of every note in the rendering test set ([`fixtures/rendering-vault/`](../../fixtures/rendering-vault)), in light and dark, on a wide window and a phone's. Use it to see what a change did to how Pompom looks.

The pictures are made on your computer and never committed.

## Take them

```sh
pnpm screens                  # every picture, into design/screens/out/
pnpm screens maths chinese    # only those whose names start with these words
pnpm screens --axe            # every picture, with an accessibility check of each
```

It builds the web app and opens it on a temporary copy of the sample notes. It never reads your own notes, and nothing leaves your computer: Ask answers from a stand-in model.

A picture is named `<name>-<mode>-<theme>-<width>.png`, for example `today-screen-dark-1280.png`. The mode is:

- `screen`: a whole screen;
- `panel`: something that opens over the page, such as the command bar;
- `live`: a note being written in;
- `reading`: a note at rest.

## See what changed

```sh
pnpm screens:changes --since <commit>     # your newest pictures against those of another commit
pnpm screens:compare <before> <after>     # two folders of pictures
```

Run `pnpm screens` after committing, then `pnpm screens:changes`. If the other commit has no pictures yet, it takes them first, in a temporary copy of the repository.

Both write `compare.html`, which shows only the pictures that differ: before, after, and the changed parts in red. They report and never fail, so look at the pictures and judge for yourself.

## What to expect

- The clock, the notes and the layout are fixed, so two runs of the same code look almost the same. A few pictures still differ slightly each time.
- Fonts are drawn differently on macOS, Linux and Windows. Compare only pictures taken on the same computer.
- The accessibility check writes `design/screens/out/axe.json`. It lists each rule broken and how often, and holds no note text.
