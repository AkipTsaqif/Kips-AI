export type ModelKind = string;

export type ModelPricingUsdPerMillion = {
  input?: number;
  output?: number;
};

export type ModelCapabilities = {
  contextLength?: number;
  maxOutputTokens?: number;
  vision?: boolean;
  tools?: boolean;
  reasoning?: boolean;
  structuredOutput?: boolean;
  kind?: ModelKind;
  pricingUsdPerMillion?: ModelPricingUsdPerMillion;
};

export type ModelCapabilitiesMap = Record<string, ModelCapabilities>;

const MAX_MODEL_ID = 300;
const MAX_KIND_LENGTH = 64;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function positiveSafeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function nonNegativeFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function boolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const values = value.filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 64 && !/[\u0000-\u001f]/.test(item));
  return values.length === value.length ? values : undefined;
}

function hasModality(value: unknown, name: string): boolean {
  const modalities = stringList(value);
  return modalities?.some(item => item.toLowerCase() === name) === true;
}

function inputModalities(row: Record<string, unknown>): unknown {
  if (row.input_modalities !== undefined) return row.input_modalities;
  if (row.inputModalities !== undefined) return row.inputModalities;
  const modalities = record(row.modalities);
  return modalities?.input ?? modalities?.input_modalities ?? modalities?.inputModalities;
}

function capabilityBoolean(
  capabilities: Record<string, unknown> | undefined,
  keys: readonly string[],
): boolean | undefined {
  for (const key of keys) {
    const value = boolean(capabilities?.[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function pricing(row: Record<string, unknown>): ModelPricingUsdPerMillion | undefined {
  const source = record(row.pricing);
  if (!source) return undefined;
  const input = nonNegativeFiniteNumber(source.input ?? source.prompt);
  const output = nonNegativeFiniteNumber(source.output ?? source.completion);
  if (input === undefined && output === undefined) return undefined;
  return {
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
  };
}

function modelId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_MODEL_ID && !/[\u0000-\u001f]/.test(value) ? value : undefined;
}

/**
 * Convert one OpenAI-compatible /v1/models row into the small capability
 * contract used by the owner UI and readiness checks. Unknown fields are
 * intentionally ignored. Malformed values are omitted rather than guessed.
 */
export function deriveModelCapabilities(row: unknown): { id: string; capabilities: ModelCapabilities } | undefined {
  const value = record(row);
  if (!value) return undefined;
  const id = modelId(value.id);
  if (!id) return undefined;

  const nested = record(value.capabilities);
  const vision = capabilityBoolean(nested, ['vision']) ?? (
    hasModality(inputModalities(value), 'image') || hasModality(inputModalities(value), 'image_url')
      ? true
      : undefined
  );
  const tools = capabilityBoolean(nested, ['tool_calling', 'toolCalling', 'tools', 'function_calling', 'functionCalling']);
  const reasoning = capabilityBoolean(nested, ['reasoning']);
  const structuredOutput = capabilityBoolean(nested, ['structured_output', 'structuredOutput', 'json_mode', 'jsonMode']);
  const kind = typeof value.type === 'string' && value.type.length > 0 && value.type.length <= MAX_KIND_LENGTH && !/[\u0000-\u001f]/.test(value.type)
    ? value.type
    : undefined;
  const contextLength = positiveSafeInteger(value.context_length ?? value.contextLength);
  const maxOutputTokens = positiveSafeInteger(value.max_output_tokens ?? value.maxOutputTokens);
  const modelPricing = pricing(value);

  return {
    id,
    capabilities: {
      ...(contextLength === undefined ? {} : { contextLength }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(vision === undefined ? {} : { vision }),
      ...(tools === undefined ? {} : { tools }),
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(structuredOutput === undefined ? {} : { structuredOutput }),
      ...(kind === undefined ? {} : { kind }),
      ...(modelPricing === undefined ? {} : { pricingUsdPerMillion: modelPricing }),
    },
  };
}

/**
 * Build a capability map keyed by model id. Every valid model id gets an
 * entry, including rows with no recognized metadata, so the map stays aligned
 * with the persisted model id list. Duplicate ids keep the first valid row.
 */
export function deriveModelCapabilitiesMap(rows: readonly unknown[]): ModelCapabilitiesMap {
  const result: ModelCapabilitiesMap = {};
  for (const row of rows) {
    const derived = deriveModelCapabilities(row);
    if (derived && !(derived.id in result)) result[derived.id] = derived.capabilities;
  }
  return result;
}

/** Normalizes JSON read from PostgreSQL before exposing it to callers. */
function normalizeCapabilityEntry(value: unknown): ModelCapabilities {
  const source = record(value);
  if (!source) return {};
  const contextLength = positiveSafeInteger(source.contextLength);
  const maxOutputTokens = positiveSafeInteger(source.maxOutputTokens);
  const vision = boolean(source.vision);
  const tools = boolean(source.tools);
  const reasoning = boolean(source.reasoning);
  const structuredOutput = boolean(source.structuredOutput);
  const kind = typeof source.kind === 'string' && source.kind.length > 0 && source.kind.length <= MAX_KIND_LENGTH && !/[\u0000-\u001f]/.test(source.kind)
    ? source.kind
    : undefined;
  const prices = record(source.pricingUsdPerMillion);
  const input = nonNegativeFiniteNumber(prices?.input);
  const output = nonNegativeFiniteNumber(prices?.output);
  const pricingUsdPerMillion = input === undefined && output === undefined
    ? undefined
    : { ...(input === undefined ? {} : { input }), ...(output === undefined ? {} : { output }) };
  return {
    ...(contextLength === undefined ? {} : { contextLength }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(vision === undefined ? {} : { vision }),
    ...(tools === undefined ? {} : { tools }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(structuredOutput === undefined ? {} : { structuredOutput }),
    ...(kind === undefined ? {} : { kind }),
    ...(pricingUsdPerMillion === undefined ? {} : { pricingUsdPerMillion }),
  };
}

export function normalizeModelCapabilitiesMap(value: unknown): ModelCapabilitiesMap {
  const source = record(value);
  if (!source) return {};
  const result: ModelCapabilitiesMap = {};
  for (const [id, capabilities] of Object.entries(source)) {
    const validId = modelId(id);
    if (validId) result[validId] = normalizeCapabilityEntry(capabilities);
  }
  return result;
}

export function modelIdsFromRows(rows: readonly unknown[], maxModels = Number.MAX_SAFE_INTEGER): string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    const id = record(row)?.id;
    if (typeof id === 'string' && id.length > 0 && id.length <= MAX_MODEL_ID && !/[\u0000-\u001f]/.test(id)) ids.add(id);
    if (ids.size >= maxModels) break;
  }
  return [...ids].sort((a, b) => a.localeCompare(b));
}
