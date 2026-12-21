import {
  CopilotChatAssistantMessage,
  type CopilotChatAssistantMessageProps,
  useCopilotChatConfiguration,
} from "@copilotkit/react-core/v2";
import { type ComponentProps, createContext, useContext, useMemo } from "react";
import { IconLayoutCollage } from "@/components/icons";
import {
  type ResultReference,
  recordResultAction,
  useResultVisibility,
} from "@/lib/product-telemetry";
import { ChatReportAction } from "./chat-report-action";
import { ReadAloudButton } from "./read-aloud-button";
import { WithFallbackNotice } from "./run-status";

const ResultContext = createContext<{
  reference?: ResultReference;
  settled: boolean;
}>({ settled: false });

/** Preserve the SDK's existing copy action and its boolean clipboard-success result. */
function ResultCopyButton(
  props: ComponentProps<typeof CopilotChatAssistantMessage.CopyButton>,
) {
  const { reference, settled } = useContext(ResultContext);
  return (
    <>
      <CopilotChatAssistantMessage.CopyButton
        {...props}
        onClick={async (event) => {
          const copied: unknown = await props.onClick?.(event);
          if (copied === true && reference)
            void recordResultAction("result_copied", reference);
          return copied;
        }}
      />
      {reference && settled && (
        <ChatReportAction kind="response" {...reference} />
      )}
    </>
  );
}

/** Observe the actual markdown body; a toolbar or an empty tool shell is not a viewed answer. */
function ResultMarkdownRenderer(
  props: ComponentProps<typeof CopilotChatAssistantMessage.MarkdownRenderer>,
) {
  const { reference, settled } = useContext(ResultContext);
  const ref = useResultVisibility(
    reference,
    settled && props.content.trim().length > 0,
  );
  return (
    <div ref={ref}>
      <CopilotChatAssistantMessage.MarkdownRenderer {...props} />
    </div>
  );
}

/** The packaged direct Bot chat shares the same condition as OpenBot's channel transcript. */
function ResultAssistantMessage(props: CopilotChatAssistantMessageProps) {
  const configuration = useCopilotChatConfiguration();
  const threadId = configuration?.threadId;
  const reference = threadId
    ? { threadId, messageId: props.message.id }
    : undefined;
  const index =
    props.messages?.findIndex((message) => message.id === props.message.id) ??
    -1;
  // Earlier turns remain observable during a new run. Every answer in the current turn waits for
  // the run to settle, including prose preceding a tool call rather than just the last message.
  const settled =
    !props.isRunning ||
    (index >= 0 &&
      Boolean(
        props.messages
          ?.slice(index + 1)
          .some((message) => message.role === "user"),
      ));
  return (
    <ResultContext.Provider value={{ reference, settled }}>
      {/* A move to another model said before this answer, noted above it (`run-status.tsx`). */}
      <WithFallbackNotice messageId={props.message.id}>
        <CopilotChatAssistantMessage
          {...props}
          additionalToolbarItems={
            <>
              <ReadAloudButton
                id={props.message.id}
                markdown={props.message.content ?? ""}
              />
              {props.additionalToolbarItems}
            </>
          }
          copyButton={props.copyButton ?? ResultCopyButton}
          markdownRenderer={props.markdownRenderer ?? ResultMarkdownRenderer}
        />
      </WithFallbackNotice>
    </ResultContext.Provider>
  );
}

// The SDK slot type includes its static subcomponents, which callers may also customize.
export const TelemetryAssistantMessage = Object.assign(
  ResultAssistantMessage,
  CopilotChatAssistantMessage,
);

/**
 * The toolbar under a finished reply in a conversation, whose transcript draws the reply's words
 * itself. Built from the SDK's own toolbar and Copy button, laid out as the SDK lays them out under
 * a reply, so a conversation shows the same buttons, in the same look, as the Bot chat page (a test
 * holds the two to the same markup): Copy puts `text` on the clipboard and records the copy as
 * `result_copied` for `messageId`, the row the toolbar sits under.
 *
 * NOT THE WHOLE `CopilotChatAssistantMessage` WITH ONLY ITS TOOLBAR KEPT. That wraps what it draws
 * in an element carrying `data-message-id`, the attribute the transcript reads its rows by, so every
 * reply would have counted as two rows.
 */
export function ReplyToolbar({
  messageId,
  text,
  threadId,
  readAloud = false,
}: {
  messageId: string;
  text: string;
  threadId?: string;
  /** Add Read aloud beside Copy: for a Bot's reply, not for the person's own message. */
  readAloud?: boolean;
}) {
  // The transcript only draws this once the reply has finished.
  const result = useMemo(
    () => ({
      reference: threadId ? { threadId, messageId } : undefined,
      settled: true,
    }),
    [threadId, messageId],
  );
  return (
    <ResultContext.Provider value={result}>
      {/* The SDK's styles apply inside `data-copilotkit`, as they do around its own messages. */}
      <div data-copilotkit="" style={{ display: "contents" }}>
        <CopilotChatAssistantMessage.Toolbar>
          <div className="cpk:flex cpk:w-full cpk:items-center cpk:gap-1">
            <ResultCopyButton onClick={() => copyText(text)} />
            {readAloud && <ReadAloudButton id={messageId} markdown={text} />}
          </div>
        </CopilotChatAssistantMessage.Toolbar>
      </div>
    </ResultContext.Provider>
  );
}

/**
 * The toolbar under an answer a Bot drew: "Make this an artifact", as Claude offers "Save as
 * artifact" on each of its visuals. The SDK's own toolbar and toolbar button, so it is drawn exactly
 * as Copy is under a reply: an icon, its name in a tooltip and to a screen reader.
 */
export function MakeArtifactToolbar({ onPress }: { onPress: () => void }) {
  return (
    <div data-copilotkit="" style={{ display: "contents" }}>
      <CopilotChatAssistantMessage.Toolbar>
        <div className="cpk:flex cpk:w-full cpk:items-center cpk:gap-1">
          <CopilotChatAssistantMessage.ToolbarButton
            data-testid="make-artifact"
            onClick={onPress}
            title="Make this an artifact"
          >
            <IconLayoutCollage className="cpk:size-[18px]" />
          </CopilotChatAssistantMessage.ToolbarButton>
        </div>
      </CopilotChatAssistantMessage.Toolbar>
    </div>
  );
}

/** Whether `text` reached the clipboard, as the SDK's own Copy reports it. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    console.error("Failed to copy to clipboard:", error);
    return false;
  }
}
