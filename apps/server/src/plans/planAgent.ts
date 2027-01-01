// oxlint-disable effecttsgo/node-builtin-import
/**
 * How agents on every machine use the shared plans: one MCP endpoint on the machine that keeps
 * them. Each machine has the same small file with that address and a key. T3 gives every agent it
 * starts the address and its thread, signed with the key, and each tool call carries that along.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import {
  McpServerName,
  type ResolvedMcpServer,
  type SharedPlan,
  SharedPlanAction,
  SharedPlanChange,
  SharedPlanChangeFields,
  type SharedPlanThread,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import {
  attachedPlans,
  describePlan,
  describePlanList,
  describeStep,
  sameThread,
  SharedPlanRefusal,
} from "./sharedPlan.ts";
import { changeSharedPlan, listSharedPlans, readSharedPlan } from "./sharedPlanStore.ts";

export const PLAN_AGENT_PATH = "/api/plans/agent";
export const PLAN_MCP_SERVER = "t3-plan";

type ThreadIds = Pick<SharedPlanThread, "environmentId" | "threadId">;

interface PlanHost {
  /** Where the machine that keeps the plans answers, such as `http://10.0.0.50:5733`. */
  readonly url: string;
  readonly key: string;
}

async function readPlanHost(): Promise<PlanHost | undefined> {
  const file =
    process.env.T3CODE_PLAN_HOST_FILE?.trim() ||
    NodePath.join(NodeOs.homedir(), ".t3", "plan-host.json");
  try {
    return JSON.parse(await NodeFs.readFile(file, "utf8")) as PlanHost;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

const sign = (key: string, { environmentId, threadId }: ThreadIds) =>
  NodeCrypto.createHmac("sha256", key).update(`${environmentId}\n${threadId}`).digest("hex");

/** The plan server for one thread's agent, or undefined on a machine that uses no shared plans. */
export async function planMcpServer(thread: ThreadIds): Promise<ResolvedMcpServer | undefined> {
  const host = await readPlanHost();
  if (host === undefined) return undefined;
  const header = (name: string, value: string) => ({ name, value, sensitive: false });
  return {
    name: McpServerName.make(PLAN_MCP_SERVER),
    transport: {
      type: "http",
      url: `${host.url}${PLAN_AGENT_PATH}`,
      headers: [
        header("X-T3-Environment", thread.environmentId),
        header("X-T3-Thread", thread.threadId),
        header("X-T3-Signature", sign(host.key, thread)),
      ],
    },
  };
}

export async function isSignedPlanThread(thread: ThreadIds, signature: string): Promise<boolean> {
  const host = await readPlanHost();
  if (host === undefined) return false;
  const expected = Buffer.from(sign(host.key, thread));
  const given = Buffer.from(signature);
  return expected.length === given.length && NodeCrypto.timingSafeEqual(expected, given);
}

/** Whether the address a request was sent to is this machine or on the local network. */
export function isLocalNetworkHost(host: string): boolean {
  const name = host.replace(/:\d+$/, "").toLowerCase();
  return (
    name === "localhost" ||
    name === "[::1]" ||
    /^(127|10)\.\d+\.\d+\.\d+$/.test(name) ||
    /^192\.168\.\d+\.\d+$/.test(name) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(name)
  );
}

const Plan = Schema.optionalKey(
  Schema.String.annotate({
    description: "Omit for the plan attached to this thread. Another plan: its id or name.",
  }),
);
const ReadInput = Schema.Struct({ plan: Plan, step: Schema.optionalKey(Schema.String) });
const ClaimInput = Schema.Struct({
  plan: Plan,
  step: Schema.String.annotate({ description: "Name of a top-level step." }),
  release: Schema.optionalKey(Schema.Boolean),
});
const UpdateInput = Schema.Struct({
  action: SharedPlanAction,
  plan: Plan,
  ...SharedPlanChangeFields,
});

const tools = [
  {
    name: "t3_plan_read",
    description:
      'Read the plan the user attached to this thread in T3 Code: what they mean by "the plan", "the T3 plan" or a step of it. Call it without arguments: every step by title with done, claimed by which thread, or free, and the next one in full. With `step`: that step in full. With none attached it lists all plans. Read it before you claim or change anything. Work on the plan only as the user instructs. The plan is optional: what the user asks for without a step is done without one, with no objection and no step added for it. When the user gives you a step, claim it (t3_plan_claim), and when you finish it, commit and push the changes, then mark it finished (t3_plan_update).',
    inputSchema: Tool.getJsonSchemaFromSchema(ReadInput),
    annotations: { readOnlyHint: true, destructiveHint: false },
    // Attaching a plan tells the agent nothing, so it has to know from the start that it can look.
    _meta: { "anthropic/alwaysLoad": true },
  },
  {
    name: "t3_plan_claim",
    description:
      "Claim a top-level step of the plan for this thread when the user has you work on that step, so no other thread takes it. Work without a step needs no claim. The claim covers every step under it and ends when the step is finished. Refused when another thread holds it: pick another step. `release: true` gives up your claim.",
    inputSchema: Tool.getJsonSchemaFromSchema(ClaimInput),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "t3_plan_update",
    description:
      "Change the plan. `start_step`, `finish_step` and `set_progress` on a step need its top-level step claimed by this thread; steps claimed by another thread cannot be changed. Keep it current while you work: start each step as you begin it, put findings in `notes`, and once it is done commit and push the changes and finish it with its `result` and `commit`. You can finish a step only once every step under it is finished. `create_plan` takes `name` and `description`. `attach` and `detach` tie this thread to the plan.",
    inputSchema: Tool.getJsonSchemaFromSchema(UpdateInput),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

/** The thread as the plans know it; its title is what the web app attached it with. */
function named(plans: ReadonlyArray<SharedPlan>, ids: ThreadIds): SharedPlanThread {
  const known = plans
    .flatMap((plan) => [...plan.threads, ...plan.steps.flatMap((step) => step.claim ?? [])])
    .find((entry) => sameThread(entry, ids));
  return { ...ids, title: known?.title ?? `Thread ${ids.threadId.slice(0, 8)}` };
}

async function callTool(name: unknown, input: unknown, ids: ThreadIds): Promise<string> {
  const plans = await listSharedPlans();
  const thread = named(plans, ids);
  const change = async (value: unknown) => {
    const plan = await changeSharedPlan(Schema.decodeUnknownSync(SharedPlanChange)(value), {
      kind: "thread",
      thread,
    });
    return plan === undefined ? "Deleted." : describePlan(plan, thread);
  };
  switch (name) {
    case "t3_plan_read": {
      const { plan: wanted, step } = Schema.decodeUnknownSync(ReadInput)(input);
      if (wanted === undefined && step === undefined && attachedPlans(plans, thread).length !== 1) {
        return describePlanList(plans, thread);
      }
      const plan = await readSharedPlan(wanted, thread);
      return step === undefined ? describePlan(plan, thread) : describeStep(plan, step, thread);
    }
    case "t3_plan_claim": {
      const { release, ...rest } = Schema.decodeUnknownSync(ClaimInput)(input);
      return change({ ...rest, action: release === true ? "release" : "claim" });
    }
    case "t3_plan_update":
      return change(Schema.decodeUnknownSync(UpdateInput)(input));
    default:
      throw new SharedPlanRefusal(`There is no tool ${String(name)}.`);
  }
}

const Request = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});

/** Answers one MCP message from the thread's agent; undefined when it asks for no answer. */
export async function answerPlanAgent(message: unknown, thread: ThreadIds): Promise<unknown> {
  const { id, method, params } = Schema.decodeUnknownSync(Request)(message);
  if (id === undefined) return undefined;
  const result = (value: unknown) => ({ jsonrpc: "2.0", id, result: value });
  switch (method) {
    case "initialize":
      return result({
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "T3 Code plans", version: "1" },
      });
    case "ping":
      return result({});
    case "tools/list":
      return result({ tools });
    case "tools/call": {
      try {
        const text = await callTool(params?.name, params?.arguments ?? {}, thread);
        return result({ content: [{ type: "text", text }] });
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        return result({ content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `No method ${method}.` } };
  }
}
