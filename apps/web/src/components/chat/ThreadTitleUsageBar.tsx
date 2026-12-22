import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import {
  type EnvironmentId,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ThreadProjection,
  type ProviderInstanceId,
  type ServerProviderUsageWindow,
  type UsageDay,
} from "@t3tools/contracts";
import { type LimitPoolWindow, remainingPercent } from "@t3tools/shared/usageLimits";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { memo } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { ThreadDetailsUsageInput } from "./ThreadDetailsUsage";
import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";
import {
  buildModelPricingMap,
  computeThreadTitleUsageStats,
  countThreadCompactions,
  formatCompactPercent,
  formatCompactUsd,
  resolveWeeklyWindowStartMs,
  summarizeProviderUsageBuckets,
  type ThreadSessionWindowInput,
  type ThreadWeeklyWindowInput,
  usageProviderKindForDriver,
} from "./threadUsageStats";

const USAGE_SUMMARY_STALE_MS = 5 * 60_000;

function isThirdPartyAntigravityModel(model: string | null): boolean {
  if (!model) return false;
  return /claude|opus|sonnet|haiku|fable|gpt|codex|\bo[134]\b/i.test(model);
}

function isThirdPartyAntigravityWindow(
  window: ServerProviderUsageWindow | LimitPoolWindow,
): boolean {
  return window.id.startsWith("3p-") || /claude|gpt/i.test(window.label);
}

function formatLocalDay(epochMs: number): UsageDay {
  const date = new Date(epochMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}` as UsageDay;
}

function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function resolveWeeklyWindowInput(
  window: ServerProviderUsageWindow | LimitPoolWindow,
  now: number,
): ThreadWeeklyWindowInput {
  if ("members" in window) {
    const weeklyMembers =
      window.kind === "weekly" && window.columns.length > 1
        ? window.columns.filter((column) => column.window !== null)
        : null;
    let left = window.remainingPercent;
    if (weeklyMembers) {
      const used = weeklyMembers.reduce((sum, member) => sum + member.window.usedPercent, 0);
      left = Math.round(100 - used / weeklyMembers.length);
    }
    const next = nextPoolReset(window, now);
    return {
      resetsAt: next?.member.window.resetsAt ?? null,
      windowDurationMins: next?.member.window.windowDurationMins ?? 10_080,
      usedPercent: Math.max(0, Math.min(100, 100 - left)),
    };
  }
  const left = remainingPercent(window);
  return {
    resetsAt: window.resetsAt ?? null,
    windowDurationMins: window.windowDurationMins ?? 10_080,
    usedPercent: Math.max(0, Math.min(100, 100 - left)),
  };
}

function resolveSessionWindowInput(
  window: ServerProviderUsageWindow | LimitPoolWindow,
  now: number,
): ThreadSessionWindowInput {
  if ("members" in window) {
    const next = nextPoolReset(window, now);
    return {
      resetsAt: next?.member.window.resetsAt ?? null,
      windowDurationMins: next?.member.window.windowDurationMins ?? 300,
    };
  }
  return {
    resetsAt: window.resetsAt ?? null,
    windowDurationMins: window.windowDurationMins ?? 300,
  };
}

export const ThreadTitleUsageBar = memo(function ThreadTitleUsageBar({
  environmentId,
  cwd,
  providerInstanceId,
  model,
  providerTurns,
  compactionHistory,
  sources,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly compactionHistory: OrchestrationV2ThreadProjection["compactionHistory"];
  readonly sources: ThreadDetailsUsageInput["sources"];
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);

  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    cwd,
  );
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  const providerKind = usageProviderKindForDriver(provider?.driver);

  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);
  const limits = resolved?.kind === "instance" ? resolved.limits : undefined;
  const rawWindows = resolved?.kind === "pool" ? resolved.windows : (limits?.windows ?? []);
  const allWindows: Array<ServerProviderUsageWindow | LimitPoolWindow> = [
    ...rawWindows,
    ...quotas.map((quota) => quota.window),
  ];

  const isAntigravity = provider?.driver === "antigravity";
  const wantThirdParty = isAntigravity && isThirdPartyAntigravityModel(model);
  const matchingWindows = isAntigravity
    ? allWindows.filter((window) =>
        wantThirdParty
          ? isThirdPartyAntigravityWindow(window)
          : !isThirdPartyAntigravityWindow(window),
      )
    : allWindows;
  const activeWindows = matchingWindows.length > 0 ? matchingWindows : allWindows;

  const sessionLimitWindow = activeWindows.find((window) => window.kind === "session") ?? null;
  const weeklyLimitWindow =
    activeWindows.find(
      (window) =>
        window.kind === "weekly" &&
        (provider?.driver !== "claudeAgent" || window.id === "seven_day"),
    ) ??
    activeWindows.find((window) => window.kind === "weekly") ??
    null;

  const weeklyWindowInput = weeklyLimitWindow
    ? resolveWeeklyWindowInput(weeklyLimitWindow, now)
    : null;
  const sessionWindowInput = sessionLimitWindow
    ? resolveSessionWindowInput(sessionLimitWindow, now)
    : null;
  const { startMs: weeklyStartMs, hasCutoff: hasWeeklyCutoff } = resolveWeeklyWindowStartMs(
    weeklyWindowInput,
    now,
  );
  const sinceDay = formatLocalDay(weeklyStartMs);
  const untilDay = formatLocalDay(now);
  const timeZone = localTimeZone();
  // Pin to the exact weekly cutoff timestamp when known so turns before the reset are excluded.
  const sinceTime = hasWeeklyCutoff ? new Date(weeklyStartMs).toISOString() : undefined;

  const summaryResult = useAtomValue(
    serverEnvironment.usageSummary({
      environmentId,
      input: {
        sinceDay,
        untilDay,
        timeZone,
        ...(sinceTime ? { sinceTime } : {}),
        provisional: true,
        maxStaleMs: USAGE_SUMMARY_STALE_MS,
      },
    }),
  );
  const summary = AsyncResult.getOrElse(summaryResult, () => null);
  const providerWeeklySummary = summary
    ? summarizeProviderUsageBuckets(summary.buckets, providerKind)
    : null;

  const modelPricingBySlug = buildModelPricingMap(providers);
  const stats = computeThreadTitleUsageStats({
    providerTurns,
    now,
    weeklyWindow: weeklyWindowInput,
    sessionWindow: sessionWindowInput,
    modelPricingBySlug,
    providerWeeklySummary,
  });

  const weeklyCompactions = countThreadCompactions(compactionHistory, stats.weeklyStartMs);
  const recentCompactions = countThreadCompactions(compactionHistory, stats.recentStartMs);
  if (!stats.hasActivity && weeklyCompactions === null && recentCompactions === null) return null;

  const unavailable = gt`Unavailable`;
  const weeklyCompactionLabel = weeklyCompactions?.toLocaleString(locale) ?? unavailable;
  const recentCompactionLabel = recentCompactions?.toLocaleString(locale) ?? unavailable;

  const weeklyWeightedText = formatContextWindowTokens(
    Math.round(stats.weekly.weightedTokens),
    locale,
  );
  const recentWeightedText = formatContextWindowTokens(
    Math.round(stats.recent.weightedTokens),
    locale,
  );
  const recentLabel = stats.recentPeriodKind === "session" ? "This 5h period" : "Today";

  const weeklyHeadline =
    stats.weeklyQuotaPercent !== null
      ? `This week: ${formatCompactPercent(stats.weeklyQuotaPercent)} of weekly limit (${formatCompactUsd(stats.weekly.costUsd)} · ${weeklyWeightedText} wt)`
      : stats.providerWeeklySharePercent !== null
        ? `This week: ${formatCompactPercent(stats.providerWeeklySharePercent)} of provider usage (${formatCompactUsd(stats.weekly.costUsd)} · ${weeklyWeightedText} wt)`
        : `This week: ~${formatCompactUsd(stats.weekly.costUsd)} est. (${weeklyWeightedText} wt · ${stats.weekly.turns} turns)`;

  const recentHeadline =
    stats.recent.turns === 0
      ? `${recentLabel}: none`
      : stats.recentQuotaPercent !== null
        ? `${recentLabel}: ${formatCompactPercent(stats.recentQuotaPercent)} of weekly limit (${formatCompactUsd(stats.recent.costUsd)} · ${recentWeightedText} wt)`
        : stats.providerWeeklySharePercent !== null
          ? `${recentLabel}: ${formatCompactPercent(stats.recentBarPercent)} of provider usage (${formatCompactUsd(stats.recent.costUsd)} · ${recentWeightedText} wt)`
          : `${recentLabel}: ~${formatCompactUsd(stats.recent.costUsd)} est. (${recentWeightedText} wt · ${stats.recent.turns} turns)`;

  const tokenBreakdown = [
    `${formatContextWindowTokens(stats.weekly.uncachedInputTokens, locale)} new`,
    `${formatContextWindowTokens(stats.weekly.cachedInputTokens, locale)} cached`,
    ...(stats.weekly.cacheCreationTokens > 0
      ? [`${formatContextWindowTokens(stats.weekly.cacheCreationTokens, locale)} write`]
      : []),
    `${formatContextWindowTokens(stats.weekly.outputTokens, locale)} out`,
  ].join(" · ");

  const basisNote =
    stats.basis === "quota_share"
      ? `Full bar: weekly period quota share · Bottom bar: ${recentLabel.toLowerCase()}`
      : stats.basis === "provider_share"
        ? `Full bar: weekly period share · Bottom bar: ${recentLabel.toLowerCase()}`
        : `Full bar: weekly period estimate (~$200 scale) · Bottom bar: ${recentLabel.toLowerCase()}`;

  return (
    <SharedTooltipTrigger
      render={
        <div
          aria-hidden
          data-thread-title-usage-bar
          className="pointer-events-auto absolute inset-0 overflow-hidden"
        />
      }
      label={
        <div className="flex flex-col gap-0.5 text-2xs tabular-nums">
          <span className="font-medium text-foreground">{weeklyHeadline}</span>
          <span className="text-foreground/85">{recentHeadline}</span>
          <span className="text-muted-foreground">
            {gt`Tokens (week): ${{ breakdown: tokenBreakdown }}`}
          </span>
          <span className="text-muted-foreground">
            {gt`Compactions (week): ${{ count: weeklyCompactionLabel }}`}
          </span>
          <span className="text-muted-foreground">
            {stats.recentPeriodKind === "session"
              ? gt`Compactions (this 5h period): ${{ count: recentCompactionLabel }}`
              : gt`Compactions (today): ${{ count: recentCompactionLabel }}`}
          </span>
          <span className="border-t border-border/60 pt-0.5 text-muted-foreground">
            {basisNote}
          </span>
        </div>
      }
      side="bottom"
    >
      <div
        className={cn(
          "pointer-events-none absolute inset-y-0 left-0 bg-info/16 transition-[width] duration-300",
          stats.weeklyBarPercent < 100 && "border-r border-info/40",
        )}
        style={{ width: `${stats.weeklyBarPercent}%` }}
      />
      {stats.recentBarPercent > 0 ? (
        <div
          className="pointer-events-none absolute bottom-0 left-0 h-1.5 bg-info/55 transition-[width] duration-300"
          style={{ width: `${stats.recentBarPercent}%` }}
        />
      ) : null}
    </SharedTooltipTrigger>
  );
});
