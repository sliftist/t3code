import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export interface SummaryTreeNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly text: string;
  readonly sourceRange?: {
    readonly fromIndex: number;
    readonly toIndex: number;
  };
  readonly updatedAtStep: number;
}

export interface SummaryTreeState {
  readonly nodes: ReadonlyArray<SummaryTreeNode>;
  readonly stepCount: number;
}

export type SummaryTreeOp =
  | {
      readonly op: "add";
      readonly id: string;
      readonly parentId: string | null;
      readonly text: string;
    }
  | {
      readonly op: "update";
      readonly id: string;
      readonly text?: string;
      readonly parentId?: string | null;
    }
  | { readonly op: "remove"; readonly id: string };

export interface SummaryTreeDelta {
  readonly note?: string;
  readonly ops: ReadonlyArray<SummaryTreeOp>;
}

export interface FormattedTurnItem {
  readonly index: number;
  readonly position: number;
  readonly id: string;
  readonly rawItemId: TurnItemId;
  readonly sourceThreadId: ThreadId;
  readonly type: string;
  readonly role: "user" | "assistant" | "thinking" | "tool" | "system";
  readonly label: string;
  readonly body: string;
  readonly meta?: string;
  readonly timestampMs: number | null;
  readonly durationMs: number | null;
  readonly hasOmittedBody: boolean;
}

export const EMPTY_SUMMARY_TREE: SummaryTreeState = {
  nodes: [],
  stepCount: 0,
};

export const DEFAULT_SYSTEM_PROMPT = `You maintain an incremental chronological task-tree summary of a software engineering conversation.

Rules:
1. Everything is a step. There is NO root goal, NO status (do NOT mark steps done or in-progress), and NO separate title vs description. Every step has ONLY a single "text" string. Chronological order in the tree shows progression — steps at the end are what is currently happening.
2. Maximum 20 words per step (hard limit). Keep each step concrete and specific (name key files, functions, commands, errors, or findings). If multiple things happen and cannot fit cleanly in 20 words, split them into multiple steps!
3. Add enough granular steps and substeps: record each distinct user request, investigation finding, root cause, code edit, build/test run, failure, or fix as its own concise step rather than collapsing an entire turn into one vague line.
4. Keep nesting shallow and NEVER create redundant wrapper steps:
   - Top-level steps (parentId: null) are the main tasks or actions in order. Work can happen across multiple sibling steps in parallel.
   - NEVER add an umbrella step that merely restates its children (BAD: parent "Build and test" with children "Build project" and "Run tests" — GOOD: just two sibling steps "Build project" and "Run tests").
   - NEVER nest a single child under a parent that says almost the same thing.
   - Only nest substeps under a parent step when a concrete task breaks into several distinct sub-actions, discoveries, or debugging attempts (keep tree depth to 1–2 levels in almost all cases, 3 max).
5. Output ONLY a JSON delta object describing changes for the NEW conversation items — never restate unchanged steps.

Return ONLY valid JSON (no markdown fences, no commentary) matching this schema:
{
  "note": "brief 1-line note on what this delta adds/changes",
  "ops": [
    { "op": "add", "id": "s1", "parentId": null, "text": "Investigate OAuth login redirect loop on staging" },
    { "op": "add", "id": "s1.1", "parentId": "s1", "text": "Find trailing-slash mismatch on redirect_uri in auth/callback.ts" },
    { "op": "add", "id": "s1.2", "parentId": "s1", "text": "Normalize callback URL before exchanging authorization code" },
    { "op": "add", "id": "s2", "parentId": null, "text": "Run auth integration tests and confirm redirect passes" },
    { "op": "update", "id": "s1.2", "text": "Normalize callback URL and strip duplicate state params in auth/callback.ts" },
    { "op": "remove", "id": "s_redundant" }
  ]
}
If nothing meaningful happened in this chunk, return: { "note": "No new steps", "ops": [] }`;

export const DEFAULT_STEP_PROMPT_TEMPLATE = `=== CURRENT SUMMARY TREE ===
{{CURRENT_TREE}}

=== RECENT CONTEXT (for continuity only — already summarized) ===
{{RECENT_CONTEXT}}

=== NEW CONVERSATION ITEMS TO INCORPORATE ===
{{NEW_ITEMS}}

Produce the JSON delta ("note" + "ops") to update the summary tree for the NEW items only.`;

function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n... [truncated ${omitted} chars]`;
}

function stringifyUnknown(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toEpochMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (DateTime.isDateTime(value)) {
    return DateTime.toEpochMillis(value);
  }
  return null;
}

function detectOmittedBody(item: OrchestrationV2TurnItem): boolean {
  switch (item.type) {
    case "command_execution":
      return item.outputOmitted === true;
    case "dynamic_tool":
      return item.outputOmitted === true;
    case "reasoning":
    case "user_message":
    case "assistant_message":
      return Boolean(item.textOmitted);
    case "subagent":
      return Boolean(item.promptOmitted || item.resultOmitted);
    case "checkpoint":
      return Boolean(item.filesOmitted);
    default:
      return false;
  }
}

export function formatTurnItemBody(item: OrchestrationV2TurnItem): {
  readonly role: FormattedTurnItem["role"];
  readonly label: string;
  readonly body: string;
  readonly meta?: string;
} {
  switch (item.type) {
    case "user_message":
      return {
        role: "user",
        label: "User",
        body: item.text || "(empty user message)",
      };
    case "assistant_message":
      return {
        role: "assistant",
        label: item.phase ? `Assistant (${item.phase})` : "Assistant",
        body: item.text || "(empty assistant message)",
      };
    case "reasoning":
      return {
        role: "thinking",
        label: "Thinking",
        body: item.text || "(empty reasoning)",
      };
    case "command_execution": {
      const parts = [`$ ${item.input}`];
      if (item.exitCode !== undefined) parts.push(`exit=${item.exitCode}`);
      if (item.output) {
        parts.push(item.output);
      } else if (item.outputOmitted) {
        parts.push("[output withheld on wire — click Expand to fetch full output]");
      }
      return {
        role: "tool",
        label: item.description ? `Command: ${item.description}` : "Command",
        body: parts.join("\n"),
        ...(item.exitCode !== undefined ? { meta: `exit ${item.exitCode}` } : {}),
      };
    }
    case "file_change": {
      const summary = [
        item.operation ? `${item.operation} ${item.fileName}` : item.fileName,
        item.additions !== undefined || item.deletions !== undefined
          ? `(+${item.additions ?? 0}/-${item.deletions ?? 0})`
          : "",
      ]
        .filter(Boolean)
        .join(" ");
      const sections: string[] = [summary];
      if (item.changes && item.changes.length > 0) {
        sections.push(
          item.changes
            .map((c) => `  ${c.operation}: ${c.oldPath ? `${c.oldPath} -> ${c.path}` : c.path}`)
            .join("\n"),
        );
      }
      if (item.diffStr) {
        sections.push(item.diffStr);
      } else if (item.oldStr !== undefined || item.newStr !== undefined) {
        if (item.oldStr) sections.push(`--- OLD ---\n${item.oldStr}`);
        if (item.newStr) sections.push(`+++ NEW +++\n${item.newStr}`);
      }
      return {
        role: "tool",
        label: `File: ${item.fileName}`,
        body: sections.join("\n\n"),
      };
    }
    case "file_search":
      return {
        role: "tool",
        label: `File search${item.pattern ? `: ${item.pattern}` : ""}`,
        body: item.results
          ? item.results.map((r) => stringifyUnknown(r)).join("\n")
          : item.pattern ?? "",
      };
    case "web_search":
      return {
        role: "tool",
        label: "Web search",
        body: [
          item.patterns?.length ? `Queries: ${item.patterns.join(", ")}` : "",
          item.results ? stringifyUnknown(item.results) : "",
        ]
          .filter(Boolean)
          .join("\n"),
      };
    case "dynamic_tool":
      return {
        role: "tool",
        label: `Tool: ${item.toolName ?? "unknown"}`,
        body: [
          `Input: ${stringifyUnknown(item.input)}`,
          item.output !== undefined
            ? `Output: ${stringifyUnknown(item.output)}`
            : item.outputOmitted
              ? "Output: [withheld on wire — click Expand to fetch full output]"
              : "",
        ]
          .filter(Boolean)
          .join("\n"),
      };
    case "subagent":
      return {
        role: "tool",
        label: `Subagent (${item.providerInstanceId})`,
        body: [
          item.prompt ? `Prompt: ${item.prompt}` : "",
          item.result ? `Result: ${item.result}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      };
    case "todo_list":
      return {
        role: "system",
        label: "Todo list",
        body: item.steps.map((s) => `[${s.status}] ${s.step}`).join("\n"),
      };
    case "proposed_plan":
      return {
        role: "assistant",
        label: "Proposed plan",
        body: item.markdown,
      };
    case "compaction":
      return {
        role: "system",
        label: "Compaction",
        body: item.summary ?? "Context compacted",
      };
    case "error":
      return {
        role: "system",
        label: "Error",
        body: item.failure.message,
      };
    case "system_notice":
      return {
        role: "system",
        label: "Notice",
        body: item.message,
      };
    default:
      return {
        role: "system",
        label: item.type,
        body: stringifyUnknown(item),
      };
  }
}

export function formatTurnItem(
  row: OrchestrationV2ProjectedTurnItem,
  index: number,
): FormattedTurnItem {
  const item = row.item;
  const startedAtMs = toEpochMs(item.startedAt);
  const completedAtMs = toEpochMs(item.completedAt);
  const updatedAtMs = toEpochMs(item.updatedAt);
  const timestampMs = startedAtMs ?? updatedAtMs ?? completedAtMs;
  const durationMs =
    startedAtMs !== null && completedAtMs !== null && completedAtMs >= startedAtMs
      ? completedAtMs - startedAtMs
      : null;
  const formatted = formatTurnItemBody(item);
  return {
    index,
    position: row.position,
    id: String(row.sourceItemId),
    rawItemId: row.sourceItemId,
    sourceThreadId: row.sourceThreadId,
    type: item.type,
    timestampMs,
    durationMs,
    hasOmittedBody: detectOmittedBody(item),
    ...formatted,
  };
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function renderTreeForPrompt(
  tree: SummaryTreeState,
  options?: {
    /** Subtrees untouched for more than this many runs collapse their children in the prompt. */
    readonly pruneDoneAfterSteps?: number;
  },
): string {
  const collapseAfter = options?.pruneDoneAfterSteps ?? 4;
  if (tree.nodes.length === 0) {
    return "(empty tree — no steps yet)";
  }

  const childrenByParent = new Map<string | null, SummaryTreeNode[]>();
  const validIds = new Set(tree.nodes.map((n) => n.id));
  for (const node of tree.nodes) {
    const parentKey = node.parentId && validIds.has(node.parentId) ? node.parentId : null;
    const list = childrenByParent.get(parentKey);
    if (list) list.push(node);
    else childrenByParent.set(parentKey, [node]);
  }

  const subtreeStats = new Map<string, { maxStep: number; descendantCount: number }>();
  const computeStats = (node: SummaryTreeNode, seen: Set<string>): { maxStep: number; descendantCount: number } => {
    const cached = subtreeStats.get(node.id);
    if (cached) return cached;
    if (seen.has(node.id)) return { maxStep: node.updatedAtStep, descendantCount: 0 };
    seen.add(node.id);
    let maxStep = node.updatedAtStep;
    let descendantCount = 0;
    for (const child of childrenByParent.get(node.id) ?? []) {
      const childStats = computeStats(child, seen);
      if (childStats.maxStep > maxStep) maxStep = childStats.maxStep;
      descendantCount += 1 + childStats.descendantCount;
    }
    const result = { maxStep, descendantCount };
    subtreeStats.set(node.id, result);
    return result;
  };
  for (const node of tree.nodes) {
    computeStats(node, new Set());
  }

  const lines: string[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    const children = childrenByParent.get(parentId) ?? [];
    for (const node of children) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const indent = "  ".repeat(depth);
      const stats = subtreeStats.get(node.id);
      const age = tree.stepCount - (stats?.maxStep ?? node.updatedAtStep);
      const hasDescendants = (stats?.descendantCount ?? 0) > 0;
      if (hasDescendants && age > collapseAfter) {
        lines.push(
          `${indent}- [${node.id}] ${node.text} (+${stats!.descendantCount} older substeps collapsed)`,
        );
      } else {
        lines.push(`${indent}- [${node.id}] ${node.text}`);
        walk(node.id, depth + 1);
      }
    }
  };
  walk(null, 0);
  return lines.join("\n");
}

export function buildSummarizerPrompt(input: {
  readonly systemPrompt: string;
  readonly stepPromptTemplate: string;
  readonly tree: SummaryTreeState;
  readonly allItems: ReadonlyArray<FormattedTurnItem>;
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly minContextIndex?: number;
  readonly recentContextCount: number;
  readonly pruneDoneAfterSteps: number;
  readonly maxItemChars: number;
  readonly includeThinking: boolean;
  readonly includeTools: boolean;
}): string {
  const filterItem = (item: FormattedTurnItem) => {
    if (!input.includeThinking && item.role === "thinking") return false;
    if (!input.includeTools && item.role === "tool") return false;
    return true;
  };

  const floorPos = input.minContextIndex ?? -Infinity;
  const recentPool = input.allItems.filter(
    (item) => item.position >= floorPos && item.position < input.fromIndex && filterItem(item),
  );
  const recentItems =
    input.recentContextCount > 0 ? recentPool.slice(-input.recentContextCount) : [];
  const newItems = input.allItems.filter(
    (item) => item.position >= input.fromIndex && item.position <= input.toIndex && filterItem(item),
  );

  const formatList = (items: ReadonlyArray<FormattedTurnItem>, maxChars: number) =>
    items.length === 0
      ? "(none)"
      : items
          .map(
            (item) =>
              `[#${item.position} ${item.label}]\n${truncateText(item.body, maxChars)}`,
          )
          .join("\n\n");

  const renderedTree = renderTreeForPrompt(input.tree, {
    pruneDoneAfterSteps: input.pruneDoneAfterSteps,
  });
  const recentBlock = formatList(recentItems, Math.min(input.maxItemChars, 400));
  const newBlock = formatList(newItems, input.maxItemChars);

  const stepPrompt = input.stepPromptTemplate
    .replace("{{CURRENT_TREE}}", renderedTree)
    .replace("{{RECENT_CONTEXT}}", recentBlock)
    .replace("{{NEW_ITEMS}}", newBlock);

  return `${input.systemPrompt.trim()}\n\n${stepPrompt.trim()}`;
}

export function extractJsonCandidate(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

function extractStepText(obj: Record<string, unknown>): string | undefined {
  if (typeof obj.text === "string" && obj.text.trim()) return obj.text.trim();
  if (typeof obj.title === "string" && obj.title.trim()) {
    const title = obj.title.trim();
    const summary = typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim() : "";
    return summary ? `${title} — ${summary}` : title;
  }
  if (typeof obj.summary === "string" && obj.summary.trim()) return obj.summary.trim();
  return undefined;
}

export function parseSummaryDelta(rawText: string): {
  readonly delta: SummaryTreeDelta | null;
  readonly error: string | null;
} {
  try {
    const jsonText = extractJsonCandidate(rawText);
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return { delta: null, error: "Response is not a JSON object." };
    }
    const rawOps = Array.isArray(parsed.ops) ? parsed.ops : [];
    const ops: SummaryTreeOp[] = [];
    for (const entry of rawOps) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const op = obj.op;
      if (op === "add" && typeof obj.id === "string") {
        const text = extractStepText(obj);
        if (!text) continue;
        ops.push({
          op: "add",
          id: obj.id.trim(),
          parentId:
            typeof obj.parentId === "string" && obj.parentId.trim() ? obj.parentId.trim() : null,
          text,
        });
      } else if (op === "update" && typeof obj.id === "string") {
        const text = extractStepText(obj);
        ops.push({
          op: "update",
          id: obj.id.trim(),
          ...(text !== undefined ? { text } : {}),
          ...(obj.parentId === null
            ? { parentId: null }
            : typeof obj.parentId === "string"
              ? { parentId: obj.parentId.trim() || null }
              : {}),
        });
      } else if (op === "remove" && typeof obj.id === "string") {
        ops.push({ op: "remove", id: obj.id.trim() });
      }
    }
    return {
      delta: {
        ...(typeof parsed.note === "string" ? { note: parsed.note.trim() } : {}),
        ops,
      },
      error: null,
    };
  } catch (error) {
    return {
      delta: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function applySummaryDelta(
  tree: SummaryTreeState,
  delta: SummaryTreeDelta,
  sourceRange?: { readonly fromIndex: number; readonly toIndex: number },
): SummaryTreeState {
  const nextStep = tree.stepCount + 1;
  const nodes = [...tree.nodes];

  for (const op of delta.ops) {
    switch (op.op) {
      case "add": {
        const existingIndex = nodes.findIndex((n) => n.id === op.id);
        const nextNode: SummaryTreeNode = {
          id: op.id,
          parentId: op.parentId,
          text: op.text,
          ...(sourceRange ? { sourceRange } : {}),
          updatedAtStep: nextStep,
        };
        if (existingIndex >= 0) {
          nodes[existingIndex] = nextNode;
        } else {
          nodes.push(nextNode);
        }
        break;
      }
      case "update": {
        const idx = nodes.findIndex((n) => n.id === op.id);
        if (idx >= 0) {
          const prev = nodes[idx]!;
          nodes[idx] = {
            ...prev,
            ...(op.text !== undefined ? { text: op.text } : {}),
            ...(op.parentId !== undefined ? { parentId: op.parentId } : {}),
            ...(sourceRange
              ? {
                  sourceRange: {
                    fromIndex: prev.sourceRange?.fromIndex ?? sourceRange.fromIndex,
                    toIndex: sourceRange.toIndex,
                  },
                }
              : {}),
            updatedAtStep: nextStep,
          };
        }
        break;
      }
      case "remove": {
        const toRemove = new Set<string>([op.id]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const node of nodes) {
            if (node.parentId && toRemove.has(node.parentId) && !toRemove.has(node.id)) {
              toRemove.add(node.id);
              grew = true;
            }
          }
        }
        for (let i = nodes.length - 1; i >= 0; i--) {
          if (toRemove.has(nodes[i]!.id)) {
            nodes.splice(i, 1);
          }
        }
        break;
      }
    }
  }

  return {
    nodes,
    stepCount: nextStep,
  };
}

export function buildCriticPrompt(input: {
  readonly tree: SummaryTreeState;
  readonly items: ReadonlyArray<FormattedTurnItem>;
  readonly history: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>;
  readonly question: string;
  readonly maxTranscriptChars?: number;
}): string {
  const maxChars = input.maxTranscriptChars ?? 40_000;
  const fullTree = renderTreeForPrompt(input.tree, { pruneDoneAfterSteps: 9999 });
  const transcript = truncateText(
    input.items.map((item) => `[#${item.position} ${item.label}]\n${item.body}`).join("\n\n"),
    maxChars,
  );
  const priorChat =
    input.history.length > 0
      ? `\n\n=== PRIOR EVALUATION CHAT ===\n${input.history
          .map((m) => `${m.role === "user" ? "User" : "Evaluator"}: ${m.text}`)
          .join("\n\n")}`
      : "";

  const firstPos = input.items[0]?.position ?? 0;
  const lastPos = input.items[input.items.length - 1]?.position ?? 0;
  return `You are evaluating the quality of an incremental chronological task-tree summary of a software engineering conversation.
Design criteria for the tree:
- Every item is a single concise step ("text" <= 20 words, no status badges, no separate title/description, no root goal).
- Sufficient granularity: distinct actions, findings, bugs, edits, and test runs should get their own steps/substeps rather than being lumped together.
- Shallow, meaningful nesting: NO redundant wrapper steps (e.g. a parent "Build and test" wrapping "Build" and "Run" should just be two separate steps).

Compare the generated summary tree against the actual conversation transcript (including thinking and tool calls). Be concrete, cite item positions like [#12], point out missed steps, over-nesting/redundant wrappers, steps over 20 words, hallucinations, or prompt improvements.

=== GENERATED SUMMARY TREE ===
${fullTree}

=== ACTUAL CONVERSATION TRANSCRIPT (#${firstPos}..#${lastPos}) ===
${transcript}${priorChat}

=== USER QUESTION ===
${input.question}`;
}
