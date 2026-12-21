import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { failureSaid } from "@/lib/load-failure";
import { useReadAloudVoices } from "@/lib/read-aloud/voices";
import {
  saveUserPreferencesMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";

const OFF = "off";
/** The item for the installation's own voice, which is saved as no choice (null). */
const DEFAULT = "default";

/**
 * Which voice reads a Bot's reply to this person, or no Read aloud button at all. Only where the
 * installation offers reading and there is a voice to choose from.
 */
export function ReadAloudPreference() {
  const preferences = useUserPreferences();
  const list = useReadAloudVoices();
  const queryClient = useQueryClient();
  const save = useMutation(
    saveUserPreferencesMutationOptions(queryClient, preferences.userId),
  );
  if (!list || list.voices.length === 0) return null;

  const stored = save.isPending
    ? save.variables?.readAloudVoice
    : preferences.data?.readAloudVoice;
  const known = (id: string | null | undefined): id is string =>
    Boolean(id) && list.voices.some((voice) => voice.id === id);
  // A voice that is gone, or the default one chosen by name, is the default.
  const value =
    stored === OFF
      ? OFF
      : known(stored) && stored !== list.defaultVoice
        ? stored
        : DEFAULT;
  const options = [
    ...list.voices.filter((voice) => voice.id === list.defaultVoice),
    ...list.voices.filter((voice) => voice.id !== list.defaultVoice),
  ].map((voice) => ({
    value: voice.id === list.defaultVoice ? DEFAULT : voice.id,
    label: `${voice.name} (${voice.language})${
      voice.id === list.defaultVoice ? " (default)" : ""
    }`,
  }));
  const choices = [{ value: OFF, label: "No read aloud button" }, ...options];
  const labelOf = (item: string | null) =>
    choices.find((choice) => choice.value === item)?.label ?? "";

  return (
    <PageSection title="Replies">
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Read aloud</ItemTitle>
            <ItemDescription>Pick a voice, or hide the button.</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Select
              value={value}
              disabled={!preferences.data || save.isPending}
              onValueChange={(next) => {
                if (next === OFF) save.mutate({ readAloudVoice: OFF });
                else if (next === DEFAULT)
                  save.mutate({ readAloudVoice: null });
                else if (next) save.mutate({ readAloudVoice: next });
              }}
            >
              <SelectTrigger aria-label="Read aloud">
                <SelectValue>
                  {(item: string | null) => labelOf(item)}
                </SelectValue>
              </SelectTrigger>
              {/* As wide as the longest voice, so "Ava Multilingual (en-US)" is not wrapped. */}
              <SelectContent className="w-max min-w-(--anchor-width)">
                {choices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ItemActions>
        </Item>
      </PageRows>
      {save.isError ? (
        <p role="alert" className="px-3 pt-2 text-sm text-destructive">
          {failureSaid(save.error)}
        </p>
      ) : null}
    </PageSection>
  );
}
