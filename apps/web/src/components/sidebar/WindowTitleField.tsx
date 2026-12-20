import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PencilIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { parseWindowTitleParam, setWindowTitle } from "../../windowTitle";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** This window's own name, which is also its title in the taskbar. Click to change it. */
export function WindowTitleField({ onBackdrop }: { readonly onBackdrop: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const name = useLocation({
    select: (location) => parseWindowTitleParam((location.search as { title?: unknown }).title),
  });
  const [draft, setDraft] = useState<string | null>(null);

  if (draft !== null) {
    const commit = () => {
      setDraft(null);
      if (draft.trim() !== (name ?? "")) setWindowTitle(router, draft);
    };
    return (
      <input
        autoFocus
        aria-label={gt`Window name`}
        placeholder={gt`Window name`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") commit();
          else if (event.key === "Escape") setDraft(null);
        }}
        className="h-6 min-w-0 flex-1 rounded-sm bg-background px-1.5 text-sm font-medium text-foreground ring-1 ring-ring outline-none ring-inset [-webkit-app-region:no-drag]"
      />
    );
  }
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={name === undefined ? gt`Name this window` : gt`Rename window ${{ name }}`}
          onClick={() => setDraft(name ?? "")}
          className={cn(
            "inline-flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-sm font-medium [-webkit-app-region:no-drag]",
            onBackdrop
              ? "text-white hover:bg-white/15"
              : "text-foreground hover:bg-sidebar-row-hover",
          )}
        >
          {name === undefined ? null : <span className="min-w-0 truncate">{name}</span>}
          <PencilIcon className="size-3 shrink-0 opacity-70" aria-hidden />
        </button>
      }
      label={gt`Name this window in the taskbar`}
      side="bottom"
    />
  );
}
