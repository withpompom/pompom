import type { RunningServer } from "@pompom/server";

/** A failed close or exit wait must propagate: the caller must leave the folders alone. */
export async function closeAndWait(
  server: Pick<RunningServer, "close" | "workersExited"> | undefined,
): Promise<void> {
  if (!server) return;
  await server.close();
  await server.workersExited();
}
