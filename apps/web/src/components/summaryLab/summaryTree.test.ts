import { describe, expect, it } from "vitest";
import {
  applySummaryDelta,
  buildSummarizerPrompt,
  countWords,
  DEFAULT_STEP_PROMPT_TEMPLATE,
  DEFAULT_SYSTEM_PROMPT,
  EMPTY_SUMMARY_TREE,
  parseSummaryDelta,
  renderTreeForPrompt,
  type FormattedTurnItem,
} from "./summaryTree";

describe("summaryTree delta engine", () => {
  it("parses fenced JSON deltas with single-text steps and applies add/update/remove", () => {
    const raw = [
      "```json",
      JSON.stringify({
        note: "Started login fix",
        ops: [
          {
            op: "add",
            id: "s1",
            parentId: null,
            text: "Investigate OAuth callback redirect loop on staging",
          },
          {
            op: "add",
            id: "s1.1",
            parentId: "s1",
            text: "Find trailing-slash mismatch on redirect_uri in auth/callback.ts",
          },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseSummaryDelta(raw);
    expect(parsed.error).toBeNull();
    expect(parsed.delta?.ops).toHaveLength(2);

    const s1 = applySummaryDelta(EMPTY_SUMMARY_TREE, parsed.delta!, { fromIndex: 10, toIndex: 13 });
    expect(s1.nodes).toHaveLength(2);
    expect(s1.nodes[0]?.text).toBe("Investigate OAuth callback redirect loop on staging");
    expect(countWords(s1.nodes[0]!.text)).toBeLessThanOrEqual(20);
    expect(s1.stepCount).toBe(1);

    const s2 = applySummaryDelta(s1, {
      ops: [
        { op: "update", id: "s1", text: "Fix OAuth callback trailing-slash mismatch in auth/callback.ts" },
        { op: "remove", id: "s1.1" },
      ],
    });
    expect(s2.nodes).toHaveLength(1);
    expect(s2.nodes[0]?.text).toBe(
      "Fix OAuth callback trailing-slash mismatch in auth/callback.ts",
    );
  });

  it("collapses older untouched subtrees in prompt rendering while keeping top-level steps", () => {
    let tree = applySummaryDelta(EMPTY_SUMMARY_TREE, {
      ops: [
        { op: "add", id: "s1", parentId: null, text: "Fix OAuth redirect loop" },
        { op: "add", id: "s1.1", parentId: "s1", text: "Inspect auth/callback.ts" },
      ],
    });
    for (let i = 0; i < 4; i++) {
      tree = applySummaryDelta(tree, { ops: [] });
    }
    const rendered = renderTreeForPrompt(tree, { pruneDoneAfterSteps: 2 });
    expect(rendered).toContain("- [s1] Fix OAuth redirect loop (+1 older substeps collapsed)");
    expect(rendered).not.toContain("Inspect auth/callback.ts");
  });

  it("builds a prompt with sliding recent context and new items by absolute position", () => {
    const items: FormattedTurnItem[] = [
      { index: 0, position: 100, id: "i0", rawItemId: "i0" as never, sourceThreadId: "t0" as never, type: "user_message", role: "user", label: "User", body: "Build tree", timestampMs: null, durationMs: null, hasOmittedBody: false },
      { index: 1, position: 101, id: "i1", rawItemId: "i1" as never, sourceThreadId: "t0" as never, type: "reasoning", role: "thinking", label: "Thinking", body: "Plan it", timestampMs: null, durationMs: null, hasOmittedBody: false },
      { index: 2, position: 102, id: "i2", rawItemId: "i2" as never, sourceThreadId: "t0" as never, type: "assistant_message", role: "assistant", label: "Assistant", body: "Done", timestampMs: null, durationMs: null, hasOmittedBody: false },
    ];
    const prompt = buildSummarizerPrompt({
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      stepPromptTemplate: DEFAULT_STEP_PROMPT_TEMPLATE,
      tree: EMPTY_SUMMARY_TREE,
      allItems: items,
      fromIndex: 101,
      toIndex: 102,
      recentContextCount: 1,
      pruneDoneAfterSteps: 3,
      maxItemChars: 1000,
      includeThinking: true,
      includeTools: true,
    });
    expect(prompt).toContain("[#100 User]\nBuild tree");
    expect(prompt).toContain("[#101 Thinking]\nPlan it");
    expect(prompt).toContain("[#102 Assistant]\nDone");
  });
});
