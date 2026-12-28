import { expect, test } from 'bun:test';
import { reconcile, type ReconciledBatch } from '../../src/integration/journal.ts';
import { contextStatus, formatShakeNotice, parseShakeNotice, pendingShakeNotices, renderShakeNotice, SHAKE_NOTICE_TYPE } from '../../src/ui.ts';

test('status separates summary-only historical references from current edit savings', () => {
  const journal = reconcile([]);
  const status = contextStatus('off', { ...journal, historicalReferences: [{ targetId: 'old', anchorId: 'anchor', anchorVisible: false }] }, 'none', 0);
  expect(status).toContain('1 summary-only historical references');
  expect(status).toContain('recovery authorization required');
  expect(status).toContain('0 verified edits');
  expect(contextStatus('observe', journal, 'none', 0)).toContain('0 summary-only historical references');
});

test('formats and renders only verified notice data without distinguishing generation source', () => {
  const applied = { schemaVersion: 1 as const, batchId: 'b1', kind: 'shake' as const, state: 'Applied' as const, regions: 3, plannedRegions: 3, estimatedSavings: 4200 };
  const legacyAutoNotice = { ...applied, source: 'auto' as const };
  expect(parseShakeNotice(legacyAutoNotice)).toEqual(applied);
  expect(formatShakeNotice(applied)).toBe('Shaken · estimated −4.2K tokens · 3 regions');
  expect(formatShakeNotice({ ...applied, state: 'Partial', regions: 1, plannedRegions: 2, estimatedSavings: 400 })).toBe('Partially shaken · estimated −400 tokens · 1/2 regions');
  expect(formatShakeNotice({ ...applied, kind: 'restore', state: 'Restored', estimatedSavings: -4200 })).toBe('Restored · estimated increase 4.2K tokens · 3 regions');
  expect(parseShakeNotice({ ...applied, state: 'Prepared' })).toBeUndefined();
  expect(parseShakeNotice({ ...applied, kind: 'restore' })).toBeUndefined();
  const theme = { fg: (_color: string, text: string) => `<${text}>` };
  expect(renderShakeNotice(applied, true, theme).render(80)).toEqual(['<Shaken · estimated −4.2K tokens · 3 regions>', '<batch b1>']);
  expect(renderShakeNotice(applied, false, theme).render(12)).toEqual(['<Shaken · est>']);
  expect(renderShakeNotice({ bad: true }, false, theme).render(80)).toEqual([]);
});

test('pending notices require a verified batch and are not repeated for existing notice entries', () => {
  const batch: ReconciledBatch = {
    batchId: 'b1', prepareId: 'p1', kind: 'shake', requestId: 'auto:r', state: 'Applied', missingFinalize: false,
    targets: [{ targetId: 't1', originalHash: 'a'.repeat(64), beforeHash: 'a'.repeat(64), replacementHash: 'b'.repeat(64), strategy: 'R1', anchorId: 'a1', anchorHash: 'a'.repeat(64), estimatedSavings: 900, role: 'toolResult', state: 'Applied', editId: 'e1' }],
  };
  const journal = { ...reconcile([]), batches: [batch], canWrite: true };
  const expected = { schemaVersion: 1, batchId: 'b1', kind: 'shake', state: 'Applied', regions: 1, plannedRegions: 1, estimatedSavings: 900 };
  expect(pendingShakeNotices(journal, [])).toEqual([expected]);
  expect(pendingShakeNotices({ ...journal, batches: [{ ...batch, requestId: 'manual:r' }] }, [])).toEqual([expected]);
  expect(pendingShakeNotices(journal, [{ type: 'custom', customType: SHAKE_NOTICE_TYPE, data: { ...expected, source: 'auto' } }])).toEqual([]);
  expect(pendingShakeNotices({ ...journal, conflicts: ['anchor_conflict'] }, [])).toEqual([expected]);
  expect(pendingShakeNotices({ ...journal, batches: [{ ...batch, state: 'Prepared', targets: [{ ...batch.targets[0], state: 'Prepared', editId: null }] }] }, [])).toEqual([]);
});
