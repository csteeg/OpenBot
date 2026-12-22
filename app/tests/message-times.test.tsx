import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { PAUSE_MS } from "@openbot/shared/message-times";
import { formatDateTime } from "@openbot/shared/time-text";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { useEffect } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  type MessageTimes,
  useMessageTimes,
} from "@/components/channels/message-times";
import { attachmentUrl } from "@/lib/channels/attachments";
import { useSharedNow } from "@/lib/elapsed";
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
 * paged with `limit` and `cursor`, and only what was said after a message with `after` (400 for one
 * it doesn't hold), as OpenBot's does.
 */

const CHANNEL = "conv-times";
const OTHER_CHANNEL = "conv-times-other";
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

/** What the server's list holds, oldest first: of {@link CHANNEL}, and of {@link OTHER_CHANNEL}. */
let listed: Listed[] = [];
let listedElsewhere: Listed[] = [];
/** Each read of the list, as asked, and of which conversation. */
let asked: URLSearchParams[] = [];
let askedOf: string[] = [];
/** How the server answers a read of an older page (`cursor`), where a test makes it misbehave. */
let olderPage: ((cursor: string) => Response) | null = null;
/** Older pages wait for this before they are answered, where a test holds them on the way. */
let olderHeld: Promise<void> | null = null;
/** A server from before `after`, which answers its newest page as if `after` were absent. */
let knowsAfter = true;
let originalFetch: typeof fetch;

async function answer(url: URL, held: readonly Listed[]): Promise<Response> {
  asked.push(url.searchParams);
  const limit = Number(url.searchParams.get("limit") ?? "50");
  const newestFirst = [...held].reverse();
  const after = url.searchParams.get("after");
  if (after !== null && knowsAfter) {
    const end = newestFirst.findIndex((message) => message.id === after);
    if (end < 0)
      return Response.json(
        { error: "That message isn't in this conversation." },
        { status: 400 },
      );
    return Response.json({
      messages: newestFirst.slice(0, Math.min(end, limit)),
      nextCursor: end > limit ? btoa(String(limit)) : null,
    });
  }
  const cursor = url.searchParams.get("cursor");
  if (cursor !== null && olderHeld) await olderHeld;
  if (cursor !== null && olderPage) return olderPage(cursor);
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
    for (const [channel, held] of [
      [CHANNEL, listed],
      [OTHER_CHANNEL, listedElsewhere],
    ] as const)
      if (url.pathname === conversationPath(channel, "/messages")) {
        askedOf.push(channel);
        return answer(url, held);
      }
    return Response.json({ error: "Not found" }, { status: 404 });
  }) as typeof fetch;
});

beforeEach(() => {
  queryClient.clear();
  asked = [];
  askedOf = [];
  olderPage = null;
  olderHeld = null;
  knowsAfter = true;
  listedElsewhere = [];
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
  channel = CHANNEL,
  messages,
  busy = false,
  turnsStarted = 0,
  onTimes,
}: {
  channel?: string;
  messages: Message[];
  busy?: boolean;
  /** How many runs the server said RUN_STARTED for, as the conversation screen counts them. */
  turnsStarted?: number;
  onTimes?: (times: MessageTimes) => void;
}) {
  const times = useMessageTimes(channel, BOT, messages, busy, turnsStarted);
  useEffect(() => {
    onTimes?.(times);
  }, [times, onTimes]);
  return (
    <ChatTranscript
      busy={busy}
      conversationId={channel}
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
    '[data-reply-actions] [data-slot="message-time"]',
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

const NOW_WORDS = new Intl.RelativeTimeFormat(undefined, {
  numeric: "auto",
}).format(0, "second");

test("the person's message gets its time as the Bot's run starts, the reply as the turn ends, reading only what is new", async () => {
  listed = [
    person("u1", "What's on today?", ago(PAUSE_MS * 2)),
    bot("a1", "Two meetings.", ago(PAUSE_MS * 2 - 10_000)),
  ];
  const before = thread(listed);
  const view = render(draw({ messages: before }));
  await waitFor(() =>
    expect(timesIn(view.container, '[data-slot="own-message-copy"]')).toEqual([
      ago(PAUSE_MS * 2),
    ]),
  );
  expect(asked).toHaveLength(1);

  // The person sends: the turn begins on screen, before the run reaches the server. Nothing is read.
  const sent: Message[] = [
    ...before,
    { id: "u2", role: "user", content: "And tomorrow?" },
  ];
  view.rerender(draw({ messages: sent, busy: true }));
  await settleReactWork();
  expect(asked).toHaveLength(1);

  // The run starts (RUN_STARTED): the server holds their message now.
  listed = [...listed, person("u2", "And tomorrow?", ago(60_000))];
  view.rerender(draw({ messages: sent, busy: true, turnsStarted: 1 }));
  // Their message has its time and, after the pause, its day line, while the Bot is still at work.
  await waitFor(() =>
    expect(timesIn(view.container, "[data-day-line]")).toEqual([
      ago(PAUSE_MS * 2),
      ago(60_000),
    ]),
  );
  expect(timesIn(view.container, '[data-slot="own-message-copy"]')).toEqual([
    ago(PAUSE_MS * 2),
    ago(60_000),
  ]);
  // Only what was said after the newest message held was asked for, not the first page again.
  expect(asked).toHaveLength(2);
  expect(asked[1]?.get("after")).toBe("a1");
  expect(asked[1]?.get("cursor")).toBeNull();

  // The reply streams in: not in the list yet, no time, and nothing is read for it.
  const answered: Message[] = [
    ...sent,
    { id: "a2", role: "assistant", content: "One meeting." },
  ];
  view.rerender(draw({ messages: answered, busy: true, turnsStarted: 1 }));
  await settleReactWork();
  expect(asked).toHaveLength(2);

  // The server keeps the reply; the run ends.
  listed = [...listed, bot("a2", "One meeting.", ago(30_000))];
  view.rerender(draw({ messages: answered, busy: false, turnsStarted: 1 }));
  await waitFor(() =>
    expect(timesIn(view.container, "[data-reply-actions]")).toContain(
      ago(30_000),
    ),
  );
  expect(asked).toHaveLength(3);
  expect(asked[2]?.get("after")).toBe("u2");
  // Said less than a minute ago: "now", not a count of seconds that would go stale.
  const newest = view.container.querySelectorAll(
    '[data-reply-actions] [data-slot="message-time"] [aria-hidden]',
  );
  expect(newest[newest.length - 1]?.textContent).toBe(NOW_WORDS);
});

test("a message read after that went (400) reads the first page whole", async () => {
  listed = [
    person("u1", "Hello", ago(10 * 60_000)),
    bot("a1", "Hi", ago(9 * 60_000)),
  ];
  const view = render(draw({ messages: thread(listed) }));
  await waitFor(() => expect(asked).toHaveLength(1));
  await settleReactWork();

  // The Bot's reply was deleted; the person asks again.
  listed = [
    person("u1", "Hello", ago(10 * 60_000)),
    person("u2", "Still there?", ago(60_000)),
  ];
  view.rerender(
    draw({ messages: thread(listed), busy: true, turnsStarted: 1 }),
  );
  await waitFor(() =>
    expect(timesIn(view.container, '[data-slot="own-message-copy"]')).toEqual([
      ago(10 * 60_000),
      ago(60_000),
    ]),
  );
  expect(asked.map((read) => read.get("after"))).toEqual([null, "a1", null]);
  expect(asked[2]?.get("cursor")).toBeNull();
});

test("Copy keeps the keyboard's focus as the reply's time arrives", async () => {
  listed = [person("u1", "Hello", ago(10 * 60_000))];
  const turn: Message[] = [
    ...thread(listed),
    { id: "a1", role: "assistant", content: "Hi" },
  ];
  const view = render(draw({ messages: turn, busy: true }));
  await waitFor(() => expect(asked).toHaveLength(1));
  view.rerender(draw({ messages: turn, busy: false }));
  await waitFor(() => expect(asked).toHaveLength(2));
  await settleReactWork();
  const copy = view.container.querySelector(
    "[data-reply-actions] button",
  ) as HTMLButtonElement;
  expect(view.container.querySelector("[data-reply-actions] time")).toBeNull();
  act(() => copy.focus());
  expect(document.activeElement).toBe(copy);

  // The server keeps the reply; the person's next message starts a run, whose read brings the
  // reply's time, drawn beside Copy.
  listed = [
    ...listed,
    bot("a1", "Hi", ago(30_000)),
    person("u2", "Thanks", ago(10_000)),
  ];
  view.rerender(
    draw({
      messages: [...turn, { id: "u2", role: "user", content: "Thanks" }],
      busy: true,
      turnsStarted: 1,
    }),
  );
  await waitFor(() =>
    expect(timesIn(view.container, "[data-reply-actions]")).toEqual([
      ago(30_000),
    ]),
  );
  // The same button, still focused: not drawn anew.
  expect(copy.isConnected).toBe(true);
  expect(document.activeElement).toBe(copy);
});

test("going back to another conversation while one is busy reads nothing more of either", async () => {
  listed = [person("u1", "Hello", ago(60_000))];
  listedElsewhere = [person("o1", "Elsewhere", ago(60_000))];
  const elsewhere = () =>
    draw({
      channel: OTHER_CHANNEL,
      messages: thread(listedElsewhere),
      busy: false,
    });
  const view = render(elsewhere());
  await waitFor(() => expect(asked).toHaveLength(1));
  view.rerender(draw({ messages: thread(listed), busy: true }));
  await waitFor(() => expect(asked).toHaveLength(2));
  await settleReactWork();
  view.rerender(elsewhere());
  await waitFor(() =>
    expect(timesIn(view.container, '[data-slot="own-message-copy"]')).toEqual([
      ago(60_000),
    ]),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  await settleReactWork();
  // Each conversation read as it opened, and no more: leaving a busy one is no turn ending in the other.
  expect(askedOf).toEqual([OTHER_CHANNEL, CHANNEL, OTHER_CHANNEL]);
  expect(asked.map((read) => read.get("after"))).toEqual([null, null, null]);
});

/*
 * happy-dom lays nothing out, so the reader's place is stated rather than measured: near the top,
 * where the transcript draws the page of rows above as it does when a person scrolls back, until
 * that page is drawn and has pushed them down (transcript-pages.test.tsx).
 */
function scrollBack(container: HTMLElement) {
  const viewport = container.querySelector(
    '[data-slot="message-scroller-viewport"]',
  ) as HTMLElement;
  const rows = () => container.querySelectorAll("[data-message-id]").length;
  const drawn = rows();
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: 5000,
  });
  Object.defineProperty(viewport, "scrollTop", {
    configurable: true,
    get: () => (rows() > drawn ? 3000 : 100),
  });
  fireEvent.scroll(viewport);
}

/** A document the person sent with no words: a row of its own, `<id>:attachments`. */
const sentFile = (id: string): Message => ({
  id,
  role: "user",
  content: [
    {
      type: "document",
      source: { type: "url", value: attachmentUrl(`att-${id}`) },
      metadata: { attachmentId: `att-${id}`, filename: "minutes.pdf" },
    },
  ],
});

/**
 * Sixty messages, m0 the oldest, m20 a file the person sent with no words, and four steps of the
 * Bot's before each, which the server's list holds and the transcript doesn't draw: a page of times
 * covers twenty messages. Between m39 and m40, a long run of steps: a whole page with none of the
 * transcript's messages.
 */
function longConversation(): { messages: Message[]; rows: Listed[] } {
  const rows: Listed[] = [];
  const messages: Message[] = [];
  let minutesAgo = 500;
  const said = () => {
    minutesAgo -= 1;
    return ago(minutesAgo * 60_000);
  };
  for (let index = 0; index < 60; index += 1) {
    if (index === 40)
      for (let step = 0; step < 100; step += 1)
        rows.push(bot(`run-${step}`, `Run step ${step}`, said()));
    for (let step = 0; step < 4; step += 1)
      rows.push(bot(`m${index}-step${step}`, `Step ${step}`, said()));
    const id = `m${index}`;
    const row =
      index % 2 === 0
        ? person(id, `Question ${index}`, said())
        : bot(id, `Answer ${index}`, said());
    rows.push(row);
    messages.push(...(index === 20 ? [sentFile(id)] : thread([row])));
  }
  return { messages, rows };
}

const dayLineOver = (container: HTMLElement, rowId: string) =>
  container
    .querySelector(`[data-message-id="${rowId}"] [data-day-line] time`)
    ?.getAttribute("datetime");

test("scrolling back to older messages reads their times, past a page that holds none of them", async () => {
  const { messages, rows } = longConversation();
  listed = rows;
  let times: MessageTimes | undefined;
  const view = render(
    draw({
      messages,
      onTimes: (now) => {
        times = now;
      },
    }),
  );
  // The transcript opens at its newest twenty messages, m40 to m59, which the first page covers.
  await waitFor(() => expect(times?.at.has("m40")).toBe(true));
  await settleReactWork();
  expect(asked).toHaveLength(1);
  expect(times?.at.has("m39")).toBe(false);

  // Scrolled back, the transcript draws m20 (a file, a row of its own) to m39, and their times are
  // read: past the page of the run, which holds none of them, to the page that holds them.
  act(() => scrollBack(view.container));
  await waitFor(
    () =>
      expect(dayLineOver(view.container, "m20:attachments")).toBe(
        rows.find((row) => row.id === "m20")?.createdAt,
      ),
    { timeout: 5_000 },
  );
  expect(asked).toHaveLength(3);
  expect(asked.slice(1).every((read) => read.get("cursor") !== null)).toBe(
    true,
  );
  await settleReactWork();
  expect(asked).toHaveLength(3);
}, 20_000);

test("an older page that fails isn't asked for again until the person scrolls further back", async () => {
  const { messages, rows } = longConversation();
  listed = rows;
  olderPage = () =>
    Response.json({ error: "Something went wrong." }, { status: 500 });
  const view = render(draw({ messages }));
  await waitFor(() => expect(asked).toHaveLength(1));
  await settleReactWork();

  act(() => scrollBack(view.container));
  const olderReads = () => asked.filter((read) => read.get("cursor")).length;
  await waitFor(() => expect(olderReads()).toBeGreaterThan(0));
  // Its one retry, then nothing more: the reads stop, however long it is left.
  await waitFor(
    () =>
      expect(
        queryClient.isFetching({ queryKey: ["channels", "message-times"] }),
      ).toBe(0),
    { timeout: 5_000 },
  );
  const failed = olderReads();
  expect(failed).toBeLessThanOrEqual(2);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await settleReactWork();
  expect(olderReads()).toBe(failed);

  // A run starts and what is new goes onto the first page, which clears the read's own error: the
  // page that failed is still not asked again.
  listed = [...rows, person("m60", "One more thing", ago(30_000))];
  const more: Message[] = [
    ...messages,
    { id: "m60", role: "user", content: "One more thing" },
  ];
  view.rerender(draw({ messages: more, busy: true, turnsStarted: 1 }));
  await waitFor(() =>
    expect(timesIn(view.container, '[data-slot="own-message-copy"]')).toContain(
      ago(30_000),
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  await settleReactWork();
  expect(olderReads()).toBe(failed);

  // The server answers again; scrolled further back, the older pages are read.
  olderPage = null;
  view.rerender(draw({ messages: more, turnsStarted: 1 }));
  act(() => scrollBack(view.container));
  await waitFor(
    () =>
      expect(dayLineOver(view.container, "m0")).toBe(
        rows.find((row) => row.id === "m0")?.createdAt,
      ),
    { timeout: 5_000 },
  );
}, 20_000);

test("a server whose older pages never end is asked a bounded number of times", async () => {
  const servers: Record<string, (cursor: string) => Response> = {
    // The same cursor again: no page after it is asked for.
    "repeats its cursor": (cursor) =>
      Response.json({
        messages: [bot(`again-${cursor}`, "Again", ago(DAY))],
        nextCursor: cursor,
      }),
    // A new cursor each time, and the same page: a page with nothing new ends the reading.
    "repeats its page": (cursor) =>
      Response.json({
        messages: [bot("same", "Same", ago(DAY))],
        nextCursor: `${cursor}+`,
      }),
    // A new page each time, of messages the transcript doesn't draw: the cap ends it.
    "never ends": (cursor) =>
      Response.json({
        messages: [bot(`new-${cursor}`, "New", ago(DAY))],
        nextCursor: `${cursor}+`,
      }),
  };
  const bounds: Record<string, number> = {
    "repeats its cursor": 1,
    "repeats its page": 2,
    // Ten pages for one oldest message drawn, and no more.
    "never ends": 10,
  };
  for (const [name, server] of Object.entries(servers)) {
    queryClient.clear();
    asked = [];
    const { messages, rows } = longConversation();
    listed = rows;
    olderPage = server;
    const view = render(draw({ messages }));
    await waitFor(() => expect(asked).toHaveLength(1));
    await settleReactWork();
    act(() => scrollBack(view.container));
    // Up to ten reads one after another: more than the default second on a busy machine.
    await waitFor(
      () =>
        expect(asked.filter((read) => read.get("cursor")).length).toBe(
          bounds[name] as number,
        ),
      { timeout: 5_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await settleReactWork();
    expect({
      name,
      reads: asked.filter((read) => read.get("cursor")).length,
    }).toEqual({ name, reads: bounds[name] as number });
    view.unmount();
  }
}, 30_000);

test("a run that starts while an older page is on its way: what is new is kept when that page lands", async () => {
  const { messages, rows } = longConversation();
  listed = rows;
  const view = render(draw({ messages }));
  await waitFor(() => expect(asked).toHaveLength(1));
  await settleReactWork();

  // Scrolled back: the page after the first is asked for, and held on its way.
  let land = () => {};
  olderHeld = new Promise((resolve) => {
    land = resolve;
  });
  act(() => scrollBack(view.container));
  await waitFor(() => expect(asked).toHaveLength(2));

  // Meanwhile the person sends, and the run carrying their message starts.
  listed = [...rows, person("m60", "One more thing", ago(30_000))];
  const more: Message[] = [
    ...messages,
    { id: "m60", role: "user", content: "One more thing" },
  ];
  view.rerender(draw({ messages: more, busy: true, turnsStarted: 1 }));
  await settleReactWork();

  // The page lands (the run's steps: none of the transcript), and reading goes on to the page that
  // holds m20; the read of what is new goes too, and neither puts back what the other added.
  olderHeld = null;
  act(() => land());
  await waitFor(
    () =>
      expect(dayLineOver(view.container, "m20:attachments")).toBe(
        rows.find((row) => row.id === "m20")?.createdAt,
      ),
    { timeout: 5_000 },
  );
  await waitFor(() =>
    expect(timesIn(view.container, '[data-slot="own-message-copy"]')).toContain(
      ago(30_000),
    ),
  );
  await settleReactWork();
  expect(timesIn(view.container, '[data-slot="own-message-copy"]')).toContain(
    ago(30_000),
  );
  expect(asked.filter((read) => read.get("after"))).toHaveLength(1);
}, 20_000);

test("a server that doesn't know after: its newest page goes in front, and what the first page held stays", async () => {
  const { messages, rows } = longConversation();
  listed = rows;
  knowsAfter = false;
  let times: MessageTimes | undefined;
  const onTimes = (now: MessageTimes) => {
    times = now;
  };
  const view = render(draw({ messages, onTimes }));
  await waitFor(() => expect(times?.at.has("m40")).toBe(true));

  // Five more messages: the newest page now ends before m40.
  const said: Listed[] = [
    ...Array.from({ length: 4 }, (_, step) =>
      bot(`m60-step${step}`, `Step ${step}`, ago(40_000 - step * 1000)),
    ),
    person("m60", "One more thing", ago(30_000)),
  ];
  listed = [...rows, ...said];
  view.rerender(
    draw({
      messages: [
        ...messages,
        { id: "m60", role: "user", content: "One more thing" },
      ],
      busy: true,
      turnsStarted: 1,
      onTimes,
    }),
  );
  await waitFor(() => expect(times?.at.get("m60")).toBe(ago(30_000)));
  // Asked with after, answered with the newest page, which no longer holds m40: its time stays.
  expect(asked[1]?.get("after")).toBe("m59");
  expect(times?.at.get("m40")).toBe(
    rows.find((row) => row.id === "m40")?.createdAt as string,
  );
  // Read once more, no more.
  await settleReactWork();
  expect(asked).toHaveLength(2);
});

test("once the older pages are let go, scrolled-back messages are read again from a fresh count", async () => {
  const { messages, rows } = longConversation();
  listed = rows;
  // Older pages that never reach the transcript: the ten-page count runs out.
  olderPage = (cursor) =>
    Response.json({
      messages: [bot(`new-${cursor}`, "New", ago(DAY))],
      nextCursor: `${cursor}+`,
    });
  const view = render(draw({ messages }));
  await waitFor(() => expect(asked).toHaveLength(1));
  await settleReactWork();
  act(() => scrollBack(view.container));
  const olderReads = () => asked.filter((read) => read.get("cursor")).length;
  await waitFor(() => expect(olderReads()).toBe(10), { timeout: 5_000 });

  // The newest message read after went (400): the first page is read whole and the older pages let
  // go; the oldest message drawn is the same, and it gets ten pages again.
  listed = rows.filter((row) => row.id !== "m59");
  view.rerender(
    draw({
      messages: messages.filter((message) => message.id !== "m59"),
      busy: true,
      turnsStarted: 1,
    }),
  );
  await waitFor(() => expect(olderReads()).toBe(20), { timeout: 5_000 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await settleReactWork();
  expect(olderReads()).toBe(20);
}, 20_000);

test("the screen's clock, left a long while, reads the time anew for the first row drawn", () => {
  const drawnAt: number[] = [];
  function Clock() {
    drawnAt.push(useSharedNow());
    return null;
  }
  const later = Date.now() + 10 * 60_000;
  setSystemTime(new Date(later));
  try {
    render(<Clock />);
    expect(drawnAt[0]).toBeGreaterThanOrEqual(later);
  } finally {
    setSystemTime();
  }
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
