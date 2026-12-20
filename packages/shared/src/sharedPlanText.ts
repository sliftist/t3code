import type { SharedPlan, SharedPlanStep } from "@t3tools/contracts";

/**
 * A plan as text to edit: a step a line, the steps under it indented, and its description, notes
 * and result on `desc:`, `notes:` and `result:` lines under it. An edit is merged by what it
 * changed, so whatever threads changed in the plan meanwhile stays.
 */
export const PLAN_TEXT_INDENT = "    ";
const TAB_WIDTH = 4;
const FIELDS = [
  ["desc:", "description"],
  ["notes:", "notes"],
  ["result:", "result"],
] as const;

/** Text that cannot become a plan; the message says why. */
export class PlanTextError extends Error {
  override readonly name = "PlanTextError";
}

interface TextFields {
  description?: string;
  notes?: string;
  result?: string;
}

interface TextStep extends TextFields {
  readonly name: string;
  readonly line: number;
  readonly steps: TextStep[];
}

interface TextPlan extends TextFields {
  readonly steps: TextStep[];
  /** Every step, in the order of the text. */
  readonly all: TextStep[];
}

const splitLines = (text: string) => text.split(/\r?\n/);

const asText = (lines: readonly string[]) => lines.map((line) => `${line}\n`).join("");

const fieldLines = (fields: Readonly<TextFields>, pad: string): string[] =>
  FIELDS.flatMap(([prefix, field]) => {
    const text = fields[field];
    if (!text) return [];
    return splitLines(text).map((line) => `${pad}${prefix}${line === "" ? "" : ` ${line}`}`);
  });

const stepLines = (step: SharedPlanStep, depth: number): string[] => {
  const pad = PLAN_TEXT_INDENT.repeat(depth);
  return [
    `${pad}${step.name}`,
    ...fieldLines(step, pad + PLAN_TEXT_INDENT),
    ...step.steps.flatMap((child) => stepLines(child, depth + 1)),
  ];
};

const planLines = (plan: SharedPlan): string[] => {
  const head = fieldLines({ description: plan.description, notes: plan.notes ?? "" }, "");
  return [
    ...head,
    ...(head.length > 0 ? [""] : []),
    ...plan.steps.flatMap((step) => stepLines(step, 0)),
  ];
};

export const planToText = (plan: SharedPlan): string => asText(planLines(plan));

export const stepToText = (step: SharedPlanStep): string => asText(stepLines(step, 0));

/** The lines of a step and everything under it in the text of its plan. */
function rangeOf(plan: SharedPlan, name: string) {
  const start = parsePlanText(planToText(plan)).all.find((step) => step.name === name)?.line;
  const within = (
    steps: readonly SharedPlanStep[],
    depth: number,
  ): { readonly step: SharedPlanStep; readonly depth: number } | undefined => {
    for (const step of steps) {
      const found = step.name === name ? { step, depth } : within(step.steps, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const found = within(plan.steps, 0);
  if (start === undefined || found === undefined) {
    throw new PlanTextError(`The plan has no step named ${JSON.stringify(name)}.`);
  }
  return { start, end: start + stepLines(found.step, 0).length, depth: found.depth };
}

const indentLines = (text: string, depth: number): string[] =>
  splitLines(text.replace(/\n+$/, "")).map((line) =>
    line.trim() === "" ? line : `${PLAN_TEXT_INDENT.repeat(depth)}${line}`,
  );

/** The plan's text with one step, and what is under it, replaced by its edited text. */
export function planTextWithStep(plan: SharedPlan, name: string, text: string): string {
  const { start, end, depth } = rangeOf(plan, name);
  return asText(planLines(plan).toSpliced(start, end - start, ...indentLines(text, depth)));
}

/** The plan's text with new steps before a step, as the last ones under a step, or at the end. */
export function planTextWithInsert(
  plan: SharedPlan,
  where: { readonly before?: string; readonly under?: string },
  text: string,
): string {
  const lines = planLines(plan);
  if (where.before !== undefined) {
    const { start, depth } = rangeOf(plan, where.before);
    return asText(lines.toSpliced(start, 0, ...indentLines(text, depth)));
  }
  if (where.under !== undefined) {
    const { end, depth } = rangeOf(plan, where.under);
    return asText(lines.toSpliced(end, 0, ...indentLines(text, depth + 1)));
  }
  return asText([...lines, ...indentLines(text, 0)]);
}

const indentOf = (line: string) =>
  line.slice(0, line.length - line.trimStart().length).replaceAll("\t", " ".repeat(TAB_WIDTH))
    .length;

function fieldOf(body: string) {
  for (const [prefix, field] of FIELDS) {
    if (body.startsWith(prefix)) {
      const text = body.slice(prefix.length);
      return { field, text: text.startsWith(" ") ? text.slice(1) : text };
    }
  }
  return undefined;
}

export function parsePlanText(text: string): TextPlan {
  const plan: TextPlan = { steps: [], all: [] };
  const open: { readonly indent: number; readonly step: TextStep }[] = [];
  splitLines(text).forEach((line, index) => {
    const body = line.trimStart();
    if (body.trim() === "") return;
    const indent = indentOf(line);
    const field = fieldOf(body);
    if (field !== undefined) {
      const target: TextFields = open.findLast((entry) => entry.indent < indent)?.step ?? plan;
      const before = target[field.field];
      target[field.field] = before === undefined ? field.text : `${before}\n${field.text}`;
      return;
    }
    while (open.length > 0 && open.at(-1)!.indent >= indent) open.pop();
    const step: TextStep = { name: body.trim(), line: index, steps: [] };
    (open.at(-1)?.step ?? plan).steps.push(step);
    plan.all.push(step);
    open.push({ indent, step });
  });
  return plan;
}

/** The pairs of equal lines of a longest common subsequence. */
function commonLines(a: readonly string[], b: readonly string[]): [number, number][] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let same = 0;
  while (
    same < a.length - start &&
    same < b.length - start &&
    a[a.length - 1 - same] === b[b.length - 1 - same]
  ) {
    same += 1;
  }
  // Most edits touch a few lines, so only what lies between equal ends is compared.
  const rows = a.length - same - start;
  const columns = b.length - same - start;
  const width = columns + 1;
  const table = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[start + i] === b[start + j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const pairs = Array.from({ length: start }, (_, index): [number, number] => [index, index]);
  for (let i = 0, j = 0; i < rows && j < columns;) {
    if (a[start + i] === b[start + j]) {
      pairs.push([start + i, start + j]);
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i += 1;
    else j += 1;
  }
  for (let left = same; left > 0; left -= 1) pairs.push([a.length - left, b.length - left]);
  return pairs;
}

/**
 * Which step each edited step was. Same name, same step; a step with a new name in the place of
 * one that is gone is that one renamed, which keeps its state and its claim.
 */
function matchSteps(original: TextPlan, edited: TextPlan, originalText: string, text: string) {
  const matches = new Map<TextStep, string>();
  const taken = new Set<string>();
  const known = new Set(original.all.map((step) => step.name));
  for (const step of edited.all) {
    if (!known.has(step.name) || taken.has(step.name)) continue;
    matches.set(step, step.name);
    taken.add(step.name);
  }
  const a = splitLines(originalText).map((line) => line.trim());
  const b = splitLines(text).map((line) => line.trim());
  let previous: [number, number] = [-1, -1];
  for (const pair of [...commonLines(a, b), [a.length, b.length] as [number, number]]) {
    const from = previous;
    const gone = original.all.filter(
      (step) => step.line > from[0] && step.line < pair[0] && !taken.has(step.name),
    );
    const added = edited.all.filter(
      (step) => step.line > from[1] && step.line < pair[1] && !matches.has(step),
    );
    gone.slice(0, added.length).forEach((step, index) => {
      matches.set(added[index]!, step.name);
      taken.add(step.name);
    });
    previous = pair;
  }
  return matches;
}

const everyStep = (steps: readonly SharedPlanStep[]): SharedPlanStep[] =>
  steps.flatMap((step) => [step, ...everyStep(step.steps)]);

/** Puts what the edit changed in `target`'s texts there; texts the edit left alone stay as they are. */
function mergeTexts(
  target: { description: string; notes?: string; result?: string },
  before: Readonly<TextFields>,
  after: Readonly<TextFields>,
): void {
  if ((before.description ?? "") !== (after.description ?? "")) {
    target.description = after.description ?? "";
  }
  for (const field of ["notes", "result"] as const) {
    const text = after[field] ?? "";
    if ((before[field] ?? "") === text) continue;
    if (text.trim() === "") delete target[field];
    else target[field] = text;
  }
}

/**
 * Applies to `plan` what changed between two texts of it, where `originalText` is the one the
 * editing began from and `plan` may have moved on since. Throws `PlanTextError` when it cannot,
 * which leaves `plan` unusable.
 */
export function mergePlanText(
  plan: SharedPlan,
  originalText: string,
  editedText: string,
  now: string,
): void {
  const original = parsePlanText(originalText);
  const edited = parsePlanText(editedText);
  const matches = matchSteps(original, edited, originalText, editedText);
  const current = new Map(everyStep(plan.steps).map((step) => [step.name, step]));
  const originalByName = new Map(original.all.map((step) => [step.name, step]));

  type Owner = { steps: SharedPlanStep[] };
  const ownerOf = new Map<SharedPlanStep, Owner>();
  for (const owner of [plan, ...current.values()]) {
    for (const step of owner.steps) ownerOf.set(step, owner);
  }

  const { result: _noPlanResult, ...planTexts } = edited;
  mergeTexts(plan, original, planTexts);

  const stepFor = new Map<TextStep, SharedPlanStep>();
  const renames = new Map<string, string>();
  for (const step of edited.all) {
    const from = matches.get(step);
    if (from === undefined) {
      const created: SharedPlanStep = { name: step.name, description: "", created: now, steps: [] };
      mergeTexts(created, {}, step);
      stepFor.set(step, created);
      continue;
    }
    const target = current.get(from);
    if (target === undefined) {
      throw new PlanTextError(
        `The step ${JSON.stringify(from)} was removed or renamed while you were editing.`,
      );
    }
    stepFor.set(step, target);
    if (from !== step.name) renames.set(from, step.name);
    mergeTexts(target, originalByName.get(from)!, step);
  }

  // Only lists whose steps or order changed are set; steps added to them meanwhile stay in place.
  const assignments: { readonly owner: Owner; readonly steps: SharedPlanStep[] }[] = [];
  for (const parent of [undefined, ...edited.all]) {
    const from = parent === undefined ? undefined : matches.get(parent);
    const before =
      parent === undefined
        ? original.steps
        : from === undefined
          ? []
          : originalByName.get(from)!.steps;
    const after = (parent ?? edited).steps;
    if (
      before.length === after.length &&
      before.every((step, index) => step.name === matches.get(after[index]!))
    ) {
      continue;
    }
    const owner: Owner = parent === undefined ? plan : stepFor.get(parent)!;
    const steps = after.map((step) => stepFor.get(step)!);
    owner.steps.forEach((step, index) => {
      if (originalByName.has(step.name)) return;
      const beside = index === 0 ? -1 : steps.indexOf(owner.steps[index - 1]!);
      steps.splice(index === 0 ? 0 : beside < 0 ? steps.length : beside + 1, 0, step);
    });
    assignments.push({ owner, steps });
  }

  const detach = (step: SharedPlanStep) => {
    const siblings = ownerOf.get(step)?.steps;
    const at = siblings?.indexOf(step) ?? -1;
    if (at >= 0) siblings!.splice(at, 1);
  };
  const kept = new Set(matches.values());
  const removed = new Set(original.all.map((step) => step.name).filter((name) => !kept.has(name)));
  for (const name of removed) {
    const step = current.get(name);
    if (step !== undefined) detach(step);
  }
  for (const { steps } of assignments) steps.forEach(detach);
  for (const { owner, steps } of assignments) owner.steps = steps;
  for (const [from, to] of renames) current.get(from)!.name = to;

  const names = new Set<string>();
  for (const step of everyStep(plan.steps)) {
    if (names.has(step.name)) {
      throw new PlanTextError(
        `The plan would have two steps named ${JSON.stringify(step.name)}. Step names must differ.`,
      );
    }
    names.add(step.name);
  }
  for (const bar of plan.progress) {
    bar.steps = bar.steps
      .map((name) => renames.get(name) ?? name)
      .filter((name) => names.has(name));
  }
}
