// The mascot in the top bar, in the mood of what is on screen. A change of mood is a small hop.
import { useEffect, useState } from "react";
import { Mascot } from "./Mascot.tsx";
import { moodFor, nextChange } from "./mood.ts";
import { useSignals } from "./signals.ts";

export function LiveMascot({ size = 60 }: { size?: number }) {
  const s = useSignals();
  const [, tick] = useState(0);
  const now = Date.now();
  const mood = moodFor(s, now, new Date(now).getHours());

  // Again when a moment of typing or a change from elsewhere passes, and every few minutes for
  // the time of night.
  useEffect(() => {
    const at = nextChange(s, Date.now());
    const t = setTimeout(
      () => tick((n) => n + 1),
      at === undefined ? 300_000 : at - Date.now() + 20,
    );
    return () => clearTimeout(t);
  });

  return (
    <span className="mascot-live" key={mood}>
      <Mascot mood={mood} size={size} />
    </span>
  );
}
