import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  ModelSelection,
  ProviderInstanceId,
  ServerProvider,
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

type RightTab = "tree" | "prompts" | "critic";

interface SavedThreadSession {
  readonly tree: SummaryTreeState;
  readonly startIndex: number;
  readonly cursorIndex: number;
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
  if (raw === "tree" || raw === "prompts" || raw === "critic") return raw;
  return "tree";
}

function readThreadSession(threadKey: string): SavedThreadSession | null {
  if (!threadKey || typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_PREFIX}${threadKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedThreadSession>;
    if (!parsed || typeof parsed !== "object" || !parsed.tree) return null;
    return {
      tree: parsed.tree,
      startIndex: typeof parsed.startIndex === "number" ? parsed.startIndex : 0,
      cursorIndex: typeof parsed.cursorIndex === "number" ? parsed.cursorIndex : 0,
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

const VIEW_PAGE_SIZE = 60;

const TranscriptItemCard = memo(function TranscriptItemCard({
  item,
  environmentId,
  isBeforeStart,
  isSummarized,
  isInNextChunk,
  isHighlighted,
  isRunning,
  cursorIndex,
  maxItemChars,
  onStartHere,
  onSummarizeTo,
}: {
  readonly item: FormattedTurnItem;
  readonly environmentId: EnvironmentId | null;
  readonly isBeforeStart: boolean;
  readonly isSummarized: boolean;
  readonly isInNextChunk: boolean;
  readonly isHighlighted: boolean;
  readonly isRunning: boolean;
  readonly cursorIndex: number;
  readonly maxItemChars: number;
  readonly onStartHere: (index: number) => void;
  readonly onSummarizeTo: (index: number) => void;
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
        isHighlighted
          ? "border-sky-400 ring-1 ring-sky-400/50"
          : isBeforeStart
            ? "border-border/40 opacity-50"
            : isSummarized
              ? "border-l-2 border-border/60 border-l-emerald-500/70"
              : isInNextChunk
                ? "border-l-2 border-sky-500/40 border-l-sky-400"
                : "border-border/50 opacity-75",
      )}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <span
          className="font-mono text-[10px] text-muted-foreground"
          title={`Loaded index #${item.index} (thread position ${item.position})`}
        >
          #{item.index}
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
        {isBeforeStart ? (
          <span className="text-[10px] text-muted-foreground">before start</span>
        ) : isSummarized ? (
          <span className="text-[10px] text-emerald-400">summarized</span>
        ) : isInNextChunk ? (
          <span className="text-[10px] text-sky-400">next chunk</span>
        ) : null}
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
          {!isRunning ? (
            <button
              type="button"
              title={`Reset the summary tree and start summarizing from item #${item.index} (ignores earlier items)`}
              onClick={() => onStartHere(item.index)}
              className="rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-amber-500/50 hover:text-amber-300"
            >
              Start here
            </button>
          ) : null}
          {!isBeforeStart && !isSummarized && !isRunning ? (
            <button
              type="button"
              title={`Immediately run the summarizer in chunks from #${cursorIndex} through #${item.index}`}
              onClick={() => onSummarizeTo(item.index)}
              className="rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-sky-500/50 hover:text-foreground"
            >
              Summarize to #{item.index}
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

function SummaryTreeBranch({
  node,
  childrenByParent,
  activeNodeId,
  depth,
  onSelectRange,
}: {
  readonly node: SummaryTreeNode;
  readonly childrenByParent: ReadonlyMap<string | null, ReadonlyArray<SummaryTreeNode>>;
  readonly activeNodeId: string | null;
  readonly depth: number;
  readonly onSelectRange: (fromIndex: number, toIndex: number) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const children = childrenByParent.get(node.id) ?? [];
  const badge = statusBadge(node.status);
  const isActive = node.id === activeNodeId;

  return (
    <div className={cn(depth > 0 && "ml-4 border-l border-border/60 pl-3")}>
      <div
        className={cn(
          "mb-1.5 rounded-lg border px-3 py-2 transition-colors",
          isActive
            ? "border-sky-500/60 bg-sky-500/[0.08]"
            : "border-border/70 bg-card/60 hover:bg-card",
        )}
      >
        <div className="flex items-start gap-2">
          {children.length > 0 ? (
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="mt-0.5 text-muted-foreground hover:text-foreground"
            >
              {collapsed ? (
                <ChevronRightIcon className="size-3.5" />
              ) : (
                <ChevronDownIcon className="size-3.5" />
              )}
            </button>
          ) : (
            <span className="mt-0.5 shrink-0">{badge.icon}</span>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[11px] text-muted-foreground">{node.id}</span>
              <span
                className={cn(
                  "text-sm font-medium text-foreground",
                  node.status === "dropped" && "line-through opacity-60",
                )}
              >
                {node.title}
              </span>
              <span
                className={cn(
                  "rounded border px-1.5 py-0 text-[10px] font-medium",
                  badge.className,
                )}
              >
                {badge.label}
              </span>
              {isActive ? (
                <span className="rounded bg-sky-500/25 px-1.5 py-0 text-[10px] font-semibold text-sky-200">
                  ACTIVE
                </span>
              ) : null}
              {node.sourceRange ? (
                <button
                  type="button"
                  onClick={() =>
                    onSelectRange(node.sourceRange!.fromIndex, node.sourceRange!.toIndex)
                  }
                  className="ml-auto rounded border border-border/60 px-1.5 py-0 font-mono text-[10px] text-muted-foreground hover:border-foreground/40 hover:text-foreground"
                  title="Highlight source items in chat"
                >
                  #{node.sourceRange.fromIndex}–#{node.sourceRange.toIndex}
                </button>
              ) : null}
            </div>
            {node.summary ? (
              <p className="mt-1 text-xs leading-relaxed text-foreground/85">{node.summary}</p>
            ) : null}
            {node.details ? (
              <p className="mt-1 rounded bg-muted/40 px-2 py-1 font-mono text-[11px] text-muted-foreground">
                {node.details}
              </p>
            ) : null}
          </div>
        </div>
      </div>
      {!collapsed && children.length > 0 ? (
        <div className="mt-1">
          {children.map((child) => (
            <SummaryTreeBranch
              key={child.id}
              node={child}
              childrenByParent={childrenByParent}
              activeNodeId={activeNodeId}
              depth={depth + 1}
              onSelectRange={onSelectRange}
            />
          ))}
        </div>
      ) : null}
    </div>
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

  // Summarizer state (restored from sessionStorage per thread, with optional URL ?start= override)
  const urlStartIndex = readIntParam(initialParams, "start", -1, 0, 1_000_000);
  const [tree, setTree] = useState<SummaryTreeState>(
    () => readThreadSession(selectedThreadKey)?.tree ?? EMPTY_SUMMARY_TREE,
  );
  const [startIndex, setStartIndex] = useState<number>(() =>
    urlStartIndex >= 0
      ? urlStartIndex
      : (readThreadSession(selectedThreadKey)?.startIndex ?? 0),
  );
  const [cursorIndex, setCursorIndex] = useState<number>(() => {
    const saved = readThreadSession(selectedThreadKey);
    if (saved) return Math.max(saved.cursorIndex, urlStartIndex >= 0 ? urlStartIndex : saved.startIndex);
    return urlStartIndex >= 0 ? urlStartIndex : 0;
  }); // next unsummarized item index
  const [startInput, setStartInput] = useState<string>(() =>
    String(urlStartIndex >= 0 ? urlStartIndex : (readThreadSession(selectedThreadKey)?.startIndex ?? 0)),
  );
  const [chunkSize, setChunkSize] = useState<number>(() =>
    readIntParam(initialParams, "chunk", 5, 1, 100),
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
  const [highlightedRange, setHighlightedRange] = useState<{
    from: number;
    to: number;
  } | null>(null);
  const [inspectedStepIndex, setInspectedStepIndex] = useState<number | null>(null);
  const [viewOffset, setViewOffset] = useState<number>(0);
  const [jumpInput, setJumpInput] = useState<string>("");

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
    if (startIndex > 0) params.set("start", String(startIndex));
    if (chunkSize !== 5) params.set("chunk", String(chunkSize));
    if (rightTab !== "tree") params.set("tab", rightTab);
    if (recentContextCount !== 4) params.set("recent", String(recentContextCount));
    if (pruneDoneAfterSteps !== 3) params.set("prune", String(pruneDoneAfterSteps));
    if (maxItemChars !== 1500) params.set("maxChars", String(maxItemChars));
    if (!includeThinking) params.set("thinking", "0");
    if (!includeTools) params.set("tools", "0");
    if (!showThinkingInChat) params.set("showThinking", "0");
    if (!showToolsInChat) params.set("showTools", "0");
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
    startIndex,
    chunkSize,
    rightTab,
    recentContextCount,
    pruneDoneAfterSteps,
    maxItemChars,
    includeThinking,
    includeTools,
    showThinkingInChat,
    showToolsInChat,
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

  // Persist per-thread tree/cursor/logs/critic state in sessionStorage so refresh keeps progress
  useEffect(() => {
    if (!selectedThreadKey) return;
    writeThreadSession(selectedThreadKey, {
      tree,
      startIndex,
      cursorIndex,
      stepLogs,
      criticMessages,
    });
  }, [selectedThreadKey, tree, startIndex, cursorIndex, stepLogs, criticMessages]);

  const setSummarizationStart = (nextStart: number) => {
    const clamped = Math.max(0, Math.round(nextStart));
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
    setTree(EMPTY_SUMMARY_TREE);
    setStartIndex(clamped);
    setCursorIndex(clamped);
    setStartInput(String(clamped));
    setStepLogs([]);
    setRunError(null);
    setHighlightedRange(null);
    setInspectedStepIndex(null);
    setCriticMessages([]);
    clearThreadSession(selectedThreadKey);
  };

  const resetSummarizer = () => {
    setSummarizationStart(startIndex);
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
    setHighlightedRange(null);
    setInspectedStepIndex(null);
    const saved = readThreadSession(selectedThreadKey);
    if (saved) {
      setTree(saved.tree);
      setStartIndex(saved.startIndex);
      setCursorIndex(saved.cursorIndex);
      setStartInput(String(saved.startIndex));
      setStepLogs(saved.stepLogs);
      setCriticMessages(saved.criticMessages);
    } else {
      setTree(EMPTY_SUMMARY_TREE);
      setStartIndex(0);
      setCursorIndex(0);
      setStartInput("0");
      setStepLogs([]);
      setCriticMessages([]);
    }
  }, [selectedThreadKey]);

  const nextChunkEnd = Math.min(formattedItems.length - 1, cursorIndex + chunkSize - 1);

  const previewNextPrompt = useMemo(() => {
    if (formattedItems.length === 0 || cursorIndex >= formattedItems.length) {
      return "(all loaded items have been summarized)";
    }
    return buildSummarizerPrompt({
      systemPrompt,
      stepPromptTemplate,
      tree,
      allItems: formattedItems,
      fromIndex: cursorIndex,
      toIndex: nextChunkEnd,
      minContextIndex: startIndex,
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
    cursorIndex,
    nextChunkEnd,
    startIndex,
    recentContextCount,
    pruneDoneAfterSteps,
    maxItemChars,
    includeThinking,
    includeTools,
  ]);

  const runChunk = async (
    currentTree: SummaryTreeState,
    fromIndex: number,
    toIndex: number,
    signal: AbortSignal,
  ): Promise<{ nextTree: SummaryTreeState; log: StepLogEntry } | null> => {
    if (!summarizerModel) {
      setRunError("Select a summarizer model first.");
      return null;
    }
    const prompt = buildSummarizerPrompt({
      systemPrompt,
      stepPromptTemplate,
      tree: currentTree,
      allItems: formattedItems,
      fromIndex,
      toIndex,
      minContextIndex: startIndex,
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
      signal,
    });
    const parsed = parseSummaryDelta(result.text);
    const nextTree = parsed.delta
      ? applySummaryDelta(currentTree, parsed.delta, { fromIndex, toIndex })
      : currentTree;
    const log: StepLogEntry = {
      step: currentTree.stepCount + 1,
      fromIndex,
      toIndex,
      modelLabel: summarizerModel.label,
      prompt,
      rawResponse: result.text,
      delta: parsed.delta,
      error: parsed.error,
      durationMs: result.durationMs,
    };
    return { nextTree, log };
  };

  const handleStepTo = async (targetEndIndex: number) => {
    if (isRunning || !summarizerModel) return;
    if (cursorIndex >= formattedItems.length || targetEndIndex < cursorIndex) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    setRunError(null);

    let workingTree = tree;
    let workingCursor = cursorIndex;

    try {
      while (workingCursor <= targetEndIndex && workingCursor < formattedItems.length) {
        if (controller.signal.aborted) break;
        const end = Math.min(targetEndIndex, workingCursor + chunkSize - 1, formattedItems.length - 1);
        const outcome = await runChunk(workingTree, workingCursor, end, controller.signal);
        if (!outcome) break;
        workingTree = outcome.nextTree;
        workingCursor = end + 1;
        setTree(workingTree);
        setCursorIndex(workingCursor);
        setStepLogs((prev) => [...prev, outcome.log]);
        if (outcome.log.error) {
          setRunError(`Step ${outcome.log.step} parse error: ${outcome.log.error}`);
          break;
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
      const summarizedItems = formattedItems.slice(startIndex, Math.max(cursorIndex, startIndex + 1));
      const prompt = buildCriticPrompt({
        tree,
        items: summarizedItems,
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

  const displayedChatItems = useMemo(
    () =>
      formattedItems.filter((item) => {
        if (!showThinkingInChat && item.role === "thinking") return false;
        if (!showToolsInChat && item.role === "tool") return false;
        return true;
      }),
    [formattedItems, showThinkingInChat, showToolsInChat],
  );

  const clampedViewOffset = Math.max(
    0,
    Math.min(viewOffset, Math.max(0, displayedChatItems.length - VIEW_PAGE_SIZE)),
  );
  const windowedChatItems = useMemo(
    () => displayedChatItems.slice(clampedViewOffset, clampedViewOffset + VIEW_PAGE_SIZE),
    [displayedChatItems, clampedViewOffset],
  );

  const jumpToItemIndex = (targetItemIndex: number) => {
    const pos = displayedChatItems.findIndex((item) => item.index >= targetItemIndex);
    if (pos >= 0) {
      setViewOffset(Math.max(0, pos - 4));
    }
  };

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
  const nextStepCount = Math.max(0, Math.min(chunkSize, formattedItems.length - cursorIndex));

  const nextChunkStats = useMemo(() => {
    if (formattedItems.length === 0 || cursorIndex >= formattedItems.length) {
      return { newChars: 0, promptChars: 0 };
    }
    let newChars = 0;
    for (let i = cursorIndex; i <= nextChunkEnd; i++) {
      const item = formattedItems[i];
      if (!item) continue;
      if (!includeThinking && item.role === "thinking") continue;
      if (!includeTools && item.role === "tool") continue;
      newChars += Math.min(item.body.length, maxItemChars);
    }
    return { newChars, promptChars: previewNextPrompt.length };
  }, [formattedItems, cursorIndex, nextChunkEnd, includeThinking, includeTools, maxItemChars, previewNextPrompt]);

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
        <div className="flex items-center gap-1.5">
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

        {/* Step controls */}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const num = Number(startInput);
              if (Number.isFinite(num) && num >= 0) {
                const target = Math.round(num);
                setSummarizationStart(target);
                jumpToItemIndex(target);
              }
            }}
            className="flex items-center gap-1"
            title="Item index where summarization starts (press Enter to reset tree and start from this item)"
          >
            <span className="text-[11px] text-muted-foreground">Start #:</span>
            <input
              type="number"
              min={0}
              value={startInput}
              onChange={(e) => setStartInput(e.target.value)}
              className="h-7 w-16 rounded border border-border/70 bg-background px-1.5 font-mono text-xs text-foreground outline-none focus:border-amber-500/60"
            />
          </form>

          <label
            className="flex items-center gap-1 text-[11px] text-muted-foreground"
            title="Number of conversation items sent to the summarizer in each model call"
          >
            Chunk:
            <select
              value={chunkSize}
              onChange={(e) => setChunkSize(Number(e.target.value))}
              className="h-7 rounded border border-border/70 bg-background px-1.5 text-xs text-foreground"
            >
              {[1, 2, 3, 5, 10, 20, 50].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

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
            <>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={cursorIndex >= formattedItems.length || !summarizerModel}
                title={`Immediately run the summarizer on the next ${nextStepCount} items (#${cursorIndex}–#${Math.max(cursorIndex, nextChunkEnd)}): ~${estimateTokensFromChars(nextChunkStats.newChars).toLocaleString()} new content tok · ~${estimateTokensFromChars(nextChunkStats.promptChars).toLocaleString()} total prompt tok (${nextChunkStats.promptChars.toLocaleString()} chars)`}
                onClick={() => void handleStepTo(nextChunkEnd)}
              >
                <PlayIcon className="mr-1 size-3" />
                Run +{nextStepCount}
                {nextStepCount > 0 ? ` (${formatCompactTokens(nextChunkStats.promptChars)})` : ""}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={cursorIndex >= formattedItems.length || !summarizerModel}
                title={`Immediately run the summarizer in chunks of ${chunkSize} across all remaining loaded items (#${cursorIndex}–#${Math.max(0, formattedItems.length - 1)})`}
                onClick={() => void handleStepTo(formattedItems.length - 1)}
              >
                Run all
              </Button>
            </>
          )}

          <Button
            type="button"
            size="xs"
            variant="ghost"
            title={`Clear the summary tree, delta history, evaluator chat, and reset cursor back to Start #${startIndex}`}
            onClick={resetSummarizer}
          >
            <RotateCcwIcon className="mr-1 size-3" />
            Reset
          </Button>
        </div>
      </div>

      {/* Status strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/20 px-4 py-1 text-[11px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Summarized:{" "}
            <strong className="text-foreground">
              {startIndex > 0 ? `#${startIndex}→#${cursorIndex}` : cursorIndex} /{" "}
              {formattedItems.length}
            </strong>{" "}
            loaded{unloadedOlderCount > 0 ? ` (${totalVisibleInThread} total)` : ""} ·{" "}
            {tree.stepCount} steps, {tree.nodes.length} nodes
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
        <div className="flex items-center gap-3">
          <label
            className="flex cursor-pointer items-center gap-1"
            title="Show or hide thinking/reasoning blocks in the left transcript pane"
          >
            <input
              type="checkbox"
              checked={showThinkingInChat}
              onChange={(e) => setShowThinkingInChat(e.target.checked)}
            />
            Show thinking
          </label>
          <label
            className="flex cursor-pointer items-center gap-1"
            title="Show or hide tool call / command / file change blocks in the left transcript pane"
          >
            <input
              type="checkbox"
              checked={showToolsInChat}
              onChange={(e) => setShowToolsInChat(e.target.checked)}
            />
            Show tools
          </label>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-2">
        {/* LEFT: Full Chat Inspector (windowed for 15k+ item threads) */}
        <div className="flex min-h-0 flex-col border-r border-border/70">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-card/30 px-3 py-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Transcript{" "}
              {displayedChatItems.length > 0 ? (
                <span className="font-mono text-[11px] text-foreground">
                  #{windowedChatItems[0]?.index ?? 0}–#
                  {windowedChatItems[windowedChatItems.length - 1]?.index ?? 0}
                </span>
              ) : null}{" "}
              <span className="text-[11px]">
                ({displayedChatItems.length.toLocaleString()} shown)
              </span>
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={clampedViewOffset === 0}
                title="Jump to first loaded item"
                onClick={() => setViewOffset(0)}
                className="rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-40"
              >
                «
              </button>
              <button
                type="button"
                disabled={clampedViewOffset === 0}
                title={`Previous ${VIEW_PAGE_SIZE} items`}
                onClick={() => setViewOffset(Math.max(0, clampedViewOffset - VIEW_PAGE_SIZE))}
                className="inline-flex items-center rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-40"
              >
                <ChevronLeftIcon className="size-3" />
                Prev
              </button>
              <button
                type="button"
                disabled={clampedViewOffset + VIEW_PAGE_SIZE >= displayedChatItems.length}
                title={`Next ${VIEW_PAGE_SIZE} items`}
                onClick={() =>
                  setViewOffset(
                    Math.min(
                      Math.max(0, displayedChatItems.length - VIEW_PAGE_SIZE),
                      clampedViewOffset + VIEW_PAGE_SIZE,
                    ),
                  )
                }
                className="inline-flex items-center rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-40"
              >
                Next
                <ChevronRightIcon className="size-3" />
              </button>
              <button
                type="button"
                disabled={clampedViewOffset + VIEW_PAGE_SIZE >= displayedChatItems.length}
                title="Jump to last loaded item"
                onClick={() =>
                  setViewOffset(Math.max(0, displayedChatItems.length - VIEW_PAGE_SIZE))
                }
                className="rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground disabled:opacity-40"
              >
                »
              </button>
              <button
                type="button"
                title={`Jump window to current summarizer cursor (#${cursorIndex})`}
                onClick={() => jumpToItemIndex(cursorIndex)}
                className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/20"
              >
                Cursor #{cursorIndex}
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const num = Number(jumpInput);
                  if (Number.isFinite(num) && num >= 0) {
                    jumpToItemIndex(Math.round(num));
                  }
                }}
                className="inline-flex items-center"
              >
                <input
                  type="number"
                  min={0}
                  value={jumpInput}
                  onChange={(e) => setJumpInput(e.target.value)}
                  placeholder="Jump #"
                  title="Type an item # and press Enter to jump to it"
                  className="h-5 w-16 rounded border border-border/60 bg-background px-1.5 font-mono text-[10px] outline-none focus:border-sky-500/60"
                />
              </form>
              {highlightedRange ? (
                <button
                  type="button"
                  onClick={() => setHighlightedRange(null)}
                  className="text-[10px] text-sky-400 hover:underline"
                >
                  Clear #{highlightedRange.from}–#{highlightedRange.to}
                </button>
              ) : null}
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {threadHistory.hasMoreHistory && selectedRef ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <span>
                  Transcript starts at{" "}
                  <strong>{formatItemTimestamp(loadedTimeSpan.earliest) ?? "recent page"}</strong>
                  {unloadedOlderCount > 0
                    ? ` — ${unloadedOlderCount.toLocaleString()} older items not loaded yet.`
                    : " — earlier history not loaded yet."}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={threadHistory.loading}
                    title="Fetch the next older page of items (fast for huge 15k-item threads)"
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
            {windowedChatItems.length === 0 ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                No items loaded for this thread yet.
              </div>
            ) : (
              windowedChatItems.map((item) => (
                <TranscriptItemCard
                  key={`${item.id}-${item.index}`}
                  item={item}
                  environmentId={selectedRef?.environmentId ?? null}
                  isBeforeStart={item.index < startIndex}
                  isSummarized={item.index >= startIndex && item.index < cursorIndex}
                  isInNextChunk={
                    item.index >= cursorIndex &&
                    item.index <= nextChunkEnd &&
                    cursorIndex < formattedItems.length
                  }
                  isHighlighted={
                    highlightedRange !== null &&
                    item.index >= highlightedRange.from &&
                    item.index <= highlightedRange.to
                  }
                  isRunning={isRunning}
                  cursorIndex={cursorIndex}
                  maxItemChars={maxItemChars}
                  onStartHere={(idx) => {
                    setSummarizationStart(idx);
                    jumpToItemIndex(idx);
                  }}
                  onSummarizeTo={(idx) => void handleStepTo(idx)}
                />
              ))
            )}
            {clampedViewOffset + VIEW_PAGE_SIZE < displayedChatItems.length ? (
              <div className="flex items-center justify-center gap-2 pt-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    setViewOffset(
                      Math.min(
                        Math.max(0, displayedChatItems.length - VIEW_PAGE_SIZE),
                        clampedViewOffset + VIEW_PAGE_SIZE,
                      ),
                    )
                  }
                >
                  Next {VIEW_PAGE_SIZE} items →
                </Button>
              </div>
            ) : null}
          </div>
        </div>

        {/* RIGHT: Tree / Prompts / Critic Tabs */}
        <div className="flex min-h-0 flex-col">
          <div className="flex items-center gap-1 border-b border-border/60 bg-card/30 px-3 py-1.5">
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
              Tree &amp; Deltas ({tree.nodes.length})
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
              Evaluator Chat ({criticMessages.length})
            </button>
          </div>

          {/* TAB 1: TREE & DELTAS */}
          {rightTab === "tree" ? (
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
              {/* Goal banner */}
              <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Overarching Goal
                </div>
                <div className="mt-1 text-sm font-medium text-foreground">
                  {tree.goal || (
                    <span className="italic text-muted-foreground">
                      Not summarized yet — click “Step” or “Summarize to #N” on the left.
                    </span>
                  )}
                </div>
              </div>

              {/* Tree nodes */}
              <div>
                {rootNodes.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border/60 py-8 text-center text-xs text-muted-foreground">
                    No tree nodes yet.
                  </div>
                ) : (
                  rootNodes.map((node) => (
                    <SummaryTreeBranch
                      key={node.id}
                      node={node}
                      childrenByParent={childrenByParent}
                      activeNodeId={tree.activeNodeId}
                      depth={0}
                      onSelectRange={(from, to) => {
                        setHighlightedRange({ from, to });
                        jumpToItemIndex(from);
                      }}
                    />
                  ))
                )}
              </div>

              {/* Delta history */}
              {stepLogs.length > 0 ? (
                <div className="border-t border-border/60 pt-3">
                  <div className="mb-2 text-xs font-semibold text-muted-foreground">
                    Delta History ({stepLogs.length} steps)
                  </div>
                  <div className="space-y-2">
                    {[...stepLogs].reverse().map((log) => (
                      <details
                        key={log.step}
                        className="rounded-lg border border-border/60 bg-card/40 p-2 text-xs"
                      >
                        <summary className="flex cursor-pointer items-center gap-2 font-medium">
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                            Step {log.step}
                          </span>
                          <span className="font-mono text-[10px] text-muted-foreground">
                            #{log.fromIndex}–#{log.toIndex}
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {log.error
                              ? `Parse error: ${log.error}`
                              : log.delta?.note || `${log.delta?.ops.length ?? 0} ops`}
                          </span>
                          <span className="font-mono text-[10px] text-muted-foreground">
                            {formatCompactTokens(log.prompt.length)}
                          </span>
                          <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                            <ClockIcon className="size-3" />
                            {(log.durationMs / 1000).toFixed(1)}s
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              setInspectedStepIndex(log.step - 1);
                              setRightTab("prompts");
                            }}
                            className="rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-sky-400 hover:bg-accent"
                          >
                            View prompt
                          </button>
                        </summary>
                        <pre className="mt-2 max-h-56 overflow-auto rounded bg-background/80 p-2 font-mono text-[11px]">
                          {log.delta ? JSON.stringify(log.delta, null, 2) : log.rawResponse}
                        </pre>
                      </details>
                    ))}
                  </div>
                </div>
              ) : null}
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
                      : `Exact Prompt Preview for Next Step (#${cursorIndex}–#${Math.max(cursorIndex, nextChunkEnd)})`}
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
                    Ask a smarter model to audit the generated summary tree against the full
                    conversation transcript (0..{Math.max(0, cursorIndex - 1)}).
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
