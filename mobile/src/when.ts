import { formatDate, formatTime, sayMoment } from "./shared-copy/tool-name";

/**
 * The day heading and the day and time over a pause are the web app's own (shared/message-times.ts),
 * so a conversation marks its pauses in the same words on the phone and on the web.
 */
export { dayAndTime, dayHeading } from "./shared-copy/tool-name";

/**
 * Times as a list shows them: a time today, "Yesterday", a weekday this week, else a date. Read
 * in the phone's own locale. It imports nothing that needs a phone, so it can be tested.
 */
export function shortWhen(iso: string | null | undefined, now = new Date()) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const days = dayDifference(date, now);
  if (days === 0)
    return formatTime(date, {
      hour: "numeric",
      minute: "2-digit",
    });
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return formatDate(date, { weekday: "long" });
  return formatDate(date, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Only the time of day: "5:54 PM". Under a heading that already says the day. */
export function timeOfDay(iso: string | null | undefined) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return formatTime(date, {
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * A moment as a sentence reads it, past or to come: "Today, 8:42 AM", "Tomorrow, 9:00 AM",
 * "Yesterday, 5:42 PM", "Monday, 5:42 PM" within the week, else "Dec 1, 5:42 PM". A look, a routine's
 * next run, and when a run started. Said on the clock its schedule is kept on (`zone`: the person's
 * kept zone, or a routine's own), with the zone named when the phone keeps another, the one rule
 * the web app says it by (shared/scheduled-time.ts). No zone: the phone's own clock.
 */
export function momentWhen(
  iso: string | null | undefined,
  now = new Date(),
  zone?: string | null,
) {
  return sayMoment(iso, { now, zone });
}

/** Whole calendar days from `date` to `now`, in the phone's time zone. */
function dayDifference(date: Date, now: Date) {
  const start = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  return Math.round((start(now) - start(date)) / 86_400_000);
}

/** How long something took, in a few words: "under a minute", "2 min", "1 hr 5 min". Empty when it can't say. */
export function took(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
) {
  if (!startIso || !endIso) return "";
  const ms = Date.parse(endIso) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}
