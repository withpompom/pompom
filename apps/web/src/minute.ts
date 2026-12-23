// The clock for screens that depend on the time: a number that changes as each minute starts, so a
// page open across a task's time, or across midnight, follows it without a reload.
import { useEffect, useState } from "react";

export function useMinute(): number {
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      // Woken just after the next minute starts; the Mac sleeping in between is caught up on waking.
      timer = setTimeout(
        () => {
          setMinute(Math.floor(Date.now() / 60_000));
          next();
        },
        60_000 - (Date.now() % 60_000) + 50,
      );
    };
    next();
    const back = () => setMinute(Math.floor(Date.now() / 60_000));
    document.addEventListener("visibilitychange", back);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);
  return minute;
}
