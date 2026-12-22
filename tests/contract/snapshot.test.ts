import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, symlinkSync, rmSync, linkSync, realpathSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI, ToolCallEvent, ToolResultEvent, TurnEndEvent } from '@earendil-works/pi-coding-agent';
import { createSnapshotTracker } from '../../src/integration/snapshot.ts';
import { planShake } from '../../src/core/planner.ts';
import { validatePlan } from '../../src/core/validate.ts';
import type { SnapshotLimits, SnapshotOwnership } from '../../src/integration/snapshot.ts';

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (calls: { id: string; name: string; arguments: Record<string, unknown> }[] = []): TurnEndEvent['message'] => ({
  role: 'assistant', content: calls.map(call => ({ type: 'toolCall' as const, ...call })), api: 'openai-responses', provider: 'fixture', model: 'fixture', usage, stopReason: calls.length ? 'toolUse' : 'stop', timestamp: 1,
});
const tools = (builtin = true): Pick<ExtensionAPI, 'getAllTools'> => ({ getAllTools: () => [{
  name: 'read', description: 'fixture', parameters: { type: 'object', properties: {} }, exposure: 'direct',
  sourceInfo: { path: builtin ? 'builtin:read' : '/extension/read.ts', source: builtin ? 'builtin' : 'cli', scope: 'temporary', origin: 'top-level' },
}] });
interface Call { name?: string; path?: string; input?: Record<string, unknown>; text?: string; error?: boolean; observe?: boolean; builtin?: boolean; details?: unknown; structuredContent?: string; }
function fixture(run: (h: Harness) => void): void {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pi-context-snapshot-')));
  writeFileSync(join(dir, 'source.ts'), 'disk content is never historical evidence');
  try { run(new Harness(dir)); } finally { rmSync(dir, { recursive: true, force: true }); }
}
class Harness {
  manager: SessionManager;
  tracker = createSnapshotTracker();
  next = 0;
  event!: TurnEndEvent;
  constructor(readonly cwd: string) { this.manager = SessionManager.inMemory(cwd); }
  get ctx() { return { cwd: this.cwd, sessionManager: this.manager }; }
  turn(calls: Call[] = []): string[] {
    const ids = calls.map(() => `call-${this.next++}`);
    const inputs = calls.map(call => call.input ?? { path: call.path ?? 'source.ts' });
    const message = assistant(calls.map((call, i) => ({ id: ids[i], name: call.name ?? 'read', arguments: inputs[i] })));
    const messageEntryId = this.manager.appendMessage(message);
    calls.forEach((call, i) => {
      if (call.observe !== false) this.tracker.observeToolCall({ type: 'tool_call', toolName: call.name ?? 'read', toolCallId: ids[i], input: inputs[i] } as ToolCallEvent, tools(call.builtin), this.ctx);
    });
    const toolResults = calls.map((call, i): TurnEndEvent['toolResults'][number] => {
      const event: ToolResultEvent = { type: 'tool_result', toolName: call.name ?? 'read', toolCallId: ids[i], input: inputs[i], content: [{ type: 'text', text: call.text ?? 'historical source\n' }], isError: call.error ?? false, details: call.details, ...(call.structuredContent === undefined ? {} : { structuredContent: call.structuredContent }) };
      if (call.observe !== false) this.tracker.observeToolResult(event, tools(call.builtin), this.ctx);
      return { role: 'toolResult', toolCallId: event.toolCallId, toolName: event.toolName, content: event.content, isError: event.isError, timestamp: 1, ...(event.details === undefined ? {} : { details: event.details }), ...(event.usage === undefined ? {} : { usage: event.usage }) };
    });
    const toolResultEntryIds = toolResults.map(result => this.manager.appendMessage(result));
    const projection = this.manager.buildSessionProjection();
    this.event = { type: 'turn_end', turnIndex: this.next, message, toolResults, messageEntryId, toolResultEntryIds, outcome: 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
    this.tracker.snapshot(this.event, this.ctx);
    return toolResultEntryIds;
  }
  snapshot(ownership?: SnapshotOwnership, limits?: SnapshotLimits) { return this.tracker.snapshot(this.event, this.ctx, ownership, limits); }
  region(id: string) { return this.snapshot().regions.find(region => region.id === id)!; }
  refresh() { const p = this.manager.buildSessionProjection(); this.event.context.contextEntries = p.entries; this.event.context.contextMessages = p.messages; }
}

describe('public event snapshot provenance', () => {
  test('observed builtin reads retain historical identity without reading current body', () => fixture(h => {
    const [a] = h.turn([{}]); const [b] = h.turn([{}]); h.turn();
    const snapshot = h.snapshot();
    expect(snapshot.valid).toBe(true);
    expect(h.region(a).proof).toMatchObject({ contract: 'builtin:read', cwd: h.cwd, path: join(h.cwd, 'source.ts'), reliablePath: true, complete: true });
    expect(h.region(a).proof?.epoch).toBe(h.region(b).proof?.epoch);
    expect(h.region(a).text).toBe('historical source\n');
    expect(h.region(a).completed).toBe(true);
    expect(h.region(a).current).toBe(false);
  }));
  test('never retroactively trusts unobserved history or a read override', () => fixture(h => {
    const [old] = h.turn([{ observe: false }]); const [shadow] = h.turn([{ builtin: false }]); h.turn();
    expect(h.region(old).proof).toBeUndefined(); expect(h.region(shadow).proof).toBeUndefined();
  }));
  test('pairs immutable observed arguments and metadata against persisted originals', () => fixture(h => {
    const [id] = h.turn([{}]);
    const entry = h.manager.getEntry(id)!;
    if (entry.type !== 'message' || entry.message.role !== 'toolResult') throw Error('fixture');
    entry.message.content = [{ type: 'text', text: 'tampered persisted body' }];
    h.event.context.contextEntries.find(item => item.sourceEntry.id === id)!.sourceEntry = entry;
    h.event.context.contextEntries.find(item => item.sourceEntry.id === id)!.messages = [entry.message];
    expect(h.region(id).proof).toBeUndefined();
  }));
  test('normalizes offset one but preserves range differences', () => fixture(h => {
    const [a] = h.turn([{}]); const [b] = h.turn([{ input: { path: 'source.ts', offset: 1 } }]); const [c] = h.turn([{ input: { path: 'source.ts', offset: 2, limit: 1 } }]);
    expect(h.region(a).proof?.argsKey).toBe(h.region(b).proof?.argsKey);
    expect(h.region(c).proof?.argsKey).not.toBe(h.region(a).proof?.argsKey);
  }));
  test.each(['edit', 'write', 'bash', 'unknown'])('%s is an epoch barrier even when failed', name => fixture(h => {
    const [a] = h.turn([{}]); h.turn([{ name, error: true }]); const [b] = h.turn([{}]);
    expect(h.region(a).proof).toBeDefined(); expect(h.region(b).proof).toBeDefined();
    expect(h.region(a).proof?.epoch).not.toBe(h.region(b).proof?.epoch);
  }));
  test('parallel reads share a batch and parallel mutation isolates both sides', () => fixture(h => {
    const [a] = h.turn([{}]); const [b, c] = h.turn([{}, {}]);
    expect(h.region(b).batch).toBe(h.region(c).batch);
    expect(h.region(a).batch).not.toBe(h.region(b).batch);
    const [mixed] = h.turn([{}, { name: 'write' }]); const [d] = h.turn([{}]);
    expect(h.region(mixed).proof).toBeUndefined();
    expect(h.region(a).proof?.epoch).not.toBe(h.region(d).proof?.epoch);
  }));
  test('symlinks, dot-dot aliases, hardlink aliases and protected documents are not trusted paths', () => fixture(h => {
    symlinkSync('source.ts', join(h.cwd, 'alias.ts')); linkSync(join(h.cwd, 'source.ts'), join(h.cwd, 'hard.ts'));
    for (const path of ['alias.ts', 'x/../source.ts', 'hard.ts', 'AGENTS.md', 'docs/spec/design.md', 'SKILL.md', 'plan.md', 'review.md']) {
      const [id] = h.turn([{ path }]); const region = h.region(id);
      expect(region.proof === undefined || !region.proof.reliablePath || region.protectedDocument).toBe(true);
    }
  }));
  test('host truncation and independent structured bodies cannot become proof; exact non-wire duplicates preserve proof', () => fixture(h => {
    const [truncated] = h.turn([{ details: { truncation: { truncated: true } } }]);
    const [wire] = h.turn([{ structuredContent: 'independent source body\n' }]);
    const [duplicate] = h.turn([{ structuredContent: 'historical source\n' }]);
    expect(h.region(truncated).proof).toBeUndefined();
    expect(h.region(wire).proof).toBeUndefined();
    expect(h.region(duplicate).proof).toBeDefined();
  }));
  test('protects actual existing edits, accumulated edits and restored targets', () => fixture(h => {
    const [a] = h.turn([{}]); const [b] = h.turn([{}]);
    h.manager.appendContextEdit(a, { content: [{ type: 'text', text: 'external edit' }] }); h.refresh();
    h.event.entries = [{ type: 'context_edit', targetId: b, replacement: { content: [{ type: 'text', text: 'draft' }] } }];
    expect(h.region(a).edited).toBe(true); expect(h.region(b).edited).toBe(true);
    expect(h.snapshot({ anchors: [], restoredIds: new Set([b]) }).regions.find(r => r.id === b)?.restored).toBe(true);
  }));
  test('compaction drafts and invalid current persistence skip the whole snapshot', () => fixture(h => {
    h.turn([{}]); h.event.entries = [{ type: 'compaction', summary: 'checkpoint', firstKeptEntryId: null }];
    expect(h.snapshot().valid).toBe(false);
    h.event.entries = []; h.event.toolResultEntryIds = ['missing']; expect(h.snapshot().valid).toBe(false);
  }));
  test('duplicate result IDs and incomplete exchanges are never eligible', () => fixture(h => {
    const [a] = h.turn([{}]);
    h.event.context.contextEntries.push(h.event.context.contextEntries.find(p => p.sourceEntry.id === a)!);
    expect(h.snapshot().valid).toBe(false);
  }));
  test('bounded contiguous tail discards a split exchange rather than admitting its result', () => fixture(h => {
    const [a] = h.turn([{}]); const [b] = h.turn([{}]); h.turn();
    const snapshot = h.snapshot(undefined, { maxScanEntries: 2 });
    expect(snapshot.valid).toBe(true);
    expect(snapshot.regions.some(r => r.id === a || r.id === b)).toBe(false);
    expect(snapshot.regions.length).toBe(1);
    expect(h.snapshot(undefined, { maxScanBytes: 1 }).valid).toBe(false);
  }));
  test('fixed anchors have a separate finite verification budget and retain external ownership', () => fixture(h => {
    const [a] = h.turn([{}]); const [b] = h.turn([{}]); h.turn();
    const anchors = [{ targetId: a, anchorId: b, originalText: 'historical source\n' }];
    expect(h.snapshot({ anchors }).anchors).toEqual(anchors);
    expect(h.snapshot({ anchors }, { maxScanEntries: 1 }).valid).toBe(false);
    expect(h.snapshot({ anchors: [{ ...anchors[0], anchorId: 'missing' }] }).valid).toBe(false);
  }));
  test('historical fixed Anchor IDs protect without an absent target or invented edit state', () => fixture(h => {
    const text = 'retained historical source\n'.repeat(100);
    const [anchor] = h.turn([{ text }]); h.turn([{ text }]);
    const independentText = 'independent source\n'.repeat(100);
    const [independent] = h.turn([{ text: independentText }]); h.turn([{ text: independentText }]); h.turn();
    const options = { protectRecentTokens: 0, protectRecentExecutionTurns: 0, minRegionTokens: 1, minSavingsTokens: 1, targetSavingsTokens: 8000, maxEditsPerBoundary: 16, maxScanEntries: 2000, maxScanBytes: 8388608 };
    const unprotected = planShake(h.snapshot(), options, 'fixture-batch');
    expect(unprotected.edits.some(edit => edit.targetId === anchor)).toBe(true);
    const protectedAnchorIds = new Set([anchor]);
    const snapshot = h.snapshot({ anchors: [], protectedAnchorIds });
    expect(snapshot.valid).toBe(true);
    expect(snapshot.regions.find(region => region.id === anchor)).toMatchObject({ edited: false, restored: false });
    expect(planShake(snapshot, options, 'fixture-batch').edits.map(edit => edit.targetId)).toEqual([independent]);
    expect(validatePlan(snapshot, unprotected, options)).toBe(false);
    expect(h.snapshot({ anchors: [], protectedAnchorIds: new Set(Array.from({ length: 2001 }, (_, n) => `anchor-${n}`)) }).valid).toBe(false);
    expect(h.snapshot({ anchors: [], protectedAnchorIds: new Set(['x'.repeat(1024)]) }, { maxScanBytes: 1000 }).valid).toBe(false);
  }));
  test('observed provenance is discarded across session switches and explicit reset', () => fixture(h => {
    const [a] = h.turn([{}]); h.tracker.reset(); expect(h.region(a).proof).toBeUndefined();
    h.turn([{}]); h.manager = SessionManager.inMemory(h.cwd); h.turn([{ observe: false }]);
    expect(h.snapshot().regions.filter(r => r.proof).length).toBe(0);
  }));
  test('cwd changes establish a new epoch even after returning to the original directory', () => fixture(h => {
    const [a] = h.turn([{}]);
    const other = join(h.cwd, 'other'); mkdirSync(other); writeFileSync(join(other, 'source.ts'), 'other');
    const call: ToolCallEvent = { type: 'tool_call', toolName: 'read', toolCallId: 'cwd-change', input: { path: 'source.ts' } };
    h.tracker.observeToolCall(call, tools(), { cwd: other, sessionManager: h.manager });
    const [b] = h.turn([{}]);
    expect(h.region(a).proof?.epoch).not.toBe(h.region(b).proof?.epoch);
  }));
  test('one untrusted parallel read blocks the entire exchange proof', () => fixture(h => {
    const [a, b] = h.turn([{}, { builtin: false }]);
    expect(h.region(a).proof).toBeUndefined(); expect(h.region(b).proof).toBeUndefined();
  }));
  test('independent metadata and argument edits by later handlers do not acquire provenance', () => fixture(h => {
    const [a] = h.turn([{}]);
    const source = h.manager.getEntry(h.event.messageEntryId)!;
    if (source.type !== 'message' || source.message.role !== 'assistant') throw Error('fixture');
    const call = source.message.content.find(block => block.type === 'toolCall');
    if (!call || call.type !== 'toolCall') throw Error('fixture');
    call.arguments = { path: 'source.ts', offset: 5 };
    expect(h.region(a).proof).toBeUndefined();
  }));
  test('tool result observers cannot infer call order from completion order', () => fixture(h => {
    const call = { type: 'tool_result' as const, toolName: 'read', toolCallId: 'result-only', input: { path: 'source.ts' }, content: [{ type: 'text' as const, text: 'historical source\n' }], details: undefined, isError: false };
    h.tracker.observeToolResult(call, tools(), h.ctx);
    const [id] = h.turn([{ observe: false }]);
    expect(h.region(id).proof).toBeUndefined();
  }));
  test('the real core consumer plans only an earlier verified duplicate', () => fixture(h => {
    const text = 'export const stable = "historical";\n'.repeat(200);
    const [a] = h.turn([{ text }]); const [b] = h.turn([{ text }]); h.turn(); h.turn(); h.turn();
    const plan = planShake(h.snapshot(), { protectRecentTokens: 1, protectRecentExecutionTurns: 1, minRegionTokens: 1, minSavingsTokens: 1, targetSavingsTokens: 8000, maxEditsPerBoundary: 16, maxScanEntries: 2000, maxScanBytes: 8388608 }, 'fixture-batch');
    expect(plan.reason).toBe('planned'); expect(plan.edits.map(edit => [edit.targetId, edit.anchorId])).toEqual([[a, b]]);
  }));
  test('unknown persisted wire metadata prevents trust even when content matches', () => fixture(h => {
    const [a] = h.turn([{}]);
    const entry = h.manager.getEntry(a)!;
    if (entry.type !== 'message' || entry.message.role !== 'toolResult') throw Error('fixture');
    Object.assign(entry.message, { futureWireBody: 'independent model evidence' });
    h.refresh();
    expect(h.region(a).proof).toBeUndefined();
  }));
  test('an edited assistant call protects its entire exchange', () => fixture(h => {
    const [a] = h.turn([{}]); const assistantId = h.event.messageEntryId;
    h.manager.appendContextEdit(assistantId, { content: [{ type: 'text', text: 'edited call' }] }); h.refresh();
    expect(h.region(a).proof).toBeUndefined(); expect(h.region(a).completed).toBe(false);
  }));
  test('same-batch duplicate calls never become an independent anchor for each other', () => fixture(h => {
    const [a, b] = h.turn([{}, {}]); h.turn();
    expect(h.region(a).proof).toBeDefined(); expect(h.region(b).proof).toBeDefined();
    expect(h.region(a).batch).toBe(h.region(b).batch);
  }));
  test('observed reused call identity remains unsafe after old exchange leaves scan window', () => fixture(h => {
    h.turn([{}]);
    for (let i = 0; i < 10; i++) h.turn();
    h.next = 0;
    const [reused] = h.turn([{}]);
    h.turn();
    const region = h.snapshot(undefined, { maxScanEntries: 4 }).regions.find(region => region.id === reused);
    expect(region?.proof).toBeUndefined();
  }));
  test('reused toolCallId across persisted turns protects both ambiguous exchanges', () => fixture(h => {
    const [a] = h.turn([{}]); h.next = 0; const [b] = h.turn([{}]); h.turn();
    expect(h.region(a).proof).toBeUndefined(); expect(h.region(b).proof).toBeUndefined();
  }));
  test.each(['edit', 'write', 'bash', 'unknown'])('successful %s also breaks file epochs', name => fixture(h => {
    const [a] = h.turn([{}]); h.turn([{ name }]); const [b] = h.turn([{}]);
    expect(h.region(a).proof?.epoch).not.toBe(h.region(b).proof?.epoch);
  }));
  test('incomplete historical exchange is retained but protected', () => fixture(h => {
    const [a, b] = h.turn([{}, {}]); h.turn();
    h.event.context.contextEntries = h.event.context.contextEntries.filter(item => item.sourceEntry.id !== b);
    expect(h.region(a).completed).toBe(false); expect(h.region(a).proof).toBeUndefined();
  }));
  test('pending messages and failed outcomes do not produce writable snapshots', () => fixture(h => {
    h.turn([{}]); h.event.outcome = 'aborted'; expect(h.snapshot().valid).toBe(false);
    h.event.outcome = 'error'; expect(h.snapshot().valid).toBe(false);
    h.event.outcome = 'completed'; h.event.context.pendingMessages = [assistant()]; expect(h.snapshot().valid).toBe(false);
  }));
  test('snapshot leaves public host events and current originals unchanged', () => fixture(h => {
    h.turn([{}]); const event = JSON.stringify(h.event); const branch = JSON.stringify(h.manager.getBranch());
    h.snapshot(); h.snapshot();
    expect(JSON.stringify(h.event)).toBe(event); expect(JSON.stringify(h.manager.getBranch())).toBe(branch);
  }));
  test('an oversized newest exchange is skipped without scanning earlier candidates', () => fixture(h => {
    h.turn([{}]); h.turn([{ text: 'x'.repeat(8192) }]);
    expect(h.snapshot(undefined, { maxScanBytes: 1024 }).valid).toBe(false);
  }));
  test('projection omission never injects checkpoint-external historical messages', () => fixture(h => {
    const [a] = h.turn([{}]); h.turn([{}]);
    h.event.context.contextEntries = h.event.context.contextEntries.filter(p => p.sourceEntry.id !== a);
    expect(h.snapshot().regions.some(r => r.id === a)).toBe(false);
  }));
});
