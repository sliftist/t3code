import type { SharedPlan, SharedPlanStep } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";

/**
 * Where a step that was added above another one is shown, by when it was added: names change. It
 * stays with that step for as long as that one is in the section it was in.
 */
const Placements = Schema.Record(
  Schema.String,
  Schema.Struct({ above: Schema.String, section: Schema.Number }),
);
export type StepPlacements = typeof Placements.Type;

const NO_PLACEMENTS: StepPlacements = {};

/** Kept in the browser: it changes only how the plan is shown. */
export const useStepPlacements = () =>
  useLocalStorage("t3code:plan-step-placements:v1", NO_PLACEMENTS, Placements);

/** In progress, then not started, then finished, as each step's icon shows it. */
export function stepSection(
  step: SharedPlanStep,
  siblings: readonly SharedPlanStep[],
  placements: StepPlacements,
): number {
  if (step.finished !== undefined) return 2;
  if (step.started !== undefined) return 0;
  const placement = placements[step.created];
  if (placement === undefined) return 1;
  // Steps added together were added at the same time, so several can be meant. A step is only ever
  // added above one that was there before it, so this comes to an end.
  const stays = siblings.some(
    (sibling) =>
      sibling.created === placement.above &&
      sibling.created < step.created &&
      stepSection(sibling, siblings, placements) === placement.section,
  );
  return stays ? placement.section : 1;
}

const listsOf = (steps: readonly SharedPlanStep[]): readonly (readonly SharedPlanStep[])[] => [
  steps,
  ...steps.flatMap((step) => listsOf(step.steps)),
];

const everyStep = (plan: SharedPlan): readonly SharedPlanStep[] => listsOf(plan.steps).flat();

/** The placements once steps were added to `before` above the one named `name`, without those gone. */
export function placedAbove(
  before: SharedPlan,
  plans: readonly SharedPlan[],
  name: string,
  placements: StepPlacements,
): StepPlacements {
  const all = new Set(plans.flatMap(everyStep).map((step) => step.created));
  const kept = Object.entries(placements).filter(([created]) => all.has(created));
  const next: StepPlacements = Object.fromEntries(kept);
  const plan = plans.find((entry) => entry.id === before.id);
  const has = (list: readonly SharedPlanStep[]) => list.some((step) => step.name === name);
  const siblings = listsOf(plan?.steps ?? []).find(has) ?? [];
  const at = siblings.findIndex((step) => step.name === name);
  const above = siblings[at];
  const added = siblings[at - 1];
  if (above === undefined || added === undefined) return next;
  if (everyStep(before).some((step) => step.created === added.created)) return next;
  const section = stepSection(above, siblings, placements);
  return section === 1 ? next : { ...next, [added.created]: { above: above.created, section } };
}
