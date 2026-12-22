import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG, parseConfig } from "../../src/config.js";

const expectedDefaults = {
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
} as const;

function expectInvalid(input: unknown, field?: string): void {
  const result = parseConfig(input);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("Expected invalid configuration");
  expect(result.error.length).toBeGreaterThan(0);
  expect("config" in result).toBe(false);
  if (field !== undefined) expect(result.error).toContain(field);
}

describe("configuration defaults and overrides", () => {
  test("uses the complete production defaults for an empty object", () => {
    expect(DEFAULT_CONFIG).toEqual(expectedDefaults);
    expect(parseConfig({})).toEqual({ ok: true, config: expectedDefaults });
  });

  test("accepts a complete v1 configuration without changing it", () => {
    expect(parseConfig(expectedDefaults)).toEqual({ ok: true, config: expectedDefaults });
  });

  test("merges a partial camelCase configuration without changing its input", () => {
    const input = Object.freeze({ maxEditsPerBoundary: 1, maxRecoveryBytes: 4 });
    expect(parseConfig(input)).toEqual({
      ok: true,
      config: { ...expectedDefaults, ...input },
    });
    expect(input).toEqual({ maxEditsPerBoundary: 1, maxRecoveryBytes: 4 });
  });

  test.each(["off", "observe", "auto"] as const)("accepts mode %s at the schema layer", (mode) => {
    expect(parseConfig({ mode })).toEqual({
      ok: true,
      config: { ...expectedDefaults, mode },
    });
  });

  test("permits R2 configuration without pretending to grant adapter capabilities", () => {
    expect(parseConfig({ mode: "auto", enableLogReduction: true })).toEqual({
      ok: true,
      config: { ...expectedDefaults, mode: "auto", enableLogReduction: true },
    });
  });

  test("accepts null-prototype records", () => {
    const input: Record<string, unknown> = Object.create(null);
    input.mode = "off";
    expect(parseConfig(input)).toEqual({
      ok: true,
      config: { ...expectedDefaults, mode: "off" },
    });
  });
});

describe("strict object schema", () => {
  test.each([
    undefined, null, true, false, 1, 0, "", "{}", [], [expectedDefaults],
    new Date(0), new Map(), new Set(), () => ({}),
  ].map((value) => ({ value })))("rejects non-record input %#", ({ value }) => {
    expectInvalid(value);
  });

  test.each(["unknown", "protect_recent_tokens", "constructor", "__proto__"])(
    "rejects unknown own field %s",
    (field) => {
      expectInvalid({ [field]: 1 }, field);
    },
  );

  test("rejects symbol keys instead of silently ignoring them", () => {
    expectInvalid({ [Symbol("unknown")]: true });
  });

  test("does not accept inherited configuration", () => {
    const input: unknown = Object.create({ mode: "auto" });
    expectInvalid(input);
  });

  test.each([0, 2, -1, 1.5, Infinity, -Infinity, NaN, "1", null, undefined, true])(
    "rejects unsupported version %#",
    (version) => { expectInvalid({ version }, "version"); },
  );

  test.each(["on", "AUTO", "", 0, false, null, undefined])(
    "rejects invalid mode %# without returning an active configuration",
    (mode) => { expectInvalid({ mode }, "mode"); },
  );

  test.each([0, 1, "true", "false", null, undefined, {}, []].map((value) => ({ value })))(
    "requires a boolean R2 switch %#",
    ({ value }) => { expectInvalid({ enableLogReduction: value }, "enableLogReduction"); },
  );

  test("does not include unknown field values in error messages", () => {
    const result = parseConfig({ unknown: "/private/sensitive-value" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).not.toContain("/private/sensitive-value");
  });
});

const integerFields = [
  "protectRecentTokens", "protectRecentExecutionTurns", "minSavingsTokens",
  "targetSavingsTokens", "minRegionTokens", "maxEditsPerBoundary",
  "minTurnsBetweenAuto", "maxScanEntries", "maxScanBytes", "maxRecoveryBytes",
] as const;

describe("finite safe integers", () => {
  for (const field of integerFields) {
    test.each([undefined, null, true, "16000", {}, [], NaN, Infinity, -Infinity,
      1.5, -1, Number.MAX_SAFE_INTEGER + 1].map((value) => ({ value })))(`${field} rejects non-integer or unsafe value %#`, ({ value }) => {
      expectInvalid({ [field]: value }, field);
    });
  }

  test.each(integerFields.filter((field) => field !== "minTurnsBetweenAuto"))(
    "%s rejects zero", (field) => { expectInvalid({ [field]: 0 }, field); },
  );

  test("allows zero cooldown", () => {
    expect(parseConfig({ minTurnsBetweenAuto: 0 })).toEqual({
      ok: true,
      config: { ...expectedDefaults, minTurnsBetweenAuto: 0 },
    });
  });
});

const protectedMinimums = [
  ["protectRecentTokens", 16000],
  ["protectRecentExecutionTurns", 2],
  ["minSavingsTokens", 4000],
  ["targetSavingsTokens", 8000],
  ["minRegionTokens", 400],
] as const;

describe("production protection and savings thresholds", () => {
  for (const [field, minimum] of protectedMinimums) {
    test(`${field} cannot be lowered below ${minimum}`, () => {
      expectInvalid({ [field]: minimum - 1 }, field);
    });

    test(`${field} accepts its production minimum and larger integers`, () => {
      for (const value of [minimum, minimum + 1]) {
        expect(parseConfig({ [field]: value })).toEqual({
          ok: true,
          config: { ...expectedDefaults, [field]: value },
        });
      }
    });
  }

  test("requires target savings to be at least minimum savings after defaults", () => {
    expectInvalid({ minSavingsTokens: 8001 }, "targetSavingsTokens");
    expectInvalid({ minSavingsTokens: 9000, targetSavingsTokens: 8999 }, "targetSavingsTokens");
    expect(parseConfig({ minSavingsTokens: 9000, targetSavingsTokens: 9000 })).toEqual({
      ok: true,
      config: { ...expectedDefaults, minSavingsTokens: 9000, targetSavingsTokens: 9000 },
    });
  });

  test("accepts safe integer maxima for fields without a smaller specified cap", () => {
    const input = {
      protectRecentTokens: Number.MAX_SAFE_INTEGER,
      protectRecentExecutionTurns: Number.MAX_SAFE_INTEGER,
      minSavingsTokens: Number.MAX_SAFE_INTEGER,
      targetSavingsTokens: Number.MAX_SAFE_INTEGER,
      minRegionTokens: Number.MAX_SAFE_INTEGER,
      minTurnsBetweenAuto: Number.MAX_SAFE_INTEGER,
    };
    expect(parseConfig(input)).toEqual({ ok: true, config: { ...expectedDefaults, ...input } });
  });
});

const boundedFields = [
  ["maxEditsPerBoundary", 1, 64],
  ["maxScanEntries", 1, 10000],
  ["maxScanBytes", 1048576, 33554432],
  ["maxRecoveryBytes", 4, 16384],
] as const;

describe("bounded resource configuration", () => {
  for (const [field, minimum, maximum] of boundedFields) {
    test(`${field} accepts both inclusive boundaries`, () => {
      for (const value of [minimum, maximum]) {
        expect(parseConfig({ [field]: value })).toEqual({
          ok: true,
          config: { ...expectedDefaults, [field]: value },
        });
      }
    });

    test(`${field} rejects values outside either boundary`, () => {
      expectInvalid({ [field]: minimum - 1 }, field);
      expectInvalid({ [field]: maximum + 1 }, field);
    });
  }

  test.each([0.2, 0.6, 0.9])("accepts pressure ratio %s", (autoPressureRatio) => {
    expect(parseConfig({ autoPressureRatio })).toEqual({
      ok: true,
      config: { ...expectedDefaults, autoPressureRatio },
    });
  });

  test.each([-1, 0, 0.199999, 0.900001, 1, NaN, Infinity, -Infinity,
    "0.6", true, undefined, null, {}, []].map((value) => ({ value })))("rejects invalid pressure ratio %#", ({ value }) => {
      expectInvalid({ autoPressureRatio: value }, "autoPressureRatio");
    });
});
