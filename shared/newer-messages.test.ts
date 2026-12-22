import { expect, test } from "bun:test";
import { eachOnce, newestSettled, withNewer } from "./newer-messages";

/*
 * The rule both OpenBot Mobile and the web app's message times ask what is new by. The phone's own
 * cases are in mobile/tests/newer-messages.test.ts, through its copy of this rule.
 */

const message = (id: string, status = "completed") => ({ id, status });
const ids = (list: readonly { id: string }[]) => list.map((item) => item.id);

test("what is new is asked after the newest message below every reply still being written", () => {
  expect(
    newestSettled([
      message("m3", "running"),
      message("m2", "failed"),
      message("m1"),
    ]),
  ).toBe("m2");
  // Anything but completed or failed is still being written, a status the API adds later too.
  for (const open of ["queued", "running", "waiting", "stopping"])
    expect(newestSettled([message("m2", open), message("m1")])).toBe("m1");
  expect(newestSettled([message("m1", "running")])).toBeUndefined();
});

test("a server that doesn't know after answers its newest page, and says so by holding after", () => {
  const held = [message("m3"), message("m2"), message("m1")];
  expect(
    withNewer(held, "m3", {
      messages: [message("m4"), message("m3"), message("m2")],
      nextCursor: "older",
    }),
  ).toEqual({ kind: "page" });
  // The same answer is newer only once `after` is not in it.
  const merged = withNewer(held, "m3", {
    messages: [message("m4")],
    nextCursor: null,
  });
  expect(merged.kind === "newer" ? ids(merged.messages) : []).toEqual([
    "m4",
    "m3",
    "m2",
    "m1",
  ]);
});

test("each message once, the first copy kept", () => {
  const first = { id: "m2", status: "completed" };
  const kept = eachOnce([
    first,
    { id: "m1", status: "completed" },
    { id: "m2", status: "running" },
  ]);
  expect(ids(kept)).toEqual(["m2", "m1"]);
  expect(kept[0]).toBe(first);
});
