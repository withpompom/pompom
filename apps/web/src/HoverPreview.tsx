import { type RefObject, useEffect, useRef, useState } from "react";
import { call, type Rendered } from "./api.ts";
import { RowIcon } from "./RowIcon.tsx";

const cache = new Map<string, Promise<Rendered>>();

/** Forget cached previews, when the vault changes. */
export function forgetPreviews() {
  cache.clear();
}
/** A note rendered for reading beside another, cached until the vault changes. */
export const loadPreview = (path: string) => {
  let p = cache.get(path);
  if (!p) {
    p = call<Rendered>("render", { note: path, target: "app" });
    p.catch(() => cache.delete(path));
    cache.set(path, p);
  }
  return p;
};

/** Hovering a link to another note shows the start of that note beside it. */
export function HoverPreview({
  container,
  version,
}: {
  container: RefObject<HTMLElement | null>;
  version: number;
}) {
  const [shown, setShown] = useState<{ note: Rendered; x: number; y: number } | undefined>();
  const timer = useRef<number | undefined>(undefined);

  // When the vault changes, an open preview and one on its way are dropped: it may be out of date.
  // biome-ignore lint/correctness/useExhaustiveDependencies: close on every vault change
  useEffect(() => {
    window.clearTimeout(timer.current);
    setShown(undefined);
  }, [version]);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const over = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest("a.internal") as HTMLAnchorElement | null;
      if (!a?.dataset.path) return;
      window.clearTimeout(timer.current);
      const rect = a.getBoundingClientRect();
      timer.current = window.setTimeout(() => {
        loadPreview(a.dataset.path as string).then(
          (note) =>
            setShown({ note, x: Math.min(rect.left, window.innerWidth - 440), y: rect.bottom + 8 }),
          () => {},
        );
      }, 350);
    };
    const out = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest("a.internal")) {
        window.clearTimeout(timer.current);
        setShown(undefined);
      }
    };
    el.addEventListener("mouseover", over);
    el.addEventListener("mouseout", out);
    return () => {
      el.removeEventListener("mouseover", over);
      el.removeEventListener("mouseout", out);
      window.clearTimeout(timer.current);
    };
  }, [container]);

  if (!shown) return null;
  return (
    <div className="preview" style={{ left: shown.x, top: shown.y }} role="tooltip">
      <div className="preview-title">
        <RowIcon icon={shown.note.meta?.icon} />
        {shown.note.title}
      </div>
      <div
        className="preview-body note-body"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised by the core renderer
        dangerouslySetInnerHTML={{ __html: shown.note.html }}
      />
    </div>
  );
}
