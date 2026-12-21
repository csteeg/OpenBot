/**
 * The voices a person can choose to be read to with: the server's, or the ones installed on this
 * device. Null while that is not known (the list loads, or the installation offers no read aloud).
 */
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { deviceVoice } from "./player";
import { speechVoicesQueryOptions } from "./queries";

export type ReadAloudVoices = {
  voices: { id: string; name: string; language: string }[];
  defaultVoice: string | null;
};

/** The browser's language, a BCP 47 tag: the one a device voice is picked in. */
export function browserLanguage(): string {
  return typeof navigator === "undefined" ? "en" : navigator.language || "en";
}

/** The browser's speech synthesizer, where it has one. */
export function synthesizer(): SpeechSynthesis | undefined {
  return typeof speechSynthesis === "undefined" ? undefined : speechSynthesis;
}

/** Subscribes to the browser's `voiceschanged`. */
function subscribeToVoices(listener: () => void) {
  const synth = synthesizer();
  synth?.addEventListener("voiceschanged", listener);
  return () => synth?.removeEventListener("voiceschanged", listener);
}

function voicesSnapshot() {
  return synthesizer()?.getVoices().length ?? 0;
}

/** Re-renders when the browser's voice list changes (it often fills in after the page loads). Its value is the number of voices. */
export function useDeviceVoicesVersion(): number {
  return useSyncExternalStore(subscribeToVoices, voicesSnapshot, () => 0);
}

export function deviceVoices(
  synth: SpeechSynthesis,
  language: string,
): ReadAloudVoices {
  const family = language.toLowerCase().split("-")[0];
  const voices = synth
    .getVoices()
    .filter(
      (voice) =>
        voice.localService && voice.lang.toLowerCase().split("-")[0] === family,
    )
    .map((voice) => ({
      id: voice.voiceURI,
      name: voice.name,
      language: voice.lang,
    }));
  return {
    voices,
    defaultVoice: deviceVoice(synth, language, null)?.voiceURI ?? null,
  };
}

export function useReadAloudVoices(): ReadAloudVoices | null {
  const mode = useQuery(deploymentCapabilitiesQueryOptions()).data?.readAloud;
  const server = useQuery({
    ...speechVoicesQueryOptions(),
    enabled: mode === "server",
  });
  useDeviceVoicesVersion();
  if (mode === "server") {
    return server.data
      ? { voices: server.data.voices, defaultVoice: server.data.defaultVoice }
      : null;
  }
  if (mode === "device") {
    const synth = synthesizer();
    return synth ? deviceVoices(synth, browserLanguage()) : null;
  }
  return null;
}
