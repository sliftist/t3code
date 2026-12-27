import type { SharedPlanStep } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { cn } from "../../lib/utils";

const withThoseUnder = (steps: readonly SharedPlanStep[]): readonly SharedPlanStep[] =>
  steps.flatMap((step) => [step, ...withThoseUnder(step.steps)]);

/** `5+2/8`: how many of the steps are done, how many in progress, and how many there are. */
export function StepCount({
  steps,
  topOnly = false,
}: {
  readonly steps: readonly SharedPlanStep[];
  /** Leaves out the steps under them. */
  readonly topOnly?: boolean;
}) {
  const gt = useGT();
  const counted = topOnly ? steps : withThoseUnder(steps);
  const total = counted.length;
  if (total === 0) return null;
  const finished = counted.filter((step) => step.finished !== undefined).length;
  const active = counted.filter(
    (step) => step.finished === undefined && step.started !== undefined,
  ).length;
  return (
    <span
      className={cn(
        "shrink-0 rounded px-1.5 text-xs font-semibold tabular-nums",
        finished === total
          ? "bg-success/15 text-success-foreground"
          : "bg-secondary text-foreground",
      )}
    >
      <span aria-hidden>
        {finished}
        {active === 0 ? null : <span className="text-warning-foreground">+{active}</span>}/{total}
      </span>
      <span className="sr-only">
        {gt`${{ finished }} done and ${{ active }} in progress of ${{ total }} steps`}
      </span>
    </span>
  );
}
