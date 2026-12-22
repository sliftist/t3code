import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2ThreadProjection,
  ServerProvider,
  ServerProviderModelPricing,
  UsageBucket,
  UsageProviderKind,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const CACHE_READ_WEIGHT = 0.1;
const CACHE_WRITE_WEIGHT = 1.25;
const OUTPUT_WEIGHT = 5;

// Fallback pricing ($4 / $20 per 1M tokens) and reference weekly budget ($200)
// when provider-wide weekly totals or model pricing are unavailable.
const DEFAULT_INPUT_PER_MILLION_USD = 4;
const DEFAULT_OUTPUT_PER_MILLION_USD = 20;
const FALLBACK_WEEKLY_BUDGET_USD = 200;

const EFFORT_SUFFIX_PATTERN = /-(?:low|medium|high|xhigh|max|minimal|ultrathink)$/i;

export interface ThreadUsageTotals {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly weightedTokens: number;
  readonly costUsd: number;
  readonly turns: number;
}

export type ThreadUsageBarBasis = "quota_share" | "provider_share" | "estimated_budget";

export interface ThreadTitleUsageStats {
  readonly weekly: ThreadUsageTotals;
  readonly recent: ThreadUsageTotals;
  readonly weeklyBarPercent: number;
  readonly recentBarPercent: number;
  /** True weekly quota percentage when basis === "quota_share", else null. */
  readonly weeklyQuotaPercent: number | null;
  readonly recentQuotaPercent: number | null;
  /** Share of provider's total weekly usage when provider summary is available. */
  readonly providerWeeklySharePercent: number | null;
  readonly basis: ThreadUsageBarBasis;
  readonly weeklyStartMs: number;
  readonly recentStartMs: number;
  readonly recentPeriodKind: "session" | "today";
  readonly hasWeeklyCutoff: boolean;
  readonly hasActivity: boolean;
}

export interface ThreadWeeklyWindowInput {
  readonly resetsAt?: string | null | undefined;
  readonly windowDurationMins?: number | null | undefined;
  readonly usedPercent?: number | null | undefined;
}

export interface ThreadSessionWindowInput {
  readonly resetsAt?: string | null | undefined;
  readonly windowDurationMins?: number | null | undefined;
}

export interface ProviderWeeklySummaryInput {
  readonly costUsd: number;
  readonly weightedTokens: number;
}

function emptyTotals(): ThreadUsageTotals {
  return {
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    weightedTokens: 0,
    costUsd: 0,
    turns: 0,
  };
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 100) return 100;
  return value;
}

export function buildModelPricingMap(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyMap<string, ServerProviderModelPricing> {
  const map = new Map<string, ServerProviderModelPricing>();
  for (const provider of providers) {
    for (const model of provider.models) {
      if (!model.pricing) continue;
      map.set(model.slug.toLowerCase(), model.pricing);
      if (model.aliases) {
        for (const alias of model.aliases) {
          const key = alias.toLowerCase();
          if (!map.has(key)) map.set(key, model.pricing);
        }
      }
    }
  }
  return map;
}

function resolveModelPricing(
  model: string | undefined,
  pricingBySlug: ReadonlyMap<string, ServerProviderModelPricing>,
): ServerProviderModelPricing {
  if (model) {
    const lower = model.trim().toLowerCase();
    const direct = pricingBySlug.get(lower);
    if (direct) return direct;
    const stripped = lower.replace(EFFORT_SUFFIX_PATTERN, "");
    const fromStripped = pricingBySlug.get(stripped);
    if (fromStripped) return fromStripped;
  }
  return {
    inputPerMillionUsd: DEFAULT_INPUT_PER_MILLION_USD,
    outputPerMillionUsd: DEFAULT_OUTPUT_PER_MILLION_USD,
  };
}

export function resolveWeeklyWindowStartMs(
  weeklyWindow: ThreadWeeklyWindowInput | null | undefined,
  now: number,
): { readonly startMs: number; readonly hasCutoff: boolean } {
  if (weeklyWindow?.resetsAt) {
    const resetMs = Date.parse(weeklyWindow.resetsAt);
    if (Number.isFinite(resetMs) && resetMs > now) {
      const durationMins =
        weeklyWindow.windowDurationMins != null && weeklyWindow.windowDurationMins > 0
          ? weeklyWindow.windowDurationMins
          : 10_080;
      return { startMs: resetMs - durationMins * 60_000, hasCutoff: true };
    }
  }
  return { startMs: now - WEEK_MS, hasCutoff: false };
}

export function resolveRecentPeriodStartMs(input: {
  readonly sessionWindow?: ThreadSessionWindowInput | null | undefined;
  readonly weeklyStartMs: number;
  readonly now: number;
}): { readonly startMs: number; readonly kind: "session" | "today" } {
  if (input.sessionWindow?.resetsAt) {
    const resetMs = Date.parse(input.sessionWindow.resetsAt);
    if (Number.isFinite(resetMs) && resetMs > input.now) {
      const durationMins =
        input.sessionWindow.windowDurationMins != null && input.sessionWindow.windowDurationMins > 0
          ? input.sessionWindow.windowDurationMins
          : 300;
      return {
        startMs: Math.max(input.weeklyStartMs, resetMs - durationMins * 60_000),
        kind: "session",
      };
    }
  }
  const midnight = new Date(input.now);
  midnight.setHours(0, 0, 0, 0);
  return {
    startMs: Math.max(input.weeklyStartMs, midnight.getTime()),
    kind: "today",
  };
}

export function countThreadCompactions(
  history: OrchestrationV2ThreadProjection["compactionHistory"],
  startMs: number,
): number | null {
  if (!history || startMs < history.sinceMs) return null;
  return history.items.reduce((count, item) => count + (item.completedAtMs >= startMs ? 1 : 0), 0);
}

export function usageProviderKindForDriver(driver: string | undefined): UsageProviderKind | null {
  switch (driver) {
    case "claudeAgent":
      return "claude";
    case "codex":
      return "codex";
    case "antigravity":
      return "antigravity";
    case "cursor":
      return "cursor";
    case "opencode":
      return "opencode";
    case "pi":
      return "pi";
    case "muse":
      return "muse";
    default:
      return null;
  }
}

export function summarizeProviderUsageBuckets(
  buckets: ReadonlyArray<UsageBucket>,
  providerKind: UsageProviderKind | null,
): ProviderWeeklySummaryInput | null {
  let costUsd = 0;
  let weightedTokens = 0;
  let matched = false;
  for (const bucket of buckets) {
    if (providerKind !== null && bucket.provider !== providerKind) continue;
    matched = true;
    costUsd += bucket.costUsd;
    weightedTokens +=
      bucket.totals.uncachedInputTokens +
      bucket.totals.cacheCreationTokens * CACHE_WRITE_WEIGHT +
      bucket.totals.cachedInputTokens * CACHE_READ_WEIGHT +
      bucket.totals.outputTokens * OUTPUT_WEIGHT;
  }
  if (!matched || (costUsd <= 0 && weightedTokens <= 0)) return null;
  return { costUsd, weightedTokens };
}

function extractTurnTokens(turn: OrchestrationV2ProviderTurn): {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
} | null {
  const tu = turn.turnTokenUsage;
  if (
    tu &&
    tu.usageStatus !== "unavailable" &&
    (tu.inputTokens !== undefined || tu.outputTokens !== undefined)
  ) {
    const totalInput = (tu.inputTokens ?? 0) + (tu.otherUsage?.inputTokens ?? 0);
    const cached = tu.cachedInputTokens ?? 0;
    const cacheWrite = tu.cacheCreationTokens ?? 0;
    const output = (tu.outputTokens ?? 0) + (tu.otherUsage?.outputTokens ?? 0);
    return {
      uncachedInputTokens: Math.max(0, totalInput - cached - cacheWrite),
      cachedInputTokens: cached,
      cacheCreationTokens: cacheWrite,
      outputTokens: output,
    };
  }
  const live = turn.tokenUsage;
  if (live && (live.inputTokens !== undefined || live.usedTokens > 0)) {
    const totalInput = live.inputTokens ?? live.usedTokens;
    const cached = live.cachedInputTokens ?? 0;
    const output = live.outputTokens ?? 0;
    return {
      uncachedInputTokens: Math.max(0, totalInput - cached),
      cachedInputTokens: cached,
      cacheCreationTokens: 0,
      outputTokens: output,
    };
  }
  return null;
}

export function computeThreadTitleUsageStats(input: {
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly now: number;
  readonly weeklyWindow?: ThreadWeeklyWindowInput | null | undefined;
  readonly sessionWindow?: ThreadSessionWindowInput | null | undefined;
  readonly modelPricingBySlug: ReadonlyMap<string, ServerProviderModelPricing>;
  readonly providerWeeklySummary?: ProviderWeeklySummaryInput | null | undefined;
}): ThreadTitleUsageStats {
  const { startMs: weeklyStartMs, hasCutoff: hasWeeklyCutoff } = resolveWeeklyWindowStartMs(
    input.weeklyWindow,
    input.now,
  );
  const { startMs: recentStartMs, kind: recentPeriodKind } = resolveRecentPeriodStartMs({
    sessionWindow: input.sessionWindow,
    weeklyStartMs,
    now: input.now,
  });

  let weeklyUncached = 0;
  let weeklyCached = 0;
  let weeklyCacheWrite = 0;
  let weeklyOutput = 0;
  let weeklyWeighted = 0;
  let weeklyCost = 0;
  let weeklyTurns = 0;

  let recentUncached = 0;
  let recentCached = 0;
  let recentCacheWrite = 0;
  let recentOutput = 0;
  let recentWeighted = 0;
  let recentCost = 0;
  let recentTurns = 0;

  for (const turn of input.providerTurns) {
    const dt = turn.completedAt ?? turn.startedAt;
    const ts =
      dt !== null
        ? typeof dt === "string"
          ? Date.parse(dt)
          : DateTime.toEpochMillis(dt)
        : turn.tokenUsage?.updatedAt
          ? Date.parse(turn.tokenUsage.updatedAt)
          : Number.NaN;
    if (!Number.isFinite(ts) || ts < weeklyStartMs) continue;

    const tokens = extractTurnTokens(turn);
    if (!tokens) continue;

    const weighted =
      tokens.uncachedInputTokens +
      tokens.cacheCreationTokens * CACHE_WRITE_WEIGHT +
      tokens.cachedInputTokens * CACHE_READ_WEIGHT +
      tokens.outputTokens * OUTPUT_WEIGHT;
    const pricing = resolveModelPricing(turn.model, input.modelPricingBySlug);
    const inRate = pricing.inputPerMillionUsd / 1_000_000;
    const outRate = pricing.outputPerMillionUsd / 1_000_000;
    const cost =
      tokens.uncachedInputTokens * inRate +
      tokens.cacheCreationTokens * (inRate * CACHE_WRITE_WEIGHT) +
      tokens.cachedInputTokens * (inRate * CACHE_READ_WEIGHT) +
      tokens.outputTokens * outRate;

    weeklyUncached += tokens.uncachedInputTokens;
    weeklyCached += tokens.cachedInputTokens;
    weeklyCacheWrite += tokens.cacheCreationTokens;
    weeklyOutput += tokens.outputTokens;
    weeklyWeighted += weighted;
    weeklyCost += cost;
    weeklyTurns += 1;

    if (ts >= recentStartMs) {
      recentUncached += tokens.uncachedInputTokens;
      recentCached += tokens.cachedInputTokens;
      recentCacheWrite += tokens.cacheCreationTokens;
      recentOutput += tokens.outputTokens;
      recentWeighted += weighted;
      recentCost += cost;
      recentTurns += 1;
    }
  }

  const weekly: ThreadUsageTotals =
    weeklyTurns === 0
      ? emptyTotals()
      : {
          uncachedInputTokens: weeklyUncached,
          cachedInputTokens: weeklyCached,
          cacheCreationTokens: weeklyCacheWrite,
          outputTokens: weeklyOutput,
          weightedTokens: weeklyWeighted,
          costUsd: weeklyCost,
          turns: weeklyTurns,
        };

  const recent: ThreadUsageTotals =
    recentTurns === 0
      ? emptyTotals()
      : {
          uncachedInputTokens: recentUncached,
          cachedInputTokens: recentCached,
          cacheCreationTokens: recentCacheWrite,
          outputTokens: recentOutput,
          weightedTokens: recentWeighted,
          costUsd: recentCost,
          turns: recentTurns,
        };

  const hasActivity = weekly.weightedTokens > 0;
  if (!hasActivity) {
    return {
      weekly,
      recent,
      weeklyBarPercent: 0,
      recentBarPercent: 0,
      weeklyQuotaPercent: null,
      recentQuotaPercent: null,
      providerWeeklySharePercent: null,
      basis: "estimated_budget",
      weeklyStartMs,
      recentStartMs,
      recentPeriodKind,
      hasWeeklyCutoff,
      hasActivity: false,
    };
  }

  const summary = input.providerWeeklySummary ?? null;
  const weeklyUsedPercent = input.weeklyWindow?.usedPercent ?? null;

  let basis: ThreadUsageBarBasis = "estimated_budget";
  let rawWeeklyPercent: number;
  let rawRecentPercent: number;
  let weeklyQuotaPercent: number | null = null;
  let recentQuotaPercent: number | null = null;
  let providerWeeklySharePercent: number | null = null;

  if (summary !== null && (summary.costUsd > 0 || summary.weightedTokens > 0)) {
    const useCost = summary.costUsd > 0 && weekly.costUsd > 0;
    const threadWeeklyMetric = useCost ? weekly.costUsd : weekly.weightedTokens;
    const threadRecentMetric = useCost ? recent.costUsd : recent.weightedTokens;
    const totalWeeklyMetric = Math.max(
      useCost ? summary.costUsd : summary.weightedTokens,
      threadWeeklyMetric,
    );
    const share = totalWeeklyMetric > 0 ? threadWeeklyMetric / totalWeeklyMetric : 0;
    const recentShare = totalWeeklyMetric > 0 ? threadRecentMetric / totalWeeklyMetric : 0;
    providerWeeklySharePercent = clampPercent(share * 100);

    if (weeklyUsedPercent !== null && weeklyUsedPercent > 0) {
      basis = "quota_share";
      rawWeeklyPercent = clampPercent(share * weeklyUsedPercent);
      rawRecentPercent = clampPercent(Math.min(rawWeeklyPercent, recentShare * weeklyUsedPercent));
      weeklyQuotaPercent = rawWeeklyPercent;
      recentQuotaPercent = rawRecentPercent;
    } else {
      basis = "provider_share";
      rawWeeklyPercent = clampPercent(share * 100);
      rawRecentPercent = clampPercent(Math.min(rawWeeklyPercent, recentShare * 100));
    }
  } else {
    basis = "estimated_budget";
    rawWeeklyPercent = clampPercent((weekly.costUsd / FALLBACK_WEEKLY_BUDGET_USD) * 100);
    rawRecentPercent = clampPercent(
      Math.min(rawWeeklyPercent, (recent.costUsd / FALLBACK_WEEKLY_BUDGET_USD) * 100),
    );
  }

  // Keep tiny non-zero usage visible as a thin sliver so idle threads (0%) stay distinct.
  const weeklyBarPercent = Math.max(1, rawWeeklyPercent);
  const recentBarPercent =
    recent.weightedTokens > 0 ? Math.min(weeklyBarPercent, Math.max(1, rawRecentPercent)) : 0;

  return {
    weekly,
    recent,
    weeklyBarPercent,
    recentBarPercent,
    weeklyQuotaPercent,
    recentQuotaPercent,
    providerWeeklySharePercent,
    basis,
    weeklyStartMs,
    recentStartMs,
    recentPeriodKind,
    hasWeeklyCutoff,
    hasActivity: true,
  };
}

export function formatCompactUsd(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return "$0";
  if (costUsd < 0.01) return "<$0.01";
  if (costUsd < 1) return `$${costUsd.toFixed(2)}`;
  if (costUsd < 10) return `$${costUsd.toFixed(2)}`;
  return `$${Math.round(costUsd)}`;
}

export function formatCompactPercent(percent: number): string {
  if (!Number.isFinite(percent) || percent <= 0) return "0%";
  if (percent < 1) return "<1%";
  if (percent < 10) return `${percent.toFixed(1)}%`;
  return `${Math.round(percent)}%`;
}
