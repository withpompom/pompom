// Any Markdown file (docs/markdown-reader-plan.md, Reading, Editing and Folders): the Note screen for
// a file opened from outside the vault, and an opened folder's own page. The same editor and the
// same one page as a note, with where the file is and that it is not in the vault at the top, Show
// in Finder and Bring into my vault beside it, and its Earlier saves where a note shows its history.
// Nothing of the vault's is offered for it: no backlinks, no related notes, no Ask.

import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CommandFailed, call, onChange } from "./api.ts";
import { countOpen } from "./atHand.ts";
import { Breakable } from "./breakable.tsx";
import { copyOf, noteBrought } from "./brought.ts";
import { Contents, type ContentsRow } from "./Contents.tsx";
import { useContentsSlot } from "./contentsSlot.ts";
import { showInLabel } from "./fileActions.ts";
import { inPrivate } from "./filesGroup.ts";
import { useLeft } from "./leftColumn.ts";
import { drafts } from "./live/drafts.ts";
import type { Heading } from "./live/LiveEditor.tsx";
import { type LiveControl, LiveEditor } from "./live/LiveEditor.tsx";
import { type OpenedPlace, openedKey, renderOpened } from "./live/opened.ts";
import { FolderRows, folderRows, pickable, typedFolder, useFolders } from "./Move.tsx";
import { Opening } from "./Opening.tsx";
import { choosePanel } from "./openPanel.ts";
import { Rail } from "./Rail.tsx";
import { noteHref, notePageHref, openedFolderHref, openedHref } from "./route.ts";
import { NAMES } from "./systemNames.ts";

/** No folder is "here" for a file from outside the vault. */
const NOT_HERE = "\u0000";
/** The last folder of a place as people see it, with a separator after it: "docs/". */
const lastStep = (where: string) => {
  const step = where.split(/[\\/]/).filter(Boolean).pop();
  return step && step !== "~" ? `${step}/` : "";
};
/** A grant as `opened list` gives it. */
export interface OpenedGrantRow {
  id: string;
  kind: "file" | "folder";
  name: string;
  /** Where it is, for people: "~/project/docs". */
  where: string;
  by: "cli" | "finder" | "panel";
  at: number;
  readOnly: boolean;
}

/** The grants, asked once per change: the Files panel and the page share the answer. */
let grantsAsked: { version: number; answer: Promise<OpenedGrantRow[]> } | undefined;
export function openedGrants(version: number): Promise<OpenedGrantRow[]> {
  if (!grantsAsked || grantsAsked.version !== version)
    grantsAsked = {
      version,
      answer: call<{ grants: OpenedGrantRow[] }>("opened list", {}).then(
        (r) => r.grants,
        () => [],
      ),
    };
  return grantsAsked.answer;
}

/** The file's name as its title: the name without `.md`, as a note's. */
const titleOf = (name: string) => name.replace(/\.(md|markdown|mdown|mkd)$/i, "");

export function OpenedPage({
  grant,
  file,
  folder,
  at,
  q,
  changes,
}: {
  grant: string;
  file: string;
  /** A folder below an opened folder: its own page. */
  folder?: string;
  at?: string;
  q?: string;
  changes: { version: number; opened?: number };
}) {
  const [grants, setGrants] = useState<OpenedGrantRow[]>();
  const seen = changes.version + (changes.opened ?? 0);
  // At hand counts a file outside the vault, by its grant, after 5 seconds in front.
  const known = !!grants?.some((g) => g.id === grant);
  useEffect(() => {
    if (!known) return;
    const c = countOpen("outside", grant, () => undefined);
    return c.stop;
  }, [grant, known]);
  useEffect(() => {
    let live = true;
    void openedGrants(seen).then((g) => live && setGrants(g));
    return () => {
      live = false;
    };
  }, [seen]);
  if (!grants) return <Opening className="status" />;
  const g = grants.find((x) => x.id === grant);
  if (!g)
    return (
      <div className="opened-gone">
        <h1 className="folder-title">Not open any more</h1>
        <p>
          Pompom can no longer open this file: it was closed. Open it again from {NAMES.fileManager}
          , or with <code>pompom open</code> in {NAMES.terminal}.
        </p>
        {drafts.typedIn(openedKey({ grant, file }), "").length > 0 && (
          <p>
            The last words you typed may not have been saved. They are kept in this browser, and are
            offered to you when you open the file again.
          </p>
        )}
      </div>
    );
  if (folder !== undefined || (g.kind === "folder" && file === ""))
    return (
      <OpenedFolder
        key={`${grant}/${folder ?? ""}`}
        g={g}
        folder={folder ?? ""}
        {...(q !== undefined ? { q } : {})}
      />
    );
  return (
    <OpenedFile
      key={`${grant}/${file}`}
      g={g}
      place={{ grant, file }}
      {...(at ? { at } : {})}
      changes={changes}
    />
  );
}

/** The top line's where: the folder for people, and that it is not in the vault. */
function Where({ where }: { where: string }) {
  return (
    <span className="opened-where">
      <span className="opened-path">{where}</span>
      <span className="opened-outside">{"\u00a0· Not in your vault"}</span>
    </span>
  );
}

/**
 * The top line as steps (outside files plan, Navigating): "robot-arm › docs › setup.md · Not in
 * your vault". Each folder opens its own page; the steps start at the opened folder, never above
 * it, so the line shows only what Pompom may open. A file opened alone shows its folder's name as
 * one quiet step that asks for that folder in the open panel, as Show pictures from this folder
 * does, since Pompom has no access to it yet. `here` is the name inside the grant of what the page
 * shows (a file, or a folder below the grant's own); the last step is it, not pressable.
 */
export function PlaceSteps({
  g,
  here,
}: {
  g: Pick<OpenedGrantRow, "id" | "kind" | "name" | "where">;
  here: string;
}) {
  const names = here ? here.split("/") : [];
  const last = names.pop() ?? g.name;
  // A file opened alone: its folder's name as the server reads it from the real path, by the
  // system's own separators (a Mac's name may hold a backslash; Windows' paths use it).
  const [folderName, setFolderName] = useState<string>();
  useEffect(() => {
    if (g.kind !== "file") return;
    let live = true;
    call<FolderListing>("opened files", { id: g.id }).then(
      (r) => live && setFolderName(r.folderName),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [g.id, g.kind]);
  const sep = (
    <span className="place-step-sep" aria-hidden="true">
      {"\u00a0›\u00a0"}
    </span>
  );
  // Each step and the separator after it stay together, so the line wraps between steps only.
  const steps: ReactNode[] =
    g.kind === "file"
      ? folderName === undefined
        ? []
        : [
            <span key="folder" className="place-step-at">
              <button
                type="button"
                className="place-step place-step-ask"
                title="Show this folder's files in Pompom"
                onClick={() => void choosePanel({ grant: g.id })}
              >
                {folderName}
              </button>
              {sep}
            </span>,
          ]
      : here === ""
        ? []
        : [g.name, ...names].map((name, i) => {
            const to = names.slice(0, i).join("/");
            return (
              <span key={`/${to}`} className="place-step-at">
                <a className="place-step" href={openedFolderHref(g.id, to)}>
                  {name}
                </a>
                {sep}
              </span>
            );
          });
  return (
    <nav className="opened-steps" aria-label="Where it is">
      {steps}
      <span className="place-step-at place-step-here" aria-current="page">
        {last}
      </span>
      <span className="place-step-at opened-outside">
        <span className="place-dot">· </span>Not in your vault
      </span>
    </nav>
  );
}

function OpenedFile({
  g,
  place,
  at,
  changes,
}: {
  g: OpenedGrantRow;
  place: OpenedPlace;
  at?: string;
  changes: { version: number; opened?: number };
}) {
  const [shown, setShown] = useState<{ where: string; readOnly?: string; title: string }>();
  const [problem, setProblem] = useState<string>();
  /** Moves on when the file may have changed on disk: put back, or Pompom's window focused again. */
  const [looked, setLooked] = useState(0);
  const control = useRef<LiveControl | undefined>(undefined);
  const closing = useRef<Promise<void>>(Promise.resolve());
  const [heads, setHeads] = useState<Heading[]>([]);
  const [current, setCurrent] = useState(-1);
  const [tick, setTick] = useState(0);
  const left = useLeft();
  const slot = useContentsSlot();

  useEffect(() => {
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const ask = () =>
      renderOpened(place, undefined, true).then(
        (r) => {
          if (!live) return;
          setProblem(undefined);
          setShown({
            where: r.where,
            title: titleOf(place.file ? place.file.slice(place.file.lastIndexOf("/") + 1) : g.name),
            ...(r.readOnly ? { readOnly: r.readOnly } : {}),
          });
        },
        (e: unknown) => {
          if (!live) return;
          setProblem((e as Error).message);
          // A cloud file still downloading: asked again in a moment.
          if (e instanceof CommandFailed && e.data?.downloading === "yes")
            again = setTimeout(ask, 2000);
        },
      );
    void ask();
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [place, g.name]);

  // Another app may have changed it while Pompom was in the background: looked at on coming back,
  // until the watcher tells at once.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") setLooked((n) => n + 1);
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);

  // The section being read, for Contents: the last heading at or above the top of the window.
  useEffect(() => {
    if (heads.length < 2) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      let at = 0;
      const top = control.current?.topLine() ?? 0;
      (control.current?.headings() ?? []).forEach((h, i) => {
        if (h.line <= top) at = i;
      });
      setCurrent(at);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [heads]);

  const rows = useMemo<ContentsRow[]>(
    () =>
      heads.map((h) => ({
        text: h.text,
        label: h.label,
        level: h.level,
        folded: h.folded,
        foldable: h.foldable,
      })),
    [heads],
  );
  // A change on disk (the watcher, or a look on coming back) is taken in as for a note.
  const editorChanges = useMemo(
    () => ({ version: changes.version + (changes.opened ?? 0) + looked }),
    [changes.version, changes.opened, looked],
  );

  if (problem && !shown)
    return (
      <div className="opened-gone">
        <h1 className="folder-title">
          <Breakable text={titleOf(g.name)} />
        </h1>
        <p>{problem}</p>
      </div>
    );
  if (!shown) return <Opening className="status" />;
  const outlineSlot = left.open && left.tab === "contents" ? slot : null;
  const key = openedKey(place);

  return (
    <div className="note-layout">
      {outlineSlot
        ? createPortal(
            rows.length ? (
              <Contents
                rows={rows}
                live
                opened
                control={control}
                current={current}
                tick={tick}
                href={(text) => openedHref(place.grant, place.file, text)}
                jump={(i) => {
                  const h = control.current?.headings()[i];
                  if (h) control.current?.goToLine(h.line, "start");
                }}
                jumpToLine={(_i, line) => control.current?.goToLine(line, "center")}
              />
            ) : (
              <p className="rail-empty contents-empty">This file has no sections</p>
            ),
            outlineSlot,
          )
        : null}
      <article className="note-card">
        <div className="note-topline">
          <PlaceSteps g={g} here={g.kind === "folder" ? place.file : ""} />
        </div>
        <div className="note-heading">
          <h1 className="note-title opened-title">
            <Breakable text={shown.title} />
          </h1>
        </div>
        <Bring
          place={place}
          name={shown.title}
          where={g.kind === "folder" ? `${g.name}/${place.file}` : `${lastStep(g.where)}${g.name}`}
          control={control}
          before={<RevealButton place={place} />}
        />
        {shown.readOnly ? (
          <p className="edit-notice opened-read-only">Read only. {shown.readOnly}</p>
        ) : null}
        <div className="live-kept">
          <LiveEditor
            key={`${key}:${shown.readOnly ? "read" : "write"}`}
            path={key}
            opened={place}
            readOnly={!!shown.readOnly}
            changes={editorChanges}
            {...(at ? { at } : {})}
            autoFocus
            fresh
            isPrivate
            onHeads={setHeads}
            onSaved={() => setTick((n) => n + 1)}
            control={control}
            closing={closing}
          />
        </div>
      </article>
      <Rail label="Earlier saves">
        <EarlierSaves
          place={place}
          version={tick}
          control={control}
          onPutBack={() => setLooked((n) => n + 1)}
        />
      </Rail>
    </div>
  );
}

/**
 * Show in Finder: the file itself, selected in its folder. A quiet button before Bring into my vault,
 * the two things to do with a file from outside the vault side by side (2 November 2026).
 */
function RevealButton({ place }: { place: OpenedPlace }) {
  const [problem, setProblem] = useState<string>();
  return (
    <>
      <button
        type="button"
        className="opened-action opened-reveal"
        title={showInLabel}
        onClick={() => {
          setProblem(undefined);
          call("opened reveal", { id: place.grant, file: place.file }).catch((e: Error) =>
            setProblem(e.message),
          );
        }}
      >
        {showInLabel}
      </button>
      {problem ? <span className="opened-problem">{problem}</span> : null}
    </>
  );
}

/**
 * Bring into my vault: a copy as a new note in a folder the user picks, private or not, saying which of
 * its links will lead nowhere from the copy. The file itself stays as it is.
 */
function Bring({
  place,
  name,
  where,
  control,
  before,
}: {
  place: OpenedPlace;
  name: string;
  /** The file's place as its top line says it, for the copy's own top line. */
  where: string;
  /** The file's editor: its words saved before they are copied, and the place read. */
  control: { current: LiveControl | undefined };
  /** What comes before it on its row (Show in Finder). */
  before?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("");
  const [privately, setPrivately] = useState(false);
  const [preview, setPreview] = useState<{ path: string; left: string[] }>();
  // Brought in already in this tab: Back from the copy finds this page saying where it is.
  const [done, setDone] = useState<string | undefined>(() => copyOf(openedKey(place)));
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  // The vault's folders under the field, narrowed as the user types, the keys moving among them and a new
  // folder offered from what is typed (3 November 2026: a better way to choose or make one).
  const [active, setActive] = useState(0);
  // The folder last taken from the list, until the user types or moves to another row: Enter then brings
  // the copy in, rather than taking whatever the rebuilt list puts first.
  const [chosen, setChosen] = useState<string>();
  const folders = useFolders(undefined, open);
  const rows = useMemo(() => folderRows(folders, folder, NOT_HERE), [folders, folder]);
  const picks = pickable(rows);
  const at = Math.max(0, Math.min(active, picks.length - 1));
  const choose = (path: string) => {
    setFolder(path);
    setActive(0);
    setChosen(path);
  };
  const move = (i: number) => {
    setActive(i);
    setChosen(undefined);
  };
  // A folder in Private is private whatever the box says, so the box shows it ticked and fixed;
  // the user's own tick puts any other folder inside Private.
  const inPrivateFolder = inPrivate(typedFolder(folder));
  const target = useCallback(() => {
    const f = typedFolder(folder);
    if (!privately || inPrivate(f)) return f;
    return f ? `Private/${f}` : "Private";
  }, [folder, privately]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(() => {
      call<{ path: string; left: string[] }>("opened bring", {
        id: place.grant,
        file: place.file,
        folder: target(),
        preview: true,
      }).then(
        (p) => live && setPreview(p),
        () => {},
      );
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, place, target]);
  if (done)
    return (
      <div className="opened-bring">
        {before ? <div className="opened-actions">{before}</div> : null}
        <p className="opened-brought" role="status">
          A copy is in your vault as <a href={noteHref(done)}>{done.replace(/\.md$/i, "")}</a>. This
          file stays where it is.
        </p>
      </div>
    );
  return (
    <div className="opened-bring">
      <div className="opened-actions">
        {before}
        <button
          type="button"
          className="opened-action opened-bring-open"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          Bring a copy into your vault
        </button>
      </div>
      {open ? (
        <form
          className="opened-bring-form"
          aria-label="Bring a copy into your vault"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setProblem(undefined);
            void (async () => {
              // The words typed here go in the copy: saved first, as any leaving saves them.
              const editor = control.current;
              // Where the reader is, and the page they are on, taken first, before anything
              // else can move: a slow save is time enough to go elsewhere (Stream E's review).
              const line = editor?.placeLine() ?? 1;
              const from = location.hash;
              if (editor && !(await editor.flush())) {
                setProblem("Not brought in: this file's last changes could not be saved.");
                setBusy(false);
                return;
              }
              try {
                const r = await call<{ path: string; shift: number }>("opened bring", {
                  id: place.grant,
                  file: place.file,
                  folder: target(),
                });
                // The copy opens at once, where the file was being read: its text is the file's,
                // line for line. Back comes here again. On the note's own page, a daily note's too,
                // so its top line says where it came from; never if the user has gone elsewhere meanwhile,
                // and then no later opening says it either.
                const stay = location.hash === from;
                noteBrought(openedKey(place), r.path, stay ? where : undefined);
                setDone(r.path);
                if (stay)
                  location.hash = notePageHref(
                    r.path,
                    line > 1 ? `L${line + (r.shift ?? 0)}` : undefined,
                  );
              } catch (err) {
                setProblem((err as Error).message);
                setBusy(false);
              }
            })();
          }}
        >
          <p className="opened-bring-text">
            A copy of {name} becomes a note in your vault, with its history, search and links. This
            file stays as it is.
          </p>
          <div className="opened-bring-folder">
            <label className="opened-bring-row">
              <span>Folder</span>
              <input
                className="folder-input"
                placeholder="Pick one below, or type to find or make one"
                spellCheck={false}
                autoComplete="off"
                role="combobox"
                aria-expanded={true}
                aria-autocomplete="list"
                value={folder}
                onChange={(e) => {
                  setFolder(e.target.value);
                  setActive(0);
                  setChosen(undefined);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    move(
                      Math.max(
                        0,
                        Math.min(picks.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)),
                      ),
                    );
                  } else if (e.key === "Enter") {
                    // Enter takes the highlighted folder; once it is the one in the box, Enter
                    // brings the copy in.
                    const r = picks[at];
                    const typed = typedFolder(folder);
                    if (r && chosen !== typed && r.path !== typed) {
                      e.preventDefault();
                      choose(r.path);
                    }
                  }
                }}
              />
            </label>
            <FolderRows rows={rows} active={at} onHover={move} onPick={choose} />
          </div>
          <label className="opened-bring-check">
            <input
              type="checkbox"
              checked={privately || inPrivateFolder}
              disabled={inPrivateFolder}
              onChange={(e) => setPrivately(e.target.checked)}
            />
            Private: it stays on Pompom's own screens
          </label>
          {preview ? (
            <p className="opened-bring-text">
              It will be{" "}
              <span className="opened-bring-path">
                {preview.path
                  .replace(/\.md$/i, "")
                  .split("/")
                  .map((part, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: one path's parts, in order
                    <Fragment key={i}>
                      {i > 0 ? (
                        <>
                          /<wbr />
                        </>
                      ) : null}
                      <Breakable text={part} />
                    </Fragment>
                  ))}
              </span>
              .
              {preview.left.length
                ? ` ${preview.left.length === 1 ? "One link leads" : `${preview.left.length} links lead`} to files beside it (${preview.left.slice(0, 3).join(", ")}${preview.left.length > 3 ? "…" : ""}), which stay outside your vault, so from the copy ${preview.left.length === 1 ? "it leads" : "they lead"} nowhere.`
                : ""}
            </p>
          ) : null}
          {problem ? <p className="edit-notice">{problem}</p> : null}
          <div className="history-confirm">
            <button type="submit" disabled={busy}>
              Bring it in
            </button>
            <button type="button" className="text-button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

interface Version {
  version: string;
  at: number;
  size: number;
}

const when = (at: number) =>
  new Date(at).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * Earlier saves, where a note shows its history: every version a save replaced, kept for seven days
 * on this Mac only, each with Put back (itself a save, keeping the version it replaces).
 */
function EarlierSaves({
  place,
  version,
  control,
  onPutBack,
}: {
  place: OpenedPlace;
  version: number;
  control: { current: LiveControl | undefined };
  onPutBack: () => void;
}) {
  const [versions, setVersions] = useState<Version[]>();
  const [problem, setProblem] = useState<string>();
  const [asking, setAsking] = useState<string>();
  const [busy, setBusy] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again after each save
  useEffect(() => {
    let live = true;
    call<{ versions: Version[] }>("opened versions", { id: place.grant, file: place.file }).then(
      (r) => live && setVersions(r.versions),
      () => live && setVersions([]),
    );
    return () => {
      live = false;
    };
  }, [place, version, busy]);
  const putBack = async (v: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      const c = control.current;
      // What is typed is saved first, so the put-back is checked against it and keeps it.
      if (c && !(await c.flush())) throw new Error("Your latest changes are not saved yet");
      const hash = c?.savedHash();
      if (!hash) throw new Error("The file is not open yet");
      await call("opened restore", { id: place.grant, file: place.file, version: v, hash });
      setAsking(undefined);
      onPutBack();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="history">
      <h2 className="rail-title">Earlier saves</h2>
      {versions === undefined ? <p className="rail-empty">Looking…</p> : null}
      {versions?.length === 0 ? (
        <p className="rail-empty">
          Each time Pompom saves this file, the version it replaces is kept here for seven days, on
          this computer only.
        </p>
      ) : null}
      {problem ? <p className="edit-notice">{problem}</p> : null}
      <ol className="history-list">
        {versions?.slice(0, 30).map((v) => (
          <li key={v.version} className="history-item">
            <button
              type="button"
              className="checkpoint-row"
              aria-expanded={asking === v.version}
              onClick={() => setAsking((a) => (a === v.version ? undefined : v.version))}
            >
              <span className="history-when">{when(v.at)}</span>
              <span className="history-what">
                {v.size < 1024 ? `${v.size} bytes` : `${Math.round(v.size / 1024)} KB`}
              </span>
            </button>
            {asking === v.version ? (
              <div className="history-confirm">
                <span>Put this version back? What is there now is kept here too.</span>
                <button type="button" disabled={busy} onClick={() => void putBack(v.version)}>
                  Put back
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** What `opened files` answers: the folder's Markdown below it, and the folders right below. */
interface FolderListing {
  files: string[];
  capped: boolean;
  folder: string;
  /** The folders right below it holding Markdown, with how many files each holds. */
  folders: { name: string; count: number }[];
  /** A file opened alone: its folder's name. */
  folderName?: string;
}

/**
 * The folders below a folder its page shows at once, a page of them at a time with Previous and
 * Next: never thousands of rows in the page (Codex recheck).
 */
const FOLDERS_SHOWN = 100;

/** The files an opened folder's page lists at most; search and Files reach the rest. */
const SHOWN = 400;

/**
 * An opened folder's page: its Markdown files to open, and a search of the folder alone (never the
 * vault), with `#tag` from a tag in one of its files.
 */
function OpenedFolder({ g, folder, q }: { g: OpenedGrantRow; folder: string; q?: string }) {
  const [files, setFiles] = useState<FolderListing>();
  const [query, setQuery] = useState(q ?? "");
  const [hits, setHits] = useState<{ file: string; title: string; excerpt: string }[]>();
  const [problem, setProblem] = useState<string>();
  /** The folder cannot be listed: nothing of it shows, its search included. */
  const [shut, setShut] = useState(false);
  const [folderPage, setFolderPage] = useState(0);
  /** Goes up when something changed in the folder: the list and the search ask again. */
  const [changes, setChanges] = useState(0);
  useEffect(
    () =>
      onChange((c) => {
        if (c.type === "opened" && c.grant === g.id) setChanges((n) => n + 1);
      }),
    [g.id],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change in the folder asks again.
  useEffect(() => {
    let live = true;
    call<FolderListing>("opened files", { id: g.id, ...(folder ? { folder } : {}) }).then(
      (r) => {
        if (!live) return;
        setFiles(r);
        // A folder that could not be listed a moment ago and can now.
        setShut((was) => {
          if (was) setProblem(undefined);
          return false;
        });
      },
      (e: Error) => {
        if (!live) return;
        setProblem(e.message);
        setShut(true);
      },
    );
    return () => {
      live = false;
    };
  }, [g.id, folder, changes]);
  useEffect(() => setQuery(q ?? ""), [q]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change in the folder searches again.
  useEffect(() => {
    const words = query.trim();
    if (!words || shut) return setHits(undefined);
    let live = true;
    const t = setTimeout(() => {
      call<{ hits: { file: string; title: string; excerpt: string }[] }>("opened search", {
        id: g.id,
        query: words,
        // Searched in core within this folder, before the limit (Codex, outside files step 0).
        ...(folder ? { folder } : {}),
      }).then(
        (r) => live && setHits(r.hits),
        (e: Error) => live && setProblem(e.message),
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, g.id, folder, shut, changes]);
  const { md, own, start } = useMemo(() => {
    const md = files?.files.filter((f) => /\.(md|markdown|mdown|mkd)$/i.test(f)) ?? [];
    // This folder's own files, after the folders below it (outside files plan, Navigating).
    const start = files?.folder ? `${files.folder}/` : "";
    return { md, own: md.filter((f) => !f.slice(start.length).includes("/")), start };
  }, [files]);
  // The folders below it first, each opening its own page (outside files plan, Navigating), in
  // the vault folder page's look; made once per listing and page, so typing in the search box
  // never draws them again.
  const folderList = useMemo(() => {
    const subs = files?.folders ?? [];
    if (subs.length === 0) return null;
    const pages = Math.ceil(subs.length / FOLDERS_SHOWN);
    const at = Math.min(folderPage, pages - 1);
    const from = at * FOLDERS_SHOWN;
    const shown = subs.slice(from, from + FOLDERS_SHOWN);
    return (
      <nav className="folder-subs opened-subfolders" aria-label="Folders in it">
        {shown.map(({ name, count }) => (
          <a key={name} className="folder-sub" href={openedFolderHref(g.id, `${start}${name}`)}>
            <span className="files-folder" aria-hidden="true" />
            <span className="folder-sub-name">{name}</span>
            <span className="folder-sub-count">
              {count.toLocaleString("en-GB")} file{count === 1 ? "" : "s"}
            </span>
          </a>
        ))}
        {pages > 1 ? (
          <div className="folder-subs-pages">
            <button
              type="button"
              className="folder-subs-more"
              disabled={at === 0}
              onClick={() => setFolderPage(at - 1)}
            >
              Previous
            </button>
            <span className="folder-subs-range">
              Folders {(from + 1).toLocaleString("en-GB")} to{" "}
              {(from + shown.length).toLocaleString("en-GB")} of{" "}
              {subs.length.toLocaleString("en-GB")}
            </span>
            <button
              type="button"
              className="folder-subs-more"
              disabled={at === pages - 1}
              onClick={() => setFolderPage(at + 1)}
            >
              Next
            </button>
          </div>
        ) : null}
      </nav>
    );
  }, [files, folderPage, g.id, start]);
  if (shut)
    return (
      <article className="folder-card">
        <h1 className="folder-title">
          <Breakable text={folder ? folder.slice(folder.lastIndexOf("/") + 1) : g.name} />
        </h1>
        <p className="edit-notice">{problem}</p>
      </article>
    );
  return (
    <article className="folder-card">
      <div className="opened-label">
        {folder ? (
          <PlaceSteps g={g} here={folder} />
        ) : (
          <Where where={g.where.slice(0, Math.max(g.where.lastIndexOf("/"), 0)) || g.where} />
        )}
      </div>
      <h1 className="folder-title">
        <Breakable text={folder ? folder.slice(folder.lastIndexOf("/") + 1) : g.name} />
      </h1>
      <p className="folder-facts">
        {files
          ? `${md.length.toLocaleString("en-GB")} Markdown file${md.length === 1 ? "" : "s"}${files.capped ? ", the first 20,000 listed" : ""}`
          : "Looking…"}
      </p>
      <input
        className="opened-search"
        type="search"
        aria-label="Search this folder"
        placeholder="Search this folder"
        spellCheck={false}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {problem ? <p className="edit-notice">{problem}</p> : null}
      {hits ? (
        hits.length === 0 ? (
          <p className="rail-empty">Nothing in this folder matches.</p>
        ) : (
          <div className="opened-hits">
            {hits.map((h) => (
              <a key={h.file} className="backlink" href={openedHref(g.id, h.file)}>
                <span className="backlink-title">
                  <Breakable text={h.title} />
                </span>
                {h.file.includes("/") ? (
                  <span className="backlink-where">{h.file.slice(0, h.file.lastIndexOf("/"))}</span>
                ) : null}
                <span className="backlink-text">{h.excerpt}</span>
              </a>
            ))}
          </div>
        )
      ) : (
        <>
          {folderList}
          <nav className="opened-files" aria-label="Files in it">
            {own.slice(0, SHOWN).map((f) => (
              <a key={f} className="folder-note opened-file" href={openedHref(g.id, f)}>
                <span className="folder-note-title">{f.slice(f.lastIndexOf("/") + 1)}</span>
              </a>
            ))}
            {own.length > SHOWN ? (
              <p className="rail-empty">
                And {(own.length - SHOWN).toLocaleString("en-GB")} more: search this folder to find
                them.
              </p>
            ) : null}
          </nav>
        </>
      )}
    </article>
  );
}
