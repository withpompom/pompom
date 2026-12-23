// Importing your notes from another app or a document, on the settings page (docs/migrate-plan.md, section 1): a copy,
// the original left as it is. The notebook is chosen in this computer's own dialog, a report says
// what would be copied and changes nothing, the user chooses what is private and which other notes named by
// a day are daily notes, then one button copies it in. Every earlier import is listed with its Undo.
import { useCallback, useEffect, useRef, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import { noteHref } from "./route.ts";
import { ShowFive } from "./SettingsRow.tsx";

type From = "apple-notes" | "evernote" | "keep" | "notion" | "obsidian" | "markdown" | "document";

/** Each place notes come from: how to get them out, and what the dialog asks for. */
const SOURCES: {
  from: From;
  name: string;
  how: string;
  button: string;
  asks: string;
  /** For an export a browser may unzip by itself (Safari does): choosing its folder instead. */
  unzipped?: { button: string; asks: string };
}[] = [
  {
    from: "apple-notes",
    name: "Apple Notes",
    how: "In Notes on macOS Tahoe or later, export the notes you want as Markdown into one folder, then choose that folder. Locked notes stay in Notes.",
    button: "Choose an Apple Notes folder…",
    asks: "Choose the folder of exported notes in the window that opened.",
  },
  {
    from: "evernote",
    name: "Evernote",
    how: "In Evernote, export a notebook as an .enex file, then choose it.",
    button: "Choose an Evernote export…",
    asks: "Choose the .enex file in the window that opened.",
  },
  {
    from: "keep",
    name: "Google Keep",
    how: "At takeout.google.com, export Keep, then choose the .zip it gives you.",
    button: "Choose a Google Takeout .zip…",
    asks: "Choose the Takeout .zip in the window that opened.",
  },
  {
    from: "notion",
    name: "Notion",
    how: "In Notion, open Settings and export all workspace content as Markdown & CSV, then choose the .zip it gives you.",
    button: "Choose a Notion export…",
    asks: "Choose the export's .zip in the window that opened.",
    unzipped: {
      button: "Your browser unzipped it? Choose its folder",
      asks: "Choose the folder the export was unzipped into, in the window that opened.",
    },
  },
  {
    from: "obsidian",
    name: "Obsidian",
    how: "Choose the folder of your Obsidian vault.",
    button: "Choose an Obsidian vault…",
    asks: "Choose the vault's folder in the window that opened.",
  },
  {
    from: "markdown",
    name: "A folder of Markdown",
    how: "Notes from Bear, Logseq, Joplin, iA Writer or any app that saves Markdown files: choose their folder.",
    button: "Choose a folder…",
    asks: "Choose the folder in the window that opened.",
  },
  {
    from: "document",
    name: "A document",
    how: "A web page you saved, an EPUB book or a Word file becomes a note, with its pictures.",
    button: "Choose a document…",
    asks: "Choose the document in the window that opened.",
  },
];

interface NotCarriedRow {
  why: string;
  paths: string[];
  count: number;
}

/** The most notes named beside one reason; the rest are counted. */
const NAMED = 10;

/**
 * What an import leaves as it was, and in which notes: a note whose properties cannot be read may
 * not show all its words, so it is named here, before anything is copied (Desk, 13 December 2026).
 */
export function NotCarried({ rows }: { rows: NotCarriedRow[] }) {
  return rows.map((n) => {
    const named = n.paths.slice(0, NAMED);
    const more = n.count - named.length;
    return (
      <li key={n.why}>
        Not carried over: {n.why}
        {named.length ? `: ${named.join(", ")}` : ""}
        {named.length && more > 0 ? ` and ${more} more` : ""}.
      </li>
    );
  });
}

interface Report {
  from: From;
  source: string;
  notion?: { rowsOnly: number; pages: number; notice: string };
  counts: {
    notes: number;
    daily: number;
    files: number;
    folders: number;
    private: number;
    linksRewritten: number;
    tasksWithDates: number;
  };
  needs: {
    dayClashes: { day: string; kept: string }[];
    missingLinks: { note: string; link: string }[];
    existingLinks: { note: string; link: string }[];
    unclearLinks: { note: string; link: string; why: string }[];
    looksPrivate: { folders: string[]; tags: string[]; wordMatches: number };
    tooLarge: string[];
    otherDays: { note: string; day: string }[];
    screenshotMarked: string[];
  };
  notCarried: NotCarriedRow[];
  renamed: { from: string; to: string; why: string }[];
  inert: { from: string; to: string }[];
  bytes: number;
  token: string;
  space: { needed: number; free: number };
}

interface Done {
  id: string;
  files: number;
  summary: string;
  /** New topics the Graph found for what arrived. */
  topics?: number;
}

interface Run {
  id: string;
  label: string;
  at: number;
  files: number;
  undone: boolean;
  note?: string;
}

const NAME = Object.fromEntries(SOURCES.map((x) => [x.from, x.name])) as Record<From, string>;
const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const mb = (n: number) => `${Math.max(1, Math.round(n / 1024 / 1024)).toLocaleString("en-GB")} MB`;
const problemOf = (e: unknown) =>
  e instanceof CommandFailed ? e.message : "That did not work just now. Try again.";

/** Importing, inside its row on the settings page (Bringing notes in). */
export function MoveInSection() {
  const [from, setFrom] = useState<From | undefined>();
  const [pick, setPick] = useState<string | undefined>();
  const [name, setName] = useState("");
  const [report, setReport] = useState<Report | undefined>();
  const [folders, setFolders] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | undefined>();
  const [done, setDone] = useState<Done | undefined>();
  const [undone, setUndone] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [accepted, setAccepted] = useState(false);
  const [otherDays, setOtherDays] = useState(true);
  const [runs, setRuns] = useState<Run[]>([]);
  const asking = useRef<object | null>(null);
  const loadRuns = useCallback(async () => {
    try {
      const s = await call<{ runs: Run[] }>("import status", {});
      setRuns(s.runs);
    } catch {
      // The list is shown again next time the page opens.
    }
  }, []);
  useEffect(() => {
    void loadRuns();
    return () => {
      asking.current = null;
    };
  }, [loadRuns]);
  const [moving, setMoving] = useState<
    { done: number; total: number; phase: string } | undefined
  >();
  // Every report shown asks again for links to be read: an earlier yes never carries over (Codex).
  const showReport = (r: Report | undefined) => {
    setAccepted(false);
    setReport(r);
  };

  const choose = async (kind: From, folder = false) => {
    setProblem(undefined);
    setDone(undefined);
    setUndone(undefined);
    const source = SOURCES.find((x) => x.from === kind);
    setBusy(folder ? source?.unzipped?.asks : source?.asks);
    try {
      const chosen = await call<{ pick: string | null; name: string }>("import pick", {
        from: kind,
        ...(folder ? { folder: true } : {}),
      });
      if (!chosen.pick) return;
      setFrom(kind);
      setPick(chosen.pick);
      setName(chosen.name);
      setBusy(`Reading ${chosen.name}… Nothing is changed while it reads.`);
      const r = await call<Report>("import", { pick: chosen.pick, from: kind });
      showReport(r);
      setOtherDays(true);
      // "Decide for me": the folders and tags that look private are made private.
      setFolders(r.needs.looksPrivate.folders);
      setTags(r.needs.looksPrivate.tags);
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(undefined);
    }
  };

  // Each change of a choice reads the report again, so what is shown is exactly what is copied.
  const rechoose = async (nextFolders: string[], nextTags: string[], nextOther = otherDays) => {
    setFolders(nextFolders);
    setTags(nextTags);
    setOtherDays(nextOther);
    if (!from || !pick) return;
    setBusy("Reading again with your choices…");
    try {
      showReport(
        await call<Report>("import", {
          pick,
          from,
          privateFolders: nextFolders,
          privateTags: nextTags,
          otherDays: nextOther,
        }),
      );
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(undefined);
    }
  };

  const moveIn = async () => {
    if (!from || !pick || !report) return;
    setProblem(undefined);
    setBusy(`Copying ${count(report.counts.notes, "note")} in… You can keep writing meanwhile.`);
    // How far it has got, asked every second while it copies, and never after leaving the page.
    const run = {};
    asking.current = run;
    const ask = async () => {
      while (asking.current === run) {
        try {
          const s = await call<{ moving?: { done: number; total: number; phase: string } }>(
            "import status",
            {},
          );
          if (asking.current === run) setMoving(s.moving);
        } catch {
          // Asked again in a moment.
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    };
    void ask();
    try {
      // The token of the report on screen: if anything changed since, nothing moves and it says so.
      const d = await call<Done>("import apply", {
        pick,
        from,
        token: report.token,
        privateFolders: folders,
        privateTags: tags,
        otherDays,
        acceptLinks: accepted,
      });
      setDone(d);
      void loadRuns();
      showReport(undefined);
      setPick(undefined);
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      if (asking.current === run) asking.current = null;
      setMoving(undefined);
      setBusy(undefined);
    }
  };

  const undo = async (id: string) => {
    setBusy("Undoing the import…");
    setProblem(undefined);
    try {
      const r = await call<{ trashed: number; kept: string[] }>("import undo", { id });
      setUndone(
        `Moved ${count(r.trashed, "file")} to the trash, as one deletion you can put back. The original was never changed.${r.kept.length ? ` Kept ${count(r.kept.length, "note")} you changed since.` : ""}`,
      );
      setDone(undefined);
      void loadRuns();
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(undefined);
    }
  };

  const toggled = (list: string[], item: string) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
  const risky = report ? report.needs.existingLinks.length + report.needs.unclearLinks.length : 0;
  const clashes = report ? report.renamed.filter((n) => n.why === "clash").length : 0;
  const byLink = report ? report.renamed.filter((n) => n.why === "existing link").length : 0;
  const otherRenamed = report ? report.renamed.length - clashes - byLink : 0;

  const r = report;
  return (
    <div className="movein">
      <p className="settings-help">
        <strong>Nothing where they come from is changed</strong>: your notes there stay as they are,
        and you can keep using them. Nothing is imported until you say so.
      </p>
      {!r && !busy ? (
        <div className="movein-sources">
          {SOURCES.map((x) => (
            <div className="movein-source" key={x.from}>
              <div>
                <h3 className="movein-source-name">{x.name}</h3>
                <p className="settings-help">{x.how}</p>
                {x.unzipped ? (
                  <button
                    type="button"
                    className="settings-link-button movein-unzipped"
                    onClick={() => void choose(x.from, true)}
                  >
                    {x.unzipped.button}
                  </button>
                ) : null}
              </div>
              <button type="button" className="settings-button" onClick={() => void choose(x.from)}>
                {x.button}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {busy ? (
        <p className="settings-note" role="status">
          {moving
            ? moving.phase === "undoing"
              ? "The import stopped; putting what arrived in the trash…"
              : `Copying ${moving.done.toLocaleString("en-GB")} of ${count(moving.total, "file")}… You can keep writing meanwhile.`
            : busy}
        </p>
      ) : null}
      {busy && moving ? (
        <progress
          className="movein-progress"
          value={moving.done}
          max={moving.total}
          aria-label="Importing"
        />
      ) : null}
      {r && !busy ? (
        <div className="movein-report">
          <p className="settings-state">
            From {name}: {count(r.counts.notes, "note")}
            {r.counts.daily ? ` (${count(r.counts.daily, "daily note")})` : ""} and{" "}
            {count(r.counts.files, "other file")}, {mb(r.bytes)}.
          </p>
          {r.notion ? (
            <>
              <p className="settings-note">
                {count(r.notion.rowsOnly, "row")} will come in as table rows only.
                {r.notion.pages === 1
                  ? " 1 row with words of its own will keep its note."
                  : r.notion.pages
                    ? ` ${r.notion.pages} rows with words of their own will keep their notes.`
                    : ""}
              </p>
              <p className="settings-note">{r.notion.notice}</p>
            </>
          ) : null}
          {r.counts.linksRewritten ? (
            <p className="settings-note">
              {count(r.counts.linksRewritten, "link")} will be written again so{" "}
              {r.counts.linksRewritten === 1 ? "it reaches" : "they reach"} what{" "}
              {r.counts.linksRewritten === 1 ? "it" : "they"} reached in {NAME[r.from]}.
            </p>
          ) : null}
          {r.needs.looksPrivate.folders.length || r.needs.looksPrivate.tags.length ? (
            <fieldset className="movein-choices">
              <legend>These look private. Ticked ones go into Private:</legend>
              {r.needs.looksPrivate.folders.map((f) => (
                <label key={`f:${f}`} className="settings-switch">
                  <input
                    type="checkbox"
                    checked={folders.includes(f)}
                    onChange={() => void rechoose(toggled(folders, f), tags)}
                  />
                  The folder {f}
                </label>
              ))}
              {r.needs.looksPrivate.tags.map((t) => (
                <label key={`t:${t}`} className="settings-switch">
                  <input
                    type="checkbox"
                    checked={tags.includes(t)}
                    onChange={() => void rechoose(folders, toggled(tags, t))}
                  />
                  Notes tagged #{t}
                </label>
              ))}
            </fieldset>
          ) : null}
          {r.needs.otherDays.length ? (
            <fieldset className="movein-choices">
              <legend>
                {count(r.needs.otherDays.length, "note")}{" "}
                {r.needs.otherDays.length === 1 ? "is" : "are"} named by a day, but not in your
                daily notes' format (such as{" "}
                {r.needs.otherDays
                  .slice(0, 3)
                  .map((d) => d.note.replace(/\.md$/i, ""))
                  .join(", ")}
                ):
              </legend>
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={otherDays}
                  onChange={() => void rechoose(folders, tags, !otherDays)}
                />
                Make {r.needs.otherDays.length === 1 ? "it a daily note" : "them daily notes"} too
              </label>
            </fieldset>
          ) : null}
          {r.needs.looksPrivate.wordMatches ? (
            <p className="settings-note">
              {count(r.needs.looksPrivate.wordMatches, "other note")} only mention words such as
              health or diary; they stay as they are unless their folder or tag is ticked.
            </p>
          ) : null}
          <ul className="movein-facts">
            {r.needs.dayClashes.length ? (
              <li>
                {count(r.needs.dayClashes.length, "day")} already{" "}
                {r.needs.dayClashes.length === 1 ? "has" : "have"} a daily note here: both are kept,
                the arriving one numbered.
              </li>
            ) : null}
            {r.needs.missingLinks.length ? (
              <li>
                {count(r.needs.missingLinks.length, "link")}{" "}
                {r.needs.missingLinks.length === 1 ? "reaches" : "reach"} nothing in {NAME[r.from]}{" "}
                either; kept as written.
              </li>
            ) : null}
            {r.needs.screenshotMarked.length ? (
              <li>
                {count(r.needs.screenshotMarked.length, "note")}{" "}
                {r.needs.screenshotMarked.length === 1 ? "has" : "have"} a screenshot property, so
                Claude will not read {r.needs.screenshotMarked.length === 1 ? "it" : "them"} until
                you remove it
                {r.needs.screenshotMarked.length <= 3
                  ? `: ${r.needs.screenshotMarked.join(", ")}`
                  : ""}
                .
              </li>
            ) : null}
            {r.inert.length ? (
              <li>
                {count(r.inert.length, "file")} Pompom would read as instructions (such as
                AGENTS.md){" "}
                {r.inert.length === 1 ? "arrives as an ordinary note" : "arrive as ordinary notes"},
                named “(from {NAME[r.from]})”.
              </li>
            ) : null}
            {clashes ? (
              <li>
                {count(clashes, "note")} {clashes === 1 ? "has" : "have"} the same name as a note
                you already have in the same place: {clashes === 1 ? "it arrives" : "they arrive"}{" "}
                numbered (“… 2”), and {clashes === 1 ? "its" : "their"} links follow.
              </li>
            ) : null}
            {byLink ? (
              <li>
                {count(byLink, "note")} {byLink === 1 ? "has" : "have"} the same name as a note you
                already have elsewhere, which your links reach:{" "}
                {byLink === 1 ? "it arrives" : "they arrive"} named “… (from {NAME[r.from]})”, so
                your links stay as they are.
              </li>
            ) : null}
            {otherRenamed ? (
              <li>
                {count(otherRenamed, "other name")} {otherRenamed === 1 ? "changes" : "change"} on
                the way in; {otherRenamed === 1 ? "its" : "their"} links follow.
              </li>
            ) : null}
            <NotCarried rows={r.notCarried} />
          </ul>
          {risky ? (
            <div className="movein-links">
              <p className="edit-notice">
                {count(risky, "link")} would reach something else after importing:
              </p>
              <ul className="movein-facts">
                {[...r.needs.existingLinks, ...r.needs.unclearLinks].slice(0, 10).map((l) => (
                  <li key={`${l.note}:${l.link}`}>
                    In {l.note}: [[{l.link}]]
                  </li>
                ))}
              </ul>
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={accepted}
                  onChange={(e) => setAccepted(e.currentTarget.checked)}
                />
                I have read these, import anyway
              </label>
            </div>
          ) : null}
          {r.space.free && r.space.needed > r.space.free ? (
            <p className="edit-notice">
              Not enough space: it needs about {mb(r.space.needed)}, and {mb(r.space.free)} is free.
            </p>
          ) : null}
          <div className="settings-row">
            <button
              type="button"
              className="settings-button primary"
              onClick={() => void moveIn()}
              disabled={
                Boolean(r.space.free && r.space.needed > r.space.free) || (risky > 0 && !accepted)
              }
            >
              Copy in {count(r.counts.notes + r.counts.files, "file")}
            </button>
            <button
              type="button"
              className="settings-button"
              onClick={() => {
                showReport(undefined);
                setPick(undefined);
              }}
            >
              Not now
            </button>
          </div>
        </div>
      ) : null}
      {done && !busy ? (
        <div className="settings-row">
          <p className="settings-state">
            Imported {count(done.files, "file")}. The original is as it was.{" "}
            {done.topics ? `The Graph has ${count(done.topics, "new topic")} for them. ` : ""}
            <a href={noteHref(done.summary)}>What arrived, and from where</a>
          </p>
        </div>
      ) : null}
      {runs.some((run) => !run.undone) && !busy ? (
        <div className="movein-runs">
          <p className="settings-note">Your imports:</p>
          <ul className="movein-facts">
            <ShowFive
              // The newest first, so the five shown are the ones most likely undone.
              items={runs.filter((run) => !run.undone).sort((a, b) => b.at - a.at)}
              render={(run) => (
                <li key={run.id} className="settings-row">
                  <span>
                    {run.label}, {count(run.files, "file")}, imported{" "}
                    {new Date(run.at).toLocaleString("en-GB", {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                    {run.note ? (
                      <>
                        {" · "}
                        <a href={noteHref(run.note)}>{run.note.replace(/\.md$/i, "")}</a>
                      </>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="settings-button"
                    onClick={() => void undo(run.id)}
                  >
                    Undo this import
                  </button>
                </li>
              )}
            />
          </ul>
        </div>
      ) : null}
      {undone ? <p className="settings-note">{undone}</p> : null}
      {problem ? <p className="edit-notice">{problem}</p> : null}
    </div>
  );
}
