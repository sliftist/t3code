import type { ProviderDriverKind, ServerProviderModelPricing } from "@t3tools/contracts";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";

export type ModelEsque = {
  slug: string;
  name: string;
  shortName?: string | undefined;
  subProvider?: string | undefined;
  aliases?: ReadonlyArray<string> | undefined;
  isDefault?: boolean | undefined;
  badge?: "new" | undefined;
  pricing?: ServerProviderModelPricing | undefined;
  isLegacy?: boolean | undefined;
  isUnavailable?: boolean | undefined;
};

function formatCompactUsdPerMillion(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "";
  if (value === 0) return "0";
  const rounded = Number(value.toPrecision(4));
  if (rounded >= 1) {
    return Number(rounded.toFixed(2)).toString();
  }
  return Number(rounded.toFixed(4)).toString();
}

export function formatCompactModelPricing(
  pricing: ServerProviderModelPricing | undefined,
): string | null {
  if (!pricing) return null;
  const input = formatCompactUsdPerMillion(pricing.inputPerMillionUsd);
  const output = formatCompactUsdPerMillion(pricing.outputPerMillionUsd);
  if (!input || !output) return null;
  return `${input}/${output}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripLeadingQualifier(value: string, qualifier: string | null | undefined): string {
  const trimmedQualifier = qualifier?.trim();
  if (!trimmedQualifier) {
    return value;
  }

  const pattern = new RegExp(`^${escapeRegExp(trimmedQualifier)}(?:\\s*[.:/-]\\s*|\\s+)`, "iu");
  return value.replace(pattern, "").trim() || value;
}

export function getDisplayModelName(
  model: ModelEsque,
  options?: { preferShortName?: boolean },
): string {
  const name = options?.preferShortName && model.shortName ? model.shortName : model.name;
  return stripLeadingQualifier(name, model.subProvider);
}

export function getTriggerDisplayModelName(
  model: ModelEsque,
  driverKind: ProviderDriverKind | null | undefined,
): string {
  const shortName = resolveModelShortName(model, driverKind);
  return getDisplayModelName({ ...model, shortName }, { preferShortName: true });
}
