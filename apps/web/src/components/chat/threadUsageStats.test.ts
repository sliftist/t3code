import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  type OrchestrationV2ProviderTurn,
  type ServerProviderModelPricing,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  computeThreadTitleUsageStats,
  formatCompactPercent,
  formatCompactUsd,
} from "./threadUsageStats";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");

function makeTurn(input: {
  id: string;
  completedAt: string;
  model?: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationTokens?: number;
  outputTokens?: number;
}): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make(input.id),
    providerThreadId: ProviderThreadId.make("pt-1"),
    nodeId: NodeId.make("node-1"),
    runAttemptId: null,
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: DateTime.makeUnsafe(input.completedAt),
    completedAt: DateTime.makeUnsafe(input.completedAt),
    ...(input.model ? { model: input.model } : {}),
    ...(input.inputTokens !== undefined && input.outputTokens !== undefined
      ? {
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: input.inputTokens,
            cachedInputTokens: input.cachedInputTokens ?? 0,
            cacheCreationTokens: input.cacheCreationTokens ?? 0,
            outputTokens: input.outputTokens,
            reasoningTokens: 0,
            hasSubagents: false,
            models: input.model ? [input.model] : [],
          },
        }
      : {}),
  };
}

const PRICING = new Map<string, ServerProviderModelPricing>([
  ["claude-opus-5-5", { inputPerMillionUsd: 4, outputPerMillionUsd: 20 }],
  ["gemini-4-neon", { inputPerMillionUsd: 3, outputPerMillionUsd: 15 }],
]);

describe("computeThreadTitleUsageStats", () => {
  it("cuts off turns before the weekly reset and tracks the current session window", () => {
    const turns = [
      // Before the weekly cutoff (resets Dec 27 03:00Z -> started Dec 20 03:00Z)
      makeTurn({
        id: "before-cutoff",
        completedAt: "2026-12-20T02:59:00.000Z",
        model: "claude-opus-5-5",
        inputTokens: 5_000_000,
        outputTokens: 500_000,
      }),
      // Inside weekly period, before current 5h session window (resets Dec 20 15:00Z -> started Dec 20 10:00Z)
      makeTurn({
        id: "week",
        completedAt: "2026-12-20T06:00:00.000Z",
        model: "claude-opus-5-5",
        inputTokens: 1_000_000,
        cachedInputTokens: 900_000,
        outputTokens: 50_000,
      }),
      // Inside both weekly and current 5h session window
      makeTurn({
        id: "recent",
        completedAt: "2026-12-20T11:00:00.000Z",
        model: "gemini-4-neon-medium",
        inputTokens: 500_000,
        cachedInputTokens: 400_000,
        outputTokens: 20_000,
      }),
    ];

    const stats = computeThreadTitleUsageStats({
      providerTurns: turns,
      now: NOW,
      weeklyWindow: {
        resetsAt: "2026-12-27T03:00:00.000Z",
        windowDurationMins: 10_080,
      },
      sessionWindow: {
        resetsAt: "2026-12-20T15:00:00.000Z",
        windowDurationMins: 300,
      },
      modelPricingBySlug: PRICING,
    });

    expect(stats.hasActivity).toBe(true);
    expect(stats.hasWeeklyCutoff).toBe(true);
    expect(stats.recentPeriodKind).toBe("session");
    expect(stats.basis).toBe("estimated_budget");
    expect(stats.weekly.turns).toBe(2);
    expect(stats.recent.turns).toBe(1);
    // week turn: 100k uncached * $4/M ($0.40) + 900k cached * $0.4/M ($0.36) + 50k out * $20/M ($1.00) = $1.76
    // recent turn: 100k uncached * $3/M ($0.30) + 400k cached * $0.3/M ($0.12) + 20k out * $15/M ($0.30) = $0.72
    expect(stats.weekly.costUsd).toBeCloseTo(2.48, 4);
    expect(stats.recent.costUsd).toBeCloseTo(0.72, 4);
    expect(stats.weeklyBarPercent).toBeGreaterThanOrEqual(stats.recentBarPercent);
  });

  it("computes quota share when provider weekly summary and limit are available", () => {
    const turns = [
      makeTurn({
        id: "t1",
        completedAt: "2026-12-18T12:00:00.000Z",
        model: "claude-opus-5-5",
        inputTokens: 2_500_000,
        cachedInputTokens: 0,
        outputTokens: 500_000,
      }), // $10 + $10 = $20
      makeTurn({
        id: "t2",
        completedAt: "2026-12-20T11:00:00.000Z",
        model: "claude-opus-5-5",
        inputTokens: 1_250_000,
        cachedInputTokens: 0,
        outputTokens: 250_000,
      }), // $5 + $5 = $10
    ];

    const stats = computeThreadTitleUsageStats({
      providerTurns: turns,
      now: NOW,
      weeklyWindow: {
        resetsAt: "2026-12-24T12:00:00.000Z",
        windowDurationMins: 10_080,
        usedPercent: 60,
      },
      sessionWindow: {
        resetsAt: "2026-12-20T15:00:00.000Z",
        windowDurationMins: 300,
      },
      modelPricingBySlug: PRICING,
      providerWeeklySummary: { costUsd: 60, weightedTokens: 15_000_000 },
    });

    // Thread spent $30 out of $60 total (50% share) * 60% weekly quota used = 30% of weekly quota.
    // Recent (5h) spent $10 out of $60 total (16.67% share) * 60% = 10% of weekly quota.
    expect(stats.basis).toBe("quota_share");
    expect(stats.weeklyQuotaPercent).toBeCloseTo(30, 4);
    expect(stats.recentQuotaPercent).toBeCloseTo(10, 4);
    expect(stats.weeklyBarPercent).toBeCloseTo(30, 4);
    expect(stats.recentBarPercent).toBeCloseTo(10, 4);
  });

  it("formats compact USD and percentages", () => {
    expect(formatCompactUsd(0)).toBe("$0");
    expect(formatCompactUsd(0.004)).toBe("<$0.01");
    expect(formatCompactUsd(0.42)).toBe("$0.42");
    expect(formatCompactUsd(3.5)).toBe("$3.50");
    expect(formatCompactUsd(42.7)).toBe("$43");

    expect(formatCompactPercent(0)).toBe("0%");
    expect(formatCompactPercent(0.4)).toBe("<1%");
    expect(formatCompactPercent(3.25)).toBe("3.3%");
    expect(formatCompactPercent(24.6)).toBe("25%");
  });
});
