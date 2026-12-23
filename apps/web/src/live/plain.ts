// A heading as a reader sees it, for the contents: the words, without the markdown around them.

export function plainHeading(text: string): string {
  return (
    text
      // A block id at the end, and footnote references.
      .replace(/\s\^[\w-]+\s*$/, "")
      .replace(/\[\^[^\]]+\]/g, "")
      // [[note|shown]] shows "shown"; [[note#heading]] shows "note > heading"; [[note]] shows "note".
      .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
      .replace(/!?\[\[([^\]]*)\]\]/g, (_, t: string) =>
        t.replace(/#\^?/, " > ").replace(/^ > /, ""),
      )
      // [text](url) shows "text"; an image shows its description.
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      // Inline code keeps its words; the other marks go.
      .replace(/`([^`]*)`/g, "$1")
      .replace(/(\*\*|__)(.+?)\1/g, "$2")
      .replace(/(\*|_)(.+?)\1/g, "$2")
      .replace(/~~(.+?)~~/g, "$1")
      .replace(/==(.+?)==/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}
