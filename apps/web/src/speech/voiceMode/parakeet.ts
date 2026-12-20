/**
 * Parakeet (TDT) speech recognition on ONNX Runtime Web: sound to features, encoder, greedy
 * decoding, words with their times.
 */
import type { InferenceSession, Tensor, TypedTensor } from "onnxruntime-web";

export const SAMPLE_RATE = 16_000;
const HOP = 160;
const WINDOW = 400;
const FFT = 512;
const MELS = 128;
const LOG_EPS = 2 ** -24;
const ENCODER_STRIDE = 8;
const STEP_SECONDS = (HOP * ENCODER_STRIDE) / SAMPLE_RATE;
const HIDDEN = 640;
const ENCODER_WIDTH = 1024;
const MOST_TOKENS_A_STEP = 10;
/** The encoder is given lengths in these steps, so that the GPU sees few different shapes. */
const FRAMES_STEP = 128;

export interface HeardWord {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface Transcript {
  readonly words: readonly HeardWord[];
  readonly milliseconds: number;
}

export interface SpeechModel {
  transcribe(samples: Float32Array): Promise<Transcript>;
}

const hannWindow = new Float64Array(FFT);
for (let i = 0; i < WINDOW; i++) {
  hannWindow[(FFT - WINDOW) / 2 + i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1));
}
const bitReversed = new Uint16Array(FFT);
for (let i = 0; i < FFT; i++) {
  let reversed = 0;
  for (let bit = 1, from = i; bit < FFT; bit <<= 1, from >>= 1) {
    reversed = (reversed << 1) | (from & 1);
  }
  bitReversed[i] = reversed;
}
const cosines = new Float64Array(FFT / 2);
const sines = new Float64Array(FFT / 2);
for (let i = 0; i < FFT / 2; i++) {
  cosines[i] = Math.cos((2 * Math.PI * i) / FFT);
  sines[i] = -Math.sin((2 * Math.PI * i) / FFT);
}

/** In place, over input already in bit-reversed order. */
function fft(real: Float64Array, imaginary: Float64Array): void {
  for (let size = 2; size <= FFT; size <<= 1) {
    const half = size >> 1;
    const stride = FFT / size;
    for (let start = 0; start < FFT; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const c = cosines[k * stride]!;
        const s = sines[k * stride]!;
        const r = real[b]! * c - imaginary[b]! * s;
        const i = real[b]! * s + imaginary[b]! * c;
        real[b] = real[a]! - r;
        imaginary[b] = imaginary[a]! - i;
        real[a]! += r;
        imaginary[a]! += i;
      }
    }
  }
}

/** The Slaney mel filters the model was trained with, each as its first bin and its weights. */
const melFilters = (() => {
  const linearStep = 200 / 3;
  const logStart = 1000 / linearStep;
  const logStep = Math.log(6.4) / 27;
  const toMel = (hz: number) =>
    hz < 1000 ? hz / linearStep : logStart + Math.log(hz / 1000) / logStep;
  const toHz = (mel: number) =>
    mel < logStart ? mel * linearStep : 1000 * Math.exp(logStep * (mel - logStart));
  const most = toMel(SAMPLE_RATE / 2);
  return Array.from({ length: MELS }, (_, m) => {
    const low = toHz((most * m) / (MELS + 1));
    const middle = toHz((most * (m + 1)) / (MELS + 1));
    const high = toHz((most * (m + 2)) / (MELS + 1));
    let first = -1;
    const weights: number[] = [];
    for (let bin = 0; bin <= FFT / 2; bin++) {
      const hz = (bin * SAMPLE_RATE) / FFT;
      const weight = Math.min((hz - low) / (middle - low), (high - hz) / (high - middle));
      if (weight <= 0) continue;
      if (first < 0) first = bin;
      weights.push((weight * 2) / (high - low));
    }
    return { first: Math.max(first, 0), weights: Float64Array.from(weights) };
  });
})();

/** Log-mel features normalised over the real sound, with silence after it up to a round length. */
function melFeatures(samples: Float32Array) {
  const realFrames = 1 + Math.floor(samples.length / HOP);
  const frames = Math.ceil(realFrames / FRAMES_STEP) * FRAMES_STEP;
  const padded = new Float64Array(FFT / 2 + frames * HOP + FFT);
  for (let i = 0; i < samples.length; i++) {
    padded[FFT / 2 + i] = samples[i]! - (i > 0 ? 0.97 * samples[i - 1]! : 0);
  }
  const features = new Float32Array(MELS * frames);
  const real = new Float64Array(FFT);
  const imaginary = new Float64Array(FFT);
  const power = new Float64Array(FFT / 2 + 1);
  for (let frame = 0; frame < frames; frame++) {
    imaginary.fill(0);
    for (let i = 0; i < FFT; i++) {
      real[bitReversed[i]!] = padded[frame * HOP + i]! * hannWindow[i]!;
    }
    fft(real, imaginary);
    for (let bin = 0; bin <= FFT / 2; bin++) power[bin] = real[bin]! ** 2 + imaginary[bin]! ** 2;
    for (const [m, { first, weights }] of melFilters.entries()) {
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += weights[i]! * power[first + i]!;
      features[m * frames + frame] = Math.log(sum + LOG_EPS);
    }
  }
  for (let m = 0; m < MELS; m++) {
    const row = features.subarray(m * frames, (m + 1) * frames);
    let mean = 0;
    for (let i = 0; i < realFrames; i++) mean += row[i]!;
    mean /= realFrames;
    let spread = 0;
    for (let i = 0; i < realFrames; i++) spread += (row[i]! - mean) ** 2;
    const deviation = Math.sqrt(spread / Math.max(1, realFrames - 1)) + 1e-5;
    for (let i = 0; i < frames; i++) row[i] = (row[i]! - mean) / deviation;
  }
  return { features, frames, realFrames };
}

function largest(values: Float32Array, from: number, to: number): number {
  let best = from;
  for (let i = from + 1; i < to; i++) if (values[i]! > values[best]!) best = i;
  return best;
}

export interface ParakeetFiles {
  readonly encoder: Uint8Array;
  /** The weights; they may read from the disk what is taken out of them. */
  readonly encoderData: Uint8Array;
  readonly decoder: Uint8Array;
  readonly decoderData: Uint8Array;
  readonly vocabulary: string;
}

type Ort = typeof import("onnxruntime-web/webgpu");

export class Parakeet implements SpeechModel {
  private readonly ort: Ort;
  private readonly encoder: InferenceSession;
  private readonly decoder: InferenceSession;
  private readonly pieces: string[] = [];
  private readonly blank: number;
  private turn: Promise<unknown> = Promise.resolve();

  private constructor(
    ort: Ort,
    encoder: InferenceSession,
    decoder: InferenceSession,
    vocabulary: string,
  ) {
    this.ort = ort;
    this.encoder = encoder;
    this.decoder = decoder;
    for (const line of vocabulary.split("\n")) {
      const space = line.lastIndexOf(" ");
      if (space > 0) this.pieces[Number(line.slice(space + 1))] = line.slice(0, space);
    }
    this.blank = this.pieces.indexOf("<blk>");
    if (this.blank < 0) throw new Error("The speech model's vocabulary has no <blk>.");
  }

  static async load(
    ort: Ort,
    files: ParakeetFiles,
    onGpu: boolean,
    stage: (name: "encoder" | "decoder") => void,
  ): Promise<Parakeet> {
    // Memory taken in advance for speed is what a tablet does not have.
    const lean = { enableCpuMemArena: false, enableMemPattern: false } as const;
    stage("encoder");
    const encoder = await ort.InferenceSession.create(files.encoder, {
      executionProviders: [onGpu ? "webgpu" : "wasm"],
      externalData: [{ path: "encoder.onnx.data", data: files.encoderData }],
      graphOptimizationLevel: "all",
      ...lean,
    });
    stage("decoder");
    const decoder = await ort.InferenceSession.create(files.decoder, {
      executionProviders: ["wasm"],
      externalData: [{ path: "decoder.onnx.data", data: files.decoderData }],
      graphOptimizationLevel: "all",
      ...lean,
    });
    return new Parakeet(ort, encoder, decoder, files.vocabulary);
  }

  /** One at a time, as the runtime cannot run a model twice at once. */
  transcribe(samples: Float32Array): Promise<Transcript> {
    const result = this.turn.then(() => this.read(samples));
    this.turn = result.catch(() => undefined);
    return result;
  }

  private async read(samples: Float32Array): Promise<Transcript> {
    const started = performance.now();
    const { features, frames, realFrames } = melFeatures(samples);
    const output = await this.encoder.run({
      audio_signal: new this.ort.Tensor("float32", features, [1, MELS, frames]),
      length: new this.ort.Tensor("int64", BigInt64Array.of(BigInt(frames)), [1]),
    });
    const outputs = output.outputs!;
    const encoded = (await outputs.getData()) as Float32Array;
    const allSteps = outputs.dims[2]!;
    outputs.dispose();
    const steps = Math.min(allSteps, Math.ceil(realFrames / ENCODER_STRIDE));
    const tokens = await this.decode(encoded, steps, allSteps);
    return { words: this.words(tokens), milliseconds: performance.now() - started };
  }

  private async decode(encoded: Float32Array, steps: number, allSteps: number) {
    const { Tensor } = this.ort;
    const tokens: { readonly token: number; readonly step: number }[] = [];
    const one = new Tensor("int32", Int32Array.of(1), [1]);
    const none = (): Tensor => new Tensor("float32", new Float32Array(2 * HIDDEN), [2, 1, HIDDEN]);
    let first = none();
    let second = none();
    let last = this.blank;
    let step = 0;
    let atThisStep = 0;
    const part = new Float32Array(ENCODER_WIDTH);
    while (step < steps) {
      for (let i = 0; i < ENCODER_WIDTH; i++) part[i] = encoded[i * allSteps + step]!;
      const result = await this.decoder.run({
        encoder_outputs: new Tensor("float32", part, [1, ENCODER_WIDTH, 1]),
        targets: new Tensor("int32", Int32Array.of(last), [1, 1]),
        target_length: one,
        input_states_1: first,
        input_states_2: second,
      });
      const scores = (result.outputs as TypedTensor<"float32">).data as Float32Array;
      const tokenCount = this.blank + 1;
      const token = largest(scores, 0, tokenCount);
      let skip = largest(scores, tokenCount, scores.length) - tokenCount;
      if (token !== this.blank) {
        tokens.push({ token, step });
        last = token;
        first = result.output_states_1!;
        second = result.output_states_2!;
        atThisStep++;
      }
      if (skip === 0 && (token === this.blank || atThisStep >= MOST_TOKENS_A_STEP)) skip = 1;
      if (skip > 0) atThisStep = 0;
      step += skip;
    }
    return tokens;
  }

  private words(tokens: readonly { readonly token: number; readonly step: number }[]): HeardWord[] {
    const words: { text: string; start: number; end: number }[] = [];
    for (const { token, step } of tokens) {
      const piece = this.pieces[token] ?? "";
      if (/^<.*>$/.test(piece)) continue;
      const startsWord = piece.startsWith("▁");
      const text = startsWord ? piece.slice(1) : piece;
      const end = (step + 1) * STEP_SECONDS;
      const word = words.at(-1);
      if (startsWord || word === undefined) {
        words.push({ text, start: step * STEP_SECONDS, end });
      } else {
        word.text += text;
        word.end = end;
      }
    }
    return words.filter((word) => word.text !== "");
  }
}
