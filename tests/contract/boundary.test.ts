import { expect, test } from 'bun:test';
import { createBoundaryController } from '../../src/integration/boundary.ts';

test('pending manual intent does not wake model; cancellation and branch switch invalidate it', () => {
  const state = createBoundaryController();
  expect(state.requestManual('session-a')).toBe(true);
  expect(state.requestManual('session-a')).toBe(false);
  expect(state.status().manual).toBe('pending');
  state.cancelManual();
  expect(state.status().manual).toBe('cancelled');
  state.requestManual('session-a');
  state.switchScope('session-b');
  expect(state.status().manual).toBe('cancelled');
});

test('error, aborted, queued or compaction boundary preserves pending intent', () => {
  const state = createBoundaryController();
  state.requestManual('session');
  for (const gate of [{ outcome: 'error', pending: false, compaction: false }, { outcome: 'aborted', pending: false, compaction: false }, { outcome: 'completed', pending: true, compaction: false }, { outcome: 'completed', pending: false, compaction: true }] as const) {
    expect(state.canSubmit(gate)).toBe(false);
    expect(state.status().manual).toBe('pending');
  }
  expect(state.canSubmit({ outcome: 'completed', pending: false, compaction: false })).toBe(true);
});

test('submitted draft is never marked applied until actual branch reconciliation', () => {
  const state = createBoundaryController(); state.requestManual('session');
  state.submitted('batch');
  expect(state.status().manual).toBe('pending');
  state.reconciled('batch', 'missing');
  expect(state.status().manual).toBe('failed');
  state.requestManual('session'); state.submitted('batch-2');
  state.reconciled('batch-2', 'partial');
  expect(state.status().manual).toBe('partial');
});

test('cancellation succeeds only for an unsubmitted pending request', () => {
  const state = createBoundaryController();
  expect(state.cancelManual()).toBe(false);
  state.requestManual('session');
  expect(state.cancelManual()).toBe(true);
  expect(state.cancelManual()).toBe(false);
  state.requestManual('session'); state.submitted('batch');
  expect(state.cancelManual()).toBe(false);
  expect(state.status()).toEqual({ manual: 'pending', batchId: 'batch' });
  state.reconciled('batch', 'applied');
  expect(state.cancelManual()).toBe(false);
});
