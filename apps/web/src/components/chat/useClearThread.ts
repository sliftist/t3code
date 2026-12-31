import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { RunId, ScopedThreadRef } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";
import { armFreshSession, disarmFreshSession } from "./freshSessionArms";

const QUIET = { reportFailure: false } as const;

/**
 * Clears a thread: its waiting messages are dropped, its agent is killed with everything it
 * started, and the next message starts a new one. The agent itself is asked for nothing.
 */
export function useClearThread() {
  const m = useMessages();
  const cancelQueuedRun = useOrchestrationCommand(threadEnvironment.cancelQueuedRun, QUIET);
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, QUIET);
  const stopSession = useOrchestrationCommand(threadEnvironment.stopSession, QUIET);
  const forceStop = useOrchestrationCommand(orchestrationEnvironment.forceStopThread, QUIET);
  const [clearing, setClearing] = useState<ReadonlySet<string>>(() => new Set());

  const clearThread = async (input: {
    readonly threadRef: ScopedThreadRef;
    readonly queuedRunIds: ReadonlyArray<RunId>;
    /** The machine can kill the agent's process; an older one can only end its session. */
    readonly canForceStop: boolean;
  }) => {
    const { environmentId, threadId } = input.threadRef;
    const threadKey = scopedThreadKey(input.threadRef);
    if (clearing.has(threadKey)) return;
    setClearing((current) => new Set(current).add(threadKey));
    armFreshSession(threadKey);
    await Promise.all(
      input.queuedRunIds.map((runId) =>
        cancelQueuedRun({ environmentId, input: { threadId, runId } }),
      ),
    );
    // Stop also ends what the agent delegated, and keeps a restart from continuing its turn.
    await interruptTurn({ environmentId, input: { threadId } });
    const ended = input.canForceStop
      ? await forceStop({ environmentId, input: { threadId } })
      : await stopSession({ environmentId, input: { threadId } });
    setClearing((current) => {
      const next = new Set(current);
      next.delete(threadKey);
      return next;
    });
    if (ended._tag !== "Failure" || isAtomCommandInterrupted(ended)) return;
    // The agent may still be at work, so the thread shows it again.
    disarmFreshSession(threadKey);
    toastManager.add({
      type: "error",
      title: m(msg("Could not clear the thread")),
      description: thrownErrorMessage(squashAtomCommandFailure(ended), m) ?? undefined,
    });
  };

  return { clearThread, isClearing: (threadKey: string) => clearing.has(threadKey) };
}
