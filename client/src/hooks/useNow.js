import { useEffect, useState } from "react";

// The current time, re-read every `intervalMs` while `active`. Lets elapsed
// and time-left readouts move between progress events, which for an LLM call
// can be tens of seconds apart. Idle components do not tick.
export function useNow(active, intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);

  return now;
}

// When `active` last turned on — the start of the run being timed — or null
// while idle. Uses the "adjust state during render" pattern rather than an
// effect so the first active render already has a start time.
export function useStartedAt(active) {
  const [state, setState] = useState({ active: false, startedAt: null });
  if (active !== state.active) {
    const next = { active, startedAt: active ? Date.now() : null };
    setState(next);
    return next.startedAt;
  }
  return state.startedAt;
}
