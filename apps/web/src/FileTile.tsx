// One file as a tile: a note's row of its files and a folder's grid of its own (docs/note-files-plan.md,
// sections 6 and 13) draw the same tile, sized by the `--tile` of the row or grid around it. A
// picture shows whole on the tile's soft ground, from the cache's 480-pixel copy of a large one; any
// other file shows its kind's drawing and its name. The ⋯ in its corner, a right-click and the keys
// the row or grid gives it open its menu.

import { type ReactNode, useEffect, useRef, useState } from "react";
import { fileHref } from "./api.ts";
import { FileDrawing } from "./icons.tsx";
import type { NoteFileKind } from "./noteFilesWords.ts";

export interface TileFile {
  path: string;
  name: string;
  kind: NoteFileKind;
  size: number;
}

/** A picture's tile: the cache's small copy of a large one, as the text asks for a wide one. */
async function tileSrc(f: TileFile): Promise<string> {
  const href = await fileHref(f.path);
  const asIs =
    /\.(gif|svg)$/i.test(f.path) || (f.size < 150_000 && !/\.(heic|heif)$/i.test(f.path));
  return asIs ? href : `${href}${href.includes("?") ? "&" : "?"}w=480`;
}

/**
 * At most four pictures are asked for at once (section 13.1): a copy is made the first time it is
 * asked for, and a fast scroll through thousands of tiles must not ask for all of them. A tile
 * scrolled away before its turn leaves the line and asks for nothing.
 */
const AT_ONCE = 4;
let busy = 0;
const line: (() => void)[] = [];
function takeTurn(go: () => void): { cancel(): void; done(): void } {
  let state: "waiting" | "going" | "over" = "waiting";
  const start = () => {
    if (state !== "waiting") return;
    state = "going";
    busy++;
    go();
  };
  if (busy < AT_ONCE) start();
  else line.push(start);
  const free = () => {
    busy--;
    while (busy < AT_ONCE && line.length) line.shift()?.();
  };
  return {
    cancel() {
      if (state === "waiting") {
        const i = line.indexOf(start);
        if (i >= 0) line.splice(i, 1);
      } else if (state === "going") free();
      state = "over";
    },
    done() {
      if (state === "going") free();
      state = "over";
    },
  };
}

/** Pictures being asked for now and waiting their turn, for the tests. */
export const tileTurns = () => ({ busy, waiting: line.length });

function TilePicture({ f }: { f: TileFile }) {
  const [src, setSrc] = useState<string | undefined>();
  const box = useRef<HTMLSpanElement>(null);
  const turn = useRef<{ cancel(): void; done(): void } | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: by the file and its size, not each answer's copy
  useEffect(() => {
    let live = true;
    setSrc(undefined);
    let seen: IntersectionObserver | undefined;
    const ask = () => {
      if (turn.current) return;
      const mine: { cancel(): void; done(): void } = takeTurn(() => {
        // Its turn has come: the picture is asked for, and leaving the window no longer stops it.
        seen?.disconnect();
        // This turn's own, never a later effect's for the same tile.
        void tileSrc(f).then(
          (s) => (live ? setSrc(s) : mine.done()),
          () => mine.done(),
        );
      });
      turn.current = mine;
    };
    // Asked for only once near the window: a row scrolled sideways or a grid scrolled past asks
    // for nothing it never shows, and a tile that leaves before its turn gives the turn up.
    const el = box.current;
    seen =
      el && "IntersectionObserver" in window
        ? new IntersectionObserver(
            (es) => {
              if (es.some((e) => e.isIntersecting)) ask();
              else if (turn.current) {
                // Scrolled away while waiting its turn: the turn goes to a tile in view.
                turn.current.cancel();
                turn.current = undefined;
              }
            },
            { rootMargin: "200px" },
          )
        : undefined;
    if (seen && el) seen.observe(el);
    else ask();
    return () => {
      live = false;
      seen?.disconnect();
      turn.current?.cancel();
      turn.current = undefined;
    };
  }, [f.path, f.size]);
  return src ? (
    <img
      src={src}
      alt=""
      decoding="async"
      draggable={false}
      onLoad={() => turn.current?.done()}
      onError={() => turn.current?.done()}
    />
  ) : (
    <span ref={box} className="note-files-wait" />
  );
}

export function FileTile({
  f,
  label,
  hint,
  tabIndex,
  mark,
  className,
  style,
  onOpen,
  onFocus,
  onMenu,
}: {
  f: TileFile;
  /** The accessible name: the file's name, kind and size, and anything else said of it. */
  label: string;
  /** The hover's lines. */
  hint: string;
  tabIndex: number;
  /** A small word on the tile, such as "linked". */
  mark?: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  onOpen: () => void;
  onFocus?: () => void;
  /** The menu, at a place on the page; `keys` when it came from the keys. */
  onMenu: (x: number, y: number) => void;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right-click is one way to the menu; the ⋯ and Shift-F10 are the others
    <div
      className={`note-files-tile${className ? ` ${className}` : ""}`}
      style={style}
      data-path={f.path}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      <button
        type="button"
        className="note-files-go"
        tabIndex={tabIndex}
        aria-label={label}
        title={hint}
        onFocus={onFocus}
        onClick={onOpen}
      >
        <span className="note-files-face" data-kind={f.kind}>
          {f.kind === "picture" ? (
            <TilePicture f={f} />
          ) : (
            <FileDrawing kind={f.kind} className="note-files-kind" />
          )}
        </span>
        {f.kind === "picture" ? null : <span className="note-files-name">{f.name}</span>}
        {mark}
      </button>
      <button
        type="button"
        className="note-files-more"
        tabIndex={-1}
        aria-label={`More for ${f.name}`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onMenu(r.left, r.bottom + 4);
        }}
      >
        ⋯
      </button>
    </div>
  );
}
