import { afterPauses, dayAndTime } from "@openbot/shared/message-times";
import { formatDateTime } from "@openbot/shared/time-text";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { channelKeys, messageTimesQueryOptions } from "@/lib/channels/queries";
import { useSharedNow } from "@/lib/elapsed";
import { relativeTime } from "@/lib/relative-time";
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
 * The times of a conversation with one Bot, joined to its transcript by message id.
 *
 * THE TRANSCRIPT HAS NO TIMES OF ITS OWN. It is the thread as AG-UI carries it, and an AG-UI message
 * has an id, a role and its content, never when it was said. The server's list of the same
 * conversation does (`listConversationMessages` with the Bot, read in `messageTimesQueryOptions`):
 * the messages the thread holds, each under the id the thread gives it, with its `createdAt`. A
 * message the list doesn't hold yet (one still being written, one just sent) has no time and draws
 * none, as on OpenBot Mobile, until the list is read again as the run ends (`busy` going false).
 *
 * Older pages are read only while the oldest message drawn (`readTo`) is older than every message
 * read so far, and only where the list's oldest page still meets the transcript: a list that holds
 * none of the transcript's messages reads no further, so nothing is read for a transcript it can't
 * give times to.
 */
export function useMessageTimes(
  conversationId: string,
  botId: string,
  messages: readonly { id: string }[],
  busy: boolean,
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

  // A turn ended: what it said is in the list now, with its time.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy)
      void queryClient.invalidateQueries({
        queryKey: channelKeys.messageTimes(conversationId, botId),
      });
    wasBusy.current = busy;
  }, [busy, conversationId, botId]);

  const [wanted, setWanted] = useState<string | null>(null);
  const { hasNextPage, isFetching, fetchNextPage } = times;
  useEffect(() => {
    if (wanted === null || at.has(wanted) || !hasNextPage || isFetching) return;
    const order = new Map(
      messages.map((message, index) => [message.id, index]),
    );
    const wantedAt = order.get(wanted);
    // The oldest message read that the transcript holds: past it, the transcript reaches further back.
    const reached = pages
      ?.at(-1)
      ?.messages?.findLast((message) => order.has(message.id));
    const reachedAt = reached ? order.get(reached.id) : undefined;
    if (
      wantedAt !== undefined &&
      reachedAt !== undefined &&
      wantedAt < reachedAt
    )
      void fetchNextPage();
  }, [wanted, at, pages, messages, hasNextPage, isFetching, fetchNextPage]);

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
 * When a message was said, beside the actions under it: "now", "5 minutes ago", "3 weeks ago", kept
 * up to date by the screen's one clock (`useSharedNow`), with the whole date and time in a tooltip on
 * hover or focus, as Claude shows it under a message. A time less than a minute old, or a moment
 * ahead of this clock (a server's clock can run fast), is "now".
 */
export function MessageTime({ at }: { at: string }) {
  const now = useSharedNow();
  const said = Date.parse(at);
  if (Number.isNaN(said)) return null;
  const words = relativeTime(at, new Date(now - said < 60_000 ? said : now));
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
