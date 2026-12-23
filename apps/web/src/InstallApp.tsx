// Install Pompom as an app: Today's card, once, and Settings' row (installApp.ts says why and when).
import { useEffect, useState } from "react";
import { type Here, hereFromBrowser, namesFor } from "../../../packages/core/src/platform/names.ts";
import {
  cardTold,
  type InstallState,
  install,
  installState,
  onInstallChange,
  tellCard,
} from "./installApp.ts";
import { SettingRow, SettingSection } from "./SettingsRow.tsx";
import { usePiece } from "./usePiece.ts";

/** The state, drawn again whenever the browser's offer comes or goes. */
function useInstallState(): InstallState {
  const [state, setState] = useState<InstallState>(() => installState());
  useEffect(() => {
    const look = () => setState(installState());
    look();
    return onInstallChange(look);
  }, []);
  return state;
}

/** What it gives, in the words of this system. */
export const installSentence = (here: Here) =>
  `Pompom gets its own window, opened from ${namesFor(here).appsPlace} like your other apps. Markdown files opened with Pompom open there too.`;

/** After the browser installed it. */
const INSTALLED = "Pompom is installed. It opens in its own window from now on.";

/** Today's quiet card: once in this browser, until Install or Not now. */
export function InstallAppCard({ here = hereFromBrowser(navigator.platform) }: { here?: Here }) {
  const on = usePiece("dock-app");
  const state = useInstallState();
  const [away, setAway] = useState(cardTold);
  const [said, setSaid] = useState<string | undefined>();
  if (!on || away) return null;
  if (state !== "offer" && !said) return null;
  const press = async () => {
    const outcome = await install();
    if (outcome === "accepted") {
      tellCard();
      setSaid(INSTALLED);
    } else if (outcome === "dismissed") {
      // The browser's own confirm said no: the offer is gone until the page opens again, and
      // Settings keeps the button for later.
      tellCard();
      setAway(true);
    }
  };
  const notNow = () => {
    tellCard();
    setAway(true);
  };
  return (
    <section
      className={said ? "filing-card install-app" : "filing-card install-app is-offer"}
      aria-labelledby="install-app-heading"
    >
      <h2 id="install-app-heading" className="rail-title">
        Pompom as an app
      </h2>
      {said ? (
        <>
          <p className="filing-lead" role="status">
            {said}
          </p>
          <div className="filing-actions">
            <button type="button" className="filing-secondary" onClick={() => setAway(true)}>
              Done
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="filing-lead">{installSentence(here)}</p>
          <div className="filing-actions">
            <button type="button" className="filing-button" onClick={() => void press()}>
              Install Pompom as an app
            </button>
            <button type="button" className="filing-secondary" onClick={notNow}>
              Not now
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Settings' section: the button while the browser offers it, and what is true otherwise. */
export function AppWindowSection({ here }: { here: Here }) {
  const state = useInstallState();
  const [said, setSaid] = useState<string | undefined>();
  // A new offer from the browser makes what was said before out of date (Codex).
  useEffect(() => {
    if (state === "offer") setSaid(undefined);
  }, [state]);
  const where = namesFor(here).appsPlace;
  const press = async () => {
    const outcome = await install();
    if (outcome === "accepted") setSaid(INSTALLED);
    else if (outcome === "dismissed")
      setSaid("Not installed. Pompom will offer it again the next time you open it.");
  };
  const control =
    state === "offer" ? (
      <button type="button" className="settings-button primary" onClick={() => void press()}>
        Install Pompom as an app
      </button>
    ) : undefined;
  const stateLine =
    state === "app"
      ? "This is Pompom's own window."
      : state === "installed"
        ? "Installed."
        : undefined;
  return (
    <SettingSection id="app-window">
      <SettingRow id="install-app" state={stateLine} control={control}>
        {state === "none" ? (
          <p className="settings-help">
            {`For Pompom in its own window, use Chrome or Edge. If it is installed already, open Pompom from ${where}.`}
          </p>
        ) : null}
        {said ? (
          <p className="settings-state" role="status">
            {said}
          </p>
        ) : null}
      </SettingRow>
    </SettingSection>
  );
}
