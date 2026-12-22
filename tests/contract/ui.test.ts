import { expect, test } from 'bun:test';
import { reconcile } from '../../src/integration/journal.ts';
import { contextStatus } from '../../src/ui.ts';

test('status separates summary-only historical references from current edit savings', () => {
  const journal = reconcile([]);
  const status = contextStatus('off', { ...journal, historicalReferences: [{ targetId: 'old', anchorId: 'anchor', anchorVisible: false }] }, 'none', 0);
  expect(status).toContain('1 summary-only historical references');
  expect(status).toContain('recovery authorization required');
  expect(status).toContain('0 verified edits');
  expect(contextStatus('observe', journal, 'none', 0)).toContain('0 summary-only historical references');
});
