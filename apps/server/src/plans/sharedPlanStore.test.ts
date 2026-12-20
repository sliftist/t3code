// oxlint-disable effecttsgo/node-builtin-import
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import { EnvironmentId, type SharedPlanThread, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { describePlan } from "./sharedPlan.ts";
import {
  changeSharedPlan,
  listSharedPlans,
  readPlansHome,
  readSharedPlan,
  rememberPlansHome,
  sharedPlansRevision,
} from "./sharedPlanStore.ts";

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

  it("uses another machine's plans only while it has none itself", async () => {
    await rememberPlansHome(EnvironmentId.make("there"));
    expect(await readPlansHome()).toBeUndefined();
    await changeSharedPlan({ action: "delete_plan", plan }, user);
    expect(await listSharedPlans()).toEqual([]);
    await rememberPlansHome(EnvironmentId.make("there"));
    expect(await readPlansHome()).toBe("there");
  });
});
