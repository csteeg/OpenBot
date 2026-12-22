import { expect, test } from "bun:test";
import { eachOnce, newestSettled, withNewer } from "./newer-messages";

/*
 * The rule both OpenBot Mobile and the web app's message times ask what is new by. The phone's own
 * cases are in mobile/tests/newer-messages.test.ts, through its copy of this rule.
 */

const message = (id: string, status = "completed") => ({ id, status });
const ids = (list: readonly { id: string }[]) => list.map((item) => item.id);

test("a reply somebody stopped stands as it will stay, as a finished or failed one does", () => {
  // A shared conversation: the Bot was stopped part way, and nothing more will be written to it.
  expect(
    newestSettled([message("m3", "stopped"), message("m2"), message("m1")]),
  ).toBe("m3");
  expect(
    newestSettled([
      message("m4", "running"),
      message("m3", "stopped"),
      message("m2"),
    ]),
  ).toBe("m3");
  // Still being written: queued, running, waiting, and a status the API adds later.
  for (const open of ["queued", "running", "waiting", "stopping"])
    expect(newestSettled([message("m2", open), message("m1")])).toBe("m1");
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
