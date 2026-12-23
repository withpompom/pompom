// Changes a crash interrupted that Pompom could not finish by itself, shown on Today until they
// are settled: finish them, or put them back. Their notes stay private to outside clients meanwhile.
import { useCallback, useEffect, useState } from "react";
import { call } from "./api.ts";

interface Pending {
  id: number;
  finish: string;
}

export function PendingChanges({ version }: { version: number }) {
  const [pending, setPending] = useState<Pending[]>([]);
  const [problem, setProblem] = useState<string | undefined>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the vault changes
  const load = useCallback(
    () =>
      call<{ pending: Pending[] }>("change pending", {}).then(
        (r) => setPending(r.pending),
        () => {},
      ),
    [version],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (pending.length === 0) return null;
  const settle = (id: number, how: "finish" | "put-back") =>
    call<{ settled: boolean }>("change settle", { id, how }).then(
      (r) => {
        setProblem(r.settled ? undefined : "A note changed meanwhile, so it is still waiting.");
        void load();
      },
      (e: Error) => setProblem(e.message),
    );
  return (
    <div className="edit-notice pending-changes" role="status">
      {pending.map((c) => (
        <p key={c.id}>
          A change was interrupted and is waiting for you.{" "}
          <button type="button" onClick={() => settle(c.id, "finish")}>
            {c.finish}
          </button>{" "}
          <button type="button" onClick={() => settle(c.id, "put-back")}>
            Undo the change
          </button>
        </p>
      ))}
      {problem ? <p>{problem}</p> : null}
    </div>
  );
}
