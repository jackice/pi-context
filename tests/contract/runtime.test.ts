import { expect, test } from 'bun:test';
import { createRuntime } from '../../src/integration/runtime.ts';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager, type ExtensionAPI, type ExtensionContext, type TurnEndEvent } from '@earendil-works/pi-coding-agent';
import { DEFAULT_CONFIG } from '../../src/config.ts';
import { buildBatch } from '../../src/integration/journal.ts';
import { recoverOwned } from '../../src/recovery.ts';

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (content: TurnEndEvent['message']['content'] = []): TurnEndEvent['message'] => ({ role: 'assistant', content, api: 'openai-responses', provider: 'fixture', model: 'fixture', usage, stopReason: content.length ? 'toolUse' : 'stop', timestamp: 1 });

test('historical native summary permits new Shake without changing the summary or recovery authorization', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pi-context-runtime-')));
  writeFileSync(join(cwd, 'source.ts'), 'current disk is not historical evidence');
  try {
    const manager = SessionManager.inMemory(cwd);
    const tools: Pick<ExtensionAPI, 'getAllTools'> = { getAllTools: () => [{ name: 'read', description: 'fixture', parameters: { type: 'object', properties: {} }, exposure: 'direct', sourceInfo: { path: 'builtin:read', source: 'builtin', scope: 'temporary', origin: 'top-level' } }] };
    const runtime = createRuntime(tools, { ...DEFAULT_CONFIG, protectRecentTokens: 0, protectRecentExecutionTurns: 0, minRegionTokens: 1 });
    const ctx = { cwd, sessionManager: manager, hasPendingMessages: () => false } as unknown as ExtensionContext;
    const original = 'historical 中文 evidence\n'.repeat(100);
    const target = manager.appendMessage({ role: 'toolResult', toolCallId: 'old-target', toolName: 'read', content: [{ type: 'text', text: original }], timestamp: 1 });
    const anchor = manager.appendMessage({ role: 'toolResult', toolCallId: 'old-anchor', toolName: 'read', content: [{ type: 'text', text: original }], timestamp: 1 });
    const marker = `[pi-context: duplicate read reduced; identical text retained in entry ${anchor}; original ${target}]`;
    const batch = buildBatch({ kind: 'shake', requestId: null, targets: [{ targetId: target, originalText: original, beforeText: original, replacement: marker, strategy: 'R1', anchorId: anchor, anchorHash: createHash('sha256').update(original).digest('hex'), estimatedSavings: 300, role: 'toolResult' }] })!;
    manager.appendCustomEntry(batch.prepareDraft.customType, batch.prepareDraft.data);
    manager.appendContextEdit(target, batch.edits[0].replacement);
    manager.appendCustomEntry(batch.finalizeDraft.customType, batch.finalizeDraft.data);
    const summary = `Native summary retained reference: ${marker}`;
    const compact = manager.appendCompaction(summary, undefined, 10000);
    let event!: TurnEndEvent;
    function turn(index: number, read = true): void {
      const input = { path: 'source.ts' };
      const toolCallId = `read-${index}`;
      const text = original;
      const message = assistant(read ? [{ type: 'toolCall', id: toolCallId, name: 'read', arguments: input }] : []);
      const messageEntryId = manager.appendMessage(message);
      const toolResults: TurnEndEvent['toolResults'] = [];
      const toolResultEntryIds: string[] = [];
      if (read) {
        runtime.observeCall({ type: 'tool_call', toolName: 'read', toolCallId, input }, ctx);
        const result = { type: 'tool_result' as const, toolName: 'read', toolCallId, input, content: [{ type: 'text' as const, text }], isError: false };
        runtime.observeResult(result, ctx);
        toolResults.push({ role: 'toolResult', toolName: 'read', toolCallId, content: result.content, isError: false, timestamp: 1 });
        toolResultEntryIds.push(manager.appendMessage(toolResults[0]));
      }
      const projection = manager.buildSessionProjection();
      event = { type: 'turn_end', turnIndex: index, message, toolResults, messageEntryId, toolResultEntryIds, outcome: 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
      runtime.tracker.snapshot(event, ctx);
    }
    turn(1); turn(2); turn(3, false);
    // New, independently eligible duplicate reads prove this is a write gate, not no_candidates.
    const withoutSummary = { ...event, context: { ...event.context, contextEntries: event.context.contextEntries.filter((entry) => entry.sourceEntry.id !== compact) } };
    expect(runtime.preview(withoutSummary, ctx).reason).toBe('planned');
    expect(runtime.preview(event, ctx).reason).toBe('planned');
    const historical = runtime.reconcile(ctx);
    expect(historical.conflicts).toEqual([]);
    expect(historical.historicalReferences).toEqual([{ targetId: target, anchorId: anchor, anchorVisible: false }]);
    runtime.controller.requestManual(`${manager.getSessionId()}:${cwd}`);
    const submitted = runtime.onTurnEnd(event, ctx);
    expect(submitted?.entries.some((entry) => entry.type === 'context_edit')).toBe(true);
    expect(submitted?.entries.some((entry) => entry.type === 'context_edit' && entry.targetId === target)).toBe(false);
    expect(manager.getEntry(compact)).toMatchObject({ summary });
    let approvals = 0;
    const ports = { getState: () => ({ sessionId: manager.getSessionId(), leafId: manager.getLeafId(), branch: manager.getBranch() }), authorize: async () => { approvals++; return true; } };
    const recovered = await recoverOwned({ entryId: target, maxBytes: 10 }, ports, 16384);
    expect(approvals).toBe(1);
    expect(recovered).toMatchObject({ entryId: target, text: original.slice(0, 10), startByte: 0, endByte: 10 });
    runtime.scheduleRestore([target], `${manager.getSessionId()}:${cwd}`);
    expect(runtime.onTurnEnd(event, ctx)).toBeUndefined();
    manager.appendMessage({ role: 'bashExecution', command: marker, output: 'fixture', exitCode: 0, cancelled: false, truncated: false, timestamp: 1 });
    expect(runtime.reconcile(ctx).conflicts).toEqual(['anchor_conflict']);
    expect(runtime.reconcile(ctx).historicalReferences).toEqual([]);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('summary-carried dependency prevents reducing its retained anchor into a new read chain', () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pi-context-anchor-')));
  writeFileSync(join(cwd, 'source.ts'), 'current disk is not historical evidence');
  try {
    const manager = SessionManager.inMemory(cwd);
    const tools: Pick<ExtensionAPI, 'getAllTools'> = { getAllTools: () => [{ name: 'read', description: 'fixture', parameters: { type: 'object', properties: {} }, exposure: 'direct', sourceInfo: { path: 'builtin:read', source: 'builtin', scope: 'temporary', origin: 'top-level' } }] };
    const runtime = createRuntime(tools, { ...DEFAULT_CONFIG, protectRecentTokens: 0, protectRecentExecutionTurns: 0, minRegionTokens: 1 });
    const ctx = { cwd, sessionManager: manager, hasPendingMessages: () => false } as unknown as ExtensionContext;
    const original = 'retained historical evidence\n'.repeat(100);
    let event!: TurnEndEvent;
    function turn(index: number, read = true): void {
      const text = index >= 7 ? 'independent new evidence\n'.repeat(100) : original;
      const toolCallId = `chain-${index}`;
      const input = { path: 'source.ts' };
      const message = assistant(read ? [{ type: 'toolCall', id: toolCallId, name: 'read', arguments: input }] : []);
      const messageEntryId = manager.appendMessage(message);
      const toolResults: TurnEndEvent['toolResults'] = [];
      if (read) {
        runtime.observeCall({ type: 'tool_call', toolName: 'read', toolCallId, input }, ctx);
        const result = { type: 'tool_result' as const, toolName: 'read', toolCallId, input, content: [{ type: 'text' as const, text }], isError: false };
        runtime.observeResult(result, ctx);
        toolResults.push({ role: 'toolResult', toolName: 'read', toolCallId, content: result.content, isError: false, timestamp: 1 });
      }
      const toolResultEntryIds = toolResults.map((result) => manager.appendMessage(result));
      const projection = manager.buildSessionProjection();
      event = { type: 'turn_end', turnIndex: index, message, toolResults, messageEntryId, toolResultEntryIds, outcome: 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
      runtime.tracker.snapshot(event, ctx);
    }
    turn(1);
    const target = event.toolResultEntryIds[0];
    turn(2);
    const omittedTarget = event.toolResultEntryIds[0];
    turn(3);
    const anchor = event.toolResultEntryIds[0], firstKeptEntry = event.messageEntryId;
    turn(4, false);
    runtime.controller.requestManual(`${manager.getSessionId()}:${cwd}`);
    const drafts = runtime.onTurnEnd(event, ctx)!.entries;
    const edits = drafts.filter((entry) => entry.type === 'context_edit');
    expect(edits.map(entry => entry.targetId)).toEqual([target, omittedTarget]);
    const edit = edits[0];
    for (const draft of drafts) {
      if (draft.type === 'custom') manager.appendCustomEntry(draft.customType, draft.data);
      else if (draft.type === 'context_edit') manager.appendContextEdit(draft.targetId, draft.replacement);
    }
    const marker = (edit!.replacement!.content as { type: 'text'; text: string }[])[0].text;
    const compact = manager.appendCompaction(`Retained reference: ${marker}`, firstKeptEntry, 10000);
    turn(5); turn(6, false);
    const journal = runtime.reconcile(ctx);
    expect(journal.canWrite).toBe(true);
    expect([...journal.protectedAnchorIds]).toEqual([anchor]);
    expect(journal.historicalReferences).toEqual([{ targetId: target, anchorId: anchor, anchorVisible: true }]);
    expect(event.context.contextEntries.some((entry) => entry.sourceEntry.id === target)).toBe(false);
    expect(event.context.contextEntries.some((entry) => entry.sourceEntry.id === omittedTarget)).toBe(false);
    expect(runtime.preview(event, ctx).edits).toEqual([]);
    runtime.controller.requestManual(`${manager.getSessionId()}:${cwd}`);
    expect(runtime.onTurnEnd(event, ctx)).toBeUndefined();
    const withoutReference = { ...event, context: { ...event.context, contextEntries: event.context.contextEntries.filter((entry) => entry.sourceEntry.id !== compact) } };
    expect(runtime.preview(withoutReference, ctx).edits.map((entry) => entry.targetId)).toEqual([anchor]);
    // Resume loses live read observations, not journal-verified fixed protection.
    runtime.tracker.reset();
    turn(7);
    const independent = event.toolResultEntryIds[0];
    turn(8); turn(9, false);
    expect(runtime.preview(event, ctx).edits.map((entry) => entry.targetId)).toEqual([independent]);
    runtime.controller.requestManual(`${manager.getSessionId()}:${cwd}`);
    const independentDrafts = runtime.onTurnEnd(event, ctx)?.entries.filter((entry) => entry.type === 'context_edit');
    expect(independentDrafts?.map((entry) => entry.targetId)).toEqual([independent]);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('fresh runtime preserves live journal Anchor without read proof while planning a new independent pair', () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pi-context-reload-')));
  writeFileSync(join(cwd, 'source.ts'), 'disk content is not historical evidence');
  try {
    const manager = SessionManager.inMemory(cwd);
    const tools: Pick<ExtensionAPI, 'getAllTools'> = { getAllTools: () => [{ name: 'read', description: 'fixture', parameters: { type: 'object', properties: {} }, exposure: 'direct', sourceInfo: { path: 'builtin:read', source: 'builtin', scope: 'temporary', origin: 'top-level' } }] };
    const config = { ...DEFAULT_CONFIG, protectRecentTokens: 0, protectRecentExecutionTurns: 0, minRegionTokens: 1 };
    let runtime = createRuntime(tools, config);
    const ctx = { cwd, sessionManager: manager, hasPendingMessages: () => false } as unknown as ExtensionContext;
    let event!: TurnEndEvent;
    function turn(index: number, read = true): void {
      const input = { path: 'source.ts' }, toolCallId = `reload-${index}`;
      const message = assistant(read ? [{ type: 'toolCall', id: toolCallId, name: 'read', arguments: input }] : []);
      const messageEntryId = manager.appendMessage(message);
      const toolResults: TurnEndEvent['toolResults'] = [];
      if (read) {
        runtime.observeCall({ type: 'tool_call', toolName: 'read', toolCallId, input }, ctx);
        const content = [{ type: 'text' as const, text: `${index < 4 ? 'old live' : 'new independent'} evidence\n`.repeat(100) }];
        runtime.observeResult({ type: 'tool_result', toolName: 'read', toolCallId, input, content, isError: false }, ctx);
        toolResults.push({ role: 'toolResult', toolName: 'read', toolCallId, content, isError: false, timestamp: 1 });
      }
      const toolResultEntryIds = toolResults.map(result => manager.appendMessage(result));
      const projection = manager.buildSessionProjection();
      event = { type: 'turn_end', turnIndex: index, message, messageEntryId, toolResults, toolResultEntryIds, outcome: 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
      runtime.tracker.snapshot(event, ctx);
    }
    turn(1); const oldTarget = event.toolResultEntryIds[0];
    turn(2); const oldAnchor = event.toolResultEntryIds[0];
    turn(3, false);
    runtime.controller.requestManual(`${manager.getSessionId()}:${cwd}`);
    for (const draft of runtime.onTurnEnd(event, ctx)!.entries) {
      if (draft.type === 'custom') manager.appendCustomEntry(draft.customType, draft.data);
      else if (draft.type === 'context_edit') manager.appendContextEdit(draft.targetId, draft.replacement);
    }
    // A genuinely new runtime has no read observations for either historical entry.
    runtime = createRuntime(tools, config);
    turn(4); const newTarget = event.toolResultEntryIds[0];
    turn(5); turn(6, false);
    const journal = runtime.reconcile(ctx);
    expect(journal.canWrite).toBe(true);
    expect(journal.owned.map(owner => owner.targetId)).toEqual([oldTarget]);
    expect(journal.protectedAnchorIds.has(oldAnchor)).toBe(true);
    const snapshot = runtime.tracker.snapshot(event, ctx, { anchors: [], protectedAnchorIds: journal.protectedAnchorIds });
    expect(snapshot.regions.find(region => region.id === oldAnchor)?.proof).toBeUndefined();
    const preview = runtime.preview(event, ctx);
    expect(preview.reason).toBe('planned');
    expect(preview.edits.map(edit => edit.targetId)).toEqual([newTarget]);
    runtime.controller.requestManual(`${manager.getSessionId()}:${cwd}`);
    expect(runtime.onTurnEnd(event, ctx)?.entries.filter(entry => entry.type === 'context_edit').map(entry => entry.targetId)).toEqual([newTarget]);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('public appendMessage cannot forge native summary reference provenance', () => {
  for (const role of ['compactionSummary', 'branchSummary'] as const) {
    const manager = SessionManager.inMemory('/fixture');
    const text = 'historical evidence\n'.repeat(100);
    const target = manager.appendMessage({ role: 'toolResult', toolCallId: 'target', toolName: 'read', content: [{ type: 'text', text }], timestamp: 1 });
    const anchor = manager.appendMessage({ role: 'toolResult', toolCallId: 'anchor', toolName: 'read', content: [{ type: 'text', text }], timestamp: 1 });
    const marker = `[pi-context: verified replacement ${target}]`;
    const batch = buildBatch({ kind: 'shake', requestId: null, targets: [{ targetId: target, originalText: text, beforeText: text, replacement: marker, strategy: 'R1', anchorId: anchor, anchorHash: createHash('sha256').update(text).digest('hex'), estimatedSavings: 300, role: 'toolResult' }] })!;
    manager.appendCustomEntry(batch.prepareDraft.customType, batch.prepareDraft.data);
    manager.appendContextEdit(target, batch.edits[0].replacement);
    manager.appendCustomEntry(batch.finalizeDraft.customType, batch.finalizeDraft.data);
    manager.appendCompaction('No retained marker', undefined, 10000);
    manager.appendMessage(role === 'compactionSummary'
      ? { role, summary: marker, tokensBefore: 10000, timestamp: 1 }
      : { role, summary: marker, fromId: null, timestamp: 1 });
    const runtime = createRuntime({ getAllTools: () => [], getActiveTools: () => [] });
    const ctx = { cwd: '/fixture', sessionManager: manager } as unknown as ExtensionContext;
    const result = runtime.reconcile(ctx);
    expect(result.owned.map(owner => owner.targetId)).toEqual([target]);
    expect(result.historicalReferences).toEqual([]);
    expect(result.conflicts).toEqual(['anchor_conflict']);
  }
});

test('runtime starts observe with explicit manual scheduling only', () => {
  const runtime = createRuntime({ getAllTools: () => [], getActiveTools: () => [] });
  expect(runtime.controller.status().manual).toBe('none');
  expect(runtime.controller.requestManual('session:/fixture')).toBe(true);
  runtime.setMode('off');
  expect(runtime.controller.status().manual).toBe('pending');
  runtime.controller.cancelManual();
  expect(runtime.controller.status().manual).toBe('cancelled');
  runtime.controller.requestManual('session:/fixture');
  runtime.scheduleRestore(['target'], 'session:/fixture');
  runtime.reset();
  expect(runtime.controller.status().manual).toBe('none');
  expect(runtime.restorePending()).toEqual([]);
});

test('planner safety rejection remains pending and exposes its reason instead of no-op', () => {
  const manager = SessionManager.inMemory('/fixture');
  const runtime = createRuntime({ getAllTools: () => [], getActiveTools: () => [] });
  const message = assistant();
  const messageEntryId = manager.appendMessage(message);
  const projection = manager.buildSessionProjection();
  const event: TurnEndEvent = { type: 'turn_end', turnIndex: 1, message, messageEntryId, toolResults: [], toolResultEntryIds: [], outcome: 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
  const ctx = { cwd: '/fixture', sessionManager: manager, hasPendingMessages: () => false } as unknown as ExtensionContext;
  // An event/raw-entry mismatch must remain a safety failure, not no candidates.
  const inconsistent = { ...event, message: { ...message, timestamp: 2 } };
  runtime.controller.requestManual(`${manager.getSessionId()}:/fixture`);
  expect(runtime.preview(inconsistent, ctx).reason).toBe('invalid_snapshot');
  expect(runtime.onTurnEnd(inconsistent, ctx)).toBeUndefined();
  expect(runtime.controller.status().manual).toBe('pending');
  expect(runtime.manualReason()).toBe('invalid_snapshot');
});

test('restore does not submit drafts when the current snapshot is invalid', () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pi-context-restore-gate-')));
  writeFileSync(join(cwd, 'source.ts'), 'current disk is not historical evidence');
  try {
    const manager = SessionManager.inMemory(cwd);
    const tools: Pick<ExtensionAPI, 'getAllTools'> = { getAllTools: () => [{ name: 'read', description: 'fixture', parameters: { type: 'object', properties: {} }, exposure: 'direct', sourceInfo: { path: 'builtin:read', source: 'builtin', scope: 'temporary', origin: 'top-level' } }] };
    const runtime = createRuntime(tools, { ...DEFAULT_CONFIG, protectRecentTokens: 0, protectRecentExecutionTurns: 0, minRegionTokens: 1 });
    const ctx = { cwd, sessionManager: manager, hasPendingMessages: () => false } as unknown as ExtensionContext;
    const original = 'restore gate fixture\n'.repeat(100);
    let event!: TurnEndEvent;
    let readEvent!: TurnEndEvent;
    function turn(index: number, read = true): void {
      const toolCallId = `restore-${index}`;
      const input = { path: 'source.ts' };
      const message = assistant(read ? [{ type: 'toolCall', id: toolCallId, name: 'read', arguments: input }] : []);
      const messageEntryId = manager.appendMessage(message);
      const toolResults: TurnEndEvent['toolResults'] = [];
      if (read) {
        runtime.observeCall({ type: 'tool_call', toolName: 'read', toolCallId, input }, ctx);
        const result = { type: 'tool_result' as const, toolName: 'read', toolCallId, input, content: [{ type: 'text' as const, text: original }], isError: false };
        runtime.observeResult(result, ctx);
        toolResults.push({ role: 'toolResult', toolName: 'read', toolCallId, content: result.content, isError: false, timestamp: 1 });
      }
      const toolResultEntryIds = toolResults.map(result => manager.appendMessage(result));
      const projection = manager.buildSessionProjection();
      event = { type: 'turn_end', turnIndex: index, message, messageEntryId, toolResults, toolResultEntryIds, outcome: 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
      runtime.tracker.snapshot(event, ctx);
    }
    turn(1);
    const target = event.toolResultEntryIds[0];
    turn(2);
    readEvent = event;
    turn(3, false);
    runtime.controller.requestManual(`${manager.getSessionId()}:${cwd}`);
    const drafts = runtime.onTurnEnd(event, ctx)!.entries;
    for (const draft of drafts) {
      if (draft.type === 'custom') manager.appendCustomEntry(draft.customType, draft.data);
      else if (draft.type === 'context_edit') manager.appendContextEdit(draft.targetId, draft.replacement);
    }
    const projection = manager.buildSessionProjection();
    event = { ...event, context: { ...event.context, contextEntries: projection.entries, contextMessages: projection.messages } };
    runtime.scheduleRestore([target], `${manager.getSessionId()}:${cwd}`);
    const invalidMessage = { ...event, message: { ...event.message, timestamp: 9 } };
    expect(runtime.onTurnEnd(invalidMessage, ctx)).toBeUndefined();
    expect(runtime.restoreStatus().state).toBe('pending');
    expect(runtime.restorePending()).toEqual([target]);
    const invalidResult = { ...event, toolResults: readEvent.toolResults.map(result => ({ ...result, timestamp: 9 })), toolResultEntryIds: [...readEvent.toolResultEntryIds] };
    expect(runtime.onTurnEnd(invalidResult, ctx)).toBeUndefined();
    expect(runtime.restoreStatus().state).toBe('pending');
    expect(runtime.onTurnEnd(event, ctx)?.entries.some(entry => entry.type === 'context_edit' && entry.targetId === target)).toBe(true);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('runtime passes configured scan limits to all reconciliation paths', () => {
  const manager = SessionManager.inMemory('/fixture');
  manager.appendCustomEntry('fixture', {});
  const runtime = createRuntime({ getAllTools: () => [], getActiveTools: () => [] }, { ...DEFAULT_CONFIG, maxScanEntries: 1 });
  const message = assistant();
  const messageEntryId = manager.appendMessage(message);
  const projection = manager.buildSessionProjection();
  const event: TurnEndEvent = { type: 'turn_end', turnIndex: 1, message, messageEntryId, toolResults: [], toolResultEntryIds: [], outcome: 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
  const ctx = { cwd: '/fixture', sessionManager: manager, hasPendingMessages: () => false } as unknown as ExtensionContext;
  expect(runtime.reconcile(ctx).conflicts).toContain('scan_budget_exceeded');
  runtime.scheduleRestore(['target'], `${manager.getSessionId()}:/fixture`);
  runtime.controller.requestManual(`${manager.getSessionId()}:/fixture`);
  expect(runtime.onTurnEnd(event, ctx)).toBeUndefined();
  expect(runtime.restoreStatus().state).toBe('pending');
  expect(runtime.controller.status().manual).toBe('pending');
  expect(runtime.preview(event, ctx).edits).toEqual([]);
  expect(runtime.previewCurrent(ctx).edits).toEqual([]);
});
