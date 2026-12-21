/**
 * Read aloud: turn a Bot reply (markdown) into plain text, and cut that text
 * into chunks that fit one speech request.
 *
 * `shared/` has no markdown parser (the app's `streamdown` is app-only), so
 * this is a small line-based converter. It is made for speaking, not for exact
 * markdown: when in doubt it drops markup and keeps the words.
 */

/** The most characters one speech request takes (`createSpeech` `text`). */
export const MAX_READ_ALOUD_CHARS = 4096;

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
// Only tag-shaped text is a tag: a name, `name=value` attributes, optional `/`.
// Prose such as `a<b and c>d` or `List<T>` is not.
const TAG =
  /<\/?[a-zA-Z][\w:-]*(\s+[\w:-]+\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>]+))*\s*\/?>/g;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;

function inlineToText(line: string): string {
  return (
    line
      // Inline code goes, including any tags inside it.
      .replace(/(`+)[\s\S]*?\1/g, " ")
      // Images keep their alt text, links keep their text.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
      // HTML and SSML tags, comments included.
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(TAG, " ")
      // Emphasis; underscores only at word edges so snake_case stays.
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
      .replace(/\*(?=\S)([^*]*?\S)\*/g, "$1")
      .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?![\w])/g, "$1$2")
      // Whatever angle brackets are left must not reach the speech service.
      .replace(/[<>]/g, " ")
      .replace(/[ \t]+/g, " ")
      .trim()
  );
}

/** Plain text of a markdown reply, or `""` when nothing is left to say. */
export function readAloudText(markdown: string): string {
  const out: string[] = [];
  let fence: string | null = null;

  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const fenceMatch = FENCE.exec(raw);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length
      ) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      continue;
    }
    if (RULE.test(raw) || TABLE_SEPARATOR.test(raw)) continue;

    let line = raw.replace(/^\s{0,3}(>\s?)+/, "");
    if (line.trim().startsWith("|")) {
      line = line
        .split("|")
        .map((cell) => inlineToText(cell))
        .filter(Boolean)
        .join(", ");
      out.push(line);
      continue;
    }
    line = line
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/\s+#+\s*$/, "")
      .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, "")
      .replace(/^\s*\d{1,9}[.)]\s+/, "");
    out.push(inlineToText(line));
  }

  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Cut one long sentence at word boundaries (a single endless word by characters). */
function splitLongSentence(
  sentence: string,
  firstLimit: number,
  limit: number,
): string[] {
  const parts: string[] = [];
  let current = "";
  const room = () => (parts.length === 0 ? firstLimit : limit);
  for (const word of sentence.split(/\s+/).filter(Boolean)) {
    let rest = word;
    if (current && current.length + 1 + rest.length <= room()) {
      current = `${current} ${rest}`;
      continue;
    }
    if (current) parts.push(current);
    current = "";
    while (rest.length > room()) {
      let size = room();
      const before = rest.charCodeAt(size - 1);
      const after = rest.charCodeAt(size);
      // Do not cut between a high and a low surrogate.
      if (
        size > 1 &&
        before >= 0xd800 &&
        before <= 0xdbff &&
        after >= 0xdc00 &&
        after <= 0xdfff
      ) {
        size -= 1;
      }
      parts.push(rest.slice(0, size));
      rest = rest.slice(size);
    }
    current = rest;
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * Cut plain text into chunks on sentence boundaries. The first chunk has at
 * most `first` characters, so speech starts quickly; the others at most `max`.
 * A sentence longer than the limit is cut at word boundaries. No chunk is
 * empty.
 */
export function readAloudChunks(
  text: string,
  first = 280,
  max = MAX_READ_ALOUD_CHARS,
): string[] {
  const chunks: string[] = [];
  let current = "";
  const limit = () => (chunks.length === 0 ? Math.min(first, max) : max);
  const flush = () => {
    if (current) chunks.push(current);
    current = "";
  };

  const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
  for (const { segment } of segmenter.segment(text)) {
    const sentence = segment.replace(/\s+/g, " ").trim();
    if (!sentence) continue;
    if (current && current.length + 1 + sentence.length <= limit()) {
      current = `${current} ${sentence}`;
      continue;
    }
    flush();
    if (sentence.length <= limit()) {
      current = sentence;
      continue;
    }
    const pieces = splitLongSentence(sentence, limit(), max);
    current = pieces.pop() as string;
    chunks.push(...pieces);
  }
  flush();
  return chunks;
}
