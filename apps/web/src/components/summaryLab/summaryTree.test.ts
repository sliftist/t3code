import { describe, expect, it } from "vitest";
import {
  applySummaryDelta,
  buildSummarizerPrompt,
  DEFAULT_STEP_PROMPT_TEMPLATE,
  DEFAULT_SYSTEM_PROMPT,
  EMPTY_SUMMARY_TREE,
  parseSummaryDelta,
  renderTreeForPrompt,
  type FormattedTurnItem,
} from "./summaryTree";

describe("summaryTree delta engine", () => {
  it("parses fenced JSON deltas and applies add/update/set_active/remove", () => {
    const raw = [
      "```json",
      JSON.stringify({
        note: "Started login fix",
        ops: [
          { op: "set_goal", goal: "Fix OAuth login loop" },
          {
            op: "add",
            id: "t1",
            parentId: null,
            title: "Investigate redirect",
            status: "in_progress",
            summary: "Checking callback URL mismatch.",
          },
          {
            op: "add",
            id: "t1.1",
            parentId: "t1",
            title: "Read auth route",
            status: "done",
            summary: "Found trailing slash bug.",
          },
          { op: "set_active", id: "t1" },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseSummaryDelta(raw);
    expect(parsed.error).toBeNull();
    expect(parsed.delta?.ops).toHaveLength(4);

    const s1 = applySummaryDelta(EMPTY_SUMMARY_TREE, parsed.delta!, { fromIndex: 0, toIndex: 3 });
    expect(s1.goal).toBe("Fix OAuth login loop");
    expect(s1.activeNodeId).toBe("t1");
    expect(s1.nodes).toHaveLength(2);
    expect(s1.stepCount).toBe(1);

    const s2 = applySummaryDelta(s1, {
      ops: [
        { op: "update", id: "t1", status: "done", summary: "Fixed redirect." },
        { op: "remove", id: "t1.1" },
        { op: "set_active", id: null },
      ],
    });
    expect(s2.nodes).toHaveLength(1);
    expect(s2.nodes[0]?.status).toBe("done");
    expect(s2.activeNodeId).toBeNull();
  });

  it("prunes older done nodes to collapsed lines in prompt rendering", () => {
    let tree = applySummaryDelta(EMPTY_SUMMARY_TREE, {
      ops: [
        { op: "set_goal", goal: "Ship feature" },
        {
          op: "add",
          id: "t1",
          parentId: null,
          title: "Old finished step",
          status: "done",
          summary: "Detailed summary that should fall out later.",
          details: "fileA.ts, fileB.ts",
        },
      ],
    });
    // Advance 4 steps so t1 ages out
    for (let i = 0; i < 4; i++) {
      tree = applySummaryDelta(tree, { ops: [] });
    }
    const rendered = renderTreeForPrompt(tree, { pruneDoneAfterSteps: 2 });
    expect(rendered).toContain("[t1] (done) Old finished step [collapsed]");
    expect(rendered).not.toContain("fileA.ts");
  });

  it("builds a prompt with sliding recent context and new items", () => {
    const items: FormattedTurnItem[] = [
      { index: 0, position: 0, id: "i0", rawItemId: "i0" as never, sourceThreadId: "t0" as never, type: "user_message", role: "user", label: "User", body: "Build tree", timestampMs: null, durationMs: null, hasOmittedBody: false },
      { index: 1, position: 1, id: "i1", rawItemId: "i1" as never, sourceThreadId: "t0" as never, type: "reasoning", role: "thinking", label: "Thinking", body: "Plan it", timestampMs: null, durationMs: null, hasOmittedBody: false },
      { index: 2, position: 2, id: "i2", rawItemId: "i2" as never, sourceThreadId: "t0" as never, type: "assistant_message", role: "assistant", label: "Assistant", body: "Done", timestampMs: null, durationMs: null, hasOmittedBody: false },
    ];
    const prompt = buildSummarizerPrompt({
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      stepPromptTemplate: DEFAULT_STEP_PROMPT_TEMPLATE,
      tree: EMPTY_SUMMARY_TREE,
      allItems: items,
      fromIndex: 1,
      toIndex: 2,
      recentContextCount: 1,
      pruneDoneAfterSteps: 3,
      maxItemChars: 1000,
      includeThinking: true,
      includeTools: true,
    });
    expect(prompt).toContain("[#0 User]\nBuild tree");
    expect(prompt).toContain("[#1 Thinking]\nPlan it");
    expect(prompt).toContain("[#2 Assistant]\nDone");
  });
});
