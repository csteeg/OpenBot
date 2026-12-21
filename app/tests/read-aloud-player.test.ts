import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MAX_READ_ALOUD_CHARS,
  readAloudChunks,
  readAloudText,
} from "@openbot/shared/read-aloud";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { createSpeech } from "@/lib/api/generated/conversations/conversations";
import { organizationId } from "@/lib/api/request";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { createReadAloudPlayer, deviceVoice } from "@/lib/read-aloud/player";
import { useReadAloud } from "@/lib/read-aloud/use-read-aloud";
import { useReadAloudVoices } from "@/lib/read-aloud/voices";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

// The fakes extend the runtime's own EventTarget, so they dispatch its own Event, not happy-dom's.
const NativeEvent = Event;
const realFetch = globalThis.fetch;
const realAudio = globalThis.Audio;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
const realSynth = Object.getOwnPropertyDescriptor(
  globalThis,
  "speechSynthesis",
);

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  globalThis.Audio = realAudio;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** An audio element as a browser has it: play() answers a Promise, pause() stops, "ended" fires. */
class FakeAudio extends EventTarget {
  src = "";
  paused = true;
  played: string[] = [];
  unlocks = 0;
  /** What the next real play() rejects with, as a browser refusing autoplay does. */
  refuse: DOMException | null = null;
  play() {
    this.paused = false;
    if (this.src.startsWith("data:")) {
      this.unlocks++;
      return Promise.resolve();
    }
    this.played.push(this.src);
    if (this.refuse) return Promise.reject(this.refuse);
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  end() {
    this.paused = true;
    this.dispatchEvent(new NativeEvent("ended"));
  }
}

/** Object URLs as a browser keeps them: every one made must be revoked. */
function trackUrls() {
  const live = new Set<string>();
  let counter = 0;
  URL.createObjectURL = () => {
    const url = `blob:fake/${++counter}`;
    live.add(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    live.delete(url);
  };
  return live;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const mp3 = () => new Blob(["mp3"], { type: "audio/mpeg" });

/** `speak` that stays open until the test answers it, and records what it was asked. */
function speaker() {
  const asked: { text: string; voice: string | null; signal: AbortSignal }[] =
    [];
  const open: PromiseWithResolvers<Blob>[] = [];
  let running = 0;
  let mostAtOnce = 0;
  return {
    asked,
    open,
    mostAtOnce: () => mostAtOnce,
    speak(text: string, voice: string | null, signal: AbortSignal) {
      asked.push({ text, voice, signal });
      const pending = Promise.withResolvers<Blob>();
      open.push(pending);
      running++;
      mostAtOnce = Math.max(mostAtOnce, running);
      let settled = false;
      const settle = () => {
        if (!settled) running--;
        settled = true;
      };
      pending.promise.then(settle, settle);
      signal.addEventListener("abort", () => {
        // An aborted request is closed the moment the signal fires.
        settle();
        pending.reject(new DOMException("aborted", "AbortError"));
      });
      return pending.promise;
    },
  };
}

const LONG_ANSWER = [
  "First sentence goes here. ".repeat(100),
  "Second sentence goes here. ".repeat(100),
  "Third sentence goes here. ".repeat(100),
].join("\n\n");

function serverPlayer(
  speak: ReturnType<typeof speaker>["speak"],
  audio: FakeAudio,
  voice: string | null = null,
) {
  return createReadAloudPlayer({
    mode: "server",
    voice: () => voice,
    speak,
    language: () => "en-US",
    audio: () => audio as unknown as HTMLAudioElement,
  });
}

test("server mode asks for the chunks in order, one at a time, and plays them to the end", async () => {
  const urls = trackUrls();
  const audio = new FakeAudio();
  const fake = speaker();
  const player = serverPlayer(fake.speak, audio);
  const chunks = readAloudChunks(readAloudText(LONG_ANSWER));
  expect(chunks.length).toBeGreaterThanOrEqual(3);

  player.play("a", LONG_ANSWER);
  expect(player.getSnapshot()).toEqual({
    playing: "a",
    loading: true,
    error: null,
  });
  for (let index = 0; index < chunks.length; index++) {
    // A request leaves only once the one before it was answered.
    expect(fake.asked).toHaveLength(index + 1);
    expect(fake.asked[index]?.text).toBe(chunks[index] as string);
    fake.open[index]?.resolve(mp3());
    await tick();
    expect(audio.played).toHaveLength(index + 1);
    expect(player.getSnapshot().playing).toBe("a");
    audio.end();
    await tick();
  }

  expect(player.getSnapshot().playing).toBeNull();
  expect(fake.mostAtOnce()).toBe(1);
  for (const request of fake.asked) {
    expect(request.text.length).toBeLessThanOrEqual(MAX_READ_ALOUD_CHARS);
  }
  expect(urls.size).toBe(0);
});

test("stop during a running request aborts it, pauses the audio and goes quiet", async () => {
  const urls = trackUrls();
  const audio = new FakeAudio();
  const fake = speaker();
  const player = serverPlayer(fake.speak, audio);

  player.play("a", "Hello there. This is a short answer.");
  expect(fake.asked[0]?.signal.aborted).toBe(false);
  player.stop();

  expect(fake.asked[0]?.signal.aborted).toBe(true);
  expect(audio.paused).toBe(true);
  expect(player.getSnapshot()).toEqual({
    playing: null,
    loading: false,
    error: null,
  });
  await tick();
  expect(player.getSnapshot().error).toBeNull();
  expect(urls.size).toBe(0);
});

test("stop while audio plays pauses it and frees its url", async () => {
  const urls = trackUrls();
  const audio = new FakeAudio();
  const fake = speaker();
  const player = serverPlayer(fake.speak, audio);
  player.play("a", "Hello there. This is a short answer.");
  fake.open[0]?.resolve(mp3());
  await tick();
  expect(audio.paused).toBe(false);
  expect(urls.size).toBe(1);

  player.stop();

  expect(audio.paused).toBe(true);
  expect(urls.size).toBe(0);
  expect(player.getSnapshot().playing).toBeNull();
});

test("playing another answer aborts the first request before asking for the second, never two at once", async () => {
  trackUrls();
  const audio = new FakeAudio();
  const fake = speaker();
  const player = serverPlayer(fake.speak, audio);

  player.play("a", "Answer A is here.");
  player.play("b", "Answer B is here.");
  await tick();

  expect(fake.asked[0]?.signal.aborted).toBe(true);
  expect(fake.asked).toHaveLength(2);
  expect(fake.asked[1]?.text).toBe("Answer B is here.");
  expect(fake.mostAtOnce()).toBe(1);
  expect(player.getSnapshot().playing).toBe("b");
});

/** A speak whose first call hangs until aborted, like a request still open when the person moves on. */
function hangingThen(after: (call: number) => Promise<Blob>) {
  const calls: number[] = [];
  const started = Date.now();
  return {
    calls,
    speak(_text: string, _voice: string | null, signal: AbortSignal) {
      calls.push(Date.now() - started);
      if (calls.length === 1) {
        return new Promise<Blob>((_resolve, reject) =>
          signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        );
      }
      return after(calls.length);
    },
  };
}

test("a 429 right after an own abort is tried once more after 500 ms, then reported", async () => {
  trackUrls();
  const audio = new FakeAudio();
  const fake = hangingThen(async () => {
    throw Object.assign(new Error("Too many requests"), { status: 429 });
  });
  const player = serverPlayer(fake.speak, audio);

  player.play("a", "Some text to read.");
  player.play("b", "Some other text.");
  await waitFor(() => expect(player.getSnapshot().error).not.toBeNull(), {
    timeout: 3000,
  });

  expect(fake.calls).toHaveLength(3);
  expect((fake.calls[2] ?? 0) - (fake.calls[1] ?? 0)).toBeGreaterThanOrEqual(
    450,
  );
  expect(player.getSnapshot()).toEqual({
    playing: null,
    loading: false,
    error: "Too many requests",
  });
});

test("a 429 that clears on the retry after an own abort plays", async () => {
  trackUrls();
  const audio = new FakeAudio();
  const fake = hangingThen(async (call) => {
    if (call === 2)
      throw Object.assign(new Error("slow down"), { status: 429 });
    return mp3();
  });
  const player = serverPlayer(fake.speak, audio);

  player.play("a", "Some text to read.");
  player.play("b", "Some other text.");
  await waitFor(() => expect(audio.played).toHaveLength(1), { timeout: 3000 });

  expect(player.getSnapshot().error).toBeNull();
});

test("a real rate limit, with no abort before it, is reported at once without a retry", async () => {
  trackUrls();
  const audio = new FakeAudio();
  let calls = 0;
  const player = serverPlayer(async () => {
    calls++;
    throw Object.assign(new Error("Too many requests"), { status: 429 });
  }, audio);

  player.play("a", "Some text to read.");
  await waitFor(() =>
    expect(player.getSnapshot().error).toBe("Too many requests"),
  );
  await new Promise((resolve) => setTimeout(resolve, 700));

  expect(calls).toBe(1);
});

test("audio that the browser refuses to play sets the error, aborts what is queued and frees the url", async () => {
  const urls = trackUrls();
  const audio = new FakeAudio();
  audio.refuse = new DOMException("play() failed", "NotAllowedError");
  const fake = speaker();
  const player = serverPlayer(fake.speak, audio);

  player.play("a", LONG_ANSWER);
  fake.open[0]?.resolve(mp3());
  await waitFor(() => expect(player.getSnapshot().error).not.toBeNull());

  expect(player.getSnapshot()).toEqual({
    playing: null,
    loading: false,
    error: "Couldn't play the audio. Try again.",
  });
  // The next chunk was already asked for while the first played; it is given up.
  expect(fake.asked).toHaveLength(2);
  expect(fake.asked[1]?.signal.aborted).toBe(true);
  expect(urls.size).toBe(0);
});

test("the press unlocks one audio element before any request is answered, and every chunk plays on it", async () => {
  trackUrls();
  const elements: FakeAudio[] = [];
  const fake = speaker();
  const player = createReadAloudPlayer({
    mode: "server",
    voice: () => null,
    speak: fake.speak,
    language: () => "en-US",
    audio: () => {
      const made = new FakeAudio();
      elements.push(made);
      return made as unknown as HTMLAudioElement;
    },
  });
  const chunks = readAloudChunks(readAloudText(LONG_ANSWER));

  player.play("a", LONG_ANSWER);

  // Synchronously, inside the press: before speak has answered.
  expect(elements).toHaveLength(1);
  expect(elements[0]?.unlocks).toBe(1);
  expect(elements[0]?.paused).toBe(true);
  for (let index = 0; index < chunks.length; index++) {
    fake.open[index]?.resolve(mp3());
    await tick();
    elements[0]?.end();
    await tick();
  }
  expect(elements).toHaveLength(1);
  expect(elements[0]?.played).toHaveLength(chunks.length);
});

test("a failed request sets the error, plays nothing and never falls back to the device voice", async () => {
  trackUrls();
  const audio = new FakeAudio();
  const synth = new FakeSynth([], true);
  const player = createReadAloudPlayer({
    mode: "server",
    voice: () => null,
    speak: async () => {
      throw new Error("The speech service is unavailable");
    },
    synth: synth as unknown as SpeechSynthesis,
    language: () => "en-US",
    audio: () => audio as unknown as HTMLAudioElement,
  });

  player.play("a", "Some text to read.");
  await waitFor(() => expect(player.getSnapshot().error).not.toBeNull());

  expect(player.getSnapshot()).toEqual({
    playing: null,
    loading: false,
    error: "The speech service is unavailable",
  });
  expect(synth.spoken).toHaveLength(0);
  expect(audio.played).toHaveLength(0);
});

test("the chosen voice goes to every request, and no choice sends null", async () => {
  trackUrls();
  for (const chosen of ["nl-NL-ColetteNeural", null]) {
    const audio = new FakeAudio();
    const fake = speaker();
    const player = serverPlayer(fake.speak, audio, chosen);
    player.play("a", LONG_ANSWER);
    fake.open[0]?.resolve(mp3());
    await tick();
    fake.open[1]?.resolve(mp3());
    await tick();
    expect(fake.asked.length).toBeGreaterThanOrEqual(2);
    for (const request of fake.asked) expect(request.voice).toBe(chosen);
    player.stop();
  }
});

/** speechSynthesis as a browser has it. */
class FakeSynth extends EventTarget {
  spoken: {
    text: string;
    voice: SpeechSynthesisVoice | null;
    utterance: FakeUtterance;
  }[] = [];
  cancelled = 0;
  speaking = false;
  /** The utterances still to speak, the one speaking first. */
  queue: FakeUtterance[] = [];
  constructor(
    private voices: Partial<SpeechSynthesisVoice>[],
    _unused = false,
  ) {
    super();
  }
  getVoices() {
    return this.voices as SpeechSynthesisVoice[];
  }
  setVoices(voices: Partial<SpeechSynthesisVoice>[]) {
    this.voices = voices;
    this.dispatchEvent(new NativeEvent("voiceschanged"));
  }
  speak(utterance: FakeUtterance) {
    this.speaking = true;
    this.queue.push(utterance);
    this.spoken.push({
      text: utterance.text,
      voice: utterance.voice,
      utterance,
    });
  }
  /** The utterance speaking now ends, and the next one starts. */
  finish() {
    this.queue.shift()?.onend?.();
    this.speaking = this.queue.length > 0;
  }
  /** The utterance speaking now fails, as a browser's does when its voice breaks; the rest still speak. */
  fail() {
    this.queue.shift()?.onerror?.();
    this.speaking = this.queue.length > 0;
  }
  /** As a browser does: every utterance still queued gets an error, then nothing speaks. */
  cancel() {
    this.cancelled++;
    const dropped = this.queue;
    this.queue = [];
    this.speaking = false;
    for (const utterance of dropped) utterance.onerror?.();
  }
}

class FakeUtterance {
  text: string;
  voice: SpeechSynthesisVoice | null = null;
  lang = "";
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

const voice = (lang: string, localService: boolean, voiceURI = lang) =>
  ({
    lang,
    localService,
    voiceURI,
    name: `Voice ${voiceURI}`,
  }) as SpeechSynthesisVoice;

test("deviceVoice takes a local voice, the language match first, and nothing when none is local", () => {
  const remote = voice("nl-NL", false, "remote");
  const belgian = voice("nl-BE", true, "belgian");
  expect(
    deviceVoice(
      new FakeSynth([remote, belgian]) as unknown as SpeechSynthesis,
      "nl-NL",
      null,
    ),
  ).toBe(belgian);
  expect(
    deviceVoice(
      new FakeSynth([remote]) as unknown as SpeechSynthesis,
      "nl-NL",
      null,
    ),
  ).toBeNull();
  const exact = voice("nl-NL", true, "exact");
  expect(
    deviceVoice(
      new FakeSynth([belgian, exact]) as unknown as SpeechSynthesis,
      "nl-NL",
      null,
    ),
  ).toBe(exact);
});

test("deviceVoice prefers a local voice by uri and falls back to the language when it is missing or not local", () => {
  const exact = voice("nl-NL", true, "exact");
  const belgian = voice("nl-BE", true, "belgian");
  const remote = voice("nl-NL", false, "remote");
  const synth = new FakeSynth([
    exact,
    belgian,
    remote,
  ]) as unknown as SpeechSynthesis;
  expect(deviceVoice(synth, "nl-NL", "belgian")).toBe(belgian);
  expect(deviceVoice(synth, "nl-NL", "gone")).toBe(exact);
  expect(deviceVoice(synth, "nl-NL", "remote")).toBe(exact);
});

test("device mode queues the chunks with that voice, and stop cancels the synthesizer", () => {
  const belgian = voice("nl-BE", true, "belgian");
  const synth = new FakeSynth([belgian]);
  Reflect.set(globalThis, "SpeechSynthesisUtterance", FakeUtterance);
  const player = createReadAloudPlayer({
    mode: "device",
    voice: () => null,
    speak: async () => {
      throw new Error("must not call the server");
    },
    synth: synth as unknown as SpeechSynthesis,
    language: () => "nl-NL",
  });

  player.play("a", "Een korte tekst om voor te lezen.");

  expect(synth.spoken).toHaveLength(1);
  expect(synth.spoken[0]?.voice).toBe(belgian);
  expect(player.getSnapshot().playing).toBe("a");
  synth.finish();
  expect(player.getSnapshot().playing).toBeNull();

  player.play("b", "Nog een tekst.");
  player.stop();
  expect(synth.cancelled).toBeGreaterThan(0);
  expect(player.getSnapshot().playing).toBeNull();
});

function devicePlayer(synth: unknown) {
  Reflect.set(globalThis, "SpeechSynthesisUtterance", FakeUtterance);
  return createReadAloudPlayer({
    mode: "device",
    voice: () => null,
    speak: async () => {
      throw new Error("must not call the server");
    },
    synth: synth as SpeechSynthesis,
    language: () => "nl-NL",
  });
}

test("a device voice that fails stops the chunks after it, so nothing speaks on without a Stop", () => {
  const synth = new FakeSynth([voice("nl-NL", true)]);
  const player = devicePlayer(synth);

  player.play("a", LONG_ANSWER);
  expect(synth.queue.length).toBeGreaterThan(1);
  synth.fail();

  expect(synth.speaking).toBe(false);
  expect(synth.queue).toHaveLength(0);
  expect(player.getSnapshot()).toEqual({
    playing: null,
    loading: false,
    error: "Couldn't read this aloud.",
  });
});

test("device mode keeps its utterances until they end, which Chrome does not", async () => {
  // Chrome's speechSynthesis holds no reference to a queued utterance: one nothing else holds is
  // collected, and its end never comes. This synthesizer holds them as weakly.
  const held: WeakRef<FakeUtterance>[] = [];
  const synth = {
    getVoices: () => [voice("nl-NL", true)],
    speak: (utterance: FakeUtterance) => {
      held.push(new WeakRef(utterance));
    },
    cancel: () => {},
  };
  const player = devicePlayer(synth);

  player.play("a", LONG_ANSWER);
  await tick();
  Bun.gc(true);
  await tick();
  Bun.gc(true);

  expect(held.length).toBeGreaterThan(1);
  for (const ref of held) expect(ref.deref()).toBeDefined();
  // The last one ending finishes the answer.
  held.at(-1)?.deref()?.onend?.();
  expect(player.getSnapshot().playing).toBeNull();
});

/* The hook, with the capability and preference as the app holds them, and speech over the wire. */

const wireCalls = {
  bodies: [] as { text: string; voice?: string }[],
  keys: [] as (string | null)[],
};

function serverAnswering(
  voices: { id: string; name: string; language: string }[] = [],
) {
  wireCalls.bodies = [];
  wireCalls.keys = [];
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://127.0.0.1",
    );
    if (url.pathname.endsWith("/speech/voices")) {
      return new Response(
        JSON.stringify({ voices, defaultVoice: voices[0]?.id ?? "" }),
        { headers: { "content-type": "application/json" } },
      );
    }
    if (url.pathname.endsWith("/speech")) {
      wireCalls.bodies.push(JSON.parse(String(init?.body)));
      wireCalls.keys.push(new Headers(init?.headers).get("Idempotency-Key"));
      return new Response("mp3", { headers: { "content-type": "audio/mpeg" } });
    }
    return new Response("{}", {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return wireCalls;
}

function wrapper(
  readAloud: "server" | "device" | null,
  preference: string | null,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(currentUserQueryOptions().queryKey, {
    id: "u1",
  } as never);
  client.setQueryData(userPreferencesQueryOptions("u1").queryKey, {
    readAloudVoice: preference,
  } as never);
  client.setQueryData(deploymentCapabilitiesQueryOptions().queryKey, {
    readAloud,
  } as never);
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
}

test("createSpeech reads an audio/mpeg success as a Blob, and sends a fresh Idempotency-Key each time", async () => {
  const { bodies, keys } = serverAnswering();

  const first = await createSpeech(
    organizationId(),
    { text: "Hello" },
    { "Idempotency-Key": "k1" },
  );
  const second = await createSpeech(
    organizationId(),
    { text: "Hello" },
    { "Idempotency-Key": "k2" },
  );

  expect(first).toBeInstanceOf(Blob);
  expect(first.type).toBe("audio/mpeg");
  expect(await first.text()).toBe("mp3");
  expect(second).toBeInstanceOf(Blob);
  expect(bodies).toEqual([{ text: "Hello" }, { text: "Hello" }]);
  expect(keys).toEqual(["k1", "k2"]);
});

test("the hook sends a preferred voice only when the server lists it, and null while the list loads or lacks it", async () => {
  trackUrls();
  const voices = [
    { id: "nl-NL-FennaNeural", name: "Fenna", language: "nl-NL" },
  ];
  for (const [preference, expected] of [
    ["nl-NL-OldNeural", undefined],
    ["nl-NL-FennaNeural", "nl-NL-FennaNeural"],
  ] as const) {
    const wire = serverAnswering(voices);
    globalThis.Audio = FakeAudio as unknown as typeof Audio;
    const { result } = renderHook(
      () => ({ read: useReadAloud(), voices: useReadAloudVoices() }),
      {
        wrapper: wrapper("server", preference),
      },
    );
    await waitFor(() => expect(result.current.voices).not.toBeNull());

    result.current.read.toggle("a", "Some words.");
    await waitFor(() => expect(wire.bodies).toHaveLength(1));

    expect(wire.bodies[0]?.voice).toBe(expected);
    expect(wire.keys[0]).toBeTruthy();
    result.current.read.toggle("a", "Some words.");
    cleanup();
  }
});

test("the hook offers nothing when the install, the preference or the text says no", () => {
  serverAnswering();
  const off = renderHook(() => useReadAloud(), {
    wrapper: wrapper(null, null),
  });
  expect(off.result.current.available("Some words.")).toBe(false);
  cleanup();

  const none = renderHook(() => useReadAloud(), {
    wrapper: wrapper("server", "off"),
  });
  expect(none.result.current.available("Some words.")).toBe(false);
  cleanup();

  const code = renderHook(() => useReadAloud(), {
    wrapper: wrapper("server", null),
  });
  expect(code.result.current.available("Some words.")).toBe(true);
  expect(code.result.current.available("```\nonly code\n```")).toBe(false);
});

test("device voices are the local ones in the interface language, re-read on voiceschanged", async () => {
  const synth = new FakeSynth([voice("nl-NL", false, "remote")]);
  Object.defineProperty(globalThis, "speechSynthesis", {
    value: synth,
    configurable: true,
  });
  Object.defineProperty(globalThis.navigator, "language", {
    value: "nl-NL",
    configurable: true,
  });
  serverAnswering();

  const { result } = renderHook(
    () => ({ read: useReadAloud(), list: useReadAloudVoices() }),
    {
      wrapper: wrapper("device", null),
    },
  );
  expect(result.current.list).toEqual({ voices: [], defaultVoice: null });
  expect(result.current.read.available("Een tekst.")).toBe(false);

  act(() => {
    synth.setVoices([
      voice("nl-NL", false, "remote"),
      voice("nl-BE", true, "belgian"),
      voice("en-US", true, "english"),
    ]);
  });

  expect(result.current.list).toEqual({
    voices: [{ id: "belgian", name: "Voice belgian", language: "nl-BE" }],
    defaultVoice: "belgian",
  });
  expect(result.current.read.available("Een tekst.")).toBe(true);
  if (realSynth)
    Object.defineProperty(globalThis, "speechSynthesis", realSynth);
  else Reflect.deleteProperty(globalThis, "speechSynthesis");
});
