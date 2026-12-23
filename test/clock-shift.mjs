// Runs the tests on another day: with POMPOM_TEST_NOW set (an ISO time, such as
// 2026-12-31T23:30:00), every Node process that loads this module (through NODE_OPTIONS, so the
// server and CLI processes a test starts get it too) sees the clock start at that time and run on
// from it. Only Date moves; timers and performance.now() keep real time, so nothing waits longer.
// POMPOM_TEST_NOW_AT is the real time the shifted clock started; the first process sets it and its
// children inherit it, so they all share one shifted timeline. Tests only (scripts/test-on-day.sh).
// Why: two tests failed on 1 December 2026 only because of the day they ran (d-ledger-test-dates);
// a run on the days that matter (month and year ends, Day 0, a clock change) finds the rest.
const target = process.env.POMPOM_TEST_NOW;
if (target) {
  const RealDate = globalThis.Date;
  const at = Number(process.env.POMPOM_TEST_NOW_AT) || RealDate.now();
  process.env.POMPOM_TEST_NOW_AT = String(at);
  const start = new RealDate(target).getTime();
  if (Number.isNaN(start)) throw new Error(`POMPOM_TEST_NOW is not a time: ${target}`);
  const offset = start - at;
  const now = () => RealDate.now() + offset;
  // A plain function sharing Date's prototype, so a Date made anywhere (fs.Stats, a library that
  // kept the real Date) is still instanceof Date, and a subclass of Date still works.
  function ShiftedDate(...args) {
    if (!new.target) return new RealDate(now()).toString();
    return Reflect.construct(RealDate, args.length === 0 ? [now()] : args, new.target);
  }
  ShiftedDate.prototype = RealDate.prototype;
  ShiftedDate.now = now;
  ShiftedDate.parse = RealDate.parse;
  ShiftedDate.UTC = RealDate.UTC;
  Object.defineProperty(ShiftedDate, "name", { value: "Date" });
  Object.defineProperty(ShiftedDate, "length", { value: 7 });
  Object.defineProperty(RealDate.prototype, "constructor", {
    value: ShiftedDate,
    writable: true,
    configurable: true,
  });
  globalThis.Date = ShiftedDate;
}
