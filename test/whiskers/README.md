# Whiskers

A hamster finds its way by its whiskers. These checks open Pompom in a browser and feel for what a person would bump into: a jump while typing, a button that does nothing, words that do not fit. Many began as a bug someone found by hand.

## Run them

```sh
pnpm whiskers           # the checks for what your branch changed, 20 minutes at most
pnpm whiskers rail      # one folder
pnpm whiskers --full    # everything
```

Each run builds the web app first, and ends by saying where its report is.

## Add one

1. Put the test in the folder it fits, such as `blocks/` for pictures and tables, `rail/` for the side of a note, or `screens/` for a whole screen. Helpers are in `shared/`.
2. List it in [`checks.ts`](checks.ts), with the parts of the code that should call it.
3. Run `pnpm whiskers checks`, which fails if a check is missing from the list.

Most folders have a README saying what each check holds.
