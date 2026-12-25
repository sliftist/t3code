import type { SharedPlan, SharedPlanStep } from "@t3tools/contracts";
import { mergePlanText, planTextWithInsert, planToText } from "@t3tools/shared/sharedPlanText";
import { expect, it } from "vite-plus/test";

import { placedAbove, stepSection, type StepPlacements } from "./stepSections";

const at = (minute: number) => `2026-01-01T00:0${minute}:00.000Z`;
const step = (name: string, minute: number, state: Partial<SharedPlanStep> = {}) => ({
  name,
  description: "",
  created: at(minute),
  steps: [],
  ...state,
});
const makePlan = (): SharedPlan => ({
  id: "p",
  name: "P",
  description: "",
  created: at(0),
  modified: at(0),
  steps: [
    step("open 1", 1),
    step("done", 2, { started: at(3), finished: at(4) }),
    step("busy", 1, { started: at(3) }),
    step("open 2", 2),
  ],
  progress: [],
  threads: [],
});

const shown = (plan: SharedPlan, placements: StepPlacements) =>
  [0, 1, 2].flatMap((section) =>
    plan.steps
      .filter((entry) => stepSection(entry, plan.steps, placements) === section)
      .map((entry) => entry.name),
  );

const insert = (plan: SharedPlan, before: string, name: string, minute: number) =>
  mergePlanText(plan, planToText(plan), planTextWithInsert(plan, { before }, name), at(minute));

it("shows an added step right above the one it was added above", () => {
  for (const name of ["open 1", "done", "busy", "open 2"]) {
    const plan = makePlan();
    insert(plan, name, "new", 5);
    const order = shown(plan, placedAbove(makePlan(), [plan], name, {}));
    expect(order[order.indexOf(name) - 1]).toBe("new");
  }
});

it("puts an added step among those not started once the one below it moves on", () => {
  const plan = makePlan();
  insert(plan, "busy", "new", 5);
  const placements = placedAbove(makePlan(), [plan], "busy", {});
  expect(shown(plan, placements)).toEqual(["new", "busy", "open 1", "open 2", "done"]);
  plan.steps.find((entry) => entry.name === "busy")!.finished = at(6);
  expect(shown(plan, placements)).toEqual(["open 1", "new", "open 2", "done", "busy"]);
});
