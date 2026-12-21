/**
 * Reading a Bot's answer aloud: one player for the whole page, with two sources.
 *
 * `server`: the answer is cut into chunks (shared/read-aloud.ts) and each is turned into audio by the
 * server, one request at a time, so a long answer starts quickly and never goes over what a request
 * may hold. The next chunk is asked for while the one before it plays.
 *
 * `device`: the browser's own `speechSynthesis`, with a voice installed on the device
 * (`localService`), because a browser voice that is not local sends the text to its maker.
 *
 * Stopping, or playing another answer, aborts the running request and silences the old sound before
 * anything new starts, so a person never has two requests open (the server allows one at a time).
 * A failure is shown as it is: there is no quiet fall back from one source to the other.
 */
import { readAloudChunks, readAloudText } from "@openbot/shared/read-aloud";

export type ReadAloudState = {
  /** The id of the answer that is sounding or about to. */
  playing: string | null;
  /** A request for audio is still open and nothing sounds yet. */
  loading: boolean;
  error: string | null;
};

export type ReadAloudDeps = {
  mode: "server" | "device";
  /** The voice the person chose, as the source names it, or null for the installation's default. */
  voice: () => string | null;
  speak: (
    text: string,
    voice: string | null,
    signal: AbortSignal,
  ) => Promise<Blob>;
  synth?: SpeechSynthesis;
  /** The browser's language, a BCP 47 tag. */
  language: () => string;
  audio?: () => HTMLAudioElement;
};

/** How long to wait before the one second try after a 429 (the server's request of the person's own, just aborted, may still be closing). */
const RETRY_AFTER_429_MS = 500;

/** A 429 counts as the echo of our own abort only when it comes this soon after one. */
const OWN_ABORT_WINDOW_MS = 3000;

/**
 * A silent clip, played once inside the press: Safari lets a page play audio only on an element that
 * was started by a gesture, and the first chunk is ready long after the press.
 */
const SILENCE =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

const IDLE: ReadAloudState = { playing: null, loading: false, error: null };

/**
 * The voice of this device to speak with: the preferred one (a `voiceURI`) when it is local, else a
 * local voice in the language, the full tag first and then the language alone.
 */
export function deviceVoice(
  synth: SpeechSynthesis,
  language: string,
  preferred: string | null,
): SpeechSynthesisVoice | null {
  const local = synth.getVoices().filter((voice) => voice.localService);
  const chosen = preferred
    ? local.find((voice) => voice.voiceURI === preferred)
    : undefined;
  if (chosen) return chosen;
  const tag = language.toLowerCase();
  const family = tag.split("-")[0];
  return (
    local.find((voice) => voice.lang.toLowerCase() === tag) ??
    local.find((voice) => voice.lang.toLowerCase().split("-")[0] === family) ??
    null
  );
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

export function createReadAloudPlayer(deps: ReadAloudDeps) {
  let state = IDLE;
  const listeners = new Set<() => void>();
  let run = 0;
  let controller: AbortController | null = null;
  let silence: (() => void) | null = null;
  let lastAbortAt = Number.NEGATIVE_INFINITY;
  /**
   * The utterances of the device run that is speaking. Chrome holds no reference to a queued
   * utterance: one nothing else holds can be collected, and then its `end` never comes.
   */
  let utterances: SpeechSynthesisUtterance[] = [];

  function set(next: ReadAloudState) {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function request(text: string, signal: AbortSignal): Promise<Blob> {
    const attempt = async (again: boolean): Promise<Blob> => {
      try {
        return await deps.speak(text, deps.voice(), signal);
      } catch (error) {
        const status = (error as { status?: number } | null)?.status;
        if (
          again &&
          status === 429 &&
          !signal.aborted &&
          Date.now() - lastAbortAt < OWN_ABORT_WINDOW_MS
        ) {
          await sleep(RETRY_AFTER_429_MS, signal);
          return attempt(false);
        }
        throw error;
      }
    };
    return attempt(true);
  }

  /** Plays one chunk of audio to its end. Resolves when it ended or was silenced. */
  function playBlob(audio: HTMLAudioElement, blob: Blob): Promise<void> {
    const url = URL.createObjectURL(blob);
    return new Promise<void>((resolve, reject) => {
      const done = () => {
        audio.removeEventListener("ended", done);
        audio.removeEventListener("error", failed);
        silence = null;
        URL.revokeObjectURL(url);
        resolve();
      };
      const failed = () => {
        audio.removeEventListener("ended", done);
        audio.removeEventListener("error", failed);
        silence = null;
        URL.revokeObjectURL(url);
        reject(new Error("Couldn't play the audio. Try again."));
      };
      silence = () => {
        audio.pause();
        done();
      };
      audio.addEventListener("ended", done);
      audio.addEventListener("error", failed);
      audio.src = url;
      audio.play().catch(() => failed());
    });
  }

  async function playServer(
    id: number,
    chunks: string[],
    signal: AbortSignal,
    audio: HTMLAudioElement,
  ) {
    let next: Promise<Blob> = request(chunks[0] ?? "", signal);
    for (let index = 0; index < chunks.length; index++) {
      const pending = next;
      pending.catch(() => {});
      const blob = await pending;
      if (id !== run) return;
      const following = chunks[index + 1];
      if (following !== undefined) {
        next = request(following, signal);
        next.catch(() => {});
      }
      if (state.loading) set({ ...state, loading: false });
      await playBlob(audio, blob);
      if (id !== run) return;
    }
    set(IDLE);
  }

  function playDevice(id: number, chunks: string[]) {
    const synth = deps.synth;
    const voice = synth
      ? deviceVoice(synth, deps.language(), deps.voice())
      : null;
    if (!synth || !voice) {
      set({ ...IDLE, error: "There is no voice on this device to read with." });
      return;
    }
    set({ playing: state.playing, loading: false, error: null });
    utterances = chunks.map((chunk, index) => {
      const utterance = new SpeechSynthesisUtterance(chunk);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.onend = () => {
        if (id !== run || index !== chunks.length - 1) return;
        utterances = [];
        set(IDLE);
      };
      utterance.onerror = () => {
        if (id !== run) return;
        // The chunks after it would still speak, with no Stop to press.
        stop();
        set({ ...IDLE, error: "Couldn't read this aloud." });
      };
      return utterance;
    });
    for (const utterance of utterances) synth.speak(utterance);
  }

  function stop() {
    run++;
    if (controller && (state.playing || state.loading)) {
      lastAbortAt = Date.now();
    }
    controller?.abort();
    controller = null;
    silence?.();
    silence = null;
    deps.synth?.cancel();
    utterances = [];
    if (state !== IDLE && (state.playing || state.loading || state.error)) {
      set(IDLE);
    }
  }

  function play(answer: string, markdown: string) {
    stop();
    const chunks = readAloudChunks(readAloudText(markdown));
    if (chunks.length === 0) return;
    const id = run;
    controller = new AbortController();
    const signal = controller.signal;
    if (deps.mode === "device") {
      set({ playing: answer, loading: false, error: null });
      playDevice(id, chunks);
      return;
    }
    set({ playing: answer, loading: true, error: null });
    // Inside the press, before any await: one element for every chunk, unlocked for playback.
    const audio = deps.audio ? deps.audio() : new Audio();
    audio.src = SILENCE;
    audio.play().catch(() => {});
    audio.pause();
    playServer(id, chunks, signal, audio).catch((error: unknown) => {
      if (id !== run || signal.aborted) return;
      stop();
      set({
        ...IDLE,
        error:
          error instanceof Error && error.message
            ? error.message
            : "Couldn't read this aloud.",
      });
    });
  }

  return {
    play,
    stop,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
  };
}
