import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  SharedPlanAction,
  SharedPlanChangeFields,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  success: Schema.Struct({
    text: Schema.String,
    /** For the environment asking on a thread's behalf: what t3_plan_read found here. */
    attached: Schema.optionalKey(Schema.Boolean),
    plans: Schema.optionalKey(Schema.Number),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PeerForwarding.PeerForwarding,
  ],
};

const Plan = Schema.optionalKey(
  Schema.String.annotate({
    description: "Omit for the plan attached to this thread. Another plan: its id or name.",
  }),
);

const PlanReadTool = Tool.make("t3_plan_read", {
  ...shared,
  description:
    'Read the plan the user attached to this thread in T3 Code: what they mean by "the plan", "the T3 plan" or a step of it. Call it without arguments: every step by title with done, claimed by which thread, or free, and the next one in full. With `step`: that step in full. With none attached it lists all plans. It finds the plan on whichever machine keeps it. Read it before you claim or change anything. Work on the plan only as the user instructs. Always claim the step you are working on (t3_plan_claim). When you finish a step, always commit and push the changes, then mark it finished (t3_plan_update).',
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    plan: Plan,
    step: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  // Attaching a plan tells the agent nothing, so it has to know from the start that it can look.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const PlanClaimTool = Tool.make("t3_plan_claim", {
  ...shared,
  description:
    "Claim a top-level step of the plan for this thread before you work on it, so no other thread takes it. The claim covers every step under it and ends when the step is finished. Refused when another thread holds it: pick another step. `release: true` gives up your claim.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    plan: Plan,
    step: Schema.String.annotate({ description: "Name of a top-level step." }),
    release: Schema.optionalKey(Schema.Boolean),
  }),
}).annotate(Tool.Destructive, false);

const PlanUpdateTool = Tool.make("t3_plan_update", {
  ...shared,
  description:
    "Change the plan. `start_step`, `finish_step` and `set_progress` on a step need its top-level step claimed by this thread; steps claimed by another thread cannot be changed. Keep it current while you work: start each step as you begin it, put findings in `notes`, and once it is done commit and push the changes and finish it with its `result` and `commit`. A step is finished only once every step under it is. `create_plan` takes `name` and `description`. `attach` and `detach` tie this thread to the plan.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: SharedPlanAction,
    plan: Plan,
    ...SharedPlanChangeFields,
  }),
}).annotate(Tool.Destructive, true);

export const PlansToolkit = Toolkit.make(PlanReadTool, PlanClaimTool, PlanUpdateTool);
