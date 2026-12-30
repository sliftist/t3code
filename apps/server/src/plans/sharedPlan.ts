import type {
  SharedPlan,
  SharedPlanChange,
  SharedPlanStep,
  SharedPlanThread,
} from "@t3tools/contracts";
import { mergePlanText, PlanTextError } from "@t3tools/shared/sharedPlanText";

/** A change that was refused; the message tells the agent or the user what to do instead. */
export class SharedPlanRefusal extends Error {
  override readonly name = "SharedPlanRefusal";
}

/** Who makes a change: the user in the web app may do anything, a thread only what its claims allow. */
export type SharedPlanActor =
  | { readonly kind: "user"; readonly thread?: SharedPlanThread | undefined }
  | { readonly kind: "thread"; readonly thread: SharedPlanThread };

const refuse = (message: string): never => {
  throw new SharedPlanRefusal(message);
};

const quoted = (name: string) => JSON.stringify(name);

export const sameThread = (
  left: Pick<SharedPlanThread, "environmentId" | "threadId"> | undefined,
  right: Pick<SharedPlanThread, "environmentId" | "threadId"> | undefined,
): boolean =>
  left !== undefined &&
  right !== undefined &&
  left.environmentId === right.environmentId &&
  left.threadId === right.threadId;

/** The plans the user attached this thread to: what "the plan" means there. */
export const attachedPlans = (
  plans: ReadonlyArray<SharedPlan>,
  thread: SharedPlanThread | undefined,
): SharedPlan[] => plans.filter((plan) => plan.threads.some((entry) => sameThread(entry, thread)));

export const withChildren = (steps: ReadonlyArray<SharedPlanStep>): SharedPlanStep[] =>
  steps.flatMap((step) => [step, ...withChildren(step.steps)]);

function find(plan: SharedPlan, name: string | undefined): SharedPlanStep {
  if (name === undefined) return refuse("This action needs `step`, the name of a step.");
  const all = withChildren(plan.steps);
  return (
    all.find((step) => step.name === name) ??
    refuse(
      `Plan ${quoted(plan.name)} has no step named ${quoted(name)}. Steps: ${all.map((step) => quoted(step.name)).join(", ") || "none"}.`,
    )
  );
}

function siblingsOf(plan: SharedPlan, step: SharedPlanStep): SharedPlanStep[] {
  if (plan.steps.includes(step)) return plan.steps;
  return withChildren(plan.steps).find((parent) => parent.steps.includes(step))!.steps;
}

const topOf = (plan: SharedPlan, step: SharedPlanStep): SharedPlanStep =>
  plan.steps.find((top) => top === step || withChildren(top.steps).includes(step))!;

function freshName(plan: SharedPlan, name: string | undefined): string {
  // A step is one line of the plan's text.
  const trimmed = name?.trim().replace(/\s+/g, " ") ?? "";
  if (trimmed === "") return refuse("A step needs a `name`.");
  if (withChildren(plan.steps).some((step) => step.name === trimmed)) {
    return refuse(`Plan ${quoted(plan.name)} already has a step named ${quoted(trimmed)}.`);
  }
  return trimmed;
}

/** Nobody but the user touches a step another thread has claimed. */
function assertFree(plan: SharedPlan, step: SharedPlanStep, actor: SharedPlanActor): void {
  const top = topOf(plan, step);
  if (actor.kind === "user" || top.claim === undefined || sameThread(top.claim, actor.thread)) {
    return;
  }
  refuse(
    `${quoted(top.name)} is claimed by the thread ${quoted(top.claim.title)}. Leave it and everything under it alone, and pick another step. Only that thread or the user can release it.`,
  );
}

/** Work on a step needs its top-level step claimed first. */
function assertHeld(plan: SharedPlan, step: SharedPlanStep, actor: SharedPlanActor): void {
  assertFree(plan, step, actor);
  const top = topOf(plan, step);
  if (actor.kind === "thread" && !sameThread(top.claim, actor.thread)) {
    refuse(`Claim ${quoted(top.name)} with t3_plan_claim before working on it.`);
  }
}

/**
 * Open work that begins under a finished step, or comes there, opens that step again. What was open
 * when the user finished the step does not: the user's word that it is done counts.
 */
function reopenParents(plan: SharedPlan, step: SharedPlanStep): void {
  for (const parent of withChildren(plan.steps)) {
    if (parent !== step && withChildren(parent.steps).includes(step)) delete parent.finished;
  }
}

/** What each step is directly under: another step, or the plan itself. */
const parentsOf = (plan: SharedPlan): Map<SharedPlanStep, SharedPlan | SharedPlanStep> =>
  new Map(
    [plan, ...withChildren(plan.steps)].flatMap((parent) =>
      parent.steps.map((step) => [step, parent] as const),
    ),
  );

/**
 * Steps were moved, added and removed at once, so what those do one by one is done here.
 * `before` is what the steps were under until then.
 */
function settle(plan: SharedPlan, before: ReturnType<typeof parentsOf>): void {
  for (const [step, parent] of parentsOf(plan)) {
    // Only top-level steps are claimed.
    if (parent !== plan) delete step.claim;
    if (step.finished === undefined && before.get(step) !== parent) reopenParents(plan, step);
  }
}

function place(
  plan: SharedPlan,
  step: SharedPlanStep,
  change: SharedPlanChange,
  actor: SharedPlanActor,
): void {
  const beside = change.before ?? change.after;
  if (beside !== undefined) {
    const sibling = find(plan, beside);
    const siblings = siblingsOf(plan, sibling);
    if (siblings !== plan.steps) assertFree(plan, sibling, actor);
    siblings.splice(siblings.indexOf(sibling) + (change.before === undefined ? 1 : 0), 0, step);
  } else if (change.under !== undefined) {
    const parent = find(plan, change.under);
    assertFree(plan, parent, actor);
    parent.steps.push(step);
  } else {
    plan.steps.push(step);
  }
}

/** Sets a text field, or removes it when the new text is empty. */
function setText<Key extends string>(
  target: { [K in Key]?: string },
  key: Key,
  value: string | undefined,
): void {
  if (value === undefined) return;
  if (value.trim() === "") delete target[key];
  else target[key] = value;
}

function attach(plan: SharedPlan, thread: SharedPlanThread): void {
  const known = plan.threads.find((entry) => sameThread(entry, thread));
  if (known === undefined) plan.threads.push({ ...thread });
  else known.title = thread.title;
}

const actingThread = (actor: SharedPlanActor): SharedPlanThread =>
  actor.thread ?? refuse("This action needs a thread.");

/** Progress belongs to steps, so it goes with the last of them. */
export function dropLooseProgress(plan: SharedPlan): void {
  const names = new Set(withChildren(plan.steps).map((step) => step.name));
  for (const bar of plan.progress) bar.steps = bar.steps.filter((name) => names.has(name));
  plan.progress = plan.progress.filter((bar) => bar.steps.length > 0);
}

/** Applies one change to `plan` in place, or throws `SharedPlanRefusal` and leaves it unusable. */
export function applySharedPlanChange(
  plan: SharedPlan,
  change: SharedPlanChange,
  actor: SharedPlanActor,
  now: string,
): void {
  if (actor.kind === "thread") {
    // Keep the titles the user sees current.
    for (const step of plan.steps) {
      if (step.claim !== undefined && sameThread(step.claim, actor.thread)) {
        step.claim.title = actor.thread.title;
      }
    }
  }
  switch (change.action) {
    case "create_plan":
    case "delete_plan":
      return refuse(`${change.action} does not change an existing plan.`);
    case "edit_plan": {
      if (change.name !== undefined) {
        plan.name = change.name.trim() || refuse("A plan needs a name.");
      }
      if (change.description !== undefined) plan.description = change.description;
      setText(plan, "notes", change.notes);
      return;
    }
    case "edit_text": {
      if (actor.kind === "thread") return refuse("Only the user edits a plan as text.");
      const before = parentsOf(plan);
      try {
        mergePlanText(plan, change.originalText ?? "", change.text ?? "", now);
      } catch (error) {
        return refuse(error instanceof PlanTextError ? error.message : String(error));
      }
      settle(plan, before);
      return;
    }
    case "remove_finished": {
      if (actor.kind === "thread") return refuse("Only the user cleans up finished steps.");
      // A finished step goes with everything under it, so it stays while any of that is open.
      for (const parent of [plan, ...withChildren(plan.steps)]) {
        parent.steps = parent.steps.filter((step) =>
          withChildren([step]).some((inner) => inner.finished === undefined),
        );
      }
      return;
    }
    case "add_step": {
      const step: SharedPlanStep = {
        name: freshName(plan, change.name),
        description: change.description ?? "",
        created: now,
        steps: [],
      };
      setText(step, "notes", change.notes);
      place(plan, step, change, actor);
      reopenParents(plan, step);
      return;
    }
    case "edit_step": {
      const step = find(plan, change.step);
      assertFree(plan, step, actor);
      if (change.name !== undefined && change.name.trim() !== step.name) {
        const previous = step.name;
        step.name = freshName(plan, change.name);
        for (const bar of plan.progress) {
          bar.steps = bar.steps.map((name) => (name === previous ? step.name : name));
        }
      }
      if (change.description !== undefined) step.description = change.description;
      setText(step, "notes", change.notes);
      setText(step, "result", change.result);
      setText(step, "commit", change.commit);
      return;
    }
    case "move_step": {
      const step = find(plan, change.step);
      assertFree(plan, step, actor);
      const target = change.before ?? change.after ?? change.under;
      if (target !== undefined && withChildren([step]).some((inner) => inner.name === target)) {
        return refuse(`${quoted(step.name)} cannot go beside or under itself.`);
      }
      const from = siblingsOf(plan, step);
      from.splice(from.indexOf(step), 1);
      place(plan, step, change, actor);
      if (step.finished === undefined && siblingsOf(plan, step) !== from) {
        reopenParents(plan, step);
      }
      // Only top-level steps are claimed.
      if (!plan.steps.includes(step)) delete step.claim;
      return;
    }
    case "remove_step": {
      const step = find(plan, change.step);
      assertFree(plan, step, actor);
      const from = siblingsOf(plan, step);
      from.splice(from.indexOf(step), 1);
      return;
    }
    case "start_step": {
      const step = find(plan, change.step);
      assertHeld(plan, step, actor);
      step.started = now;
      delete step.finished;
      reopenParents(plan, step);
      return;
    }
    case "finish_step": {
      const step = find(plan, change.step);
      assertHeld(plan, step, actor);
      // What the user marks as done is done, whatever is still open under it.
      if (actor.kind === "thread") {
        if ((change.result ?? step.result ?? "").trim() === "") {
          return refuse("finish_step needs `result`: what was done, and what was not possible.");
        }
        const open = withChildren(step.steps).filter((inner) => inner.finished === undefined);
        if (open.length > 0) {
          return refuse(
            `${quoted(step.name)} still has unfinished steps under it: ${open.map((inner) => quoted(inner.name)).join(", ")}. Finish or remove them first.`,
          );
        }
      }
      setText(step, "result", change.result);
      setText(step, "commit", change.commit);
      step.started ??= now;
      step.finished = now;
      if (step.claim !== undefined) {
        const { at: _at, ...thread } = step.claim;
        step.doneBy = thread;
        delete step.claim;
      }
      return;
    }
    case "reopen_step": {
      const step = find(plan, change.step);
      assertFree(plan, step, actor);
      delete step.finished;
      delete step.doneBy;
      reopenParents(plan, step);
      return;
    }
    case "set_progress": {
      const title = change.title?.trim() || refuse("set_progress needs `title`.");
      const existing = plan.progress.find((bar) => bar.title === title);
      const steps =
        change.steps ?? (change.step === undefined ? (existing?.steps ?? []) : [change.step]);
      if (steps.length === 0) {
        return refuse("set_progress needs `steps`: progress always belongs to a step.");
      }
      for (const name of [...(existing?.steps ?? []), ...steps]) {
        assertHeld(plan, find(plan, name), actor);
      }
      const bar = existing ?? { title, value: 0, steps: [], created: now, updated: now };
      if (existing === undefined) plan.progress.push(bar);
      if (change.value !== undefined) bar.value = change.value;
      if (change.add !== undefined) bar.value += change.add;
      if (change.max !== undefined) bar.max = change.max;
      bar.steps = [...steps];
      bar.updated = now;
      return;
    }
    case "remove_progress": {
      const at = plan.progress.findIndex((bar) => bar.title === change.title);
      const bar =
        plan.progress[at] ??
        refuse(`Plan ${quoted(plan.name)} has no progress titled ${quoted(change.title ?? "")}.`);
      for (const name of bar.steps) assertFree(plan, find(plan, name), actor);
      plan.progress.splice(at, 1);
      return;
    }
    case "attach":
      attach(plan, actingThread(actor));
      return;
    case "detach": {
      const thread = actingThread(actor);
      plan.threads = plan.threads.filter((entry) => !sameThread(entry, thread));
      for (const step of plan.steps) if (sameThread(step.claim, thread)) delete step.claim;
      return;
    }
    case "claim": {
      const step = find(plan, change.step);
      const top = topOf(plan, step);
      if (top !== step) {
        return refuse(
          `Only top-level steps can be claimed. ${quoted(step.name)} is under ${quoted(top.name)}: claim that one.`,
        );
      }
      const thread = actingThread(actor);
      if (step.claim !== undefined && !sameThread(step.claim, thread)) {
        return refuse(
          `${quoted(step.name)} is already claimed by the thread ${quoted(step.claim.title)}. Pick another step.`,
        );
      }
      if (step.finished !== undefined) {
        return refuse(`${quoted(step.name)} is done. Reopen it first if it needs more work.`);
      }
      step.claim = { ...thread, at: step.claim?.at ?? now };
      step.started ??= now;
      attach(plan, thread);
      return;
    }
    case "release": {
      const step = find(plan, change.step);
      if (step.claim === undefined) return refuse(`${quoted(step.name)} is not claimed.`);
      assertFree(plan, step, actor);
      delete step.claim;
      // Nothing under it was begun, so it goes back to not started.
      if (!withChildren(step.steps).some((inner) => inner.started !== undefined)) {
        delete step.started;
      }
      return;
    }
  }
}

const indented = (text: string, by: string) => text.split(/\r?\n/).join(`\n${by}`);

function stateOf(step: SharedPlanStep, reader: SharedPlanThread | undefined): string {
  if (step.finished !== undefined) return step.commit ? `[done ${step.commit}]` : "[done]";
  if (step.claim !== undefined) {
    return sameThread(step.claim, reader)
      ? "[claimed by you]"
      : `[claimed by thread ${quoted(step.claim.title)}]`;
  }
  return step.started === undefined ? "[ ]" : "[started]";
}

const progressLine = (bar: SharedPlan["progress"][number]) =>
  `progress ${bar.title}: ${bar.value}${bar.max === undefined ? "" : ` / ${bar.max}`}`;

function titles(
  steps: ReadonlyArray<SharedPlanStep>,
  reader: SharedPlanThread | undefined,
  indent: string,
): string[] {
  return steps.flatMap((step) => [
    `${indent}${stateOf(step, reader)} ${step.name}`,
    ...titles(step.steps, reader, `${indent}  `),
  ]);
}

/** One step in full, with the steps under it by title. */
export function describeStep(
  plan: SharedPlan,
  name: string,
  reader: SharedPlanThread | undefined,
): string {
  const step = find(plan, name);
  const top = topOf(plan, step);
  return [
    `${stateOf(step, reader)} ${step.name}`,
    ...(top === step ? [] : [`part of top-level step: ${stateOf(top, reader)} ${top.name}`]),
    ...(step.description ? [`description: ${indented(step.description, "  ")}`] : []),
    ...(step.notes ? [`notes: ${indented(step.notes, "  ")}`] : []),
    ...(step.result ? [`result: ${indented(step.result, "  ")}`] : []),
    ...plan.progress.filter((bar) => bar.steps.includes(step.name)).map(progressLine),
    ...(step.steps.length > 0 ? ["steps under it:", ...titles(step.steps, reader, "  ")] : []),
  ].join("\n");
}

/** Every step by title and state, then in full what the reader holds, or the next free step. */
export function describePlan(plan: SharedPlan, reader: SharedPlanThread | undefined): string {
  const held = plan.steps.filter((step) => sameThread(step.claim, reader));
  const next = plan.steps.find((step) => step.finished === undefined && step.claim === undefined);
  const shown = held.length > 0 ? held : next === undefined ? [] : [next];
  return [
    `Plan ${quoted(plan.name)} (id ${plan.id})`,
    ...(plan.description ? [plan.description] : []),
    ...(plan.notes ? [`notes: ${indented(plan.notes, "  ")}`] : []),
    "",
    "Steps (only the outermost ones can be claimed):",
    ...(plan.steps.length === 0 ? ["none yet"] : titles(plan.steps, reader, "")),
    ...(shown.length === 0
      ? []
      : ["", held.length > 0 ? "Claimed by you, in full:" : "Next free step, in full:"]),
    ...shown.map((step) => describeStep(plan, step.name, reader)),
  ].join("\n");
}

export function describePlanList(
  plans: ReadonlyArray<SharedPlan>,
  reader: SharedPlanThread | undefined,
): string {
  if (plans.length === 0) return "No shared plans yet.";
  const none = attachedPlans(plans, reader).length === 0;
  return [
    ...(none ? ["No plan is attached to this thread. All plans:"] : []),
    ...plans.map((plan) => {
      const done = plan.steps.filter((step) => step.finished !== undefined).length;
      const held = plan.steps.filter((step) => sameThread(step.claim, reader));
      const attached = plan.threads.some((thread) => sameThread(thread, reader));
      return [
        `${attached ? "[attached to this thread] " : ""}${quoted(plan.name)} (id ${plan.id}): ${done} of ${plan.steps.length} top-level steps done, changed ${plan.modified}`,
        ...(held.length > 0
          ? [`  claimed by you: ${held.map((step) => quoted(step.name)).join(", ")}`]
          : []),
      ].join("\n");
    }),
  ].join("\n");
}
