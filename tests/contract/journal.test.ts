import { describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import * as journal from '../../src/integration/journal.ts';
import type { HostEntry, BatchTargetInput, JournalBatch } from '../../src/integration/journal.ts';

// Journal API consumes actual ordered getBranch entries, never an in-memory plan.
// Only a matched content-only context_edit can grant ownership; finalize is not evidence.
const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const original = 'const evidence = "中文 😀";\r\n'.repeat(80);
const marker = '[pi-context: fixture reduction]';
function message(id: string, text = original): HostEntry {
  return { id, parentId: null, type: 'message', message: { role: 'toolResult', toolCallId: `call-${id}`, toolName: 'read', timestamp: 1, details: { unchanged: true }, content: [{ type: 'text', text }] } };
}
function target(targetId = 'a', overrides: Partial<BatchTargetInput> = {}): BatchTargetInput {
  return { targetId, originalText: original, beforeText: original, replacement: marker, strategy: 'R1', anchorId: 'anchor', anchorHash: hash(original), estimatedSavings: 300, role: 'toolResult', ...overrides };
}
function batch(targets: readonly BatchTargetInput[] = [target()], kind: 'shake' | 'restore' = 'shake'): JournalBatch {
  const result = journal.buildBatch({ kind, requestId: 'request-1', targets });
  expect(result).toBeDefined();
  return result!;
}
function entries(b: JournalBatch, prefix = 'one'): HostEntry[] {
  return [{ ...b.prepareDraft, id: `${prefix}-prepare`, parentId: null }, ...b.edits.map((edit, n) => ({ ...edit, id: `${prefix}-edit-${n}`, parentId: null })), { ...b.finalizeDraft, id: `${prefix}-finalize`, parentId: null }];
}
function branch(...entries: HostEntry[]): readonly HostEntry[] {
  return entries.map((entry, n) => ({ ...entry, parentId: n === 0 ? null : entries[n - 1].id }));
}
const seed = (): HostEntry[] => [message('a'), message('b'), message('anchor')];
const foreign = (id: string, targetId = 'a', text = 'foreign'): HostEntry => ({ id, parentId: null, type: 'context_edit', targetId, replacement: { content: [{ type: 'text', text }] } });
function custom(id: string, customType: string, data: unknown): HostEntry { return { id, parentId: null, type: 'custom', customType, data }; }

 describe('actual branch journal reconciliation', () => {
  test('entry budgets fail closed without inventing recovery or retaining savings', () => {
    const shake = batch();
    const restore = batch([target('a', { beforeText: marker, replacement: original, strategy: 'restore', anchorId: null, anchorHash: null, estimatedSavings: -300 })], 'restore');
    const history = branch(...seed(), ...entries(shake), ...entries(restore, 'restore'));
    expect(journal.reconcile(history, { maxScanEntries: history.length }).restoredTargetIds.has('a')).toBe(true);
    const limited = journal.reconcile(history, { maxScanEntries: history.length - 1 });
    expect(limited.canWrite).toBe(false);
    expect(limited.conflicts).toContain('scan_budget_exceeded');
    expect(limited.owned).toEqual([]);
    expect(limited.batches).toEqual([]);
    expect([...limited.restoredTargetIds]).toEqual([]);
  });
  test('default byte and entry limits reject oversized histories before granting ownership', () => {
    const shake = batch();
    for (const extras of [[message('huge', 'x'.repeat(8 * 1024 * 1024))], Array.from({ length: 2000 }, (_, n) => message(`extra-${n}`, ''))]) {
      const result = journal.reconcile(branch(...seed(), ...entries(shake), ...extras));
      expect(result.canWrite).toBe(false);
      expect(result.owned).toEqual([]);
    }
  });
  test('hashes only prepare targets and anchors once per call, never unrelated tools or unknown targets', () => {
    const shake = batch();
    const update = spyOn(Object.getPrototypeOf(createHash('sha256')), 'update');
    try {
      const history = branch(...seed(), message('unrelated'), ...entries(shake));
      expect(journal.reconcile(history).owned).toHaveLength(1);
      expect(update.mock.calls.filter(([text]) => text === original)).toHaveLength(2);
      update.mockClear();
      const unknown = batch([target('missing')]);
      update.mockClear();
      expect(journal.reconcile(branch(...seed(), ...entries(unknown))).owned).toEqual([]);
      expect(update.mock.calls.filter(([text]) => text === original)).toHaveLength(0);
    } finally { update.mockRestore(); }
  });
  test('builds production schema without text or paths and a fresh UUID for every batch', () => {
    const b = batch();
    expect(b.batchId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(batch().batchId).not.toBe(b.batchId);
    expect(b.prepareDraft.data).toEqual({ schemaVersion: 1, batchId: b.batchId, kind: 'shake', requestId: 'request-1', targets: [{ targetId: 'a', originalHash: hash(original), beforeHash: hash(original), replacementHash: hash(marker), strategy: 'R1', anchorId: 'anchor', anchorHash: hash(original), estimatedSavings: 300, role: 'toolResult' }] });
    expect(JSON.stringify(b.prepareDraft.data)).not.toContain(original);
    expect(journal.parsePrepare({ ...b.prepareDraft.data, path: '/private/file' })).toBeUndefined();
  });
  test('prepare/finalize alone never claim success or recovery ownership', () => {
    const b = batch();
    const [prepare, , finalize] = entries(b);
    const result = journal.reconcile(branch(...seed(), prepare, finalize));
    expect(result.batches[0].state).toBe('Prepared');
    expect(result.owned).toEqual([]);
  });
  test('claims exact raw UTF8 edits and keeps original metadata unchanged', () => {
    const b = batch();
    const input = branch(...seed(), ...entries(b));
    const before = JSON.stringify(input);
    const result = journal.reconcile(input);
    expect(result.canWrite).toBe(true);
    expect(result.batches[0].state).toBe('Applied');
    expect(result.owned.map((item) => [item.targetId, item.originalHash, item.editId])).toEqual([['a', hash(original), 'one-edit-0']]);
    expect([...result.protectedAnchorIds]).toEqual(['anchor']);
    expect(JSON.stringify(input)).toBe(before);
  });
  test('partial interruption and missing finalize claim only persisted edits', () => {
    const b = batch([target('a'), target('b')]);
    const result = journal.reconcile(branch(...seed(), ...entries(b).slice(0, 2)));
    expect(result.batches[0].state).toBe('Partial');
    expect(result.batches[0].missingFinalize).toBe(true);
    expect(result.owned.map((item) => item.targetId)).toEqual(['a']);
  });
  test('missing finalize claims end at the next legal prepare, not a later old edit', () => {
    const first = batch();
    const next = batch([target('b')]);
    const result = journal.reconcile(branch(...seed(), entries(first)[0], entries(next, 'two')[0], entries(first)[1]));
    expect(result.batches[0].state).toBe('Prepared');
    expect(result.owned).toEqual([]);
  });
  test('other custom types do not truncate missing-finalize intervals', () => {
    const b = batch();
    const result = journal.reconcile(branch(...seed(), entries(b)[0], custom('other', 'other.prepare', {}), entries(b)[1]));
    expect(result.owned.map((item) => item.targetId)).toEqual(['a']);
  });
  test('a legal finalize stops matching and a later edit supersedes even identical text', () => {
    const b = batch();
    const result = journal.reconcile(branch(...seed(), ...entries(b), foreign('later', 'a', marker)));
    expect(result.batches[0].state).toBe('Superseded');
    expect(result.owned).toEqual([]);
    const noEditBeforeEnd = journal.reconcile(branch(...seed(), entries(b)[0], entries(b)[2], entries(b)[1]));
    expect(noEditBeforeEnd.owned).toEqual([]);
  });
  test('fake markers without prepare never grant ownership', () => {
    expect(journal.reconcile(branch(...seed(), foreign('forged', 'a', marker))).owned).toEqual([]);
  });
  for (const name of ['duplicate-batch', 'duplicate-target', 'wrong-hash', 'double-edit', 'wrong-original', 'wrong-before', 'metadata-edit', 'invalid-prepare', 'invalid-finalize', 'wrong-finalize', 'wrong-count', 'reversed-finalize'] as const) {
    test(`refuses ambiguous or invalid journal interval: ${name}`, () => {
      const b = batch();
      let list = entries(b);
      if (name === 'duplicate-batch') list = [...list, ...entries(b, 'duplicate')];
      if (name === 'duplicate-target') list[0] = { ...list[0], data: { ...b.prepareDraft.data, targets: [...b.prepareDraft.data.targets, ...b.prepareDraft.data.targets] } };
      if (name === 'wrong-hash') list[1] = foreign('one-edit-0');
      if (name === 'double-edit') list.splice(2, 0, { ...list[1], id: 'duplicate-edit' });
      if (name === 'wrong-original') list[0] = { ...list[0], data: { ...b.prepareDraft.data, targets: [{ ...b.prepareDraft.data.targets[0], originalHash: hash('different') }] } };
      if (name === 'wrong-before') list[0] = { ...list[0], data: { ...b.prepareDraft.data, targets: [{ ...b.prepareDraft.data.targets[0], beforeHash: hash('different') }] } };
      if (name === 'metadata-edit') list[1] = { ...list[1], replacement: { content: [{ type: 'text', text: marker }], details: { changed: true } } };
      if (name === 'invalid-prepare') list.splice(1, 0, custom('invalid', 'pi-context.prepare.v1', { schemaVersion: 1 }));
      if (name === 'invalid-finalize') list[2] = custom('invalid', 'pi-context.finalize.v1', { batchId: b.batchId, plannedCount: 1, extra: true });
      if (name === 'wrong-finalize') list[2] = { ...list[2], data: batch().finalizeDraft.data };
      if (name === 'wrong-count') list[2] = { ...list[2], data: { batchId: b.batchId, plannedCount: 2 } };
      if (name === 'reversed-finalize') list = [list[2], list[0], list[1]];
      const result = journal.reconcile(branch(...seed(), ...list));
      expect(result.canWrite).toBe(false);
      expect(result.conflicts).toContain('journal_conflict');
      expect(result.owned).toEqual([]);
    });
  }
  test('a malformed second prepare cannot reuse a previously claimed batch identity', () => {
    const b = batch();
    const conflicting = custom('invalid-reuse', 'pi-context.prepare.v1', { ...b.prepareDraft.data, targets: [{ ...b.prepareDraft.data.targets[0], replacementHash: 'invalid' }] });
    const result = journal.reconcile(branch(...seed(), ...entries(b), conflicting));
    expect(result.canWrite).toBe(false);
    expect(result.owned).toEqual([]);
  });
  test('identical duplicate entry IDs never masquerade as fork inheritance', () => {
    const b = batch();
    expect(journal.reconcile(branch(...seed(), ...entries(b), entries(b)[0])).owned).toEqual([]);
  });
  test('a wrong replacement block or non-tool original cannot claim ownership', () => {
    const b = batch();
    const list = entries(b);
    list[1] = { ...list[1], replacement: { content: [{ type: 'text', text: marker }, { type: 'image', data: 'fixture' }] } };
    expect(journal.reconcile(branch(...seed(), ...list)).owned).toEqual([]);
    expect(journal.reconcile(branch({ ...message('a'), message: { role: 'assistant', content: [{ type: 'text', text: original }] } }, message('anchor'), ...entries(b))).owned).toEqual([]);
  });
  test('refuses edit replacements that alter any original message metadata', () => {
    const b = batch();
    for (const metadata of [{ role: 'assistant' }, { toolCallId: 'other-call' }, { toolName: 'other-tool' }, { timestamp: 2 }, { details: { changed: true } }, { structuredContent: { changed: true } }]) {
      const list = entries(b);
      list[1] = { ...list[1], replacement: { content: [{ type: 'text', text: marker }], ...metadata } };
      const result = journal.reconcile(branch(...seed(), ...list));
      expect(result.canWrite).toBe(false);
      expect(result.owned).toEqual([]);
    }
    const mixed = { ...message('a'), message: { role: 'toolResult', content: [{ type: 'text', text: original }, { type: 'image', data: 'fixture' }] } };
    expect(journal.reconcile(branch(mixed, message('anchor'), ...entries(b))).owned).toEqual([]);
  });
  test('restore requires a previously verified owned edit and original replacement', () => {
    const shake = batch();
    const restore = batch([target('a', { beforeText: marker, replacement: original, strategy: 'restore', anchorId: null, anchorHash: null, estimatedSavings: -300 })], 'restore');
    const result = journal.reconcile(branch(...seed(), ...entries(shake), ...entries(restore, 'restore')));
    expect(result.canWrite).toBe(true);
    expect(result.owned).toEqual([]);
    expect([...result.restoredTargetIds]).toEqual(['a']);
    expect(result.batches.map((item) => item.state)).toEqual(['Restored', 'Restored']);
    expect(journal.reconcile(branch(...seed(), foreign('unknown', 'a', marker), ...entries(restore, 'restore'))).canWrite).toBe(false);
  });
  test('restore never overwrites an intervening foreign edit', () => {
    const shake = batch();
    const restore = batch([target('a', { beforeText: 'foreign', replacement: original, strategy: 'restore', anchorId: null, anchorHash: null, estimatedSavings: -300 })], 'restore');
    const result = journal.reconcile(branch(...seed(), ...entries(shake), foreign('foreign'), ...entries(restore, 'restore')));
    expect([...result.restoredTargetIds]).toEqual([]);
    expect(result.canWrite).toBe(false);
  });
  test('fork identities are accepted only with intact active ancestry', () => {
    const b = batch();
    const input = branch(...seed(), ...entries(b));
    expect(journal.reconcile(input).owned.map((item) => item.targetId)).toEqual(['a']);
    expect(journal.reconcile(input.filter((item) => item.id !== 'a')).owned).toEqual([]);
    const badChain = input.map((item, n) => n === input.length - 1 ? { ...item, parentId: 'inactive-parent' } : item);
    expect(journal.reconcile(badChain).canWrite).toBe(false);
    expect(journal.reconcile(branch(...seed().slice(1), ...entries(b))).owned).toEqual([]);
  });
  test('visible markers require intact later original unedited anchors', () => {
    const b = batch();
    const result = journal.reconcile(branch(...seed(), ...entries(b), foreign('anchor-change', 'anchor')));
    expect(result.conflicts).toContain('anchor_conflict');
    expect(result.canWrite).toBe(false);
    const hidden = journal.reconcile(branch(...seed(), ...entries(b), foreign('anchor-change', 'anchor')), { visibleTargetIds: new Set() });
    expect(hidden.protectedAnchorIds.size).toBe(0);
    expect(hidden.conflicts).not.toContain('anchor_conflict');
  });
  test('native summaries classify verified historical references without promising omitted anchors', () => {
    const b = batch();
    const input = branch(...seed(), ...entries(b));
    const summary = { sourceEntry: { id: 'compact', type: 'compaction' }, messages: [{ role: 'compactionSummary', summary: `Retained reference: ${marker}` }] };
    const result = journal.reconcile(input, { projectionEntries: [summary] });
    expect(result.conflicts).toEqual([]);
    expect(result.canWrite).toBe(true);
    expect(result.owned.map((owner) => owner.targetId)).toEqual(['a']);
    expect(result.historicalReferences).toEqual([{ targetId: 'a', anchorId: 'anchor', anchorVisible: false }]);
    expect([...result.protectedAnchorIds]).toEqual([]);
    const intact = journal.reconcile(input, { projectionEntries: [summary, { sourceEntry: { id: 'anchor', type: 'message' }, messages: [message('anchor').message] }] });
    expect(intact.canWrite).toBe(true);
    expect(intact.historicalReferences).toEqual([{ targetId: 'a', anchorId: 'anchor', anchorVisible: true }]);
    expect([...intact.protectedAnchorIds]).toEqual(['anchor']);
    for (const text of ['', original.slice(0, -1), marker]) {
      const incomplete = journal.reconcile(input, { projectionEntries: [summary, { sourceEntry: { id: 'anchor', type: 'message' }, messages: [message('anchor', text).message] }] });
      expect(incomplete.conflicts).toEqual(['anchor_conflict']);
    }
    // A full copy elsewhere is not the original Anchor and cannot protect its ID.
    const elsewhere = journal.reconcile(input, { projectionEntries: [summary, { sourceEntry: { id: 'copy', type: 'message' }, messages: [message('copy').message] }] });
    expect(elsewhere.canWrite).toBe(true);
    expect(elsewhere.historicalReferences).toEqual([{ targetId: 'a', anchorId: 'anchor', anchorVisible: false }]);
    expect([...elsewhere.protectedAnchorIds]).toEqual([]);
    const live = journal.reconcile(input, { projectionEntries: [summary, { sourceEntry: { id: 'a', type: 'message' }, messages: [message('a', marker).message] }] });
    expect(live.conflicts).toEqual(['anchor_conflict']);
    expect(live.historicalReferences).toEqual([]);
  });
  test('projection scans text blocks and summaries, not fake markers or unrelated serialized metadata', () => {
    const b = batch();
    const input = branch(...seed(), ...entries(b));
    const project = (messages: readonly unknown[], type = 'compaction') => [{ sourceEntry: { id: 'compact', type }, messages }];
    expect(journal.reconcile(input, { projectionEntries: project([{ role: 'assistant', content: [{ type: 'text', text: `Quoted ${marker}` }] }]) }).conflicts).toEqual(['anchor_conflict']);
    expect(journal.reconcile(input, { projectionEntries: project([{ role: 'user', content: `Quoted ${marker}` }]) }).conflicts).toEqual(['anchor_conflict']);
    const historical = journal.reconcile(input, { projectionEntries: project([{ role: 'branchSummary', summary: `Quoted ${marker}` }], 'branch_summary') });
    expect(historical.conflicts).toEqual([]);
    expect(historical.historicalReferences).toEqual([{ targetId: 'a', anchorId: 'anchor', anchorVisible: false }]);
    for (const role of ['assistant', 'user']) {
      const ordinary = journal.reconcile(input, { projectionEntries: project([{ role, content: marker }]) });
      expect(ordinary.historicalReferences).toEqual([]);
      const mixed = journal.reconcile(input, { projectionEntries: project([{ role: 'compactionSummary', summary: marker }, { role, content: marker }]) });
      expect(mixed.conflicts).toEqual(['anchor_conflict']);
      expect(mixed.historicalReferences).toEqual([]);
    }
    for (const messages of [
      [{ role: 'compactionSummary', summary: '[pi-context: invented reduction]' }],
      [{ role: 'compactionSummary', summary: marker.slice(0, -1) }],
      [{ role: 'assistant', content: [{ type: 'toolCall', arguments: { marker } }] }],
      [{ role: 'assistant', content: [{ type: 'thinking', thinking: marker }] }],
    ]) {
      const unverified = journal.reconcile(input, { projectionEntries: project(messages) });
      expect(unverified.canWrite).toBe(true);
      expect(unverified.historicalReferences).toEqual([]);
    }
    const fake = journal.reconcile(branch(...seed(), foreign('forged', 'a', marker)), { projectionEntries: project([{ role: 'compactionSummary', summary: marker }]) });
    expect(fake.owned).toEqual([]);
    expect(fake.conflicts).toEqual([]);
    expect(fake.historicalReferences).toEqual([]);
    const superseded = journal.reconcile(branch(...input, foreign('later', 'a', marker)), { projectionEntries: project([{ role: 'compactionSummary', summary: marker }]) });
    expect(superseded.owned).toEqual([]);
    expect(superseded.conflicts).toEqual([]);
    expect(superseded.historicalReferences).toEqual([]);
  });
  test('a summary role on a message or mismatched native source cannot claim historical status', () => {
    const input = branch(...seed(), ...entries(batch()));
    for (const [type, role] of [
      ['message', 'compactionSummary'], ['message', 'branchSummary'],
      ['branch_summary', 'compactionSummary'], ['compaction', 'branchSummary'],
    ]) {
      const forged = journal.reconcile(input, { projectionEntries: [{ sourceEntry: { id: 'forged', type }, messages: [{ role, summary: marker }] }] });
      expect(forged.historicalReferences).toEqual([]);
      expect(forged.conflicts).toEqual(['anchor_conflict']);
    }
  });
  test('model-visible bash command and output copies cannot borrow a native summary exemption', () => {
    const input = branch(...seed(), ...entries(batch()));
    const summary = { sourceEntry: { id: 'compact', type: 'compaction' }, messages: [{ role: 'compactionSummary', summary: marker }] };
    for (const field of ['command', 'output']) {
      const message = { role: 'bashExecution', command: 'echo fixture', output: 'fixture', [field]: marker };
      const shell = { sourceEntry: { id: 'shell', type: 'message' }, messages: [message] };
      const visible = journal.reconcile(input, { projectionEntries: [summary, shell] });
      expect(visible.conflicts).toEqual(['anchor_conflict']);
      expect(visible.historicalReferences).toEqual([]);
      const excluded = journal.reconcile(input, { projectionEntries: [summary, { ...shell, messages: [{ ...message, excludeFromContext: true }] }] });
      expect(excluded.canWrite).toBe(true);
      expect(excluded.historicalReferences).toEqual([{ targetId: 'a', anchorId: 'anchor', anchorVisible: false }]);
      const oversized = journal.reconcile(input, { projectionEntries: [summary, { ...shell, messages: [{ ...message, [field]: 'x'.repeat(8 * 1024 * 1024 + 1) }] }] });
      expect(oversized.canWrite).toBe(false);
      expect(oversized.historicalReferences).toEqual([]);
    }
  });
  test('projection visibility fails closed when entry, text byte, or matching work limits are exceeded', () => {
    const input = branch(...seed(), ...entries(batch()));
    const summary = (text: string) => ({ sourceEntry: { id: 'compact', type: 'compaction' }, messages: [{ role: 'compactionSummary', summary: text }] });
    const oversized = [
      Array.from({ length: 2001 }, (_, index) => ({ sourceEntry: { id: `entry-${index}`, type: 'message' }, messages: [] })),
      [summary('x'.repeat(8 * 1024 * 1024 + 1))],
      [summary('中'.repeat(3 * 1024 * 1024))],
      [{ sourceEntry: { id: 'compact', type: 'compaction' }, messages: Array.from({ length: 2001 }, () => ({ role: 'user', content: '' })) }],
      [{ sourceEntry: { id: 'compact', type: 'compaction' }, messages: [{ role: 'assistant', content: Array.from({ length: 2001 }, () => ({ type: 'text', text: '' })) }] }],
    ];
    for (const projectionEntries of oversized) {
      const result = journal.reconcile(input, { projectionEntries });
      expect(result.canWrite).toBe(false);
      expect(result.conflicts).toContain('anchor_conflict');
      expect(result.owned).toEqual([]);
      expect(result.batches).toEqual([]);
      expect([...result.restoredTargetIds]).toEqual([]);
    }
    // Each input is under the entry/byte caps, but repeatedly searching it is not.
    const targets = ['a', 'b', 'c', 'd', 'e'].map((id) => target(id, { replacement: `${marker} ${id}` }));
    const many = branch(...targets.map((item) => message(item.targetId)), message('anchor'), ...entries(batch(targets)));
    const partialScan = journal.reconcile(many, { projectionEntries: [summary(targets[0].replacement), summary('x'.repeat(4 * 1024 * 1024))] });
    expect(partialScan.canWrite).toBe(false);
    expect(partialScan.historicalReferences).toEqual([]);
    const exhausted = journal.reconcile(many, { projectionEntries: [summary('x'.repeat(4 * 1024 * 1024))] });
    expect(exhausted.canWrite).toBe(false);
    expect(exhausted.conflicts).toContain('anchor_conflict');
    expect(exhausted.owned).toEqual([]);
    expect(exhausted.conflicts).toContain('scan_budget_exceeded');
    // Without an owned anchor dependency, unrelated large context cannot invent one.
    expect(journal.reconcile(branch(...seed()), { projectionEntries: oversized[0] }).canWrite).toBe(true);
  });
  test('legacy replacements use exact journal ownership, never a marker prefix', () => {
    const legacy = '[pi-context: duplicate read reduced; identical text retained in entry anchor; original a]';
    const input = branch(...seed(), ...entries(batch([target('a', { replacement: legacy })])));
    const project = (text: string) => [{ sourceEntry: { id: 'compact', type: 'compaction' }, messages: [{ role: 'compactionSummary', summary: text }] }];
    const exact = journal.reconcile(input, { projectionEntries: project(`Retained ${legacy}`) });
    expect(exact.owned.map((owner) => owner.targetId)).toEqual(['a']);
    expect(exact.canWrite).toBe(true);
    expect(exact.historicalReferences).toEqual([{ targetId: 'a', anchorId: 'anchor', anchorVisible: false }]);
    for (const text of [legacy.slice(0, -1), legacy.replace('original a', 'original forged'), '[pi-context: duplicate read reduced]']) {
      const forged = journal.reconcile(input, { projectionEntries: project(text) });
      expect(forged.historicalReferences).toEqual([]);
      expect([...forged.protectedAnchorIds]).toEqual([]);
    }
  });
  test('an anchor appended after prepare cannot retroactively prove the original boundary', () => {
    const b = batch();
    const result = journal.reconcile(branch(message('a'), ...entries(b), message('anchor')));
    expect(result.canWrite).toBe(false);
    expect(result.conflicts).toContain('anchor_conflict');
  });
  test('independent valid batches retain each verified target exactly once', () => {
    const first = batch();
    const second = batch([target('b')]);
    const result = journal.reconcile(branch(...seed(), ...entries(first), ...entries(second, 'two')));
    expect(result.canWrite).toBe(true);
    expect(result.owned.map((item) => item.targetId)).toEqual(['a', 'b']);
    expect([...result.protectedAnchorIds]).toEqual(['anchor']);
  });
  test('raw newline normalization or composed Unicode never matches a different original', () => {
    const b = batch();
    expect(journal.reconcile(branch(message('a', original.replaceAll('\r\n', '\n')), message('anchor'), ...entries(b))).owned).toEqual([]);
    expect(journal.buildBatch({ kind: 'shake', requestId: null, targets: [target('a', { originalText: '\ud800' })] })).toBeUndefined();
  });
});

describe('strict bounded production prepare', () => {
  test('defaults to 16 targets, caps configuration at 64, and deterministically shrinks metadata', () => {
    const targets = Array.from({ length: 80 }, (_, n) => target(`target-${n}`));
    expect(journal.buildBatch({ kind: 'shake', requestId: null, targets })?.edits.length).toBe(16);
    expect(journal.buildBatch({ kind: 'shake', requestId: null, targets, maxEditsPerBoundary: 64 })?.edits.length).toBe(64);
    expect(journal.buildBatch({ kind: 'shake', requestId: null, targets, maxEditsPerBoundary: 65 })).toBeUndefined();
    const large = targets.map((item) => ({ ...item, targetId: item.targetId + 'x'.repeat(5000) }));
    const bounded = journal.buildBatch({ kind: 'shake', requestId: null, targets: large, maxEditsPerBoundary: 64 })!;
    expect(Buffer.byteLength(JSON.stringify(bounded.prepareDraft.data))).toBeLessThanOrEqual(65536);
    expect(bounded.edits.map((item) => item.targetId)).toEqual(large.slice(0, bounded.edits.length).map((item) => item.targetId));
    expect(journal.buildBatch({ kind: 'shake', requestId: null, targets: [target('x'.repeat(70000))] })).toBeUndefined();
  });
  test('uses one validated UUID for a prebuilt marker and its production journal', () => {
    const batchId = 'f4ebc96f-6397-46db-a89c-c7096aa3075c';
    const replacement = `[pi-context: batch ${batchId}; original a]`;
    const b = journal.buildBatch({ batchId, kind: 'shake', requestId: null, targets: [target('a', { replacement })] });
    expect(b?.batchId).toBe(batchId);
    expect(b?.prepareDraft.data.batchId).toBe(batchId);
    expect(b?.finalizeDraft.data.batchId).toBe(batchId);
    expect(b?.edits[0].replacement.content[0].text).toBe(replacement);
    for (const invalid of ['not-uuid', 'f4ebc96f-6397-16db-a89c-c7096aa3075c']) expect(journal.buildBatch({ batchId: invalid, kind: 'shake', requestId: null, targets: [target()] })).toBeUndefined();
  });
  test('skips an individually oversized target and can still submit later safe targets', () => {
    const b = journal.buildBatch({ kind: 'shake', requestId: null, targets: [target('x'.repeat(70000)), target('a')] });
    expect(b?.edits.map((edit) => edit.targetId)).toEqual(['a']);
  });
  test('R2 has no anchor dependency and restores can be interrupted safely', () => {
    const shake = batch([target('a', { strategy: 'R2', anchorId: null, anchorHash: null })]);
    expect(journal.reconcile(branch(...seed(), ...entries(shake))).protectedAnchorIds.size).toBe(0);
    const restore = batch([target('a', { beforeText: marker, replacement: original, strategy: 'restore', anchorId: null, anchorHash: null, estimatedSavings: -300 })], 'restore');
    const result = journal.reconcile(branch(...seed(), ...entries(shake), ...entries(restore, 'restore').slice(0, 2)));
    expect([...result.restoredTargetIds]).toEqual(['a']);
    expect(result.batches[1].missingFinalize).toBe(true);
  });
  test('strict parser rejects unknown fields, invalid UUID/hash/role/count and inconsistent strategy', () => {
    const b = batch();
    for (const extra of [{ schemaVersion: 2 }, { batchId: 'not-uuid' }, { kind: 'other' }, { requestId: 1 }, { targets: [] }]) expect(journal.parsePrepare({ ...b.prepareDraft.data, ...extra })).toBeUndefined();
    for (const extra of [{ originalHash: 'a' }, { role: 'assistant' }, { path: '/secret' }, { strategy: 'R1', anchorHash: null }, { estimatedSavings: Infinity }]) expect(journal.parsePrepare({ ...b.prepareDraft.data, targets: [{ ...b.prepareDraft.data.targets[0], ...extra }] })).toBeUndefined();
    expect(journal.parseFinalize({ batchId: b.batchId, plannedCount: 0 })).toBeUndefined();
    expect(journal.parseFinalize({ batchId: b.batchId, plannedCount: 65 })).toBeUndefined();
  });
});
