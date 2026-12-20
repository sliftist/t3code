/// <reference lib="webworker" />
// Holds the speech model and reads the sound, away from the page's own thread.
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import * as ort from "onnxruntime-web/webgpu";

// The decoder's graph alone. Its weights are found by their place in the published file, as the
// runtime copies a model given in one piece three times, which is 200 MB.
import decoderGraphUrl from "./decoderGraph.onnx?url";

import { withModelFiles } from "./modelStore";
import { Parakeet, SAMPLE_RATE, type SpeechModel } from "./parakeet";
import { RollingTranscriber } from "./rollingTranscriber";
import type { VoiceWorkerRequest, VoiceWorkerStage, VoiceWorkerUpdate } from "./voiceModeProtocol";

declare const self: DedicatedWorkerGlobalScope;

// Parakeet Ultra, 4-bit (CC BY 4.0), at a fixed revision.
const REVISION = "9c2bb9be4df050e495f0765470fff9335d8a3bd0";
const modelFile = (path: string, bytes: number) => ({
  url: `https://huggingface.co/ryusei-46/parakeet-ultra-ONNX-WebGPU/resolve/${REVISION}/${path}`,
  name: `${REVISION.slice(0, 8)}-${path.replaceAll("/", "-")}`,
  bytes,
});
const FILES = {
  encoder: modelFile("int4/encoder.onnx", 536_722),
  encoderData: modelFile("int4/encoder.onnx.data", 423_788_544),
  decoderData: modelFile("fp32/decoder_joint.onnx", 72_525_795),
  vocabulary: modelFile("vocab.txt", 93_939),
} as const;

const tell = (update: VoiceWorkerUpdate) => self.postMessage(update);
const stage = (name: VoiceWorkerStage) => tell({ type: "stage", stage: name });
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));
const failed = (error: unknown) =>
  tell({
    type: "error",
    message: describe(error),
    detail: error instanceof Error ? (error.stack ?? "") : "",
  });

self.addEventListener("error", (event) => failed(event.error ?? event.message));
self.addEventListener("unhandledrejection", (event) => failed(event.reason));

async function load(): Promise<SpeechModel> {
  // Where the first version kept the model; gives its 500 MB back.
  await caches.delete("t3code-voice-mode-model-1");
  const gpu = (navigator as { gpu?: { requestAdapter(options: object): Promise<unknown> } }).gpu;
  const adapter = (await gpu?.requestAdapter({ powerPreference: "high-performance" })) as
    | { readonly info?: { readonly vendor?: string; readonly architecture?: string } }
    | null
    | undefined;
  const onGpu = adapter !== null && adapter !== undefined;
  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(8, navigator.hardwareConcurrency || 1)
    : 1;
  const graph = await fetch(decoderGraphUrl);
  if (!graph.ok)
    throw new Error(`Could not load the speech model's description (${graph.status}).`);
  const decoder = new Uint8Array(await graph.arrayBuffer());
  const model = await withModelFiles(
    FILES,
    (share) => tell({ type: "loading", share }),
    (files) =>
      Parakeet.load(
        ort,
        {
          encoder: files.encoder.readAll(),
          encoderData: files.encoderData.lazy,
          decoder,
          decoderData: files.decoderData.lazy,
          vocabulary: new TextDecoder().decode(files.vocabulary.readAll()),
        },
        onGpu,
        stage,
      ),
  );
  if (onGpu) {
    const device = (await ort.env.webgpu.device) as unknown as
      | { readonly lost: Promise<{ readonly message: string }> }
      | undefined;
    void device?.lost.then((info) =>
      failed(new Error(`The graphics processor was lost: ${info.message}`)),
    );
  }
  stage("first-reading");
  await model.transcribe(new Float32Array(SAMPLE_RATE * 3));
  stage("second-reading");
  const { milliseconds } = await model.transcribe(new Float32Array(SAMPLE_RATE * 8));
  tell({
    type: "ready",
    processor: onGpu
      ? [adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(" ") || "GPU"
      : "CPU",
    eightSecondsMs: milliseconds,
  });
  return model;
}

const loading = load();
// Told once; the sound given meanwhile waits for the same promise.
loading.catch(failed);
const model: SpeechModel = {
  transcribe: async (samples) => (await loading).transcribe(samples),
};

let current: { readonly session: number; readonly transcriber: RollingTranscriber } | undefined;

self.addEventListener("message", ({ data }: MessageEvent<VoiceWorkerRequest>) => {
  switch (data.type) {
    case "start": {
      const { session } = data;
      current = {
        session,
        transcriber: new RollingTranscriber(model, data.settings, (result) =>
          tell({ type: "result", session, ...result }),
        ),
      };
      return;
    }
    case "settings":
      if (current !== undefined) current.transcriber.settings = data.settings;
      return;
    case "sound":
      current?.transcriber.add(data.samples).catch(failed);
      return;
    case "stop": {
      const ending = current;
      current = undefined;
      if (ending === undefined || data.discard) return;
      ending.transcriber
        .finish()
        .then(() => tell({ type: "ended", session: ending.session }))
        .catch(failed);
    }
  }
});
