import { CopilotChatAssistantMessage } from "@copilotkit/react-core/v2";
import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useEffect } from "react";
import { IconLoader, IconPlayerStop, IconVolume } from "@/components/icons";
import { toast } from "@/components/ui/toast";
import type { ReadAloudState } from "@/lib/read-aloud/player";
import { useReadAloud } from "@/lib/read-aloud/use-read-aloud";

const ERROR_TOAST = "read-aloud-error";

/** The failure last said, so every button on the page (each watches the one player) says it once. */
let said: ReadAloudState | null = null;

/**
 * Read aloud, beside Copy under a Bot's reply, drawn as Copy is (the SDK's toolbar button: an icon,
 * its name in a tooltip and to a screen reader). It is not drawn when the installation offers no
 * reading, the person turned it off, or the reply has nothing to say aloud (only code, only a card).
 * Only one reply sounds at a time on a page: pressing another reply's button moves the voice there.
 */
export function ReadAloudButton(props: { id: string; markdown: string }) {
  // Whether the installation reads aloud is the server's word, asked through the query client. A
  // transcript drawn without one (a test, an embed) has not heard it, so it offers no reading.
  const queryClient = useContext(QueryClientContext);
  return queryClient ? <ReadAloudControl {...props} /> : null;
}

function ReadAloudControl({ id, markdown }: { id: string; markdown: string }) {
  const { available, state, toggle } = useReadAloud();
  const failure = state.error;
  useEffect(() => {
    if (!failure || said === state) return;
    said = state;
    toast.add({ id: ERROR_TOAST, type: "error", title: failure });
  }, [failure, state]);

  if (!available(markdown)) return null;
  const reading = state.playing === id;
  const title = reading ? "Stop reading" : "Read aloud";
  return (
    <CopilotChatAssistantMessage.ToolbarButton
      data-testid="read-aloud"
      // Pressed inside the click itself: the player unlocks the audio for Safari there.
      onClick={() => toggle(id, markdown)}
      title={title}
    >
      {reading && state.loading ? (
        <IconLoader className="cpk:size-[18px] animate-spin" />
      ) : reading ? (
        <IconPlayerStop className="cpk:size-[18px]" />
      ) : (
        <IconVolume className="cpk:size-[18px]" />
      )}
    </CopilotChatAssistantMessage.ToolbarButton>
  );
}
