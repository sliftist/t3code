import type { RollingResult, RollingSettings } from "./rollingTranscriber";

export type VoiceWorkerStage = "encoder" | "decoder" | "first-reading" | "second-reading";

/** A session is the time one input is selected; its words go to that input alone. */
export type VoiceWorkerRequest =
  | { readonly type: "start"; readonly session: number; readonly settings: RollingSettings }
  | { readonly type: "settings"; readonly settings: RollingSettings }
  | { readonly type: "sound"; readonly samples: Float32Array }
  /** With `discard`, what was said and not typed yet is let go. */
  | { readonly type: "stop"; readonly discard: boolean };

export type VoiceWorkerUpdate =
  | { readonly type: "loading"; readonly share: number }
  | { readonly type: "stage"; readonly stage: VoiceWorkerStage }
  | { readonly type: "ready"; readonly processor: string; readonly eightSecondsMs: number }
  | { readonly type: "note"; readonly text: string }
  | { readonly type: "error"; readonly message: string; readonly detail: string }
  | ({ readonly type: "result"; readonly session: number } & RollingResult)
  | { readonly type: "ended"; readonly session: number };
