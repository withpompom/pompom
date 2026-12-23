/** Wait for the reading fixture. Budgets may be shortened by the ordering regressions. */
export async function meaningRead(
  status: () => Promise<{ complete: boolean; reading: boolean; pieces: number }>,
  readyMs = 60_000,
  readMs = 30_000,
) {
  const readyStart = Date.now();
  // warm only means constructed. Reading (or completion) proves readiness was delivered.
  for (;;) {
    const s = await status();
    if (s.reading || s.complete) break;
    if (Date.now() - readyStart > readyMs) throw new Error(`not ready: ${JSON.stringify(s)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const start = Date.now();
  for (;;) {
    const s = await status();
    if (s.complete && s.pieces > 0) return s;
    if (Date.now() - start > readMs) throw new Error(`not read: ${JSON.stringify(s)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
