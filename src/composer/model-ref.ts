// Model reference & catalog lookup helpers shared by model-browser-logic and model-presets.

import type { ProviderModelOption } from "@/contracts";

/** A serialized `[provider, model]` route, or null for ordinary aliases and qualified names. */
export function parseModelRoute(model: string): [string, string] | null {
  if (!model.startsWith("[")) return null;
  try {
    const route: unknown = JSON.parse(model);
    if (
      Array.isArray(route) &&
      route.length === 2 &&
      route.every((part) => typeof part === "string" && part.length > 0)
    ) {
      return [route[0]!, route[1]!];
    }
  } catch {
    // Ordinary aliases and qualified names are not JSON arrays.
  }
  return null;
}

/** The current `provider/model` id of a model reference stored as a JSON route, else null. */
export function modelRouteId(reference: string): string | null {
  const route = parseModelRoute(reference);
  return route ? `${route[0]}/${route[1]}` : null;
}

/** Whether `reference`, a current id or a stored JSON route, names the model `modelId`. */
export function isModelReference(modelId: string, reference: string): boolean {
  return modelId === reference || modelId === modelRouteId(reference);
}

export function findModelByReference(
  models: readonly ProviderModelOption[] | null | undefined,
  modelId: string,
): ProviderModelOption | null {
  if (!models || models.length === 0) return null;
  const normalized = modelId.trim();
  if (!normalized) return null;
  const routeId = modelRouteId(normalized);
  return (
    models.find((model) => model.id === normalized) ??
    models.find((model) => model.aliases?.includes(normalized)) ??
    (routeId ? models.find((model) => model.id === routeId) : undefined) ??
    null
  );
}

export function filterSelectableModels(
  models: readonly ProviderModelOption[] | null | undefined,
): ProviderModelOption[] {
  return models ? models.filter((model) => model.isSelectable !== false) : [];
}
