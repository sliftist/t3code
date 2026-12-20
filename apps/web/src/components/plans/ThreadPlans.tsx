import type { EnvironmentId, SharedPlan, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ListChecksIcon, PlayIcon } from "lucide-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import {
  changeSharedPlan,
  claimedSteps,
  isAttached,
  useSharedPlans,
} from "../../lib/sharedPlansApi";
import { cn } from "../../lib/utils";
import { openPlanPane, PLAN_LIST_PANE_ID } from "../../splitPaneStore";
import { readPrimaryEnvironmentId } from "../../state/environments";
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

/** The line that tells the agent about the plan. It goes into the composer for the user to send. */
function planMention(plan: SharedPlan, environmentId: EnvironmentId): string {
  const home = readPrimaryEnvironmentId();
  // An agent on another machine has to say where the plans are kept.
  const where =
    home === null || home === environmentId ? "" : `, environmentId ${JSON.stringify(home)}`;
  return `You are working on the shared plan ${JSON.stringify(plan.name)} (t3_plan_read with plan ${JSON.stringify(plan.id)}${where}).`;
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

  const setAttached = (plan: SharedPlan, attach: boolean) => {
    void changeSharedPlan(
      { action: attach ? "attach" : "detach", plan: plan.id },
      { environmentId, threadId, title },
    ).then(
      () => {
        if (!attach) return;
        const ref = { environmentId, threadId };
        const drafts = useComposerDraftStore.getState();
        const prompt = drafts.getComposerDraft(ref)?.prompt ?? "";
        const mention = planMention(plan, environmentId);
        if (!prompt.includes(mention)) {
          drafts.setPrompt(ref, prompt.trim() === "" ? `${mention} ` : `${mention}\n\n${prompt}`);
        }
        openPlanPane(plan.id);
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

/** The names of the plan steps this thread has claimed, under its header. */
export function ClaimedStepsBar({ environmentId, threadId }: ThreadProps) {
  const gt = useGT();
  const { plans } = useSharedPlans();
  const claimed = claimedSteps(plans, environmentId, threadId);
  if (claimed.length === 0) return null;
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
