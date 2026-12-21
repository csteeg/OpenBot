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

// A fence may be indented any amount: inside a list item it sits at the item's indent.
const FENCE = /^\s*(`{3,}|~{3,})/;
// Matched against a trimmed line, so no two runs of spaces meet (that would backtrack).
const TABLE_SEPARATOR = /^\|?\s*:?-{3,}:?(\s*\|\s*:?-{3,}:?)*\s*\|?$/;
// Only tag-shaped text is a tag: a name, `name=value` attributes, optional `/`.
// Prose such as `a<b and c>d` or `List<T>` is not.
const TAG =
  /<\/?[a-zA-Z][\w:-]*(\s+[\w:-]+\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>]+))*\s*\/?>/g;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;

// A reply is written by a model and can carry anything, so each step below takes time in proportion
// to the line: a pattern that searches on from every start for a closing mark is quadratic on a long
// line full of openers, and would freeze the page that draws the reply.

/** The words of each code span, without backticks (a span closes on a run of the same length). */
function codeSpansToText(line: string): string {
  if (!line.includes("`")) return line;
  const runs: { at: number; length: number }[] = [];
  for (let i = 0; i < line.length; ) {
    if (line[i] !== "`") {
      i++;
      continue;
    }
    let end = i;
    while (line[end] === "`") end++;
    runs.push({ at: i, length: end - i });
    i = end;
  }
  // For each run, the next run of the same length.
  const closer = new Array<number>(runs.length).fill(-1);
  const seen = new Map<number, number>();
  for (let r = runs.length - 1; r >= 0; r--) {
    closer[r] = seen.get(runs[r].length) ?? -1;
    seen.set(runs[r].length, r);
  }
  let out = "";
  let at = 0;
  for (let r = 0; r < runs.length; r++) {
    const close = closer[r];
    if (close < 0) continue;
    out +=
      line.slice(at, runs[r].at) +
      line
        .slice(runs[r].at + runs[r].length, runs[close].at)
        .replaceAll("`", "");
    at = runs[close].at + runs[close].length;
    r = close;
  }
  return out + line.slice(at);
}

/**
 * `<open>text]<mid>…<end>` becomes `text`: an image (`![`), an inline link (`[`, `(`, `)`) or a
 * reference link (`[`, `[`, `]`). The text runs to the first `]`, the rest to the first `end`.
 * Each search goes on from the last one, so no part of the line is read twice.
 */
function bracketsToText(
  line: string,
  open: string,
  mid: string,
  end: string,
): string {
  let out = "";
  let at = 0;
  let from = 0;
  let close = -1;
  let last = -1;
  for (;;) {
    const start = line.indexOf(open, from);
    if (start < 0) break;
    const text = start + open.length;
    if (close < text) close = line.indexOf("]", text);
    if (close < 0) break;
    if (line[close + 1] !== mid) {
      from = start + 1;
      continue;
    }
    if (last < close + 2) last = line.indexOf(end, close + 2);
    if (last < 0) break;
    out += line.slice(at, start) + line.slice(text, close);
    at = from = last + 1;
  }
  return out + line.slice(at);
}

/** `<!-- … -->` goes. */
function withoutComments(line: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = line.indexOf("<!--", at);
    if (open < 0) break;
    const close = line.indexOf("-->", open + 4);
    if (close < 0) break;
    out += `${line.slice(at, open)} `;
    at = close + 3;
  }
  return out + line.slice(at);
}

const isSpace = (char: string | undefined) =>
  char === undefined || /\s/.test(char);

/**
 * A two-character mark around text keeps the text: it opens before a non-space and closes on the
 * first same mark after a non-space (`**bold**`, `__bold__`, `~~struck~~`).
 */
function marksToText(line: string, marks: readonly string[]): string {
  // The closing mark found last, per mark; -1 once there is none further on.
  const found = new Map<string, number>();
  const closing = (mark: string, from: number) => {
    let at = found.get(mark);
    if (at === -1) return -1;
    if (at === undefined || at < from) {
      at = line.indexOf(mark, from);
      while (at >= 0 && isSpace(line[at - 1])) at = line.indexOf(mark, at + 1);
      found.set(mark, at);
    }
    return at;
  };
  let out = "";
  let at = 0;
  for (let i = 0; i < line.length - 1; ) {
    const mark = marks.find((m) => line.startsWith(m, i));
    const close =
      mark && !isSpace(line[i + mark.length])
        ? closing(mark, i + mark.length + 1)
        : -1;
    if (!mark || close < 0) {
      i++;
      continue;
    }
    out += line.slice(at, i) + line.slice(i + mark.length, close);
    at = i = close + mark.length;
  }
  return out + line.slice(at);
}

/** A heading's closing marks go (`## Plan ##`): `#`s at the end, after a space. */
function withoutClosingMarks(line: string): string {
  const trimmed = line.trimEnd();
  let end = trimmed.length;
  while (end > 0 && trimmed[end - 1] === "#") end--;
  if (end === trimmed.length || end === 0 || !isSpace(trimmed[end - 1])) {
    return line;
  }
  return trimmed.slice(0, end).trimEnd();
}

function inlineToText(line: string): string {
  let text = codeSpansToText(line);
  // Images keep their alt text, links keep their text.
  text = bracketsToText(text, "![", "(", ")");
  text = bracketsToText(text, "[", "(", ")");
  text = bracketsToText(text, "[", "[", "]");
  // HTML and SSML tags, comments included.
  text = withoutComments(text).replace(TAG, " ");
  // Emphasis; underscores only at word edges so snake_case stays.
  text = marksToText(text, ["**", "__"]);
  text = marksToText(text, ["~~"]);
  return (
    text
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
    if (RULE.test(raw) || TABLE_SEPARATOR.test(raw.trim())) continue;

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
    line = withoutClosingMarks(line.replace(/^\s{0,3}#{1,6}\s+/, ""))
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
