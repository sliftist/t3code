import { useGT } from "gt-react";
import { ArrowLeftToLineIcon, ArrowRightFromLineIcon } from "lucide-react";

import { cn } from "../lib/utils";
import { toggleMainPaneCollapsed, useMainPaneCollapsed, useSplitPanes } from "../splitPaneStore";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

/**
 * Folds the main pane away beside pinned ones: first in the main pane's own header, and in the
 * strip left in its place to bring it back. Nothing is shown without pinned panes.
 */
export function MainPaneControl({ className }: { readonly className?: string }) {
  const gt = useGT();
  const collapsed = useMainPaneCollapsed();
  const hasPinnedPanes = useSplitPanes().length > 0;
  if (!hasPinnedPanes) return null;
  const label = collapsed ? gt`Show main pane` : gt`Collapse main pane`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          aria-pressed={!collapsed}
          onClick={toggleMainPaneCollapsed}
          className={cn("shrink-0 [-webkit-app-region:no-drag]", className)}
        />
      }
      label={label}
      side="bottom"
    >
      {collapsed ? (
        <ArrowRightFromLineIcon className="size-4" aria-hidden />
      ) : (
        <ArrowLeftToLineIcon className="size-4" aria-hidden />
      )}
    </SharedTooltipTrigger>
  );
}
