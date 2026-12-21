import { CopilotChat, useAgent } from "@copilotkit/react-core/v2";
import { useEffect } from "react";
import { stopReadAloud } from "@/lib/read-aloud/use-read-aloud";
import { RunStatusCursor, RunStatusProvider } from "./run-status";
import { TelemetryAssistantMessage } from "./telemetry-assistant-message";

/**
 * A Bot's own conversation as its page draws it (/bot): the packaged chat, with what the run says
 * about itself drawn as the conversation screen draws it, through the chat's own slots: the retry
 * countdown where its cursor would be, and the note of a move to another model above the answer
 * (`run-status.tsx`). The page keys it on the agent and the thread.
 */
export function BotChatTranscript({
  agentId,
  threadId,
}: {
  agentId: string;
  threadId: string;
}) {
  // The same shared agent the chat binds, for what its runs say about themselves.
  const { agent } = useAgent({ agentId });
  // Leaving the page, or moving to another conversation, is silent at once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the thread is the trigger, not a value read.
  useEffect(() => stopReadAloud, [threadId]);
  return (
    <RunStatusProvider agent={agent}>
      <CopilotChat
        agentId={agentId}
        messageView={{
          assistantMessage: TelemetryAssistantMessage,
          cursor: RunStatusCursor,
        }}
        threadId={threadId}
      />
    </RunStatusProvider>
  );
}
