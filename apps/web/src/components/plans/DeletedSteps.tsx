import type { DeletedSharedPlanStep, SharedPlan, SharedPlanStep } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CircleIcon, Undo2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { changeSharedPlan, fetchDeletedSteps } from "../../lib/sharedPlansApi";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { agoText, PlanText, ThreadChip } from "./PlanSteps";
import { parseStepName } from "./planStepName";
import { StepCount } from "./StepCount";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The steps that were deleted from a plan, the last one first, each with a button to restore it. */
export function DeletedSteps({ plan }: { readonly plan: SharedPlan }) {
  const [deleted, setDeleted] = useState<readonly DeletedSharedPlanStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Whoever deletes or restores a step changes the plan too, so the list is read again then.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the list in step with the server's file while it is shown
  useEffect(() => {
    let current = true;
    fetchDeletedSteps(plan.id, plan.modified).then(
      (steps) => {
        if (!current) return;
        setDeleted(steps);
        setError(null);
      },
      (reason: unknown) => {
        if (current) setError(messageOf(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [plan.id, plan.modified]);

  return (
    <section className="flex flex-col rounded-md border border-border p-2">
      <h2 className="text-sm font-semibold">
        <T>Deleted steps</T>
      </h2>
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
      {deleted === null ? (
        error === null ? (
          <Spinner />
        ) : null
      ) : deleted.length === 0 ? (
        <p className="text-muted-foreground">
          <T>Nothing was deleted from this plan.</T>
        </p>
      ) : (
        deleted.map((entry) => <DeletedRow key={entry.id} plan={plan} entry={entry} />)
      )}
    </section>
  );
}

function DeletedRow({
  plan,
  entry,
}: {
  readonly plan: SharedPlan;
  readonly entry: DeletedSharedPlanStep;
}) {
  const gt = useGT();
  const [restoring, setRestoring] = useState(false);
  const { step } = entry;
  const restore = () => {
    setRestoring(true);
    void changeSharedPlan({ action: "restore_step", plan: plan.id, deleted: entry.id })
      .catch((error: unknown) => toastManager.add({ type: "error", title: messageOf(error) }))
      .finally(() => setRestoring(false));
  };
  return (
    <div className="flex items-start gap-2 border-b border-border/50 py-1.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <StepText step={step}>
          <span className="text-xs text-muted-foreground">
            {gt`deleted ${{ ago: agoText(entry.at) }}`}
            {entry.under === undefined
              ? null
              : ` · ${gt`was under ${{ parent: parseStepName(entry.under).title }}`}`}
          </span>
          {entry.by === undefined ? null : <ThreadChip thread={entry.by} />}
        </StepText>
      </div>
      <Button type="button" size="xs" variant="outline" disabled={restoring} onClick={restore}>
        <Undo2Icon aria-hidden />
        <T>Restore</T>
      </Button>
    </div>
  );
}

/** A deleted step to read: folded until asked for, and nothing in it can be changed. */
function StepText({
  step,
  children,
}: {
  readonly step: SharedPlanStep;
  readonly children?: React.ReactNode;
}) {
  const gt = useGT();
  const [isOpen, setIsOpen] = useState(false);
  const hasMore = Boolean(step.description || step.notes || step.result || step.steps.length > 0);
  return (
    <div className="flex items-start gap-1.5">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-label={isOpen ? gt`Hide details` : gt`Show details`}
        disabled={!hasMore}
        onClick={() => setIsOpen(!isOpen)}
        className="mt-0.5 shrink-0 cursor-pointer text-muted-foreground hover:text-foreground disabled:invisible"
      >
        {isOpen ? (
          <ChevronDownIcon className="size-4" aria-hidden />
        ) : (
          <ChevronRightIcon className="size-4" aria-hidden />
        )}
      </button>
      <span className="mt-1 shrink-0">
        {step.finished === undefined ? (
          <CircleIcon className="size-3.5 text-muted-foreground" aria-label={gt`Not done`} />
        ) : (
          <CheckIcon className="size-3.5 text-success" aria-label={gt`Done`} />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <StepCount steps={step.steps} />
          <span className="font-medium wrap-anywhere">{parseStepName(step.name).title}</span>
          {step.finished === undefined ? null : (
            <span className="text-xs text-muted-foreground">
              {gt`done ${{ ago: agoText(step.finished) }}`}
            </span>
          )}
          {step.commit ? (
            <code className="rounded bg-secondary px-1 text-xs select-all">{step.commit}</code>
          ) : null}
          {children}
        </div>
        {isOpen ? (
          <>
            {step.doneBy === undefined ? null : (
              <div>
                <ThreadChip thread={step.doneBy} />
              </div>
            )}
            <PlanText text={step.description} />
            <PlanText text={step.notes} tone="notes" />
            <PlanText text={step.result} tone="result" />
            {step.steps.map((child) => (
              <StepText key={child.name} step={child} />
            ))}
          </>
        ) : null}
      </div>
    </div>
  );
}
