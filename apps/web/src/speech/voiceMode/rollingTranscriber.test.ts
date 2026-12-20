import { describe, expect, it } from "vite-plus/test";

import { SAMPLE_RATE, type HeardWord, type SpeechModel } from "./parakeet";
import { RollingTranscriber, type RollingSettings } from "./rollingTranscriber";

const CHUNK = SAMPLE_RATE / 10;
const settings: RollingSettings = {
  interval: 0.5,
  stableAge: 1,
  context: 3,
  pause: 1,
  silence: 0.005,
};

/**
 * Sound whose samples carry the number of the word said, so that a model given any stretch of it
 * can tell which words are in there and when.
 */
class FakeModel implements SpeechModel {
  longest = 0;
  readonly saying: (word: number) => string;
  constructor(saying: (word: number) => string = (word) => `w${word}`) {
    this.saying = saying;
  }
  async transcribe(samples: Float32Array) {
    this.longest = Math.max(this.longest, samples.length / SAMPLE_RATE);
    const words: HeardWord[] = [];
    let current: { word: number; start: number; end: number } | undefined;
    const flush = () => {
      if (current !== undefined) words.push({ ...current, text: this.saying(current.word) });
    };
    for (let at = 0; at < samples.length; at += CHUNK) {
      const word = Math.round(samples[at]! * 100);
      if (word === 0) continue;
      if (current?.word === word) {
        current.end = (at + CHUNK) / SAMPLE_RATE;
        continue;
      }
      flush();
      current = { word, start: at / SAMPLE_RATE, end: (at + CHUNK) / SAMPLE_RATE };
    }
    flush();
    return { words, milliseconds: 1 };
  }
}

async function say(words: readonly number[], model: FakeModel) {
  const typed: string[] = [];
  const held: string[] = [];
  const rolling = new RollingTranscriber(model, settings, (result) => {
    if (result.typed !== "") typed.push(result.typed);
    held.push(result.held);
  });
  for (const word of words) {
    // A word lasts 0.4 s.
    for (let i = 0; i < 4; i++) await rolling.add(new Float32Array(CHUNK).fill(word / 100));
  }
  await rolling.finish();
  return { text: typed.join(" "), parts: typed.length, held };
}

describe("RollingTranscriber", () => {
  it("types every word once, in order and while talking goes on", async () => {
    const words = Array.from({ length: 30 }, (_, index) => index + 1);
    const model = new FakeModel();
    const { text, parts, held } = await say(words, model);
    expect(text).toBe(words.map((word) => `w${word}`).join(" "));
    expect(parts).toBeGreaterThan(5);
    expect(held.some((part) => part !== "")).toBe(true);
    // Sound already typed is let go, whatever was said before.
    expect(model.longest).toBeLessThan(6);
  });

  it("ends a passage after a pause and goes on with the next", async () => {
    const { text } = await say([1, 2, 0, 0, 0, 0, 3, 4], new FakeModel());
    expect(text).toBe("w1 w2 w3 w4");
  });

  it("does not type a word again that is heard differently later", async () => {
    let readings = 0;
    const model = new FakeModel((word) => `w${word}${readings++ > 12 ? "x" : ""}`);
    const { text } = await say([1, 2, 3, 4, 5, 6, 7, 8], model);
    expect(text.split(" ").map((word) => word.replace("x", ""))).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((word) => `w${word}`),
    );
  });

  it("reads nothing while it is silent", async () => {
    const { held } = await say([0, 0, 0, 0, 0, 0, 0, 0], new FakeModel());
    expect(held).toEqual([]);
  });
});
