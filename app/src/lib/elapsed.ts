import { useEffect, useState, useSyncExternalStore } from "react";

/*
 * Time that is still passing, as a screen shows it: how long something has been going, and how long
 * ago something happened. The clock is read again on a timer, so the words stay right while the
 * screen is left open.
 */

/** This clock's time, read again every `everyMs` while `ticking`. */
export function useNow(everyMs: number, ticking = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, ticking]);
  return now;
}

/** How often the shared clock is read again: often enough that "now" turns into "1 minute ago" in time. */
export const SHARED_CLOCK_MS = 30_000;

/** Everything on screen reading {@link useSharedNow}, and the one timer they share while there is any. */
const sharedClock = {
  now: Date.now(),
  listeners: new Set<() => void>(),
  timer: undefined as ReturnType<typeof setInterval> | undefined,
};

function subscribeSharedClock(listener: () => void): () => void {
  if (sharedClock.listeners.size === 0) {
    sharedClock.now = Date.now();
    sharedClock.timer = setInterval(() => {
      sharedClock.now = Date.now();
      for (const told of sharedClock.listeners) told();
    }, SHARED_CLOCK_MS);
  }
  sharedClock.listeners.add(listener);
  return () => {
    sharedClock.listeners.delete(listener);
    if (sharedClock.listeners.size === 0) {
      clearInterval(sharedClock.timer);
      sharedClock.timer = undefined;
    }
  };
}

/**
 * The shared clock's time. While no timer runs (nothing on screen read it yet, or it was left), the
 * time kept may be from long ago: read again once it is older than a tick, so the first rows drawn
 * don't show an old time until the timer starts. The same answer between two calls, as React needs.
 */
function sharedNow(): number {
  if (
    sharedClock.timer === undefined &&
    Date.now() - sharedClock.now > SHARED_CLOCK_MS
  )
    sharedClock.now = Date.now();
  return sharedClock.now;
}

/**
 * This clock's time, read again every {@link SHARED_CLOCK_MS} by ONE timer for the whole screen.
 *
 * For a time that is said on many rows at once, such as when each message of a conversation was
 * said: {@link useNow} gives each row a timer of its own, a hundred of them for a hundred messages,
 * each drawing its row at its own moment. These are all told in the same tick, and only the rows
 * that read the clock draw again, never the messages around them.
 */
export function useSharedNow(): number {
  return useSyncExternalStore(subscribeSharedClock, sharedNow, sharedNow);
}

/** Seconds since `startedAt`, ticking once a second while there is one. */
export function useSecondsSince(startedAt: number | undefined) {
  const now = useNow(1000, startedAt !== undefined);
  if (startedAt === undefined) return 0;
  // The other clock (a server's, the Recorder's machine's) can run a moment ahead of this one.
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

/** 0:42, 12:05, 1:02:09. */
export function elapsed(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}`
    : `${minutes}:${rest}`;
}

/**
 * How long something took, in the fewest words: 42s, 2m, 1h 5m. A minute and more is said in whole
 * minutes, as a person would say it.
 */
export function briefDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}
