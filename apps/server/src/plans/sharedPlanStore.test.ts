// oxlint-disable effecttsgo/node-builtin-import
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import { EnvironmentId, type SharedPlanThread, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { answerPlanAgent, isSignedPlanThread, planMcpServer } from "./planAgent.ts";
import { describePlan } from "./sharedPlan.ts";
import { changeSharedPlan, readSharedPlan, sharedPlansRevision } from "./sharedPlanStore.ts";

const thread = (environmentId: string, title: string): SharedPlanThread => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId: ThreadId.make("same-id"),
  title,
});
const first = { kind: "thread", thread: thread("here", "First") } as const;
// The same thread id on another machine is another thread.
const second = { kind: "thread", thread: thread("there", "Second") } as const;
const user = { kind: "user" } as const;
const plan = "my-plan";

let folder: string;
beforeEach(async () => {
  folder = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "t3-plans-"));
  process.env.T3CODE_PLANS_DIR = folder;
  await changeSharedPlan({ action: "create_plan", name: "My plan", description: "d" }, first);
  await changeSharedPlan({ action: "add_step", plan, name: "A" }, first);
  await changeSharedPlan({ action: "add_step", plan, name: "A1", under: "A" }, first);
  await changeSharedPlan({ action: "add_step", plan, name: "B" }, first);
});
afterEach(async () => {
  delete process.env.T3CODE_PLANS_DIR;
  await NodeFs.rm(folder, { recursive: true });
});

describe("shared plans", () => {
  it("gives a claimed step to one of two threads asking at once", async () => {
    const answers = await Promise.allSettled(
      [first, second].map((actor) => changeSharedPlan({ action: "claim", plan, step: "A" }, actor)),
    );
    expect(answers.map((answer) => answer.status)).toEqual(["fulfilled", "rejected"]);
    const read = await readSharedPlan("My Plan");
    expect(read.steps[0]?.claim?.title).toBe("First");
    expect(describePlan(read, second.thread)).toContain('[claimed by thread "First"] A');
    expect(describePlan(read, first.thread)).toContain("[claimed by you] A");
  });

  it("keeps other threads off a claimed step and everything under it", async () => {
    await changeSharedPlan({ action: "claim", plan, step: "A" }, first);
    for (const change of [
      { action: "start_step", step: "A1" },
      { action: "edit_step", step: "A1", notes: "n" },
      { action: "remove_step", step: "A" },
      { action: "add_step", name: "A2", under: "A" },
      { action: "release", step: "A" },
    ] as const) {
      await expect(changeSharedPlan({ ...change, plan }, second)).rejects.toThrow(
        "is claimed by the thread",
      );
    }
    await changeSharedPlan({ action: "release", plan, step: "A" }, user);
    await changeSharedPlan({ action: "claim", plan, step: "A" }, second);
  });

  it("claims only top-level steps, and needs the claim for work", async () => {
    await expect(changeSharedPlan({ action: "claim", plan, step: "A1" }, first)).rejects.toThrow(
      "Only top-level steps",
    );
    await expect(
      changeSharedPlan({ action: "finish_step", plan, step: "B", result: "r" }, first),
    ).rejects.toThrow("t3_plan_claim");
  });

  it("finishes a step only after those under it, which ends the claim", async () => {
    await changeSharedPlan({ action: "claim", plan, step: "A" }, first);
    const finish = (step: string) =>
      changeSharedPlan({ action: "finish_step", plan, step, result: "r" }, first);
    await expect(finish("A")).rejects.toThrow("unfinished steps under it");
    await finish("A1");
    const finished = (await finish("A"))?.steps[0];
    expect(finished?.claim).toBeUndefined();
    expect(finished?.doneBy?.title).toBe("First");
    await changeSharedPlan({ action: "add_step", plan, name: "A2", under: "A" }, first);
    expect((await readSharedPlan(plan)).steps[0]?.finished).toBeUndefined();
  });

  it("lets the user edit the plan as text without touching claims", async () => {
    await changeSharedPlan({ action: "claim", plan, step: "A" }, first);
    await changeSharedPlan({ action: "claim", plan, step: "B" }, second);
    const originalText = "desc: d\n\nA\n    A1\nB\n";
    const edit = { action: "edit_text", plan, originalText } as const;
    const renamed = await changeSharedPlan({ ...edit, text: "desc: d\n\nA2\n    A1\n    B" }, user);
    expect(renamed?.steps).toMatchObject([
      { name: "A2", claim: { title: "First" }, steps: [{ name: "A1" }, { name: "B" }] },
    ]);
    expect(renamed?.steps[0]?.steps[1]?.claim).toBeUndefined();
    await expect(changeSharedPlan({ ...edit, text: "" }, first)).rejects.toThrow("Only the user");
  });

  it("cleans up finished steps at every level, with their progress", async () => {
    await changeSharedPlan({ action: "add_step", plan, name: "A2", under: "A" }, user);
    await changeSharedPlan({ action: "set_progress", plan, title: "p", steps: ["A1"] }, user);
    await changeSharedPlan({ action: "set_progress", plan, title: "q", step: "A2" }, user);
    await expect(
      changeSharedPlan({ action: "set_progress", plan, title: "loose" }, user),
    ).rejects.toThrow("belongs to a step");
    for (const step of ["A1", "B"]) {
      await changeSharedPlan({ action: "finish_step", plan, step, result: "r" }, user);
    }
    const cleaned = await changeSharedPlan({ action: "remove_finished", plan }, user);
    expect(cleaned?.steps).toMatchObject([{ name: "A", steps: [{ name: "A2" }] }]);
    expect(cleaned?.steps).toHaveLength(1);
    expect(cleaned?.progress.map((bar) => bar.title)).toEqual(["q"]);
    const removed = await changeSharedPlan({ action: "remove_step", plan, step: "A" }, user);
    expect(removed?.progress).toEqual([]);
  });

  it("changes nothing when it refuses, and its revision only with a change", async () => {
    const before = await sharedPlansRevision();
    await expect(
      changeSharedPlan({ action: "move_step", plan, step: "A", under: "A1" }, first),
    ).rejects.toThrow("itself");
    expect(await sharedPlansRevision()).toBe(before);
    await changeSharedPlan({ action: "move_step", plan, step: "B", before: "A" }, first);
    expect((await readSharedPlan(plan)).steps.map((step) => step.name)).toEqual(["B", "A"]);
    expect(await sharedPlansRevision()).not.toBe(before);
  });

  it("means the plan attached to the thread when none is named", async () => {
    expect((await readSharedPlan(undefined, first.thread)).id).toBe(plan);
    await expect(readSharedPlan(undefined, second.thread)).rejects.toThrow("No plan is attached");
    await changeSharedPlan({ action: "attach", plan }, second);
    const claimed = await changeSharedPlan({ action: "claim", step: "B" }, second);
    expect(claimed?.steps[1]?.claim?.title).toBe("Second");
    await changeSharedPlan({ action: "create_plan", name: "Other" }, second);
    await expect(readSharedPlan(undefined, second.thread)).rejects.toThrow("Several plans");
  });

  it("serves agents on any machine by their signed thread alone", async () => {
    const file = NodePath.join(folder, ".host");
    process.env.T3CODE_PLAN_HOST_FILE = file;
    await NodeFs.writeFile(file, JSON.stringify({ url: "http://10.0.0.1:5733", key: "k" }));
    const server = await planMcpServer(second.thread);
    const { headers } = server!.transport as Extract<typeof server, object>["transport"] & {
      type: "http";
    };
    const signature = headers.find((entry) => entry.name === "X-T3-Signature")!.value;
    expect(await isSignedPlanThread(second.thread, signature)).toBe(true);
    expect(await isSignedPlanThread(first.thread, signature)).toBe(false);
    delete process.env.T3CODE_PLAN_HOST_FILE;

    const call = (name: string, args: object) =>
      answerPlanAgent(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        second.thread,
      );
    await call("t3_plan_claim", { plan, step: "B" });
    await call("t3_plan_update", { action: "add_step", name: "B1", under: "B" });
    expect((await readSharedPlan(plan)).steps[1]).toMatchObject({
      claim: { environmentId: "there" },
      steps: [{ name: "B1" }],
    });
    expect(await call("t3_plan_claim", { plan, step: "B1" })).toMatchObject({
      result: { isError: true },
    });
  });
});
