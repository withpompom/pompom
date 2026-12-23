// One fast-check arbitrary per dimension, built from the catalogue (docs/test-patterns-plan.md,
// 8.3): about half the draws are a catalogue value as it is, about a quarter put a catalogue value
// inside ordinary text (at the start, the end, or just inside and outside the range an operation
// edits), and about a quarter are plain random, sized by the `size` entries. Each draw carries the
// catalogue ids it used inside itself, so shrinking keeps them with the value and a run knows which
// edges it tried. Inside a property test fast-check's seed is the one source of randomness.
//
// Scenario entries (tree, vault, outside, and some names, times and privacy cases) cannot be put
// inside text or made at random, so they are only ever drawn as they are.
import fc from "fast-check";
import { EN_WORDS } from "../words.ts";
import {
  type AnyEdge,
  DIMENSIONS,
  type Dimension,
  type DimValues,
  edgesOf,
  type InputValue,
  isScenario,
  type Limits,
  type PrivacyValue,
  resolve,
  type TimeValue,
} from "./catalogue.ts";

/** A generated value with the catalogue ids it used. */
export interface Drawn<T> {
  value: T;
  ids: string[];
}

export interface ArbOptions {
  /** The code's own limits (catalogue.ts lists where each comes from). */
  at: Limits;
  /** The range the operation edits, in UTF-16 units of the placed text; values go just inside and outside it. */
  range?: { from: number; to: number };
  /** The longest plain random value, so a size entry of megabytes stays quick to draw. Default 512. */
  maxRandom?: number;
}

type Arb<D extends Dimension> = fc.Arbitrary<Drawn<DimValues[D]>>;

const ordinary = fc
  .array(fc.constantFrom(...EN_WORDS), { minLength: 1, maxLength: 12 })
  .map((w) => w.join(" "));

/** Where to put a value in text of length `len`: the start, the end, or around the range. */
function places(len: number, range?: { from: number; to: number }): number[] {
  const at = range
    ? [range.from - 1, range.from, range.from + 1, range.to - 1, range.to, range.to + 1]
    : [0, len];
  return [...new Set(at.map((p) => Math.max(0, Math.min(len, p))))];
}

/** Ordinary text long enough to hold the range, with a position for the value. */
function host(range?: { from: number; to: number }) {
  return fc.tuple(ordinary, fc.nat()).map(([t, n]) => {
    let text = t;
    while (range && text.length < range.to + 2) text += ` ${t}`;
    const ps = places(text.length, range);
    return { text, at: ps[n % ps.length] as number };
  });
}

/** Adds a minute or a second to a local `YYYY-MM-DDTHH:MM[:SS]`, keeping its form. */
function shiftLocal(local: string, seconds: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(local);
  if (!m) return local;
  const [y, mo, d, h, mi, s] = m.slice(1).map((x) => Number(x ?? 0)) as number[];
  const t = new Date(Date.UTC(y as number, (mo as number) - 1, d, h, mi, s) + seconds * 1000);
  return t.toISOString().slice(0, 19);
}

function weighted<T>(asIs: fc.Arbitrary<T>, placed?: fc.Arbitrary<T>, random?: fc.Arbitrary<T>) {
  const parts: fc.WeightedArbitrary<T>[] = [{ arbitrary: asIs, weight: 2 }];
  if (placed) parts.push({ arbitrary: placed, weight: 1 });
  if (random) parts.push({ arbitrary: random, weight: 1 });
  return parts.length === 1 ? asIs : fc.oneof(...parts);
}

/** The arbitrary for one dimension. */
export function arbOf<D extends Dimension>(dim: D, options: ArbOptions): Arb<D> {
  const { at, range } = options;
  const cap = options.maxRandom ?? 512;
  const edges = edgesOf(dim) as AnyEdge[];
  if (edges.length === 0) throw new Error(`edge: no entries for ${dim}`);
  const resolved = edges.map((e) => ({ id: e.id, value: resolve(e as never, at) as DimValues[D] }));
  const asIs = fc.constantFrom(...resolved).map((r) => ({ value: r.value, ids: [r.id] }));
  const plain = resolved.filter((r) => !isScenario(r.value));
  const sizes = edgesOf("size").map((e) => ({ id: e.id, n: resolve(e, at) }));
  const sized = fc.constantFrom(...sizes);
  const pick = plain.length > 0 ? fc.constantFrom(...plain) : undefined;
  const put = <V>(f: (v: V, h: { text: string; at: number }) => V) =>
    pick &&
    fc.tuple(pick, host(range)).map(([r, h]) => ({ value: f(r.value as V, h), ids: [r.id] }));
  const randomString = sized.chain((s) =>
    fc
      .string({ unit: "grapheme", maxLength: Math.max(0, Math.min(s.n, cap)) })
      // A draw cut at the cap never reached the size edge, so it does not count as trying it.
      .map((value) => ({ value, ids: s.n <= cap ? [s.id] : [] })),
  );
  let placed: fc.Arbitrary<Drawn<unknown>> | undefined;
  let random: fc.Arbitrary<Drawn<unknown>> | undefined;
  switch (dim) {
    case "text":
    case "markdown":
    case "yaml":
    case "name":
      placed = put<string>((v, h) => h.text.slice(0, h.at) + v + h.text.slice(h.at));
      random = randomString;
      break;
    case "bytes": {
      const enc = new TextEncoder();
      placed = put<Uint8Array>((v, h) => {
        const before = enc.encode(h.text.slice(0, h.at));
        const after = enc.encode(h.text.slice(h.at));
        const out = new Uint8Array(before.length + v.length + after.length);
        out.set(before, 0);
        out.set(v, before.length);
        out.set(after, before.length + v.length);
        return out;
      });
      random = sized.chain((s) =>
        fc
          .uint8Array({ maxLength: Math.max(0, Math.min(s.n, cap)) })
          .map((value) => ({ value, ids: s.n <= cap ? [s.id] : [] })),
      );
      break;
    }
    case "time":
      placed =
        pick &&
        fc.tuple(pick, fc.constantFrom(-60, -1, 1, 60)).map(([r, by]) => {
          const v = r.value as TimeValue;
          return { value: { ...v, local: shiftLocal(v.local, by) }, ids: [r.id] };
        });
      random = fc
        .tuple(
          fc.date({
            min: new Date("1900-01-01T00:00:00Z"),
            max: new Date("2100-12-31T23:59:59Z"),
            noInvalidDate: true,
          }),
          fc.constantFrom(...new Set(plain.map((r) => (r.value as TimeValue).zone))),
        )
        .map(([d, zone]) => ({ value: { local: d.toISOString().slice(0, 19), zone }, ids: [] }));
      break;
    case "size":
      placed = fc
        .tuple(sized, fc.integer({ min: -2, max: 2 }))
        .map(([s, by]) => ({ value: Math.max(0, s.n + by), ids: [s.id] }));
      random = sized.chain((s) =>
        fc.nat({ max: Math.max(0, s.n) }).map((value) => ({ value, ids: [s.id] })),
      );
      break;
    case "input":
      placed = put<InputValue>((v, h) => ({
        json:
          h.at === 0
            ? `[${v.json},${JSON.stringify(h.text)}]`
            : `{"words":${JSON.stringify(h.text)},"value":${v.json}}`,
      }));
      random = fc
        .jsonValue({ maxDepth: 3 })
        .map((j) => ({ value: { json: JSON.stringify(j) ?? "null" }, ids: [] }));
      break;
    case "privacy":
      placed = put<PrivacyValue>((v, h) => ({
        ...v,
        files: v.files.map((f) => ({
          ...f,
          body: h.at === 0 ? `${h.text}\n\n${f.body}` : `${f.body}\n${h.text}\n`,
        })),
      }));
      random = fc
        .tuple(ordinary, fc.string({ unit: "grapheme", minLength: 1, maxLength: 24 }))
        .map(([words, name]) => {
          const canary = `canary ${words}`;
          const path = `Private/${name.replace(/[/\\:\n\r\0]/g, "-")}.md`;
          return {
            value: { files: [{ path, body: `${words}\n\n${canary}\n` }], private: [path], canary },
            ids: [],
          };
        });
      break;
    default:
      // tree, vault and outside are scenarios only.
      break;
  }
  return weighted(asIs as fc.Arbitrary<Drawn<unknown>>, placed, random) as Arb<D>;
}

/** Every dimension's arbitrary. */
export function arbs(options: ArbOptions): { [D in Dimension]: Arb<D> } {
  const out = {} as { [D in Dimension]: Arb<D> };
  for (const d of DIMENSIONS) (out as Record<Dimension, unknown>)[d] = arbOf(d, options);
  return out;
}
