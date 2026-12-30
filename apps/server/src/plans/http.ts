import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  SharedPlanChangeRequest,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";

import { authenticateRawRouteWithScope } from "../http.ts";
import {
  answerPlanAgent,
  isLocalNetworkHost,
  isSignedPlanThread,
  PLAN_AGENT_PATH,
} from "./planAgent.ts";
import { SharedPlanRefusal } from "./sharedPlan.ts";
import {
  changeSharedPlan,
  listSharedPlans,
  readDeletedSteps,
  sharedPlansRevision,
} from "./sharedPlanStore.ts";

const MAX_BODY_BYTES = 2 * 1024 * 1024;

const decodeRequest = Schema.decodeUnknownEffect(SharedPlanChangeRequest);

const answerErrors = <E, R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  effect.pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
    } as never),
    HttpMiddleware.decompression({ maxDecompressedSize: MAX_BODY_BYTES }),
  );

const allPlans = async () => {
  const revision = await sharedPlansRevision();
  return { revision, plans: await listSharedPlans() };
};

/** `?revision=` is what the client has; its plans are left out when nothing changed since. */
const listRoute = HttpRouter.add(
  "GET",
  "/api/plans",
  answerErrors(
    Effect.gen(function* () {
      yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const known = new URLSearchParams(request.url.split("?", 2)[1] ?? "").get("revision");
      const revision = yield* Effect.promise(sharedPlansRevision);
      if (known === revision) return yield* HttpServerResponse.json({ revision });
      return yield* HttpServerResponse.json(yield* Effect.promise(allPlans));
    }),
  ),
);

const changeRoute = HttpRouter.add(
  "POST",
  "/api/plans",
  answerErrors(
    Effect.gen(function* () {
      yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
      const decoded = yield* decodeRequest(body).pipe(
        Effect.catch((error) => Effect.succeed(String(error))),
      );
      if (typeof decoded === "string") {
        return yield* HttpServerResponse.json({ error: decoded }, { status: 400 });
      }
      const outcome = yield* Effect.promise(async () => {
        try {
          const plan = await changeSharedPlan(decoded.change, {
            kind: "user",
            thread: decoded.thread,
          });
          return { planId: plan?.id };
        } catch (error) {
          if (error instanceof SharedPlanRefusal) return { error: error.message };
          throw error;
        }
      });
      if ("error" in outcome) return yield* HttpServerResponse.json(outcome, { status: 409 });
      const all = yield* Effect.promise(allPlans);
      return yield* HttpServerResponse.json({ ...all, planId: outcome.planId });
    }),
  ),
);

/** The agents' plan tools. The thread and its signature are all a call needs; see planAgent.ts. */
const agentRoute = HttpRouter.add(
  "POST",
  PLAN_AGENT_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { headers } = request;
    const thread = {
      environmentId: EnvironmentId.make(headers["x-t3-environment"] ?? ""),
      threadId: ThreadId.make(headers["x-t3-thread"] ?? ""),
    };
    const allowed =
      isLocalNetworkHost(headers.host ?? "") &&
      (yield* Effect.promise(() => isSignedPlanThread(thread, headers["x-t3-signature"] ?? "")));
    if (!allowed) return HttpServerResponse.empty({ status: 403 });
    const message = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
    return yield* Effect.tryPromise(() => answerPlanAgent(message, thread)).pipe(
      Effect.flatMap((answer) =>
        answer === undefined
          ? Effect.succeed(HttpServerResponse.empty({ status: 202 }))
          : HttpServerResponse.json(answer),
      ),
      Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 400 }))),
    );
  }),
);

/** The steps deleted from the plan with the id `?plan=`. */
const deletedRoute = HttpRouter.add(
  "GET",
  "/api/plans/deleted",
  answerErrors(
    Effect.gen(function* () {
      yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const plan = new URLSearchParams(request.url.split("?", 2)[1] ?? "").get("plan") ?? "";
      const deleted = yield* Effect.promise(() => readDeletedSteps(plan));
      return yield* HttpServerResponse.json({ deleted });
    }),
  ),
);

export const layer = Layer.mergeAll(listRoute, changeRoute, deletedRoute, agentRoute);
