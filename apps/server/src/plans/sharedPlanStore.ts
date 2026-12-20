// oxlint-disable effecttsgo/node-builtin-import
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import type {
  EnvironmentId,
  SharedPlan,
  SharedPlanChange,
  SharedPlanThread,
} from "@t3tools/contracts";

import {
  applySharedPlanChange,
  attachedPlans,
  type SharedPlanActor,
  SharedPlanRefusal,
} from "./sharedPlan.ts";

const PLAN_ID = /^[a-z0-9-]{1,80}$/;
/** The plan list's own pane. */
const RESERVED_ID = "list";
const HOME_FILE = ".home.json";

const plansDir = () =>
  process.env.T3CODE_PLANS_DIR?.trim() || NodePath.join(NodeOs.homedir(), ".t3", "plans");

const planFile = (id: string) => NodePath.join(plansDir(), `${id}.json`);

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function writeJson(file: string, value: unknown): Promise<void> {
  await NodeFs.mkdir(NodePath.dirname(file), { recursive: true });
  const temporary = `${file}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  await NodeFs.writeFile(temporary, `${JSON.stringify(value, undefined, 2)}\n`);
  await NodeFs.rename(temporary, file);
}

// One server owns the folder, so changes only have to wait for each other inside it.
let last: Promise<unknown> = Promise.resolve();
function inTurn<A>(run: () => Promise<A>): Promise<A> {
  const result = last.then(run, run);
  last = result.catch(() => undefined);
  return result;
}

async function planIds(): Promise<string[]> {
  try {
    const names = await NodeFs.readdir(plansDir());
    return names
      .filter((name) => name.endsWith(".json") && PLAN_ID.test(name.slice(0, -5)))
      .map((name) => name.slice(0, -5))
      .sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

const readPlanFile = async (id: string): Promise<SharedPlan> =>
  JSON.parse(await NodeFs.readFile(planFile(id), "utf8")) as SharedPlan;

/** Every plan, the last changed first. */
export async function listSharedPlans(): Promise<SharedPlan[]> {
  const plans = await Promise.all((await planIds()).map(readPlanFile));
  return plans.sort((left, right) => right.modified.localeCompare(left.modified));
}

/** Changes whenever any plan does, without reading them. */
export async function sharedPlansRevision(): Promise<string> {
  const ids = await planIds();
  const stats = await Promise.all(ids.map((id) => NodeFs.stat(planFile(id))));
  return NodeCrypto.createHash("sha1")
    .update(stats.map((stat, index) => `${ids[index]}:${stat.mtimeMs}:${stat.size}`).join("\n"))
    .digest("hex");
}

/** A plan by its id or its name, or without one the only plan attached to `thread`. */
export async function readSharedPlan(
  idOrName: string | undefined,
  thread?: SharedPlanThread,
): Promise<SharedPlan> {
  const plans = await listSharedPlans();
  const wanted = idOrName?.trim().toLowerCase();
  const attached = attachedPlans(plans, thread);
  const plan =
    wanted === undefined
      ? attached.length === 1
        ? attached[0]
        : undefined
      : (plans.find((entry) => entry.id === wanted) ??
        plans.find((entry) => entry.name.toLowerCase() === wanted));
  if (plan !== undefined) return plan;
  throw new SharedPlanRefusal(
    `${idOrName === undefined ? (attached.length > 1 ? "Several plans are attached to this thread, so this needs `plan`." : "No plan is attached to this thread, so this needs `plan`.") : `There is no plan ${JSON.stringify(idOrName)}.`} Plans: ${plans.map((entry) => `${JSON.stringify(entry.name)} (id ${entry.id})`).join(", ") || "none"}.`,
  );
}

async function freshId(name: string): Promise<string> {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "plan";
  const taken = new Set([...(await planIds()), RESERVED_ID]);
  for (let count = 1; ; count += 1) {
    const id = count === 1 ? base : `${base}-${count}`;
    if (!taken.has(id)) return id;
  }
}

async function createPlan(change: SharedPlanChange, actor: SharedPlanActor): Promise<SharedPlan> {
  const name = (change.name ?? change.plan ?? "").trim();
  if (name === "") throw new SharedPlanRefusal("create_plan needs `name`.");
  const plans = await listSharedPlans();
  if (plans.some((plan) => plan.name.toLowerCase() === name.toLowerCase())) {
    throw new SharedPlanRefusal(`There already is a plan named ${JSON.stringify(name)}.`);
  }
  const now = new Date().toISOString();
  const plan: SharedPlan = {
    id: await freshId(name),
    name,
    description: change.description ?? "",
    created: now,
    modified: now,
    steps: [],
    progress: [],
    threads: actor.thread === undefined ? [] : [actor.thread],
  };
  if (change.notes) plan.notes = change.notes;
  await writeJson(planFile(plan.id), plan);
  return plan;
}

/** Makes one change and returns the plan after it; undefined once a plan is deleted. */
export function changeSharedPlan(
  change: SharedPlanChange,
  actor: SharedPlanActor,
): Promise<SharedPlan | undefined> {
  return inTurn(async () => {
    if (change.action === "create_plan") return createPlan(change, actor);
    const plan = await readSharedPlan(
      change.plan,
      change.action === "attach" ? undefined : actor.thread,
    );
    if (change.action === "delete_plan") {
      if (actor.kind === "thread") {
        throw new SharedPlanRefusal("Only the user deletes plans.");
      }
      await NodeFs.rm(planFile(plan.id));
      return undefined;
    }
    const now = new Date().toISOString();
    applySharedPlanChange(plan, change, actor, now);
    plan.modified = now;
    await writeJson(planFile(plan.id), plan);
    return plan;
  });
}

/** The linked environment whose plans this one uses, or undefined when they are kept here. */
export async function readPlansHome(): Promise<EnvironmentId | undefined> {
  try {
    const stored = JSON.parse(
      await NodeFs.readFile(NodePath.join(plansDir(), HOME_FILE), "utf8"),
    ) as { environmentId?: EnvironmentId };
    return stored.environmentId;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/**
 * The first time an agent here uses another environment's plans, they become the ones its tools
 * use from then on, so later calls need no environmentId. Plans kept here stay the default.
 */
export async function rememberPlansHome(environmentId: EnvironmentId): Promise<void> {
  if ((await planIds()).length > 0 || (await readPlansHome()) === environmentId) return;
  await writeJson(NodePath.join(plansDir(), HOME_FILE), { environmentId });
}
