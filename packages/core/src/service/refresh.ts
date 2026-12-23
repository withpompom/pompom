// Bringing the login service's keeper up to date (docs/update-resilience-plan.md, 1.11). Only a
// server the login service started, once it has served for a while, so a version not yet proven
// never replaces it; the keeper's number means going back to an older version never takes it back.

import { platform } from "../platform/platform.ts";
import { diagnostic } from "../privacy/diagnostic.ts";

/** After `ms` of serving, the keeper written again if older. Returns how to call it off. */
export function keeperRefreshAfter(
  o: { vault: string },
  ms: number,
  log: (m: string) => void,
): () => void {
  const timer = setTimeout(() => {
    try {
      if (platform().service.refreshKeeper?.(o))
        log("Pompom's login service was brought up to date.");
    } catch (error) {
      // Tried again the next time a server has served this long.
      log(`Pompom's login service could not be brought up to date: ${diagnostic(error)}`);
    }
  }, ms);
  timer.unref();
  return () => clearTimeout(timer);
}
