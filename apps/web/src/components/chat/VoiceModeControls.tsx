import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { MaximizeIcon, MicIcon, MicOffIcon, MinimizeIcon, SettingsIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useFullscreen } from "../../hooks/useFullscreen";
import { cn } from "../../lib/utils";
import { setMainPaneCollapsed } from "../../splitPaneStore";
import {
  isOn,
  toggleVoiceMode,
  useVoiceMode,
  useVoiceTargetSelected,
  type VoiceModePhase,
} from "../../speech/voiceMode/voiceMode";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";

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
      <div className="flex w-16 shrink-0 flex-col gap-2">
        {/* The open sidebar has one of its own. */}
        <FullscreenButton className="flex-1 rounded-2xl [[data-sidebar-state=expanded]_&]:hidden" />
        <SystemSettingsButton className="flex-1 rounded-2xl" />
      </div>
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
      <FullscreenButton className="h-14 w-full rounded-xl" />
      <SystemSettingsButton className="h-14 w-full rounded-xl" />
    </div>
  );
}

const SYSTEM_BUTTON_CLASS_NAME =
  "grid shrink-0 cursor-pointer place-items-center border border-border bg-secondary/60 text-foreground transition-colors hover:bg-secondary";

function FullscreenButton({ className }: { readonly className: string }) {
  const gt = useGT();
  const fullscreen = useFullscreen();
  if (fullscreen === null) return null;
  const label = fullscreen.active ? gt`Exit full screen` : gt`Full screen`;
  const Icon = fullscreen.active ? MinimizeIcon : MaximizeIcon;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          onClick={fullscreen.toggle}
          className={cn(SYSTEM_BUTTON_CLASS_NAME, className)}
        />
      }
      label={label}
      side="right"
    >
      <Icon className="size-5" aria-hidden />
    </SharedTooltipTrigger>
  );
}

function SystemSettingsButton({ className }: { readonly className: string }) {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={gt`Settings`}
          onClick={() => {
            setMainPaneCollapsed(false);
            void navigate({ to: "/settings" });
          }}
          className={cn(SYSTEM_BUTTON_CLASS_NAME, className)}
        />
      }
      label={gt`Settings`}
      side="right"
    >
      <SettingsIcon className="size-5" aria-hidden />
    </SharedTooltipTrigger>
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
