/**
 * Real-time typing from a recogniser that reads whole stretches of sound: the last seconds are read
 * again and again; a word is typed once it is old enough not to change any more, and whatever lies
 * before the end of the last typed word counts as typed, however it is heard later.
 */
import { SAMPLE_RATE, type SpeechModel } from "./parakeet";

export interface RollingSettings {
  /** Seconds of new sound between two readings. */
  readonly interval: number;
  /** A word this many seconds old is typed. */
  readonly stableAge: number;
  /** Seconds of typed sound kept before the new sound, so that the model hears the context. */
  readonly context: number;
  /** This many seconds of silence end the passage: everything is typed. */
  readonly pause: number;
  /** Below this loudness (root mean square) it is silence. */
  readonly silence: number;
}

export interface RollingResult {
  /** Words that are final, to be added to the text. */
  readonly typed: string;
  /** Words heard after them, which can still change. */
  readonly held: string;
  readonly soundSeconds: number;
  readonly milliseconds: number;
}

const MOST_SECONDS = 20;
const KEPT_BEFORE_SPEECH_SECONDS = 0.4;
const KEPT_AFTER_NOISE_SECONDS = 1.6;
/**
 * Noise without words for this long is no speech. Before the first word it takes longer to say so:
 * the model often hears a quiet start only with what follows it.
 */
const MOST_BEFORE_WORDS_SECONDS = 8;
const MOST_AFTER_WORDS_SECONDS = 4;
/** The same word twice within this time is one word read twice. */
const REPEAT_SECONDS = 5;

export function loudness(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, samples.length));
}

const secondsOf = (samples: Float32Array) => samples.length / SAMPLE_RATE;
const plain = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export class RollingTranscriber {
  settings: RollingSettings;
  private readonly model: SpeechModel;
  private readonly onResult: (result: RollingResult) => void;
  private readonly queue: Float32Array[] = [];
  private busy = false;
  private ending = false;
  private now = 0;
  private lastTyped = { text: "", end: -Infinity };

  private chunks: Float32Array[] = [];
  private startsAt = 0;
  private typedUntil = 0;
  private speaking = false;
  private quietSeconds = 0;
  private unreadSeconds = 0;
  private heldCount = 0;

  constructor(
    model: SpeechModel,
    settings: RollingSettings,
    onResult: (result: RollingResult) => void,
  ) {
    this.model = model;
    this.settings = settings;
    this.onResult = onResult;
  }

  add(samples: Float32Array): Promise<void> {
    this.queue.push(samples);
    return this.work();
  }

  /** Types everything said so far. */
  finish(): Promise<void> {
    this.ending = true;
    return this.work();
  }

  private startPassage(kept: Float32Array[] = []): void {
    this.chunks = kept;
    this.startsAt = this.now - kept.reduce((sum, chunk) => sum + secondsOf(chunk), 0);
    this.typedUntil = 0;
    this.speaking = false;
    this.quietSeconds = 0;
    this.unreadSeconds = 0;
    this.heldCount = 0;
  }

  private async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length > 0 || this.ending) {
        await this.waitingSound();
        for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
          this.take(next);
          if (this.speaking && this.quietSeconds >= this.settings.pause) await this.endPassage();
        }
        if (this.ending) {
          this.ending = false;
          if (this.speaking) await this.endPassage();
        } else if (this.speaking && this.unreadSeconds >= this.settings.interval) {
          // Nothing but silence since a reading that typed everything leaves nothing to read.
          if (this.heldCount > 0 || this.quietSeconds < this.unreadSeconds) await this.read(false);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * Sound that came while the model worked is still on its way in. Letting all of it arrive makes
   * the next reading go up to now, so a slow device skips readings in place of falling behind.
   */
  private async waitingSound(): Promise<void> {
    let before: number;
    do {
      before = this.queue.length;
      await new Promise((resolve) => setTimeout(resolve, 4));
    } while (this.queue.length > before);
  }

  private take(samples: Float32Array): void {
    const seconds = secondsOf(samples);
    const quiet = loudness(samples) < this.settings.silence;
    this.chunks.push(samples);
    this.now += seconds;
    this.unreadSeconds += seconds;
    this.quietSeconds = quiet ? this.quietSeconds + seconds : 0;
    if (!quiet) this.speaking = true;
    this.keep(this.speaking ? MOST_SECONDS : KEPT_BEFORE_SPEECH_SECONDS);
  }

  /** Lets go of the oldest sound, leaving the newest `seconds`. */
  private keep(seconds: number): void {
    while (this.chunks.length > 1 && this.now - this.startsAt > seconds + 1e-6) {
      this.startsAt += secondsOf(this.chunks.shift()!);
    }
  }

  private async endPassage(): Promise<void> {
    await this.read(true);
    this.startPassage();
  }

  private async read(final: boolean): Promise<void> {
    const sound = new Float32Array(this.chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let at = 0;
    for (const chunk of this.chunks) {
      sound.set(chunk, at);
      at += chunk.length;
    }
    this.unreadSeconds = 0;
    const { words, milliseconds } = await this.model.transcribe(sound);
    const soundSeconds = secondsOf(sound);
    const endsAt = this.startsAt + soundSeconds;
    const oldEnough = final ? Infinity : endsAt - this.settings.stableAge;
    const typed: string[] = [];
    const held: string[] = [];
    for (const word of words) {
      const start = this.startsAt + word.start;
      const end = this.startsAt + word.end;
      if ((start + end) / 2 <= this.typedUntil) continue;
      if (end > oldEnough || held.length > 0) {
        held.push(word.text);
        continue;
      }
      const text = plain(word.text);
      const repeated =
        text !== "" && text === this.lastTyped.text && end - this.lastTyped.end < REPEAT_SECONDS;
      this.typedUntil = end;
      if (repeated) continue;
      if (text !== "") this.lastTyped = { text, end };
      typed.push(word.text);
    }
    this.heldCount = held.length;
    this.onResult({ typed: typed.join(" "), held: held.join(" "), soundSeconds, milliseconds });
    if (final) return;

    const wordlessSeconds = soundSeconds - (words.at(-1)?.end ?? 0);
    if (
      wordlessSeconds > (words.length === 0 ? MOST_BEFORE_WORDS_SECONDS : MOST_AFTER_WORDS_SECONDS)
    ) {
      // The newest sound may be the start of a word.
      this.keep(KEPT_AFTER_NOISE_SECONDS);
      this.startPassage(this.chunks);
      return;
    }
    if (this.typedUntil > 0) this.keep(this.now - (this.typedUntil - this.settings.context));
  }
}
