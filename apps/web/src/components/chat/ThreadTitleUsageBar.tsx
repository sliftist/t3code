import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import {
  type EnvironmentId,
  type OrchestrationV2ProviderTurn,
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
  formatCompactPercent,
  formatCompactUsd,
  resolveWeeklyWindowStartMs,
  summarizeProviderUsageBuckets,
  type ThreadWeeklyWindowInput,
  usageProviderKindForDriver,
} from "./threadUsageStats";

const USAGE_SUMMARY_STALE_MS = 5 * 60_000;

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

export const ThreadTitleUsageBar = memo(function ThreadTitleUsageBar({
  environmentId,
  cwd,
  providerInstanceId,
  model,
  providerTurns,
  sources,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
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

  const weeklyLimitWindow =
    allWindows.find(
      (window) =>
        window.kind === "weekly" &&
        (provider?.driver !== "claudeAgent" || window.id === "seven_day"),
    ) ??
    allWindows.find((window) => window.kind === "weekly") ??
    null;

  const weeklyWindowInput = weeklyLimitWindow
    ? resolveWeeklyWindowInput(weeklyLimitWindow, now)
    : null;
  const weeklyStartMs = resolveWeeklyWindowStartMs(weeklyWindowInput, now);
  const sinceDay = formatLocalDay(weeklyStartMs);
  const untilDay = formatLocalDay(now);
  const timeZone = localTimeZone();

  const summaryResult = useAtomValue(
    serverEnvironment.usageSummary({
      environmentId,
      input: {
        sinceDay,
        untilDay,
        timeZone,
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
    modelPricingBySlug,
    providerWeeklySummary,
  });

  if (!stats.hasActivity) return null;

  const tone =
    stats.weeklyBarPercent >= 50 ? "error" : stats.weeklyBarPercent >= 25 ? "warning" : "normal";

  const weeklyFillClass =
    tone === "error"
      ? "bg-error/18 border-error/45"
      : tone === "warning"
        ? "bg-warning/16 border-warning/40"
        : "bg-primary/12 border-primary/30";
  const dailyFillClass =
    tone === "error" ? "bg-error/60" : tone === "warning" ? "bg-warning/55" : "bg-primary/45";

  const weeklyWeightedText = formatContextWindowTokens(
    Math.round(stats.weekly.weightedTokens),
    locale,
  );
  const dailyWeightedText = formatContextWindowTokens(
    Math.round(stats.daily.weightedTokens),
    locale,
  );

  const weeklyHeadline =
    stats.weeklyQuotaPercent !== null
      ? `Weekly: ${formatCompactPercent(stats.weeklyQuotaPercent)} of weekly limit (${formatCompactUsd(stats.weekly.costUsd)} · ${weeklyWeightedText} wt)`
      : stats.providerWeeklySharePercent !== null
        ? `Weekly: ${formatCompactPercent(stats.providerWeeklySharePercent)} of provider usage (${formatCompactUsd(stats.weekly.costUsd)} · ${weeklyWeightedText} wt)`
        : `Weekly: ~${formatCompactUsd(stats.weekly.costUsd)} est. (${weeklyWeightedText} wt · ${stats.weekly.turns} turns)`;

  const dailyHeadline =
    stats.daily.turns === 0
      ? "Last 24h: none"
      : stats.dailyQuotaPercent !== null
        ? `Last 24h: ${formatCompactPercent(stats.dailyQuotaPercent)} of weekly limit (${formatCompactUsd(stats.daily.costUsd)} · ${dailyWeightedText} wt)`
        : stats.providerWeeklySharePercent !== null
          ? `Last 24h: ${formatCompactPercent(stats.dailyBarPercent)} of provider usage (${formatCompactUsd(stats.daily.costUsd)} · ${dailyWeightedText} wt)`
          : `Last 24h: ~${formatCompactUsd(stats.daily.costUsd)} est. (${dailyWeightedText} wt · ${stats.daily.turns} turns)`;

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
      ? "Full bar: weekly share of quota · Bottom bar: last 24h"
      : stats.basis === "provider_share"
        ? "Full bar: share of provider weekly usage · Bottom bar: last 24h"
        : "Full bar: weekly weighted usage (~$200 scale) · Bottom bar: last 24h (cache 0.1x, out 5x)";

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
          <span className="text-foreground/85">{dailyHeadline}</span>
          <span className="text-muted-foreground">
            {gt`Tokens (week): ${{ breakdown: tokenBreakdown }}`}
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
          "pointer-events-none absolute inset-y-0 left-0 transition-[width] duration-300",
          weeklyFillClass,
          stats.weeklyBarPercent < 100 && "border-r",
        )}
        style={{ width: `${stats.weeklyBarPercent}%` }}
      />
      {stats.dailyBarPercent > 0 ? (
        <div
          className={cn(
            "pointer-events-none absolute bottom-0 left-0 h-1.5 transition-[width] duration-300",
            dailyFillClass,
          )}
          style={{ width: `${stats.dailyBarPercent}%` }}
        />
      ) : null}
    </SharedTooltipTrigger>
  );
});
