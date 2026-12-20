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
  success: Schema.Struct({ text: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PeerForwarding.PeerForwarding,
  ],
};

const Plan = Schema.String.annotate({ description: "The plan's id or name." });

const PlanReadTool = Tool.make("t3_plan_read", {
  ...shared,
  description:
    "Read the plans shared between threads and machines. No `plan`: lists them, with those attached to this thread marked. With `plan`: its overview, every step by title with done, claimed by which thread, or free. With `step` too: that step in full. Read the overview before you claim or change anything.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    plan: Schema.optionalKey(Plan),
    step: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PlanClaimTool = Tool.make("t3_plan_claim", {
  ...shared,
  description:
    "Claim a top-level step of a shared plan for this thread before you work on it, so no other thread takes it. The claim covers every step under it and ends when the step is finished. Refused when another thread holds it: pick another step. `release: true` gives up your claim.",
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
    "Change a shared plan. `start_step`, `finish_step` and `set_progress` on a step need its top-level step claimed by this thread; steps claimed by another thread cannot be changed. Keep it current while you work: start each step as you begin it, put findings in `notes`, finish it with its `result` as soon as it is done. A step is finished only once every step under it is. `create_plan` takes `name` and `description`. `attach` and `detach` tie this thread to the plan.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: SharedPlanAction,
    plan: Schema.optionalKey(Plan),
    ...SharedPlanChangeFields,
  }),
}).annotate(Tool.Destructive, true);

export const PlansToolkit = Toolkit.make(PlanReadTool, PlanClaimTool, PlanUpdateTool);
