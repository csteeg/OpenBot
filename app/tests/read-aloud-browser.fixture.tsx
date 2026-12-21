import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { WatchedQueryClient } from "./watched-query-client";

setCurrentOrganization("default");

/**
 * A finished reply with its Read aloud button, as a page of its own for read-aloud-browser.test.ts.
 * Every audio element the page makes is kept in `window.audios`, so the test can see whether and how
 * far one plays: the app makes its own with `new Audio()` and never puts it in the page.
 */
const audios: HTMLAudioElement[] = [];
const NativeAudio = window.Audio;
window.Audio = class extends NativeAudio {
  constructor(src?: string) {
    super(src);
    audios.push(this);
  }
} as typeof Audio;
Object.assign(window, {
  audios: () =>
    audios.map((audio) => ({
      paused: audio.paused,
      currentTime: audio.currentTime,
      ended: audio.ended,
      error: audio.error?.message ?? null,
    })),
});

const messages: Message[] = [
  { id: "ask", role: "user", content: "What should I pack for Lisbon?" },
  {
    id: "reply",
    role: "assistant",
    content:
      "Lisbon in late November is mild and often wet. Pack a light waterproof jacket and comfortable shoes with grip.",
  },
];

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
        <TooltipProvider>
          <ChatTranscript messages={messages} restoring={false} threadId="t" />
          <Toaster />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
