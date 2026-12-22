/**
 * WHAT IS NEW IN A CONVERSATION, READ WITHOUT READING IT ALL AGAIN: a client that holds a
 * conversation's newest messages asks the server for only what was said after one of them
 * (`listConversationMessages` with `after`), and puts the answer in front of what it holds. One rule
 * for OpenBot Mobile (mobile/src/message-pages.ts, through mobile/src/shared-copy) and the web app's
 * message times (app/src/lib/channels/queries.ts), so both ask after the same message and read an
 * answer the same way.
 *
 * Generic over the message, so each app keeps its own generated type: all it needs is an id and
 * where the message stands.
 */

/** A message as reading what is new needs it: its id, and where it stands (`status`). */
export type StandingMessage = { id: string; status: string };

/**
 * A message in one of these stands as it will stay: a person's message and a finished reply
 * (`completed`), a reply that failed (`failed`), and one somebody stopped, which keeps what the Bot
 * wrote before it (`stopped`, in a shared conversation). Any other (`queued`, `running`, `waiting`,
 * or one the API adds later) is still being written, and changes.
 */
export const SETTLED_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "stopped",
]);

/**
 * What to ask for what is new after (`after`), from what is held newest first: the newest message
 * below the oldest one still able to change, or the newest when none can. Every reply still being
 * written is asked for again, with everything after it, even when people went on talking under it,
 * as they do in a group or a shared conversation while one Bot works: anchored on the newest settled
 * message, a reply still running under it was never read again. Nothing settled below the oldest open
 * one, or nothing held: nothing, and the newest page is read whole.
 */
export function newestSettled(
  held: readonly StandingMessage[],
): string | undefined {
  // Held newest first: the oldest open one is the last.
  let open = -1;
  held.forEach((message, at) => {
    if (!SETTLED_STATUSES.has(message.status)) open = at;
  });
  if (open === -1) return held[0]?.id;
  return held[open + 1]?.id;
}

/**
 * What a read with `after` answered, put together with what was held (newest first):
 *
 * - `newer`: only what was said after `after`, all of it: in front of what was held from `after` on.
 *   An answer's copy of a message held already replaces it, and each message is kept once. Nothing
 *   new and nothing written above `after` keeps the very list held, so nothing drawn from it changes.
 * - `page`: the answer holds `after` itself, so the server doesn't know `after` and answered its
 *   newest page as if it were absent. What to do with that page is the app's: it depends on how the
 *   app keeps its older pages.
 * - `gap`: more was said than one answer holds (it has a next page), or `after` isn't held. Read the
 *   newest page whole.
 *
 * A message older than `after` that changed or went is not in any answer.
 */
export function withNewer<M extends StandingMessage>(
  held: readonly M[],
  after: string,
  answer: { messages: readonly M[]; nextCursor?: string | null },
):
  | { kind: "newer"; messages: readonly M[] }
  | { kind: "page" }
  | { kind: "gap" } {
  if (answer.messages.some((message) => message.id === after))
    return { kind: "page" };
  const from = held.findIndex((message) => message.id === after);
  if (answer.nextCursor || from < 0) return { kind: "gap" };
  if (answer.messages.length === 0 && from === 0)
    return { kind: "newer", messages: held };
  return {
    kind: "newer",
    messages: eachOnce([...answer.messages, ...held.slice(from)]),
  };
}

/** The messages in their order, each id once: the first copy is kept. */
export function eachOnce<M extends { id: string }>(
  messages: readonly M[],
): M[] {
  const seen = new Set<string>();
  const out: M[] = [];
  for (const message of messages) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    out.push(message);
  }
  return out;
}
