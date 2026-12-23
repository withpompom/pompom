// Clip this page, in the command bar (docs/preview-additions-plan.md, section 2; docs/capture-step3-plan.md,
// part D): an address typed or pasted there is offered as "Clip this page"; chosen, the bar says
// "Fetching and reading <site>…" with Stop while Pompom fetches and reads it, and then the capture
// card shows the page in the bar's place, with Keep (Keep private first for a page that looks
// private), Let go and the full address choice. A clip that arrives after Stop is let go, never
// left waiting unseen.
import { useEffect, useRef, useState } from "react";
import { CommandFailed, call } from "./api.ts";

/** Whether what was typed is one web address, offered as Clip this page: one the browser reads. */
export function isAddress(q: string): boolean {
  const t = q.trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return false;
  try {
    return new URL(t).hostname !== "";
  } catch {
    return false;
  }
}

/** The site's name, for the waiting line. */
function siteOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function ClipFetch({
  url,
  onCard,
  onDone,
}: {
  url: string;
  /** Fetched, read and checked: the capture's id, for its card. */
  onCard: (id: string) => void;
  /** Stopped, or failed and closed: back to the bar. */
  onDone: () => void;
}) {
  const [failed, setFailed] = useState<string | undefined>();
  const live = useRef(true);
  // The latest onCard, so the fetch is made once per address however often the bar draws.
  const cardTo = useRef(onCard);
  cardTo.current = onCard;
  useEffect(() => {
    live.current = true;
    void call<{ id: string }>("clip", { url }).then(
      (card) => {
        // Stopped while it was fetched: the clip is let go, never left waiting unseen.
        if (live.current) cardTo.current(card.id);
        else void call("capture let-go", { id: card.id }).catch(() => {});
      },
      (e) => {
        if (live.current)
          setFailed(e instanceof CommandFailed ? e.message : "This page could not be read.");
      },
    );
    return () => {
      live.current = false;
    };
  }, [url]);

  return failed ? (
    <div className="clip-fetch" role="alert">
      <p className="bar-section">Clip this page</p>
      <p className="clip-fetch-said">{failed}</p>
      <div className="bar-actions">
        <button type="button" onClick={onDone}>
          Back
        </button>
      </div>
    </div>
  ) : (
    <div className="clip-fetch" aria-busy="true">
      <p className="bar-section">Clip this page</p>
      <p className="clip-fetch-said">Fetching and reading {siteOf(url)}…</p>
      <div className="bar-actions">
        <button type="button" onClick={onDone}>
          Stop
        </button>
      </div>
    </div>
  );
}
