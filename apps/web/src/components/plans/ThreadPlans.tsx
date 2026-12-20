import type { EnvironmentId, SharedPlan, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, ListChecksIcon, PlayIcon } from "lucide-react";

import {
  changeSharedPlan,
  claimedSteps,
  isAttached,
  lastFinishedStep,
  useSharedPlans,
} from "../../lib/sharedPlansApi";
import { cn } from "../../lib/utils";
import { openPlanPane, PLAN_LIST_PANE_ID } from "../../splitPaneStore";
import { readEnvironment, usePrimaryEnvironment } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

interface ThreadProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** Attaches the thread to plans and opens them beside it. */
export function ThreadPlansMenu({
  environmentId,
  threadId,
  title,
}: ThreadProps & { readonly title: string }) {
  const gt = useGT();
  const { plans } = useSharedPlans();
  const attached = plans.filter((plan) => isAttached(plan, environmentId, threadId));
  // The plans are kept on the machine that serves this page; agents elsewhere reach them by a link.
  const home = usePrimaryEnvironment();
  const elsewhere = home !== null && home.environmentId !== environmentId;
  const links = useLinkedEnvironments(
    elsewhere ? environmentId : null,
    elsewhere ? home.environmentId : undefined,
  );

  /** Why the thread's agent could not use a plan, or null when it can. */
  const planProblem = (): string | null => {
    if (!elsewhere) return null;
    const machine = readEnvironment(environmentId);
    const label = machine?.label ?? gt`That machine`;
    if (machine?.serverConfig?.environment.capabilities.sharedPlans !== true) {
      return gt`${{ machine: label }} runs a T3 Code without shared plans, so its agents cannot see them. Update it first.`;
    }
    if (!links.has(home.environmentId)) {
      return gt`${{ machine: label }} is not linked to ${{ home: home.label }}, where the plans are kept. Link it in Settings → Environments → Linked environments.`;
    }
    return null;
  };

  const setAttached = (plan: SharedPlan, attach: boolean) => {
    const problem = attach ? planProblem() : null;
    if (problem !== null) {
      toastManager.add({
        type: "error",
        title: gt`This thread cannot use the plan`,
        description: problem,
      });
      return;
    }
    void changeSharedPlan(
      { action: attach ? "attach" : "detach", plan: plan.id },
      { environmentId, threadId, title },
    ).then(
      () => {
        if (attach) openPlanPane(plan.id);
      },
      (error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt`The plan was not changed`,
          description: error instanceof Error ? error.message : String(error),
        }),
    );
  };

  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <button
                type="button"
                aria-label={gt`Plans`}
                className={cn(
                  "grid size-6 shrink-0 cursor-pointer place-items-center rounded-md border transition-colors [-webkit-app-region:no-drag]",
                  attached.length > 0
                    ? "border-info/60 bg-info/15 text-info-foreground hover:bg-info/25"
                    : "border-border/80 bg-secondary/60 text-foreground hover:border-foreground/40 hover:bg-secondary",
                )}
              />
            }
          >
            <ListChecksIcon className="size-3.5 shrink-0" aria-hidden />
          </MenuTrigger>
        }
        label={
          attached.length > 0 ? attached.map((plan) => plan.name).join(", ") : <T>Attach a plan</T>
        }
        side="bottom"
      />
      <MenuPopup align="end" side="bottom" className="w-72 max-h-96 overflow-y-auto">
        {attached.map((plan) => (
          <MenuItem key={plan.id} onClick={() => openPlanPane(plan.id)}>
            <ListChecksIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{gt`Show ${{ plan: plan.name }}`}</span>
          </MenuItem>
        ))}
        <MenuItem onClick={() => openPlanPane(PLAN_LIST_PANE_ID)}>
          <ListChecksIcon className="size-3.5 shrink-0" />
          <T>All plans</T>
        </MenuItem>
        {plans.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>
                <T>This thread works on</T>
              </MenuGroupLabel>
              {plans.map((plan) => (
                <MenuCheckboxItem
                  key={plan.id}
                  checked={isAttached(plan, environmentId, threadId)}
                  onCheckedChange={(checked) => setAttached(plan, checked)}
                  closeOnClick
                >
                  <span className="block truncate">{plan.name}</span>
                </MenuCheckboxItem>
              ))}
            </MenuGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** The names of the plan steps this thread has claimed, or its last finished step when idle. */
export function ClaimedStepsBar({ environmentId, threadId }: ThreadProps) {
  const gt = useGT();
  const { plans } = useSharedPlans();
  const claimed = claimedSteps(plans, environmentId, threadId);
  if (claimed.length > 0) {
    return (
      <div
        aria-label={gt`Claimed plan steps`}
        className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border/60 bg-warning/8 px-3 py-1 text-xs"
      >
        {claimed.map(({ plan, step }) => (
          <button
            key={`${plan.id}:${step.name}`}
            type="button"
            title={plan.name}
            onClick={() => openPlanPane(plan.id)}
            className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 text-left font-medium text-warning-foreground hover:underline"
          >
            <PlayIcon className="size-3 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{step.name}</span>
          </button>
        ))}
      </div>
    );
  }
  const finished = lastFinishedStep(plans, environmentId, threadId);
  if (finished === null) return null;
  return (
    <div
      aria-label={gt`Claimed plan steps`}
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border/60 bg-muted/40 px-3 py-1 text-xs"
    >
      <button
        type="button"
        title={finished.plan.name}
        onClick={() => openPlanPane(finished.plan.id)}
        className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 text-left font-medium text-muted-foreground opacity-65 transition-opacity hover:opacity-95 hover:underline"
      >
        <CheckIcon className="size-3 shrink-0 text-success" aria-hidden />
        <span className="min-w-0 truncate line-through">{finished.step.name}</span>
      </button>
    </div>
  );
}
