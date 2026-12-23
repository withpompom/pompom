/**
 * How many times macOS will ask the user to confirm, said before Use Pompom or Put back (finding 9 of
 * part 4's session, private run notes): macOS confirms each kind of Markdown file whose
 * app changes from one app to another, once per kind, so three windows came one after another with
 * nothing said first. Counted from Settings' own status: each kind once, however many extensions
 * share it.
 */

export interface KindState {
  type: string;
  pompom: boolean;
  /** The app that opens it now, when not Pompom. */
  app?: string;
  /** The app Pompom replaced, which Put back gives it to. */
  before?: string;
}

export interface Asks {
  /** How many confirmations macOS will show. */
  times: number;
  /** The apps named in them, each once, in the order first met. */
  apps: string[];
}

function count(kinds: KindState[], app: (k: KindState) => string | undefined): Asks {
  const seen = new Map<string, string>();
  for (const k of kinds) {
    const a = app(k);
    if (a !== undefined && !seen.has(k.type)) seen.set(k.type, a);
  }
  return { times: seen.size, apps: [...new Set(seen.values())] };
}

/** Use Pompom: each kind another app opens now. */
export const asksToUse = (kinds: KindState[]): Asks =>
  count(kinds, (k) => (k.pompom ? undefined : k.app));

/** Put back: each kind Pompom opens that has an app to give back. */
export const asksToPutBack = (kinds: KindState[]): Asks =>
  count(kinds, (k) => (k.pompom ? k.before : undefined));

const NUMBER = ["", "once", "twice"];
const times = (n: number) => NUMBER[n] ?? `${n.toLocaleString("en-GB")} times`;
const either = (apps: string[]) =>
  apps.length <= 1 ? (apps[0] ?? "") : `${apps.slice(0, -1).join(", ")} or ${apps.at(-1)}`;

/**
 * The line under the row, or nothing when macOS will not ask. Each button's count is said in its
 * own sentence, so with both buttons showing it is clear which is which.
 */
export function asksLine(use: Asks | undefined, back: Asks | undefined): string | undefined {
  const lines: string[] = [];
  if (use && use.times > 0)
    lines.push(
      use.times === 1
        ? `With Use Pompom, macOS asks you once to confirm the change from ${either(use.apps)}.`
        : `With Use Pompom, macOS asks you to confirm ${times(use.times)}, once for each kind of Markdown file that opens in ${either(use.apps)}.`,
    );
  if (back && back.times > 0)
    lines.push(
      back.times === 1
        ? `To use ${either(back.apps)} again, macOS asks you once to confirm the change.`
        : `To use ${either(back.apps)} again, macOS asks you to confirm ${times(back.times)}, once for each kind of Markdown file.`,
    );
  return lines.length ? lines.join(" ") : undefined;
}
