import type { OrchestrationV2ProjectedTurnItem, ScopedThreadRef } from "@t3tools/contracts";
import { type ComponentProps, useLayoutEffect, useState } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useTimelineVisibleTurnItems } from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { MessagesTimeline } from "./MessagesTimeline";

const NO_TURN_ITEMS: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [];

/** Where the conversation since the last clear begins. A schedule's fresh runs clear nothing. */
const clearedBefore = (items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>): number =>
  items.findLastIndex(
    ({ item }) =>
      item.type === "user_message" &&
      item.freshContext === true &&
      item.scheduledTaskId === undefined,
  );

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  cleared,
  historyControls,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries" | "onShowCleared"> & {
  /** The thread was cleared and nothing was sent since. */
  cleared: boolean;
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
}) {
  const allTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  // What came before a clear stays hidden until asked for, by this thread's key and that clear.
  const [shownClear, setShownClear] = useState<string | null>(null);
  const clearedAt = clearedBefore(allTurnItems);
  const clearKey = `${activeThreadKey}:${allTurnItems[clearedAt]?.item.id}`;
  // A citation can point at a message from before.
  const hidesEarlier =
    !cleared && clearedAt > 0 && shownClear !== clearKey && timelineProps.citationRequest == null;
  const visibleTurnItems = cleared
    ? NO_TURN_ITEMS
    : hidesEarlier
      ? allTurnItems.slice(clearedAt)
      : allTurnItems;
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      visibleTurnItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries]);
  return (
    <MessagesTimeline
      {...timelineProps}
      syncing={syncing}
      timelineEntries={displayedEntries}
      // Reaching the top loads older turns, which would all be hidden.
      {...(cleared || hidesEarlier || historyControls === undefined ? {} : { historyControls })}
      {...(hidesEarlier ? { onShowCleared: () => setShownClear(clearKey) } : {})}
    />
  );
}
