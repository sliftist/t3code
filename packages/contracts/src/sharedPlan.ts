import * as Schema from "effect/Schema";

import { EnvironmentId, ThreadId } from "./baseSchemas.ts";

/** A thread on any machine, as a plan remembers it. */
export const SharedPlanThread = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: Schema.mutableKey(Schema.String),
});
export type SharedPlanThread = typeof SharedPlanThread.Type;

export interface SharedPlanStep {
  name: string;
  description: string;
  notes?: string;
  result?: string;
  commit?: string;
  created: string;
  started?: string;
  finished?: string;
  /** The thread working on this step and everything under it. Top-level steps only. */
  claim?: SharedPlanThread & { at: string };
  /** The thread that held the step when it was finished. */
  doneBy?: SharedPlanThread;
  steps: SharedPlanStep[];
}

export interface SharedPlanProgress {
  title: string;
  value: number;
  max?: number;
  steps: string[];
  created: string;
  updated: string;
}

export interface SharedPlan {
  /** Names the plan's file and its pane; it stays when the plan is renamed. */
  id: string;
  name: string;
  description: string;
  notes?: string;
  created: string;
  modified: string;
  steps: SharedPlanStep[];
  progress: SharedPlanProgress[];
  threads: SharedPlanThread[];
}

export const SharedPlanAction = Schema.Literals([
  "create_plan",
  "edit_plan",
  "add_step",
  "edit_step",
  "move_step",
  "remove_step",
  "start_step",
  "finish_step",
  "reopen_step",
  "set_progress",
  "remove_progress",
  "attach",
  "detach",
]);

const text = (description: string) => Schema.optionalKey(Schema.String.annotate({ description }));

/** What every change to a plan may carry; which fields an action reads is in its description. */
export const SharedPlanChangeFields = {
  step: text("Name of the step to change. Step names are unique within a plan."),
  name: text("add_step: the step's name. edit_step, edit_plan: the new name."),
  description: text("Of the plan or the step."),
  notes: text("Findings and state worth keeping. Replaces the old notes; '' removes them."),
  result: text("finish_step: what was done and what was not possible. Required from a thread."),
  commit: text("finish_step: the commit of the finished state, if there is one."),
  under: text("add_step, move_step: put it under this step. Omit for top level."),
  before: text("add_step, move_step: put it before this step, among its siblings."),
  after: text("add_step, move_step: put it after this step, among its siblings."),
  title: text("set_progress, remove_progress: the progress bar's title."),
  value: Schema.optionalKey(Schema.Number),
  add: Schema.optionalKey(Schema.Number.annotate({ description: "Added to the value." })),
  max: Schema.optionalKey(Schema.Number),
  steps: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "set_progress: required, the steps the bar belongs to.",
    }),
  ),
};

/** A step that was taken out of a plan, with everything that was under it. */
export interface DeletedSharedPlanStep {
  /** Names it among the deleted ones; its name may have been used again since. */
  id: string;
  at: string;
  /** The thread that took it out, unless the user did. */
  by?: SharedPlanThread;
  /** The step it was under. */
  under?: string;
  step: SharedPlanStep;
}

/** A change sent by the web app, which may also claim for, release from, delete and edit as text. */
export const SharedPlanChange = Schema.Struct({
  action: Schema.Union([
    SharedPlanAction,
    Schema.Literals([
      "claim",
      "release",
      "delete_plan",
      "edit_text",
      "remove_finished",
      "restore_step",
    ]),
  ]),
  plan: Schema.optionalKey(Schema.String),
  /** restore_step: the `id` of the deleted step. */
  deleted: Schema.optionalKey(Schema.String),
  /** edit_text: the whole plan's text as it was when the edit began, and as it is now. */
  originalText: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  ...SharedPlanChangeFields,
});
export type SharedPlanChange = typeof SharedPlanChange.Type;

export const SharedPlanChangeRequest = Schema.Struct({
  change: SharedPlanChange,
  /** The thread an attach, detach or claim is for. */
  thread: Schema.optionalKey(SharedPlanThread),
});
export type SharedPlanChangeRequest = typeof SharedPlanChangeRequest.Type;
