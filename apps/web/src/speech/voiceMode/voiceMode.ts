/**
 * Voice mode: while it is on, the message inputs take no keyboard. Touching one selects its pane,
 * and what is said is typed there until it is touched again or another one is.
 */
import { useSyncExternalStore } from "react";

import { toastManager } from "../../components/ui/toast";
import workletUrl from "../pcmWorklet.ts?worker&url";
import { loudness, type RollingSettings } from "./rollingTranscriber";
import type { VoiceWorkerRequest, VoiceWorkerStage, VoiceWorkerUpdate } from "./voiceModeProtocol";

export interface VoiceModeSettings extends RollingSettings {
  /** The browser turns a quiet voice up. */
  readonly autoGain: boolean;
  readonly noiseSuppression: boolean;
}

export type VoiceModePhase =
  | "off"
  | "insecure"
  | "microphone"
  | "loading"
  | VoiceWorkerStage
  | "ready"
  | "failed";

export interface VoiceModeState {
  readonly phase: VoiceModePhase;
  readonly phaseSince: number;
  /** How much of the model is here, 0 to 1, while it loads. */
  readonly share: number;
  readonly error: string | null;
  readonly selected: string | null;
  /** Words heard for the selected input that can still change. */
  readonly held: string;
  readonly settings: VoiceModeSettings;
  readonly processor: string | null;
  readonly lastReading: {
    readonly soundSeconds: number;
    readonly milliseconds: number;
  } | null;
  readonly log: readonly string[];
  /** What voice mode was doing when the browser ended this tab. */
  readonly crashedDuring: VoiceModePhase | null;
}

const SETTINGS_KEY = "t3code:voice-mode-settings:v1";
const SLOW_KEY = "t3code:voice-mode-slow:v1";
const MOST_LOG_LINES = 100;
/** A device that takes longer than this for 8 seconds of sound gets less of it to read again. */
const SLOW_MS = 2_000;

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage the setting lasts for this visit.
  }
}

function defaultSettings(): VoiceModeSettings {
  return {
    interval: 0.5,
    stableAge: 1.5,
    context: readJson(SLOW_KEY) === true ? 2 : 7,
    pause: 1.2,
    silence: 0.005,
    autoGain: true,
    noiseSuppression: false,
  };
}

/** Only what was changed by hand, so that the rest follows the defaults. */
function changedSettings(): Partial<VoiceModeSettings> {
  const stored = readJson(SETTINGS_KEY);
  if (typeof stored !== "object" || stored === null) return {};
  const defaults = defaultSettings();
  return Object.fromEntries(
    Object.entries(stored).filter(
      ([key, value]) =>
        key in defaults && typeof value === typeof defaults[key as keyof VoiceModeSettings],
    ),
  );
}

/**
 * Kept in the tab, where it outlives a crash and nothing else: a page that is closed or reloaded
 * takes it away itself.
 */
const DOING_KEY = "t3code:voice-mode-doing:v1";
const crash = (() => {
  try {
    const stored = JSON.parse(sessionStorage.getItem(DOING_KEY) ?? "null") as {
      readonly phase: VoiceModePhase;
      readonly log: readonly string[];
    } | null;
    sessionStorage.removeItem(DOING_KEY);
    return stored;
  } catch {
    return null;
  }
})();

function remember(doing: Pick<VoiceModeState, "phase" | "log"> | null): void {
  try {
    if (doing === null) sessionStorage.removeItem(DOING_KEY);
    else sessionStorage.setItem(DOING_KEY, JSON.stringify(doing));
  } catch {
    // Without storage a crash goes unexplained.
  }
}
window.addEventListener("pagehide", () => remember(null));

let state: VoiceModeState = {
  phase: crash === null ? "off" : "failed",
  phaseSince: 0,
  share: 0,
  error: null,
  selected: null,
  held: "",
  settings: { ...defaultSettings(), ...changedSettings() },
  processor: null,
  lastReading: null,
  log: crash === null ? [] : [...crash.log, "The browser ended the tab here."],
  crashedDuring: crash?.phase ?? null,
};
let level = 0;
const listeners = new Set<() => void>();
const levelListeners = new Set<() => void>();

const targets = new Map<string, (text: string) => boolean>();
/** Where each session's words go. One that is let go of no longer types. */
const sessions = new Map<number, { readonly target: string; waiting: string }>();
let session = 0;
/** Kept while voice mode is off, as loading the model takes a slow device many seconds. */
let worker: Worker | undefined;
let workerPhase: VoiceModePhase = "loading";
let microphone: { readonly stream: MediaStream; readonly context: AudioContext } | undefined;
let wakeLock: WakeLockSentinel | undefined;
/** Changes whenever voice mode is switched, so that a slow start that was cancelled stops. */
let generation = 0;

function update(changes: Partial<VoiceModeState>): void {
  state = { ...state, ...changes };
  for (const listener of listeners) listener();
}

function log(text: string): void {
  const time = new Date().toLocaleTimeString();
  update({ log: [...state.log, `${time} ${text}`].slice(-MOST_LOG_LINES) });
}

function enter(phase: VoiceModePhase): void {
  log(phase);
  update({ phase, phaseSince: Date.now() });
  remember(isOn(phase) ? { phase, log: state.log } : null);
}

const send = (request: VoiceWorkerRequest, transfer: Transferable[] = []) =>
  worker?.postMessage(request, transfer);

function fail(message: string, detail = ""): void {
  log(`${message} ${detail}`);
  stop();
  remember(null);
  worker?.terminate();
  worker = undefined;
  sessions.clear();
  update({ phase: "failed", phaseSince: Date.now(), error: message });
  toastManager.add({ type: "error", title: message });
}

function releaseMicrophone(): void {
  for (const track of microphone?.stream.getTracks() ?? []) track.stop();
  void microphone?.context.close();
  microphone = undefined;
  level = 0;
  for (const listener of levelListeners) listener();
}

function stop(): void {
  generation += 1;
  // What was said last is still typed.
  select(null);
  releaseMicrophone();
  void wakeLock?.release().catch(() => undefined);
  wakeLock = undefined;
}

async function openMicrophone(): Promise<void> {
  const opened = generation;
  const { autoGain, noiseSuppression } = state.settings;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      autoGainControl: autoGain,
      noiseSuppression,
      echoCancellation: false,
    },
  });
  if (opened !== generation) {
    for (const track of stream.getTracks()) track.stop();
    return;
  }
  releaseMicrophone();
  const context = new AudioContext();
  microphone = { stream, context };
  await context.audioWorklet.addModule(workletUrl);
  if (microphone?.context !== context) return;
  const node = new AudioWorkletNode(context, "t3-pcm-capture", { channelCount: 1 });
  node.port.onmessage = ({ data }: MessageEvent<Float32Array<ArrayBuffer> | number | string>) => {
    if (!(data instanceof Float32Array)) return;
    level = loudness(data);
    for (const listener of levelListeners) listener();
    if (state.selected !== null) send({ type: "sound", samples: data }, [data.buffer]);
  };
  node.onprocessorerror = () => fail("Microphone processing failed.");
  for (const track of stream.getTracks()) {
    track.addEventListener("ended", () => {
      if (microphone?.context === context) fail("The microphone disconnected.");
    });
  }
  context.createMediaStreamSource(stream).connect(node);
  // The processor gives out silence, which keeps the sound graph running.
  node.connect(context.destination);
  await context.resume();
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
  node.port.postMessage("start");
}

function type(id: number, text: string): void {
  const entry = sessions.get(id);
  if (entry === undefined) return;
  const all = [entry.waiting, text].filter((part) => part !== "").join(" ");
  // An input that cannot take text right now gets it with the next words.
  entry.waiting = all === "" || targets.get(entry.target)?.(all) === true ? "" : all;
}

function onWorkerUpdate(data: VoiceWorkerUpdate): void {
  switch (data.type) {
    case "loading":
      // A step of a percent is all that can be seen.
      if (Math.floor(data.share * 100) !== Math.floor(state.share * 100)) {
        update({ share: data.share });
      }
      return;
    case "stage":
      workerPhase = data.stage;
      if (isOn(state.phase)) enter(workerPhase);
      return;
    case "note":
      log(data.text);
      return;
    case "error":
      fail(data.message, data.detail);
      return;
    case "ready": {
      log(`${data.processor}: 8 s of sound in ${Math.round(data.eightSecondsMs)} ms`);
      writeJson(SLOW_KEY, data.eightSecondsMs > SLOW_MS);
      update({ processor: data.processor });
      applySettings();
      workerPhase = "ready";
      if (isOn(state.phase)) enter(workerPhase);
      return;
    }
    case "result":
      type(data.session, data.typed);
      update({
        lastReading: { soundSeconds: data.soundSeconds, milliseconds: data.milliseconds },
        ...(data.session === session && state.selected !== null ? { held: data.held } : {}),
      });
      return;
    case "ended":
      sessions.delete(data.session);
  }
}

function applySettings(): void {
  const settings = { ...defaultSettings(), ...changedSettings() };
  update({ settings });
  send({ type: "settings", settings });
}

async function start(): Promise<void> {
  stop();
  const started = generation;
  update({ error: null, crashedDuring: null });
  if (!window.isSecureContext || navigator.mediaDevices === undefined) {
    enter("insecure");
    return;
  }
  enter("microphone");
  try {
    await openMicrophone();
    if (started !== generation) return;
    const lock = await navigator.wakeLock?.request("screen").catch(() => undefined);
    if (started !== generation) {
      void lock?.release();
      return;
    }
    wakeLock = lock;
    if (worker !== undefined) {
      enter(workerPhase);
      return;
    }
    update({ share: 0, processor: null, lastReading: null });
    workerPhase = "loading";
    enter(workerPhase);
    const created = new Worker(new URL("./voiceMode.worker.ts", import.meta.url), {
      type: "module",
    });
    worker = created;
    created.addEventListener("message", ({ data }: MessageEvent<VoiceWorkerUpdate>) => {
      if (worker === created) onWorkerUpdate(data);
    });
    created.addEventListener("error", (event) => {
      if (worker === created) fail(event.message || "The speech model could not be started.");
    });
    // Selected while the browser still asked for the microphone.
    if (state.selected !== null) select(state.selected, true);
  } catch (error) {
    if (started === generation) fail(error instanceof Error ? error.message : String(error));
  }
}

export function toggleVoiceMode(): void {
  if (isOn(state.phase)) {
    stop();
    enter("off");
  } else if (state.phase === "insecure") {
    enter("off");
  } else {
    void start();
  }
}

export function isOn(phase: VoiceModePhase): boolean {
  return phase !== "off" && phase !== "insecure" && phase !== "failed";
}

function select(target: string | null, discard = false): void {
  if (state.selected !== null) send({ type: "stop", discard });
  update({ selected: target, held: "" });
  if (target === null) return;
  session += 1;
  sessions.set(session, { target, waiting: "" });
  send({ type: "start", session, settings: state.settings });
}

/** Voice types into this input from now on. Only ever selects: another click on it changes nothing. */
export function selectVoiceTarget(target: string): void {
  if (isOn(state.phase) && state.selected !== target) select(target);
}

/** An input that can be typed into by voice, for as long as it is shown. */
export function registerVoiceTarget(target: string, insert: (text: string) => boolean): () => void {
  targets.set(target, insert);
  return () => {
    targets.delete(target);
    if (state.selected === target) select(null);
  };
}

/**
 * Before the input's message is sent: the words that could still change go into it as they are, and
 * listening starts anew, so that none of them turn up in the next message.
 */
export function settleVoiceTarget(target: string): void {
  if (state.selected !== target) return;
  type(session, state.held);
  sessions.delete(session);
  select(target, true);
}

export function changeVoiceModeSettings(changes: Partial<VoiceModeSettings>): void {
  writeJson(SETTINGS_KEY, { ...changedSettings(), ...changes });
  applySettings();
  if (
    microphone !== undefined &&
    (changes.autoGain !== undefined || changes.noiseSuppression !== undefined)
  ) {
    openMicrophone().catch((error: unknown) =>
      fail(error instanceof Error ? error.message : String(error)),
    );
  }
}

export function resetVoiceModeSettings(): void {
  const { autoGain, noiseSuppression } = state.settings;
  writeJson(SETTINGS_KEY, {});
  applySettings();
  const now = state.settings;
  if (now.autoGain === autoGain && now.noiseSuppression === noiseSuppression) return;
  if (microphone !== undefined) void openMicrophone().catch((error) => fail(String(error)));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function subscribeLevel(listener: () => void): () => void {
  levelListeners.add(listener);
  return () => levelListeners.delete(listener);
}

export function useVoiceMode(): VoiceModeState {
  return useSyncExternalStore(subscribe, () => state);
}

export function useVoiceModeOn(): boolean {
  return useSyncExternalStore(subscribe, () => isOn(state.phase));
}

export function useVoiceTargetSelected(target: string): boolean {
  return useSyncExternalStore(subscribe, () => state.selected === target);
}

/** How loud the microphone is now, as the silence threshold measures it. */
export function useVoiceLevel(): number {
  return useSyncExternalStore(subscribeLevel, () => level);
}
