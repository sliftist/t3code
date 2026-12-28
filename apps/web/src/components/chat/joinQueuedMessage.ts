import type { EditQueuedRunInput } from "@t3tools/client-runtime/operations";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import {
  COMPOSER_CONTEXT_MAX_RECORDS,
  type ComposerContextRecord,
  type EnvironmentId,
  getProviderAttachmentLimitError,
  type ModelSelection,
  type OrchestrationMessageContext,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  restoreAttachmentOnlyBootstrapPrompt,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";

type MessageAttachments = NonNullable<EditQueuedRunInput["edit"]>["attachments"];

export interface OutgoingMessage {
  readonly text: string;
  readonly attachments: MessageAttachments;
  readonly context?: OrchestrationMessageContext | undefined;
}

type EditQueuedRun = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: EditQueuedRunInput;
}) => Promise<AtomCommandResult<unknown, unknown>>;

export type QueuedMessageJoin =
  | { readonly status: "joined" }
  /** Nothing waits that this message can join, so it is sent on its own. */
  | { readonly status: "none" }
  | { readonly status: "failed"; readonly result: AtomCommandResult<never, unknown> };

const EDIT_SHOWS_TIMEOUT_MS = 10_000;

/** Runs whose edit was never seen to arrive: another one could overwrite it, so none is made. */
const unseenEdits = new Set<RunId>();

/** The thread as soon as `isDone` holds for it, or null when that takes too long. */
function waitForThread(
  ref: ScopedThreadRef,
  isDone: (thread: OrchestrationV2ThreadProjection) => boolean,
): Promise<OrchestrationV2ThreadProjection | null> {
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const settle = (thread: OrchestrationV2ThreadProjection | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(thread);
    };
    const timeout = setTimeout(() => settle(null), EDIT_SHOWS_TIMEOUT_MS);
    unsubscribe = appAtomRegistry.subscribe(
      environmentThreadDetails.stateAtom(ref),
      (state) => {
        const thread = Option.getOrNull(state.data);
        if (thread !== null && isDone(thread)) settle(thread);
      },
      { immediate: true },
    );
    if (settled) unsubscribe();
  });
}

/** Whether this is a plain message of the user, whose run asks for nothing but an answer to it. */
function isPlainUserMessage(
  run: OrchestrationV2Run,
  message: OrchestrationV2ConversationMessage,
): boolean {
  return (
    message.createdBy === "user" &&
    message.followsThreadSelection !== true &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined &&
    message.idleCompaction === undefined &&
    message.context?.guest === undefined &&
    !isSlashCommand(message) &&
    run.queueHeld !== true &&
    run.steerWhenReadyRunId === undefined &&
    run.freshContext !== true &&
    run.outputSchema === undefined &&
    run.delegatedTaskId === undefined &&
    run.sourcePlanRef === undefined &&
    run.workspacePreparation === undefined
  );
}

/** Both messages in one, or null when one turn could not take them together. */
function joinMessages(
  waiting: OrchestrationV2ConversationMessage,
  added: OutgoingMessage,
): (OutgoingMessage & { readonly context: OrchestrationMessageContext }) | null {
  const attachments = [...waiting.attachments, ...added.attachments];
  if (getProviderAttachmentLimitError(attachments) !== undefined) return null;
  const text = restoreAttachmentOnlyBootstrapPrompt(
    [waiting.text, added.text]
      .map(stripAttachmentOnlyBootstrapPrompt)
      .filter((part) => part.trim() !== "")
      .join("\n\n"),
    attachments.length > 0,
  );
  if (text.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) return null;

  const records = new Map<string, ComposerContextRecord>();
  for (const record of [...(waiting.context?.records ?? []), ...(added.context?.records ?? [])]) {
    const known = records.get(record.contextId);
    // The text names records by id, so one id cannot stand for two things.
    if (known !== undefined && JSON.stringify(known) !== JSON.stringify(record)) return null;
    records.set(record.contextId, record);
  }
  if (records.size > COMPOSER_CONTEXT_MAX_RECORDS) return null;
  return { text, attachments, context: { version: 1, records: [...records.values()] } };
}

/**
 * Adds a message to the last one that waits in the thread's queue, so that the agent gets them
 * together. The server starts a turn for each queued message, one after another.
 */
export async function joinQueuedMessage(input: {
  readonly threadRef: ScopedThreadRef;
  readonly message: OutgoingMessage;
  readonly modelSelection: ModelSelection;
  readonly editQueuedRun: EditQueuedRun;
}): Promise<QueuedMessageJoin> {
  const { threadRef, message } = input;
  if (isSlashCommand(message)) return { status: "none" };
  const thread = Option.getOrNull(
    appAtomRegistry.get(environmentThreadDetails.stateAtom(threadRef)).data,
  );
  if (thread === null) return { status: "none" };
  const last = deriveThreadQueueWorkflowState(thread).queuedRuns.at(-1);
  if (
    last?.message === undefined ||
    unseenEdits.has(last.run.id) ||
    !isPlainUserMessage(last.run, last.message) ||
    !modelSelectionsEqual(last.run.modelSelection, input.modelSelection)
  ) {
    return { status: "none" };
  }
  const { run, message: waiting } = last;
  const joined = joinMessages(waiting, message);
  if (joined === null) return { status: "none" };

  const result = await input.editQueuedRun({
    environmentId: threadRef.environmentId,
    input: {
      threadId: threadRef.threadId,
      runId: run.id,
      text: joined.text,
      edit: { messageId: waiting.id, attachments: joined.attachments, context: joined.context },
    },
  });
  // Until the edit shows here, the next message would be added to the text without this one.
  const editedAt = DateTime.toEpochMillis(waiting.updatedAt);
  const showsEdit = (current: OrchestrationV2ThreadProjection) =>
    current.messages.some(
      (candidate) =>
        candidate.id === waiting.id &&
        candidate.text === joined.text &&
        DateTime.toEpochMillis(candidate.updatedAt) > editedAt,
    );
  const isWaiting = (current: OrchestrationV2ThreadProjection) =>
    current.runs.some((candidate) => candidate.id === run.id && candidate.status === "queued");
  const seen = await waitForThread(
    threadRef,
    (current) => showsEdit(current) || !isWaiting(current),
  );
  if (seen === null) unseenEdits.add(run.id);
  if (result._tag === "Success" || (seen !== null && showsEdit(seen))) return { status: "joined" };
  // Refused because its turn had begun or it was removed.
  if (seen !== null) return { status: "none" };
  return { status: "failed", result: result as AtomCommandResult<never, unknown> };
}
