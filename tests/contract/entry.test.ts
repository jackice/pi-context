import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionManager, type ExtensionAPI, type ExtensionContext, type TurnEndEvent, type SessionBoundaryDraft } from '@earendil-works/pi-coding-agent';
import piContext from '../../src/index.ts';
import { buildBatch } from '../../src/integration/journal.ts';
import { resolveSessionIntent } from '../../src/commands.ts';
import { parseShakeNotice, SHAKE_NOTICE_TYPE } from '../../src/ui.ts';

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (content: TurnEndEvent['message']['content'] = []): TurnEndEvent['message'] => ({ role: 'assistant', content, api: 'openai-responses', provider: 'fixture', model: 'fixture', usage, stopReason: content.length ? 'toolUse' : 'stop', timestamp: 1 });

function harness(collision = false, recoveryPath?: string) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pi-context-entry-')));
  writeFileSync(join(cwd, 'source.ts'), 'fixture');
  const manager = SessionManager.inMemory(cwd);
  const notices: string[] = [];
  const commands = new Map<string, (args: string, ctx: ExtensionContext) => Promise<void>>();
  const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
  let confirmations = 0;
  const tools = [{ name: 'read', description: 'fixture', parameters: { type: 'object', properties: {} }, exposure: 'direct', sourceInfo: { path: 'builtin:read', source: 'builtin', scope: 'temporary', origin: 'top-level' } }];
  if (recoveryPath) tools.push({ ...tools[0], name: 'context_recover', sourceInfo: { ...tools[0].sourceInfo, path: recoveryPath } });
  else if (collision) tools.push({ ...tools[0], name: 'context_recover', sourceInfo: { ...tools[0].sourceInfo, path: '/foreign/context.ts' } });
  const pi = {
    getAllTools: () => tools,
    registerTool: () => {},
    registerCommand: (name: string, command: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) => commands.set(name, command.handler),
    on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => handlers.set(name, handler),
    appendEntry: (type: string, data: unknown) => manager.appendCustomEntry(type, data),
  } as unknown as ExtensionAPI;
  const ctx = { cwd, mode: 'tui', hasUI: true, sessionManager: manager, hasPendingMessages: () => false, ui: { notify: (text: string) => notices.push(text), confirm: async () => { confirmations++; return true; } } } as unknown as ExtensionContext;
  piContext(pi);
  const emit = (name: string, event: unknown = {}) => handlers.get(name)?.(event, ctx);
  const command = (name: string, args: string) => commands.get(name)!(args, ctx);
  const commit = (drafts: readonly SessionBoundaryDraft[]) => { for (const draft of drafts) { if (draft.type === 'custom') manager.appendCustomEntry(draft.customType, draft.data); else if (draft.type === 'context_edit') manager.appendContextEdit(draft.targetId, draft.replacement); } };
  let index = 0;
  const turn = (read = false) => {
    index++;
    const input = { path: 'source.ts' }, toolCallId = `read-${index}`;
    const message = assistant(read ? [{ type: 'toolCall', id: toolCallId, name: 'read', arguments: input }] : []);
    const messageEntryId = manager.appendMessage(message);
    const toolResults: TurnEndEvent['toolResults'] = [];
    if (read) {
      emit('tool_call', { type: 'tool_call', toolName: 'read', toolCallId, input });
      const result = { type: 'tool_result', toolName: 'read', toolCallId, input, content: [{ type: 'text' as const, text: 'consumer evidence\n'.repeat(4000) }], isError: false };
      emit('tool_result', result);
      toolResults.push({ role: 'toolResult', toolName: 'read', toolCallId, content: result.content, isError: false, timestamp: 1 });
    }
    const toolResultEntryIds = toolResults.map(result => manager.appendMessage(result));
    const projection = manager.buildSessionProjection();
    const event: TurnEndEvent = { type: 'turn_end', turnIndex: index, message, messageEntryId, toolResults, toolResultEntryIds, outcome: 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
    return { event, result: emit('turn_end', event) as { entries: SessionBoundaryDraft[] } | undefined };
  };
  const owned = (count = 1, partial = false) => {
    const original = 'original evidence\n'.repeat(100);
    const targets = Array.from({ length: count }, (_, i) => manager.appendMessage({ role: 'toolResult', toolCallId: `target-${i}`, toolName: 'read', content: [{ type: 'text', text: original }], timestamp: 1 }));
    const anchor = manager.appendMessage({ role: 'toolResult', toolCallId: 'anchor', toolName: 'read', content: [{ type: 'text', text: original }], timestamp: 1 });
    const batch = buildBatch({ kind: 'shake', requestId: null, targets: targets.map(targetId => ({ targetId, originalText: original, beforeText: original, replacement: `[pi-context: reduced ${targetId}]`, strategy: 'R1', anchorId: anchor, anchorHash: createHash('sha256').update(original).digest('hex'), estimatedSavings: 300, role: 'toolResult' })) })!;
    manager.appendCustomEntry(batch.prepareDraft.customType, batch.prepareDraft.data);
    for (const edit of partial ? batch.edits.slice(0, 1) : batch.edits) manager.appendContextEdit(edit.targetId, edit.replacement);
    if (!partial) manager.appendCustomEntry(batch.finalizeDraft.customType, batch.finalizeDraft.data);
    return { targets, marker: batch.edits[0].replacement.content[0].text };
  };
  emit('session_start');
  return { manager, notices, command, emit, turn, commit, owned, confirmations: () => confirmations, close: () => rmSync(cwd, { recursive: true, force: true }) };
}

test('restore refuses summary-only owned history before confirmation', async () => {
  const h = harness();
  try {
    const { targets, marker } = h.owned();
    h.manager.appendCompaction(`Historical reference ${marker}`, undefined, 10000);
    await h.command('context', `restore ${targets[0]}`);
    expect(h.confirmations()).toBe(0);
    expect(resolveSessionIntent(h.manager.getBranch()).restore).toBeUndefined();
    expect(h.notices.at(-1)).toContain('current projection');
  } finally { h.close(); }
});

test('collision refuses restore without confirmation or persisted pending intent', async () => {
  const h = harness(true);
  try {
    const { targets } = h.owned();
    await h.command('context', `restore ${targets[0]}`);
    expect(h.confirmations()).toBe(0);
    expect(resolveSessionIntent(h.manager.getBranch()).restore).toBeUndefined();
    expect(h.notices.at(-1)).toContain('collision');
  } finally { h.close(); }
});

test('lost ownership fails restore and never reports completion or cancellation', async () => {
  const h = harness();
  try {
    const { targets } = h.owned();
    await h.command('context', `restore ${targets[0]}`);
    h.manager.appendContextEdit(targets[0], { content: [{ type: 'text', text: 'foreign edit' }] });
    h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).restore).toMatchObject({ state: 'failed', reason: 'ownership_lost' });
    await h.command('context', 'status');
    expect(h.notices.at(-1)).toContain('ownership_lost');
    await h.command('context', 'restore cancel');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('failed');
    expect(h.notices.at(-1)).not.toBe('Restore cancelled');
  } finally { h.close(); }
});

test('compaction invalidates a previously scheduled restore instead of leaving it pending', async () => {
  const h = harness();
  try {
    const { targets, marker } = h.owned();
    await h.command('context', `restore ${targets[0]}`);
    h.manager.appendCompaction(`Historical reference ${marker}`, undefined, 10000);
    h.turn(); h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).restore).toMatchObject({ state: 'failed', reason: 'projection_unavailable' });
    await h.command('context', 'status');
    expect(h.notices.at(-1)).toContain('0 restore pending');
  } finally { h.close(); }
});

test('restore cancellation is truthful before submission and refused after submission or completion', async () => {
  const h = harness();
  try {
    const { targets } = h.owned();
    await h.command('context', `restore ${targets[0]}`);
    await h.command('context', 'restore cancel');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('cancelled');
    await h.command('context', `restore ${targets[0]}`);
    const submitted = h.turn().result!;
    expect(submitted.entries.some(entry => entry.type === 'context_edit')).toBe(true);
    await h.command('context', 'restore cancel');
    expect(h.notices.at(-1)).toContain('submitted');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('pending');
    h.commit(submitted.entries); h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('completed');
    await h.command('context', 'restore cancel');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('completed');
    expect(h.notices.at(-1)).not.toBe('Restore cancelled');
  } finally { h.close(); }
});

test('shake cancellation without a pending request does not append an intent', async () => {
  const h = harness();
  try {
    await h.command('shake', 'cancel');
    expect(resolveSessionIntent(h.manager.getBranch()).manual).toBeUndefined();
    expect(h.notices.at(-1)).not.toBe('Shake cancelled');
  } finally { h.close(); }
});

test('unsubmitted Shake cancellation persists once and does not resurrect on reload', async () => {
  const h = harness();
  try {
    await h.command('shake', 'schedule');
    await h.command('shake', 'cancel');
    expect(resolveSessionIntent(h.manager.getBranch()).manual?.state).toBe('cancelled');
    expect(h.notices.at(-1)).toBe('Shake cancelled');
    const leaf = h.manager.getLeafId();
    await h.command('shake', 'cancel');
    expect(h.manager.getLeafId()).toBe(leaf);
    h.emit('session_tree'); h.turn(); h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).manual?.state).toBe('cancelled');
  } finally { h.close(); }
});

test('dropped restore drafts fail verification rather than completing or retrying invisibly', async () => {
  const h = harness();
  try {
    const { targets } = h.owned();
    await h.command('context', `restore ${targets[0]}`);
    expect(h.turn().result?.entries.some(entry => entry.type === 'context_edit')).toBe(true);
    h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).restore).toMatchObject({ state: 'failed', reason: 'restore_unverified' });
  } finally { h.close(); }
});

test('reload recognizes actual restore completion by the original request identity', async () => {
  const h = harness();
  try {
    const { targets } = h.owned();
    await h.command('context', `restore ${targets[0]}`);
    h.commit(h.turn().result!.entries);
    h.emit('session_tree');
    await h.command('context', 'restore cancel');
    expect(h.notices.at(-1)).not.toBe('Restore cancelled');
    h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('completed');
  } finally { h.close(); }
});

test('a partially committed restore cannot be reported as cancelled', async () => {
  const h = harness();
  try {
    h.owned(2);
    await h.command('context', 'restore');
    const drafts = h.turn().result!.entries;
    let applied = false;
    h.commit(drafts.filter(draft => {
      if (draft.type !== 'context_edit') return true;
      if (applied) return false;
      applied = true; return true;
    }));
    h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('pending');
    await h.command('context', 'restore cancel');
    expect(h.notices.at(-1)).toContain('submitted');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('pending');
    h.commit(h.turn().result!.entries); h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('completed');
  } finally { h.close(); }
});

test('scan-budget exhaustion never authorizes restore or turns pending intents into completion', async () => {
  const h = harness();
  try {
    const { targets } = h.owned();
    await h.command('context', `restore ${targets[0]}`);
    await h.command('shake', 'schedule');
    for (let i = 0; i < 2000; i++) h.manager.appendCustomEntry('fixture', {});
    h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('pending');
    expect(resolveSessionIntent(h.manager.getBranch()).manual?.state).toBe('pending');
    expect(h.turn().result).toBeUndefined();
    h.emit('session_tree'); h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('pending');
    expect(resolveSessionIntent(h.manager.getBranch()).manual?.state).toBe('pending');
    await h.command('context', 'status');
    expect(h.notices.at(-1)).toContain('scan_budget_exceeded');
    await h.command('shake', 'cancel');
    expect(resolveSessionIntent(h.manager.getBranch()).manual?.state).toBe('pending');
    expect(h.notices.at(-1)).toContain('scan_budget_exceeded');
    await h.command('context', 'restore cancel');
    expect(resolveSessionIntent(h.manager.getBranch()).restore?.state).toBe('pending');
    expect(h.notices.at(-1)).toContain('scan_budget_exceeded');
  } finally { h.close(); }
});

test('current preview recomputes after a committed reduction and submitted shake cannot be cancelled', async () => {
  const h = harness();
  try {
    h.turn(true); h.turn(true);
    for (let i = 0; i < 4; i++) h.turn();
    await h.command('shake', 'preview');
    expect(JSON.parse(h.notices.at(-1)!).reason).toBe('planned');
    await h.command('shake', 'schedule');
    const submitted = h.turn().result!;
    await h.command('shake', 'cancel');
    expect(h.notices.at(-1)).toContain('submitted');
    expect(resolveSessionIntent(h.manager.getBranch()).manual?.state).toBe('pending');
    h.commit(submitted.entries); h.emit('agent_settled');
    await h.command('shake', 'preview');
    expect(JSON.parse(h.notices.at(-1)!).edits).toEqual([]);
    expect(JSON.parse(h.notices.at(-1)!).reason).toBe('no_candidates');
    await h.command('shake', 'cancel');
    expect(resolveSessionIntent(h.manager.getBranch()).manual?.state).toBe('completed');
  } finally { h.close(); }
});

test('preview retains only boundary identities instead of mutable event arrays', async () => {
  const h = harness();
  try {
    h.turn(true); h.turn(true);
    for (let i = 0; i < 3; i++) h.turn();
    const { event } = h.turn();
    event.toolResultEntryIds.push('foreign-mutated-id');
    await h.command('shake', 'preview');
    expect(JSON.parse(h.notices.at(-1)!).reason).toBe('planned');
  } finally { h.close(); }
});

test('status exposes current candidate reason and partial missing-finalize batches', async () => {
  const h = harness();
  try {
    h.owned(2, true); h.turn();
    await h.command('context', 'status');
    expect(h.notices.at(-1)).toContain('candidates');
    expect(h.notices.at(-1)).toContain('Partial');
    expect(h.notices.at(-1)).toContain('missingFinalize');
    expect(h.notices.at(-1)).toContain('invalid_snapshot');
  } finally { h.close(); }
});

test('journal safety conflict leaves manual pending with a visible reason', async () => {
  const h = harness();
  try {
    const { marker } = h.owned();
    h.manager.appendCompaction('No reference', undefined, 10000);
    h.manager.appendMessage({ role: 'bashExecution', command: marker, output: 'ordinary marker copy', exitCode: 0, cancelled: false, truncated: false, timestamp: 1 });
    await h.command('shake', 'schedule');
    h.turn(); h.emit('agent_settled');
    expect(resolveSessionIntent(h.manager.getBranch()).manual?.state).toBe('pending');
    await h.command('context', 'status');
    expect(h.notices.at(-1)).toContain('anchor_conflict');
    expect(h.notices.at(-1)).toContain('manual pending');
  } finally { h.close(); }
});

test('explicit auto activation persists across reload and can be disabled', async () => {
  const h = harness();
  try {
    await h.command('context', 'auto');
    expect(resolveSessionIntent(h.manager.getBranch()).mode).toBe('auto');
    h.emit('session_start');
    await h.command('context', '');
    expect(h.notices.at(-1)).toContain('pi-context · auto');
    await h.command('context', 'off');
    expect(resolveSessionIntent(h.manager.getBranch()).mode).toBe('off');
  } finally { h.close(); }
});

test('symlinked install path to the same extension is not a tool collision', async () => {
  const linkDir = mkdtempSync(join(tmpdir(), 'pi-context-symlink-'));
  const link = join(linkDir, 'index.ts');
  symlinkSync(fileURLToPath(new URL('../../src/index.ts', import.meta.url)), link);
  const h = harness(false, link);
  try {
    await h.command('context', 'auto');
    expect(resolveSessionIntent(h.manager.getBranch()).mode).toBe('auto');
    expect(h.notices.at(-1)).toBe('Context mode auto');
  } finally { h.close(); rmSync(linkDir, { recursive: true, force: true }); }
});

test('tool collision refuses auto activation without persisting a mode', async () => {
  const h = harness(true);
  try {
    await h.command('context', 'auto');
    expect(resolveSessionIntent(h.manager.getBranch()).mode).toBeUndefined();
    expect(h.notices.at(-1)).toContain('collision');
  } finally { h.close(); }
});

test('verified shake appends one durable transcript notice and does not duplicate after reload or tree', () => {
  const h = harness();
  try {
    h.owned();
    const beforeMessages = h.manager.buildSessionProjection().messages.length;
    expect(h.manager.getBranch().filter(entry => entry.type === 'custom' && entry.customType === SHAKE_NOTICE_TYPE)).toHaveLength(0);
    h.emit('agent_settled');
    const notices = h.manager.getBranch().filter(entry => entry.type === 'custom' && entry.customType === SHAKE_NOTICE_TYPE);
    expect(notices).toHaveLength(1);
    expect(parseShakeNotice(notices[0].type === 'custom' ? notices[0].data : undefined)).toMatchObject({ kind: 'shake', state: 'Applied', regions: 1, plannedRegions: 1, estimatedSavings: 300 });
    expect(h.manager.buildSessionProjection().messages.length).toBe(beforeMessages);
    h.emit('agent_settled'); h.emit('session_tree'); h.emit('session_start');
    expect(h.manager.getBranch().filter(entry => entry.type === 'custom' && entry.customType === SHAKE_NOTICE_TYPE)).toHaveLength(1);
  } finally { h.close(); }
});

test('submitted shake is shown only after edits are committed; partial batches remain visibly partial', async () => {
  const h = harness();
  try {
    const first = harness();
    try {
      first.turn(true); first.turn(true); for (let i = 0; i < 4; i++) first.turn();
      await first.command('shake', 'schedule');
      const submitted = first.turn().result!;
      expect(submitted.entries.some(entry => entry.type === 'context_edit')).toBe(true);
      first.emit('agent_settled');
      expect(first.manager.getBranch().filter(entry => entry.type === 'custom' && entry.customType === SHAKE_NOTICE_TYPE)).toHaveLength(0);
      first.commit(submitted.entries); first.emit('agent_settled');
      const notices = first.manager.getBranch().filter(entry => entry.type === 'custom' && entry.customType === SHAKE_NOTICE_TYPE);
      expect(notices).toHaveLength(1);
      expect(parseShakeNotice(notices[0].type === 'custom' ? notices[0].data : undefined)).toMatchObject({ state: 'Applied', regions: 1 });
    } finally { first.close(); }
    h.owned(2, true);
    h.emit('agent_settled');
    const partial = h.manager.getBranch().find(entry => entry.type === 'custom' && entry.customType === SHAKE_NOTICE_TYPE);
    expect(parseShakeNotice(partial?.type === 'custom' ? partial.data : undefined)).toMatchObject({ state: 'Partial', regions: 1, plannedRegions: 2 });
  } finally { h.close(); }
});

test('verified restore appends a restored notice', async () => {
  const h = harness();
  try {
    const { targets } = h.owned();
    h.emit('agent_settled');
    await h.command('context', `restore ${targets[0]}`);
    const submitted = h.turn().result!;
    h.commit(submitted.entries);
    h.emit('agent_settled');
    const restored = h.manager.getBranch().filter(entry => entry.type === 'custom' && entry.customType === SHAKE_NOTICE_TYPE)
      .map(entry => entry.type === 'custom' ? parseShakeNotice(entry.data) : undefined)
      .filter(notice => notice?.kind === 'restore');
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ kind: 'restore', state: 'Restored', regions: 1 });
  } finally { h.close(); }
});
