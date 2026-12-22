import { expect, test } from "bun:test";
import {
  afterPauses,
  dayAndTime,
  dayHeading,
  PAUSE_MS,
  saidAgo,
} from "./message-times";
import { formatDate, formatTime, unbreakable } from "./time-text";

/**
 * Where a conversation's day-and-time lines go, and what they say: the rule the web app and OpenBot
 * Mobile both draw by (shared/message-times.ts), against the edges a real conversation reaches.
 */

const START = Date.UTC(2026, 11, 21, 9, 0);
const at = (ms: number) => new Date(START + ms).toISOString();

test("the first message with a time gets a line, and a gap over the pause starts another", () => {
  expect([...afterPauses([at(0), at(60_000), at(2 * 60_000)])]).toEqual([0]);
  expect([
    ...afterPauses([at(0), at(10_000), at(10_000 + PAUSE_MS + 1)]),
  ]).toEqual([0, 2]);
});

test("just under and exactly at the pause is no new line; a millisecond over is", () => {
  expect([...afterPauses([at(0), at(PAUSE_MS - 1)])]).toEqual([0]);
  expect([...afterPauses([at(0), at(PAUSE_MS)])]).toEqual([0]);
  expect([...afterPauses([at(0), at(PAUSE_MS + 1)])]).toEqual([0, 1]);
});

test("a message with no time, or a time that isn't one, gets no line and moves none", () => {
  // The oldest has no time: the first one with a time gets the line.
  expect([...afterPauses([null, undefined, at(0)])]).toEqual([2]);
  // Measured from the last message with a time, not across the one without.
  expect([
    ...afterPauses([at(0), null, "not a date", "", at(PAUSE_MS - 1)]),
  ]).toEqual([0]);
  expect([...afterPauses([at(0), null, at(PAUSE_MS + 1), undefined])]).toEqual([
    0, 2,
  ]);
  expect([...afterPauses([])]).toEqual([]);
  expect([...afterPauses([null, "nonsense"])]).toEqual([]);
});

test("a message timed before the one above it (two clocks) starts no line", () => {
  expect([...afterPauses([at(PAUSE_MS * 3), at(0), at(PAUSE_MS - 1)])]).toEqual(
    [0],
  );
});

const now = new Date(2026, 11, 22, 0, 5); // five past midnight, Tuesday 22 December 2026
const local = (month: number, day: number, hour: number, minute = 0) =>
  new Date(2026, month, day, hour, minute);

test("today and yesterday are named, counted by the calendar day, not 24 hours", () => {
  // Ten minutes ago, but before midnight: yesterday.
  expect(dayHeading(local(11, 21, 23, 55).toISOString(), now)).toBe(
    "Yesterday",
  );
  expect(dayHeading(local(11, 22, 0, 1).toISOString(), now)).toBe("Today");
  const said = local(11, 21, 23, 55);
  expect(dayAndTime(said.toISOString(), now)).toBe(
    `Yesterday, ${formatTime(said, { hour: "numeric", minute: "2-digit" })}`,
  );
});

test("further back, the date; the year only when it isn't this year's", () => {
  const earlier = local(11, 18, 9);
  expect(dayHeading(earlier.toISOString(), now)).toBe(
    formatDate(earlier, { month: "long", day: "numeric" }),
  );
  const lastYear = new Date(2025, 11, 31, 23, 59);
  const heading = dayHeading(lastYear.toISOString(), now);
  expect(heading).toBe(
    formatDate(lastYear, { month: "long", day: "numeric", year: "numeric" }),
  );
  expect(heading).toContain("2025");
  // New Year's Day, just after midnight, looking back at New Year's Eve: yesterday, not a date.
  expect(
    dayHeading(
      new Date(2026, 11, 31, 23, 59).toISOString(),
      new Date(2027, 0, 1, 0, 1),
    ),
  ).toBe("Yesterday");
});

test("no time, or a time that isn't one, reads as nothing", () => {
  for (const nothing of [null, undefined, "", "not a date"]) {
    expect(dayHeading(nothing, now)).toBe("");
    expect(dayAndTime(nothing, now)).toBe("");
  }
  expect(saidAgo("not a date", now)).toBe("");
});

const auto = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const always = new Intl.RelativeTimeFormat(undefined, { numeric: "always" });
const ago = (value: number, unit: Intl.RelativeTimeFormatUnit, format = auto) =>
  unbreakable(format.format(-value, unit));

test("how long ago never says another day than the line over the message", () => {
  // 8 AM on Tuesday: 33 hours back is 11 PM on Sunday, two calendar days, which the line gives as a
  // date. Counted in hours of 24, as before, it rounded to one day: "yesterday".
  const morning = new Date(2026, 11, 22, 8, 0);
  const sunday = new Date(morning.getTime() - 33 * 3_600_000);
  expect(dayHeading(sunday.toISOString(), morning)).toBe(
    formatDate(sunday, { month: "long", day: "numeric" }),
  );
  expect(saidAgo(sunday.toISOString(), morning)).toBe(ago(2, "day"));
  // 25 hours back is 7 AM on Monday: yesterday in both.
  const monday = new Date(morning.getTime() - 25 * 3_600_000);
  expect(dayHeading(monday.toISOString(), morning)).toBe("Yesterday");
  expect(saidAgo(monday.toISOString(), morning)).toBe(ago(1, "day"));
  // 00:10 to 23:40 the same day: 23.5 hours rounds to 24, and the line over it says "Today".
  const lateEvening = new Date(2026, 11, 22, 23, 40);
  const justAfterMidnight = new Date(2026, 11, 22, 0, 10).toISOString();
  expect(dayHeading(justAfterMidnight, lateEvening)).toBe("Today");
  expect(saidAgo(justAfterMidnight, lateEvening)).toBe(ago(23, "hour"));
  // Under a day still counts hours, even across midnight, where the line says "Yesterday".
  expect(saidAgo(local(11, 21, 23, 55).toISOString(), now)).toBe(
    ago(10, "minute"),
  );
});

test("how long ago, from now through the minutes and hours to weeks", () => {
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
  expect(saidAgo(before(59_000), now)).toBe(ago(0, "second"));
  // A moment ahead of this clock is now too.
  expect(saidAgo(before(-5_000), now)).toBe(ago(0, "second"));
  expect(saidAgo(before(60_000), now)).toBe(ago(1, "minute"));
  // Rounded before the unit is chosen: 59 minutes 40 seconds is an hour.
  expect(saidAgo(before(3_580_000), now)).toBe(ago(1, "hour"));
  expect(saidAgo(before(23 * 3_600_000), now)).toBe(ago(23, "hour"));
  expect(saidAgo(local(11, 15, 12).toISOString(), now)).toBe(
    ago(1, "week", always),
  );
  expect(saidAgo(local(11, 1, 12).toISOString(), now)).toBe(
    ago(3, "week", always),
  );
});
