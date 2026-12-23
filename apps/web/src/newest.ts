/**
 * Keeps only the newest of a run of reads. Each call wraps one read; when a newer read has been
 * asked since, the older one's answer (or failure) never arrives, so a read asked before a change
 * and answered after it cannot put the old value back (the Settings page, 5 November 2026).
 */
export function newest(): <T>(read: Promise<T>) => Promise<T> {
  let asked = 0;
  return <T>(read: Promise<T>) => {
    const mine = ++asked;
    const never = new Promise<T>(() => {});
    return read.then(
      (v): T | Promise<T> => (mine === asked ? v : never),
      (e: unknown): Promise<T> => (mine === asked ? Promise.reject(e) : never),
    );
  };
}
