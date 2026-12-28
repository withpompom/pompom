// "Give Pompom a safe address" (docs/windows-https-plan.md, section 4): on Windows, an install
// that updated itself in the background is still on plain HTTP, with no terminal to move from. A
// quiet card on Today (once, with Not now) and a line in Settings' Needs you open the window that
// moves it; Windows asks the user to confirm there. Nothing shows anywhere else, or once moved.

import { useCallback, useEffect, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import { askNeedsAgain } from "./needsStore.ts";

type Offer = "offer" | "finish" | "by hand";
interface Offered {
  offer?: Offer;
  today: boolean;
}
type Pressed =
  | { kind: "idle" }
  | { kind: "opening" }
  | { kind: "open" }
  | { kind: "refused"; why: string };

/**
 * What the button does, with the address Pompom gets: the port is this page's own, which the move
 * keeps (a second person on the computer has another than 4747; Claude's review, 19 December 2026).
 */
export const safeAddressSentence = (port: string) =>
  `A window opens to set it up, and Windows asks you to confirm. Pompom's address becomes https://pompom.localhost${port ? `:${port}` : ""}.`;
const BY_HAND = "Run pompom open in PowerShell to give Pompom a safe address.";
const label = (offer: Offer) =>
  offer === "finish" ? "Finish giving Pompom a safe address" : "Give Pompom a safe address";

/** What the server offers here; nothing on another system, by hand, or once moved. */
export function useSafeAddress(): [Offered | undefined, () => void] {
  const [offered, setOffered] = useState<Offered>();
  const ask = useCallback(() => {
    call<Offered>("https offer", {})
      .then(setOffered)
      .catch(() => setOffered({ today: false }));
  }, []);
  useEffect(ask, [ask]);
  return [offered, ask];
}

/** The button, and what it said once pressed. */
function useOpenWindow(): [Pressed, () => Promise<void>] {
  const [pressed, setPressed] = useState<Pressed>({ kind: "idle" });
  const open = async () => {
    setPressed({ kind: "opening" });
    try {
      const r = await call<{ opened: boolean; why?: string }>("https setup", {}).finally(
        askNeedsAgain,
      );
      setPressed(
        r.opened ? { kind: "open" } : { kind: "refused", why: r.why ?? "Try again in a moment." },
      );
    } catch (e) {
      setPressed({
        kind: "refused",
        why: e instanceof CommandFailed || e instanceof Error ? e.message : String(e),
      });
    }
  };
  return [pressed, open];
}

function Said({ pressed }: { pressed: Pressed }) {
  if (pressed.kind === "open")
    return (
      <p className="filing-lead" role="status">
        The window is open: choose Yes when Windows asks. Pompom opens again at its safe address.
      </p>
    );
  if (pressed.kind === "refused")
    return (
      <p className="edit-notice" role="status">
        {pressed.why}
      </p>
    );
  return null;
}

/** Today's quiet card, once, until Not now. */
export function SafeAddressCard() {
  const [offered] = useSafeAddress();
  const [away, setAway] = useState(false);
  const [pressed, open] = useOpenWindow();
  if (!offered?.offer || offered.offer === "by hand" || !offered.today || away) return null;
  const notNow = () => {
    setAway(true);
    void call("https setup", { notNow: true }).catch(() => {});
  };
  return (
    <section className="filing-card safe-address" aria-labelledby="safe-address-heading">
      <h2 id="safe-address-heading" className="rail-title">
        A safe address
      </h2>
      <p className="filing-lead">{safeAddressSentence(location.port)}</p>
      <div className="filing-actions">
        <button
          type="button"
          className="filing-button"
          disabled={pressed.kind === "opening" || pressed.kind === "open"}
          onClick={() => void open()}
        >
          {label(offered.offer)}
        </button>
        <button type="button" className="filing-secondary" onClick={notNow}>
          Not now
        </button>
      </div>
      <Said pressed={pressed} />
    </section>
  );
}

/** Settings' Needs you line: always there while Pompom is on plain HTTP here. */
export function SafeAddressNeed({ offered }: { offered: Offered | undefined }) {
  const [pressed, open] = useOpenWindow();
  if (!offered?.offer) return null;
  if (offered.offer === "by hand")
    return (
      <li>
        <span>Pompom's address is not safe yet. {BY_HAND}</span>
      </li>
    );
  return (
    <li className="safe-address-need">
      <span>Pompom's address is not safe yet. {safeAddressSentence(location.port)}</span>{" "}
      <button
        type="button"
        className="settings-needs-reveal"
        disabled={pressed.kind === "opening" || pressed.kind === "open"}
        onClick={() => void open()}
      >
        {label(offered.offer)}
      </button>
      <Said pressed={pressed} />
    </li>
  );
}
