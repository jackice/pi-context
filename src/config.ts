export interface ContextConfig {
  readonly version: 1;
  readonly mode: "off" | "observe" | "auto";
  readonly protectRecentTokens: number;
  readonly protectRecentExecutionTurns: number;
  readonly minSavingsTokens: number;
  readonly targetSavingsTokens: number;
  readonly autoPressureRatio: number;
  readonly minRegionTokens: number;
  readonly maxEditsPerBoundary: number;
  readonly minTurnsBetweenAuto: number;
  readonly maxScanEntries: number;
  readonly maxScanBytes: number;
  readonly maxRecoveryBytes: number;
  readonly enableLogReduction: boolean;
}

export const DEFAULT_CONFIG: ContextConfig = Object.freeze({
  version: 1,
  mode: "observe",
  protectRecentTokens: 16000,
  protectRecentExecutionTurns: 2,
  minSavingsTokens: 4000,
  targetSavingsTokens: 8000,
  autoPressureRatio: 0.6,
  minRegionTokens: 400,
  maxEditsPerBoundary: 16,
  minTurnsBetweenAuto: 4,
  maxScanEntries: 2000,
  maxScanBytes: 8388608,
  maxRecoveryBytes: 16384,
  enableLogReduction: false,
});

type ConfigSchema = {
  readonly [Key in keyof ContextConfig]: (value: unknown) => value is ContextConfig[Key];
};

function integerBetween(minimum: number, maximum = Number.MAX_SAFE_INTEGER) {
  return (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) &&
    value >= minimum && value <= maximum;
}

const SCHEMA: ConfigSchema = {
  version: (value): value is 1 => value === 1,
  mode: (value): value is ContextConfig["mode"] =>
    value === "off" || value === "observe" || value === "auto",
  protectRecentTokens: integerBetween(DEFAULT_CONFIG.protectRecentTokens),
  protectRecentExecutionTurns: integerBetween(DEFAULT_CONFIG.protectRecentExecutionTurns),
  minSavingsTokens: integerBetween(DEFAULT_CONFIG.minSavingsTokens),
  targetSavingsTokens: integerBetween(DEFAULT_CONFIG.targetSavingsTokens),
  autoPressureRatio: (value): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0.2 && value <= 0.9,
  minRegionTokens: integerBetween(DEFAULT_CONFIG.minRegionTokens),
  maxEditsPerBoundary: integerBetween(1, 64),
  minTurnsBetweenAuto: integerBetween(0),
  maxScanEntries: integerBetween(1, 10000),
  maxScanBytes: integerBetween(1048576, 33554432),
  maxRecoveryBytes: integerBetween(4, 16384),
  enableLogReduction: (value): value is boolean => typeof value === "boolean",
};

function isConfigKey(key: PropertyKey): key is keyof ContextConfig {
  return Object.hasOwn(SCHEMA, key);
}

export function parseConfig(input: unknown):
  | { ok: true; config: ContextConfig }
  | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "Configuration must be an object" };
  }
  const prototype: unknown = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) {
    return { ok: false, error: "Configuration must be a plain object" };
  }
  const config = { ...DEFAULT_CONFIG };
  function assignField<Key extends keyof ContextConfig>(key: Key, value: unknown): boolean {
    const validate = SCHEMA[key];
    if (!validate(value)) return false;
    config[key] = value;
    return true;
  }
  for (const key of Reflect.ownKeys(input)) {
    if (!isConfigKey(key)) {
      return { ok: false, error: `Unknown configuration field: ${String(key)}` };
    }
    const value: unknown = Reflect.get(input, key);
    if (!assignField(key, value)) {
      return { ok: false, error: `Invalid configuration field: ${key}` };
    }
  }
  if (config.targetSavingsTokens < config.minSavingsTokens) {
    return { ok: false, error: "targetSavingsTokens must be at least minSavingsTokens" };
  }
  return { ok: true, config };
}
