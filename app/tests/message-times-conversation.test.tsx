import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import { conversationPath } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * THE PERSON'S MESSAGE GETS ITS TIME AS THE BOT'S RUN STARTS, ONCE A TURN, through the real
 * conversation screen: the real provider, ChannelChat and its transcript, and a stock AG-UI agent
 * that knows nothing of OpenBot, played at the HTTP boundary.
 *
 * The server holds the person's message from the run's RUN_STARTED on, as OpenBot's does, and the
 * Bot's reply once its run has finished. The turn here is two runs in one stream, as AG-UI lets an
 * agent go on in a run after the one before it finished: the second RUN_STARTED reads nothing, and
 * the turn's end reads what the Bot said. The times are found by the `<time>` the transcript draws.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const encoder = new TextEncoder();
const BOT = "times-bot";
const channel: AgentChannel = {
  id: "times-channel",
  name: "Packing list",
  agentIds: [BOT],
  threadId: "times-thread",
  active: true,
  lastMessageAt: "2026-12-22T09:00:00.000Z",
};

/** A stock AG-UI agent: connected by its address, no OpenBot engine or model of its own. */
const PROFILE = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: BOT,
  name: "Packing list",
  title: "Packing list",
  roleDescription: "Makes packing lists.",
  avatarSeed: BOT,
  visibility: "private",
  endpoint: "https://packing-agent.example/ag-ui",
  builtIn: false,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
} as unknown as AgentProfile;

const ASK = "What should I pack for Lisbon?";
const FIRST = "Let me check the weather first.";
const SAID = "Pack a light waterproof jacket.";
const SAID_AT = new Date(Date.now() - 30_000).toISOString();
const EARLIER_AT = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
const ANSWERED_AT = new Date(Date.now() - 5_000).toISOString();

type Listed = {
  id: string;
  role: "person" | "bot";
  personId: string | null;
  botId: string | null;
  text: string;
  status: string;
  createdAt: string | null;
};

/** What the server's list of the conversation holds, oldest first. */
let listed: Listed[] = [];
/** Each read of the list, as asked. */
let asked: URLSearchParams[] = [];
/** The thread's stored messages. */
let stored: Message[] = [];
let runs: RunAgentInput[] = [];
/** Starts the turn's second run, and lets it finish. */
let startSecond = () => {};
let finishSecond = () => {};
let originalFetch: typeof fetch;

const frame = (event: unknown) =>
  encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function said(messageId: string, text: string) {
  return [
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
    { type: "TEXT_MESSAGE_END", messageId },
  ];
}

/**
 * The turn, as the agent streams it: a run that says it will look, finished, and a second run, its
 * answer, held open until the test lets it finish.
 */
function run(input: RunAgentInput): Response {
  runs.push(input);
  const person = input.messages.findLast((message) => message.role === "user");
  const threadId = input.threadId;
  return new NativeResponse(
    new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(
          frame({ type: "RUN_STARTED", threadId, runId: input.runId }),
        );
        // The server has the person's message from the run's start on.
        if (person) {
          stored = [...stored, person];
          listed = [
            ...listed,
            {
              id: person.id,
              role: "person",
              personId: "me",
              botId: null,
              text: ASK,
              status: "completed",
              createdAt: SAID_AT,
            },
          ];
        }
        for (const event of said("looking", FIRST))
          stream.enqueue(frame(event));
        stream.enqueue(
          frame({ type: "RUN_FINISHED", threadId, runId: input.runId }),
        );
        const second = `${input.runId}-2`;
        // The second run starts a moment later, once the first run's start has been read for.
        startSecond = () => {
          stream.enqueue(
            frame({ type: "RUN_STARTED", threadId, runId: second }),
          );
          for (const event of said("answer", SAID))
            stream.enqueue(frame(event));
        };
        finishSecond = () => {
          listed = [
            ...listed,
            ...["looking", "answer"].map((id) => ({
              id,
              role: "bot" as const,
              personId: "me",
              botId: BOT,
              text: id === "answer" ? SAID : FIRST,
              status: "completed",
              createdAt: ANSWERED_AT,
            })),
          ];
          stream.enqueue(
            frame({ type: "RUN_FINISHED", threadId, runId: second }),
          );
          stream.close();
        };
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** The conversation's list, newest first, with `after` as OpenBot answers it. */
function list(url: URL): Response {
  asked.push(url.searchParams);
  const newestFirst = [...listed].reverse();
  const after = url.searchParams.get("after");
  if (after !== null) {
    const end = newestFirst.findIndex((message) => message.id === after);
    if (end < 0)
      return NativeResponse.json(
        { error: "That message isn't in this conversation." },
        { status: 400 },
      );
    return NativeResponse.json({
      messages: newestFirst.slice(0, end),
      nextCursor: null,
    });
  }
  return NativeResponse.json({ messages: newestFirst, nextCursor: null });
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      const bots = answerBotsList(url, init, { visible: [PROFILE] });
      if (bots) return bots;
      if (url.pathname === botGrantsPath(BOT)) return botGrantsResponse();
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({ bot: PROFILE });
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) return sse([]);
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      if (url.pathname === conversationPath(channel.id, "/messages"))
        return list(url);
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(
          url.pathname,
        )
      )
        return new NativeResponse(null, { status: 204 });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/refused-turns$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ refusedTurns: [], nextCursor: null });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/join-tokens$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json(
          {
            joinToken: "jt",
            expiresAt: new Date(Date.now() + 30_000).toISOString(),
            threadId: channel.threadId,
            runId: null,
            lastRun: null,
            realtime: { clientUrl: "ws://localhost/client", topic: "thread" },
          },
          { status: 201 },
        );
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: stored });
      // What else the screen asks is not this test's business.
      return NativeResponse.json(
        { type: "about:blank", title: "Not found", status: 404 },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      );
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});

afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
  localStorage.clear();
  listed = [];
  asked = [];
  stored = [];
  runs = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A conversation already under way: a question and its answer, stored and listed. */
function underWay() {
  stored = [
    { id: "earlier-ask", role: "user", content: "Is it warm in Lisbon now?" },
    { id: "earlier-answer", role: "assistant", content: "Mild, about 15°C." },
  ];
  listed = [
    {
      id: "earlier-ask",
      role: "person",
      personId: "me",
      botId: null,
      text: "Is it warm in Lisbon now?",
      status: "completed",
      createdAt: EARLIER_AT,
    },
    {
      id: "earlier-answer",
      role: "bot",
      personId: "me",
      botId: BOT,
      text: "Mild, about 15°C.",
      status: "completed",
      createdAt: EARLIER_AT,
    },
  ];
}

function open() {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-12-22T09:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** Every time drawn under the person's own messages, by when it says it was. */
const ownTimes = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-slot="own-message-copy"] time')].map(
    (time) => time.getAttribute("datetime"),
  );
const readsAfter = () => asked.filter((read) => read.get("after") !== null);

test("with a stock AG-UI agent, the person's message gets its time as the first run of the turn starts, read for once", async () => {
  underWay();
  const view = open();
  await view.findByText("Mild, about 15°C.", {}, { timeout: 5_000 });
  await waitFor(() => expect(ownTimes(view.container)).toEqual([EARLIER_AT]));
  expect(readsAfter()).toHaveLength(0);

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(await view.findByRole("textbox", { name: "Message" }), ASK);
  await user.click(view.getByRole("button", { name: "Send message" }));

  // The first run has started: the person's message has its time, read after the answer before it.
  await view.findAllByText(FIRST, {}, { timeout: 5_000 });
  await waitFor(
    () => expect(ownTimes(view.container)).toEqual([EARLIER_AT, SAID_AT]),
    { timeout: 5_000 },
  );
  await settleReactWork();
  // The second run of the turn starts, and is still going: it reads nothing.
  startSecond();
  await view.findAllByText(SAID, {}, { timeout: 5_000 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await settleReactWork();
  expect(readsAfter().map((read) => read.get("after"))).toEqual([
    "earlier-answer",
  ]);
  expect(runs).toHaveLength(1);

  // The turn ends: only what was said after the person's message is read, and the answer has its time.
  finishSecond();
  await waitFor(
    () =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    { timeout: 10_000 },
  );
  const sent = runs[0]?.messages.findLast((message) => message.role === "user");
  await waitFor(
    () =>
      expect(readsAfter().map((read) => read.get("after"))).toEqual([
        "earlier-answer",
        sent?.id ?? "",
      ]),
    { timeout: 5_000 },
  );
  await waitFor(() =>
    expect(
      [...view.container.querySelectorAll("[data-reply-actions] time")].map(
        (time) => time.getAttribute("datetime"),
      ),
    ).toContain(ANSWERED_AT),
  );
}, 30_000);
