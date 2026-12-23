// Pompom's own word for a fault of this computer that carries no system code, so a start that stops
// for it is not counted against a version on trial (docs/update-resilience-plan.md, 2.1). Its own
// small module, so the vault writer can mark its errors without loading the updater.

export const NOT_THE_VERSION = Symbol.for("pompom.notTheVersion");

/** An error marked as a fault of this computer, not of the version (trial.ts, notTheVersions). */
export function notTheVersion<E extends Error>(error: E): E {
  Object.defineProperty(error, NOT_THE_VERSION, { value: true });
  return error;
}
