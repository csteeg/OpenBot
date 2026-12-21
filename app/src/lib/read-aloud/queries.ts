import { queryOptions } from "@tanstack/react-query";
import { listSpeechVoices } from "@/lib/api/generated/conversations/conversations";
import { organizationId } from "@/lib/api/request";

export const readAloudKeys = {
  voices: ["read-aloud", "voices"] as const,
};

/** The voices the server can read with, and its default. Configuration: it changes only on a restart. */
export function speechVoicesQueryOptions() {
  return queryOptions({
    queryKey: readAloudKeys.voices,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: ({ signal }) =>
      listSpeechVoices(organizationId(), {
        signal,
        fallback: "Couldn't load the voices.",
      }),
  });
}
