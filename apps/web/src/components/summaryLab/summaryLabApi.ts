import type { ModelSelection } from "@t3tools/contracts";

export interface SummaryLabRunResult {
  readonly text: string;
  readonly durationMs: number;
}

export async function runSummaryLabPrompt(input: {
  readonly prompt: string;
  readonly modelSelection: ModelSelection;
  readonly cwd?: string;
  readonly signal?: AbortSignal;
}): Promise<SummaryLabRunResult> {
  const response = await fetch("/api/summary-lab/run", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: input.prompt,
      modelSelection: input.modelSelection,
      ...(input.cwd ? { cwd: input.cwd } : {}),
    }),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const body = (await response.json().catch(() => null)) as
    | (SummaryLabRunResult & { readonly error?: string })
    | null;
  if (!response.ok || body === null || typeof body.text !== "string") {
    throw new Error(body?.error ?? `Summary Lab request failed (${response.status}).`);
  }
  return { text: body.text, durationMs: body.durationMs ?? 0 };
}
