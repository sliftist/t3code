import {
  AuthOrchestrationOperateScope,
  ModelSelection,
  TrimmedNonEmptyString,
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
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

const SummaryLabRunRequest = Schema.Struct({
  prompt: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  cwd: Schema.optional(TrimmedNonEmptyString),
});

const decodeRequest = Schema.decodeUnknownEffect(SummaryLabRunRequest);

const answerErrors = <E, R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  effect.pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
    } as never),
    HttpMiddleware.decompression({ maxDecompressedSize: MAX_BODY_BYTES }),
  );

const runRoute = HttpRouter.add(
  "POST",
  "/api/summary-lab/run",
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
      const textGeneration = yield* TextGeneration.TextGeneration;
      const startedAt = Date.now();
      const result = yield* textGeneration
        .generateTranscriptionPostProcessing({
          cwd: decoded.cwd ?? process.cwd(),
          prompt: decoded.prompt,
          modelSelection: decoded.modelSelection,
        })
        .pipe(
          Effect.map((output) => ({
            ok: true as const,
            text: output.transcription,
            durationMs: Date.now() - startedAt,
          })),
          Effect.catch((error) =>
            Effect.succeed({
              ok: false as const,
              error: error.detail || error.message || String(error),
              durationMs: Date.now() - startedAt,
            }),
          ),
        );
      if (!result.ok) {
        return yield* HttpServerResponse.json(
          { error: result.error, durationMs: result.durationMs },
          { status: 500 },
        );
      }
      return yield* HttpServerResponse.json({
        text: result.text,
        durationMs: result.durationMs,
      });
    }),
  ),
);

export const layer = Layer.mergeAll(runRoute);
