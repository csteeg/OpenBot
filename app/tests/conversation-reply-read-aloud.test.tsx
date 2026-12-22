import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readAloudText } from "@openbot/shared/read-aloud";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Toaster } from "@/components/ui/toast";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * READ ALOUD UNDER A BOT'S REPLY.
 *
 * A finished reply has a Read aloud button beside Copy when the installation offers reading and
 * the reply has words to say. Pressing it asks the server for the speech of the reply's words and
 * plays it; the same button, now Stop reading, silences it. Leaving the conversation is silent at
 * once. A failure is told in the app's own notice, and the button is Read aloud again.
 */

const SPEECH = "/api/v2/organizations/default/speech";
const DEPLOYMENT = "/api/v2/organizations/default/deployment";
// The fakes extend the runtime's own EventTarget, so they dispatch its own Event, not happy-dom's.
const NativeEvent = Event;
const originalFetch = globalThis.fetch;
const realAudio = globalThis.Audio;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
const realSynth = Object.getOwnPropertyDescriptor(
  globalThis,
  "speechSynthesis",
);

let speech: { body: { text: string }; signal: AbortSignal | undefined }[] = [];
/** What the speech route answers; "hold" leaves the request open until it is aborted. */
let speechAnswer: "audio" | "hold" | 503 = "audio";
let offer: "server" | "device" | null = "server";
let audios: FakeAudio[] = [];

class Synth extends EventTarget {
  speaking = false;
  voices: Partial<SpeechSynthesisVoice>[] = [];
  getVoices() {
    return this.voices as SpeechSynthesisVoice[];
  }
  speak() {
    this.speaking = true;
  }
  cancel() {
    this.speaking = false;
  }
}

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
  speechAnswer = "audio";
  offer = "server";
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
        if (speechAnswer === 503) {
          return new Response(
            JSON.stringify({
              type: "about:blank",
              title: "Service unavailable",
              status: 503,
              code: "SERVICE_UNAVAILABLE",
            }),
            {
              status: 503,
              headers: { "content-type": "application/problem+json" },
            },
          );
        }
        if (speechAnswer === "hold") {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          });
        }
        return new Response("mp3", {
          headers: { "content-type": "audio/mpeg" },
        });
      }
      if (url === DEPLOYMENT) return Response.json({ readAloud: offer });
      if (url.endsWith("/speech/voices")) {
        return Response.json({ voices: [], defaultVoice: "" });
      }
      return Response.json({
        version: "fixture",
        agents: {},
        mode: "sse",
        telemetryDisabled: true,
      });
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
  if (realSynth)
    Object.defineProperty(globalThis, "speechSynthesis", realSynth);
  else Reflect.deleteProperty(globalThis, "speechSynthesis");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const REPLY = "You have **nothing** booked today.";

function conversation(reply: string): Message[] {
  return [
    { id: "ask", role: "user", content: "What is on my calendar?" },
    { id: "reply", role: "assistant", content: reply },
  ];
}

function transcript(messages: Message[], threadId = "thread-read-aloud") {
  return (
    <Conversation>
      <ChatTranscript busy={false} messages={messages} threadId={threadId} />
      <Toaster />
    </Conversation>
  );
}

function Conversation({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider
        runtimeUrl="http://127.0.0.1:3010/api/copilotkit"
        enableInspector={false}
      >
        {children}
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

/** Lets the capability, the voices and a pending request settle. */
async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

test("a deployment that offers no reading has no Read aloud", async () => {
  offer = null;
  const view = render(transcript(conversation(REPLY)));
  await flush();
  expect(
    view.queryAllByRole("button", { name: "Copy" }).length,
  ).toBeGreaterThan(0);
  expect(view.queryByRole("button", { name: "Read aloud" })).toBeNull();
});

test("a transcript drawn without a query client draws its reply with Copy and no Read aloud", async () => {
  // Some views draw a transcript outside the app's query client (a test, an embed). The server's
  // offer can't be asked there, so the reply is drawn without Read aloud rather than failing.
  const view = render(
    <CopilotKitProvider
      runtimeUrl="http://127.0.0.1:3010/api/copilotkit"
      enableInspector={false}
    >
      <ChatTranscript
        busy={false}
        messages={conversation(REPLY)}
        threadId="thread-no-client"
      />
    </CopilotKitProvider>,
  );
  await flush();
  expect(
    view.queryAllByRole("button", { name: "Copy" }).length,
  ).toBeGreaterThan(0);
  expect(view.queryByRole("button", { name: "Read aloud" })).toBeNull();
  expect(speech).toHaveLength(0);
});

test("Read aloud asks the server for the reply's words and becomes Stop reading, which stops it", async () => {
  const view = render(transcript(conversation(REPLY)));
  await flush();

  fireEvent.click(view.getByRole("button", { name: "Read aloud" }));
  await flush();
  expect(speech).toHaveLength(1);
  expect(speech[0]?.body).toEqual({ text: readAloudText(REPLY) });
  const stop = view.getByRole("button", { name: "Stop reading" });
  expect(view.queryByRole("button", { name: "Read aloud" })).toBeNull();

  fireEvent.click(stop);
  await flush();
  expect(view.getByRole("button", { name: "Read aloud" })).not.toBeNull();
  expect(audios.every((audio) => audio.paused)).toBe(true);
});

test("a reply of only code has no Read aloud, and Copy stays", async () => {
  const view = render(transcript(conversation("```ts\nconst a = 1;\n```")));
  await flush();
  expect(
    view.queryAllByRole("button", { name: "Copy" }).length,
  ).toBeGreaterThan(0);
  expect(view.queryByRole("button", { name: "Read aloud" })).toBeNull();
});

test("the person's own message gets no Read aloud", async () => {
  const view = render(transcript(conversation(REPLY)));
  await flush();
  expect(view.queryAllByRole("button", { name: "Read aloud" })).toHaveLength(1);
  const own = view.container.querySelector('[data-slot="own-message-copy"]');
  expect(own?.querySelector('[data-testid="read-aloud"]')).toBeNull();
});

test("leaving the conversation while a request is open aborts it and stops the sound", async () => {
  speechAnswer = "hold";
  const view = render(transcript(conversation(REPLY)));
  await flush();
  fireEvent.click(view.getByRole("button", { name: "Read aloud" }));
  await flush();
  expect(speech[0]?.signal?.aborted).toBe(false);

  view.unmount();
  await flush();
  expect(speech[0]?.signal?.aborted).toBe(true);
  expect(audios.every((audio) => audio.paused)).toBe(true);
});

test("moving to another conversation is silent too", async () => {
  speechAnswer = "hold";
  const view = render(transcript(conversation(REPLY)));
  await flush();
  fireEvent.click(view.getByRole("button", { name: "Read aloud" }));
  await flush();

  view.rerender(transcript(conversation(REPLY), "thread-other"));
  await flush();
  expect(speech[0]?.signal?.aborted).toBe(true);
  expect(view.getByRole("button", { name: "Read aloud" })).not.toBeNull();
});

test("on this device, Read aloud shows only when the device has a local voice in the language", async () => {
  offer = "device";
  Object.defineProperty(globalThis.navigator, "language", {
    value: "nl-NL",
    configurable: true,
  });
  const voices: Partial<SpeechSynthesisVoice>[] = [
    { lang: "nl-NL", localService: false, voiceURI: "remote", name: "Remote" },
  ];
  const synth = new Synth();
  synth.voices = voices;
  Object.defineProperty(globalThis, "speechSynthesis", {
    value: synth,
    configurable: true,
  });

  const view = render(transcript(conversation(REPLY)));
  await flush();
  expect(view.queryByRole("button", { name: "Read aloud" })).toBeNull();

  voices.push({
    lang: "nl-NL",
    localService: true,
    voiceURI: "local",
    name: "Local",
  });
  act(() => {
    synth.dispatchEvent(new NativeEvent("voiceschanged"));
  });
  await flush();
  expect(view.queryByRole("button", { name: "Read aloud" })).not.toBeNull();
});

test("a failed request tells the person in a notice and the button is Read aloud again", async () => {
  speechAnswer = 503;
  const view = render(transcript(conversation(REPLY)));
  await flush();
  fireEvent.click(view.getByRole("button", { name: "Read aloud" }));
  await flush();

  // Base UI keeps a notice aria-hidden until it has the focus, so it is found by its own slot.
  const notice = view.container.ownerDocument.querySelector(
    '[data-slot="toast"][data-type="error"]',
  );
  expect(notice).not.toBeNull();
  expect(notice?.textContent?.length).toBeGreaterThan(0);
  expect(view.getByRole("button", { name: "Read aloud" })).not.toBeNull();
  expect(view.queryByRole("button", { name: "Stop reading" })).toBeNull();
});

test("one reply leaving the view does not stop another being read", async () => {
  speechAnswer = "hold";
  const two: Message[] = [
    ...conversation(REPLY),
    { id: "ask-2", role: "user", content: "And tomorrow?" },
    { id: "reply-2", role: "assistant", content: "Tomorrow is free." },
  ];
  const view = render(transcript(two));
  await flush();
  const [first] = view.getAllByRole("button", { name: "Read aloud" });
  if (!first) throw new Error("No Read aloud");
  fireEvent.click(first);
  await flush();

  // The second reply goes away (as one scrolled out of a long list does); the first keeps sounding.
  view.rerender(transcript(conversation(REPLY)));
  await flush();
  expect(speech[0]?.signal?.aborted).toBe(false);
  expect(view.getByRole("button", { name: "Stop reading" })).not.toBeNull();
});
