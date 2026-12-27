import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useNavigate } from "@tanstack/react-router";
import type {
  SharedPlan,
  SharedPlanChange,
  SharedPlanProgress,
  SharedPlanStep,
  SharedPlanThread,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleIcon,
  CornerDownRightIcon,
  GripVerticalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { changeSharedPlan } from "../../lib/sharedPlansApi";
import { cn } from "../../lib/utils";
import { useEnvironmentLabel } from "../../state/environments";
import { useThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import type { PlanTextTarget } from "./PlanTextEditor";
import { parseStepName, type StepUse } from "./planStepName";

const MINUTE = 60_000;

export function agoText(iso: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / MINUTE);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / (24 * 60))}d ago`;
}

const LINK = /(https?:\/\/[^\s<>"'`)]+)/;

/** A plan's own text as it was written, with its web links clickable. */
export function PlanText({
  text,
  tone = "plain",
}: {
  readonly text: string | undefined;
  readonly tone?: "plain" | "notes" | "result";
}) {
  if (!text) return null;
  return (
    <div
      className={cn(
        "wrap-anywhere whitespace-pre-wrap",
        tone === "plain" && "text-muted-foreground",
        tone === "notes" && "border-l-2 border-border pl-2",
        tone === "result" && "border-l-2 border-success pl-2",
      )}
    >
      {text.split(LINK).map((part, index) =>
        index % 2 === 1 ? (
          <a
            // oxlint-disable-next-line react/no-array-index-key -- the parts of one text never move
            key={index}
            href={part}
            target="_blank"
            rel="noreferrer"
            className="text-info-foreground underline"
          >
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </div>
  );
}

function ProgressBar({ bar }: { readonly bar: SharedPlanProgress }) {
  const share = bar.max ? Math.min(1, Math.max(0, bar.value / bar.max)) : undefined;
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex items-baseline gap-2">
        <span>{bar.title}</span>
        <span className="text-muted-foreground tabular-nums">
          {bar.value}
          {bar.max === undefined ? "" : ` / ${bar.max} (${Math.floor((share ?? 0) * 100)}%)`}
        </span>
        <span className="text-muted-foreground">{agoText(bar.updated)}</span>
      </div>
      {share === undefined ? null : (
        <div className="h-1.5 max-w-96 overflow-hidden rounded-full bg-secondary">
          <div
            className={cn("h-full", share >= 1 ? "bg-success" : "bg-warning")}
            style={{ width: `${share * 100}%` }}
          />
        </div>
      )}
    </div>
  );
}

/** A thread's title, which opens it. */
export function ThreadChip({
  thread,
  onRemove,
}: {
  readonly thread: SharedPlanThread;
  readonly onRemove?: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const shell = useThreadShell(thread);
  const machine = useEnvironmentLabel(thread.environmentId);
  const title = shell?.title ?? thread.title;
  return (
    <span className="inline-flex h-6 min-w-0 max-w-72 items-center gap-1 rounded-md border border-border bg-secondary/50 px-1.5 text-xs">
      <button
        type="button"
        title={machine === null ? title : `${title} (${machine})`}
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(thread),
            search: (previous) => previous,
          })
        }
        className="min-w-0 cursor-pointer truncate hover:underline"
      >
        {title}
      </button>
      {onRemove === undefined ? null : (
        <button
          type="button"
          aria-label={gt`Take ${{ title }} off this plan`}
          onClick={onRemove}
          className="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
        >
          <XIcon className="size-3" aria-hidden />
        </button>
      )}
    </span>
  );
}

type Texts = Readonly<Partial<Record<"name" | "description" | "result", string>>>;

/** A form for the texts given in `initial`; it stays open with the reason when saving is refused. */
export function TextsForm<Given extends Texts>({
  initial,
  onSave,
  onCancel,
}: {
  readonly initial: Given;
  readonly onSave: (texts: Given) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [texts, setTexts] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const labels = {
    name: gt`Name`,
    description: gt`Description`,
    result: gt`Result`,
  };
  const save = () => {
    setSaving(true);
    void onSave(texts).then(
      () => setSaving(false),
      (reason: unknown) => {
        setSaving(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
  };
  return (
    <form
      className="flex flex-col gap-2 rounded-md border border-border p-2"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onCancel();
        else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) save();
      }}
    >
      {(["name", "description", "result"] as const).map((field, index) =>
        texts[field] === undefined ? null : field === "name" ? (
          <Input
            key={field}
            size="sm"
            autoFocus
            aria-label={labels[field]}
            placeholder={labels[field]}
            value={texts[field]}
            onChange={(event) => setTexts({ ...texts, [field]: event.currentTarget.value })}
          />
        ) : (
          <Textarea
            key={field}
            size="sm"
            rows={2}
            autoFocus={index > 0 && texts.name === undefined}
            aria-label={labels[field]}
            placeholder={labels[field]}
            value={texts[field]}
            onChange={(event) => setTexts({ ...texts, [field]: event.currentTarget.value })}
          />
        ),
      )}
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="xs" disabled={saving}>
          <T>Save</T>
        </Button>
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
      </div>
    </form>
  );
}

function report(change: Promise<unknown>): void {
  void change.catch((error: unknown) =>
    toastManager.add({
      type: "error",
      title: error instanceof Error ? error.message : String(error),
    }),
  );
}

/** What was folded or opened by hand: all steps at once, and since then single ones by name. */
export interface StepFolds {
  readonly all: boolean | null;
  readonly steps: Readonly<Record<string, boolean>>;
}

export const DEFAULT_FOLDS: StepFolds = { all: null, steps: {} };

/** In the order they are shown. Assigned is a step that a thread has claimed. */
const STEP_STATES = ["assigned", "started", "open", "done"] as const;
type StepState = (typeof STEP_STATES)[number];

function stepState(step: SharedPlanStep): StepState {
  if (step.finished !== undefined) return "done";
  if (step.claim !== undefined) return "assigned";
  return step.started === undefined ? "open" : "started";
}

const STATE_LINE: Record<StepState, string> = {
  assigned: "bg-assigned",
  started: "bg-warning",
  open: "bg-border",
  done: "bg-success",
};

/** The steps in a state as they are shown: the last finished first, others in the plan's order. */
function stepsInState(steps: readonly SharedPlanStep[], state: StepState) {
  const found = steps.filter((step) => stepState(step) === state);
  return state === "done"
    ? found.toSorted((left, right) => Date.parse(right.finished!) - Date.parse(left.finished!))
    : found;
}

export function StepList({
  plan,
  steps,
  under,
  folds,
  onFold,
  onEdit,
}: {
  readonly plan: SharedPlan;
  readonly steps: readonly SharedPlanStep[];
  readonly under?: string;
  readonly folds: StepFolds;
  readonly onFold: (folds: StepFolds) => void;
  readonly onEdit: (target: PlanTextTarget) => void;
}) {
  return (
    <div className="@container flex flex-col">
      {/* Only shown this way: the plan itself keeps its own order. */}
      {STEP_STATES.map((state) => (
        <StepSection
          key={state}
          plan={plan}
          steps={stepsInState(steps, state)}
          canMove={state !== "done"}
          isTop={under === undefined}
          folds={folds}
          onFold={onFold}
          onEdit={onEdit}
        />
      ))}
      {under === undefined ? (
        <div className="pt-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onEdit({ kind: "insert" })}
          >
            <PlusIcon aria-hidden />
            <T>Add steps</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The steps of one list in the same state. They are dragged into order by their grips. */
function StepSection({
  plan,
  steps,
  canMove,
  isTop,
  folds,
  onFold,
  onEdit,
}: {
  readonly plan: SharedPlan;
  readonly steps: readonly SharedPlanStep[];
  readonly canMove: boolean;
  readonly isTop: boolean;
  readonly folds: StepFolds;
  readonly onFold: (folds: StepFolds) => void;
  readonly onEdit: (target: PlanTextTarget) => void;
}) {
  // The dropped order, shown until the server has it, so that the step does not jump back first.
  const [dropped, setDropped] = useState<readonly string[] | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const shown =
    dropped === null
      ? steps
      : steps.toSorted((left, right) => dropped.indexOf(left.name) - dropped.indexOf(right.name));
  const names = shown.map((step) => step.name);
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over === null || active.id === over.id) return;
    const from = names.indexOf(String(active.id));
    const to = names.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    const target = names[to]!;
    setDropped(arrayMove(names, from, to));
    report(
      changeSharedPlan({
        action: "move_step",
        plan: plan.id,
        step: names[from]!,
        ...(from < to ? { after: target } : { before: target }),
      }).finally(() => setDropped(null)),
    );
  };
  if (steps.length === 0) return null;
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={names} strategy={verticalListSortingStrategy}>
        <div className="flex flex-col">
          {shown.map((step, index) => (
            <StepRow
              key={step.name}
              plan={plan}
              step={step}
              isTop={isTop}
              previous={canMove ? names[index - 1] : undefined}
              next={canMove ? names[index + 1] : undefined}
              folds={folds}
              onFold={onFold}
              onEdit={onEdit}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}

export const countFinished = (steps: readonly SharedPlanStep[]): number =>
  steps.reduce(
    (count, step) => count + (step.finished === undefined ? 0 : 1) + countFinished(step.steps),
    0,
  );

const countInProgress = (steps: readonly SharedPlanStep[]): number =>
  steps.reduce(
    (count, step) =>
      count +
      (step.finished === undefined && step.started !== undefined ? 1 : 0) +
      countInProgress(step.steps),
    0,
  );

const countSteps = (steps: readonly SharedPlanStep[]): number =>
  steps.reduce((count, step) => count + 1 + countSteps(step.steps), 0);

/** Capabilities are pink, features blue, anything else gray; what is missing is in a box. */
function classNameOfUse({ kind, missing }: StepUse): string {
  const box = "rounded border px-1.5 text-xs font-medium";
  if (kind === "cap") {
    return missing
      ? cn(box, "border-capability/50 bg-capability/15 text-capability-foreground")
      : "text-capability-foreground/70";
  }
  if (kind === "feat") {
    return missing
      ? cn(box, "border-info/50 bg-info/15 text-info-foreground")
      : "text-info-foreground/70";
  }
  return missing ? cn(box, "border-border bg-secondary text-foreground") : "text-muted-foreground";
}

/** What a step uses, under its title: what is still missing stands out, what is there does not. */
function StepUses({ uses, done }: { readonly uses: readonly StepUse[]; readonly done: boolean }) {
  if (uses.length === 0) return null;
  const missing = uses.filter((use) => use.missing);
  const there = uses.filter((use) => !use.missing);
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs">
      {[...missing, ...there].map((use) => (
        <span
          key={`${use.kind} ${use.name}`}
          className={cn(
            "inline-flex min-w-0 items-center gap-1 wrap-anywhere",
            done ? "text-muted-foreground/70" : classNameOfUse(use),
          )}
        >
          {use.missing ? (
            <b className="font-bold">NEED</b>
          ) : (
            <CheckIcon className="size-2.5 shrink-0" aria-label="YES" />
          )}
          {use.kind === undefined ? null : <span className="opacity-70">{use.kind}</span>}
          <span>
            {use.name}
            {use.note === undefined ? "" : ` (${use.note})`}
          </span>
        </span>
      ))}
    </div>
  );
}

function StepRow({
  plan,
  step,
  isTop,
  previous,
  next,
  folds,
  onFold,
  onEdit,
}: {
  readonly plan: SharedPlan;
  readonly step: SharedPlanStep;
  readonly isTop: boolean;
  readonly previous: string | undefined;
  readonly next: string | undefined;
  readonly folds: StepFolds;
  readonly onFold: (folds: StepFolds) => void;
  readonly onEdit: (target: PlanTextTarget) => void;
}) {
  const gt = useGT();
  const [finishing, setFinishing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: step.name });
  const { flags, uses, title } = parseStepName(step.name);
  const state = stepState(step);
  const done = state === "done";
  const under = countSteps(step.steps);
  const underDone = countFinished(step.steps);
  const underActive = countInProgress(step.steps);
  // Finished work, and top-level steps nobody works on, are folded until asked for.
  const isFolded =
    folds.steps[step.name] ?? folds.all ?? (done || (isTop && step.claim === undefined));
  const hasMore = Boolean(step.description || step.notes || step.result || step.steps.length > 0);
  const bars = plan.progress.filter((bar) => bar.steps.includes(step.name));
  const change = (fields: Omit<SharedPlanChange, "plan" | "step">) =>
    report(changeSharedPlan({ ...fields, plan: plan.id, step: step.name }));

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "relative py-1.5 pl-2.5",
        isTop && "border-b border-b-border/50",
        isDragging && "z-10 rounded-md bg-background shadow-lg ring-1 ring-border",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-1 bottom-1 left-0 w-0.5 rounded-full",
          STATE_LINE[state],
        )}
      />
      <div className="group/row flex min-w-0 items-start gap-1.5">
        {/* The keyboard moves a step with its Move up and Move down buttons. */}
        <span
          ref={setActivatorNodeRef}
          {...listeners}
          aria-hidden
          className={cn(
            "-mx-1 -my-1 grid w-5 shrink-0 cursor-grab touch-none place-items-center self-stretch rounded text-muted-foreground/60 hover:bg-accent hover:text-foreground active:cursor-grabbing",
            previous === undefined && next === undefined && "invisible",
          )}
        >
          <GripVerticalIcon className="size-4" />
        </span>
        <button
          type="button"
          aria-expanded={!isFolded}
          aria-label={isFolded ? gt`Show details` : gt`Hide details`}
          disabled={!hasMore}
          onClick={() => onFold({ ...folds, steps: { ...folds.steps, [step.name]: !isFolded } })}
          className="mt-0.5 shrink-0 cursor-pointer text-muted-foreground hover:text-foreground disabled:invisible"
        >
          {isFolded ? (
            <ChevronRightIcon className="size-4" aria-hidden />
          ) : (
            <ChevronDownIcon className="size-4" aria-hidden />
          )}
        </button>
        <span className="mt-1 shrink-0">
          {done ? (
            <CheckIcon className="size-3.5 text-success" aria-label={gt`Done`} />
          ) : state === "assigned" ? (
            <PlayIcon
              className="size-3.5 fill-current text-assigned"
              aria-label={gt`Assigned to a thread`}
            />
          ) : state === "started" ? (
            <PlayIcon className="size-3.5 text-warning" aria-label={gt`In progress`} />
          ) : (
            <CircleIcon className="size-3.5 text-muted-foreground" aria-label={gt`Not started`} />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          {under === 0 ? null : (
            <span
              className={cn(
                "rounded px-1.5 text-xs font-semibold tabular-nums",
                underDone === under
                  ? "bg-success/15 text-success-foreground"
                  : "bg-secondary text-foreground",
              )}
            >
              <span aria-hidden>
                {underDone}
                {underActive === 0 ? null : (
                  <span className="text-warning-foreground">+{underActive}</span>
                )}
                /{under}
              </span>
              <span className="sr-only">
                {gt`${{ finished: underDone }} done and ${{ active: underActive }} in progress of ${{ total: under }} steps under it`}
              </span>
            </span>
          )}
          {flags.map((flag) => (
            <span
              key={flag}
              className="rounded bg-destructive/15 px-1.5 text-2xs font-semibold text-destructive"
            >
              {flag}
            </span>
          ))}
          <span
            className={cn(
              "wrap-anywhere",
              isTop ? "text-base leading-snug font-semibold" : "font-medium",
              done ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {title}
          </span>
          {step.claim === undefined ? null : (
            <>
              <ThreadChip thread={step.claim} />
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => change({ action: "release" })}
              >
                <T>Release</T>
              </Button>
            </>
          )}
          {step.doneBy === undefined ? null : <ThreadChip thread={step.doneBy} />}
          <span className="text-xs text-muted-foreground">
            {step.finished !== undefined
              ? gt`done ${{ ago: agoText(step.finished) }}`
              : step.started !== undefined
                ? gt`started ${{ ago: agoText(step.started) }}`
                : null}
          </span>
          {step.commit ? (
            <code className="rounded bg-secondary px-1 text-xs select-all">{step.commit}</code>
          ) : null}
          <StepUses uses={uses} done={done} />
        </div>
        <div
          className={cn(
            "flex shrink flex-wrap items-center justify-end gap-0.5 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100",
            !removing && "max-w-16 @[22rem]:max-w-22 @[30rem]:max-w-none",
          )}
        >
          {removing ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                onClick={() => change({ action: "remove_step" })}
              >
                <T>Remove</T>
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setRemoving(false)}>
                <T>Cancel</T>
              </Button>
            </>
          ) : (
            <>
              <StepAction
                label={gt`Edit as text, with all steps under it`}
                onClick={() => onEdit({ kind: "step", step })}
              >
                <PencilIcon aria-hidden />
              </StepAction>
              {done ? (
                <StepAction label={gt`Reopen`} onClick={() => change({ action: "reopen_step" })}>
                  <RotateCcwIcon aria-hidden />
                </StepAction>
              ) : (
                <StepAction label={gt`Mark as done`} onClick={() => setFinishing(true)}>
                  <CheckIcon aria-hidden />
                </StepAction>
              )}
              <StepAction
                label={gt`Move up`}
                disabled={previous === undefined}
                onClick={() =>
                  previous !== undefined && change({ action: "move_step", before: previous })
                }
              >
                <ArrowUpIcon aria-hidden />
              </StepAction>
              <StepAction
                label={gt`Move down`}
                disabled={next === undefined}
                onClick={() => next !== undefined && change({ action: "move_step", after: next })}
              >
                <ArrowDownIcon aria-hidden />
              </StepAction>
              <StepAction
                label={gt`Add steps before this`}
                onClick={() => onEdit({ kind: "insert", before: step.name })}
              >
                <PlusIcon aria-hidden />
              </StepAction>
              <StepAction
                label={gt`Add steps under this`}
                onClick={() => onEdit({ kind: "insert", under: step.name })}
              >
                <CornerDownRightIcon aria-hidden />
              </StepAction>
              <StepAction label={gt`Remove`} onClick={() => setRemoving(true)}>
                <Trash2Icon aria-hidden />
              </StepAction>
            </>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-1.5 pl-6">
        {isFolded ? null : (
          <>
            <PlanText text={step.description} />
            <PlanText text={step.notes} tone="notes" />
            <PlanText text={step.result} tone="result" />
          </>
        )}
        {finishing ? (
          <TextsForm
            initial={{ result: step.result ?? "" }}
            onCancel={() => setFinishing(false)}
            onSave={async ({ result }) => {
              await changeSharedPlan({
                action: "finish_step",
                plan: plan.id,
                step: step.name,
                result,
              });
              setFinishing(false);
            }}
          />
        ) : null}
        {bars.map((bar) => (
          <ProgressBar key={bar.title} bar={bar} />
        ))}
        {isFolded || step.steps.length === 0 ? null : (
          <StepList
            plan={plan}
            steps={step.steps}
            under={step.name}
            folds={folds}
            onFold={onFold}
            onEdit={onEdit}
          />
        )}
      </div>
    </div>
  );
}

function StepAction({
  label,
  disabled = false,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3"
    >
      {children}
    </button>
  );
}
