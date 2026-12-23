// A notebook chosen in the system's dialog, for the browser (docs/migrate-plan.md, section 5b): the
// browser never gives a path, only the token the server issued when its dialog returned. A token is
// bound to this vault and this server's run, lasts ten minutes, and is used up by moving in.
import { randomBytes } from "node:crypto";
import type { SourceKind } from "./plan.ts";

interface Picked {
  path: string;
  from: SourceKind;
  vault: string;
  until: number;
}

const picks = new Map<string, Picked>();
const LIFE_MS = 10 * 60 * 1000;

export function issuePick(p: Omit<Picked, "until">, now = Date.now()): string {
  for (const [k, v] of picks) if (v.until < now) picks.delete(k);
  const token = randomBytes(18).toString("base64url");
  picks.set(token, { ...p, until: now + LIFE_MS });
  return token;
}

/** The path a token stands for, if it is current and for this vault and source kind. */
export function pickedPath(
  token: string,
  o: { vault: string; from: SourceKind },
  now = Date.now(),
): string | null {
  const p = picks.get(token);
  if (!p || p.until < now || p.vault !== o.vault || p.from !== o.from) return null;
  return p.path;
}

/** Used up: moving in has happened with it. */
export function usePick(token: string): void {
  picks.delete(token);
}
