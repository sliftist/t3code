// oxlint-disable effecttsgo/node-builtin-import
import * as NodeCrypto from "node:crypto";

import type {
  DeletedSharedPlanStep,
  SharedPlan,
  SharedPlanStep,
  SharedPlanThread,
} from "@t3tools/contracts";

import { SharedPlanRefusal, withChildren } from "./sharedPlan.ts";

interface StepBefore {
  readonly copy: SharedPlanStep;
  readonly under: SharedPlanStep | undefined;
}

/** Every step as it is now, by the step itself: a change alters steps in place. */
export function stepsBefore(plan: SharedPlan): ReadonlyMap<SharedPlanStep, StepBefore> {
  const known = new Map<SharedPlanStep, StepBefore>();
  const walk = (
    steps: ReadonlyArray<SharedPlanStep>,
    copies: ReadonlyArray<SharedPlanStep>,
    under: SharedPlanStep | undefined,
  ) =>
    steps.forEach((step, index) => {
      const copy = copies[index]!;
      known.set(step, { copy, under });
      walk(step.steps, copy.steps, step);
    });
  walk(plan.steps, structuredClone(plan.steps), undefined);
  return known;
}

/** What a change took out of the plan, each with the steps that went with it. */
export function deletedSince(
  before: ReadonlyMap<SharedPlanStep, StepBefore>,
  plan: SharedPlan,
  at: string,
  by: SharedPlanThread | undefined,
): DeletedSharedPlanStep[] {
  const left = new Set(withChildren(plan.steps));
  const deleted: DeletedSharedPlanStep[] = [];
  for (const [step, { copy, under }] of before) {
    const parentIsGone = under !== undefined && !left.has(under);
    if (left.has(step)) {
      // It was moved out of a step that was deleted, so it is not part of that one.
      if (parentIsGone) {
        const siblings = before.get(under)!.copy.steps;
        siblings.splice(siblings.indexOf(copy), 1);
      }
    } else if (!parentIsGone) {
      deleted.push({
        id: NodeCrypto.randomUUID(),
        at,
        ...(by === undefined ? {} : { by }),
        ...(under === undefined ? {} : { under: under.name }),
        step: copy,
      });
    }
  }
  return deleted;
}

/** Puts a deleted step back under what it was under, or at the top level when that is gone. */
export function restoreStep(plan: SharedPlan, deleted: DeletedSharedPlanStep): void {
  const step = structuredClone(deleted.step);
  const all = withChildren(plan.steps);
  const names = new Set(all.map((entry) => entry.name));
  const taken = withChildren([step]).find((entry) => names.has(entry.name));
  if (taken !== undefined) {
    throw new SharedPlanRefusal(
      `The plan already has a step named ${JSON.stringify(taken.name)}. Rename that one first.`,
    );
  }
  for (const entry of withChildren([step])) delete entry.claim;
  const parent = all.find((entry) => entry.name === deleted.under);
  (parent ?? plan).steps.push(step);
  if (step.finished !== undefined) return;
  // Open work opens what it is under.
  for (const entry of all) {
    if (withChildren(entry.steps).includes(step)) delete entry.finished;
  }
}
