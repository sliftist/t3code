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

export function ProgressBar({ bar }: { readonly bar: SharedPlanProgress }) {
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

type Texts = Readonly<Partial<Record<"name" | "description" | "notes" | "result", string>>>;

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
    notes: gt`Notes`,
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
      {(["name", "description", "notes", "result"] as const).map((field, index) =>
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

export function StepList({
  plan,
  steps,
  under,
}: {
  readonly plan: SharedPlan;
  readonly steps: readonly SharedPlanStep[];
  readonly under?: string;
}) {
  return (
    <div className="flex flex-col">
      {steps.map((step, index) => (
        <StepRow
          key={step.name}
          plan={plan}
          step={step}
          isTop={under === undefined}
          previous={steps[index - 1]?.name}
          next={steps[index + 1]?.name}
        />
      ))}
      {under === undefined ? <AddStep plan={plan} /> : null}
    </div>
  );
}

function AddStep({ plan }: { readonly plan: SharedPlan }) {
  const [open, setOpen] = useState(false);
  if (open) return <NewStepForm plan={plan} where={{}} onClose={() => setOpen(false)} />;
  return (
    <div className="pt-2">
      <Button type="button" size="xs" variant="outline" onClick={() => setOpen(true)}>
        <PlusIcon aria-hidden />
        <T>Add step</T>
      </Button>
    </div>
  );
}

function NewStepForm({
  plan,
  where,
  onClose,
}: {
  readonly plan: SharedPlan;
  readonly where: Pick<SharedPlanChange, "under" | "before">;
  readonly onClose: () => void;
}) {
  return (
    <TextsForm
      initial={{ name: "", description: "" }}
      onCancel={onClose}
      onSave={async (texts) => {
        await changeSharedPlan({ action: "add_step", plan: plan.id, ...where, ...texts });
        onClose();
      }}
    />
  );
}

const countSteps = (steps: readonly SharedPlanStep[]): number =>
  steps.reduce((count, step) => count + 1 + countSteps(step.steps), 0);

function StepRow({
  plan,
  step,
  isTop,
  previous,
  next,
}: {
  readonly plan: SharedPlan;
  readonly step: SharedPlanStep;
  readonly isTop: boolean;
  readonly previous: string | undefined;
  readonly next: string | undefined;
}) {
  const gt = useGT();
  const [form, setForm] = useState<"edit" | "under" | "before" | "finish" | null>(null);
  const [removing, setRemoving] = useState(false);
  const [folded, setFolded] = useState<boolean | null>(null);
  const done = step.finished !== undefined;
  const active = !done && step.started !== undefined;
  // Finished work is folded until asked for.
  const isFolded = folded ?? done;
  const hasMore = Boolean(step.description || step.notes || step.result || step.steps.length > 0);
  const bars = plan.progress.filter((bar) => bar.steps.includes(step.name));
  const change = (fields: Omit<SharedPlanChange, "plan" | "step">) =>
    report(changeSharedPlan({ ...fields, plan: plan.id, step: step.name }));
  const close = () => setForm(null);

  return (
    <div
      className={cn(
        "border-l-2 py-1.5 pl-2",
        done ? "border-success" : active ? "border-warning" : "border-border",
        isTop && "border-b border-b-border/50",
      )}
    >
      {form === "before" ? (
        <NewStepForm plan={plan} where={{ before: step.name }} onClose={close} />
      ) : null}
      <div className="group/row flex min-w-0 items-start gap-1.5">
        <button
          type="button"
          aria-expanded={!isFolded}
          aria-label={isFolded ? gt`Show details` : gt`Hide details`}
          disabled={!hasMore}
          onClick={() => setFolded(!isFolded)}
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
          ) : active ? (
            <PlayIcon className="size-3.5 text-warning" aria-label={gt`In progress`} />
          ) : (
            <CircleIcon className="size-3.5 text-muted-foreground" aria-label={gt`Not started`} />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn("wrap-anywhere", isTop ? "font-semibold" : "font-medium")}>
            {step.name}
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
          {isFolded && step.steps.length > 0 ? (
            <span className="text-xs text-muted-foreground">
              {gt`${{ count: countSteps(step.steps) }} steps under it`}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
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
              <StepAction label={gt`Edit`} onClick={() => setForm("edit")}>
                <PencilIcon aria-hidden />
              </StepAction>
              {done ? (
                <StepAction label={gt`Reopen`} onClick={() => change({ action: "reopen_step" })}>
                  <RotateCcwIcon aria-hidden />
                </StepAction>
              ) : (
                <StepAction label={gt`Mark as done`} onClick={() => setForm("finish")}>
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
              <StepAction label={gt`Add a step before this`} onClick={() => setForm("before")}>
                <PlusIcon aria-hidden />
              </StepAction>
              <StepAction label={gt`Add a step under this`} onClick={() => setForm("under")}>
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
        {form === "edit" ? (
          <TextsForm
            initial={{
              name: step.name,
              description: step.description,
              notes: step.notes ?? "",
              ...(step.result === undefined ? {} : { result: step.result }),
            }}
            onCancel={close}
            onSave={async (texts) => {
              await changeSharedPlan({
                action: "edit_step",
                plan: plan.id,
                step: step.name,
                ...texts,
              });
              close();
            }}
          />
        ) : isFolded ? null : (
          <>
            <PlanText text={step.description} />
            <PlanText text={step.notes} tone="notes" />
            <PlanText text={step.result} tone="result" />
          </>
        )}
        {form === "finish" ? (
          <TextsForm
            initial={{ result: step.result ?? "" }}
            onCancel={close}
            onSave={async ({ result }) => {
              await changeSharedPlan({
                action: "finish_step",
                plan: plan.id,
                step: step.name,
                result,
              });
              close();
            }}
          />
        ) : null}
        {bars.map((bar) => (
          <ProgressBar key={bar.title} bar={bar} />
        ))}
        {isFolded || step.steps.length === 0 ? null : (
          <StepList plan={plan} steps={step.steps} under={step.name} />
        )}
        {form === "under" ? (
          <NewStepForm plan={plan} where={{ under: step.name }} onClose={close} />
        ) : null}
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
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
