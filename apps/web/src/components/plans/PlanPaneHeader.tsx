import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  PanelLeftCloseIcon,
  PinIcon,
  PinOffIcon,
  Rows3Icon,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import {
  makePlanThreadRef,
  moveSplitThread,
  setMainPaneCollapsed,
  setSplitPaneRows,
  toggleSplitThread,
  useIsSplitThreadPinned,
  useSplitPaneRows,
  useSplitPanes,
  useSplitPaneSlot,
  type SplitPaneRows,
} from "../../splitPaneStore";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** A plan pane's top bar: its title, then the same pane controls notes and threads have. */
export function PlanPaneHeader({
  planId,
  isSplitPane,
  children,
}: {
  readonly planId: string;
  readonly isSplitPane: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const ref = makePlanThreadRef(planId);
  const splitPanes = useSplitPanes();
  const rows = useSplitPaneRows();
  const pinned = useIsSplitThreadPinned(ref);
  const slot = useSplitPaneSlot(ref);
  return (
    <header
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1.5 border-b border-border/60 bg-background pr-3 pl-(--workspace-gutter-start)",
        !isSplitPane && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
      {isSplitPane && slot !== null && slot.total > 1 ? (
        <>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={slot.index === 0}
            aria-label={gt`Move to previous slot`}
            onClick={() => moveSplitThread(ref, "prev")}
          >
            <ArrowLeftIcon aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={slot.index === slot.total - 1}
            aria-label={gt`Move to next slot`}
            onClick={() => moveSplitThread(ref, "next")}
          >
            <ArrowRightIcon aria-hidden />
          </Button>
        </>
      ) : null}
      {!isSplitPane && splitPanes.length > 0 ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label={gt`Collapse main pane`}
              onClick={() => setMainPaneCollapsed(true)}
            >
              <PanelLeftCloseIcon aria-hidden />
            </Button>
          }
          label={<T>Collapse main pane</T>}
          side="bottom"
        />
      ) : null}
      {!isSplitPane ? (
        <div
          role="group"
          aria-label={gt`Pinned rows`}
          className="inline-flex h-6 shrink-0 items-center rounded-md border border-border/80 bg-secondary/40 p-0.5"
        >
          <Rows3Icon className="mx-1 size-3 shrink-0 text-muted-foreground" aria-hidden />
          {([1, 2, 3] as const satisfies readonly SplitPaneRows[]).map((count) => (
            <button
              key={count}
              type="button"
              aria-pressed={rows === count}
              aria-label={gt`${{ count }} rows`}
              onClick={() => setSplitPaneRows(count)}
              className={cn(
                "grid h-5 min-w-5 cursor-pointer place-items-center rounded px-1 text-2xs font-medium tabular-nums",
                rows === count
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {count}
            </button>
          ))}
        </div>
      ) : null}
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="outline"
            aria-pressed={pinned}
            aria-label={pinned ? gt`Unpin` : gt`Pin`}
            onClick={() => toggleSplitThread(ref)}
          >
            {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
          </Button>
        }
        label={pinned ? <T>Unpin</T> : <T>Pin</T>}
        side="bottom"
      />
    </header>
  );
}
