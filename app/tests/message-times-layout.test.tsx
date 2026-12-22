import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { browserBuild } from "./browser-bundle";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";

/**
 * WHEN EACH MESSAGE WAS SAID, AS A PERSON SEES IT. The real transcript, bundled from the fixture
 * beside this file and drawn in a real browser with CopilotKit's stylesheet and the app's, as the
 * app loads them: a conversation taken up again after a pause has the day and time over its first
 * message and over the first after the pause, and "5 minutes ago" beside the actions under a
 * message. Each time is one line, in the muted colour, inside the window at a phone's width as on a
 * laptop, and the whole date and time shows when it is reached with Tab. Light and dark, 390 and
 * 1440.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/message-times-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as message-times-<before|after>-<engine>-<theme>-<width>.png,
 * the conversation without times and with them, and message-times-tooltip-… with the tooltip open.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "message-times-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script: string;
/** CopilotKit's stylesheet, loaded before the app's as `main.tsx` loads it. */
let copilotkit: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  copilotkit = readFileSync(
    packageStylesheet("@copilotkit/react-core/v2/styles.css"),
    "utf8",
  );
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  times: boolean,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?times=${times ? 1 : 0}`);
  await page.getByTestId("copilot-copy-button").first().waitFor();
  await page.addStyleTag({ content: copilotkit });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/**
 * Until nothing on the page is moving. The page is drawn before its stylesheets are added, so
 * adding them starts transitions: the Copy button fades from the browser's own button colour to
 * its own, and rows ease in. Read mid-fade, the colour is neither, and on a busy machine a fixed
 * wait can end before the fade does.
 */
async function still(page: Page) {
  await page.waitForFunction(() =>
    document.getAnimations().every(
      (animation) =>
        animation.playState !== "running" ||
        // Driven by scrolling, or endless: neither ever ends on its own.
        animation.timeline !== document.timeline ||
        animation.effect?.getComputedTiming().endTime ===
          Number.POSITIVE_INFINITY,
    ),
  );
}

/** Styles the classes the page draws now. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

/** Each time drawn, where it is and how it is drawn. */
function measured(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        lines: element.getClientRects().length,
        height: rect.height,
        lineHeight: Number.parseFloat(style.lineHeight),
        colour: style.color,
        inside: rect.left >= -0.5 && rect.right <= innerWidth + 0.5,
      };
    };
    const words = [...document.querySelectorAll("p")].find((element) =>
      element.textContent?.includes("Sintra is cooler"),
    );
    return {
      dayLines: [...document.querySelectorAll("[data-day-line] time")].map(box),
      times: [...document.querySelectorAll('[data-slot="message-time"]')].map(
        box,
      ),
      toolbars: [
        ...document.querySelectorAll(
          '[data-reply-actions], [data-slot="own-message-copy"]',
        ),
      ].map((toolbar) => toolbar.scrollWidth <= toolbar.clientWidth + 0.5),
      words: words ? getComputedStyle(words).color : null,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

describe.skipIf(!asked)("when each message was said", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        test(`is drawn quietly on one line, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const before = await open(engine, theme, window, false);
          const after = await open(engine, theme, window, true);
          try {
            const name = (shot: string) =>
              join(
                shots ?? "",
                `message-times-${shot}-${engine}-${theme}-${window.width}.png`,
              );
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await before.screenshot({ path: name("before") });
              await after.screenshot({ path: name("after") });
            }
            const drawn = await measured(after);
            // The first message, and the first after the pause.
            expect(drawn.dayLines).toHaveLength(2);
            // Under each Bot reply and each of the person's messages.
            expect(drawn.times).toHaveLength(4);
            for (const time of [...drawn.dayLines, ...drawn.times]) {
              expect(time.lines).toBe(1);
              expect(time.height).toBeLessThan(time.lineHeight * 1.5);
              expect(time.inside).toBe(true);
              // Muted, as every quiet line in the transcript: not the words' colour.
              expect(time.colour).toBe(drawn.dayLines[0]?.colour as string);
              expect(time.colour).not.toBe(drawn.words as string);
            }
            expect(drawn.toolbars.every(Boolean)).toBe(true);
            expect(drawn.sideways).toBe(false);
            // Nothing is drawn without the times: the conversation as it was.
            expect((await measured(before)).times).toHaveLength(0);

            // Reached with Tab, the newest reply's time shows the whole date and time.
            const time = after
              .locator('[data-reply-actions] [data-slot="message-time"]')
              .last();
            await time.focus();
            await after.keyboard.press("Shift+Tab");
            await after.keyboard.press("Tab");
            const full = await time.evaluate((element) =>
              new Intl.DateTimeFormat(undefined, {
                dateStyle: "full",
                timeStyle: "short",
              })
                .format(new Date(element.getAttribute("datetime") ?? ""))
                .replace(/\s+/gu, " "),
            );
            // The tooltip that says it, among any other open on the page (Copy's own).
            await after.waitForFunction(
              (said) =>
                [
                  ...document.querySelectorAll('[data-slot="tooltip-content"]'),
                ].some(
                  (tooltip) =>
                    tooltip.textContent?.replace(/\s+/gu, " ") === said,
                ),
              full,
            );
            if (shots) {
              // The tooltip's classes are styled as it opens, as the page's were as it loaded.
              await style(after);
              await still(after);
              await after.screenshot({ path: name("tooltip") });
            }
          } finally {
            await before.close();
            await after.close();
          }
        }, 60_000);
});
