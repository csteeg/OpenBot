import { expect, test } from "bun:test";
import { afterPauses, dayAndTime, dayHeading, PAUSE_MS } from "./message-times";
import { formatDate, formatTime } from "./time-text";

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
});
