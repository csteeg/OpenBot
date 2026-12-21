import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { PageShell } from "@/components/layout/page-shell";
import { ReadAloudPreference } from "@/components/settings/read-aloud-preference";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import {
  type DeploymentCapabilities,
  deploymentCapabilitiesQueryOptions,
} from "@/lib/deployment/queries";
import { speechVoicesQueryOptions } from "@/lib/read-aloud/queries";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { queryClient } from "@/query-client";

/**
 * The Read aloud setting as General draws it, as a page of its own for
 * settings-read-aloud-layout.test.tsx to bundle and load in a browser: the real row, with the
 * installation's voices and the person's stored choice (`?voice=`) seeded where the app keeps them.
 */
const params = new URLSearchParams(location.search);

queryClient.setQueryData(deploymentCapabilitiesQueryOptions().queryKey, {
  generativeUi: true,
  readAloud: "server",
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
} satisfies DeploymentCapabilities);
queryClient.setQueryData(currentUserQueryOptions().queryKey, {
  id: "person",
  email: "person@example.com",
  name: "Sam",
  role: "admin",
  onboarding: null,
  openbotVersion: null,
} as AuthenticatedUser);
queryClient.setQueryData(speechVoicesQueryOptions().queryKey, {
  voices: [
    { id: "nl-NL-FennaNeural", name: "Fenna", language: "nl-NL" },
    { id: "nl-NL-ColetteNeural", name: "Colette", language: "nl-NL" },
    { id: "nl-NL-MaartenNeural", name: "Maarten", language: "nl-NL" },
    {
      id: "en-US-AvaMultilingualNeural",
      name: "Ava Multilingual",
      language: "en-US",
    },
  ],
  defaultVoice: "nl-NL-FennaNeural",
});
queryClient.setQueryData(userPreferencesQueryOptions("person").queryKey, {
  messageListEmphasis: "thread",
  selfHostBannerDismissed: false,
  dismissedNotices: [],
  narration: null,
  readAloudVoice: params.get("voice") || null,
  skin: "opendots",
  proactive: "on",
} as never);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <PageShell
        title="General"
        description="Set your name, how OpenBot looks, and the instructions every Bot follows."
      >
        <ReadAloudPreference />
      </PageShell>
    </QueryClientProvider>,
  );
