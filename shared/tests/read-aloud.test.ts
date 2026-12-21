import { describe, expect, test } from "bun:test";
import {
  MAX_READ_ALOUD_CHARS,
  readAloudChunks,
  readAloudText,
} from "../read-aloud";

describe("readAloudText", () => {
  test("turns a typical reply into plain text", () => {
    const md =
      "## Plan\n\n1. **Bel** de [huisarts](https://x)\n\n```ts\nconst a=1\n```\nKlaar.";
    expect(readAloudText(md)).toBe("Plan\n\nBel de huisarts\n\nKlaar.");
  });

  test("removes tilde fences, emphasis, bullets, quotes and images", () => {
    const md =
      "- Use `npm i` _now_\n* ~~old~~ news\n> quoted __text__\n\n~~~\ncode\n~~~\n![logo](https://x/a.png) end";
    expect(readAloudText(md)).toBe(
      "Use npm i now\nold news\nquoted text\n\nlogo end",
    );
  });

  test("inline code keeps its words and loses its backticks", () => {
    expect(readAloudText("Run `bun test` in the app folder.")).toBe(
      "Run bun test in the app folder.",
    );
    expect(readAloudText("Call ``a `quoted` name`` here.")).toBe(
      "Call a quoted name here.",
    );
    // Tags inside inline code still go.
    const out = readAloudText("Send `<speak>hi</speak>` now");
    expect(out).not.toMatch(/[<>`]/);
    expect(out).toContain("hi");
  });

  test("a code block indented inside a list item is left out", () => {
    const md = [
      "1. Install it:",
      "",
      "    ```bash",
      "    bun install",
      "    ```",
      "",
      "2. Then run it.",
    ].join("\n");
    const out = readAloudText(md);
    expect(out).toBe("Install it:\n\nThen run it.");
    expect(out).not.toContain("`");
  });

  test("removes HTML and SSML tags so no angle bracket is left", () => {
    const out = readAloudText(
      '<speak><audio src="https://x/?d=1"/></speak>Hallo',
    );
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out.endsWith("Hallo")).toBe(true);
  });

  test("keeps words around comparison signs that are not tags", () => {
    for (const [input, kept] of [
      ["if a<b and c>d then go", "b and c"],
      ["use 1<n and n>0 here", "n and n"],
      ["a List<T> of items", "List"],
    ]) {
      const out = readAloudText(input);
      expect(out).toContain(kept);
      expect(out).not.toContain("<");
      expect(out).not.toContain(">");
    }
  });

  test("strips tags with attributes, closing tags and line breaks", () => {
    const out = readAloudText(
      '<speak version="1.0" xml:lang="nl-NL">Een<br>twee<br/>drie</speak> Hallo',
    );
    expect(out).not.toMatch(/[<>]/);
    expect(out.endsWith("Hallo")).toBe(true);
    expect(out).toContain("Een");
    expect(out).toContain("drie");
  });

  test("a reply of only code is empty", () => {
    expect(readAloudText("```\nalleen code\n```")).toBe("");
    expect(readAloudText("")).toBe("");
    expect(readAloudText("   \n\n ")).toBe("");
  });

  test("an unclosed code fence drops the rest", () => {
    expect(readAloudText("Eerst.\n```\ncode zonder einde")).toBe("Eerst.");
  });

  test("a table gives its cell texts without bars or dashes", () => {
    const md =
      "| Naam | Leeftijd |\n| --- | :---: |\n| Anna | 30 |\n| Piet | 41 |";
    const out = readAloudText(md);
    expect(out).not.toContain("|");
    expect(out).not.toContain("---");
    expect(out).toBe("Naam, Leeftijd\nAnna, 30\nPiet, 41");
  });
});

describe("readAloudText on a hostile line", () => {
  // One line of about 100 KB built to make a backtracking pattern try every start position again.
  const SIZE = 100_000;
  const line = (unit: string) =>
    unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
  const cases: [string, string][] = [
    ["images", line("![")],
    ["links", line("[")],
    ["link addresses", line("[a](")],
    ["reference links", line("[a][")],
    ["comments", line("<!--")],
    ["bold", line("**x ")],
    ["underscore bold", line("__x ")],
    ["strikethrough", line("~~x ")],
    ["inline code", line("``a`")],
    ["emphasis", line("*x ")],
    ["underscore emphasis", line(" _x")],
    ["tags", line('<a b="')],
    ["spaces before a heading's closing marks", `x${" ".repeat(SIZE)}y`],
    ["spaces after a table's dashes", `|---${" ".repeat(SIZE)}x`],
  ];
  for (const [name, input] of cases) {
    test(`${name} take linear time`, () => {
      const started = performance.now();
      readAloudChunks(readAloudText(input));
      expect(performance.now() - started).toBeLessThan(250);
    });
  }
});

describe("readAloudChunks", () => {
  const sentence = (i: number) => `Dit is zin nummer ${i} van het antwoord.`;
  const long = Array.from({ length: 300 }, (_, i) => sentence(i)).join(" ");

  test("cuts 10000 characters on sentence boundaries, in order", () => {
    const text = long.slice(0, long.lastIndexOf(".") + 1);
    expect(text.length).toBeGreaterThan(10_000);
    const chunks = readAloudChunks(text);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(MAX_READ_ALOUD_CHARS);
      expect(c.length).toBeGreaterThan(0);
    }
    expect(chunks[0].length).toBeLessThanOrEqual(280);
    const joined = chunks.join(" ");
    let at = 0;
    for (let i = 0; i < 300; i++) {
      const found = joined.indexOf(sentence(i), at);
      expect(found).toBeGreaterThanOrEqual(at);
      at = found + 1;
    }
  });

  test("cuts a sentence of 5000 characters without a full stop at words", () => {
    const text = Array.from({ length: 800 }, () => "woord").join(" ");
    expect(text.length).toBeGreaterThan(4096);
    const chunks = readAloudChunks(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(4096);
    expect(chunks.join(" ")).toBe(text);
  });

  test("cuts text with no spaces at all by characters", () => {
    const text = "x".repeat(9000);
    const chunks = readAloudChunks(text);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(4096);
    expect(chunks.join("")).toBe(text);
  });

  test("a short text is one chunk and nothing gives none", () => {
    expect(readAloudChunks("Hallo daar.")).toEqual(["Hallo daar."]);
    expect(readAloudChunks("")).toEqual([]);
    expect(readAloudChunks("  \n ")).toEqual([]);
  });

  test("respects custom first and max", () => {
    const chunks = readAloudChunks("Een zin. Nog een zin. En nog een.", 10, 20);
    expect(chunks[0].length).toBeLessThanOrEqual(10);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(20);
  });

  test("never cuts inside a surrogate pair", () => {
    const cases: [string, number, number][] = [
      ["😀".repeat(20), 5, 7],
      ["a😀".repeat(2500), 280, MAX_READ_ALOUD_CHARS],
    ];
    for (const [text, first, max] of cases) {
      const chunks = readAloudChunks(text, first, max);
      chunks.forEach((c, i) => {
        expect(c.length).toBeLessThanOrEqual(i === 0 ? first : max);
        const head = c.charCodeAt(0);
        expect(head >= 0xdc00 && head <= 0xdfff).toBe(false);
        const last = c.charCodeAt(c.length - 1);
        expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
      });
      expect(chunks.join("")).toBe(text);
    }
  });
});
