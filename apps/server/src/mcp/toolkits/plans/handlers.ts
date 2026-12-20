import {
  type EnvironmentId,
  OrchestratorMcpFailure,
  type SharedPlanChange,
  type SharedPlanThread,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Tool from "effect/ai/Tool";

import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import {
  attachedPlans,
  describePlan,
  describePlanList,
  describeStep,
  SharedPlanRefusal,
} from "../../../plans/sharedPlan.ts";
import {
  changeSharedPlan,
  listSharedPlans,
  readPlansHome,
  readSharedPlan,
  rememberPlansHome,
} from "../../../plans/sharedPlanStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller } from "../../threadAccess.ts";
import { PlansToolkit } from "./tools.ts";

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      new OrchestratorMcpFailure(
        error instanceof SharedPlanRefusal
          ? { code: "invalid_request", message: error.message }
          : { code: "orchestration_error", message: `The shared plans failed: ${String(error)}` },
      ),
  });

/** The calling thread, here or on the linked environment this call came from. */
const callingThread = Effect.gen(function* () {
  const { scope, caller } = yield* readCaller();
  if (caller !== undefined) {
    return {
      environmentId: scope.environmentId,
      threadId: caller.id,
      title: caller.title,
    } satisfies SharedPlanThread;
  }
  return scope.client?.senderThread satisfies SharedPlanThread | undefined;
});

/**
 * The linked environment that keeps the plan a call means, or undefined when it is kept here: the
 * one this environment already uses, else the one where the calling thread is attached to a plan,
 * else, while there are no plans here, the first one that has any.
 */
const findHome = (wanted: string | undefined) =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    // A linked environment asked for one of its threads, so the plan is meant to be here.
    if (scope.thread === undefined) return undefined;
    const known = yield* attempt(readPlansHome);
    if (known !== undefined) return known;
    const here = yield* attempt(listSharedPlans);
    const keptHere =
      wanted === undefined
        ? attachedPlans(here, yield* callingThread).length > 0
        : yield* attempt(() =>
            readSharedPlan(wanted).then(
              () => true,
              () => false,
            ),
          );
    if (keptHere || scope.linkedEnvironments === false) return undefined;
    const forwarding = yield* PeerForwarding.PeerForwarding;
    const links = yield* forwarding.links(scope).pipe(
      Effect.map((listed) => listed.links.filter((link) => link.status === "reachable")),
      Effect.orElseSucceed(() => []),
    );
    let withPlans: EnvironmentId | undefined;
    for (const { environmentId } of links) {
      // One that answers with an error keeps no plans this can use, such as an older version.
      const answer = yield* forwarding
        .call(scope, t3_plan_read, environmentId, {})
        .pipe(Effect.orElseSucceed(() => undefined));
      if (answer?.attached === true) return environmentId;
      if ((answer?.plans ?? 0) > 0) withPlans ??= environmentId;
    }
    return here.length === 0 ? withPlans : undefined;
  });

/** Runs the call where the plans are kept: here, or in the linked environment this one uses. */
const atHome = <T extends Tool.Any, E, R>(
  tool: T,
  params: Tool.Parameters<T> & { readonly plan?: string },
  here: Effect.Effect<Tool.Success<T>, E, R>,
) =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const home = yield* findHome(params.plan);
    const target = PeerForwarding.remoteTarget(scope, home);
    if (target === undefined) return yield* here;
    if (scope.linkedEnvironments === false) return yield* PeerForwarding.linkedEnvironmentsOff;
    const forwarding = yield* PeerForwarding.PeerForwarding;
    return yield* forwarding.call(scope, tool, target, params);
  });

const remember = <A>(_params: unknown, environmentId: EnvironmentId, result: A) =>
  attempt(() => rememberPlansHome(environmentId)).pipe(Effect.as(result));

const change = (input: SharedPlanChange) =>
  Effect.gen(function* () {
    const thread = yield* callingThread;
    if (thread === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_credential_required",
        message: "Plans are changed by a T3 thread, so that others see who works on what.",
      });
    }
    const plan = yield* attempt(() => changeSharedPlan(input, { kind: "thread", thread }));
    return { text: plan === undefined ? "Deleted." : describePlan(plan, thread) };
  });

const { t3_plan_read, t3_plan_claim, t3_plan_update } = PlansToolkit.tools;

export const layer = McpToolAccess.toLayer(PlansToolkit, {
  t3_plan_read: McpToolAccess.afterForwarding(
    McpToolAccess.reads((input) =>
      atHome(
        t3_plan_read,
        input,
        Effect.gen(function* () {
          const reader = yield* callingThread;
          const { plan: wanted, step } = input;
          const plans = yield* attempt(listSharedPlans);
          const attached = attachedPlans(plans, reader);
          const found = { attached: attached.length > 0, plans: plans.length };
          if (wanted === undefined && step === undefined && attached.length !== 1) {
            return { ...found, text: describePlanList(plans, reader) };
          }
          const plan = yield* attempt(() => readSharedPlan(wanted, reader));
          return {
            ...found,
            text:
              step === undefined
                ? describePlan(plan, reader)
                : yield* attempt(async () => describeStep(plan, step, reader)),
          };
        }),
      ),
    ),
    remember,
  ),
  t3_plan_claim: McpToolAccess.afterForwarding(
    McpToolAccess.writes(
      (input) =>
        atHome(
          t3_plan_claim,
          input,
          change({
            action: input.release === true ? "release" : "claim",
            ...(input.plan === undefined ? {} : { plan: input.plan }),
            step: input.step,
          }),
        ),
      { linkedCallers: "allowed" },
    ),
    remember,
  ),
  t3_plan_update: McpToolAccess.afterForwarding(
    McpToolAccess.writes((input) => atHome(t3_plan_update, input, change(input)), {
      linkedCallers: "allowed",
    }),
    remember,
  ),
});
