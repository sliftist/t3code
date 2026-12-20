import type { SharedPlan, SharedPlanStep } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  mergePlanText,
  planTextWithInsert,
  planTextWithStep,
  planToText,
  stepToText,
} from "./sharedPlanText.ts";

const step = (name: string, ...steps: SharedPlanStep[]): SharedPlanStep => ({
  name,
  description: "",
  created: "then",
  steps,
});

const makePlan = (): SharedPlan => ({
  id: "p",
  name: "P",
  description: "about\n\nit",
  created: "then",
  modified: "then",
  threads: [],
  progress: [{ title: "bar", value: 1, steps: ["A1", "B"], created: "then", updated: "then" }],
  steps: [
    { ...step("A", step("A1"), step("A2")), started: "then", notes: "one\ntwo" },
    { ...step("B"), description: "b", result: "r", finished: "then" },
  ],
});

const TEXT = `desc: about
desc:
desc: it

A
    notes: one
    notes: two
    A1
    A2
B
    desc: b
    result: r
`;

const outline = (steps: readonly SharedPlanStep[]): string =>
  steps
    .map((entry) =>
      entry.steps.length > 0 ? `${entry.name}(${outline(entry.steps)})` : entry.name,
    )
    .join(" ");

/** The plan after `edit` was made to its text, while `meanwhile` happened to the plan itself. */
const edited = (edit: (text: string) => string, meanwhile?: (plan: SharedPlan) => void) => {
  const plan = makePlan();
  const before = planToText(plan);
  meanwhile?.(plan);
  mergePlanText(plan, before, edit(before), "now");
  return plan;
};

describe("shared plan text", () => {
  it("writes a plan as text, and changes nothing when the text did not change", () => {
    expect(planToText(makePlan())).toBe(TEXT);
    expect(edited((text) => text)).toEqual(makePlan());
  });

  it("takes steps from indentation, with tabs or spaces", () => {
    const plan = edited((text) => `${text}C\n\tC1\n\t\tdesc: deep\n  C2\n      C3\nD\n`);
    expect(outline(plan.steps)).toBe("A(A1 A2) B C(C1 C2(C3)) D");
    expect(plan.steps[2]?.steps[0]).toEqual({ ...step("C1"), description: "deep", created: "now" });
  });

  it("keeps a renamed step's state and its progress", () => {
    const plan = edited((text) => text.replace("B\n", "B renamed\n").replace("A1", "A one"));
    expect(plan.steps[1]).toMatchObject({ name: "B renamed", finished: "then", result: "r" });
    expect(plan.progress[0]?.steps).toEqual(["A one", "B renamed"]);
  });

  it("moves and removes steps", () => {
    const plan = edited((text) => text.replace("    A1\n", "").replace("B\n", "B\n    A1\n"));
    expect(outline(plan.steps)).toBe("A(A2) B(A1)");
    const without = edited((text) => text.replace("    A1\n", ""));
    expect(outline(without.steps)).toBe("A(A2) B");
    expect(without.progress[0]?.steps).toEqual(["B"]);
    // The step over it goes, the step itself stays.
    expect(outline(edited((text) => text.replace(/^A\n/m, "").replace("    A1", "A1")).steps)).toBe(
      "A1(A2) B",
    );
  });

  it("keeps what others changed while the text was edited", () => {
    const plan = edited(
      (text) => text.replace("desc: b", "desc: better").replace("    A2\n", "    A3\n    A2\n"),
      (current) => {
        current.steps[1]!.notes = "found";
        current.steps[0]!.steps.push(step("A4"));
        current.steps.push(step("C"));
      },
    );
    expect(plan.steps[1]).toMatchObject({ description: "better", notes: "found", result: "r" });
    expect(outline(plan.steps)).toBe("A(A1 A3 A2 A4) B C");
  });

  it("refuses two steps with one name, and a step that is gone", () => {
    expect(() => edited((text) => `${text}A1\n`)).toThrow("two steps named");
    expect(() =>
      edited(
        (text) => text.replace("B\n", "B2\n"),
        (current) => current.steps.pop(),
      ),
    ).toThrow("while you were editing");
  });

  it("edits one step and inserts steps inside the plan's text", () => {
    const plan = makePlan();
    expect(stepToText(plan.steps[0]!.steps[0]!)).toBe("A1\n");
    const merged = (text: string) => {
      const target = makePlan();
      mergePlanText(target, TEXT, text, "now");
      return outline(target.steps);
    };
    expect(merged(planTextWithStep(plan, "A1", "A1\n    X\n        Y\nZ\n"))).toBe(
      "A(A1(X(Y)) Z A2) B",
    );
    expect(merged(planTextWithStep(plan, "A", ""))).toBe("B");
    expect(merged(planTextWithInsert(plan, { before: "A2" }, "X\n    Y\n"))).toBe(
      "A(A1 X(Y) A2) B",
    );
    expect(merged(planTextWithInsert(plan, { under: "A1" }, "X\n"))).toBe("A(A1(X) A2) B");
    expect(merged(planTextWithInsert(plan, {}, "X\n"))).toBe("A(A1 A2) B X");
  });
});
