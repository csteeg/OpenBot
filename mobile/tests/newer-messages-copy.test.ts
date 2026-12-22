/**
 * The phone's copy of what a conversation asks what is new after, and how the answer goes onto what is held
 * (src/shared-copy/tool-name.js, written by scripts/generate-mobile-shared.ts from shared/newer-messages.ts), does
 * what the original does: the phone and the web app's message times read a conversation by one rule. When this
 * fails, run `bun run mobile:shared` and commit the copy.
 */
import { expect, test } from "bun:test";
import {
  newestSettled as originalNewestSettled,
  withNewer as originalWithNewer,
} from "../../shared/newer-messages";
import {
  newestSettled as copiedNewestSettled,
  withNewer as copiedWithNewer,
} from "../src/shared-copy/tool-name";

const message = (id: string, status = "completed") => ({ id, status });

/** Held newest first, as both apps hold a conversation's newest page. */
const HELD = [
  [],
  [message("m1")],
  [message("m3"), message("m2"), message("m1")],
  [message("m3", "running"), message("m2"), message("m1")],
  [message("m2", "failed"), message("m1")],
  [
    message("m4"),
    message("m3", "queued"),
    message("m2", "running"),
    message("m1"),
  ],
  [message("m3"), message("m2", "waiting"), message("m1")],
  [message("m2"), message("m1", "running")],
  [message("m2", "stopped"), message("m1")],
  [message("m2", "a status the API adds later"), message("m1")],
];

const ANSWERS = [
  { messages: [], nextCursor: null },
  { messages: [message("m5"), message("m4")], nextCursor: null },
  {
    messages: [message("m5"), message("m4", "running")],
    nextCursor: undefined,
  },
  { messages: [message("m60"), message("m59")], nextCursor: "more" },
  // A server that doesn't know `after`: its newest page, which holds `after` itself.
  {
    messages: [message("m4"), message("m3"), message("m2")],
    nextCursor: "older",
  },
  // The answer's copy of a message held already.
  { messages: [message("m4"), message("m3", "completed")], nextCursor: null },
];

test("the copy asks what is new after the same message as shared/newer-messages.ts", () => {
  for (const held of HELD)
    expect({ held, after: copiedNewestSettled(held) }).toEqual({
      held,
      after: originalNewestSettled(held),
    });
});

test("the copy puts an answer onto what is held as shared/newer-messages.ts does", () => {
  for (const held of HELD)
    for (const after of ["m1", "m2", "m3", "m9"])
      for (const answer of ANSWERS)
        expect({
          held,
          after,
          answer,
          merged: copiedWithNewer(held, after, answer),
        }).toEqual({
          held,
          after,
          answer,
          merged: originalWithNewer(held, after, answer),
        });
});
