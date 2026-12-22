/**
 * WHEN A CONVERSATION'S MESSAGES WERE SAID, AS EVERY APP DRAWS IT: a line with the day and the time
 * over the first message, and again over a message sent after a pause, as a messaging app marks
 * where a conversation was taken up again. The same rule in the web app, OpenBot Desktop and OpenBot
 * Mobile (mobile/app/conversation.tsx, through mobile/src/shared-copy), so one conversation never
 * shows its pauses in different places on two screens.
 *
 * A message with no time (one still being written, one just sent and not yet read back, or one the
 * server kept no time for) gets no line and moves none: the next message with a time is measured
 * from the last one that had a time.
 */
import { formatDate, formatTime, unbreakable } from "./time-text";

/** Messages this far apart get the day and time over the later one. */
export const PAUSE_MS = 30 * 60 * 1000;

/**
 * Which messages a day-and-time line goes over, by their place in `times` (oldest first, each the
 * message's `createdAt` or nothing): the first message with a time, and each one said more than
 * {@link PAUSE_MS} after the message with a time before it.
 */
export function afterPauses(
  times: readonly (string | null | undefined)[],
): Set<number> {
  const lines = new Set<number>();
  let previous: number | undefined;
  times.forEach((iso, index) => {
    const at = iso ? Date.parse(iso) : Number.NaN;
    if (Number.isNaN(at)) return;
    if (previous === undefined || at - previous > PAUSE_MS) lines.add(index);
    previous = at;
  });
  return lines;
}

/**
 * A day as a heading over what happened on it: "Today", "Yesterday", "November 23", and
 * "November 23, 2025" for a day in another year.
 */
export function dayHeading(iso: string | null | undefined, now = new Date()) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const days = dayDifference(date, now);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return formatDate(date, {
    month: "long",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** The day and time over messages sent after a pause: "Today, 11:45 AM". */
export function dayAndTime(iso: string | null | undefined, now = new Date()) {
  const day = dayHeading(iso, now);
  if (!day || !iso) return day;
  const time = formatTime(iso, {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${day}, ${time}`;
}

let agoFormat: Intl.RelativeTimeFormat | undefined;

/**
 * How long ago a message was said, beside it: "now", "5 minutes ago", "3 hours ago", "yesterday",
 * "4 days ago", "2 weeks ago", or nothing for a time that isn't one. Never on two lines.
 *
 * DAYS ARE CALENDAR DAYS, AS IN THE DAY-AND-TIME LINE OVER IT ({@link dayHeading}). Counted in hours
 * of 24, a message said 33 hours ago, at 1 AM two days back, read "yesterday" while the line over it
 * gave the date; and 23.6 hours back, on the same day, rounded to "yesterday" under "Today". So on
 * the same calendar day it stays in hours, 23 at the most; under 24 hours it counts hours (a message
 * said late yesterday is "2 hours ago" under "Yesterday", which still agrees); from there it counts
 * the days the calendar does, and weeks as a number ("1 week ago", never "last week", which names a
 * calendar week). Under a minute, or a moment ahead of this clock (a server's clock can run fast),
 * is "now".
 */
export function saidAgo(iso: string, now = new Date()): string {
  const said = Date.parse(iso);
  if (Number.isNaN(said)) return "";
  agoFormat ??= new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const elapsed = now.getTime() - said;
  if (elapsed < 60_000) return unbreakable(agoFormat.format(0, "second"));
  // The unit after rounding: 59.7 minutes ago is "1 hour ago", not "60 minutes ago".
  const minutes = Math.round(elapsed / 60_000);
  if (minutes < 60) return unbreakable(agoFormat.format(-minutes, "minute"));
  const days = dayDifference(new Date(said), now);
  const hours = Math.round(elapsed / 3_600_000);
  // Still today: hours, 23 at the most, for 23.6 hours rounds to a day the line over it calls today.
  if (days === 0)
    return unbreakable(agoFormat.format(-Math.min(hours, 23), "hour"));
  if (hours < 24) return unbreakable(agoFormat.format(-hours, "hour"));
  if (days < 7) return unbreakable(agoFormat.format(-days, "day"));
  return unbreakable(
    new Intl.RelativeTimeFormat(undefined, { numeric: "always" }).format(
      -Math.round(days / 7),
      "week",
    ),
  );
}

/** Whole calendar days from `date` to `now`, on this device's clock. */
function dayDifference(date: Date, now: Date) {
  const start = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  return Math.round((start(now) - start(date)) / 86_400_000);
}
