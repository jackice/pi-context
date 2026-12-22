import { expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { planShake } from '../../src/core/planner.ts';
import { validatePlan } from '../../src/core/validate.ts';
import type { Region, PlanOptions, Snapshot } from '../../src/core/types.ts';
const options: PlanOptions = { protectRecentTokens: 0, protectRecentExecutionTurns: 0, minRegionTokens: 1, minSavingsTokens: 1, targetSavingsTokens: 8000, maxEditsPerBoundary: 16, maxScanEntries: 2000, maxScanBytes: 8388608 };
const seed = 20261218;
function input(text: string, protectedOld: boolean): Snapshot {
  const regions: Region[] = [0, 1, 2].map((turn) => ({ id: `id-${turn}`, role: 'toolResult', tool: 'read', text, turn, exchange: `exchange-${turn}`, batch: `batch-${turn}`, completed: true, current: false, singleText: true, error: false, protectedDocument: turn === 0 && protectedOld, edited: false, restored: false, proof: { contract: 'builtin:read', cwd: '/fixture', path: '/fixture/a.ts', argsKey: '{}', epoch: '1', reliablePath: true, complete: true, metadataKey: '{}' } }));
  return { regions, anchors: [], valid: true };
}

test('1000 generated contexts: deterministic, immutable, independently valid, no anchor edited', () => {
  fc.assert(fc.property(fc.string({ minLength: 400, maxLength: 800 }), fc.boolean(), fc.integer({ min: 1, max: 64 }), (text, protectedOld, budget) => {
    const snapshot = input(text, protectedOld);
    const before = JSON.stringify(snapshot);
    const config = { ...options, maxEditsPerBoundary: budget };
    const plan = planShake(snapshot, config, 'fixed-batch');
    expect(plan).toEqual(planShake(snapshot, config, 'fixed-batch'));
    expect(validatePlan(snapshot, plan, config)).toBe(true);
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(plan.edits.length).toBeLessThanOrEqual(budget);
    if (protectedOld) expect(plan.edits.some((edit) => edit.targetId === 'id-0')).toBe(false);
    const targets = new Set(plan.edits.map((edit) => edit.targetId));
    for (const edit of plan.edits) expect(targets.has(edit.anchorId)).toBe(false);
  }), { seed, numRuns: 1000 });
});

test('1000 unknown-tool contexts: repeated output and unlimited savings never authorize edits', () => {
  fc.assert(fc.property(fc.string(), (text) => {
    const snapshot = input(text.repeat(10), false);
    const unknown: Snapshot = { ...snapshot, regions: snapshot.regions.map((region) => ({ ...region, tool: 'unknown-tool' })) };
    expect(planShake(unknown, options, 'fixed-batch').edits).toEqual([]);
  }), { seed, numRuns: 1000 });
});

test('1000 invalid plans cannot remove protection or corrupt original hash', () => {
  fc.assert(fc.property(fc.string({ minLength: 400, maxLength: 600 }), (text) => {
    const snapshot = input(text, false);
    const plan = planShake(snapshot, options, 'fixed-batch');
    if (!plan.edits.length) return;
    const tampered = { ...plan, edits: plan.edits.map((edit) => ({ ...edit, originalHash: 'forged' })) };
    expect(validatePlan(snapshot, tampered, options)).toBe(false);
    expect(planShake(snapshot, { ...options, protectRecentTokens: 1000000 }, 'fixed-batch').edits).toEqual([]);
  }), { seed, numRuns: 1000 });
});
