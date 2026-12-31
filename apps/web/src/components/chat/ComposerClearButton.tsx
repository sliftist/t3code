import { T, useGT } from "gt-react";
import { EraserIcon } from "lucide-react";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Kills the agent and empties the thread. It stands beside Stop, Resume and Send. */
export function ComposerClearButton({ onClear }: { readonly onClear: () => void }) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={gt`Clear thread`}
          // The message box keeps the focus, for the first message to the new agent.
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            // The collapsed composer opens on a click anywhere in it.
            event.stopPropagation();
            onClear();
          }}
          className="flex h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full bg-foreground/12 px-2 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-destructive/90 hover:text-white"
        />
      }
      label={<T>Kill the agent and clear the thread</T>}
    >
      <EraserIcon className="size-4 shrink-0" aria-hidden />
      <span className="@max-[380px]/composer-surface:hidden">
        <T>Clear</T>
      </span>
    </SharedTooltipTrigger>
  );
}
