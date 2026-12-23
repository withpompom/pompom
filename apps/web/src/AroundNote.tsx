// Around this note, in the Note's side rail (docs/graph-plan.md section 1, mockup 2): the note in the
// middle and its neighbours around it, each in the direction it lies on the kept map at a fixed
// distance, so the picture agrees with the Graph screen and costs no layout. Asked for after the
// note is up, never delaying it.
import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { dayName, graphHref, noteHref } from "./route.ts";

interface Around {
  note: { path: string; title: string; x: number | null; y: number | null };
  notes: {
    path: string;
    title: string;
    depth: number;
    backlinks: number;
    x: number | null;
    y: number | null;
    private: boolean;
  }[];
  links: [string, string][];
  more: number;
}

const W = 300;
const H = 230;
const RING = [0, 74, 104];
/** Names drawn beside their dots; the rest are dots with their names on hover. */
const NAMED = 6;

export function AroundNote({
  path,
  version,
  held,
  moving,
}: {
  path: string;
  version: number;
  /** The note is leaving this path (a move or rename under way): not asked about until it arrives. */
  held: boolean;
  moving: () => boolean;
}) {
  const [around, setAround] = useState<Around | undefined>();
  const [two, setTwo] = useState(false);
  const [missing, setMissing] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again when the vault changes
  useEffect(() => {
    if (held) return;
    let live = true;
    // After the note is drawn: a frame later, and never in its way.
    const t = setTimeout(() => {
      if (!live || moving()) return;
      call<Around>("graph around", { note: path, depth: two ? 2 : 1 }).then(
        (r) => {
          if (!live) return;
          // A daily note is named by its day, "Mon 19 Oct", as its links read.
          const named = <T extends { path: string; title: string }>(n: T): T => ({
            ...n,
            title: dayName(n.path) ?? n.title,
          });
          setAround({ ...r, note: named(r.note), notes: r.notes.map(named) });
          setMissing(false);
        },
        () => live && setMissing(true),
      );
    }, 50);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [path, two, version, held, moving]);

  if (missing) return null;
  const cx = W / 2;
  const cy = H / 2;
  const place = new Map<string, { x: number; y: number }>();
  place.set(path, { x: cx, y: cy });
  if (around) {
    const c = around.note;
    // Each ring in the order its notes lie around the note on the kept map, spread evenly, so the
    // picture keeps the map's directions without notes piling up on one side.
    for (const depth of [1, 2]) {
      const ring = around.notes
        .filter((n) => n.depth === depth)
        .map((n, i) => ({
          n,
          angle:
            c.x !== null &&
            c.y !== null &&
            n.x !== null &&
            n.y !== null &&
            (n.x !== c.x || n.y !== c.y)
              ? Math.atan2(n.y - c.y, n.x - c.x)
              : i,
        }))
        .sort((a, b) => a.angle - b.angle);
      const step = (Math.PI * 2) / Math.max(1, ring.length);
      const start = ring[0]?.angle ?? 0;
      ring.forEach(({ n }, i) => {
        const angle = start + i * step + (depth === 2 ? step / 2 : 0);
        const r = RING[depth] ?? 104;
        place.set(n.path, { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r * 0.78 });
      });
    }
  }
  // Names beside a few dots, spread around the ring so they never pile up; the rest on hover.
  const ring1 = [...(around?.notes ?? [])]
    .filter((n) => n.depth === 1)
    .sort((a, b) => {
      const p = place.get(a.path);
      const q = place.get(b.path);
      return (
        Math.atan2(cy - (p?.y ?? cy), (p?.x ?? cx) - cx) -
        Math.atan2(cy - (q?.y ?? cy), (q?.x ?? cx) - cx)
      );
    });
  const every = Math.max(1, Math.ceil(ring1.length / NAMED));
  const named = new Set(ring1.filter((_, i) => i % every === 0).map((n) => n.path));
  return (
    <section className="around">
      <div className="around-head">
        <h2 className="rail-title">Around this note</h2>
        <a className="around-open" href={graphHref(path)}>
          Open in Graph
        </a>
      </div>
      {around && around.notes.length === 0 ? (
        <p className="rail-empty">No links in or out yet. Link a note with [[ and it shows here.</p>
      ) : (
        <div className="around-card">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={
              around
                ? `${around.note.title} and ${around.notes.length} notes around it${around.more ? `, and ${around.more} more` : ""}`
                : "Around this note"
            }
          >
            {around?.links.map(([a, b]) => {
              const p = place.get(a);
              const q = place.get(b);
              return p && q ? (
                <line
                  key={`${a}\0${b}`}
                  x1={p.x}
                  y1={p.y}
                  x2={q.x}
                  y2={q.y}
                  className={a === path || b === path ? "around-link" : "around-link far"}
                />
              ) : null;
            })}
            {around?.notes.map((n) => {
              const p = place.get(n.path);
              if (!p) return null;
              const right = p.x >= cx;
              return (
                <a key={n.path} href={noteHref(n.path)} className="around-node">
                  <title>{n.title}</title>
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={n.depth === 1 ? 5 : 3.5}
                    className={n.private ? "around-dot private" : "around-dot"}
                  />
                  {named.has(n.path) ? (
                    <text
                      x={p.x + (right ? 8 : -8)}
                      y={p.y + 4}
                      textAnchor={right ? "start" : "end"}
                      className="around-name"
                    >
                      {n.title.length > 15 ? `${n.title.slice(0, 14)}…` : n.title}
                    </text>
                  ) : null}
                </a>
              );
            })}
            <circle cx={cx} cy={cy} r={8} className="around-me" />
            <text x={cx} y={cy + 22} textAnchor="middle" className="around-name me">
              {around
                ? around.note.title.length > 26
                  ? `${around.note.title.slice(0, 25)}…`
                  : around.note.title
                : ""}
            </text>
          </svg>
          <div className="around-foot">
            <label className="around-two">
              <input
                type="checkbox"
                checked={two}
                onChange={(e) => setTwo(e.currentTarget.checked)}
              />
              Two links out
            </label>
            {around?.more ? <span className="rail-empty">and {around.more} more</span> : null}
          </div>
        </div>
      )}
    </section>
  );
}
