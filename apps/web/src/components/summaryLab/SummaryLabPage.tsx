import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  ModelSelection,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderModelPricing,
} from "@t3tools/contracts";
import type { ScopedThreadRef } from "@t3tools/client-runtime/state/models";
import {
  BotIcon,
  BrainIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  CircleDotIcon,
  ClockIcon,
  Code2Icon,
  GitBranchIcon,
  HistoryIcon,
  Loader2Icon,
  Maximize2Icon,
  MessageSquareIcon,
  Minimize2Icon,
  PlayIcon,
  RotateCcwIcon,
  SendIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SquareIcon,
  UserIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  useQuietThreadShells,
  useThreadHistory,
  useThreadProjection,
  useThreadVisibleTurnItems,
} from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { Button } from "../ui/button";
import { runSummaryLabPrompt } from "./summaryLabApi";
import {
  applySummaryDelta,
  buildCriticPrompt,
  buildSummarizerPrompt,
  DEFAULT_STEP_PROMPT_TEMPLATE,
  DEFAULT_SYSTEM_PROMPT,
  EMPTY_SUMMARY_TREE,
  formatTurnItem,
  formatTurnItemBody,
  parseSummaryDelta,
  type FormattedTurnItem,
  type SummaryNodeStatus,
  type SummaryTreeDelta,
  type SummaryTreeNode,
  type SummaryTreeState,
} from "./summaryTree";

interface ModelOption {
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly driver: string;
  readonly model: string;
  readonly label: string;
  readonly pricing?: ServerProviderModelPricing;
}

interface StepLogEntry {
  readonly step: number;
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly modelLabel: string;
  readonly prompt: string;
  readonly rawResponse: string;
  readonly delta: SummaryTreeDelta | null;
  readonly error: string | null;
  readonly durationMs: number;
  readonly itemCount?: number;
  readonly userInputCount?: number;
  readonly itemTokens?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly estimatedCostUsd?: number | null;
  readonly treeBefore?: SummaryTreeState;
  readonly summarizedRangeBefore?: PositionRange | null;
}

interface CriticMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly modelLabel?: string;
  readonly durationMs?: number;
}

const STORAGE_SYSTEM_PROMPT = "t3code.summaryLab.systemPrompt.v1";
const STORAGE_STEP_PROMPT = "t3code.summaryLab.stepPrompt.v1";
const SESSION_PREFIX = "t3code.summaryLab.session.v1:";

type RightTab = "tree" | "runs" | "prompts" | "critic";

interface PositionRange {
  readonly fromPos: number;
  readonly toPos: number;
}

interface SavedThreadSession {
  readonly tree: SummaryTreeState;
  readonly summarizedRange: PositionRange | null;
  readonly windowFromPos: number | null;
  readonly windowToPos: number | null;
  readonly stepLogs: ReadonlyArray<StepLogEntry>;
  readonly criticMessages: ReadonlyArray<CriticMessage>;
}

function readUrlParams(): URLSearchParams {
  if (typeof window === "undefined") return new URLSearchParams();
  return new URLSearchParams(window.location.search);
}

function readIntParam(params: URLSearchParams, key: string, fallback: number, min: number, max: number): number {
  const raw = params.get(key);
  if (raw === null) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function readBoolParam(params: URLSearchParams, key: string, fallback: boolean): boolean {
  const raw = params.get(key);
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return fallback;
}

function readTabParam(params: URLSearchParams): RightTab {
  const raw = params.get("tab");
  if (raw === "tree" || raw === "runs" || raw === "prompts" || raw === "critic") return raw;
  return "tree";
}

function readThreadSession(threadKey: string): SavedThreadSession | null {
  if (!threadKey || typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_PREFIX}${threadKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedThreadSession>;
    if (!parsed || typeof parsed !== "object" || !parsed.tree) return null;
    const rawRange = parsed.summarizedRange as Partial<PositionRange> | null | undefined;
    const summarizedRange =
      rawRange && typeof rawRange.fromPos === "number" && typeof rawRange.toPos === "number"
        ? { fromPos: rawRange.fromPos, toPos: rawRange.toPos }
        : null;
    return {
      tree: parsed.tree,
      summarizedRange,
      windowFromPos: typeof parsed.windowFromPos === "number" ? parsed.windowFromPos : null,
      windowToPos: typeof parsed.windowToPos === "number" ? parsed.windowToPos : null,
      stepLogs: Array.isArray(parsed.stepLogs) ? parsed.stepLogs : [],
      criticMessages: Array.isArray(parsed.criticMessages) ? parsed.criticMessages : [],
    };
  } catch {
    return null;
  }
}

function writeThreadSession(threadKey: string, session: SavedThreadSession): void {
  if (!threadKey || typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(`${SESSION_PREFIX}${threadKey}`, JSON.stringify(session));
  } catch {
    // ignore quota errors
  }
}

function clearThreadSession(threadKey: string): void {
  if (!threadKey || typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(`${SESSION_PREFIX}${threadKey}`);
  } catch {
    // ignore storage errors
  }
}

function formatItemTimestamp(ms: number | null): string | null {
  if (ms === null) return null;
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

function formatRelativeAge(ms: number | null): string | null {
  if (ms === null) return null;
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  return `${diffDays}d ago`;
}

function formatItemDuration(ms: number | null): string | null {
  if (ms === null || ms < 100) return null;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

function estimateTokensFromChars(chars: number): number {
  if (chars <= 0) return 0;
  return Math.max(1, Math.round(chars / 4));
}

function formatCompactCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 10_000) return `${(value / 1000).toFixed(1)}k`;
  return `${Math.round(value / 1000)}k`;
}

function formatCompactTokens(chars: number): string {
  return `~${formatCompactCount(estimateTokensFromChars(chars))} tok`;
}

function estimateCostUsd(
  inputTokens: number,
  outputTokens: number,
  pricing: ServerProviderModelPricing | undefined,
): number | null {
  if (!pricing) return null;
  return (
    (inputTokens * pricing.inputPerMillionUsd + outputTokens * pricing.outputPerMillionUsd) /
    1_000_000
  );
}

function formatUsdCost(cost: number | null | undefined): string {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return "n/a";
  if (cost === 0) return "$0";
  if (cost < 0.0001) return "<$0.0001";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(3)}`;
}

function readStoredString(key: string, fallback: string): string {
  try {
    const val = window.localStorage.getItem(key);
    return val && val.trim().length > 0 ? val : fallback;
  } catch {
    return fallback;
  }
}

function collectModelOptions(providers: ReadonlyArray<ServerProvider>): ModelOption[] {
  const out: ModelOption[] = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      out.push({
        key: `${provider.instanceId}::${model.slug}`,
        instanceId: provider.instanceId,
        driver: provider.driver,
        model: model.slug,
        label: `${provider.displayName ?? provider.instanceId} / ${model.name || model.slug}`,
        ...(model.pricing ? { pricing: model.pricing } : {}),
      });
    }
  }
  return out;
}

function pickDefaultCheapModel(options: ReadonlyArray<ModelOption>): string {
  const patterns = [
    (o: ModelOption) => o.driver === "codex" && /luna/i.test(o.model),
    (o: ModelOption) => /luna/i.test(o.model),
    (o: ModelOption) => o.driver === "claudeAgent" && /haiku/i.test(o.model),
    (o: ModelOption) => /haiku/i.test(o.model),
    (o: ModelOption) => /mini|flash/i.test(o.model),
  ];
  for (const match of patterns) {
    const found = options.find(match);
    if (found) return found.key;
  }
  return options[0]?.key ?? "";
}

function pickDefaultSmartModel(options: ReadonlyArray<ModelOption>): string {
  const patterns = [
    (o: ModelOption) => o.driver === "claudeAgent" && /opus/i.test(o.model),
    (o: ModelOption) => o.driver === "codex" && /astra/i.test(o.model),
    (o: ModelOption) => o.driver === "antigravity" && /neon|carbon/i.test(o.model),
    (o: ModelOption) => /opus|astra|sonnet|sol/i.test(o.model),
  ];
  for (const match of patterns) {
    const found = options.find(match);
    if (found) return found.key;
  }
  return options[0]?.key ?? "";
}

function statusBadge(status: SummaryNodeStatus) {
  switch (status) {
    case "done":
      return {
        icon: <CheckCircle2Icon className="size-3.5 text-emerald-400" />,
        className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
        label: "done",
      };
    case "in_progress":
      return {
        icon: <CircleDotIcon className="size-3.5 text-sky-400" />,
        className: "border-sky-500/40 bg-sky-500/15 text-sky-300",
        label: "in progress",
      };
    case "blocked":
      return {
        icon: <XCircleIcon className="size-3.5 text-red-400" />,
        className: "border-red-500/40 bg-red-500/15 text-red-300",
        label: "blocked",
      };
    case "dropped":
      return {
        icon: <XCircleIcon className="size-3.5 text-muted-foreground" />,
        className: "border-border bg-muted/40 text-muted-foreground line-through",
        label: "dropped",
      };
    default:
      return {
        icon: <CircleDashedIcon className="size-3.5 text-muted-foreground" />,
        className: "border-border bg-muted/40 text-muted-foreground",
        label: "pending",
      };
  }
}

function roleStyle(role: FormattedTurnItem["role"]) {
  switch (role) {
    case "user":
      return {
        icon: <UserIcon className="size-3.5 text-blue-400" />,
        badge: "bg-blue-500/15 text-blue-300 border-blue-500/30",
        bg: "bg-blue-500/[0.04]",
      };
    case "assistant":
      return {
        icon: <BotIcon className="size-3.5 text-emerald-400" />,
        badge: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
        bg: "bg-emerald-500/[0.03]",
      };
    case "thinking":
      return {
        icon: <BrainIcon className="size-3.5 text-amber-400" />,
        badge: "bg-amber-500/15 text-amber-300 border-amber-500/30",
        bg: "bg-amber-500/[0.04]",
      };
    case "tool":
      return {
        icon: <WrenchIcon className="size-3.5 text-cyan-400" />,
        badge: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
        bg: "bg-cyan-500/[0.03]",
      };
    default:
      return {
        icon: <Code2Icon className="size-3.5 text-muted-foreground" />,
        badge: "bg-muted text-muted-foreground border-border",
        bg: "bg-muted/20",
      };
  }
}

const MAX_RENDERED_WINDOW_ITEMS = 200;

const TranscriptItemCard = memo(function TranscriptItemCard({
  item,
  environmentId,
  isAlreadySummarized,
  maxItemChars,
}: {
  readonly item: FormattedTurnItem;
  readonly environmentId: EnvironmentId | null;
  readonly isAlreadySummarized: boolean;
  readonly maxItemChars: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const needsHydration = expanded && item.hasOmittedBody && environmentId !== null;
  const hydratedQuery = useEnvironmentQuery(
    needsHydration
      ? orchestrationEnvironment.turnItem({
          environmentId,
          input: { threadId: item.sourceThreadId, itemId: item.rawItemId },
        })
      : null,
  );

  const displayBody = useMemo(() => {
    if (expanded && hydratedQuery.data?.item) {
      return formatTurnItemBody(hydratedQuery.data.item).body;
    }
    return item.body;
  }, [expanded, hydratedQuery.data, item.body]);

  const isLong = item.hasOmittedBody || displayBody.length > 420 || displayBody.split("\n").length > 8;
  const style = roleStyle(item.role);
  const tsLabel = formatItemTimestamp(item.timestampMs);
  const ageLabel = formatRelativeAge(item.timestampMs);
  const durLabel = formatItemDuration(item.durationMs);
  const bodyChars = displayBody.length;
  const bodyTokens = estimateTokensFromChars(bodyChars);
  const isCappedForPrompt = bodyChars > maxItemChars;

  return (
    <div
      className={cn(
        "rounded-lg border p-2.5 text-xs transition-colors",
        style.bg,
        isAlreadySummarized
          ? "border-l-2 border-border/60 border-l-emerald-500/70"
          : "border-l-2 border-sky-500/40 border-l-sky-400",
      )}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <span
          className="font-mono text-[10px] text-muted-foreground"
          title={`Absolute thread position #${item.position}`}
        >
          #{item.position}
        </span>
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium",
            style.badge,
          )}
        >
          {style.icon}
          {item.label}
        </span>
        {tsLabel ? (
          <span
            className="font-mono text-[10px] text-muted-foreground"
            title={item.timestampMs ? new Date(item.timestampMs).toISOString() : undefined}
          >
            {tsLabel}
            {ageLabel ? ` (${ageLabel})` : ""}
            {durLabel ? ` · ${durLabel}` : ""}
          </span>
        ) : null}
        <span
          className={cn(
            "rounded border px-1 py-0 font-mono text-[10px]",
            isCappedForPrompt
              ? "border-amber-500/35 bg-amber-500/10 text-amber-300"
              : "border-border/50 bg-muted/30 text-muted-foreground",
          )}
          title={
            isCappedForPrompt
              ? `${bodyChars.toLocaleString()} chars (~${bodyTokens.toLocaleString()} tok); capped to ${maxItemChars.toLocaleString()} chars (~${estimateTokensFromChars(maxItemChars).toLocaleString()} tok) when sent to summarizer`
              : `${bodyChars.toLocaleString()} chars (~${bodyTokens.toLocaleString()} tokens)`
          }
        >
          {formatCompactTokens(bodyChars)}
          {isCappedForPrompt ? ` → ${formatCompactTokens(maxItemChars)}` : ""}
        </span>
        {item.hasOmittedBody && !hydratedQuery.data?.item ? (
          <span
            className="rounded border border-amber-500/40 bg-amber-500/10 px-1 py-0 text-[10px] text-amber-300"
            title="Full output was omitted on the wire; click Expand to fetch it from the server"
          >
            truncated
          </span>
        ) : null}
        {isAlreadySummarized ? (
          <span className="text-[10px] text-emerald-400">summarized</span>
        ) : (
          <span className="text-[10px] text-sky-400">in run window</span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {isLong ? (
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              title={
                expanded
                  ? "Collapse back to compact preview"
                  : item.hasOmittedBody
                    ? "Fetch full omitted content from the server and expand"
                    : "Expand full content"
              }
              className="inline-flex items-center gap-1 rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-foreground/40 hover:text-foreground"
            >
              {hydratedQuery.isPending ? (
                <Loader2Icon className="size-2.5 animate-spin" />
              ) : expanded ? (
                <Minimize2Icon className="size-2.5" />
              ) : (
                <Maximize2Icon className="size-2.5" />
              )}
              {expanded ? "Collapse" : item.hasOmittedBody ? "Fetch full" : "Expand"}
            </button>
          ) : null}
        </div>
      </div>
      {hydratedQuery.error ? (
        <div className="mb-1 text-[10px] text-red-400">
          Failed to fetch full item: {hydratedQuery.error}
        </div>
      ) : null}
      <pre
        className={cn(
          "overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-foreground/90",
          expanded ? "max-h-none" : "max-h-44",
        )}
      >
        {displayBody}
      </pre>
    </div>
  );
});

const CollapsedTurnGroup = memo(function CollapsedTurnGroup({
  items,
  labelPrefix,
  environmentId,
  summarizedRange,
  maxItemChars,
}: {
  readonly items: ReadonlyArray<FormattedTurnItem>;
  readonly labelPrefix?: string;
  readonly environmentId: EnvironmentId | null;
  readonly summarizedRange: PositionRange | null;
  readonly maxItemChars: number;
}) {
  const [open, setOpen] = useState(false);

  const stats = useMemo(() => {
    let totalChars = 0;
    let thinking = 0;
    let tools = 0;
    let assistant = 0;
    let other = 0;
    for (const item of items) {
      totalChars += item.body.length;
      if (item.role === "thinking") thinking += 1;
      else if (item.role === "tool") tools += 1;
      else if (item.role === "assistant") assistant += 1;
      else other += 1;
    }
    const breakdown = [
      assistant > 0 ? `${assistant} assistant` : "",
      thinking > 0 ? `${thinking} thinking` : "",
      tools > 0 ? `${tools} tools` : "",
      other > 0 ? `${other} other` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return { totalChars, breakdown };
  }, [items]);

  if (items.length === 0) return null;

  const firstPos = items[0]!.position;
  const lastPos = items[items.length - 1]!.position;

  return (
    <div className="ml-5 border-l-2 border-border/70 pl-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 border border-border/70 bg-muted/30 px-2.5 py-1.5 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
      >
        {open ? (
          <ChevronDownIcon className="size-3.5 shrink-0" />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0" />
        )}
        <span className="font-medium text-foreground">
          {labelPrefix ? `${labelPrefix}: ` : ""}
          {items.length} {items.length === 1 ? "entry" : "entries"}
        </span>
        <span className="font-mono text-[10px]">
          #{firstPos}–#{lastPos}
        </span>
        {stats.breakdown ? <span className="text-[10px]">({stats.breakdown})</span> : null}
        <span className="ml-auto border border-border/60 bg-background/60 px-1.5 py-0 font-mono text-[10px] text-foreground">
          {formatCompactTokens(stats.totalChars)}
        </span>
      </button>
      {open ? (
        <div className="mt-1.5 space-y-2">
          {items.map((item) => (
            <TranscriptItemCard
              key={`${item.id}-${item.position}`}
              item={item}
              environmentId={environmentId}
              isAlreadySummarized={
                summarizedRange !== null &&
                item.position >= summarizedRange.fromPos &&
                item.position <= summarizedRange.toPos
              }
              maxItemChars={maxItemChars}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
});

function SummaryTreeBranch({
  node,
  childrenByParent,
  activeNodeId,
  isLast,
  onSelectRange,
}: {
  readonly node: SummaryTreeNode;
  readonly childrenByParent: ReadonlyMap<string | null, ReadonlyArray<SummaryTreeNode>>;
  readonly activeNodeId: string | null;
  readonly isLast: boolean;
  readonly onSelectRange: (fromIndex: number, toIndex: number) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const children = childrenByParent.get(node.id) ?? [];
  const badge = statusBadge(node.status);
  const isActive = node.id === activeNodeId;

  const statusBorderClass =
    node.status === "done"
      ? "border-l-emerald-500"
      : node.status === "in_progress"
        ? "border-l-sky-400"
        : node.status === "blocked"
          ? "border-l-red-500"
          : "border-l-border";

  return (
    <li className="relative pl-7">
      {/* Vertical tree trunk line */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute left-0 top-0 w-0.5 bg-border",
          isLast ? "h-5" : "bottom-0",
        )}
      />
      {/* Horizontal branch connector into this item */}
      <span
        aria-hidden
        className="pointer-events-none absolute left-0 top-5 h-0.5 w-7 bg-border"
      />

      <div
        className={cn(
          "border border-l-4 px-3 py-2 transition-colors",
          statusBorderClass,
          isActive
            ? "border-sky-500/70 bg-sky-500/12"
            : "border-border/80 bg-card/80 hover:bg-card",
        )}
      >
        <div className="flex items-start gap-2">
          {children.length > 0 ? (
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground"
              title={collapsed ? "Expand subtree" : "Collapse subtree"}
            >
              {collapsed ? (
                <ChevronRightIcon className="size-3.5" />
              ) : (
                <ChevronDownIcon className="size-3.5" />
              )}
            </button>
          ) : null}
          <span className="mt-0.5 shrink-0">{badge.icon}</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10px] text-muted-foreground">{node.id}</span>
              <span
                className={cn(
                  "text-xs font-semibold text-foreground",
                  node.status === "dropped" && "line-through opacity-60",
                )}
              >
                {node.title}
              </span>
              <span
                className={cn(
                  "border px-1.5 py-0 text-[10px] font-medium leading-tight",
                  badge.className,
                )}
              >
                {badge.label}
              </span>
              {isActive ? (
                <span className="bg-sky-500/25 px-1.5 py-0 text-[10px] font-semibold leading-tight text-sky-200">
                  ACTIVE
                </span>
              ) : null}
              {children.length > 0 && collapsed ? (
                <span className="font-mono text-[10px] text-muted-foreground">
                  (+{children.length} nested)
                </span>
              ) : null}
              {node.sourceRange ? (
                <button
                  type="button"
                  onClick={() =>
                    onSelectRange(node.sourceRange!.fromIndex, node.sourceRange!.toIndex)
                  }
                  className="ml-auto border border-border/70 px-1.5 py-0 font-mono text-[10px] text-muted-foreground hover:border-sky-500/50 hover:text-foreground"
                  title="Jump transcript window to these source items"
                >
                  #{node.sourceRange.fromIndex}–#{node.sourceRange.toIndex}
                </button>
              ) : null}
            </div>
            {node.summary ? (
              <p className="mt-1 text-xs leading-snug text-foreground/85">{node.summary}</p>
            ) : null}
            {node.details ? (
              <p className="mt-1.5 border-t border-border/50 pt-1 font-mono text-[11px] text-muted-foreground">
                {node.details}
              </p>
            ) : null}
          </div>
        </div>
      </div>

      {!collapsed && children.length > 0 ? (
        <ul className="ml-6 mt-2 space-y-2">
          {children.map((child, idx) => (
            <SummaryTreeBranch
              key={child.id}
              node={child}
              childrenByParent={childrenByParent}
              activeNodeId={activeNodeId}
              isLast={idx === children.length - 1}
              onSelectRange={onSelectRange}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function SummaryLabPage() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const threadShells = useQuietThreadShells();
  const providers = useAtomValue(
    primaryEnvironmentId
      ? serverEnvironment.providersValueAtom(primaryEnvironmentId)
      : serverEnvironment.providersValueAtom("" as never),
  ) ?? EMPTY_SERVER_PROVIDERS;
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory);

  const sortedThreads = useMemo(
    () =>
      [...threadShells]
        .filter((t) => !t.archivedAt)
        .toSorted((a, b) => Date.parse(String(b.updatedAt)) - Date.parse(String(a.updatedAt))),
    [threadShells],
  );

  const [initialParams] = useState(() => readUrlParams());
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>(
    () => initialParams.get("thread") ?? "",
  );
  const [threadFilter, setThreadFilter] = useState("");

  useEffect(() => {
    if (!selectedThreadKey && sortedThreads.length > 0) {
      const first = sortedThreads[0]!;
      setSelectedThreadKey(`${first.environmentId}::${first.id}`);
    }
  }, [selectedThreadKey, sortedThreads]);

  const selectedThread = useMemo(
    () =>
      sortedThreads.find((t) => `${t.environmentId}::${t.id}` === selectedThreadKey) ?? null,
    [sortedThreads, selectedThreadKey],
  );

  const selectedRef: ScopedThreadRef | null = useMemo(
    () =>
      selectedThread
        ? { environmentId: selectedThread.environmentId, threadId: selectedThread.id }
        : null,
    [selectedThread],
  );

  const threadProjection = useThreadProjection(selectedRef);
  const visibleTurnItems = useThreadVisibleTurnItems(selectedRef);
  const threadHistory = useThreadHistory(selectedRef);

  const formattedItems = useMemo(
    () => visibleTurnItems.map((row, index) => formatTurnItem(row, index)),
    [visibleTurnItems],
  );

  const modelOptions = useMemo(() => collectModelOptions(providers), [providers]);
  const [summarizerModelKey, setSummarizerModelKey] = useState(
    () => initialParams.get("model") ?? "",
  );
  const [criticModelKey, setCriticModelKey] = useState(
    () => initialParams.get("critic") ?? "",
  );

  useEffect(() => {
    if (modelOptions.length === 0) return;
    if (!summarizerModelKey || !modelOptions.some((o) => o.key === summarizerModelKey)) {
      setSummarizerModelKey(pickDefaultCheapModel(modelOptions));
    }
    if (!criticModelKey || !modelOptions.some((o) => o.key === criticModelKey)) {
      setCriticModelKey(pickDefaultSmartModel(modelOptions));
    }
  }, [modelOptions, summarizerModelKey, criticModelKey]);

  const summarizerModel = modelOptions.find((o) => o.key === summarizerModelKey) ?? null;
  const criticModel = modelOptions.find((o) => o.key === criticModelKey) ?? null;

  // Active transcript window = exact range shown on the left & summarized on Run.
  const urlFromPos = readIntParam(initialParams, "from", -1, 0, 10_000_000);
  const urlToPos = readIntParam(initialParams, "to", -1, 0, 10_000_000);
  const [tree, setTree] = useState<SummaryTreeState>(
    () => readThreadSession(selectedThreadKey)?.tree ?? EMPTY_SUMMARY_TREE,
  );
  const [summarizedRange, setSummarizedRange] = useState<PositionRange | null>(
    () => readThreadSession(selectedThreadKey)?.summarizedRange ?? null,
  );
  const DEFAULT_INITIAL_WINDOW_SIZE = 5;
  const [windowFromPos, setWindowFromPos] = useState<number | null>(() =>
    urlFromPos >= 0
      ? urlFromPos
      : (readThreadSession(selectedThreadKey)?.windowFromPos ?? null),
  );
  const [windowToPos, setWindowToPos] = useState<number | null>(() =>
    urlToPos >= 0
      ? urlToPos
      : (readThreadSession(selectedThreadKey)?.windowToPos ?? null),
  );
  const [stepLogs, setStepLogs] = useState<ReadonlyArray<StepLogEntry>>(
    () => readThreadSession(selectedThreadKey)?.stepLogs ?? [],
  );
  const [isRunning, setIsRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Prompt & context window settings
  const [systemPrompt, setSystemPrompt] = useState(() =>
    readStoredString(STORAGE_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT),
  );
  const [stepPromptTemplate, setStepPromptTemplate] = useState(() =>
    readStoredString(STORAGE_STEP_PROMPT, DEFAULT_STEP_PROMPT_TEMPLATE),
  );
  const [recentContextCount, setRecentContextCount] = useState(() =>
    readIntParam(initialParams, "recent", 4, 0, 30),
  );
  const [pruneDoneAfterSteps, setPruneDoneAfterSteps] = useState(() =>
    readIntParam(initialParams, "prune", 3, 0, 50),
  );
  const [maxItemChars, setMaxItemChars] = useState(() =>
    readIntParam(initialParams, "maxChars", 1500, 200, 20000),
  );
  const [includeThinking, setIncludeThinking] = useState(() =>
    readBoolParam(initialParams, "thinking", true),
  );
  const [includeTools, setIncludeTools] = useState(() =>
    readBoolParam(initialParams, "tools", true),
  );

  // UI view controls
  const [rightTab, setRightTab] = useState<RightTab>(() => readTabParam(initialParams));
  const [showThinkingInChat, setShowThinkingInChat] = useState(() =>
    readBoolParam(initialParams, "showThinking", true),
  );
  const [showToolsInChat, setShowToolsInChat] = useState(() =>
    readBoolParam(initialParams, "showTools", true),
  );
  const [groupByUser, setGroupByUser] = useState(() =>
    readBoolParam(initialParams, "groupByUser", false),
  );
  const [inspectedStepIndex, setInspectedStepIndex] = useState<number | null>(null);

  // Critic chat state
  const [criticMessages, setCriticMessages] = useState<ReadonlyArray<CriticMessage>>(
    () => readThreadSession(selectedThreadKey)?.criticMessages ?? [],
  );
  const [criticInput, setCriticInput] = useState("");
  const [criticBusy, setCriticBusy] = useState(false);

  // Sync debug state to URL search params so refresh restores the exact view
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams();
    if (selectedThreadKey) params.set("thread", selectedThreadKey);
    if (summarizerModelKey) params.set("model", summarizerModelKey);
    if (criticModelKey) params.set("critic", criticModelKey);
    if (windowFromPos !== null) params.set("from", String(windowFromPos));
    if (windowToPos !== null) params.set("to", String(windowToPos));
    if (rightTab !== "tree") params.set("tab", rightTab);
    if (recentContextCount !== 4) params.set("recent", String(recentContextCount));
    if (pruneDoneAfterSteps !== 3) params.set("prune", String(pruneDoneAfterSteps));
    if (maxItemChars !== 1500) params.set("maxChars", String(maxItemChars));
    if (!includeThinking) params.set("thinking", "0");
    if (!includeTools) params.set("tools", "0");
    if (!showThinkingInChat) params.set("showThinking", "0");
    if (!showToolsInChat) params.set("showTools", "0");
    if (groupByUser) params.set("groupByUser", "1");
    const nextSearch = params.toString();
    const currentSearch = window.location.search.replace(/^\?/, "");
    if (nextSearch !== currentSearch) {
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
      window.history.replaceState(window.history.state, "", nextUrl);
    }
  }, [
    selectedThreadKey,
    summarizerModelKey,
    criticModelKey,
    windowFromPos,
    windowToPos,
    rightTab,
    recentContextCount,
    pruneDoneAfterSteps,
    maxItemChars,
    includeThinking,
    includeTools,
    showThinkingInChat,
    showToolsInChat,
    groupByUser,
  ]);

  // Persist custom prompts
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_SYSTEM_PROMPT, systemPrompt);
      window.localStorage.setItem(STORAGE_STEP_PROMPT, stepPromptTemplate);
    } catch {
      // ignore storage errors
    }
  }, [systemPrompt, stepPromptTemplate]);

  // Persist per-thread tree/range/logs/critic state in sessionStorage so refresh keeps progress
  useEffect(() => {
    if (!selectedThreadKey) return;
    writeThreadSession(selectedThreadKey, {
      tree,
      summarizedRange,
      windowFromPos,
      windowToPos,
      stepLogs,
      criticMessages,
    });
  }, [
    selectedThreadKey,
    tree,
    summarizedRange,
    windowFromPos,
    windowToPos,
    stepLogs,
    criticMessages,
  ]);

  const clearAll = () => {
    const hasWork = tree.nodes.length > 0 || stepLogs.length > 0 || criticMessages.length > 0;
    if (
      hasWork &&
      typeof window !== "undefined" &&
      !window.confirm(
        "Clear everything? This will reset the summary tree, all runs/deltas, evaluator chat, and move Start/End back to the beginning of the conversation.",
      )
    ) {
      return;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
    setTree(EMPTY_SUMMARY_TREE);
    setSummarizedRange(null);
    setStepLogs([]);
    setRunError(null);
    setInspectedStepIndex(null);
    setCriticMessages([]);
    setWindowFromPos(null);
    setWindowToPos(null);
    clearThreadSession(selectedThreadKey);
  };

  const undoFromStep = (stepIndex: number) => {
    const target = stepLogs[stepIndex];
    if (!target) return;
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
    setRunError(null);
    setInspectedStepIndex(null);
    if (target.treeBefore) {
      setTree(target.treeBefore);
    } else {
      // Fallback for older saved logs without snapshots: replay deltas 0..stepIndex-1
      let rebuilt = EMPTY_SUMMARY_TREE;
      for (let i = 0; i < stepIndex; i++) {
        const entry = stepLogs[i]!;
        if (entry.delta) {
          rebuilt = applySummaryDelta(rebuilt, entry.delta, {
            fromIndex: entry.fromIndex,
            toIndex: entry.toIndex,
          });
        }
      }
      setTree(rebuilt);
    }
    if (target.summarizedRangeBefore !== undefined) {
      setSummarizedRange(target.summarizedRangeBefore);
    } else if (stepIndex === 0) {
      setSummarizedRange(null);
    } else {
      const kept = stepLogs.slice(0, stepIndex);
      setSummarizedRange({
        fromPos: Math.min(...kept.map((l) => l.fromIndex)),
        toPos: Math.max(...kept.map((l) => l.toIndex)),
      });
    }
    setStepLogs((prev) => prev.slice(0, stepIndex));
    // Snap the transcript window straight back to the undone run's range so it's ready to re-run
    setWindowFromPos(target.fromIndex);
    setWindowToPos(target.toIndex);
  };

  // Restore saved session (or start fresh) when switching threads
  const prevThreadKeyRef = useRef<string>(selectedThreadKey);
  useEffect(() => {
    if (prevThreadKeyRef.current === selectedThreadKey) return;
    prevThreadKeyRef.current = selectedThreadKey;
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
    setRunError(null);
    setInspectedStepIndex(null);
    const saved = readThreadSession(selectedThreadKey);
    if (saved) {
      setTree(saved.tree);
      setSummarizedRange(saved.summarizedRange);
      setWindowFromPos(saved.windowFromPos);
      setWindowToPos(saved.windowToPos);
      setStepLogs(saved.stepLogs);
      setCriticMessages(saved.criticMessages);
    } else {
      setTree(EMPTY_SUMMARY_TREE);
      setSummarizedRange(null);
      setWindowFromPos(null);
      setWindowToPos(null);
      setStepLogs([]);
      setCriticMessages([]);
    }
  }, [selectedThreadKey]);

  const firstLoadedPos = formattedItems[0]?.position ?? 0;
  const lastLoadedPos = formattedItems[formattedItems.length - 1]?.position ?? 0;

  // Helper: compute a chunk-sized range starting at the first loaded item >= startPos
  const computeRangeFrom = (fromPos: number, size: number): PositionRange | null => {
    if (formattedItems.length === 0) return null;
    const startIdx = formattedItems.findIndex((item) => item.position >= fromPos);
    if (startIdx === -1) return null;
    const endIdx = Math.min(formattedItems.length - 1, startIdx + Math.max(1, size) - 1);
    return {
      fromPos: formattedItems[startIdx]!.position,
      toPos: formattedItems[endIdx]!.position,
    };
  };

  // Effective active window shown in the transcript pane & sent to the summarizer on Run
  const effectiveWindow: PositionRange = useMemo(() => {
    if (formattedItems.length === 0) return { fromPos: 0, toPos: 0 };
    const from = windowFromPos ?? firstLoadedPos;
    if (windowToPos !== null && windowToPos >= from) {
      return { fromPos: from, toPos: windowToPos };
    }
    const auto = computeRangeFrom(from, DEFAULT_INITIAL_WINDOW_SIZE);
    return auto ?? { fromPos: from, toPos: lastLoadedPos };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formattedItems, windowFromPos, windowToPos, firstLoadedPos, lastLoadedPos]);

  const activeWindowItems = useMemo(
    () =>
      formattedItems.filter(
        (item) =>
          item.position >= effectiveWindow.fromPos && item.position <= effectiveWindow.toPos,
      ),
    [formattedItems, effectiveWindow],
  );

  const windowSpanCount = Math.max(1, activeWindowItems.length || DEFAULT_INITIAL_WINDOW_SIZE);

  // Next unsummarized chunk immediately following summarizedRange.toPos (same size as current window)
  const nextUnsummarizedRange: PositionRange | null = useMemo(() => {
    if (!summarizedRange) return null;
    return computeRangeFrom(summarizedRange.toPos + 1, windowSpanCount);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formattedItems, summarizedRange, windowSpanCount]);

  const isViewingNextUnsummarized =
    nextUnsummarizedRange !== null &&
    effectiveWindow.fromPos === nextUnsummarizedRange.fromPos &&
    effectiveWindow.toPos === nextUnsummarizedRange.toPos;

  const displayedWindowItems = useMemo(
    () =>
      activeWindowItems.filter((item) => {
        if (!showThinkingInChat && item.role === "thinking") return false;
        if (!showToolsInChat && item.role === "tool") return false;
        return true;
      }),
    [activeWindowItems, showThinkingInChat, showToolsInChat],
  );

  const renderedWindowItems = useMemo(
    () => displayedWindowItems.slice(0, MAX_RENDERED_WINDOW_ITEMS),
    [displayedWindowItems],
  );

  const groupedWindowSections = useMemo(() => {
    const sections: Array<{
      readonly userItem: FormattedTurnItem | null;
      readonly children: FormattedTurnItem[];
    }> = [];
    for (const item of renderedWindowItems) {
      if (item.role === "user") {
        sections.push({ userItem: item, children: [] });
      } else {
        if (sections.length === 0) {
          sections.push({ userItem: null, children: [item] });
        } else {
          sections[sections.length - 1]!.children.push(item);
        }
      }
    }
    return sections;
  }, [renderedWindowItems]);

  const shiftWindow = (direction: -1 | 1) => {
    if (formattedItems.length === 0) return;
    if (direction === 1) {
      const next = computeRangeFrom(effectiveWindow.toPos + 1, windowSpanCount);
      if (next) {
        setWindowFromPos(next.fromPos);
        setWindowToPos(next.toPos);
      }
    } else {
      let prevEndIdx = -1;
      for (let i = formattedItems.length - 1; i >= 0; i--) {
        if (formattedItems[i]!.position < effectiveWindow.fromPos) {
          prevEndIdx = i;
          break;
        }
      }
      if (prevEndIdx >= 0) {
        const prevStartIdx = Math.max(0, prevEndIdx - windowSpanCount + 1);
        setWindowFromPos(formattedItems[prevStartIdx]!.position);
        setWindowToPos(formattedItems[prevEndIdx]!.position);
      }
    }
  };

  const minContextPos = summarizedRange?.fromPos ?? effectiveWindow.fromPos;

  const previewNextPrompt = useMemo(() => {
    if (activeWindowItems.length === 0) {
      return "(no loaded items in the selected Start..End window)";
    }
    return buildSummarizerPrompt({
      systemPrompt,
      stepPromptTemplate,
      tree,
      allItems: formattedItems,
      fromIndex: effectiveWindow.fromPos,
      toIndex: effectiveWindow.toPos,
      minContextIndex: minContextPos,
      recentContextCount,
      pruneDoneAfterSteps,
      maxItemChars,
      includeThinking,
      includeTools,
    });
  }, [
    systemPrompt,
    stepPromptTemplate,
    tree,
    formattedItems,
    activeWindowItems.length,
    effectiveWindow,
    minContextPos,
    recentContextCount,
    pruneDoneAfterSteps,
    maxItemChars,
    includeThinking,
    includeTools,
  ]);

  const runWindow = async () => {
    if (isRunning || !summarizerModel || activeWindowItems.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRunError(null);

    const fromPos = activeWindowItems[0]!.position;
    const toPos = activeWindowItems[activeWindowItems.length - 1]!.position;

    try {
      const prompt = buildSummarizerPrompt({
        systemPrompt,
        stepPromptTemplate,
        tree,
        allItems: formattedItems,
        fromIndex: fromPos,
        toIndex: toPos,
        minContextIndex: minContextPos,
        recentContextCount,
        pruneDoneAfterSteps,
        maxItemChars,
        includeThinking,
        includeTools,
      });
      const selection: ModelSelection = {
        instanceId: summarizerModel.instanceId,
        model: summarizerModel.model,
      };
      const result = await runSummaryLabPrompt({
        prompt,
        modelSelection: selection,
        signal: controller.signal,
      });
      const parsed = parseSummaryDelta(result.text);
      const nextTree = parsed.delta
        ? applySummaryDelta(tree, parsed.delta, { fromIndex: fromPos, toIndex: toPos })
        : tree;
      const itemCount = activeWindowItems.length;
      const userInputCount = activeWindowUserCount;
      const itemTokens = estimateTokensFromChars(activeWindowStats.newChars);
      const inputTokens = estimateTokensFromChars(prompt.length);
      const outputTokens = estimateTokensFromChars(result.text.length);
      const costUsd = estimateCostUsd(inputTokens, outputTokens, summarizerModel.pricing);
      const log: StepLogEntry = {
        step: tree.stepCount + 1,
        fromIndex: fromPos,
        toIndex: toPos,
        modelLabel: summarizerModel.label,
        prompt,
        rawResponse: result.text,
        delta: parsed.delta,
        error: parsed.error,
        durationMs: result.durationMs,
        itemCount,
        userInputCount,
        itemTokens,
        inputTokens,
        outputTokens,
        estimatedCostUsd: costUsd,
        treeBefore: tree,
        summarizedRangeBefore: summarizedRange,
      };
      setTree(nextTree);
      setStepLogs((prev) => [...prev, log]);
      if (parsed.error) {
        setRunError(`Step ${log.step} parse error: ${parsed.error}`);
      } else {
        setSummarizedRange((prev) =>
          prev
            ? {
                fromPos: Math.min(prev.fromPos, fromPos),
                toPos: Math.max(prev.toPos, toPos),
              }
            : { fromPos, toPos },
        );
        // Automatically shift the window forward by the same item count to the next unsummarized range
        const nextRange = computeRangeFrom(toPos + 1, windowSpanCount);
        if (nextRange) {
          setWindowFromPos(nextRange.fromPos);
          setWindowToPos(nextRange.toPos);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setRunError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      abortRef.current = null;
      setIsRunning(false);
    }
  };

  const handleSendCritic = async (questionText: string) => {
    const question = questionText.trim();
    if (!question || criticBusy || !criticModel) return;
    setCriticBusy(true);
    setCriticInput("");
    const userMsg: CriticMessage = { role: "user", text: question };
    const nextHistory = [...criticMessages, userMsg];
    setCriticMessages(nextHistory);
    try {
      const criticItems = summarizedRange
        ? formattedItems.filter(
            (item) =>
              item.position >= summarizedRange.fromPos && item.position <= summarizedRange.toPos,
          )
        : activeWindowItems;
      const prompt = buildCriticPrompt({
        tree,
        items: criticItems,
        history: criticMessages.map((m) => ({ role: m.role, text: m.text })),
        question,
      });
      const result = await runSummaryLabPrompt({
        prompt,
        modelSelection: {
          instanceId: criticModel.instanceId,
          model: criticModel.model,
        },
      });
      setCriticMessages([
        ...nextHistory,
        {
          role: "assistant",
          text: result.text,
          modelLabel: criticModel.label,
          durationMs: result.durationMs,
        },
      ]);
    } catch (error) {
      setCriticMessages([
        ...nextHistory,
        {
          role: "assistant",
          text: `Error: ${error instanceof Error ? error.message : String(error)}`,
        },
      ]);
    } finally {
      setCriticBusy(false);
    }
  };

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, SummaryTreeNode[]>();
    const validIds = new Set(tree.nodes.map((n) => n.id));
    for (const node of tree.nodes) {
      const parentKey = node.parentId && validIds.has(node.parentId) ? node.parentId : null;
      const list = map.get(parentKey);
      if (list) list.push(node);
      else map.set(parentKey, [node]);
    }
    return map;
  }, [tree.nodes]);

  const rootNodes = childrenByParent.get(null) ?? [];

  const filteredThreads = useMemo(() => {
    const q = threadFilter.trim().toLowerCase();
    if (!q) return sortedThreads.slice(0, 60);
    return sortedThreads
      .filter((t) => (t.title || t.id).toLowerCase().includes(q))
      .slice(0, 60);
  }, [sortedThreads, threadFilter]);

  const inspectedStep =
    inspectedStepIndex !== null ? stepLogs[inspectedStepIndex] ?? null : null;

  const loadedTimeSpan = useMemo(() => {
    let earliest: number | null = null;
    let latest: number | null = null;
    for (const item of formattedItems) {
      if (item.timestampMs === null) continue;
      if (earliest === null || item.timestampMs < earliest) earliest = item.timestampMs;
      if (latest === null || item.timestampMs > latest) latest = item.timestampMs;
    }
    return { earliest, latest };
  }, [formattedItems]);

  const totalVisibleInThread = selectedThread?.visibleItemCount ?? formattedItems.length;
  const unloadedOlderCount = Math.max(0, totalVisibleInThread - formattedItems.length);

  const activeWindowStats = useMemo(() => {
    if (activeWindowItems.length === 0) {
      return { newChars: 0, promptChars: 0 };
    }
    let newChars = 0;
    for (const item of activeWindowItems) {
      if (!includeThinking && item.role === "thinking") continue;
      if (!includeTools && item.role === "tool") continue;
      newChars += Math.min(item.body.length, maxItemChars);
    }
    return { newChars, promptChars: previewNextPrompt.length };
  }, [activeWindowItems, includeThinking, includeTools, maxItemChars, previewNextPrompt]);

  const totalLoadedUserCount = useMemo(
    () => formattedItems.filter((item) => item.role === "user").length,
    [formattedItems],
  );
  const activeWindowUserCount = useMemo(
    () => activeWindowItems.filter((item) => item.role === "user").length,
    [activeWindowItems],
  );

  const runTotals = useMemo(() => {
    let totalItems = 0;
    let totalUserInputs = 0;
    let totalItemTokens = 0;
    let totalIn = 0;
    let totalOut = 0;
    let totalCost = 0;
    let hasCost = false;
    let totalDurationMs = 0;
    for (const log of stepLogs) {
      if (typeof log.itemCount === "number") {
        totalItems += log.itemCount;
      } else {
        totalItems += formattedItems.filter(
          (item) => item.position >= log.fromIndex && item.position <= log.toIndex,
        ).length;
      }
      if (typeof log.userInputCount === "number") {
        totalUserInputs += log.userInputCount;
      } else {
        totalUserInputs += formattedItems.filter(
          (item) =>
            item.role === "user" && item.position >= log.fromIndex && item.position <= log.toIndex,
        ).length;
      }
      if (typeof log.itemTokens === "number") {
        totalItemTokens += log.itemTokens;
      } else {
        let chars = 0;
        for (const item of formattedItems) {
          if (item.position < log.fromIndex || item.position > log.toIndex) continue;
          chars += Math.min(item.body.length, maxItemChars);
        }
        totalItemTokens += estimateTokensFromChars(chars);
      }
      totalIn += log.inputTokens ?? estimateTokensFromChars(log.prompt.length);
      totalOut += log.outputTokens ?? estimateTokensFromChars(log.rawResponse.length);
      totalDurationMs += log.durationMs;
      if (typeof log.estimatedCostUsd === "number") {
        totalCost += log.estimatedCostUsd;
        hasCost = true;
      }
    }
    return {
      totalItems,
      totalUserInputs,
      totalItemTokens,
      totalIn,
      totalOut,
      totalCost: hasCost ? totalCost : null,
      totalDurationMs,
    };
  }, [stepLogs, formattedItems, maxItemChars]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 bg-card/40 px-4 py-2.5">
        <div className="flex items-center gap-2 pr-2">
          <GitBranchIcon className="size-4 text-sky-400" />
          <h1 className="text-sm font-semibold">Summary Tree Lab</h1>
        </div>

        {/* Thread selector */}
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={threadFilter}
            onChange={(e) => setThreadFilter(e.target.value)}
            placeholder="Filter threads..."
            className="h-7 w-32 rounded border border-border/70 bg-background px-2 text-xs outline-none focus:border-sky-500/60"
          />
          <select
            value={selectedThreadKey}
            onChange={(e) => setSelectedThreadKey(e.target.value)}
            className="h-7 max-w-[260px] rounded border border-border/70 bg-background px-2 text-xs outline-none focus:border-sky-500/60"
          >
            {filteredThreads.map((t) => (
              <option key={`${t.environmentId}::${t.id}`} value={`${t.environmentId}::${t.id}`}>
                {t.title || t.id}
              </option>
            ))}
          </select>
          {threadHistory.hasMoreHistory && selectedRef ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={threadHistory.loading}
              title="Fetch all earlier turns from the beginning of this thread so nothing is cut off"
              onClick={() =>
                void loadEarlierHistory({
                  environmentId: selectedRef.environmentId,
                  input: { threadId: selectedRef.threadId, throughStart: true },
                })
              }
            >
              {threadHistory.loading ? (
                <Loader2Icon className="mr-1 size-3 animate-spin" />
              ) : (
                <HistoryIcon className="mr-1 size-3" />
              )}
              Load full history{unloadedOlderCount > 0 ? ` (+${unloadedOlderCount})` : ""}
            </Button>
          ) : null}
        </div>

        {/* Summarizer model */}
        <div className="ml-auto flex items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">Model:</span>
          <select
            value={summarizerModelKey}
            onChange={(e) => setSummarizerModelKey(e.target.value)}
            title="Cheap model used to incrementally update the summary tree"
            className="h-7 max-w-[220px] rounded border border-border/70 bg-background px-2 text-xs outline-none focus:border-sky-500/60"
          >
            {modelOptions.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Status strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/20 px-4 py-1 text-[11px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Summarized:{" "}
            <strong className="text-foreground">
              {summarizedRange
                ? `#${summarizedRange.fromPos}–#${summarizedRange.toPos}`
                : "none yet"}
            </strong>{" "}
            ({tree.stepCount} steps, {tree.nodes.length} nodes)
          </span>
          <span>
            Loaded:{" "}
            <strong className="text-foreground">
              #{firstLoadedPos}–#{lastLoadedPos}
            </strong>{" "}
            ({formattedItems.length.toLocaleString()}
            {unloadedOlderCount > 0 ? ` / ${totalVisibleInThread.toLocaleString()}` : ""} items,{" "}
            {totalLoadedUserCount.toLocaleString()} user)
          </span>
          {loadedTimeSpan.earliest !== null && loadedTimeSpan.latest !== null ? (
            <span
              className="flex items-center gap-1"
              title="Earliest to latest timestamp currently loaded in this transcript"
            >
              <ClockIcon className="size-3" />
              {formatItemTimestamp(loadedTimeSpan.earliest)} (
              {formatRelativeAge(loadedTimeSpan.earliest)}) →{" "}
              {formatItemTimestamp(loadedTimeSpan.latest)}
            </span>
          ) : null}
          {threadProjection === null && selectedRef ? (
            <span className="flex items-center gap-1 text-amber-400">
              <Loader2Icon className="size-3 animate-spin" /> Loading thread...
            </span>
          ) : null}
          {runError ? <span className="text-red-400">{runError}</span> : null}
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-2">
        {/* LEFT: Active Window Transcript (everything shown here is what Run summarizes) */}
        <div className="flex min-h-0 flex-col border-r border-border/70">
          <div className="flex flex-wrap items-center gap-2 border-b border-border/60 bg-card/30 px-3 py-1.5">
            <label
              className="flex items-center gap-1 text-[11px] text-muted-foreground"
              title="Start item position (inclusive) of the window to view and summarize"
            >
              Start:
              <input
                type="number"
                min={firstLoadedPos}
                max={lastLoadedPos}
                value={effectiveWindow.fromPos}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (Number.isFinite(parsed) && parsed >= 0) {
                    const nextFrom = Math.round(parsed);
                    setWindowFromPos(nextFrom);
                    if (windowToPos !== null && windowToPos < nextFrom) {
                      setWindowToPos(nextFrom);
                    }
                  }
                }}
                className="h-6 w-20 rounded border border-border/70 bg-background px-1.5 font-mono text-xs text-foreground outline-none focus:border-sky-500/60"
              />
            </label>
            <label
              className="flex items-center gap-1 text-[11px] text-muted-foreground"
              title="End item position (inclusive) of the window to view and summarize"
            >
              End:
              <input
                type="number"
                min={effectiveWindow.fromPos}
                max={lastLoadedPos}
                value={effectiveWindow.toPos}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (Number.isFinite(parsed) && parsed >= 0) {
                    setWindowToPos(Math.round(parsed));
                  }
                }}
                className="h-6 w-20 rounded border border-border/70 bg-background px-1.5 font-mono text-xs text-foreground outline-none focus:border-sky-500/60"
              />
            </label>
            <span className="font-mono text-[11px] text-muted-foreground">
              {activeWindowItems.length} items ({activeWindowUserCount} user ·{" "}
              {formatCompactTokens(activeWindowStats.newChars)})
            </span>
            {isRunning ? (
              <Button
                type="button"
                size="xs"
                variant="destructive"
                title="Abort the currently running summarization request"
                onClick={() => abortRef.current?.abort()}
              >
                <SquareIcon className="mr-1 size-3" />
                Stop
              </Button>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={activeWindowItems.length === 0 || !summarizerModel}
                title={`Run the summarizer on these ${activeWindowItems.length} items (#${effectiveWindow.fromPos}–#${effectiveWindow.toPos}, ~${estimateTokensFromChars(activeWindowStats.newChars).toLocaleString()} content tok · ~${estimateTokensFromChars(activeWindowStats.promptChars).toLocaleString()} total prompt tok), then advance forward by ${windowSpanCount} items`}
                onClick={() => void runWindow()}
              >
                <PlayIcon className="mr-1 size-3" />
                Run ({activeWindowItems.length > 0 ? formatCompactTokens(activeWindowStats.promptChars) : "0"})
              </Button>
            )}
            <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-muted-foreground">
              <label
                className="flex cursor-pointer items-center gap-1"
                title="Show each user message with all subsequent thinking, tools, and replies collapsed underneath it"
              >
                <input
                  type="checkbox"
                  checked={groupByUser}
                  onChange={(e) => setGroupByUser(e.target.checked)}
                />
                Collapse under user
              </label>
              <label
                className="flex cursor-pointer items-center gap-1"
                title="Show or hide thinking/reasoning blocks in this transcript pane"
              >
                <input
                  type="checkbox"
                  checked={showThinkingInChat}
                  onChange={(e) => setShowThinkingInChat(e.target.checked)}
                />
                Thinking
              </label>
              <label
                className="flex cursor-pointer items-center gap-1"
                title="Show or hide tool call / command / file change blocks in this transcript pane"
              >
                <input
                  type="checkbox"
                  checked={showToolsInChat}
                  onChange={(e) => setShowToolsInChat(e.target.checked)}
                />
                Tools
              </label>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={effectiveWindow.fromPos <= firstLoadedPos}
                title={`Shift window back by ${windowSpanCount} items`}
                onClick={() => shiftWindow(-1)}
                className="inline-flex items-center rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-40"
              >
                <ChevronLeftIcon className="size-3" />
                Prev
              </button>
              <button
                type="button"
                disabled={effectiveWindow.toPos >= lastLoadedPos}
                title={`Shift window forward by ${windowSpanCount} items`}
                onClick={() => shiftWindow(1)}
                className="inline-flex items-center rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-40"
              >
                Next
                <ChevronRightIcon className="size-3" />
              </button>
              {nextUnsummarizedRange && !isViewingNextUnsummarized ? (
                <button
                  type="button"
                  title={`Reset window back to the next unsummarized chunk (#${nextUnsummarizedRange.fromPos}–#${nextUnsummarizedRange.toPos})`}
                  onClick={() => {
                    setWindowFromPos(nextUnsummarizedRange.fromPos);
                    setWindowToPos(nextUnsummarizedRange.toPos);
                  }}
                  className="rounded border border-sky-500/50 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300 hover:bg-sky-500/25"
                >
                  Next unsummarized (#{nextUnsummarizedRange.fromPos}–#{nextUnsummarizedRange.toPos})
                </button>
              ) : null}
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {threadHistory.hasMoreHistory && selectedRef ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <span>
                  Loaded starts at{" "}
                  <strong>
                    #{firstLoadedPos} ({formatItemTimestamp(loadedTimeSpan.earliest) ?? "recent"})
                  </strong>
                  {unloadedOlderCount > 0
                    ? ` — ${unloadedOlderCount.toLocaleString()} older items not loaded.`
                    : " — earlier history not loaded."}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={threadHistory.loading}
                    title="Fetch the next older page of items"
                    onClick={() =>
                      void loadEarlierHistory({
                        environmentId: selectedRef.environmentId,
                        input: { threadId: selectedRef.threadId },
                      })
                    }
                  >
                    {threadHistory.loading ? (
                      <Loader2Icon className="mr-1 size-3 animate-spin" />
                    ) : (
                      <HistoryIcon className="mr-1 size-3" />
                    )}
                    Load older page
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={threadHistory.loading}
                    title="Fetch all earlier turns all the way back to item #0"
                    onClick={() =>
                      void loadEarlierHistory({
                        environmentId: selectedRef.environmentId,
                        input: { threadId: selectedRef.threadId, throughStart: true },
                      })
                    }
                  >
                    Load all
                  </Button>
                </div>
              </div>
            ) : null}
            {displayedWindowItems.length > MAX_RENDERED_WINDOW_ITEMS ? (
              <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                Showing first {MAX_RENDERED_WINDOW_ITEMS} of{" "}
                {displayedWindowItems.length.toLocaleString()} items in this Start..End range to
                keep the browser responsive.
              </div>
            ) : null}
            {renderedWindowItems.length === 0 ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                No loaded items in #{effectiveWindow.fromPos}–#{effectiveWindow.toPos}.
              </div>
            ) : groupByUser ? (
              groupedWindowSections.map((section, sectionIdx) => (
                <div
                  key={section.userItem ? `u-${section.userItem.position}` : `lead-${sectionIdx}`}
                  className="space-y-1.5"
                >
                  {section.userItem ? (
                    <TranscriptItemCard
                      item={section.userItem}
                      environmentId={selectedRef?.environmentId ?? null}
                      isAlreadySummarized={
                        summarizedRange !== null &&
                        section.userItem.position >= summarizedRange.fromPos &&
                        section.userItem.position <= summarizedRange.toPos
                      }
                      maxItemChars={maxItemChars}
                    />
                  ) : null}
                  {section.children.length > 0 ? (
                    <CollapsedTurnGroup
                      items={section.children}
                      {...(section.userItem === null ? { labelPrefix: "Before first user input" } : {})}
                      environmentId={selectedRef?.environmentId ?? null}
                      summarizedRange={summarizedRange}
                      maxItemChars={maxItemChars}
                    />
                  ) : null}
                </div>
              ))
            ) : (
              renderedWindowItems.map((item) => (
                <TranscriptItemCard
                  key={`${item.id}-${item.position}`}
                  item={item}
                  environmentId={selectedRef?.environmentId ?? null}
                  isAlreadySummarized={
                    summarizedRange !== null &&
                    item.position >= summarizedRange.fromPos &&
                    item.position <= summarizedRange.toPos
                  }
                  maxItemChars={maxItemChars}
                />
              ))
            )}
          </div>
        </div>

        {/* RIGHT: Tree / Runs & Deltas / Prompts / Critic Tabs */}
        <div className="flex min-h-0 flex-col">
          <div className="flex flex-wrap items-center gap-1 border-b border-border/60 bg-card/30 px-3 py-1.5">
            <button
              type="button"
              onClick={() => setRightTab("tree")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors",
                rightTab === "tree"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <GitBranchIcon className="size-3.5" />
              Tree ({tree.nodes.length})
            </button>
            <button
              type="button"
              onClick={() => setRightTab("runs")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors",
                rightTab === "runs"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <HistoryIcon className="size-3.5" />
              Runs &amp; Deltas ({stepLogs.length})
            </button>
            <button
              type="button"
              onClick={() => setRightTab("prompts")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors",
                rightTab === "prompts"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <SlidersHorizontalIcon className="size-3.5" />
              Prompts &amp; Input
            </button>
            <button
              type="button"
              onClick={() => setRightTab("critic")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors",
                rightTab === "critic"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <SparklesIcon className="size-3.5" />
              Evaluator ({criticMessages.length})
            </button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="ml-auto text-muted-foreground hover:text-red-300"
              title="Clear everything (asks for confirmation): resets tree, all runs/deltas, evaluator chat, and moves Start/End back to the beginning"
              onClick={clearAll}
            >
              <RotateCcwIcon className="mr-1 size-3" />
              Clear
            </Button>
          </div>

          {/* TAB 1: PURE TREE VIEW */}
          {rightTab === "tree" ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {stepLogs.length > 0 ? (
                <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 border border-border/80 bg-card/50 px-3 py-1.5 text-[11px] text-muted-foreground">
                  <span>
                    Items input:{" "}
                    <strong className="font-mono text-foreground">
                      {runTotals.totalItems.toLocaleString()}
                    </strong>{" "}
                    (<strong className="font-mono text-blue-300">{runTotals.totalUserInputs.toLocaleString()} user</strong>)
                    {summarizedRange
                      ? ` · #${summarizedRange.fromPos}–#${summarizedRange.toPos}`
                      : ""}
                  </span>
                  <span title="Estimated tokens of the conversation items fed into the summarizer">
                    Item tokens:{" "}
                    <strong className="font-mono text-foreground">
                      ~{runTotals.totalItemTokens.toLocaleString()}
                    </strong>
                  </span>
                  <span title="Total prompt input / delta output tokens across all summarizer runs">
                    Model:{" "}
                    <strong className="font-mono text-foreground">
                      ~{runTotals.totalIn.toLocaleString()} in / ~
                      {runTotals.totalOut.toLocaleString()} out
                    </strong>
                  </span>
                  <span>
                    Spend:{" "}
                    <strong className="font-mono text-emerald-400">
                      {formatUsdCost(runTotals.totalCost)}
                    </strong>
                  </span>
                  <span className="ml-auto font-mono">
                    {stepLogs.length} {stepLogs.length === 1 ? "run" : "runs"} ·{" "}
                    {(runTotals.totalDurationMs / 1000).toFixed(1)}s
                  </span>
                </div>
              ) : null}
              {!tree.goal && rootNodes.length === 0 ? (
                <div className="border border-dashed border-border/70 py-12 text-center text-xs text-muted-foreground">
                  No summary tree yet — click <strong>Run</strong> above the transcript to summarize
                  the selected Start..End range.
                </div>
              ) : (
                <div>
                  {/* Root node of the tree */}
                  <div className="flex items-start gap-2 border border-border bg-card px-3 py-2.5">
                    <GitBranchIcon className="mt-0.5 size-4 shrink-0 text-sky-400" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        Root Goal
                      </div>
                      <div className="text-sm font-semibold text-foreground">
                        {tree.goal || "(unset goal)"}
                      </div>
                    </div>
                  </div>
                  {rootNodes.length > 0 ? (
                    <ul className="ml-5 mt-2 space-y-2">
                      {rootNodes.map((node, idx) => (
                        <SummaryTreeBranch
                          key={node.id}
                          node={node}
                          childrenByParent={childrenByParent}
                          activeNodeId={tree.activeNodeId}
                          isLast={idx === rootNodes.length - 1}
                          onSelectRange={(from, to) => {
                            setWindowFromPos(from);
                            setWindowToPos(to);
                          }}
                        />
                      ))}
                    </ul>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}

          {/* TAB 2: RUNS & DELTAS (tokens, cost, and what changed per run) */}
          {rightTab === "runs" ? (
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs">
              {stepLogs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border/60 py-12 text-center text-xs text-muted-foreground">
                  No runs yet. Each time you click <strong>Run</strong>, its delta, token counts,
                  and estimated cost will be logged here.
                </div>
              ) : (
                <>
                  {/* Cumulative run totals */}
                  <div className="flex flex-wrap items-center gap-4 border border-border/70 bg-card/50 px-3 py-2 text-[11px]">
                    <span>
                      Runs: <strong className="text-foreground">{stepLogs.length}</strong>
                    </span>
                    <span>
                      Items:{" "}
                      <strong className="font-mono text-foreground">
                        {runTotals.totalItems.toLocaleString()}
                      </strong>{" "}
                      (<strong className="font-mono text-blue-300">{runTotals.totalUserInputs.toLocaleString()} user</strong>)
                    </span>
                    <span>
                      Input:{" "}
                      <strong className="font-mono text-foreground">
                        ~{runTotals.totalIn.toLocaleString()} tok
                      </strong>
                    </span>
                    <span>
                      Output:{" "}
                      <strong className="font-mono text-foreground">
                        ~{runTotals.totalOut.toLocaleString()} tok
                      </strong>
                    </span>
                    <span>
                      Est. Cost:{" "}
                      <strong className="font-mono text-emerald-400">
                        {formatUsdCost(runTotals.totalCost)}
                      </strong>
                    </span>
                    <span className="ml-auto font-mono text-muted-foreground">
                      {(runTotals.totalDurationMs / 1000).toFixed(1)}s total
                    </span>
                  </div>

                  {/* Per-run delta cards */}
                  <div className="space-y-2">
                    {[...stepLogs].reverse().map((log, reverseIdx) => {
                      const stepIndex = stepLogs.length - 1 - reverseIdx;
                      const isLatest = stepIndex === stepLogs.length - 1;
                      const inTok = log.inputTokens ?? estimateTokensFromChars(log.prompt.length);
                      const outTok =
                        log.outputTokens ?? estimateTokensFromChars(log.rawResponse.length);
                      const logItemCount =
                        log.itemCount ??
                        formattedItems.filter(
                          (item) => item.position >= log.fromIndex && item.position <= log.toIndex,
                        ).length;
                      const logUserCount =
                        log.userInputCount ??
                        formattedItems.filter(
                          (item) =>
                            item.role === "user" &&
                            item.position >= log.fromIndex &&
                            item.position <= log.toIndex,
                        ).length;
                      return (
                        <div
                          key={log.step}
                          className="rounded-lg border border-border/70 bg-card/40 p-2.5"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                              Run #{log.step}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setWindowFromPos(log.fromIndex);
                                setWindowToPos(log.toIndex);
                              }}
                              title="Load this run's range in the transcript pane"
                              className="rounded border border-border/60 px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:border-sky-500/50"
                            >
                              #{log.fromIndex}–#{log.toIndex}
                            </button>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {logItemCount} items ({logUserCount} user)
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              {log.modelLabel}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              ~{inTok.toLocaleString()} in / ~{outTok.toLocaleString()} out
                            </span>
                            <span className="font-mono text-[10px] text-emerald-400">
                              {formatUsdCost(log.estimatedCostUsd)}
                            </span>
                            <span className="flex items-center gap-0.5 font-mono text-[10px] text-muted-foreground">
                              <ClockIcon className="size-3" />
                              {(log.durationMs / 1000).toFixed(1)}s
                            </span>
                            <div className="ml-auto flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isRunning}
                                title={
                                  isLatest
                                    ? `Undo Run #${log.step}, restore the tree before it, remove it from history, and jump the window back to #${log.fromIndex}–#${log.toIndex} so you can re-run it`
                                    : `Undo Run #${log.step} and all later runs, restoring the tree before Run #${log.step} and jumping back to #${log.fromIndex}–#${log.toIndex}`
                                }
                                onClick={() => undoFromStep(stepIndex)}
                                className="rounded border border-red-500/40 bg-red-500/10 px-1.5 py-0.5 text-[10px] text-red-300 hover:bg-red-500/20 disabled:opacity-40"
                              >
                                {isLatest ? "Undo" : "Undo from here"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectedStepIndex(stepIndex);
                                  setRightTab("prompts");
                                }}
                                className="rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-sky-400 hover:bg-accent"
                              >
                                View prompt
                              </button>
                            </div>
                          </div>

                          {log.error ? (
                            <div className="mt-1.5 rounded bg-red-500/10 px-2 py-1 text-[11px] text-red-300">
                              Parse error: {log.error}
                            </div>
                          ) : (
                            <>
                              {log.delta?.note ? (
                                <div className="mt-1.5 text-[11px] font-medium text-foreground/90">
                                  {log.delta.note}
                                </div>
                              ) : null}
                              {log.delta && log.delta.ops.length > 0 ? (
                                <ul className="mt-1.5 space-y-1 font-mono text-[11px]">
                                  {log.delta.ops.map((op, i) => {
                                    if (op.op === "set_goal") {
                                      return (
                                        <li key={i} className="text-purple-300">
                                          ★ goal: {op.goal}
                                        </li>
                                      );
                                    }
                                    if (op.op === "add") {
                                      return (
                                        <li key={i} className="text-emerald-300">
                                          + [{op.id}] ({op.status})
                                          {op.parentId ? ` under ${op.parentId}` : ""}: {op.title}
                                          {op.summary ? ` — ${op.summary}` : ""}
                                        </li>
                                      );
                                    }
                                    if (op.op === "update") {
                                      const fields = [
                                        op.status ? `status=${op.status}` : "",
                                        op.title ? `title="${op.title}"` : "",
                                        op.summary ? `summary="${op.summary}"` : "",
                                        op.parentId !== undefined ? `parent=${op.parentId}` : "",
                                      ]
                                        .filter(Boolean)
                                        .join(", ");
                                      return (
                                        <li key={i} className="text-amber-300">
                                          ~ [{op.id}] {fields}
                                        </li>
                                      );
                                    }
                                    if (op.op === "set_active") {
                                      return (
                                        <li key={i} className="text-sky-300">
                                          → active: {op.id ?? "none"}
                                        </li>
                                      );
                                    }
                                    return (
                                      <li key={i} className="text-red-300">
                                        - remove [{op.id}]
                                      </li>
                                    );
                                  })}
                                </ul>
                              ) : (
                                <div className="mt-1 text-[11px] italic text-muted-foreground">
                                  No tree changes (0 ops)
                                </div>
                              )}
                            </>
                          )}

                          <details className="mt-2">
                            <summary className="cursor-pointer text-[10px] text-muted-foreground hover:text-foreground">
                              Raw delta JSON / response
                            </summary>
                            <pre className="mt-1 max-h-56 overflow-auto rounded bg-background/80 p-2 font-mono text-[11px]">
                              {log.delta ? JSON.stringify(log.delta, null, 2) : log.rawResponse}
                            </pre>
                          </details>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          ) : null}

          {/* TAB 2: PROMPTS & CONTEXT WINDOW */}
          {rightTab === "prompts" ? (
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 text-xs">
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border/70 bg-card/40 p-2.5">
                <label className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">Recent context items:</span>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    value={recentContextCount}
                    onChange={(e) => setRecentContextCount(Math.max(0, Number(e.target.value)))}
                    className="h-6 w-14 rounded border border-border bg-background px-1.5 text-xs"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">Prune done after steps:</span>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={pruneDoneAfterSteps}
                    onChange={(e) => setPruneDoneAfterSteps(Math.max(0, Number(e.target.value)))}
                    className="h-6 w-14 rounded border border-border bg-background px-1.5 text-xs"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">Max chars/item:</span>
                  <input
                    type="number"
                    min={200}
                    max={20000}
                    step={200}
                    value={maxItemChars}
                    onChange={(e) => setMaxItemChars(Math.max(200, Number(e.target.value)))}
                    className="h-6 w-20 rounded border border-border bg-background px-1.5 text-xs"
                  />
                </label>
                <label className="flex cursor-pointer items-center gap-1">
                  <input
                    type="checkbox"
                    checked={includeThinking}
                    onChange={(e) => setIncludeThinking(e.target.checked)}
                  />
                  Feed thinking
                </label>
                <label className="flex cursor-pointer items-center gap-1">
                  <input
                    type="checkbox"
                    checked={includeTools}
                    onChange={(e) => setIncludeTools(e.target.checked)}
                  />
                  Feed tools
                </label>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="ml-auto"
                  onClick={() => {
                    setSystemPrompt(DEFAULT_SYSTEM_PROMPT);
                    setStepPromptTemplate(DEFAULT_STEP_PROMPT_TEMPLATE);
                  }}
                >
                  Reset prompts to default
                </Button>
              </div>

              <div className="space-y-1">
                <div className="font-medium text-muted-foreground">System Prompt</div>
                <textarea
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  rows={8}
                  className="w-full rounded-lg border border-border/70 bg-background p-2 font-mono text-[11px] leading-relaxed outline-none focus:border-sky-500/60"
                />
              </div>

              <div className="space-y-1">
                <div className="font-medium text-muted-foreground">
                  Step Prompt Template{" "}
                  <span className="font-mono text-[10px]">
                    ({"{{CURRENT_TREE}}"}, {"{{RECENT_CONTEXT}}"}, {"{{NEW_ITEMS}}"})
                  </span>
                </div>
                <textarea
                  value={stepPromptTemplate}
                  onChange={(e) => setStepPromptTemplate(e.target.value)}
                  rows={6}
                  className="w-full rounded-lg border border-border/70 bg-background p-2 font-mono text-[11px] leading-relaxed outline-none focus:border-sky-500/60"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <div className="font-medium text-muted-foreground">
                    {inspectedStep
                      ? `Exact Prompt Sent for Step ${inspectedStep.step} (#${inspectedStep.fromIndex}–#${inspectedStep.toIndex})`
                      : `Exact Prompt Preview for Active Window (#${effectiveWindow.fromPos}–#${effectiveWindow.toPos})`}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] text-muted-foreground">
                      ~
                      {Math.round(
                        (inspectedStep ? inspectedStep.prompt : previewNextPrompt).length / 4,
                      ).toLocaleString()}{" "}
                      tokens
                    </span>
                    {stepLogs.length > 0 ? (
                      <select
                        value={inspectedStepIndex === null ? "next" : String(inspectedStepIndex)}
                        onChange={(e) =>
                          setInspectedStepIndex(
                            e.target.value === "next" ? null : Number(e.target.value),
                          )
                        }
                        className="h-6 rounded border border-border bg-background px-1.5 text-[11px]"
                      >
                        <option value="next">Next step preview</option>
                        {stepLogs.map((log, i) => (
                          <option key={log.step} value={i}>
                            Step {log.step} (#{log.fromIndex}–#{log.toIndex})
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                </div>
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-muted/20 p-2.5 font-mono text-[11px] leading-relaxed">
                  {inspectedStep ? inspectedStep.prompt : previewNextPrompt}
                </pre>
              </div>
            </div>
          ) : null}

          {/* TAB 3: EVALUATOR / CRITIC CHAT */}
          {rightTab === "critic" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex flex-wrap items-center gap-2 border-b border-border/60 bg-card/30 px-3 py-2 text-xs">
                <span className="text-muted-foreground">Evaluator model:</span>
                <select
                  value={criticModelKey}
                  onChange={(e) => setCriticModelKey(e.target.value)}
                  className="h-7 max-w-[240px] rounded border border-border/70 bg-background px-2 text-xs outline-none focus:border-sky-500/60"
                >
                  {modelOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <div className="ml-auto flex flex-wrap gap-1">
                  {[
                    "Did it summarize this correctly?",
                    "What important details or subtasks did it miss?",
                    "How should I improve the summarizer prompt?",
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={criticBusy || !criticModel}
                      onClick={() => void handleSendCritic(preset)}
                      className="rounded border border-border/70 bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:border-sky-500/50 hover:text-foreground disabled:opacity-50"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
                {criticMessages.length === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">
                    <MessageSquareIcon className="mx-auto mb-2 size-5 opacity-60" />
                    Ask a smarter model to audit the generated summary tree against the summarized
                    transcript (
                    {summarizedRange
                      ? `#${summarizedRange.fromPos}–#${summarizedRange.toPos}`
                      : `#${effectiveWindow.fromPos}–#${effectiveWindow.toPos}`}
                    ).
                  </div>
                ) : (
                  criticMessages.map((msg, index) => (
                    <div
                      key={index}
                      className={cn(
                        "rounded-lg border p-3 text-xs",
                        msg.role === "user"
                          ? "ml-8 border-blue-500/30 bg-blue-500/[0.06]"
                          : "mr-4 border-border/70 bg-card/60",
                      )}
                    >
                      <div className="mb-1 flex items-center gap-2 text-[10px] text-muted-foreground">
                        <span className="font-semibold text-foreground">
                          {msg.role === "user" ? "You" : msg.modelLabel ?? "Evaluator"}
                        </span>
                        {msg.durationMs !== undefined ? (
                          <span>{(msg.durationMs / 1000).toFixed(1)}s</span>
                        ) : null}
                      </div>
                      <div className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                        {msg.text}
                      </div>
                    </div>
                  ))
                )}
                {criticBusy ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2Icon className="size-3.5 animate-spin" />
                    Evaluating summary tree with {criticModel?.label}...
                  </div>
                ) : null}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSendCritic(criticInput);
                }}
                className="flex items-center gap-2 border-t border-border/60 p-2.5"
              >
                <input
                  type="text"
                  value={criticInput}
                  onChange={(e) => setCriticInput(e.target.value)}
                  placeholder="Ask the evaluator model about the summary..."
                  className="h-8 flex-1 rounded-md border border-border/70 bg-background px-2.5 text-xs outline-none focus:border-sky-500/60"
                />
                <Button type="submit" size="xs" disabled={criticBusy || !criticInput.trim() || !criticModel}>
                  <SendIcon className="mr-1 size-3" />
                  Ask
                </Button>
              </form>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
