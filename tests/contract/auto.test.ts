import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager, type ContextUsage, type ExtensionAPI, type ExtensionContext, type SessionBoundaryDraft, type TurnEndEvent } from '@earendil-works/pi-coding-agent';
import { DEFAULT_CONFIG, type ContextConfig } from '../../src/config.ts';
import { createRuntime } from '../../src/integration/runtime.ts';
import { autoCooldown } from '../../src/integration/auto.ts';
import { reconcile } from '../../src/integration/journal.ts';

const usage = { input: 60000, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 60010, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const longText = '历史完整内容 retained evidence\n'.repeat(600);
const shortText = 'small duplicate evidence\n'.repeat(100);

function fixture(overrides: Partial<ContextConfig> = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pi-context-auto-')));
  writeFileSync(join(cwd, 'source.ts'), 'only file identity is observed');
  const manager = SessionManager.inMemory(cwd);
  const tools: Pick<ExtensionAPI, 'getAllTools'> & Partial<Pick<ExtensionAPI, 'getActiveTools'>> = { getActiveTools: () => ['read'], getAllTools: () => [{ name: 'read', description: 'fixture', parameters: { type: 'object', properties: {} }, exposure: 'direct', sourceInfo: { path: 'builtin:read', source: 'builtin', scope: 'temporary', origin: 'top-level' } }] };
  const config: ContextConfig = { ...DEFAULT_CONFIG, mode: 'auto', protectRecentTokens: 0, protectRecentExecutionTurns: 0, minRegionTokens: 1, ...overrides };
  let runtime = createRuntime(tools, config);
  let contextUsage: ContextUsage | undefined = { tokens: 60000, contextWindow: 100000, percent: 60 };
  let pending = false;
  const ctx = { cwd, sessionManager: manager, model: { contextWindow: 100000 }, hasPendingMessages: () => pending, getContextUsage: () => contextUsage, getSystemPrompt: () => '' } as unknown as ExtensionContext;
  let event!: TurnEndEvent;
  let index = 0;
  function turn(text?: string, stopReason: 'stop' | 'toolUse' | 'error' | 'aborted' = text === undefined ? 'stop' : 'toolUse'): TurnEndEvent {
    index++;
    const toolCallId = `read-${index}`;
    const input = { path: 'source.ts' };
    const message: TurnEndEvent['message'] = { role: 'assistant', content: text === undefined ? [] : [{ type: 'toolCall', id: toolCallId, name: 'read', arguments: input }], api: 'openai-responses', provider: 'fixture', model: 'fixture', usage, stopReason, timestamp: index };
    const messageEntryId = manager.appendMessage(message);
    const toolResults: TurnEndEvent['toolResults'] = [];
    if (text !== undefined) {
      runtime.observeCall({ type: 'tool_call', toolName: 'read', toolCallId, input }, ctx);
      const content = [{ type: 'text' as const, text }];
      runtime.observeResult({ type: 'tool_result', toolName: 'read', toolCallId, input, content, isError: false }, ctx);
      toolResults.push({ role: 'toolResult', toolName: 'read', toolCallId, content, isError: false, timestamp: index });
    }
    const toolResultEntryIds = toolResults.map(result => manager.appendMessage(result));
    const projection = manager.buildSessionProjection();
    event = { type: 'turn_end', turnIndex: index, message, messageEntryId, toolResults, toolResultEntryIds, outcome: stopReason === 'error' || stopReason === 'aborted' ? stopReason : 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
    return event;
  }
  function observe(text?: string): TurnEndEvent { const next = turn(text); runtime.onTurnEnd(next, ctx); return next; }
  function candidates(text = longText): TurnEndEvent { observe(text); observe(text); return turn(); }
  function commit(drafts: readonly SessionBoundaryDraft[], omit: 'none' | 'edits' | 'finalize' = 'none'): void {
    for (const draft of drafts) {
      if (draft.type === 'custom' && !(omit === 'finalize' && draft.customType === 'pi-context.finalize.v1')) manager.appendCustomEntry(draft.customType, draft.data);
      else if (draft.type === 'context_edit' && omit !== 'edits') manager.appendContextEdit(draft.targetId, draft.replacement);
    }
  }
  return {
    manager, ctx, tools, config, turn, observe, candidates, commit,
    get runtime() { return runtime; },
    get event() { return event; },
    reload() { runtime = createRuntime(tools, config); },
    setUsage(next: ContextUsage | undefined) { contextUsage = next; },
    setPending(next: boolean) { pending = next; },
    close() { rmSync(cwd, { recursive: true, force: true }); },
  };
}

test('strict auto submits profitable R1 at pressure threshold without creating a manual request or continuation', () => {
  const f = fixture();
  try {
    const event = f.candidates();
    const result = f.runtime.onTurnEnd(event, f.ctx);
    expect(result?.entries.filter(entry => entry.type === 'context_edit')).toHaveLength(1);
    const prepare = result!.entries.find(entry => entry.type === 'custom' && entry.customType === 'pi-context.prepare.v1');
    expect(prepare).toMatchObject({ data: { kind: 'shake', requestId: expect.stringMatching(/^auto:[0-9a-f-]{36}$/) } });
    expect(f.runtime.controller.status()).toEqual({ manual: 'none', batchId: undefined });
    expect(result).not.toHaveProperty('continue');
    expect(event.continue).toBe(false);
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
  } finally { f.close(); }
});

test('auto keeps the 4000 net threshold while explicit manual retains its smaller threshold', () => {
  const f = fixture();
  try {
    const event = f.candidates(shortText);
    expect(f.runtime.preview(event, f.ctx).reason).toBe('planned');
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    f.runtime.controller.requestManual(`${f.manager.getSessionId()}:${f.ctx.cwd}`);
    f.runtime.setManualRequestId('manual-small');
    const result = f.runtime.onTurnEnd(event, f.ctx);
    expect(result?.entries.filter(entry => entry.type === 'context_edit')).toHaveLength(1);
    expect(result!.entries.find(entry => entry.type === 'custom' && entry.customType === 'pi-context.prepare.v1')).toMatchObject({ data: { requestId: 'manual-small' } });
  } finally { f.close(); }
});

test('auto pressure uses the current projection and effective prompt instead of stale low provider usage alone', () => {
  const f = fixture();
  try {
    f.setUsage({ tokens: 0, contextWindow: 100000, percent: 0 });
    const event = f.candidates();
    f.ctx.getSystemPrompt = () => '中'.repeat(60000);
    expect(f.runtime.onTurnEnd(event, f.ctx)?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
  } finally { f.close(); }
});

test('auto pressure includes publicly available tool definitions without serializing the session', () => {
  const f = fixture();
  try {
    const event = f.candidates();
    f.setUsage({ tokens: 0, contextWindow: 100000, percent: 0 });
    const tools = f.tools.getAllTools();
    f.tools.getAllTools = () => [{ ...tools[0], description: '中'.repeat(60000) }];
    expect(f.runtime.onTurnEnd(event, f.ctx)?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
  } finally { f.close(); }
});

test('persisted system prompt is not counted twice in automatic pressure', () => {
  const f = fixture();
  try {
    f.setUsage({ tokens: 0, contextWindow: 100000, percent: 0 });
    f.ctx.getSystemPrompt = () => 'system'.repeat(30000);
    const system = f.manager.appendMessage({ role: 'system', content: [{ type: 'text', text: 'system'.repeat(30000) }], timestamp: 0 });
    const event = f.candidates();
    expect(event.context.contextEntries.some(entry => entry.sourceEntry.id === system)).toBe(true);
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
  } finally { f.close(); }
});

test('inactive tool definitions do not inflate the current request pressure', () => {
  const f = fixture();
  try {
    f.setUsage({ tokens: 0, contextWindow: 100000, percent: 0 });
    const all = f.tools.getAllTools();
    f.tools.getAllTools = () => [...all, { ...all[0], name: 'inactive-mcp', description: 'unused'.repeat(60000) }];
    f.tools.getActiveTools = () => ['read'];
    const event = f.candidates();
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    f.tools.getActiveTools = () => ['read', 'inactive-mcp'];
    expect(f.runtime.onTurnEnd(event, f.ctx)?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
  } finally { f.close(); }
});

test('non-model-visible tool details do not inflate automatic pressure', () => {
  const f = fixture();
  try {
    f.setUsage({ tokens: 0, contextWindow: 100000, percent: 0 });
    f.observe('Edited file successfully');
    const detailsId = f.manager.appendMessage({ role: 'toolResult', toolName: 'edit', toolCallId: 'edit-details', content: [{ type: 'text', text: 'Edited file successfully' }], details: { diff: 'x'.repeat(300000) }, isError: false, timestamp: 2 });
    const event = f.candidates();
    const persisted = event.context.contextEntries.find(entry => entry.sourceEntry.id === detailsId)?.messages[0];
    expect(persisted).toHaveProperty('details.diff');
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
  } finally { f.close(); }
});

test('visible bash and summary text contributes to automatic pressure', () => {
  const f = fixture();
  try {
    f.setUsage({ tokens: 0, contextWindow: 100000, percent: 0 });
    f.manager.appendMessage({ role: 'bashExecution', command: 'git status', output: '中'.repeat(30000), exitCode: 0, cancelled: false, truncated: false, timestamp: 1 });
    f.manager.appendMessage({ role: 'branchSummary', summary: '中'.repeat(30000), fromId: null, timestamp: 2 });
    const event = f.candidates();
    expect(f.runtime.onTurnEnd(event, f.ctx)?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
  } finally { f.close(); }
});

test('excluded bash output does not contribute to automatic pressure', () => {
  const f = fixture();
  try {
    f.setUsage({ tokens: 0, contextWindow: 100000, percent: 0 });
    f.manager.appendMessage({ role: 'bashExecution', command: 'secret-dump', output: 'x'.repeat(300000), exitCode: 0, cancelled: false, truncated: false, excludeFromContext: true, timestamp: 1 });
    const event = f.candidates();
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
  } finally { f.close(); }
});

test('auto remains inactive below pressure and in observe or off modes', () => {
  for (const mode of ['auto', 'observe', 'off'] as const) {
    const f = fixture({ mode });
    try {
      const event = f.candidates();
      if (mode === 'auto') f.setUsage({ tokens: 59000, contextWindow: 100000, percent: 59 });
      expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    } finally { f.close(); }
  }
});

test('auto fails closed for unknown, inconsistent or invalid public usage and model windows', () => {
  const invalid: (ContextUsage | undefined)[] = [undefined, { tokens: null, contextWindow: 100000, percent: null }, ...[NaN, Infinity, -1].map(tokens => ({ tokens, contextWindow: 100000, percent: 60 })), { tokens: 60000, contextWindow: 100001, percent: 60 }, { tokens: 60000, contextWindow: 100000, percent: NaN }, { tokens: 60000, contextWindow: 100000, percent: 30 }];
  for (const value of invalid) {
    const f = fixture();
    try {
      const event = f.candidates();
      f.setUsage(value);
      expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    } finally { f.close(); }
  }
  for (const window of [undefined, 0, -1, NaN, Infinity]) {
    const f = fixture();
    try {
      const event = f.candidates();
      f.ctx.model = window === undefined ? undefined : { contextWindow: window } as ExtensionContext['model'];
      expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    } finally { f.close(); }
  }
});

test('unsafe, queued, competing-draft and incomplete-journal boundaries do not auto-submit', () => {
  for (const kind of ['aborted', 'error', 'pending-context', 'pending-queue', 'compaction', 'draft', 'scan-budget'] as const) {
    const f = fixture(kind === 'scan-budget' ? { maxScanEntries: 1 } : {});
    try {
      const event = f.candidates();
      if (kind === 'aborted' || kind === 'error') event.outcome = kind;
      if (kind === 'pending-context') event.context.pendingMessages.push(event.message);
      if (kind === 'pending-queue') f.setPending(true);
      if (kind === 'compaction') event.entries.push({ type: 'compaction', summary: 'fixture', firstKeptEntryId: null });
      if (kind === 'draft') event.entries.push({ type: 'custom', customType: 'other-extension', data: {} });
      expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    } finally { f.close(); }
  }
});

test('verified auto cooldown counts four completed assistant rounds, not turnIndex, user or custom entries', () => {
  const f = fixture();
  try {
    const result = f.runtime.onTurnEnd(f.candidates(), f.ctx)!;
    expect(result).toBeDefined();
    f.commit(result.entries);
    const first = f.observe(`${longText}independent`);
    f.manager.appendMessage({ role: 'user', content: 'not a completed round', timestamp: 10 });
    f.manager.appendCustomEntry('extra-state', {});
    const second = f.turn(`${longText}independent`);
    second.turnIndex = 1000;
    expect(f.runtime.onTurnEnd(second, f.ctx)).toBeUndefined();
    const third = f.turn();
    third.turnIndex = 2000;
    expect(f.runtime.onTurnEnd(third, f.ctx)).toBeUndefined();
    expect(f.runtime.autoStatus().cooldownRemaining).toBe(1);
    expect(f.runtime.onTurnEnd(third, f.ctx)).toBeUndefined();
    expect(f.runtime.autoStatus().cooldownRemaining).toBe(1);
    expect(f.runtime.onTurnEnd(f.turn(), f.ctx)?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
    expect(first.messageEntryId).not.toBe(second.messageEntryId);
  } finally { f.close(); }
});

test('restart reconstructs cooldown from actual edits including a missing finalize, never expected-only drafts', () => {
  for (const omit of ['none', 'finalize', 'edits'] as const) {
    const f = fixture();
    try {
      const result = f.runtime.onTurnEnd(f.candidates(), f.ctx)!;
      expect(result).toBeDefined();
      f.commit(result.entries, omit);
      f.reload();
      f.observe(`${longText}new`);
      f.observe(`${longText}new`);
      const third = f.turn();
      const submitted = f.runtime.onTurnEnd(third, f.ctx);
      if (omit === 'edits') expect(submitted?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
      else {
        expect(submitted).toBeUndefined();
        expect(f.runtime.autoStatus().cooldownRemaining).toBe(1);
      }
    } finally { f.close(); }
  }
});

test('aborted or erroneous assistants do not consume cooldown and a tool exchange counts once', () => {
  const f = fixture();
  try {
    const result = f.runtime.onTurnEnd(f.candidates(), f.ctx)!;
    expect(result).toBeDefined();
    f.commit(result.entries);
    f.runtime.onTurnEnd(f.turn(undefined, 'aborted'), f.ctx);
    f.runtime.onTurnEnd(f.turn(undefined, 'error'), f.ctx);
    f.observe(`${longText}next`);
    f.observe(`${longText}next`);
    expect(f.runtime.onTurnEnd(f.turn(), f.ctx)).toBeUndefined();
    expect(f.runtime.autoStatus().cooldownRemaining).toBe(1);
    expect(f.runtime.onTurnEnd(f.turn(), f.ctx)?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
  } finally { f.close(); }
});

test('fork before an auto batch and switching session cannot inherit its pending state or cooldown', () => {
  const f = fixture();
  try {
    const boundary = f.candidates();
    const result = f.runtime.onTurnEnd(boundary, f.ctx)!;
    expect(result).toBeDefined();
    f.commit(result.entries);
    f.manager.branch(boundary.messageEntryId);
    f.observe(`${longText}fork`);
    expect(f.runtime.autoStatus().cooldownRemaining).toBe(0);
    expect(f.runtime.onTurnEnd(f.turn(`${longText}fork`), f.ctx)?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
    const other = fixture();
    try {
      other.observe(longText);
      other.observe(longText);
      const event = other.turn();
      expect(f.runtime.onTurnEnd(event, other.ctx)).toBeUndefined();
      expect(f.runtime.autoStatus().reason).not.toBe('awaiting_verification');
      expect(f.runtime.autoStatus().cooldownRemaining).toBe(0);
    } finally { other.close(); }
  } finally { f.close(); }
});

test('discarded auto draft is not success and cannot be resubmitted until a later safe boundary', () => {
  const f = fixture();
  try {
    const event = f.candidates();
    const first = f.runtime.onTurnEnd(event, f.ctx);
    expect(first).toBeDefined();
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    const later = f.turn();
    expect(f.runtime.onTurnEnd(later, f.ctx)).toBeUndefined();
    expect(f.runtime.autoStatus().cooldownRemaining).toBe(0);
    expect(f.runtime.onTurnEnd(later, f.ctx)).toBeUndefined();
    expect(f.runtime.onTurnEnd(f.turn(), f.ctx)?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
  } finally { f.close(); }
});

test('unknown or incomplete persisted exchanges fail closed instead of inventing completed cooldown rounds', () => {
  const f = fixture();
  try {
    const result = f.runtime.onTurnEnd(f.candidates(), f.ctx)!;
    f.commit(result.entries);
    const message: TurnEndEvent['message'] = { role: 'assistant', content: [{ type: 'toolCall', id: 'missing-result', name: 'read', arguments: { path: 'source.ts' } }], api: 'openai-responses', provider: 'fixture', model: 'fixture', usage, stopReason: 'toolUse', timestamp: 10 };
    f.manager.appendMessage(message);
    f.manager.appendCustomEntry('does-not-complete-tool', {});
    f.manager.appendMessage({ role: 'user', content: 'also not completion', timestamp: 11 });
    f.observe(`${longText}unknown`);
    f.observe(`${longText}unknown`);
    f.observe();
    expect(f.runtime.onTurnEnd(f.turn(), f.ctx)).toBeUndefined();
    expect(f.runtime.autoStatus().reason).toBe('unknown_execution_rounds');
  } finally { f.close(); }
});

test('a persisted successful exchange remains one round across custom entries and multiple results', () => {
  const f = fixture();
  try {
    f.commit(f.runtime.onTurnEnd(f.candidates(), f.ctx)!.entries);
    const message: TurnEndEvent['message'] = { role: 'assistant', content: ['first', 'second'].map(id => ({ type: 'toolCall' as const, id, name: 'read', arguments: { path: 'source.ts' } })), api: 'openai-responses', provider: 'fixture', model: 'fixture', usage, stopReason: 'toolUse', timestamp: 10 };
    f.manager.appendMessage(message);
    for (const toolCallId of ['first', 'second']) {
      f.manager.appendCustomEntry('interleaved-state', {});
      f.manager.appendMessage({ role: 'toolResult', toolName: 'read', toolCallId, content: [{ type: 'text', text: 'result' }], isError: false, timestamp: 11 });
    }
    const journal = reconcile(f.manager.getBranch(), { projectionEntries: f.manager.buildSessionProjection().entries });
    expect(autoCooldown(f.manager.getBranch(), journal, 4)).toEqual({ remaining: 3 });
    expect(autoCooldown(f.manager.getBranch(), journal, 6)).toEqual({ remaining: 5 });
    expect(autoCooldown(f.manager.getBranch(), journal, 0)).toEqual({ remaining: 0 });
  } finally { f.close(); }
});

test('auto does not count a successful assistant whose active tool result was interrupted', () => {
  const f = fixture();
  try {
    f.commit(f.runtime.onTurnEnd(f.candidates(), f.ctx)!.entries);
    const incomplete = f.turn(`${longText}interrupted`);
    f.manager.branch(incomplete.messageEntryId);
    f.manager.appendCustomMessageEntry('visible-boundary', 'interrupt', false);
    f.manager.appendMessage(incomplete.toolResults[0]);
    const journal = reconcile(f.manager.getBranch(), { projectionEntries: f.manager.buildSessionProjection().entries });
    expect(autoCooldown(f.manager.getBranch(), journal, 4).reason).toBe('unknown_execution_rounds');
  } finally { f.close(); }
});

test('restore retains priority over both manual and auto without modifying original tool text', () => {
  const f = fixture();
  try {
    const automatic = f.runtime.onTurnEnd(f.candidates(), f.ctx)!;
    f.commit(automatic.entries);
    const target = automatic.entries.find(entry => entry.type === 'context_edit')!;
    if (target.type !== 'context_edit') throw new Error('Expected owned edit');
    const event = f.turn();
    f.runtime.scheduleRestore([target.targetId], `${f.manager.getSessionId()}:${f.ctx.cwd}`, 'restore-priority');
    f.runtime.controller.requestManual(`${f.manager.getSessionId()}:${f.ctx.cwd}`);
    f.runtime.setManualRequestId('manual-after-restore');
    const restore = f.runtime.onTurnEnd(event, f.ctx)!;
    expect(restore.entries.find(entry => entry.type === 'custom' && entry.customType === 'pi-context.prepare.v1')).toMatchObject({ data: { kind: 'restore', requestId: 'restore-priority' } });
    expect(f.runtime.controller.status().manual).toBe('pending');
    expect(f.manager.getEntry(target.targetId)).toMatchObject({ message: { content: [{ type: 'text', text: longText }] } });
  } finally { f.close(); }
});

test('a just-completed restore cannot fall through into auto at the same boundary', () => {
  const f = fixture();
  try {
    f.runtime.setMode('observe');
    const initial = f.candidates();
    f.runtime.controller.requestManual(`${f.manager.getSessionId()}:${f.ctx.cwd}`);
    const manual = f.runtime.onTurnEnd(initial, f.ctx)!;
    f.commit(manual.entries);
    f.runtime.reconcile(f.ctx);
    const target = manual.entries.find(entry => entry.type === 'context_edit')!;
    if (target.type !== 'context_edit') throw new Error('Expected manual edit');
    f.observe(`${longText}independent-restore`);
    f.observe(`${longText}independent-restore`);
    f.runtime.scheduleRestore([target.targetId], `${f.manager.getSessionId()}:${f.ctx.cwd}`);
    f.commit(f.runtime.onTurnEnd(f.turn(), f.ctx)!.entries);
    f.runtime.setMode('auto');
    const event = f.turn();
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    expect(f.runtime.restoreStatus().state).toBe('completed');
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    expect(f.runtime.onTurnEnd(f.turn(), f.ctx)?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
  } finally { f.close(); }
});

test('inconsistent completed outcome cannot auto-submit an unsuccessful assistant message', () => {
  for (const stopReason of ['aborted', 'error'] as const) {
    const f = fixture();
    try {
      f.observe(longText);
      f.observe(longText);
      const event = f.turn(undefined, stopReason);
      event.outcome = 'completed';
      expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
    } finally { f.close(); }
  }
});

test('pending manual request takes priority over auto and preserves its request identity', () => {
  const f = fixture();
  try {
    const event = f.candidates();
    f.runtime.controller.requestManual(`${f.manager.getSessionId()}:${f.ctx.cwd}`);
    f.runtime.setManualRequestId('manual-priority');
    const result = f.runtime.onTurnEnd(event, f.ctx)!;
    expect(result.entries.find(entry => entry.type === 'custom' && entry.customType === 'pi-context.prepare.v1')).toMatchObject({ data: { requestId: 'manual-priority' } });
    expect(f.runtime.controller.status().manual).toBe('pending');
    expect(f.runtime.onTurnEnd(event, f.ctx)).toBeUndefined();
  } finally { f.close(); }
});
