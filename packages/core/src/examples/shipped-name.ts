// How an example note's file is named in Pompom's package, for the package's build
// (scripts/bundle/shared.ts) and the reader (bundle.ts) alike. The install scripts and the updater
// take any `.md` file outside `lib/node_modules/` for a note of the person's, so that no version's
// folder is removed with words in it. An example under its own name would make every version look as
// if it held notes: never tidied, set aside by each install, kept by an uninstall.

/** The name, or the path, an example has in the package: a `.md` file's with `.example` after it. */
export const shippedName = (path: string): string =>
  /\.md$/i.test(path) ? `${path}.example` : path;
