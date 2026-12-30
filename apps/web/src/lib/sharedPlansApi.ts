import type {
  DeletedSharedPlanStep,
  EnvironmentId,
  SharedPlan,
  SharedPlanChange,
  SharedPlanStep,
  SharedPlanThread,
  ThreadId,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

const POLL_MS = 2_000;

export interface SharedPlansState {
  readonly plans: readonly SharedPlan[];
  readonly loaded: boolean;
  readonly error: string | null;
}

interface PlansAnswer {
  readonly revision: string;
  readonly plans?: readonly SharedPlan[];
  readonly planId?: string;
}

const listeners = new Set<() => void>();
let state: SharedPlansState = { plans: [], loaded: false, error: null };
let revision: string | null = null;
let timer: number | undefined;
// A poll sent before a change must not put the older plans back after it.
let changes = 0;

function publish(next: SharedPlansState): void {
  if (next.plans === state.plans && next.loaded === state.loaded && next.error === state.error) {
    return;
  }
  state = next;
  for (const listener of listeners) listener();
}

async function request(init?: RequestInit): Promise<PlansAnswer> {
  const query = init === undefined && revision !== null ? `?revision=${revision}` : "";
  const response = await fetch(`/api/plans${query}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const body = (await response.json().catch(() => null)) as
    | (PlansAnswer & { readonly error?: string })
    | null;
  if (!response.ok || body === null) {
    throw new Error(body?.error ?? `The plans could not be reached (${response.status}).`);
  }
  return body;
}

function take(answer: PlansAnswer): void {
  revision = answer.revision;
  publish({ plans: answer.plans ?? state.plans, loaded: true, error: null });
}

async function poll(): Promise<void> {
  const sentAt = changes;
  try {
    if (document.visibilityState === "visible") {
      const answer = await request();
      if (sentAt === changes) take(answer);
    }
  } catch (error) {
    publish({ ...state, error: error instanceof Error ? error.message : String(error) });
  }
  if (listeners.size > 0) timer = window.setTimeout(() => void poll(), POLL_MS);
  else timer = undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    timer = 0;
    void poll();
  }
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => state;

/** Every shared plan, kept current while anything shows them. */
export function useSharedPlans(): SharedPlansState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Makes one change as the user and returns the changed plan's id. Throws what the server refused. */
export async function changeSharedPlan(
  change: SharedPlanChange,
  thread?: SharedPlanThread,
): Promise<string | undefined> {
  const answer = await request({
    method: "POST",
    body: JSON.stringify(thread === undefined ? { change } : { change, thread }),
  });
  changes += 1;
  take(answer);
  return answer.planId;
}

/** The steps deleted from a plan until it was last `modified`, the last one first. */
export async function fetchDeletedSteps(
  planId: string,
  modified: string,
): Promise<readonly DeletedSharedPlanStep[]> {
  const query = new URLSearchParams({ plan: planId, modified });
  const response = await fetch(`/api/plans/deleted?${query}`, { credentials: "include" });
  if (!response.ok) {
    throw new Error(`The deleted steps could not be loaded (${response.status}).`);
  }
  const body = (await response.json()) as { readonly deleted: readonly DeletedSharedPlanStep[] };
  return body.deleted;
}

const isThread = (
  thread: SharedPlanThread | undefined,
  environmentId: EnvironmentId,
  threadId: ThreadId,
) => thread?.environmentId === environmentId && thread.threadId === threadId;

export const isAttached = (
  plan: SharedPlan,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean => plan.threads.some((thread) => isThread(thread, environmentId, threadId));

/** The steps a thread has claimed, over all plans. */
export const claimedSteps = (
  plans: readonly SharedPlan[],
  environmentId: EnvironmentId,
  threadId: ThreadId,
): readonly { readonly plan: SharedPlan; readonly step: SharedPlanStep }[] =>
  plans.flatMap((plan) =>
    plan.steps
      .filter((step) => isThread(step.claim, environmentId, threadId))
      .map((step) => ({ plan, step })),
  );

/** The most recently finished step completed by this thread, across all plans. */
export const lastFinishedStep = (
  plans: readonly SharedPlan[],
  environmentId: EnvironmentId,
  threadId: ThreadId,
): { readonly plan: SharedPlan; readonly step: SharedPlanStep } | null => {
  const stack: Array<{ readonly plan: SharedPlan; readonly steps: readonly SharedPlanStep[] }> =
    plans.map((plan) => ({ plan, steps: plan.steps }));
  let bestPlan: SharedPlan | null = null;
  let bestStep: SharedPlanStep | null = null;
  let bestAt = -1;
  while (stack.length > 0) {
    const entry = stack.pop()!;
    for (const step of entry.steps) {
      if (step.finished !== undefined && isThread(step.doneBy, environmentId, threadId)) {
        const at = Date.parse(step.finished);
        const timestamp = Number.isFinite(at) ? at : 0;
        if (timestamp >= bestAt) {
          bestPlan = entry.plan;
          bestStep = step;
          bestAt = timestamp;
        }
      }
      if (step.steps.length > 0) stack.push({ plan: entry.plan, steps: step.steps });
    }
  }
  return bestPlan !== null && bestStep !== null ? { plan: bestPlan, step: bestStep } : null;
};
