import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * The Read aloud row in General: its title and description beside the choice, the choice never cut
 * or past the card, at a phone's width and a desktop's, with the list of voices open.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-read-aloud-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the screen in Chromium and WebKit, light and dark,
 * closed and with the list open, as settings-read-aloud-<engine>-<theme>-<width>[-open].png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [390, 900] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-read-aloud-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

let browser: Browser;
let script: string;
/** The stylesheet built for each set of classes a page draws. */
const built = new Map<string, string>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

type Look = {
  theme?: "light" | "dark";
  /** The voice the person chose before. */
  voice?: string;
  /** Another browser to draw it in, for the screenshots. */
  on?: Browser;
};

/** The Read aloud row in General, `width` wide, styled. The page is tall enough for the open list. */
async function open(
  width: number,
  { theme = "light", voice = "", on = browser }: Look = {},
): Promise<Page> {
  const page = await on.newPage({
    viewport: { width, height: 520 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/row.js"></script></body></html>`,
      });
    if (path === "/row.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?${new URLSearchParams({ voice })}`);
  await page.getByRole("combobox", { name: "Read aloud" }).waitFor();
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  // The list is drawn only once open, so its classes are read from source.
  const popup = readFileSync(
    join(APP, "src", "components", "ui", "select.tsx"),
    "utf8",
  ).split(/[\s"'`]+/);
  const wanted = [...new Set([...classes, ...popup])].sort();
  const key = wanted.join(" ");
  let css = built.get(key);
  if (!css) {
    css = await stylesheet(wanted);
    built.set(key, css);
  }
  await page.addStyleTag({ content: css });
  await page.evaluate(() => document.fonts.ready);
  // The colours transition in once the stylesheet is on; look at them where they rest.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().endTime !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  return page;
}

/** Where the row's text and its choice sit in the card. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element | null) => element?.getBoundingClientRect();
    const trigger = document.querySelector<HTMLElement>('[role="combobox"]');
    const item = document.querySelector('[data-slot="item"]');
    const rows = item?.closest('[data-slot="page-rows"], div');
    const edge = box(rows ?? item ?? null);
    const choice = box(trigger);
    return {
      choiceInside:
        !!edge &&
        !!choice &&
        choice.left >= edge.left &&
        choice.right <= edge.right,
      choiceCut: trigger ? trigger.scrollWidth > trigger.clientWidth : null,
      pageScrolls:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    };
  });
}

describe.skipIf(!asked)("the Read aloud setting", () => {
  for (const width of WIDTHS) {
    test(`at ${width}px, the row and its choice sit inside the card with nothing cut`, async () => {
      const page = await open(width, { voice: "en-US-AvaMultilingualNeural" });
      try {
        expect(await measured(page)).toEqual({
          choiceInside: true,
          choiceCut: false,
          pageScrolls: false,
        });
        const list = page.getByRole("combobox", { name: "Read aloud" });
        await list.click();
        await page
          .getByRole("option", { name: "No read aloud button" })
          .waitFor();
        expect(await page.getByRole("option").count()).toBe(5);
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  test.skipIf(!shots)(
    "screenshots in Chromium and WebKit, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      const { webkit } = await import("playwright-core");
      const engines: [string, Browser][] = [
        ["chromium", browser],
        ["webkit", await (webkit as BrowserType).launch()],
      ];
      try {
        for (const [engine, on] of engines)
          for (const theme of ["light", "dark"] as const)
            for (const width of WIDTHS) {
              const page = await open(width, { theme, on });
              try {
                const name = `settings-read-aloud-${engine}-${theme}-${width}`;
                await page.screenshot({
                  path: join(shots, `${name}.png`),
                  // As it rests, not partway through the colours' transition.
                  animations: "disabled",
                });
                await page
                  .getByRole("combobox", { name: "Read aloud" })
                  .click();
                await page.getByRole("option").first().waitFor();
                await page.screenshot({
                  path: join(shots, `${name}-open.png`),
                  animations: "disabled",
                });
              } finally {
                await page.close();
              }
            }
      } finally {
        await engines[1]?.[1].close();
      }
    },
    240_000,
  );
});
