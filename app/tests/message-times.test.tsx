import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { PAUSE_MS } from "@openbot/shared/message-times";
import { formatDateTime } from "@openbot/shared/time-text";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  type MessageTimes,
  useMessageTimes,
} from "@/components/channels/message-times";
import { queryClient } from "@/query-client";
import { conversationPath } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * WHEN EACH MESSAGE WAS SAID, IN A CONVERSATION WITH ONE BOT.
 *
 * The transcript is the thread as AG-UI carries it, and an AG-UI message has no time. The times come
 * from the server's list of the same conversation (`listConversationMessages` with the Bot), each
 * under the id the thread gives the message, and are drawn through the real path: the conversation's
 * hook reads the list through the generated client, and the transcript draws a time beside the
 * actions under each message and a day-and-time line over the first message and each one after a
 * pause (shared/message-times.ts). The server here answers at the API's address, newest first,
 * paged with `limit` and `cursor`, as OpenBot's does.
 */

const CHANNEL = "conv-times";
const BOT = "general-assistant";

type Listed = {
  id: string;
  role: "person" | "bot";
  personId: string | null;
  botId: string | null;
  text: string;
  status: string;
  createdAt: string | null;
};

/** What the server's list holds, oldest first. */
let listed: Listed[] = [];
/** Each read of the list, as asked. */
let asked: URLSearchParams[] = [];
let originalFetch: typeof fetch;

function answer(url: URL): Response {
  asked.push(url.searchParams);
  const limit = Number(url.searchParams.get("limit") ?? "50");
  const newestFirst = [...listed].reverse();
  const cursor = url.searchParams.get("cursor");
  const from = cursor === null ? 0 : Number(atob(cursor));
  const page = newestFirst.slice(from, from + limit);
  const next =
    from + limit < newestFirst.length ? btoa(String(from + limit)) : null;
  return Response.json({ messages: page, nextCursor: next });
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === conversationPath(CHANNEL, "/messages"))
      return answer(url);
    return Response.json({ error: "Not found" }, { status: 404 });
  }) as typeof fetch;
});

beforeEach(() => {
  queryClient.clear();
  asked = [];
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The conversation as its screen draws it: the transcript, and the times its hook reads for it. */
function Conversation({
  messages,
  busy = false,
  onTimes,
}: {
  messages: Message[];
  busy?: boolean;
  onTimes?: (times: MessageTimes) => void;
}) {
  const times = useMessageTimes(CHANNEL, BOT, messages, busy);
  useEffect(() => {
    onTimes?.(times);
  }, [times, onTimes]);
  return (
    <ChatTranscript
      busy={busy}
      conversationId={CHANNEL}
      messages={messages}
      restoring={false}
      times={times}
    />
  );
}

const draw = (props: Parameters<typeof Conversation>[0]) => (
  <QueryClientProvider client={queryClient}>
    <Conversation {...props} />
  </QueryClientProvider>
);

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const DAY = 24 * 60 * 60 * 1000;

const person = (
  id: string,
  text: string,
  createdAt: string | null,
): Listed => ({
  id,
  role: "person",
  personId: "me",
  botId: null,
  text,
  status: "completed",
  createdAt,
});
const bot = (id: string, text: string, createdAt: string | null): Listed => ({
  id,
  role: "bot",
  personId: "me",
  botId: BOT,
  text,
  status: "completed",
  createdAt,
});

/** The thread as AG-UI carries the same messages: ids and words, no times. */
const thread = (rows: readonly Listed[]): Message[] =>
  rows.map((row) =>
    row.role === "person"
      ? { id: row.id, role: "user", content: row.text }
      : { id: row.id, role: "assistant", content: row.text },
  );

/** Every time drawn under `selector`, by when it says it was. */
const timesIn = (container: HTMLElement, selector: string) =>
  [...container.querySelectorAll(`${selector} time`)].map((time) =>
    time.getAttribute("datetime"),
  );

test("each message shows when it was said, and a pause gets the day and time over it", async () => {
  const yesterday = [
    person("u1", "Draft the agenda.", ago(DAY + 60_000)),
    bot("a1", "Here is the agenda.", ago(DAY + 40_000)),
  ];
  // Taken up again today: more than the pause after the last message.
  const today = [
    person("u2", "Add the budget.", ago(20 * 60_000)),
    bot("a2", "Added.", ago(19 * 60_000)),
    // Within the pause of the one before it: no new line.
    person("u3", "Thanks.", ago(5 * 60_000)),
  ];
  listed = [...yesterday, ...today];
  const view = render(
    draw({
      messages: [
        ...thread(listed),
        // The Bot's newest reply, not in the list yet: it has no time to show.
        { id: "a3", role: "assistant", content: "You're welcome." },
      ],
    }),
  );

  await waitFor(() =>
    expect(timesIn(view.container, "[data-day-line]")).toEqual([
      ago(DAY + 60_000),
      ago(20 * 60_000),
    ]),
  );
  // Beside the actions under each of the Bot's replies that has a time, and under the person's own.
  expect(timesIn(view.container, "[data-reply-actions]")).toEqual([
    ago(DAY + 40_000),
    ago(19 * 60_000),
  ]);
  expect(timesIn(view.container, '[data-slot="own-message-copy"]')).toEqual([
    ago(DAY + 60_000),
    ago(20 * 60_000),
    ago(5 * 60_000),
  ]);
  // The newest reply's actions are drawn, with Copy, and no time it doesn't know.
  const actions = view.container.querySelectorAll("[data-reply-actions]");
  expect(actions).toHaveLength(3);
  expect(actions[2]?.querySelector("time")).toBeNull();
  expect(actions[2]?.querySelector("button")).not.toBeNull();

  // The time is reached by Tab, and says the whole date and time to a screen reader.
  const time = view.container.querySelector(
    '[data-slot="message-time"]',
  ) as HTMLElement;
  expect(time.tagName).toBe("TIME");
  expect(time.tabIndex).toBe(0);
  expect(time.textContent).toContain(
    formatDateTime(ago(DAY + 40_000), {
      dateStyle: "full",
      timeStyle: "short",
    }),
  );

  // One read, of this Bot's conversation, a page as long as a conversation opens with.
  expect(asked).toHaveLength(1);
  expect(asked[0]?.get("botId")).toBe(BOT);
  expect(asked[0]?.get("limit")).toBe("100");
  expect(asked[0]?.get("cursor")).toBeNull();
});

test("a turn's reply gets its time once the turn ends and the list is read again", async () => {
  listed = [
    person("u1", "What's on today?", ago(PAUSE_MS * 2)),
    bot("a1", "Two meetings.", ago(PAUSE_MS * 2 - 10_000)),
  ];
  const turn: Message[] = [
    ...thread(listed),
    { id: "u2", role: "user", content: "And tomorrow?" },
    { id: "a2", role: "assistant", content: "One meeting." },
  ];
  const view = render(draw({ messages: turn, busy: true }));
  await waitFor(() =>
    expect(timesIn(view.container, '[data-slot="own-message-copy"]')).toEqual([
      ago(PAUSE_MS * 2),
    ]),
  );
  // The turn's messages have no time while it goes, and draw no line.
  expect(timesIn(view.container, "[data-day-line]")).toEqual([
    ago(PAUSE_MS * 2),
  ]);
  expect(asked).toHaveLength(1);

  // The server keeps the turn; the run ends.
  listed = [
    ...listed,
    person("u2", "And tomorrow?", ago(60_000)),
    bot("a2", "One meeting.", ago(30_000)),
  ];
  view.rerender(draw({ messages: turn, busy: false }));
  await waitFor(() =>
    expect(timesIn(view.container, "[data-reply-actions]")).toContain(
      ago(30_000),
    ),
  );
  // Asked again once, as the turn ended; and the person's message, after the pause, gets its line.
  expect(asked).toHaveLength(2);
  expect(timesIn(view.container, "[data-day-line]")).toEqual([
    ago(PAUSE_MS * 2),
    ago(60_000),
  ]);
  // Said less than a minute ago: "now", not a count of seconds that would go stale.
  const newest = view.container.querySelectorAll(
    '[data-reply-actions] [data-slot="message-time"] [aria-hidden]',
  );
  expect(newest[newest.length - 1]?.textContent).toBe(
    new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(
      0,
      "second",
    ),
  );
});

test("older times are read only for older messages the transcript draws", async () => {
  // A long conversation: more messages than a page of times.
  listed = Array.from({ length: 150 }, (_, index) =>
    index % 2 === 0
      ? person(`m${index}`, `Question ${index}`, ago((150 - index) * 60_000))
      : bot(`m${index}`, `Answer ${index}`, ago((150 - index) * 60_000)),
  );
  let times: MessageTimes | undefined;
  const view = render(
    draw({
      messages: thread(listed),
      onTimes: (now) => {
        times = now;
      },
    }),
  );
  await waitFor(() => expect(times?.at.size).toBe(100));
  // The transcript opens at its newest rows, all within the first page: nothing older is read.
  await settleReactWork();
  expect(asked).toHaveLength(1);

  // Scrolled back to the oldest message, its page of times is read, and only then.
  act(() => times?.readTo("m0"));
  await waitFor(() =>
    expect(times?.at.get("m0")).toBe(listed[0]?.createdAt as string),
  );
  expect(asked).toHaveLength(2);
  expect(asked[1]?.get("cursor")).not.toBeNull();
  view.unmount();
});

test("a list that holds none of the transcript's messages reads no further", async () => {
  listed = Array.from({ length: 150 }, (_, index) =>
    bot(`other-${index}`, `Other ${index}`, ago((150 - index) * 60_000)),
  );
  let times: MessageTimes | undefined;
  render(
    draw({
      messages: [
        { id: "t1", role: "user", content: "Hello" },
        { id: "t2", role: "assistant", content: "Hi" },
      ],
      onTimes: (now) => {
        times = now;
      },
    }),
  );
  await waitFor(() => expect(times?.at.size).toBe(100));
  act(() => times?.readTo("t1"));
  await settleReactWork();
  expect(asked).toHaveLength(1);
});
