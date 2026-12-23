import { Outlet, createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { StickyNoteIcon } from "lucide-react";
import { useEffect } from "react";

import { MainPaneControl } from "../components/MainPaneControl";
import { PinnedSplitPane } from "../components/PinnedSplitPane";
import { ThreadRouteView } from "../components/ThreadRouteView";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { VoiceModeInsecureDialog, VoiceModeStrip } from "../components/chat/VoiceModeControls";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveOrCreateNoteId } from "../lib/notesApi";
import {
  attachSplitPaneRouter,
  isNoteThreadRef,
  makeNoteThreadRef,
  pinSplitThread,
  setSplitPaneRows,
  useSplitPaneState,
  type SplitPaneEntry,
  type SplitPaneRows,
} from "../splitPaneStore";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { cn } from "../lib/utils";

function chunkSplitColumns(
  entries: readonly SplitPaneEntry[],
  rowsPerColumn: number,
): readonly (readonly SplitPaneEntry[])[] {
  const columns: SplitPaneEntry[][] = [];
  for (let index = 0; index < entries.length; index += rowsPerColumn) {
    columns.push(entries.slice(index, index + rowsPerColumn));
  }
  return columns;
}

function ChatRouteLayout() {
  const gt = useGT();
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the split-pane URL store to the live router instance (including across HMR)
  useEffect(() => {
    attachSplitPaneRouter(router);
  }, [router]);
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const { panes: splitPanes, rows: splitPaneRows, mainCollapsed } = useSplitPaneState();
  const showSplitPanes = splitPanes.length > 0 && !modalOpen;
  const hideMainPane = showSplitPanes && mainCollapsed;
  const splitColumns = showSplitPanes ? chunkSplitColumns(splitPanes, splitPaneRows) : [];

  const handleAddNotePane = () => {
    const pinnedNoteIds = new Set(
      splitPanes
        .filter((entry) => isNoteThreadRef(entry.threadRef))
        .map((entry) => entry.threadRef.threadId),
    );
    void resolveOrCreateNoteId(pinnedNoteIds).then((noteId) => {
      pinSplitThread(makeNoteThreadRef(noteId));
    });
  };

  const mainPane = shownTarget ? (
    <ThreadRouteView
      target={shownTarget}
      background={modalOpen || hideMainPane}
      containedTitlebarControls={showSplitPanes}
    />
  ) : modalOpen ? (
    <SidebarInset className="h-dvh" />
  ) : (
    <Outlet />
  );

  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen && !hideMainPane ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      <div
        className={
          showSplitPanes
            ? // Panes are narrow next to the window, so each one uses its whole width.
              "flex h-svh min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden md:h-dvh [--chat-content-max-width:100%] [--chat-lane-padding:0.5rem]"
            : "contents"
        }
      >
        <div
          inert={hideMainPane}
          className={
            hideMainPane
              ? "hidden"
              : showSplitPanes
                ? "flex h-full min-h-0 min-w-[360px] flex-1 flex-col overflow-hidden"
                : "contents"
          }
        >
          {mainPane}
        </div>
        {hideMainPane ? (
          <div className="flex h-full w-14 shrink-0 flex-col items-center gap-2 border-r border-border bg-background pt-2 max-md:pt-[var(--workspace-topbar-height)] [[data-sidebar-state=collapsed]_&]:pt-[var(--workspace-topbar-height)]">
            <MainPaneControl />
            <SharedTooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Pin note pane`}
                  onClick={handleAddNotePane}
                  className="grid size-6 cursor-pointer place-items-center rounded-md border border-border/80 bg-secondary/60 text-amber-300 transition-colors hover:border-amber-300/60 hover:bg-secondary hover:text-amber-200"
                >
                  <StickyNoteIcon className="size-3.5" aria-hidden />
                </button>
              }
              label={gt`Pin note pane`}
              side="right"
            />
            <div
              role="group"
              aria-label={gt`Pinned rows`}
              className="flex flex-col items-center gap-0.5 rounded-md border border-border/80 bg-secondary/40 p-0.5"
            >
              {([1, 2, 3] as const satisfies readonly SplitPaneRows[]).map((rowCount) => {
                const active = splitPaneRows === rowCount;
                return (
                  <button
                    key={rowCount}
                    type="button"
                    aria-pressed={active}
                    aria-label={gt`${{ count: rowCount }} rows`}
                    onClick={() => setSplitPaneRows(rowCount)}
                    className={cn(
                      "grid size-5 cursor-pointer place-items-center rounded text-2xs font-medium tabular-nums transition-colors",
                      active
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {rowCount}
                  </button>
                );
              })}
            </div>
            <VoiceModeStrip />
          </div>
        ) : null}
        {showSplitPanes
          ? splitColumns.map((column, columnIndex) => (
              <div
                key={`split-col-${columnIndex}`}
                className={cn(
                  "flex h-full min-h-0 min-w-[360px] flex-1 flex-col overflow-hidden bg-background [--workspace-gutter-end:0.5rem] [--workspace-gutter-start:0.5rem]",
                  (!hideMainPane || columnIndex > 0) && "border-l border-border",
                )}
              >
                {column.map((entry, rowIndex) => (
                  <div
                    key={entry.key}
                    className={cn(
                      "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
                      rowIndex > 0 && "border-t border-border",
                      // Beside the folded main pane this header is under the window's own controls.
                      hideMainPane &&
                        columnIndex === 0 &&
                        rowIndex === 0 &&
                        "[[data-sidebar-state=collapsed]_&]:[--workspace-gutter-start:calc(var(--workspace-titlebar-content-left)-3.5rem)]",
                    )}
                  >
                    <PinnedSplitPane threadRef={entry.threadRef} />
                  </div>
                ))}
              </div>
            ))
          : null}
      </div>
      {modalOpen ? <Outlet /> : null}
      <GlobalVoiceInputIndicator hidden={modalOpen} />
      <VoiceModeInsecureDialog />
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
