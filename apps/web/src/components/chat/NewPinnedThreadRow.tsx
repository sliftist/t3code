import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PinIcon } from "lucide-react";
import { useState } from "react";

import { cn, newThreadId } from "../../lib/utils";
import { pinSplitThread } from "../../splitPaneStore";
import { readProject, readThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";

/** Starts an empty thread in this thread's project, with its model and modes, and pins it beside. */
export function NewPinnedThreadRow({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const create = useOrchestrationCommand(threadEnvironment.launchEmpty);
  const [creating, setCreating] = useState(false);

  const start = async () => {
    const source = readThreadShell(threadRef);
    if (source === null) return;
    setCreating(true);
    // Only a thread the server has can be pinned, so this one is created before its first message.
    const project = readProject({
      environmentId: threadRef.environmentId,
      projectId: source.projectId,
    });
    const folderName = project?.workspaceRoot
      ?.replace(/[\\/]+$/, "")
      .trim()
      .split(/[\\/]/)
      .pop()
      ?.trim();
    const title = folderName || project?.title?.trim() || gt`New thread`;
    const threadId = newThreadId();
    const result = await create({
      environmentId: threadRef.environmentId,
      input: {
        threadId,
        projectId: source.projectId,
        title,
        modelSelection: source.modelSelection,
        runtimeMode: source.runtimeMode,
        interactionMode: source.interactionMode,
      },
    });
    setCreating(false);
    if (result._tag === "Success") {
      pinSplitThread({ environmentId: threadRef.environmentId, threadId });
    }
  };

  return (
    <ThreadDetailsControl
      size="xs"
      variant="ghost"
      part="row"
      panel
      disabled={creating}
      onClick={() => void start()}
    >
      <PinIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
      <span className={cn("ml-0.5 flex-1 text-left", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
        <T>New pinned thread in project</T>
      </span>
    </ThreadDetailsControl>
  );
}
