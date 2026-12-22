import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A conversation taken up again after a pause, with when each message was said, as a page of its
 * own for message-times-layout.test.tsx to bundle and load in a browser. `?times=0` draws the same
 * conversation with no times, as it was before they were drawn, to compare the two.
 */

const search = new URLSearchParams(location.search);
const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const messages: Message[] = [
  { id: "u1", role: "user", content: "What should I pack for Lisbon?" },
  {
    id: "a1",
    role: "assistant",
    content:
      "Lisbon in late November is mild and often wet. Pack a light waterproof jacket, shoes with grip for the hills, and layers for 12 to 18 degrees.",
  },
  { id: "u2", role: "user", content: "And for the day trip to Sintra?" },
  {
    id: "a2",
    role: "assistant",
    content:
      "Sintra is cooler and damper than Lisbon. Add a warm layer, and take the early train: the palaces fill up by mid-morning.",
  },
];

const at = new Map([
  ["u1", ago(DAY + 3 * MINUTE)],
  ["a1", ago(DAY + 2 * MINUTE)],
  ["u2", ago(5 * MINUTE)],
  ["a2", ago(4 * MINUTE)],
]);

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
        <TooltipProvider>
          <div
            className="bg-background text-foreground"
            style={{
              display: "flex",
              flexDirection: "column",
              height: "100vh",
            }}
          >
            <ChatTranscript
              messages={messages}
              restoring={false}
              threadId="thread"
              {...(search.get("times") === "0"
                ? {}
                : { times: { at, readTo: () => undefined } })}
            />
          </div>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
