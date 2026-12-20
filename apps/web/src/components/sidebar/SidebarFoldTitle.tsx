import * as Schema from "effect/Schema";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";

/** Whether a sidebar list is open, remembered in this browser. */
export function useSidebarFold(list: "environments" | "projects") {
  const [open, setOpen] = useLocalStorage(`t3code:sidebar:${list}-open`, true, Schema.Boolean);
  return [open, () => setOpen((value) => !value)] as const;
}

/** A sidebar list's title. A click folds the list away or brings it back. */
export function SidebarFoldTitle({
  open,
  onToggle,
  className,
  children,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        "flex min-w-0 shrink cursor-pointer items-center gap-1 rounded-sm py-0.5 text-left text-2xs font-medium tracking-wide text-sidebar-muted-foreground uppercase outline-none select-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        className,
      )}
    >
      <ChevronRightIcon
        aria-hidden
        className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")}
      />
      {children}
    </button>
  );
}
