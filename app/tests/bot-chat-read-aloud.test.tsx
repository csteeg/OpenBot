import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitProvider,
  EventType,
  type RunAgentInput,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readAloudText } from "@openbot/shared/read-aloud";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { Observable } from "rxjs";
import { BotChatTranscript } from "@/components/channels/bot-chat-transcript";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * READ ALOUD ON A BOT'S OWN PAGE (/bot).
 *
 * The packaged chat draws a Bot's reply there (`BotChatTranscript`), and its toolbar has Read aloud
 * beside Copy, as a conversation's does. Pressing it asks the server for the speech of the reply's
 * words; moving to another conversation on the page is silent at once. The reply comes from a real
 * AG-UI agent through CopilotKit's real provider and the real packaged chat.
 */

const SPEECH = "/api/v2/organizations/default/speech";
const DEPLOYMENT = "/api/v2/organizations/default/deployment";
const REPLY = "Your **forecast** is ready. Revenue is up four percent.";
const originalFetch = globalThis.fetch;
const realAudio = globalThis.Audio;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;

let speech: { body: { text: string }; signal: AbortSignal | undefined }[] = [];
let audios: FakeAudio[] = [];

/** An audio element as a browser has it: play() answers a Promise, pause() stops. */
class FakeAudio extends EventTarget {
  src = "";
  paused = true;
  constructor() {
    super();
    audios.push(this);
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" });
});
beforeEach(() => {
  queryClient.clear();
  speech = [];
  audios = [];
  globalThis.Audio = FakeAudio as unknown as typeof Audio;
  URL.createObjectURL = () => "blob:fake/1";
  URL.revokeObjectURL = () => {};
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === SPEECH) {
        speech.push({
          body: JSON.parse(String(init?.body)),
          signal: init?.signal ?? undefined,
        });
        // Open until it is aborted, so the reading is still going when the test moves on.
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        });
      }
      if (url === DEPLOYMENT) return Response.json({ readAloud: "server" });
      if (url.endsWith("/speech/voices")) {
        return Response.json({ voices: [], defaultVoice: "" });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.Audio = realAudio;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** A Bot whose one run answers with `REPLY`. */
class AnsweringBot extends AbstractAgent {
  constructor() {
    super({ agentId: "bot", threadId: "thread-1" });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    const ids = { threadId: input.threadId, runId: input.runId };
    const events = [
      { type: EventType.RUN_STARTED, ...ids },
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId: "answer-1",
        role: "assistant",
      },
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "answer-1",
        delta: REPLY,
      },
      { type: EventType.TEXT_MESSAGE_END, messageId: "answer-1" },
      { type: EventType.RUN_FINISHED, ...ids },
    ] as unknown as BaseEvent[];
    return new Observable<BaseEvent>((subscriber) => {
      for (const event of events) subscriber.next(event);
      subscriber.complete();
    });
  }
}

type Core = ReturnType<typeof useCopilotKit>["copilotkit"];

/** The Bot's page as /bot draws its conversation, after the Bot answered once. */
async function answeredBotPage() {
  const bot = new AnsweringBot();
  let core: Core | undefined;
  function Hold() {
    core = useCopilotKit().copilotkit;
    return null;
  }
  const page = (threadId: string) => (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider agents__unsafe_dev_only={{ bot }}>
        <Hold />
        <BotChatTranscript agentId="bot" threadId={threadId} />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
  const view = render(page("thread-1"));
  await waitFor(() => expect(core).toBeDefined());
  await act(async () => {
    await (core as Core).runAgent({ agent: bot });
  });
  const button = await view.findByRole("button", { name: "Read aloud" });
  return { view, button, page };
}

test("/bot has Read aloud under a Bot's reply, which asks for the reply's words and becomes Stop reading", async () => {
  const { view, button } = await answeredBotPage();
  expect(
    view.queryAllByRole("button", { name: "Copy" }).length,
  ).toBeGreaterThan(0);

  fireEvent.click(button);

  await waitFor(() => expect(speech).toHaveLength(1));
  expect(speech[0]?.body).toEqual({ text: readAloudText(REPLY) });
  await view.findByRole("button", { name: "Stop reading" });
  expect(view.queryByRole("button", { name: "Read aloud" })).toBeNull();
});

test("/bot stops reading when the page moves to another conversation", async () => {
  const { view, button, page } = await answeredBotPage();
  fireEvent.click(button);
  await waitFor(() => expect(speech).toHaveLength(1));
  expect(speech[0]?.signal?.aborted).toBe(false);

  view.rerender(page("thread-2"));

  await waitFor(() => expect(speech[0]?.signal?.aborted).toBe(true));
  expect(audios.every((audio) => audio.paused)).toBe(true);
});
