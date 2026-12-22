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
import { formatDate, formatTime } from "./time-text";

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

/** A day as a heading over what happened on it: "Today", "Yesterday", "November 23rd, 2026". */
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

/** Whole calendar days from `date` to `now`, on this device's clock. */
function dayDifference(date: Date, now: Date) {
  const start = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  return Math.round((start(now) - start(date)) / 86_400_000);
}
