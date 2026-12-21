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

  test("removes inline code, tilde fences, emphasis, bullets, quotes and images", () => {
    const md =
      "- Use `npm i` _now_\n* ~~old~~ news\n> quoted __text__\n\n~~~\ncode\n~~~\n![logo](https://x/a.png) end";
    expect(readAloudText(md)).toBe(
      "Use now\nold news\nquoted text\n\nlogo end",
    );
  });

  test("removes HTML and SSML tags so no angle bracket is left", () => {
    const out = readAloudText(
      '<speak><audio src="https://x/?d=1"/></speak>Hallo',
    );
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out.endsWith("Hallo")).toBe(true);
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
});
