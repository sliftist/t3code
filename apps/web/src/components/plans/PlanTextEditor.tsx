import type { SharedPlan, SharedPlanStep } from "@t3tools/contracts";
import {
  PLAN_TEXT_INDENT,
  planTextWithInsert,
  planTextWithStep,
  planToText,
  stepToText,
} from "@t3tools/shared/sharedPlanText";
import { T, useGT } from "gt-react";
import { useState, type KeyboardEvent } from "react";

import { changeSharedPlan, latestSharedPlans } from "../../lib/sharedPlansApi";
import { Button } from "../ui/button";
import { parseStepName } from "./planStepName";
import { placedAbove, useStepPlacements } from "./stepSections";

/** What a text edit is of: the whole plan, one step with all under it, or new steps somewhere. */
export type PlanTextTarget =
  | { readonly kind: "plan" }
  | { readonly kind: "step"; readonly step: SharedPlanStep }
  | { readonly kind: "insert"; readonly before?: string; readonly under?: string };

/** Types into the textarea as the user would, so the browser's own undo takes it back. */
function typeOver(area: HTMLTextAreaElement, start: number, end: number, text: string): void {
  area.setSelectionRange(start, end);
  if (text === "") document.execCommand("delete");
  else document.execCommand("insertText", false, text);
}

/** Tab indents the selected lines or goes to the next stop, Shift+Tab takes one level off. */
function indentSelection(area: HTMLTextAreaElement, outwards: boolean): void {
  const { value, selectionStart, selectionEnd } = area;
  const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
  const width = PLAN_TEXT_INDENT.length;
  if (!outwards && !value.slice(selectionStart, selectionEnd).includes("\n")) {
    typeOver(
      area,
      selectionStart,
      selectionEnd,
      " ".repeat(width - ((selectionStart - lineStart) % width)),
    );
    return;
  }
  // A selection ending at the start of a line does not take that line along.
  const last =
    selectionEnd > selectionStart && value[selectionEnd - 1] === "\n"
      ? selectionEnd - 1
      : selectionEnd;
  const nextBreak = value.indexOf("\n", last);
  const lineEnd = nextBreak < 0 ? value.length : nextBreak;
  const lines = value.slice(lineStart, lineEnd).split("\n");
  const moved = lines.map((line) =>
    outwards
      ? line.replace(/^(?:\t| {1,4})/, "")
      : line.trim() === ""
        ? line
        : `${PLAN_TEXT_INDENT}${line}`,
  );
  const text = moved.join("\n");
  if (text === value.slice(lineStart, lineEnd)) return;
  typeOver(area, lineStart, lineEnd, text);
  if (selectionStart === selectionEnd) {
    const caret = Math.max(lineStart, selectionStart + moved[0]!.length - lines[0]!.length);
    area.setSelectionRange(caret, caret);
  } else {
    area.setSelectionRange(lineStart, lineStart + text.length);
  }
}

/** Covers the plan's pane with its text to edit. Mount it anew for each edit. */
export function PlanTextEditor({
  plan,
  target,
  onClose,
}: {
  readonly plan: SharedPlan;
  readonly target: PlanTextTarget;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  // The plan as it was when the edit began: the server merges what changed against it.
  const [opened] = useState(() => ({
    plan,
    text:
      target.kind === "plan"
        ? planToText(plan)
        : target.kind === "step"
          ? stepToText(target.step)
          : "",
  }));
  const [name, setName] = useState(plan.name);
  const [text, setText] = useState(opened.text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, setPlacements] = useStepPlacements();

  const save = async () => {
    if (text !== opened.text) {
      await changeSharedPlan({
        action: "edit_text",
        plan: plan.id,
        originalText: planToText(opened.plan),
        text:
          target.kind === "plan"
            ? text
            : target.kind === "step"
              ? planTextWithStep(opened.plan, target.step.name, text)
              : planTextWithInsert(opened.plan, target, text),
      });
      if (target.kind === "insert" && target.before !== undefined) {
        const { before } = target;
        setPlacements((current) => placedAbove(opened.plan, latestSharedPlans(), before, current));
      }
    }
    if (target.kind === "plan" && name.trim() !== opened.plan.name) {
      await changeSharedPlan({ action: "edit_plan", plan: plan.id, name });
    }
  };
  const submit = () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    void save().then(onClose, (reason: unknown) => {
      setSaving(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };
  const onAreaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const area = event.currentTarget;
    if (event.key === "Tab") {
      event.preventDefault();
      indentSelection(area, event.shiftKey);
    } else if (event.key === "Enter" && !event.shiftKey) {
      // The new line starts as deep as this one.
      const { value, selectionStart, selectionEnd } = area;
      const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
      const indent = /^[ \t]*/.exec(value.slice(lineStart, selectionStart))![0];
      if (indent === "") return;
      event.preventDefault();
      typeOver(area, selectionStart, selectionEnd, `\n${indent}`);
    }
  };

  return (
    <div
      className="absolute inset-0 z-20 flex flex-col gap-2 bg-background p-3 text-sm"
      onKeyDown={onKeyDown}
    >
      <div className="flex flex-wrap items-center gap-2">
        {target.kind === "plan" ? (
          <input
            aria-label={gt`Plan name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-7 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 font-medium outline-none focus:border-ring"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium">
            {target.kind === "step"
              ? parseStepName(target.step.name).title
              : target.before !== undefined
                ? gt`New steps before ${{ step: parseStepName(target.before).title }}`
                : target.under !== undefined
                  ? gt`New steps under ${{ step: parseStepName(target.under).title }}`
                  : gt`New steps at the end`}
          </span>
        )}
        <Button type="button" size="xs" disabled={saving} onClick={submit}>
          <T>Save</T>
        </Button>
        <Button type="button" size="xs" variant="ghost" onClick={onClose}>
          <T>Cancel</T>
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          A line is a step, indented lines are steps under it. Lines starting with desc:, notes: or
          result: belong to the step above them. Ctrl+Enter saves, Esc cancels.
        </T>
      </p>
      {plan.modified === opened.plan.modified ? null : (
        <p className="text-xs text-warning-foreground">
          <T>The plan changed since you began. Those changes are kept when you save.</T>
        </p>
      )}
      {error === null ? null : (
        <p className="text-xs whitespace-pre-wrap text-destructive">{error}</p>
      )}
      <textarea
        autoFocus
        spellCheck={false}
        aria-label={gt`Plan text`}
        value={text}
        onFocus={(event) => {
          if (event.currentTarget.selectionStart === event.currentTarget.value.length) {
            event.currentTarget.setSelectionRange(0, 0);
            event.currentTarget.scrollTop = 0;
          }
        }}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onAreaKeyDown}
        className="min-h-0 w-full flex-1 resize-none rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm leading-6 outline-none focus:border-ring"
      />
    </div>
  );
}
