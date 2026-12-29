import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { buildBatch, type BatchTargetInput, type HostEntry, type JournalBatch } from '../../src/integration/journal.ts';
import { recoverOwned } from '../../src/recovery.ts';

const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const original = 'α中文🙂\r\n'.repeat(40);
const marker = '[pi-context: fixture reduction]';

function message(id: string, text = original): HostEntry {
  return {
    id,
    parentId: null,
    type: 'message',
    message: {
      role: 'toolResult',
      toolCallId: `call-${id}`,
      toolName: 'read',
      timestamp: 1,
      details: { unchanged: true },
      content: [{ type: 'text', text }],
    },
  };
}
function target(targetId = 'target', overrides: Partial<BatchTargetInput> = {}): BatchTargetInput {
  return {
    targetId,
    originalText: original,
    beforeText: original,
    replacement: marker,
    strategy: 'R1',
    anchorId: 'anchor',
    anchorHash: hash(original),
    estimatedSavings: 300,
    role: 'toolResult',
    ...overrides,
  };
}
function batch(input: readonly BatchTargetInput[] = [target()], kind: 'shake' | 'restore' = 'shake'): JournalBatch {
  const result = buildBatch({ kind, requestId: 'request-1', targets: input });
  expect(result).toBeDefined();
  return result!;
}
function lineage(entries: readonly HostEntry[]): HostEntry[] {
  return entries.map((entry, index) => ({ ...entry, parentId: index === 0 ? null : entries[index - 1].id }));
}
function persistedBatch(batchValue: JournalBatch, prefix = 'one'): HostEntry[] {
  return [
    { ...batchValue.prepareDraft, id: `${prefix}-prepare`, parentId: null },
    ...batchValue.edits.map((edit, index) => ({ ...edit, id: `${prefix}-edit-${index}`, parentId: null })),
    { ...batchValue.finalizeDraft, id: `${prefix}-finalize`, parentId: null },
  ];
}
function ownedBranch(batchValue = batch()): HostEntry[] {
  return lineage([message('target'), message('anchor'), ...persistedBatch(batchValue)]);
}
function ports(branch: readonly HostEntry[], onAuthorize?: (request: { entryId: string; startByte: number; endByte: number; originalHash: string }) => Promise<boolean> | boolean) {
  let state = { sessionId: 'session', leafId: branch.at(-1)?.id ?? null, branch };
  return {
    getState: () => state,
    setState(next: Partial<typeof state>) { state = { ...state, ...next }; },
    authorize: async (request: { entryId: string; startByte: number; endByte: number; originalHash: string }) => onAuthorize ? await onAuthorize(request) : true,
  };
}

test('recovery uses the configured scan budget before and after authorization', async () => {
  const extras: HostEntry[] = Array.from({ length: 2000 }, (_, index) => ({ id: `extra-${index}`, parentId: null, type: 'custom', customType: 'unrelated', data: {} }));
  const branch = lineage([...ownedBranch(), ...extras]);
  let authorized = false;
  const harness = { ...ports(branch, async () => { authorized = true; return true; }), maxScanEntries: 10000, maxScanBytes: 33554432 };
  const page = await recoverOwned({ entryId: 'target' }, harness);
  expect(page.text).toBe(original);
  expect(authorized).toBe(true);
});

test('oversized branch recovers a uniquely verified target through bounded ownership lookup', async () => {
  const base = ownedBranch();
  const extras: HostEntry[] = Array.from({ length: 2000 }, (_, index) => ({ id: `extra-${index}`, parentId: null, type: 'custom', customType: 'unrelated', data: {} }));
  let authorized = false;
  const harness = ports(lineage([...base, ...extras]), async () => { authorized = true; return true; });
  const page = await recoverOwned({ entryId: 'target' }, harness);
  expect(page.text).toBe(original);
  expect(authorized).toBe(true);
});

function oversized(branch: readonly HostEntry[]): HostEntry[] {
  const extras: HostEntry[] = Array.from({ length: 2000 }, (_, index) => ({ id: `extra-${index}`, parentId: null, type: 'custom', customType: 'unrelated', data: {} }));
  return lineage([...branch, ...extras]);
}

test('oversized targeted recovery enforces the same ownership structure as full reconciliation', async () => {
  const base = ownedBranch();
  const cases: readonly HostEntry[][] = [
    // Broken parent chain.
    oversized(base).map((entry, index) => index === 4 ? { ...entry, parentId: 'off-branch-parent' } : entry),
    // Duplicate entry ID.
    oversized([...base, { id: 'target', parentId: null, type: 'custom', customType: 'unrelated', data: {} }]),
    // Raw tool result appears after prepare.
    oversized([message('anchor'), ...persistedBatch(batch()), message('target')]),
    // Target already edited before prepare (shake disallows prior edits).
    oversized([message('target'), message('anchor'), { id: 'prior-edit', parentId: null, type: 'context_edit', targetId: 'target', replacement: { content: [{ type: 'text', text: 'prior' }] } }, ...persistedBatch(batch())]),
    // Finalize plannedCount mismatch.
    oversized(base.map((entry) => entry.type === 'custom' && entry.customType === 'pi-context.finalize.v1'
      ? { ...entry, data: { ...(entry.data as { batchId: string }), plannedCount: 2 } } : entry)),
    // Duplicate batch ID.
    oversized([...base, { ...base[2], id: 'duplicate-prepare' }]),
    // Extra replacement structure.
    oversized(base.map((entry) => entry.type === 'context_edit'
      ? { ...entry, replacement: { content: [{ type: 'text', text: marker }], extra: true } } : entry)),
  ];
  for (const branch of cases) {
    let authorized = false;
    const harness = ports(branch, async () => { authorized = true; return true; });
    await expect(recoverOwned({ entryId: 'target' }, harness)).rejects.toThrow('recovery_unavailable');
    expect(authorized).toBe(false);
  }
});

test('oversized targeted recovery still succeeds beyond 8 MiB within the bounded scan budget', async () => {
  const payload = 'x'.repeat(1024 * 1024);
  const extras: HostEntry[] = Array.from({ length: 9 }, (_, index) => ({ id: `large-${index}`, parentId: null, type: 'custom', customType: 'unrelated', data: { payload } }));
  const branch = lineage([...ownedBranch(), ...extras]);
  const page = await recoverOwned({ entryId: 'target' }, ports(branch));
  expect(page.text).toBe(original);
});

test('oversized branch rejects targeted recovery when ownership or hashes are ambiguous', async () => {
  const base = ownedBranch();
  const extras: HostEntry[] = Array.from({ length: 2000 }, (_, index) => ({ id: `extra-${index}`, parentId: null, type: 'custom', customType: 'unrelated', data: {} }));
  let authorized = false;
  const duplicatePrepare = { ...base[2], id: 'duplicate-prepare' };
  const duplicate = ports(lineage([...base, duplicatePrepare, ...extras]), async () => { authorized = true; return true; });
  await expect(recoverOwned({ entryId: 'target' }, duplicate)).rejects.toThrow('recovery_unavailable');
  const malformed = ports(lineage([...base, { id: 'malformed-prepare', parentId: null, type: 'custom', customType: 'pi-context.prepare.v1', data: { bad: true } }, ...extras]), async () => { authorized = true; return true; });
  await expect(recoverOwned({ entryId: 'target' }, malformed)).rejects.toThrow('recovery_unavailable');
  const tampered = base.map((entry, index) => index === 3 ? { ...entry, replacement: { content: [{ type: 'text', text: 'wrong' }] } } : entry);
  const tamperedHarness = ports(lineage([...tampered, ...extras]), async () => { authorized = true; return true; });
  await expect(recoverOwned({ entryId: 'target' }, tamperedHarness)).rejects.toThrow('recovery_unavailable');
  expect(authorized).toBe(false);
});

test('recovers exact UTF-8 pages only after independent per-page authorization', async () => {
  const branch = ownedBranch();
  const requests: Array<{ entryId: string; startByte: number; endByte: number; originalHash: string }> = [];
  const harness = ports(branch, async (request) => { requests.push(request); return true; });
  const pages: string[] = [];
  let cursor = 0;
  for (;;) {
    const page = await recoverOwned({ entryId: 'target', cursor, maxBytes: 17 }, harness);
    expect(page.originalHash).toBe(hash(original));
    expect(page.totalBytes).toBe(Buffer.byteLength(original, 'utf8'));
    expect(page.endByte - page.startByte).toBe(Buffer.byteLength(page.text, 'utf8'));
    expect(requests.at(-1)).toEqual({ entryId: 'target', startByte: page.startByte, endByte: page.endByte, originalHash: page.originalHash });
    pages.push(page.text);
    if (page.nextCursor === null) {
      expect(page.endByte).toBe(page.totalBytes);
      break;
    }
    cursor = page.nextCursor;
  }
  expect(pages.join('')).toBe(original);
  expect(requests.length).toBeGreaterThan(1);
  expect(requests.every((request) => request.entryId === 'target' && request.originalHash === hash(original))).toBe(true);
  expect(requests.every((request) => request.endByte > request.startByte)).toBe(true);
});

test('rejects non-boundary cursors and invalid byte limits before authorization', async () => {
  let authorized = false;
  const harness = ports(ownedBranch(), async () => { authorized = true; return true; });
  await expect(recoverOwned({ entryId: 'target', cursor: 1, maxBytes: 16 }, harness)).rejects.toThrow();
  await expect(recoverOwned({ entryId: 'target', cursor: 0, maxBytes: 3 }, harness)).rejects.toThrow();
  await expect(recoverOwned({ entryId: 'target', cursor: Buffer.byteLength(original) + 1 }, harness)).rejects.toThrow();
  await expect(recoverOwned({ entryId: '', cursor: 0, maxBytes: 16 }, harness)).rejects.toThrow('recovery_unavailable');
  expect(authorized).toBe(false);
});

test('accepts a recognized partial edit without finalize', async () => {
  const value = batch([target('target'), target('other')]);
  const entries = persistedBatch(value).slice(0, 2);
  const harness = ports(lineage([message('target'), message('other'), message('anchor'), ...entries]));
  const page = await recoverOwned({ entryId: 'target', maxBytes: 16 }, harness);
  expect(page).toEqual({ entryId: 'target', text: 'α中文🙂\r\nα', startByte: 0, endByte: 16, nextCursor: 16, totalBytes: Buffer.byteLength(original), originalHash: hash(original) });
  await expect(recoverOwned({ entryId: 'other' }, harness)).rejects.toThrow('recovery_unavailable');
});

test('rejects forged markers, unknown or unpruned entries, and bad original hashes', async () => {
  const forged: HostEntry = { id: 'forged', parentId: null, type: 'context_edit', targetId: 'target', replacement: { content: [{ type: 'text', text: marker }] } };
  const scenarios: readonly [string, readonly HostEntry[]][] = [
    ['forged', lineage([message('target'), message('anchor'), forged])],
    ['unknown', ownedBranch()],
    ['unpruned', lineage([message('target'), message('anchor')])],
    ['nonbranch', lineage([message('anchor'), ...persistedBatch(batch())])],
    ['bad hash', ownedBranch(batch([target('target', { originalText: 'different', beforeText: 'different', anchorHash: hash('different') })]))],
    ['prepare only', lineage([message('target'), message('anchor'), persistedBatch(batch())[0]])],
    ['bad replacement', ownedBranch().map((entry) => entry.type === 'context_edit' ? { ...entry, replacement: { content: [{ type: 'text', text: 'not the planned edit' }] } } : entry)],
    ['broken ancestry', ownedBranch().map((entry) => entry.id === 'one-edit-0' ? { ...entry, parentId: 'off-branch-parent' } : entry)],
  ];
  for (const [entryId, branch] of scenarios) {
    let authorized = false;
    const harness = ports(branch, async () => { authorized = true; return true; });
    await expect(recoverOwned({ entryId: entryId === 'unknown' ? 'missing' : 'target' }, harness)).rejects.toThrow('recovery_unavailable');
    expect(authorized).toBe(false);
  }
});

test('refuses journal conflicts without treating read-only recovery as ownership', async () => {
  const value = batch();
  for (const branch of [
    lineage([...ownedBranch(value), ...persistedBatch(value, 'duplicate')]),
    lineage([...ownedBranch(value), { id: 'unrelated-conflict', parentId: null, type: 'custom', customType: 'pi-context.prepare.v1', data: { schemaVersion: 1 } }]),
  ]) {
    let authorized = false;
    const harness = ports(branch, async () => { authorized = true; return true; });
    await expect(recoverOwned({ entryId: 'target' }, harness)).rejects.toThrow('recovery_unavailable');
    expect(authorized).toBe(false);
  }
});

test('allows only recognized superseded and restored history', async () => {
  const shake = batch();
  const superseded = lineage([...ownedBranch(shake), { id: 'later', parentId: null, type: 'context_edit', targetId: 'target', replacement: { content: [{ type: 'text', text: marker }] } }]);
  const supersededHarness = ports(superseded);
  await expect(recoverOwned({ entryId: 'target', maxBytes: 16 }, supersededHarness)).resolves.toMatchObject({ entryId: 'target' });

  const restore = batch([target('target', { beforeText: marker, replacement: original, strategy: 'restore', anchorId: null, anchorHash: null, estimatedSavings: -300 })], 'restore');
  const restored = lineage([...ownedBranch(shake), ...persistedBatch(restore, 'restore')]);
  await expect(recoverOwned({ entryId: 'target', maxBytes: 16 }, ports(restored))).resolves.toMatchObject({ entryId: 'target' });
});

test('denial and cancellation never return original text or path details', async () => {
  const branch = ownedBranch();
  const denied = ports(branch, async () => false);
  await expect(recoverOwned({ entryId: 'target', maxBytes: 16 }, denied)).rejects.toThrow('authorization_denied');
  const cancelled = ports(branch, async () => { throw new Error('authorization_cancelled'); });
  await expect(recoverOwned({ entryId: 'target', maxBytes: 16 }, cancelled)).rejects.toThrow('authorization_cancelled');
});

test('scope changes during authorization release no page content', async () => {
  const branch = ownedBranch();
  const harness = ports(branch, async () => {
    harness.setState({ sessionId: 'changed' });
    return true;
  });
  await expect(recoverOwned({ entryId: 'target', maxBytes: 16 }, harness)).rejects.toThrow('authorization_scope_changed');
});

test('rejects malformed request fields without interpreting paths or other sessions', async () => {
  let authorized = false;
  const harness = ports(ownedBranch(), async () => { authorized = true; return true; });
  const invalid: readonly unknown[] = [
    null, [], {}, { entryId: 42 }, { entryId: 'target', path: '/private/evidence' },
    { entryId: 'target', sessionId: 'other' }, { entryId: 'target', cursor: null },
    { entryId: 'target', cursor: '0' }, { entryId: 'target', cursor: -1 },
    { entryId: 'target', cursor: 0.5 }, { entryId: 'target', cursor: Number.MAX_SAFE_INTEGER + 1 },
    { entryId: 'target', maxBytes: null }, { entryId: 'target', maxBytes: '16' },
    { entryId: 'target', maxBytes: 16.5 }, { entryId: 'target', maxBytes: 16385 },
    { entryId: 'target', maxBytes: Number.NaN }, { entryId: 'target', maxBytes: Number.POSITIVE_INFINITY },
  ];
  for (const input of invalid) {
    await expect(recoverOwned(input as { entryId: string; cursor?: number; maxBytes?: number }, harness)).rejects.toEqual(new Error('invalid_recovery_request'));
  }
  expect(authorized).toBe(false);
});

test('only literal authorization success releases text, never truthy unknown decisions', async () => {
  for (const decision of [undefined, null, 'Allow once', 1, {}]) {
    const harness = ports(ownedBranch(), async () => decision as boolean);
    await expect(recoverOwned({ entryId: 'target' }, harness)).rejects.toEqual(new Error('authorization_denied'));
  }
});

test('authorization callback failures never expose source text or absolute paths', async () => {
  const secret = `${original} /private/evidence/source.txt`;
  const harness = ports(ownedBranch(), async () => { throw new Error(secret); });
  await expect(recoverOwned({ entryId: 'target' }, harness)).rejects.toEqual(new Error('authorization_unavailable'));
});

test('request mutation during authorization cannot relabel an approved page', async () => {
  const request = { entryId: 'target', maxBytes: 16 };
  const harness = ports(ownedBranch(), async () => { request.entryId = 'anchor'; return true; });
  const page = await recoverOwned(request, harness);
  expect(page.entryId).toBe('target');
  expect(page.originalHash).toBe(hash(original));
});

test('rechecks primitive scope values even when the caller mutates one state object', async () => {
  const branch = ownedBranch();
  const state = { sessionId: 'session', leafId: branch.at(-1)!.id, branch };
  await expect(recoverOwned({ entryId: 'target' }, {
    getState: () => state,
    authorize: async () => { state.leafId = 'different-leaf'; return true; },
  })).rejects.toEqual(new Error('authorization_scope_changed'));
});

test('post-authorization ancestry or content removal cannot release stale text', async () => {
  for (const change of ['leaf', 'branch', 'hash', 'journal'] as const) {
    const branch = ownedBranch();
    const harness = ports(branch, async () => {
      if (change === 'leaf') harness.setState({ leafId: 'another-leaf' });
      if (change === 'branch') harness.setState({ branch: [] });
      if (change === 'hash') harness.setState({ branch: branch.map((entry) => entry.id === 'target' ? { ...entry, message: message('target', 'different').message } : entry) });
      if (change === 'journal') harness.setState({ branch: branch.filter((entry) => entry.type !== 'context_edit') });
      return true;
    });
    await expect(recoverOwned({ entryId: 'target' }, harness)).rejects.toEqual(new Error('authorization_scope_changed'));
  }
});

test('prior successful recovery never authorizes a subsequent page or cloned session', async () => {
  let allow = true;
  let requested = 0;
  const harness = ports(ownedBranch(), async () => { requested++; return allow; });
  const first = await recoverOwned({ entryId: 'target', maxBytes: 16 }, harness);
  allow = false;
  await expect(recoverOwned({ entryId: 'target', cursor: first.nextCursor!, maxBytes: 16 }, harness)).rejects.toEqual(new Error('authorization_denied'));
  harness.setState({ sessionId: 'clone' });
  await expect(recoverOwned({ entryId: 'target', maxBytes: 16 }, harness)).rejects.toEqual(new Error('authorization_denied'));
  expect(requested).toBe(3);
});

test('even a coherent replacement history cannot change the approved original hash', async () => {
  const changedText = 'different original';
  const changedBatch = batch([target('target', { originalText: changedText, beforeText: changedText, anchorHash: hash(changedText) })]);
  const changedBranch = lineage([message('target', changedText), message('anchor', changedText), ...persistedBatch(changedBatch)]);
  const harness = ports(ownedBranch(), async () => { harness.setState({ branch: changedBranch }); return true; });
  await expect(recoverOwned({ entryId: 'target' }, harness)).rejects.toEqual(new Error('authorization_scope_changed'));
});

test('pending authorization cannot release a page before its explicit decision', async () => {
  const decision = Promise.withResolvers<boolean>();
  let finished = false;
  const harness = ports(ownedBranch(), () => decision.promise);
  const result = recoverOwned({ entryId: 'target', maxBytes: 16 }, harness).finally(() => { finished = true; });
  await Promise.resolve();
  expect(finished).toBe(false);
  harness.setState({ sessionId: 'switched-while-waiting' });
  decision.resolve(true);
  await expect(result).rejects.toEqual(new Error('authorization_scope_changed'));
});
