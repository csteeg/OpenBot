/**
 * The read-aloud player for React: one player for the page, shared by every answer's button.
 */
import { readAloudText } from "@openbot/shared/read-aloud";
import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { createSpeech } from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useUserPreferences } from "@/lib/settings/message-list";
import { createReadAloudPlayer, deviceVoice } from "./player";
import { useReadAloudVoices } from "./voices";

type Settings = { mode: "server" | "device"; voice: string | null };

let settings: Settings = { mode: "server", voice: null };

const language = () =>
  typeof navigator === "undefined" ? "en" : navigator.language || "en";

/**
 * The one player of the page. The mode and the voice are read when a press plays, from what the hook
 * last saw, so a change of either needs no new player (and never leaves an old one sounding).
 */
const player = createReadAloudPlayer({
  get mode() {
    return settings.mode;
  },
  voice: () => settings.voice,
  speak: (text, voice, signal) =>
    createSpeech(
      organizationId(),
      voice ? { text, voice } : { text },
      { "Idempotency-Key": idempotencyKey() },
      { signal, fallback: "Couldn't read this aloud. Try again." },
    ),
  get synth() {
    return typeof speechSynthesis === "undefined" ? undefined : speechSynthesis;
  },
  language,
  audio: () => new Audio(),
});

export function useReadAloud() {
  const mode = useQuery(deploymentCapabilitiesQueryOptions()).data?.readAloud;
  const preference = useUserPreferences().data?.readAloudVoice ?? null;
  const list = useReadAloudVoices();
  const state = useSyncExternalStore(player.subscribe, player.getSnapshot);

  // The preference counts only when the source lists that voice; until the list is known, and for a
  // voice that is gone, the installation's default (null) is asked for.
  const voice =
    preference &&
    preference !== "off" &&
    list?.voices.some((v) => v.id === preference)
      ? preference
      : null;

  useLayoutEffect(() => {
    if (mode) settings = { mode, voice };
  }, [mode, voice]);

  const off = !mode || preference === "off";
  return {
    available(markdown: string): boolean {
      if (off) return false;
      if (readAloudText(markdown) === "") return false;
      if (mode === "device") {
        return (
          typeof speechSynthesis !== "undefined" &&
          deviceVoice(speechSynthesis, language(), voice) !== null
        );
      }
      return true;
    },
    state,
    toggle(id: string, markdown: string) {
      if (player.getSnapshot().playing === id) player.stop();
      else {
        if (mode) settings = { mode, voice };
        player.play(id, markdown);
      }
    },
    stop: player.stop,
  };
}

/** Silences whatever is being read, page-wide. Called when the conversation view is left. */
export const stopReadAloud = player.stop;
