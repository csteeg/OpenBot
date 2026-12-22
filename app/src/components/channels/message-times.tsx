import {
  afterPauses,
  dayAndTime,
  saidAgo,
} from "@openbot/shared/message-times";
import { formatDateTime } from "@openbot/shared/time-text";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  channelKeys,
  messageTimesQueryOptions,
  readNewMessageTimes,
} from "@/lib/channels/queries";
import { useSharedNow } from "@/lib/elapsed";
import { queryClient } from "@/query-client";

/**
 * When the messages of a conversation were said, as its transcript draws them: beside the actions
 * under a message ("5 minutes ago", the whole date and time on hover or focus), and a line with the
 * day and time over a message sent after a pause (`afterPauses`, the rule OpenBot Mobile draws its
 * conversation by).
 */
export type MessageTimes = {
  /** When each message was said (`createdAt`), by the id the thread gives it. */
  at: ReadonlyMap<string, string>;
  /**
   * Told the oldest message the transcript draws, so the times of older messages are read once the
   * person scrolls back to them, and never before.
   */
  readTo: (messageId: string) => void;
};

const NO_TIMES: ReadonlyMap<string, string> = new Map();

/**
 * The most older pages read for one oldest message drawn (`readTo`): a list that holds many messages
 * the transcript doesn't draw (each step of a long run) may take more than one, but a server whose
 * pages never reach it isn't asked for ever.
 */
const MAX_PAGES_PER_READ = 10;

/**
 * The times of a conversation with one Bot, joined to its transcript by message id.
 *
 * THE TRANSCRIPT HAS NO TIMES OF ITS OWN. It is the thread as AG-UI carries it, and an AG-UI message
 * has an id, a role and its content, never when it was said. The server's list of the same
 * conversation does (`listConversationMessages` with the Bot, read in `messageTimesQueryOptions`):
 * the messages the thread holds, each under the id the thread gives it, with its `createdAt`. A
 * message the list doesn't hold yet (one still being written) has no time and draws none, as on
 * OpenBot Mobile. As a turn's first run starts (`turnsStarted` counting up: the server has the
 * person's message once it says RUN_STARTED) and as a turn ends (`busy` going false), only what is
 * new is read and put onto what is held (`readNewMessageTimes`).
 *
 * Older pages are read only while the oldest message drawn (`readTo`) is older than every message of
 * the transcript read so far, and only where what was read still meets the transcript: a list that
 * holds none of the transcript's messages reads no further, so nothing is read for a transcript it
 * can't give times to. An older page that fails isn't asked again until the oldest message drawn
 * changes, and one oldest message reads {@link MAX_PAGES_PER_READ} pages at the most. Never beside
 * a read of what is new: each writes the pages it started from, and the one to end last would put
 * back what the other added.
 */
export function useMessageTimes(
  conversationId: string,
  botId: string,
  messages: readonly { id: string }[],
  busy: boolean,
  turnsStarted: number,
): MessageTimes {
  const times = useInfiniteQuery(
    messageTimesQueryOptions(conversationId, botId),
  );
  const pages = times.data?.pages;
  const at = useMemo(() => {
    if (!pages) return NO_TIMES;
    const found = new Map<string, string>();
    // An answer without its list (a server answering something else there) gives no times.
    for (const page of pages)
      for (const message of page.messages ?? [])
        if (message.createdAt && !Number.isNaN(Date.parse(message.createdAt)))
          found.set(message.id, message.createdAt);
    return found;
  }, [pages]);

  // A turn's first run started, or the turn ended: what was said is in the list now, with its time.
  const conversation = `${conversationId}\n${botId}`;
  const seen = useRef({ conversation, busy, turnsStarted });
  const [owed, setOwed] = useState<string | null>(null);
  useEffect(() => {
    const was = seen.current;
    seen.current = { conversation, busy, turnsStarted };
    // Another conversation opened: its busy says nothing about a turn there ending.
    if (was.conversation !== conversation) setOwed(null);
    else if ((was.busy && !busy) || was.turnsStarted !== turnsStarted)
      setOwed(conversation);
  }, [conversation, busy, turnsStarted]);
  /*
   * One read at a time. Set before the read begins, in the same commit, so the older pages wait for
   * it (`reading`, as state, would only reach them in the next render).
   */
  const readingNewest = useRef(false);
  const [reading, setReading] = useState(false);
  const { isFetching, dataUpdatedAt, errorUpdatedAt } = times;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `dataUpdatedAt` and `errorUpdatedAt` wake it when a read of the pages ends, which `isFetching` alone can miss: its fetching and idle can reach one render together, so it never changes.
  useEffect(() => {
    // A run that started while a read went (`reading`) is read once that read ends.
    if (
      owed !== conversation ||
      reading ||
      readingNewest.current ||
      isFetching ||
      queryClient.isFetching({
        queryKey: channelKeys.messageTimes(conversationId, botId),
        exact: true,
      }) > 0
    )
      return;
    readingNewest.current = true;
    setOwed(null);
    setReading(true);
    readNewMessageTimes(queryClient, conversationId, botId)
      .catch(() => undefined)
      .finally(() => {
        readingNewest.current = false;
        setReading(false);
      });
  }, [
    owed,
    conversation,
    reading,
    isFetching,
    dataUpdatedAt,
    errorUpdatedAt,
    conversationId,
    botId,
  ]);

  const [wanted, setWanted] = useState<string | null>(null);
  const { hasNextPage, isFetchNextPageError, fetchNextPage } = times;
  /*
   * For which message older pages were last asked, how many, how many pages were held then, and the
   * cursor of a page that failed: kept here, because putting what is new onto the first page clears
   * the query's own error, and the page would be asked again at every turn.
   */
  const asked = useRef<{
    wanted: string | null;
    pages: number;
    held: number;
    failed?: string;
  }>({ wanted: null, pages: 0, held: 0 });
  useEffect(() => {
    if (
      wanted === null ||
      at.has(wanted) ||
      !hasNextPage ||
      isFetching ||
      reading ||
      readingNewest.current ||
      owed === conversation
    )
      return;
    const held = pages?.length ?? 0;
    const cursor = pages?.at(-1)?.nextCursor ?? undefined;
    // Asked anew for another message, or once the pages were let go (`readNewMessageTimes`).
    if (asked.current.wanted !== wanted || held < asked.current.held)
      asked.current = { wanted, pages: 0, held };
    // The page asked for this message failed, or enough were read for it.
    else if (
      isFetchNextPageError ||
      (asked.current.failed !== undefined && asked.current.failed === cursor) ||
      asked.current.pages >= MAX_PAGES_PER_READ
    )
      return;
    const order = new Map(
      messages.map((message, index) => [message.id, index]),
    );
    const wantedAt = order.get(wanted);
    // The oldest message read that the transcript holds, on any page: past it, the transcript reaches further back.
    let reachedAt: number | undefined;
    for (const page of pages ?? [])
      for (const message of page.messages ?? []) {
        const index = order.get(message.id);
        if (
          index !== undefined &&
          (reachedAt === undefined || index < reachedAt)
        )
          reachedAt = index;
      }
    if (
      wantedAt !== undefined &&
      reachedAt !== undefined &&
      wantedAt < reachedAt
    ) {
      const asking = asked.current;
      asking.pages += 1;
      asking.held = held;
      void fetchNextPage().then((result) => {
        if (result.isFetchNextPageError && cursor !== undefined)
          asking.failed = cursor;
      });
    }
  }, [
    wanted,
    at,
    pages,
    messages,
    hasNextPage,
    isFetching,
    isFetchNextPageError,
    reading,
    owed,
    conversation,
    fetchNextPage,
  ]);

  return useMemo(() => ({ at, readTo: setWanted }), [at]);
}

/**
 * The rows a day-and-time line goes over, with the time it says: by each row's message, oldest
 * first, after the pause rule in shared/message-times.ts. A row whose message has no time
 * (`timeOf` answers nothing) gets no line and moves none.
 */
export function dayLinesOf(
  rows: readonly { id: string }[],
  timeOf: (rowId: string) => string | undefined,
): Map<string, string> {
  const times = rows.map((row) => timeOf(row.id));
  const lines = new Map<string, string>();
  for (const index of afterPauses(times)) {
    const row = rows[index];
    const iso = times[index];
    if (row && iso) lines.set(row.id, iso);
  }
  return lines;
}

/** The whole date and time a message was said, in the person's own language: on hover, and to a screen reader. */
function fullTime(iso: string): string {
  return formatDateTime(iso, { dateStyle: "full", timeStyle: "short" });
}

/**
 * When a message was said, beside the actions under it: "now", "5 minutes ago", "yesterday", "3
 * weeks ago" (`saidAgo`, counting days as the day-and-time line does), kept up to date by the
 * screen's one clock (`useSharedNow`), with the whole date and time in a tooltip on hover or focus,
 * as Claude shows it under a message.
 */
export function MessageTime({ at }: { at: string }) {
  const now = useSharedNow();
  const words = saidAgo(at, new Date(now));
  if (!words) return null;
  const full = fullTime(at);
  return (
    <Tooltip>
      <TooltipTrigger
        className="shrink-0 whitespace-nowrap rounded-sm px-1 text-muted-foreground text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-slot="message-time"
        render={<time dateTime={at} />}
        // Reached by Tab, so the whole date shows on focus as it does on hover.
        tabIndex={0}
      >
        <span aria-hidden>{words}</span>
        <span className="sr-only">{full}</span>
      </TooltipTrigger>
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The day and time over a message sent after a pause, and over the first: "Today, 8:42 AM",
 * "Yesterday, 5:42 PM", "November 23, 9:00 AM" (`dayAndTime`), centred in the column and quiet, as
 * OpenBot Mobile draws it. Read again on the screen's one clock, so "Today" turns into "Yesterday"
 * when the day does.
 */
export function DayLine({ at }: { at: string }) {
  const now = useSharedNow();
  const label = dayAndTime(at, new Date(now));
  if (!label) return null;
  return (
    <div className="mb-6 flex justify-center" data-day-line="">
      <time className="text-muted-foreground text-xs" dateTime={at}>
        {label}
      </time>
    </div>
  );
}
