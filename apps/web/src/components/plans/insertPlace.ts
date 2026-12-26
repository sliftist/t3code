import type { SharedPlanStep } from "@t3tools/contracts";

export interface InsertPlace {
  readonly before?: string;
  readonly under?: string;
}

const isOpen = (step: SharedPlanStep) => step.finished === undefined && step.started === undefined;

/**
 * Where new steps go in the plan so that they are shown as close above the step named `name` as
 * they can be. The page shows assigned steps and those in progress first, then those not started,
 * then the finished ones, and a new step is not started: above one of the first it is the first of
 * its kind, above a finished one the last.
 */
export function insertPlace(
  steps: readonly SharedPlanStep[],
  name: string,
  under?: string,
): InsertPlace | undefined {
  const step = steps.find((entry) => entry.name === name);
  if (step === undefined) {
    for (const parent of steps) {
      const place = insertPlace(parent.steps, name, parent.name);
      if (place !== undefined) return place;
    }
    return undefined;
  }
  const first = steps.find(isOpen);
  if (isOpen(step) || first === undefined) return { before: name };
  if (step.finished === undefined) return { before: first.name };
  const next = steps[steps.findLastIndex(isOpen) + 1];
  if (next !== undefined) return { before: next.name };
  return under === undefined ? {} : { under };
}
