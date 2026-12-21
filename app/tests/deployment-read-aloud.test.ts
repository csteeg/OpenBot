import { afterEach, describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { deploymentCapabilitiesQueryOptions } from "../src/lib/deployment/queries";
import { userPreferencesQueryOptions } from "../src/lib/settings/message-list";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function serve(answer: (path: string) => unknown) {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) =>
      Response.json(
        answer(new URL(String(input), "http://openbot.test").pathname),
      ),
    { preconnect: realFetch.preconnect },
  ) as typeof fetch;
}

async function readAloudOf(deployment: Record<string, unknown>) {
  serve(() => deployment);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const capabilities = await client.fetchQuery(
    deploymentCapabilitiesQueryOptions(),
  );
  return capabilities.readAloud;
}

describe("the deployment's read aloud capability", () => {
  test("reads server and device as they are", async () => {
    expect(await readAloudOf({ readAloud: "server" })).toBe("server");
    expect(await readAloudOf({ readAloud: "device" })).toBe("device");
  });

  test("reads anything else, or nothing, as no read aloud", async () => {
    expect(await readAloudOf({ readAloud: "later" })).toBeNull();
    expect(await readAloudOf({})).toBeNull();
  });
});

describe("the read aloud voice preference", () => {
  async function voiceOf(preferences: Record<string, unknown>) {
    serve(() => preferences);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const read = await client.fetchQuery(userPreferencesQueryOptions("ada"));
    return read.readAloudVoice;
  }

  test("is null for a server that does not answer it", async () => {
    expect(await voiceOf({ messageListEmphasis: "thread" })).toBeNull();
  });

  test("passes off and a voice id through unchanged", async () => {
    expect(await voiceOf({ readAloudVoice: "off" })).toBe("off");
    expect(await voiceOf({ readAloudVoice: "nl-NL-ColetteNeural" })).toBe(
      "nl-NL-ColetteNeural",
    );
    expect(await voiceOf({ readAloudVoice: null })).toBeNull();
  });
});
