// Pattern's Web Worker (docs/find-replace-plan.md, 4.2): a pattern runs here, never on the page's
// own thread, so one that never ends is stopped by ending the worker (findPattern.ts).
import { matchPattern } from "@pompom/core/find";

const scope = self as unknown as {
  postMessage(m: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
};
scope.onmessage = (e) => {
  const { id, source, matchCase, segments, max } = e.data as {
    id: number;
    source: string;
    matchCase: boolean;
    segments: string[];
    max: number;
  };
  scope.postMessage({ id, ...matchPattern(source, matchCase, segments, max) });
};
// Up: the limit counts from here, so a cold start never eats a slow pattern's quarter second.
scope.postMessage({ ready: true });
