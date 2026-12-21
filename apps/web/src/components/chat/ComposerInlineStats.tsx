import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentId, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  type LimitPoolWindow,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { GaugeIcon, LayersIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import type { ThreadDetailsUsageInput, UsageTone } from "./ThreadDetailsUsage";
import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

type ProjectionTone = UsageTone | "under";

function toneClassName(tone: ProjectionTone): string {
  if (tone === "error") return "text-error-foreground";
  if (tone === "warning") return "text-warning-foreground";
  if (tone === "under") return "text-emerald-400";
  return "text-foreground/85";
}

function isThirdPartyAntigravityModel(model: string | null): boolean {
  if (!model) return false;
  return /claude|opus|sonnet|haiku|fable|gpt|codex|\bo[134]\b/i.test(model);
}

function isThirdPartyAntigravityWindow(
  window: ServerProviderUsageWindow | LimitPoolWindow,
): boolean {
  return window.id.startsWith("3p-") || /claude|gpt/i.test(window.label);
}

function computeElapsedFraction(
  window: ServerProviderUsageWindow | LimitPoolWindow,
  now: number,
): number | null {
  if ("members" in window) {
    const timeLeft = window.paceRemainingPercent;
    return timeLeft === null ? null : Math.min(1, Math.max(0, (100 - timeLeft) / 100));
  }
  if (!window.resetsAt) return null;
  const resetMs = Date.parse(window.resetsAt);
  if (!Number.isFinite(resetMs) || resetMs <= now) return null;
  const durationMins =
    window.windowDurationMins ??
    (window.kind === "session" ? 300 : window.kind === "weekly" ? 10_080 : null);
  if (durationMins !== null && durationMins > 0) {
    const durationMs = durationMins * 60_000;
    const remainingMs = Math.max(0, resetMs - now);
    return Math.min(1, Math.max(0, (durationMs - remainingMs) / durationMs));
  }
  const timeLeft = paceRemainingPercent(window, now);
  return timeLeft === null ? null : Math.min(1, Math.max(0, (100 - timeLeft) / 100));
}

function formatProjectedDelta(delta: number): string {
  if (delta > 0) return `+${delta}%`;
  return `${delta}%`;
}

function readWindowStats(
  window: ServerProviderUsageWindow | LimitPoolWindow,
  now: number,
  showUsed: boolean,
) {
  const pool = "members" in window ? window : null;
  const weeklyMembers =
    pool?.kind === "weekly" && pool.columns.length > 1
      ? pool.columns.filter((column) => column.window !== null)
      : null;
  let left = pool ? pool.remainingPercent : remainingPercent(window);
  if (weeklyMembers) {
    const used = weeklyMembers.reduce((sum, member) => sum + member.window.usedPercent, 0);
    left = Math.round(100 - used / weeklyMembers.length);
  }
  const usedPercent = Math.max(0, Math.min(100, 100 - left));
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const elapsedFraction = computeElapsedFraction(window, now);
  const timeLeftPercent =
    elapsedFraction === null
      ? null
      : Math.round(Math.max(0, Math.min(100, (1 - elapsedFraction) * 100)));
  const projectedDelta =
    elapsedFraction === null
      ? null
      : usedPercent <= 0
        ? -100
        : Math.min(999, Math.round(usedPercent / Math.max(elapsedFraction, 0.01) - 100));

  let tone: ProjectionTone = null;
  if (left <= 10 || (projectedDelta !== null && projectedDelta >= 25)) {
    tone = "error";
  } else if (left <= 20 || (projectedDelta !== null && projectedDelta > 5)) {
    tone = "warning";
  } else if (projectedDelta !== null && projectedDelta <= -5) {
    tone = "under";
  }

  const next = pool && nextPoolReset(pool, now);
  const resetsAt = "members" in window ? next?.member.window.resetsAt : window.resetsAt;
  return { window, left, timeLeftPercent, usedPercent, displayed, projectedDelta, tone, resetsAt };
}

function formatLeftWithTime(left: number, timeLeftPercent: number | null): string {
  return timeLeftPercent !== null ? `${left}/${timeLeftPercent}%` : `${left}%`;
}

type UsageDisplayMode = "projected" | "left";

const USAGE_DISPLAY_MODE_STORAGE_KEY = "t3code.composerInlineUsageMode";
const usageDisplayModeListeners = new Set<() => void>();

function readUsageDisplayMode(): UsageDisplayMode {
  try {
    return window.localStorage.getItem(USAGE_DISPLAY_MODE_STORAGE_KEY) === "left"
      ? "left"
      : "projected";
  } catch {
    return "projected";
  }
}

let currentUsageDisplayMode: UsageDisplayMode =
  typeof window !== "undefined" ? readUsageDisplayMode() : "projected";

function subscribeUsageDisplayMode(listener: () => void): () => void {
  usageDisplayModeListeners.add(listener);
  return () => {
    usageDisplayModeListeners.delete(listener);
  };
}

function getUsageDisplayModeSnapshot(): UsageDisplayMode {
  return currentUsageDisplayMode;
}

function toggleUsageDisplayMode(): void {
  currentUsageDisplayMode = currentUsageDisplayMode === "projected" ? "left" : "projected";
  try {
    window.localStorage.setItem(USAGE_DISPLAY_MODE_STORAGE_KEY, currentUsageDisplayMode);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  for (const listener of usageDisplayModeListeners) {
    listener();
  }
}

export function ComposerInlineStats({
  environmentId,
  cwd,
  usage,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly usage: ThreadDetailsUsageInput;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const displayMode = useSyncExternalStore(
    subscribeUsageDisplayMode,
    getUsageDisplayModeSnapshot,
    () => "projected" as const,
  );
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    cwd,
  );
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);

  const resolved = resolveThreadDetailsLimits(
    usage.providerInstanceId,
    usage.model,
    providers,
    usage.sources,
    now,
  );
  const quotas = resolveThreadHttpQuotas(usage.providerInstanceId, usage.sources);
  const provider = providers.find((entry) => entry.instanceId === usage.providerInstanceId);
  const limits = resolved?.kind === "instance" ? resolved.limits : undefined;
  const notice = limits && limitsNotice(limits, m);
  const rawWindows =
    resolved?.kind === "pool" ? resolved.windows : notice ? [] : (limits?.windows ?? []);
  const allWindows = [
    ...rawWindows.map((window) => ({
      window,
      driver: "members" in window ? window.members[0]?.account.driver : provider?.driver,
      accountLabel: undefined as string | undefined,
    })),
    ...quotas.map((quota) => ({
      window: quota.window,
      driver: provider?.driver,
      accountLabel: quota.accountLabel,
    })),
  ];

  const readings = allWindows.map((entry) => ({
    ...entry,
    stats: readWindowStats(entry.window, now, showUsed),
  }));

  const isAntigravity = provider?.driver === "antigravity";
  const wantThirdParty = isAntigravity && isThirdPartyAntigravityModel(usage.model);
  const matchingReadings = isAntigravity
    ? readings.filter(({ stats }) =>
        wantThirdParty
          ? isThirdPartyAntigravityWindow(stats.window)
          : !isThirdPartyAntigravityWindow(stats.window),
      )
    : readings;
  const activeReadings = matchingReadings.length > 0 ? matchingReadings : readings;

  const sessionReading =
    activeReadings.find(({ stats }) => stats.window.kind === "session") ?? null;
  const weeklyReading =
    activeReadings.find(
      ({ stats, driver, accountLabel }) =>
        stats.window.kind === "weekly" &&
        (accountLabel !== undefined || driver !== "claudeAgent" || stats.window.id === "seven_day"),
    ) ??
    activeReadings.find(({ stats }) => stats.window.kind === "weekly") ??
    null;

  const displayedReadings =
    sessionReading || weeklyReading
      ? [
          ...(sessionReading ? [{ shortLabel: gt`5h`, entry: sessionReading }] : []),
          ...(weeklyReading ? [{ shortLabel: gt`Wk`, entry: weeklyReading }] : []),
        ]
      : activeReadings[0]
        ? [{ shortLabel: activeReadings[0].stats.window.label, entry: activeReadings[0] }]
        : [];

  const contextWindow = usage.contextWindow;
  const maxTokens =
    contextWindow?.maxTokens != null && contextWindow.maxTokens > 0
      ? contextWindow.maxTokens
      : null;
  const contextUsedPct =
    contextWindow && maxTokens !== null && contextWindow.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, contextWindow.usedPercentage)))
      : null;
  const contextTone: ProjectionTone =
    contextUsedPct === null
      ? null
      : contextUsedPct >= 90
        ? "error"
        : contextUsedPct >= 80
          ? "warning"
          : null;

  if (!contextWindow && displayedReadings.length === 0) return null;

  const usedTokensText = contextWindow
    ? formatContextWindowTokens(contextWindow.usedTokens, locale)
    : null;
  const maxTokensText = maxTokens !== null ? formatContextWindowTokens(maxTokens, locale) : null;

  const usageTooltipContent = (
    <div className="flex flex-col gap-1">
      {readings.map(({ stats }, index) => {
        const resetAt = stats.resetsAt ? Date.parse(stats.resetsAt) : Number.NaN;
        const resetText =
          stats.resetsAt && resetAt > now
            ? formatUpcomingTimestamp(stats.resetsAt, timestampFormat, now, undefined, m)
            : null;
        return (
          <div key={`${stats.window.kind}:${stats.window.id}:${index}`} className="flex flex-col">
            <span className="text-foreground">
              {stats.window.label}:{" "}
              {showUsed
                ? gt`${{ pct: stats.displayed }}% used`
                : gt`${{ pct: stats.displayed }}% left`}
              {stats.projectedDelta !== null ? (
                <span className={cn("ml-1.5 font-medium", toneClassName(stats.tone))}>
                  ({formatProjectedDelta(stats.projectedDelta)})
                </span>
              ) : null}
            </span>
            {resetText ? (
              <span className="text-muted-foreground">{gt`Resets ${{ time: resetText }}`}</span>
            ) : null}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="flex min-w-0 shrink flex-col items-start justify-center gap-0.5 overflow-hidden text-2xs leading-tight tabular-nums select-none">
      {contextWindow && usedTokensText ? (
        <SharedTooltipTrigger
          render={
            <span
              className={cn(
                "inline-flex max-w-full min-w-0 items-center gap-1 truncate rounded px-1 py-0 font-medium",
                toneClassName(contextTone),
              )}
            />
          }
          label={
            <div className="flex flex-col gap-0.5">
              <span className="text-foreground">
                {contextUsedPct !== null
                  ? gt`Context: ${{ used: contextUsedPct }}% used`
                  : gt`Context: ${{ usedTokens: usedTokensText }} tokens used`}
              </span>
              {maxTokens !== null ? (
                <span className="text-muted-foreground">
                  {gt`${{ used: contextWindow.usedTokens.toLocaleString(locale) }} of ${{ max: maxTokens.toLocaleString(locale) }} tokens`}
                </span>
              ) : null}
              {contextWindow.inputTokens != null ? (
                <span className="text-muted-foreground">
                  {contextWindow.cachedInputTokens != null && contextWindow.cachedInputTokens > 0
                    ? gt`Input: ${{ cached: contextWindow.cachedInputTokens.toLocaleString(locale) }} from cache, ${{ fresh: Math.max(0, contextWindow.inputTokens - contextWindow.cachedInputTokens).toLocaleString(locale) }} new`
                    : gt`Input: ${{ tokens: contextWindow.inputTokens.toLocaleString(locale) }}`}
                </span>
              ) : null}
              {contextWindow.outputTokens != null ? (
                <span className="text-muted-foreground">
                  {gt`Output: ${{ tokens: contextWindow.outputTokens.toLocaleString(locale) }}`}
                </span>
              ) : null}
              {contextWindow.autoCompactThreshold != null &&
              contextWindow.autoCompactThreshold > 0 ? (
                <span className="text-muted-foreground">
                  {formatContextWindowCompactionMessage(
                    contextWindow.autoCompactThreshold,
                    m,
                    locale,
                  )}
                </span>
              ) : null}
            </div>
          }
          side="top"
        >
          <LayersIcon className="size-3 shrink-0 opacity-75" aria-hidden />
          <span className="truncate">
            {maxTokensText !== null ? `${usedTokensText}/${maxTokensText}` : usedTokensText}
            {contextUsedPct !== null ? ` (${contextUsedPct}%)` : ""}
          </span>
        </SharedTooltipTrigger>
      ) : null}

      {displayedReadings.length > 0 ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              onClick={toggleUsageDisplayMode}
              aria-pressed={displayMode === "left"}
              className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 truncate rounded px-1 py-0 font-medium transition-colors hover:bg-accent/60"
            />
          }
          label={
            <div className="flex flex-col gap-1">
              {usageTooltipContent}
              <span className="border-t border-border/60 pt-1 text-muted-foreground">
                {displayMode === "projected"
                  ? gt`Click to show % left / % time left`
                  : gt`Click to show end-of-period estimate`}
              </span>
            </div>
          }
          side="top"
        >
          <GaugeIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          {displayedReadings.map(({ shortLabel, entry }, index) => (
            <span
              key={`${entry.stats.window.kind}:${entry.stats.window.id}:${index}`}
              className={cn("truncate", toneClassName(entry.stats.tone))}
            >
              {shortLabel}{" "}
              {displayMode === "left"
                ? formatLeftWithTime(entry.stats.left, entry.stats.timeLeftPercent)
                : entry.stats.projectedDelta !== null
                  ? formatProjectedDelta(entry.stats.projectedDelta)
                  : formatLeftWithTime(entry.stats.left, entry.stats.timeLeftPercent)}
            </span>
          ))}
        </SharedTooltipTrigger>
      ) : null}
    </div>
  );
}
