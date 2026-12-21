import { afterAll, beforeAll, describe, expect } from "bun:test";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { waitUntil } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * Read aloud under a reply, in a real browser.
 *
 * The real conversation transcript (bundled from the fixture beside this file) with the
 * installation offering read aloud from its server, or from the device.
 *
 * Server: pressing Read aloud sends the reply's words to the speech address and gets an mp3 back; the
 * page's audio element then plays it (not paused, and its time moves on), and Stop reading pauses
 * it. The press is the only gesture the page has, so this also holds that Safari and Chrome let the
 * first chunk play after the request has been answered. The mp3 is made here: silent MPEG-1 Layer III
 * frames, which a browser decodes as it would any file.
 *
 * Device: with a voice on the device in the browser's language the button shows and pressing it makes
 * `speechSynthesis` speak; without one there is no button, and the test says so and goes no further.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/read-aloud-browser.test.ts
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const ORIGIN = "http://openbot.test";

/** A few seconds of silence: 44.1 kHz mono MPEG-1 Layer III at 32 kbit/s, 104 bytes a frame. */
function silentMp3(frames = 120): Uint8Array {
  const frame = new Uint8Array(104);
  frame.set([0xff, 0xfb, 0x10, 0xc4]);
  const out = new Uint8Array(frame.length * frames);
  for (let index = 0; index < frames; index++) out.set(frame, index * 104);
  return out;
}

let script = "";
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  if (!asked) return;
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "read-aloud-browser.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  script = await entry.text();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      await playwright[engine].launch(
        // The CI job installs full Chromium without the headless shell.
        engine === "chromium" ? { channel: "chromium" } : {},
      ),
    );
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Audio = {
  paused: boolean;
  currentTime: number;
  ended: boolean;
  error: string | null;
};

async function open(
  engine: string,
  readAloud: "server" | "device",
): Promise<{
  page: Page;
  speech: { text: string }[];
  /** Settles once the page has the installation's answer about read aloud. */
  deployment: Promise<unknown>;
  close(): Promise<void>;
}> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({ locale: "en-US" });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  // Listened for before the page loads: the app asks as it starts.
  const deployment = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/deployment") && response.ok(),
  );
  // A test that never waits for it must not fail on it when the page closes.
  deployment.catch(() => {});
  const speech: { text: string }[] = [];
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path.endsWith("/deployment"))
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ readAloud }),
      });
    if (path.endsWith("/speech/voices"))
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ voices: [], defaultVoice: "" }),
      });
    if (path.endsWith("/speech")) {
      speech.push(route.request().postDataJSON());
      return route.fulfill({
        contentType: "audio/mpeg",
        body: Buffer.from(silentMp3()),
      });
    }
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole("button", { name: "Copy" }).first().waitFor();
  return { page, speech, deployment, close: () => context.close() };
}

const audios = (page: Page) =>
  page.evaluate(() => (window as unknown as { audios(): Audio[] }).audios());

/** Whether this browser can play a one-sample WAV (a refusal to decode is not one to autoplay). */
function canPlayAnything(page: Page) {
  return page.evaluate(async () => {
    const wav =
      "data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQIAAACA";
    try {
      const audio = new Audio(wav);
      audio.muted = true;
      await audio.play();
      audio.pause();
      return true;
    } catch (error) {
      return (error as Error).name !== "NotSupportedError";
    }
  });
}

describe.skipIf(!asked)("Read aloud under a reply", () => {
  for (const engine of engines) {
    test(`${engine}: from the server, plays the mp3 and stops when asked`, async () => {
      const { page, speech, close } = await open(engine, "server");
      try {
        const read = page.getByRole("button", { name: "Read aloud" });
        await read.waitFor();
        await read.click();
        await page.getByRole("button", { name: "Stop reading" }).waitFor();
        // The name changes as the press is handled, before the request is sent.
        await waitUntil(() => speech.length > 0, "the speech request", {
          every: 50,
        });
        expect(speech).toHaveLength(1);
        expect(speech[0]?.text).toContain("Lisbon in late November");

        // Some builds of an engine have no media decoders at all (Playwright's WebKit on Windows
        // refuses even a WAV with NotSupportedError). Nothing can play there, and the test says so.
        if (!(await canPlayAnything(page))) {
          console.log(
            `${engine}: this build cannot play any audio; the playing half is skipped`,
          );
          return;
        }

        // The audio element plays: not paused, and its time moves on.
        let first = 0;
        await waitUntil(
          async () => {
            const [audio] = await audios(page);
            if (audio?.error) throw new Error(`audio failed: ${audio.error}`);
            first = audio?.currentTime ?? 0;
            return Boolean(audio && !audio.paused && first > 0);
          },
          "the audio to play",
          { every: 100 },
        );
        await waitUntil(
          async () => ((await audios(page))[0]?.currentTime ?? 0) > first,
          "the audio's time to move on",
          { every: 100 },
        );

        await page.getByRole("button", { name: "Stop reading" }).click();
        await page.getByRole("button", { name: "Read aloud" }).waitFor();
        expect((await audios(page)).every((audio) => audio.paused)).toBe(true);
      } finally {
        await close();
      }
    }, 90_000);

    test(`${engine}: on the device, speaks with a local voice, and without one has no button`, async () => {
      const { page, deployment, close } = await open(engine, "device");
      try {
        const local = await page.evaluate(
          () =>
            new Promise<number>((resolve) => {
              if (typeof speechSynthesis === "undefined") return resolve(0);
              const count = () =>
                speechSynthesis
                  .getVoices()
                  .filter(
                    (voice) =>
                      voice.localService &&
                      voice.lang.toLowerCase().startsWith("en"),
                  ).length;
              if (count() > 0) return resolve(count());
              speechSynthesis.addEventListener("voiceschanged", () =>
                resolve(count()),
              );
              setTimeout(() => resolve(count()), 2000);
            }),
        );
        const read = page.getByRole("button", { name: "Read aloud" });
        if (local === 0) {
          console.log(
            `${engine}: no local English voice (or no speechSynthesis) here; the speaking half is skipped`,
          );
          // Once the page has the installation's answer and drew what it says, there is no button.
          await deployment;
          await page.evaluate(
            () =>
              new Promise((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(resolve)),
              ),
          );
          expect(await read.count()).toBe(0);
          return;
        }
        await read.waitFor();
        await read.click();
        await page.getByRole("button", { name: "Stop reading" }).waitFor();
        await waitUntil(
          () => page.evaluate(() => speechSynthesis.speaking),
          "the browser to speak",
          { every: 100 },
        );
        await page.getByRole("button", { name: "Stop reading" }).click();
        await page.getByRole("button", { name: "Read aloud" }).waitFor();
        await waitUntil(
          async () => !(await page.evaluate(() => speechSynthesis.speaking)),
          "the browser to be quiet",
          { every: 100 },
        );
      } finally {
        await close();
      }
    }, 60_000);
  }
});
