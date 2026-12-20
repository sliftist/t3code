import { T, useGT, Var } from "gt-react";
import { MicIcon, MicOffIcon, SlidersHorizontalIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import {
  changeVoiceModeSettings,
  isOn,
  resetVoiceModeSettings,
  toggleVoiceMode,
  useVoiceLevel,
  useVoiceMode,
  useVoiceTargetSelected,
  type VoiceModePhase,
  type VoiceModeSettings,
} from "../../speech/voiceMode/voiceMode";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";

/** Seconds since `since`, counting while `running`. */
function useSecondsSince(since: number, running: boolean): number {
  const [now, setNow] = useState(since);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock for how long a loading step takes
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [running]);
  return Math.max(0, Math.round((now - since) / 1_000));
}

function useVoiceModeText(): { readonly title: string; readonly detail: string } {
  const gt = useGT();
  const { phase, phaseSince, share, selected, error, crashedDuring } = useVoiceMode();
  const preparing = isOn(phase) && phase !== "ready" && phase !== "loading";
  const seconds = useSecondsSince(phaseSince, preparing);
  if (phase === "off" || phase === "insecure") {
    return { title: gt`Voice input is off`, detail: gt`Tap to type by talking` };
  }
  const steps: Readonly<Record<Exclude<VoiceModePhase, "off" | "insecure" | "failed">, string>> = {
    microphone: gt`Waiting for the microphone`,
    loading: gt`Loading the speech model, ${{ percent: Math.floor(share * 100) }}%`,
    encoder: gt`Preparing the speech model (1 of 4)`,
    decoder: gt`Preparing the speech model (2 of 4)`,
    "first-reading": gt`Preparing the speech model (3 of 4)`,
    "second-reading": gt`Preparing the speech model (4 of 4)`,
    ready: selected === null ? gt`Tap a message input to talk into it` : gt`Listening`,
  };
  if (phase === "failed") {
    return crashedDuring === null || !isOn(crashedDuring)
      ? { title: gt`Voice input failed. Tap to try again`, detail: error ?? "" }
      : {
          title: gt`Voice input crashed the page. Tap to try again`,
          detail: gt`It happened at: ${{ step: steps[crashedDuring as keyof typeof steps] }}`,
        };
  }
  return {
    title: gt`Voice input is on`,
    detail: preparing && seconds > 2 ? `${steps[phase]}, ${seconds} s` : steps[phase],
  };
}

function VoiceModeIcon({ className }: { readonly className?: string }) {
  const { phase } = useVoiceMode();
  if (isOn(phase) && phase !== "ready") return <Spinner className={className} aria-hidden />;
  const Icon = isOn(phase) ? MicIcon : MicOffIcon;
  return <Icon className={className} aria-hidden />;
}

const toggleClassName = (phase: VoiceModePhase) =>
  cn(
    "flex cursor-pointer select-none items-center justify-center rounded-2xl border transition-colors",
    isOn(phase)
      ? "border-primary bg-primary text-primary-foreground"
      : phase === "failed"
        ? "border-destructive/60 bg-destructive/10 text-foreground"
        : "border-border bg-secondary/60 text-foreground hover:bg-secondary",
  );

/** Switches voice input, as large as the message input above it. */
export function VoiceModeBar() {
  const { phase } = useVoiceMode();
  const { title, detail } = useVoiceModeText();
  return (
    <div className="pointer-events-auto flex min-h-28 items-stretch gap-2 pt-2">
      <button
        type="button"
        aria-pressed={isOn(phase)}
        onClick={toggleVoiceMode}
        className={cn(toggleClassName(phase), "min-w-0 flex-1 gap-4 px-4 py-3 text-left")}
      >
        <VoiceModeIcon className="size-9 shrink-0" />
        <span className="flex min-w-0 flex-col">
          <span className="text-lg font-semibold">{title}</span>
          <span className="wrap-anywhere text-sm opacity-80">{detail}</span>
        </span>
      </button>
      <VoiceModeSettingsButton className="w-16 rounded-2xl" side="top" />
    </div>
  );
}

/** The same switch in the strip that stands in for the collapsed main pane. */
export function VoiceModeStrip() {
  const { phase } = useVoiceMode();
  const { title, detail } = useVoiceModeText();
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-1.5 px-1 pb-2">
      <button
        type="button"
        aria-pressed={isOn(phase)}
        aria-label={title}
        title={`${title}. ${detail}`}
        onClick={toggleVoiceMode}
        className={cn(toggleClassName(phase), "min-h-40 w-full flex-1 flex-col gap-3 py-3")}
      >
        <VoiceModeIcon className="size-6 shrink-0" />
        {/* Read from the bottom up, as on the back of a book. */}
        <span className="flex min-h-0 rotate-180 flex-col gap-0.5 text-left [writing-mode:vertical-rl]">
          <span className="truncate text-sm font-semibold">{title}</span>
          <span className="truncate text-xs opacity-80">{detail}</span>
        </span>
      </button>
      <VoiceModeSettingsButton className="h-14 w-full rounded-xl" side="right" />
    </div>
  );
}

function VoiceModeSettingsButton({
  className,
  side,
}: {
  readonly className: string;
  readonly side: "top" | "right";
}) {
  const gt = useGT();
  return (
    <Popover>
      <PopoverTrigger
        aria-label={gt`Voice input settings`}
        className={cn(
          "grid shrink-0 cursor-pointer place-items-center border border-border bg-secondary/60 hover:bg-secondary",
          className,
        )}
      >
        <SlidersHorizontalIcon className="size-5" aria-hidden />
      </PopoverTrigger>
      <PopoverPopup side={side} align="end" width="lg" touchBackdrop>
        <VoiceModeSettingsPanel />
      </PopoverPopup>
    </Popover>
  );
}

type NumberSetting = {
  [Key in keyof VoiceModeSettings]: VoiceModeSettings[Key] extends number ? Key : never;
}[keyof VoiceModeSettings];

const seconds = (value: number) => `${value.toFixed(1)} s`;
// Loudness is heard by ratios, so the slider moves over its logarithm.
const decibels = (value: number) => 20 * Math.log10(Math.max(value, 1e-5));
const QUIETEST_DB = -70;
const LOUDEST_DB = -10;

function VoiceModeSettingsPanel() {
  const gt = useGT();
  const { settings, processor, lastReading, log, error } = useVoiceMode();
  const slide = (setting: NumberSetting, value: number) =>
    changeVoiceModeSettings({ [setting]: value });
  return (
    <div className="flex flex-col gap-4 text-sm">
      <PopoverTitle>
        <T>Voice input settings</T>
      </PopoverTitle>
      <Slider
        label={gt`Microphone threshold`}
        hint={gt`Anything quieter than this counts as silence. Set it just above the bar while you are not talking.`}
        value={decibels(settings.silence)}
        shown={`${Math.round(decibels(settings.silence))} dB`}
        min={QUIETEST_DB}
        max={LOUDEST_DB}
        step={1}
        onChange={(value) => slide("silence", 10 ** (value / 20))}
      >
        <LevelBar threshold={settings.silence} />
      </Slider>
      <Slider
        label={gt`Read again every`}
        hint={gt`Shorter shows words sooner and needs a faster device.`}
        value={settings.interval}
        shown={seconds(settings.interval)}
        min={0.2}
        max={3}
        step={0.1}
        onChange={(value) => slide("interval", value)}
      />
      <Slider
        label={gt`Type a word after`}
        hint={gt`Until then it is shown in grey and can still be corrected.`}
        value={settings.stableAge}
        shown={seconds(settings.stableAge)}
        min={0.3}
        max={5}
        step={0.1}
        onChange={(value) => slide("stableAge", value)}
      />
      <Slider
        label={gt`Earlier sound kept`}
        hint={gt`More helps the model understand. Less is faster.`}
        value={settings.context}
        shown={seconds(settings.context)}
        min={0}
        max={14}
        step={0.5}
        onChange={(value) => slide("context", value)}
      />
      <Slider
        label={gt`Pause that ends a passage`}
        hint={gt`After this much silence all words are typed.`}
        value={settings.pause}
        shown={seconds(settings.pause)}
        min={0.3}
        max={4}
        step={0.1}
        onChange={(value) => slide("pause", value)}
      />
      <label className="flex items-center justify-between gap-3">
        <T>Turn up a quiet voice</T>
        <Switch
          checked={settings.autoGain}
          onCheckedChange={(autoGain) => changeVoiceModeSettings({ autoGain })}
        />
      </label>
      <label className="flex items-center justify-between gap-3">
        <T>Remove background noise</T>
        <Switch
          checked={settings.noiseSuppression}
          onCheckedChange={(noiseSuppression) => changeVoiceModeSettings({ noiseSuppression })}
        />
      </label>
      <div className="flex flex-col gap-1 text-xs text-muted-foreground tabular-nums">
        {processor === null ? null : <span>{gt`Runs on this device: ${{ name: processor }}`}</span>}
        {lastReading === null ? null : (
          <span>
            {gt`Last reading: ${{ sound: lastReading.soundSeconds.toFixed(1) }} s of sound in ${{ time: (lastReading.milliseconds / 1_000).toFixed(2) }} s`}
          </span>
        )}
        {error === null ? null : <span className="wrap-anywhere text-destructive">{error}</span>}
      </div>
      {log.length === 0 ? null : (
        <details className="text-xs">
          <summary className="min-h-6 cursor-pointer">
            <T>Log</T>
          </summary>
          <pre className="max-h-48 overflow-auto wrap-anywhere whitespace-pre-wrap select-text">
            {log.join("\n")}
          </pre>
        </details>
      )}
      <Button type="button" size="sm" variant="outline" onClick={resetVoiceModeSettings}>
        <T>Reset to defaults</T>
      </Button>
    </div>
  );
}

function Slider({
  label,
  hint,
  shown,
  value,
  min,
  max,
  step,
  onChange,
  children,
}: {
  readonly label: string;
  readonly hint: string;
  readonly shown: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly onChange: (value: number) => void;
  readonly children?: ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="flex justify-between gap-3 font-medium">
        {label}
        <span className="tabular-nums">{shown}</span>
      </span>
      {children}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        className="h-7 w-full cursor-pointer accent-primary"
      />
      <span className="text-xs text-muted-foreground">{hint}</span>
    </label>
  );
}

/** The microphone now, on the same scale as the slider under it. */
function LevelBar({ threshold }: { readonly threshold: number }) {
  const level = useVoiceLevel();
  const share = (decibels(level) - QUIETEST_DB) / (LOUDEST_DB - QUIETEST_DB);
  return (
    <span className="block h-2 overflow-hidden rounded-full bg-secondary" aria-hidden>
      <span
        className={cn(
          "block h-full rounded-full",
          level >= threshold ? "bg-success" : "bg-muted-foreground/50",
        )}
        style={{ width: `${Math.min(1, Math.max(0, share)) * 100}%` }}
      />
    </span>
  );
}

/** Under the text of the input that is being talked into: the words that can still change. */
export function VoiceHeldText({ target }: { readonly target: string }) {
  const gt = useGT();
  const selected = useVoiceTargetSelected(target);
  const { held, phase } = useVoiceMode();
  if (!selected) return null;
  return (
    <p aria-live="polite" className="wrap-anywhere pt-1 text-sm text-muted-foreground italic">
      {held !== "" ? held : phase === "ready" ? gt`Listening…` : gt`Listening, words come soon…`}
    </p>
  );
}

/** Marks the whole pane whose input is being talked into. */
export function VoiceTargetFrame({ target }: { readonly target: string }) {
  if (!useVoiceTargetSelected(target)) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-40 bg-primary/6 ring-4 ring-primary ring-inset"
    />
  );
}

const CHROME_FLAG = "chrome://flags/#unsafely-treat-insecure-origin-as-secure";

/** What to do where the browser gives this address no microphone. */
export function VoiceModeInsecureDialog() {
  const { phase } = useVoiceMode();
  if (phase !== "insecure") return null;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : toggleVoiceMode())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Chrome does not give this address the microphone yet</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3 text-sm">
          <p>
            <T>Do this once on this device:</T>
          </p>
          <ol className="flex list-decimal flex-col gap-2.5 pl-5">
            <li>
              <T>Copy this address:</T>
              <CopyLine text={CHROME_FLAG} />
            </li>
            <li>
              <T>Open a new tab.</T>
            </li>
            <li>
              <T>Paste the address into the address bar.</T>
            </li>
            <li>
              <T>Press Enter.</T>
            </li>
            <li>
              <T>Type this into the text box under “Insecure origins treated as secure”:</T>
              <CopyLine text={window.location.origin} />
            </li>
            <li>
              <T>Set the menu beside it to “Enabled”.</T>
            </li>
            <li>
              <T>Tap “Relaunch”.</T>
            </li>
            <li>
              <T>
                Open <Var>{window.location.host}</Var> again.
              </T>
            </li>
            <li>
              <T>Tap “Voice input”.</T>
            </li>
          </ol>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function CopyLine({ text }: { readonly text: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <span className="mt-1 flex items-center gap-2">
      <code className="min-w-0 flex-1 rounded bg-secondary px-2 py-1.5 text-xs wrap-anywhere select-all">
        {text}
      </code>
      <Button type="button" size="sm" variant="outline" onClick={() => copyToClipboard(text)}>
        {isCopied ? <T>Copied</T> : <T>Copy</T>}
      </Button>
    </span>
  );
}
