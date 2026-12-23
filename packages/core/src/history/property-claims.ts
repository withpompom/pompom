// Who changed a note's properties since a checkpoint, and what an Undo of the agents' changes
// would give back (docs/props-agent-line-plan.md, draft 5): single values are claimed by field,
// list values one by one, from every step, not only the net difference from the checkpoint. One
// function for the margin's line, its refusal and the put-back command, so they never disagree.

/** A property map as `propertiesOf` reads one; undefined when the front matter is not a map. */
export type PropertyMap = Record<string, unknown>;

/** One step of the note's story: its properties before and after, and who made it. */
export interface PropertyStep {
  before: PropertyMap;
  after: PropertyMap;
  /** "you", "another app" or an agent's name (Pompom's own jobs count as you). */
  by: "you" | "another app" | { agent: string };
  /** Which version the values before this step come from (a commit, a save), for the Private rule. */
  source: string;
}

/** A step that could not be read: what it changed is not known. */
export const GAP = "gap" as const;

/** Fields an agent stamps as bookkeeping: never a line of their own. */
const BOOKKEEPING = new Set(["created", "updated", "modified"]);

export interface ClaimedProperty {
  field: string;
  /** The agents whose changes Undo would take back, in the order they first changed it. */
  agents: string[];
  kind: "added" | "changed" | "removed";
  /** The value now, absent when removed. */
  now?: unknown;
  /** The value Undo gives back, absent when Undo takes the field out. */
  back?: unknown;
  /** A list: the values the agents added and took out that Undo would take back. */
  added?: unknown[];
  removed?: unknown[];
  /** The versions the values given back come from, for the Private rule. */
  sources: string[];
}

const key = (v: unknown) => JSON.stringify(v);
const same = (a: unknown, b: unknown) => key(a) === key(b);
const isList = (v: unknown): v is unknown[] => Array.isArray(v);

interface ScalarClaim {
  agents: string[];
  /** The value before the agents' run of changes; `had` false when the field was not there. */
  had: boolean;
  was: unknown;
  source: string;
}
interface ValueClaim {
  agent: string;
  op: "added" | "removed";
  /** Where a value taken out stood, to put it back there. */
  at: number;
  source: string;
}

/**
 * The agents' property changes still standing in `now`, from the steps since the checkpoint, oldest
 * first. A gap withdraws every claim made before it; a change by you or another app takes the
 * field (or the list value) back from the agents. A list value an agent took out and an agent put
 * back, or added and then took out, is as it was: that claim ends, with nothing to undo (12
 * December 2026).
 */
export function claimProperties(
  steps: (PropertyStep | typeof GAP)[],
  now: PropertyMap,
): ClaimedProperty[] {
  const scalars = new Map<string, ScalarClaim>();
  const lists = new Map<string, Map<string, ValueClaim>>();
  for (const step of steps) {
    if (step === GAP) {
      scalars.clear();
      lists.clear();
      continue;
    }
    const agent = typeof step.by === "object" ? step.by.agent : null;
    const fields = new Set([...Object.keys(step.before), ...Object.keys(step.after)]);
    for (const field of fields) {
      const had = Object.hasOwn(step.before, field);
      const has = Object.hasOwn(step.after, field);
      const b = step.before[field];
      const a = step.after[field];
      if (had === has && same(a, b)) continue;
      if (had && has && isList(b) && isList(a)) {
        // A list changed in place: each value added or taken out is claimed on its own.
        const claims = lists.get(field) ?? new Map<string, ValueClaim>();
        lists.set(field, claims);
        // A list an agent brought in whole: its values are that agent's, one by one from now on.
        const whole = scalars.get(field);
        if (whole && !whole.had)
          for (const v of b)
            claims.set(key(v), {
              agent: whole.agents[0] as string,
              op: "added",
              at: -1,
              source: whole.source,
            });
        scalars.delete(field);
        const before = new Set(b.map(key));
        const after = new Set(a.map(key));
        const claim = (k: string, by: string, op: ValueClaim["op"], at: number) => {
          const standing = claims.get(k);
          if (standing && standing.op !== op) claims.delete(k);
          else claims.set(k, { agent: by, op, at, source: step.source });
        };
        // A value you added or took out once more, or once less, is yours from then on, though the
        // list still has it (Codex, 12 December 2026).
        if (!agent) {
          const more = new Map<string, number>();
          for (const v of a) more.set(key(v), (more.get(key(v)) ?? 0) + 1);
          for (const v of b) more.set(key(v), (more.get(key(v)) ?? 0) - 1);
          for (const [k, n] of more) if (n !== 0) claims.delete(k);
        }
        // Each value once, however often the list holds it: a claim ends by its opposite.
        for (const k of after)
          if (!before.has(k)) {
            if (agent) claim(k, agent, "added", -1);
            else claims.delete(k);
          }
        for (const k of before)
          if (!after.has(k)) {
            if (agent) claim(k, agent, "removed", b.map(key).indexOf(k));
            else claims.delete(k);
          }
        continue;
      }
      // A single value, or a field added, taken out or changed from or to a list as a whole.
      lists.delete(field);
      if (!agent) {
        scalars.delete(field);
        continue;
      }
      const run = scalars.get(field);
      if (run) {
        if (!run.agents.includes(agent)) run.agents.push(agent);
      } else scalars.set(field, { agents: [agent], had, was: b, source: step.source });
    }
  }
  const out: ClaimedProperty[] = [];
  for (const [field, c] of scalars) {
    if (BOOKKEEPING.has(field)) continue;
    const has = Object.hasOwn(now, field);
    // Undo would change nothing: the value now is the value it gives back.
    if (has === c.had && (!has || same(now[field], c.was))) continue;
    out.push({
      field,
      agents: c.agents,
      kind: !c.had ? "added" : !has ? "removed" : "changed",
      ...(has ? { now: now[field] } : {}),
      ...(c.had ? { back: c.was } : {}),
      sources: c.had ? [c.source] : [],
    });
  }
  for (const [field, claims] of lists) {
    if (BOOKKEEPING.has(field)) continue;
    const list = isList(now[field]) ? (now[field] as unknown[]) : [];
    const present = new Set(list.map(key));
    const added: unknown[] = [];
    const removed: { v: unknown; at: number }[] = [];
    const agents: string[] = [];
    const sources = new Set<string>();
    for (const [k, c] of claims) {
      const v = JSON.parse(k) as unknown;
      if (c.op === "added" && present.has(k)) added.push(v);
      else if (c.op === "removed" && !present.has(k)) {
        removed.push({ v, at: c.at });
        sources.add(c.source);
      } else continue;
      if (!agents.includes(c.agent)) agents.push(c.agent);
    }
    if (!added.length && !removed.length) continue;
    out.push({
      field,
      agents,
      kind: "changed",
      ...(Object.hasOwn(now, field) ? { now: now[field] } : {}),
      back: listBack(list, added, removed),
      added,
      removed: removed.map((r) => r.v),
      sources: [...sources],
    });
  }
  return out.sort((x, y) => (x.field < y.field ? -1 : x.field > y.field ? 1 : 0));
}

/** A list with the agents' added values taken out and their taken-out values put back in place. */
function listBack(list: unknown[], added: unknown[], removed: { v: unknown; at: number }[]) {
  const gone = new Set(added.map(key));
  const back = list.filter((v) => !gone.has(key(v)));
  for (const r of [...removed].sort((x, y) => x.at - y.at))
    back.splice(Math.min(Math.max(r.at, 0), back.length), 0, r.v);
  return back;
}
