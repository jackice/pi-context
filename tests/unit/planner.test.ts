import { describe, expect, test } from 'bun:test';
import { planShake } from '../../src/core/planner.ts';
import { validatePlan } from '../../src/core/validate.ts';
import type { Region, PlanOptions, Snapshot } from '../../src/core/types.ts';
const options: PlanOptions = { protectRecentTokens: 0, protectRecentExecutionTurns: 0, minRegionTokens: 10, minSavingsTokens: 1, targetSavingsTokens: 8000, maxEditsPerBoundary: 16, maxScanEntries: 2000, maxScanBytes: 8388608 };
const text = 'export const historicalEvidence = "must retain exactly";\n'.repeat(100);
function read(id: string, turn: number, overrides: Partial<Region> = {}): Region {
  return { id, role: 'toolResult', tool: 'read', text, turn, exchange: id, batch: id, completed: true, current: false, singleText: true, error: false, protectedDocument: false, edited: false, restored: false, proof: { contract: 'builtin:read', cwd: '/fixture', path: '/fixture/a.ts', argsKey: '{}', epoch: 'epoch-1', reliablePath: true, complete: true, metadataKey: '{}' }, ...overrides };
}
const snapshot = (regions: Region[]): Snapshot => ({ valid: true, regions, anchors: [] });

describe('verified read planner', () => {
  test('journal-verified historical anchor without live read proof protects itself without blocking unrelated candidates', () => {
    const input: Snapshot = {
      ...snapshot([read('historical-anchor', 0, { proof: undefined }), read('old', 1), read('new', 2)]),
      anchors: [{ targetId: 'historical-target', anchorId: 'historical-anchor', originalText: text }],
    };
    const plan = planShake(input, options, 'after-reload');
    expect(plan.reason).toBe('planned');
    expect(plan.edits.map(edit => edit.targetId)).toEqual(['old']);
    expect(validatePlan(input, plan, options)).toBe(true);
    for (const overrides of [{ text: 'changed' }, { edited: true }, { error: true }, { singleText: false }, { completed: false }]) {
      const conflicted = { ...input, regions: [read('historical-anchor', 0, { proof: undefined, ...overrides }), ...input.regions.slice(1)] };
      expect(planShake(conflicted, options, 'conflict').reason).toBe('anchor_conflict');
      expect(validatePlan(conflicted, plan, options)).toBe(false);
    }
  });
  test('SQ01 replaces only the older identical read, retaining latest full anchor', () => {
    const input = snapshot([read('old', 0), read('anchor', 1)]);
    const before = JSON.stringify(input);
    const plan = planShake(input, options, 'batch');
    expect(plan.edits.map((edit) => [edit.targetId, edit.anchorId])).toEqual([['old', 'anchor']]);
    expect(plan.edits[0].replacement).toContain('context_recover');
    expect(plan.edits[0].replacement).toContain('complete at reduction time');
    expect(plan.edits[0].replacement).toContain('native compaction may omit');
    expect(plan.edits[0].replacement).toContain('authorization required');
    expect(plan.estimatedSavings).toBeGreaterThan(0);
    expect(JSON.stringify(input)).toBe(before);
  });
  for (const [name, modify] of [
    ['different version', (r: Region) => ({ ...r, text: r.text + 'changed' })],
    ['epoch barrier', (r: Region) => ({ ...r, proof: { ...r.proof!, epoch: 'after-write' } })],
    ['different range', (r: Region) => ({ ...r, proof: { ...r.proof!, argsKey: '{"offset":2}' } })],
    ['different cwd', (r: Region) => ({ ...r, proof: { ...r.proof!, cwd: '/other' } })],
    ['uncertain alias', (r: Region) => ({ ...r, proof: { ...r.proof!, reliablePath: false } })],
    ['host truncation', (r: Region) => ({ ...r, proof: { ...r.proof!, complete: false } })],
    ['metadata value', (r: Region) => ({ ...r, proof: { ...r.proof!, metadataKey: 'diagnostic' } })],
  ] as const) test(`preserves ${name}`, () => expect(planShake(snapshot([read('old', 0), modify(read('new', 1))]), options, 'batch').edits).toEqual([]));
  for (const overrides of [{ error: true }, { singleText: false }, { protectedDocument: true }, { restored: true }, { edited: true }, { current: true }, { completed: false }, { tool: 'unknown' }, { role: 'custom' as const }, { proof: undefined }]) {
    test(`protects ${JSON.stringify(overrides)}`, () => expect(planShake(snapshot([read('old', 0, overrides), read('new', 1)]), options, 'batch').edits).toEqual([]));
  }
  test('protects recent complete execution groups and token window union', () => {
    const input = snapshot([read('old', 0), read('near', 1), read('anchor', 2)]);
    expect(planShake(input, { ...options, protectRecentExecutionTurns: 2 }, 'batch').edits.map((e) => e.targetId)).toEqual(['old']);
    expect(planShake(input, { ...options, protectRecentTokens: 100000 }, 'batch').edits).toEqual([]);
  });
  test('a protected anchor may retain evidence but no protected sibling exchange is edited', () => {
    const input = snapshot([read('old', 0), read('sibling', 1, { exchange: 'group' }), read('anchor', 2, { exchange: 'group', current: true })]);
    expect(planShake(input, { ...options, protectRecentTokens: 1 }, 'batch').edits.map((edit) => edit.targetId)).toEqual(['old']);
  });
  test('final marker and actual savings must be validated independently', () => {
    const input = snapshot([read('old', 0), read('anchor', 1)]);
    const plan = planShake(input, options, 'batch');
    const forged = { ...plan, edits: plan.edits.map((edit) => ({ ...edit, replacement: 'deleted' })) };
    expect(validatePlan(input, forged, options)).toBe(false);
    const equalLengthForgery = { ...plan, edits: plan.edits.map((edit) => ({ ...edit, replacement: 'x'.repeat(edit.replacement.length) })) };
    expect(validatePlan(input, equalLengthForgery, options)).toBe(false);
  });
  test('proof insertion order does not change semantic equivalence', () => {
    const anchor = read('anchor', 1);
    const reversed = Object.fromEntries(Object.entries(anchor.proof!).reverse()) as unknown as NonNullable<Region['proof']>;
    expect(planShake(snapshot([read('old', 0), { ...anchor, proof: reversed }]), options, 'batch').edits.map((edit) => edit.targetId)).toEqual(['old']);
  });
  test('user and custom messages never consume execution-turn protection', () => {
    const input = snapshot([read('old', 0), read('anchor', 1), read('user', 2, { role: 'user', text: 'x'.repeat(70000) }), read('custom', 3, { role: 'custom', text: 'status' })]);
    expect(planShake(input, { ...options, protectRecentExecutionTurns: 2 }, 'batch').edits).toEqual([]);
  });
  test('validator rejects existing anchor conflicts and out-of-window plans', () => {
    const input = snapshot([read('old', 0), read('anchor', 1)]);
    const plan = planShake(input, options, 'batch');
    expect(validatePlan({ ...input, anchors: [{ targetId: 'visible', anchorId: 'missing', originalText: text }] }, plan, options)).toBe(false);
    expect(validatePlan(input, plan, { ...options, maxScanEntries: 1 })).toBe(false);
    expect(validatePlan(input, plan, { ...options, minRegionTokens: 1000000 })).toBe(false);
  });
  test('same parallel batch cannot prove a later anchor', () => expect(planShake(snapshot([read('old', 0, { batch: 'parallel' }), read('new', 0, { batch: 'parallel' })]), options, 'batch').edits).toEqual([]));
  test('protects fixed anchors and fails on a missing dependent anchor', () => {
    const input: Snapshot = { ...snapshot([read('old', 0), read('fixed', 1), read('new', 2)]), anchors: [{ targetId: 'marker', anchorId: 'fixed', originalText: text }] };
    expect(planShake(input, options, 'batch').edits.map((e) => e.targetId)).not.toContain('fixed');
    expect(planShake({ ...input, regions: [read('old', 0)] }, options, 'batch').reason).toBe('anchor_conflict');
  });
  test('bounded suffix still deduplicates a large history', () => {
    const regions = Array.from({ length: 50 }, (_, n) => read(`read-${n}`, n));
    const plan = planShake(snapshot(regions), { ...options, maxScanEntries: 3, maxEditsPerBoundary: 1 }, 'batch');
    expect(plan.edits.map((e) => e.targetId)).toEqual(['read-47']);
  });
  test('rejects duplicate IDs and unpaired surrogates; never reduces arbitrary repeated logs', () => {
    expect(planShake(snapshot([read('same', 0), read('same', 1)]), options, 'batch').reason).toBe('invalid_snapshot');
    expect(planShake(snapshot([read('a', 0, { text: '\ud800'.repeat(1000) }), read('b', 1, { text: '\ud800'.repeat(1000) })]), options, 'batch').edits).toEqual([]);
    expect(planShake(snapshot([read('a', 0, { tool: 'bash' }), read('b', 1, { tool: 'bash' })]), options, 'batch').edits).toEqual([]);
  });
});
