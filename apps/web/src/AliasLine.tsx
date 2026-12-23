// A note's aliases under its title (8 October 2026): other names that link to it, added or
// removed in place, as the title is edited. Adding one another note already answers to is allowed,
// with a quiet warning naming that note. The editor's words are saved first, as every other writer
// on the note's page does, so an alias added just after typing never meets unsaved words on disk
// (the long random run, 5 December 2026: "Changed in two places").
import { useEffect, useRef, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import { noteHref } from "./route.ts";

export function AliasLine({
  path,
  aliases,
  flush,
}: {
  path: string;
  aliases: string[];
  /** Save the editor's words first; false when they could not be saved. */
  flush?: () => Promise<boolean>;
}) {
  const [list, setList] = useState(aliases);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [clash, setClash] = useState<{ alias: string; with: string } | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const field = useRef<HTMLInputElement>(null);

  // The note's own aliases, whenever it is read again.
  useEffect(() => setList(aliases), [aliases]);
  useEffect(() => {
    if (adding) field.current?.focus();
  }, [adding]);

  const change = async (input: { add: string } | { remove: string }) => {
    setProblem(undefined);
    setClash(undefined);
    try {
      if (flush && !(await flush())) {
        setProblem("Your latest edits could not be saved, so the alias was not changed.");
        return false;
      }
      const r = await call<{ aliases: string[]; clashes: string[] }>("note alias", {
        note: path,
        ...input,
      });
      setList(r.aliases);
      const other = r.clashes[0];
      if ("add" in input && other) setClash({ alias: input.add, with: other });
      return true;
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "That could not be changed just now.");
      return false;
    }
  };

  const add = async () => {
    const a = draft.trim();
    if (!a) return setAdding(false);
    if (await change({ add: a })) {
      setDraft("");
      setAdding(false);
    }
  };

  return (
    <div className="alias-line">
      <span className="alias-label">{list.length ? "Also called" : ""}</span>
      {list.map((a) => (
        <span key={a} className="alias">
          {a}
          <button
            type="button"
            className="alias-remove"
            aria-label={`Remove the alias ${a}`}
            title="Remove this alias"
            onClick={() => void change({ remove: a })}
          >
            ×
          </button>
        </span>
      ))}
      {adding ? (
        <input
          ref={field}
          className="alias-input"
          aria-label="New alias"
          placeholder="Another name"
          value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void add();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setDraft("");
              setAdding(false);
            }
          }}
          onBlur={() => void add()}
        />
      ) : (
        <button type="button" className="alias-add" onClick={() => setAdding(true)}>
          {list.length ? "+ Alias" : "+ Add an alias"}
        </button>
      )}
      {clash ? (
        <span className="alias-clash">
          “{clash.alias}” is already the name or an alias of{" "}
          <a href={noteHref(clash.with)}>{clash.with.replace(/\.md$/i, "")}</a>: links to it may
          reach either note.
        </span>
      ) : null}
      {problem ? <span className="edit-notice">{problem}</span> : null}
    </div>
  );
}
