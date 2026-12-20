/// <reference lib="webworker" />
// Holds the speech model and reads the sound, away from the page's own thread.
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import * as ort from "onnxruntime-web/webgpu";

import { Parakeet, SAMPLE_RATE, type ParakeetFiles, type SpeechModel } from "./parakeet";
import { RollingTranscriber } from "./rollingTranscriber";
import type { VoiceWorkerRequest, VoiceWorkerStage, VoiceWorkerUpdate } from "./voiceModeProtocol";

declare const self: DedicatedWorkerGlobalScope;

// Parakeet Ultra, 4-bit (CC BY 4.0), at a fixed revision.
const MODEL_URL =
  "https://huggingface.co/ryusei-46/parakeet-ultra-ONNX-WebGPU/resolve/9c2bb9be4df050e495f0765470fff9335d8a3bd0/";
const FILES = {
  encoder: { path: "int4/encoder.onnx", bytes: 536_722 },
  encoderData: { path: "int4/encoder.onnx.data", bytes: 423_788_544 },
  decoder: { path: "fp32/decoder_joint.onnx", bytes: 72_525_795 },
  vocabulary: { path: "vocab.txt", bytes: 93_939 },
} as const;
const STORE = "t3code-voice-mode-model-1";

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

const got = new Map<string, number>();
const total = Object.values(FILES).reduce((sum, file) => sum + file.bytes, 0);
function progress(path: string, bytes: number) {
  got.set(path, bytes);
  tell({
    type: "loading",
    share: Array.from(got.values()).reduce((sum, value) => sum + value, 0) / total,
  });
}

function counted(body: ReadableStream<Uint8Array>, path: string) {
  let passed = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(part, controller) {
        passed += part.length;
        progress(path, passed);
        controller.enqueue(part);
      },
    }),
  );
}

async function download(path: string): Promise<Response & { body: ReadableStream<Uint8Array> }> {
  const response = await fetch(MODEL_URL + path);
  if (!response.ok || response.body === null) {
    throw new Error(`Could not download the speech model (${path}: ${response.status}).`);
  }
  return response as Response & { body: ReadableStream<Uint8Array> };
}

/** From the browser's own store, where the first visit puts it without holding it in memory. */
async function file({ path, bytes }: { readonly path: string; readonly bytes: number }) {
  let kept: Response | undefined;
  try {
    const store = await caches.open(STORE);
    kept = await store.match(MODEL_URL + path);
    if (kept === undefined) {
      const { body } = await download(path);
      await store.put(MODEL_URL + path, new Response(counted(body, path)));
      kept = await store.match(MODEL_URL + path);
    }
  } catch (error) {
    tell({ type: "note", text: `${path} is not kept in the browser: ${describe(error)}` });
  }
  const body = kept?.body ?? counted((await download(path)).body, path);
  const all = new Uint8Array(bytes);
  let at = 0;
  const reader = body.getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    all.set(part.value, at);
    at += part.value.length;
  }
  if (at !== bytes) {
    // A download that broke off must not be what every later visit finds.
    await caches.delete(STORE).catch(() => false);
    throw new Error(`The speech model is incomplete (${path}: ${at} of ${bytes} bytes).`);
  }
  progress(path, bytes);
  return all;
}

async function load(): Promise<SpeechModel> {
  const [encoder, encoderData, decoder, vocabulary] = await Promise.all([
    file(FILES.encoder),
    file(FILES.encoderData),
    file(FILES.decoder),
    file(FILES.vocabulary),
  ]);
  const files: ParakeetFiles = {
    encoder,
    encoderData,
    decoder,
    vocabulary: new TextDecoder().decode(vocabulary),
  };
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
  const model = await Parakeet.load(ort, files, onGpu, stage);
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
