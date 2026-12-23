// The model runner's choice of engine and the built-in engine's settings, in one place: the runner
// (packages/ai/src/embed.ts) uses them, and `pompom version --check` checks the engine it would use.

/**
 * Which runner this system may use. On Windows the native build registers an ETW telemetry provider
 * when it loads (found by stream C's reader spike, 8 November 2026), and onnxruntime-node gives no
 * way to switch it off (`DisableTelemetryEvents` is not exposed), so Windows takes the WebAssembly
 * runner: no telemetry, ever (rule 7). Decided
 * (docs/decisions.md); a native build without telemetry, or the picture reader's wall, would bring
 * the native runner back there.
 */
export function runnerFor(system: NodeJS.Platform): "native" | "web" {
  return system === "win32" ? "web" : "native";
}

/** The built-in engine's threads: two, which needs a worker thread of its own. */
export const BUILT_IN_THREADS = 2;

/**
 * The smallest model there is (one Identity step, one number in, the same number out), written out
 * by hand: a session made from it proves the model runner works here, not only that its file loads
 * (Codex's review, 10 December 2026).
 */
export const TINY_MODEL =
  "CAc6NwoQCgF4EgF5IghJZGVudGl0eRIBZ1oPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCAhAN";
