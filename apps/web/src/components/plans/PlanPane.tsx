import { useNavigate } from "@tanstack/react-router";
import type { SharedPlan } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  BrushCleaningIcon,
  ChevronLeftIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  HistoryIcon,
  ListChecksIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { changeSharedPlan, useSharedPlans } from "../../lib/sharedPlansApi";
import { makePlanThreadRef, PLAN_LIST_PANE_ID, replaceSplitThread } from "../../splitPaneStore";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { DeletedSteps } from "./DeletedSteps";
import { PlanPaneHeader } from "./PlanPaneHeader";
import {
  agoText,
  countCleanable,
  DEFAULT_FOLDS,
  PlanText,
  StepList,
  TextsForm,
  ThreadChip,
} from "./PlanSteps";
import { PlanTextEditor, type PlanTextTarget } from "./PlanTextEditor";

/** A shared plan, or with `PLAN_LIST_PANE_ID` the list of them, as a pane or a page. */
export function PlanPane({
  planId,
  isSplitPane = false,
}: {
  readonly planId: string;
  readonly isSplitPane?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { plans, loaded, error } = useSharedPlans();
  const plan = plans.find((entry) => entry.id === planId);
  const isList = planId === PLAN_LIST_PANE_ID;

  const open = (id: string) => {
    if (isSplitPane) replaceSplitThread(makePlanThreadRef(planId), makePlanThreadRef(id));
    else if (id === PLAN_LIST_PANE_ID) void navigate({ to: "/plans" });
    else void navigate({ to: "/plans/$planId", params: { planId: id } });
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <PlanPaneHeader planId={planId} isSplitPane={isSplitPane}>
        {isList ? null : (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`All plans`}
            onClick={() => open(PLAN_LIST_PANE_ID)}
          >
            <ChevronLeftIcon aria-hidden />
          </Button>
        )}
        <ListChecksIcon className="size-3.5 shrink-0 text-info-foreground" aria-hidden />
        <span className="min-w-0 truncate text-sm font-medium">
          {isList ? <T>Plans</T> : (plan?.name ?? planId)}
        </span>
      </PlanPaneHeader>
      {error === null ? null : (
        <div className="shrink-0 border-b border-border px-4 py-1.5 text-xs text-destructive">
          {error}
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto p-2 text-sm">
          {!loaded ? (
            <Spinner />
          ) : isList ? (
            <PlanList plans={plans} onOpen={open} />
          ) : plan === undefined ? (
            <p className="text-muted-foreground">
              <T>There is no such plan any more.</T>
            </p>
          ) : (
            <PlanView key={plan.id} plan={plan} onDeleted={() => open(PLAN_LIST_PANE_ID)} />
          )}
        </div>
      </div>
    </div>
  );
}

function PlanList({
  plans,
  onOpen,
}: {
  readonly plans: readonly SharedPlan[];
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const [creating, setCreating] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      {creating ? (
        <TextsForm
          initial={{ name: "", description: "" }}
          onCancel={() => setCreating(false)}
          onSave={async ({ name, description }) => {
            const id = await changeSharedPlan({ action: "create_plan", name, description });
            if (id !== undefined) onOpen(id);
          }}
        />
      ) : (
        <div className="pb-2">
          <Button type="button" size="xs" variant="outline" onClick={() => setCreating(true)}>
            <PlusIcon aria-hidden />
            <T>New plan</T>
          </Button>
        </div>
      )}
      {plans.length === 0 && !creating ? (
        <p className="text-muted-foreground">
          <T>No plans yet.</T>
        </p>
      ) : null}
      {plans.map((plan) => {
        const done = plan.steps.filter((step) => step.finished !== undefined).length;
        const claimed = plan.steps.filter((step) => step.claim !== undefined).length;
        return (
          <button
            key={plan.id}
            type="button"
            onClick={() => onOpen(plan.id)}
            className="flex cursor-pointer flex-col gap-0.5 rounded-md border border-border/60 px-3 py-2 text-left hover:bg-accent"
          >
            <span className="font-medium">{plan.name}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {gt`${{ done }} of ${{ total: plan.steps.length }} steps done · ${{ claimed }} claimed · changed ${{ ago: agoText(plan.modified) }}`}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function PlanView({
  plan,
  onDeleted,
}: {
  readonly plan: SharedPlan;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState<PlanTextTarget | null>(null);
  const [folds, setFolds] = useState(DEFAULT_FOLDS);
  const [deleting, setDeleting] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [showsDeleted, setShowsDeleted] = useState(false);
  const finished = countCleanable(plan.steps);

  const cleanUp = () => {
    setCleaning(false);
    void changeSharedPlan({ action: "remove_finished", plan: plan.id }).catch((error: unknown) =>
      toastManager.add({ type: "error", title: String(error) }),
    );
  };

  const remove = () => {
    void changeSharedPlan({ action: "delete_plan", plan: plan.id }).then(
      onDeleted,
      (error: unknown) => toastManager.add({ type: "error", title: String(error) }),
    );
  };

  return (
    <div className="flex flex-col gap-3">
      {editing === null ? null : (
        <PlanTextEditor plan={plan} target={editing} onClose={() => setEditing(null)} />
      )}
      <div className="flex flex-col gap-1.5">
        <PlanText text={plan.description} />
        <PlanText text={plan.notes} tone="notes" />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => setEditing({ kind: "plan" })}
          >
            <PencilIcon aria-hidden />
            <T>Edit plan</T>
          </Button>
          {plan.steps.length === 0 ? null : (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setFolds({ all: true, steps: {} })}
              >
                <ChevronsDownUpIcon aria-hidden />
                <T>Collapse all</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setFolds({ all: false, steps: {} })}
              >
                <ChevronsUpDownIcon aria-hidden />
                <T>Expand all</T>
              </Button>
            </>
          )}
          {finished === 0 ? null : cleaning ? (
            <>
              <Button type="button" size="xs" variant="destructive" onClick={cleanUp}>
                {gt`Delete ${{ count: finished }} finished steps`}
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setCleaning(false)}>
                <T>Cancel</T>
              </Button>
            </>
          ) : (
            <Button type="button" size="xs" variant="outline" onClick={() => setCleaning(true)}>
              <BrushCleaningIcon aria-hidden />
              <T>Clean up finished</T>
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant={showsDeleted ? "secondary" : "outline"}
            aria-expanded={showsDeleted}
            onClick={() => setShowsDeleted(!showsDeleted)}
          >
            <HistoryIcon aria-hidden />
            <T>Deleted steps</T>
          </Button>
          {deleting ? (
            <>
              <Button type="button" size="xs" variant="destructive" onClick={remove}>
                <T>Delete for everyone</T>
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setDeleting(false)}>
                <T>Cancel</T>
              </Button>
            </>
          ) : (
            <Button type="button" size="xs" variant="ghost" onClick={() => setDeleting(true)}>
              <Trash2Icon aria-hidden />
              <T>Delete</T>
            </Button>
          )}
          {plan.threads.map((thread) => (
            <ThreadChip
              key={`${thread.environmentId}:${thread.threadId}`}
              thread={thread}
              onRemove={() =>
                void changeSharedPlan({ action: "detach", plan: plan.id }, thread).catch(
                  (error: unknown) => toastManager.add({ type: "error", title: String(error) }),
                )
              }
            />
          ))}
        </div>
      </div>
      {showsDeleted ? <DeletedSteps plan={plan} /> : null}
      <StepList
        plan={plan}
        steps={plan.steps}
        folds={folds}
        onFold={setFolds}
        onEdit={setEditing}
      />
    </div>
  );
}
