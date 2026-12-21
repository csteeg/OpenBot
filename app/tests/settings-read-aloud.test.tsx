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
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ReadAloudPreference } from "@/components/settings/read-aloud-preference";
import {
  settingsAsked,
  settingsScreenOf,
} from "@/components/settings-tools/update-my-settings-card";
import { authKeys } from "@/lib/auth/queries";
import { queryClient } from "@/query-client";
import { PREFERENCES_PATH } from "./accounts-api";
import { settleReactWork } from "./settle-react-work";

/**
 * SETTINGS: READ ALOUD.
 *
 * Under General, a person chooses who reads a Bot's reply to them: no Read aloud button, or one of
 * the installation's voices (the default first, marked). The default is saved as no choice. The row
 * is there only where the installation offers reading.
 */

const DEPLOYMENT = "/api/v2/organizations/default/deployment";
const SPEECH = "/api/v2/organizations/default/speech";
const NativeEvent = Event;
const originalFetch = globalThis.fetch;
const realAudio = globalThis.Audio;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
const realSynth = Object.getOwnPropertyDescriptor(
  globalThis,
  "speechSynthesis",
);
const realLanguage = Object.getOwnPropertyDescriptor(
  globalThis.navigator ?? {},
  "language",
);

const SERVER_VOICES = {
  voices: [
    { id: "nl-NL-ColetteNeural", name: "Colette", language: "nl-NL" },
    { id: "nl-NL-FennaNeural", name: "Fenna", language: "nl-NL" },
  ],
  defaultVoice: "nl-NL-FennaNeural",
};

let offer: "server" | "device" | null;
let stored: string | null;
let patches: unknown[];
let speech: { text: string; voice?: string }[];

class Synth extends EventTarget {
  speaking = false;
  voices: Partial<SpeechSynthesisVoice>[] = [];
  getVoices() {
    return this.voices as SpeechSynthesisVoice[];
  }
  speak() {}
  cancel() {}
}

class FakeAudio extends EventTarget {
  src = "";
  paused = true;
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

function preferences() {
  return {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: false,
    dismissedNotices: [],
    narration: null,
    readAloudVoice: stored,
    skin: "opendots",
    proactive: "on",
  };
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" });
});
beforeEach(() => {
  queryClient.clear();
  offer = "server";
  stored = null;
  patches = [];
  speech = [];
  globalThis.Audio = FakeAudio as unknown as typeof Audio;
  URL.createObjectURL = () => "blob:fake/1";
  URL.revokeObjectURL = () => {};
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "alice",
    email: "alice@example.com",
    role: "user",
    onboarding: null,
  } as never);
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === DEPLOYMENT) return Response.json({ readAloud: offer });
      if (url.endsWith("/speech/voices")) return Response.json(SERVER_VOICES);
      if (url === SPEECH) {
        speech.push(JSON.parse(String(init?.body)));
        return new Response("mp3", {
          headers: { "content-type": "audio/mpeg" },
        });
      }
      if (url === PREFERENCES_PATH) {
        if (init?.method === "PATCH") {
          const body = JSON.parse(String(init.body));
          patches.push(body);
          if ("readAloudVoice" in body) stored = body.readAloudVoice;
        }
        return Response.json(preferences());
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
  if (realLanguage)
    Object.defineProperty(globalThis.navigator, "language", realLanguage);
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const REPLY = "You have **nothing** booked today.";
const MESSAGES: Message[] = [
  { id: "ask", role: "user", content: "What is on my calendar?" },
  { id: "reply", role: "assistant", content: REPLY },
];

function screen() {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider
        runtimeUrl="http://127.0.0.1:3010/api/copilotkit"
        enableInspector={false}
      >
        <ReadAloudPreference />
        <ChatTranscript
          busy={false}
          messages={MESSAGES}
          threadId="thread-settings-read-aloud"
        />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

async function options(view: ReturnType<typeof render>) {
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("combobox", { name: "Read aloud" }));
  return {
    user,
    names: view.getAllByRole("option").map((option) => option.textContent),
  };
}

test("an installation that offers no reading has no Read aloud setting", async () => {
  offer = null;
  const view = render(screen());
  await flush();
  expect(view.queryByRole("combobox", { name: "Read aloud" })).toBeNull();
});

test("the setting lists no button, then the default voice first, and shows the default selected", async () => {
  const view = render(screen());
  const box = await view.findByRole("combobox", { name: "Read aloud" });
  await waitFor(() => expect(box.textContent).toContain("Fenna (nl-NL)"));
  expect(box.textContent).toBe("Fenna (nl-NL) (default)");
  const { names } = await options(view);
  expect(names).toEqual([
    "No read aloud button",
    "Fenna (nl-NL) (default)",
    "Colette (nl-NL)",
  ]);
});

test("a voice that is no longer offered shows the default as selected", async () => {
  stored = "nl-NL-GoneNeural";
  const view = render(screen());
  const box = await view.findByRole("combobox", { name: "Read aloud" });
  await waitFor(() => expect(box.textContent).toBe("Fenna (nl-NL) (default)"));
});

test("choosing no button saves off, and a reply has no Read aloud under it", async () => {
  const view = render(screen());
  await flush();
  expect(view.queryAllByRole("button", { name: "Read aloud" })).toHaveLength(1);

  const { user } = await options(view);
  await user.click(
    await view.findByRole("option", { name: "No read aloud button" }),
  );
  await waitFor(() => expect(patches).toEqual([{ readAloudVoice: "off" }]));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Read aloud" })).toBeNull(),
  );
  expect(
    view.queryAllByRole("button", { name: "Copy" }).length,
  ).toBeGreaterThan(0);
});

test("choosing Colette makes the next reading ask for her voice, and choosing the default goes back to no choice", async () => {
  const view = render(screen());
  await flush();

  const first = await options(view);
  await first.user.click(
    await view.findByRole("option", { name: "Colette (nl-NL)" }),
  );
  await waitFor(() =>
    expect(patches).toEqual([{ readAloudVoice: "nl-NL-ColetteNeural" }]),
  );
  await flush();
  await act(async () => {
    (
      view.getByRole("button", { name: "Read aloud" }) as HTMLButtonElement
    ).click();
  });
  await flush();
  expect(speech).toEqual([
    { text: "You have nothing booked today.", voice: "nl-NL-ColetteNeural" },
  ]);

  const second = await options(view);
  await second.user.click(
    await view.findByRole("option", { name: "Fenna (nl-NL) (default)" }),
  );
  await waitFor(() => expect(patches).toHaveLength(2));
  expect(patches[1]).toEqual({ readAloudVoice: null });
});

test("on this device, only the device's voices in the interface language are listed, the one the device would pick as default", async () => {
  offer = "device";
  Object.defineProperty(globalThis.navigator, "language", {
    value: "nl-NL",
    configurable: true,
  });
  const synth = new Synth();
  synth.voices = [
    { lang: "nl-NL", localService: true, voiceURI: "local-nl", name: "Xander" },
    { lang: "nl-BE", localService: true, voiceURI: "local-be", name: "Ellen" },
    { lang: "nl-NL", localService: false, voiceURI: "remote", name: "Remote" },
    {
      lang: "en-US",
      localService: true,
      voiceURI: "local-en",
      name: "Samantha",
    },
  ];
  Object.defineProperty(globalThis, "speechSynthesis", {
    value: synth,
    configurable: true,
  });
  const view = render(screen());
  await view.findByRole("combobox", { name: "Read aloud" });
  const { names } = await options(view);
  expect(names).toEqual([
    "No read aloud button",
    "Xander (nl-NL) (default)",
    "Ellen (nl-BE)",
  ]);
  synth.dispatchEvent(new NativeEvent("voiceschanged"));
});

test("a call of update_my_settings with readAloudVoice is titled Read aloud and points to General", () => {
  const args = { preferences: { readAloudVoice: "off" } };
  expect(settingsAsked(args, () => "")).toEqual(["Read aloud"]);
  const screenOf = settingsScreenOf(args);
  expect(screenOf.title).toBe("Your settings");
  expect(screenOf.link).toEqual({ to: "/settings", label: "Open Settings" });
});
