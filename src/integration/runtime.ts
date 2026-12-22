import { createHash, randomUUID } from 'node:crypto';
import type { ExtensionAPI, ExtensionContext, SessionBoundaryDraft, TurnEndEvent } from '@earendil-works/pi-coding-agent';
import { DEFAULT_CONFIG, type ContextConfig } from '../config.ts';
import { planShake } from '../core/planner.ts';
import type { ShakePlan } from '../core/types.ts';
import { buildBatch, reconcile, type JournalResult } from './journal.ts';
import { createSnapshotTracker } from './snapshot.ts';
import { createBoundaryController } from './boundary.ts';

type ProjectionEntries = TurnEndEvent['context']['contextEntries'];
type RestoreFailure = 'ownership_lost' | 'projection_unavailable' | 'scope_changed' | 'restore_unverified';

export function createRuntime(pi: Pick<ExtensionAPI, 'getAllTools'>, config: ContextConfig = DEFAULT_CONFIG) {
  const tracker = createSnapshotTracker();
  const controller = createBoundaryController();
  let mode: ContextConfig['mode'] = config.mode;
  let restoreIds: readonly string[] = [];
  let restoreScope: string | undefined;
  let restoreRequestId: string | undefined;
  let restoreBatch: string | undefined;
  let restoreSubmitted = false;
  let restoreState: 'none' | 'pending' | 'cancelled' | 'completed' | 'failed' = 'none';
  let restoreReason: RestoreFailure | undefined;
  let manualRequestId: string | undefined;
  let boundary: { messageEntryId: string; toolResultEntryIds: readonly string[]; turnIndex: number; scope: string } | undefined;
  let manualReason: string | undefined;
  const journalAt = (ctx: ExtensionContext, entries: ProjectionEntries): JournalResult => reconcile(ctx.sessionManager.getBranch(), { projectionEntries: entries, maxScanEntries: config.maxScanEntries, maxScanBytes: config.maxScanBytes });
  function restoreEligible(journal: JournalResult, entries: ProjectionEntries): readonly string[] {
    if (journal.conflicts.some(reason => reason === 'journal_conflict' || reason === 'scan_budget_exceeded')) return [];
    return journal.owned.flatMap(owner => {
      const projected = entries.filter(entry => entry.sourceEntry.id === owner.targetId);
      if (projected.length !== 1 || projected[0].messages.length !== 1) return [];
      const effective = projected[0].messages[0];
      if (effective.role !== 'toolResult' || effective.content.length !== 1 || effective.content[0].type !== 'text' || createHash('sha256').update(effective.content[0].text).digest('hex') !== owner.replacementHash) return [];
      return [owner.targetId];
    });
  }
  function reconcileRequests(journal: JournalResult, entries: ProjectionEntries, scope: string): void {
    // An incomplete scan cannot prove submission, loss of ownership, or completion.
    if (journal.conflicts.includes('scan_budget_exceeded')) return;
    const pendingBatch = controller.status().batchId;
    if (pendingBatch) {
      const batch = journal.batches.find(entry => entry.batchId === pendingBatch);
      controller.reconciled(pendingBatch, !batch ? 'missing' : batch.state === 'Applied' ? 'applied' : batch.state === 'Partial' ? 'partial' : 'failed');
    }
    if (restoreState !== 'pending') return;
    const submitted = restoreBatch;
    const committed = journal.batches.filter(batch => batch.kind === 'restore' && batch.requestId === restoreRequestId);
    if (committed.length) restoreSubmitted = true;
    restoreIds = restoreIds.filter(id => !committed.some(batch => batch.targets.some(target => target.targetId === id && target.state === 'Restored')));
    if (restoreIds.length === 0) { restoreState = 'completed'; restoreBatch = undefined; return; }
    const eligible = new Set(restoreEligible(journal, entries));
    if (restoreScope !== scope) restoreReason = 'scope_changed';
    else if (restoreIds.some(id => !journal.owned.some(owner => owner.targetId === id))) restoreReason = 'ownership_lost';
    else if (restoreIds.some(id => !eligible.has(id))) restoreReason = 'projection_unavailable';
    else if (submitted && !journal.batches.some(batch => batch.batchId === submitted)) restoreReason = 'restore_unverified';
    if (restoreReason) { restoreIds = []; restoreState = 'failed'; }
    restoreBatch = undefined;
  }
  function makePlan(event: TurnEndEvent, ctx: ExtensionContext, journal: JournalResult, batchId: string): ShakePlan {
    const branch = ctx.sessionManager.getBranch();
    if (!journal.canWrite) return { edits: [], estimatedSavings: 0, reason: 'anchor_conflict' };
    const projectedTargetIds = new Set<string>();
    for (const entry of event.context.contextEntries) if (entry.messages.length > 0) projectedTargetIds.add(entry.sourceEntry.id);
    const anchors = journal.owned.flatMap(owner => {
      if (!owner.anchorId || !journal.protectedAnchorIds.has(owner.anchorId) || !projectedTargetIds.has(owner.targetId)) return [];
      const raw = branch.find(entry => entry.id === owner.targetId);
      if (raw?.type !== 'message' || raw.message.role !== 'toolResult' || raw.message.content.length !== 1 || raw.message.content[0].type !== 'text') return [];
      return [{ targetId: owner.targetId, anchorId: owner.anchorId, originalText: raw.message.content[0].text }];
    });
    const snapshot = tracker.snapshot(event, ctx, { anchors, protectedAnchorIds: journal.protectedAnchorIds, restoredIds: journal.restoredTargetIds }, config);
    return planShake(snapshot, { ...config, minSavingsTokens: 1 }, batchId);
  }
  return {
    tracker,
    controller,
    setManualRequestId(id: string): void { manualRequestId = id; manualReason = undefined; },
    setMode(next: ContextConfig['mode']): void { mode = next; },
    scheduleRestore(ids: readonly string[], scope: string, requestId: string = randomUUID()): void {
      restoreIds = [...ids]; restoreScope = scope; restoreRequestId = requestId; restoreBatch = undefined; restoreSubmitted = false; restoreReason = undefined; restoreState = ids.length ? 'pending' : 'none';
    },
    cancelRestore(): boolean {
      if (restoreState !== 'pending' || restoreSubmitted || restoreIds.length === 0) return false;
      restoreIds = []; restoreState = 'cancelled'; return true;
    },
    restorePending(): readonly string[] { return restoreIds; },
    restoreStatus() { return { state: restoreState, reason: restoreReason, batchId: restoreBatch, submitted: restoreSubmitted }; },
    manualReason(): string | undefined { return manualReason; },
    restoreEligible,
    preview(event: TurnEndEvent, ctx: ExtensionContext): ShakePlan { return makePlan(event, ctx, journalAt(ctx, event.context.contextEntries), randomUUID()); },
    previewCurrent(ctx: ExtensionContext): ShakePlan {
      if (!boundary || ctx.hasPendingMessages() || boundary.scope !== `${ctx.sessionManager.getSessionId()}:${ctx.cwd}`) return { edits: [], estimatedSavings: 0, reason: 'invalid_snapshot' };
      const message = ctx.sessionManager.getEntry(boundary.messageEntryId);
      if (message?.type !== 'message' || message.message.role !== 'assistant') return { edits: [], estimatedSavings: 0, reason: 'invalid_snapshot' };
      const toolResults: TurnEndEvent['toolResults'] = [];
      for (const id of boundary.toolResultEntryIds) {
        const result = ctx.sessionManager.getEntry(id);
        if (result?.type !== 'message' || result.message.role !== 'toolResult') return { edits: [], estimatedSavings: 0, reason: 'invalid_snapshot' };
        toolResults.push(result.message);
      }
      const projection = ctx.sessionManager.buildSessionProjection();
      const event: TurnEndEvent = { type: 'turn_end', turnIndex: boundary.turnIndex, messageEntryId: boundary.messageEntryId, message: message.message, toolResultEntryIds: [...boundary.toolResultEntryIds], toolResults, outcome: 'completed', entries: [], continue: false, context: { contextEntries: projection.entries, contextMessages: projection.messages, llmMessages: [], pendingMessages: [], canContinue: false } };
      return makePlan(event, ctx, journalAt(ctx, projection.entries), randomUUID());
    },
    reset(): void {
      tracker.reset(); controller.reset(); restoreIds = []; restoreScope = undefined; restoreRequestId = undefined; restoreBatch = undefined; restoreSubmitted = false; restoreState = 'none'; restoreReason = undefined; boundary = undefined; manualReason = undefined; manualRequestId = undefined;
    },
    reconcile(ctx: ExtensionContext) {
      const entries = ctx.sessionManager.buildSessionProjection().entries;
      const journal = journalAt(ctx, entries);
      reconcileRequests(journal, entries, `${ctx.sessionManager.getSessionId()}:${ctx.cwd}`);
      return journal;
    },
    onTurnEnd(event: TurnEndEvent, ctx: ExtensionContext): { entries: SessionBoundaryDraft[] } | undefined {
      const scope = `${ctx.sessionManager.getSessionId()}:${ctx.cwd}`;
      controller.switchScope(scope);
      const branch = ctx.sessionManager.getBranch();
      const journal = journalAt(ctx, event.context.contextEntries);
      reconcileRequests(journal, event.context.contextEntries, scope);
      const safe = event.outcome === 'completed' && !ctx.hasPendingMessages() && event.context.pendingMessages.length === 0 && !event.entries.some(entry => entry.type === 'compaction');
      boundary = safe ? { messageEntryId: event.messageEntryId, toolResultEntryIds: [...event.toolResultEntryIds], turnIndex: event.turnIndex, scope } : undefined;
      if (journal.conflicts.includes('journal_conflict') || journal.conflicts.includes('scan_budget_exceeded') || !safe) { manualReason = journal.conflicts[0] ?? 'invalid_snapshot'; return; }
      if (restoreIds.length > 0) {
        tracker.snapshot(event, ctx, undefined, config);
        const targets = restoreIds.flatMap(id => {
          const owner = journal.owned.find(entry => entry.targetId === id);
          const projected = event.context.contextEntries.find(entry => entry.sourceEntry.id === id);
          const raw = branch.find(entry => entry.id === id);
          const effective = projected?.messages[0];
          if (event.entries.some(draft => draft.type === 'context_edit' && draft.targetId === id)) return [];
          if (!owner || raw?.type !== 'message' || raw.message.role !== 'toolResult' || !effective || effective.role !== 'toolResult' || raw.message.content.length !== 1 || raw.message.content[0].type !== 'text' || effective.content.length !== 1 || effective.content[0].type !== 'text') return [];
          if (createHash('sha256').update(effective.content[0].text).digest('hex') !== owner.replacementHash) return [];
          return [{ targetId: id, originalText: raw.message.content[0].text, beforeText: effective.content[0].text, replacement: raw.message.content[0].text, strategy: 'restore' as const, anchorId: null, anchorHash: null, estimatedSavings: -Math.max(1, owner.estimatedSavings), role: 'toolResult' as const }];
        });
        const batch = buildBatch({ kind: 'restore', requestId: restoreRequestId!, targets, maxEditsPerBoundary: config.maxEditsPerBoundary });
        if (!batch) return;
        restoreBatch = batch.batchId;
        restoreSubmitted = true;
        return { entries: [...event.entries, batch.prepareDraft, ...batch.edits.map((edit): SessionBoundaryDraft => ({ type: 'context_edit', targetId: edit.targetId, replacement: { content: edit.replacement.content.map(block => ({ ...block })) } })), batch.finalizeDraft] };
      }
      if (mode === 'off' || !controller.canSubmit({ outcome: event.outcome, pending: false, compaction: false })) { tracker.snapshot(event, ctx, undefined, config); return; }
      if (!journal.canWrite) { manualReason = journal.conflicts[0]; return; }
      const batchId = randomUUID();
      const plan = makePlan(event, ctx, journal, batchId);
      manualReason = plan.reason;
      if (plan.edits.length === 0) {
        if (plan.reason === 'no_candidates' || plan.reason === 'below_threshold') controller.noCandidates();
        return;
      }
      const targets = plan.edits.flatMap(edit => {
        const original = branch.find(entry => entry.id === edit.targetId);
        const anchor = branch.find(entry => entry.id === edit.anchorId);
        if (original?.type !== 'message' || original.message.role !== 'toolResult' || original.message.content.length !== 1 || original.message.content[0].type !== 'text' || anchor?.type !== 'message' || anchor.message.role !== 'toolResult' || anchor.message.content.length !== 1 || anchor.message.content[0].type !== 'text') return [];
        return [{ targetId: edit.targetId, originalText: original.message.content[0].text, beforeText: original.message.content[0].text, replacement: edit.replacement, strategy: 'R1' as const, anchorId: edit.anchorId, anchorHash: createHash('sha256').update(anchor.message.content[0].text).digest('hex'), estimatedSavings: edit.savings, role: 'toolResult' as const }];
      });
      const batch = buildBatch({ kind: 'shake', requestId: manualRequestId ?? batchId, batchId, targets, maxEditsPerBoundary: config.maxEditsPerBoundary });
      if (!batch) return;
      const edits: SessionBoundaryDraft[] = batch.edits.map(edit => ({ type: 'context_edit', targetId: edit.targetId, replacement: { content: edit.replacement.content.map(block => ({ ...block })) } }));
      controller.submitted(batch.batchId);
      return { entries: [...event.entries, batch.prepareDraft, ...edits, batch.finalizeDraft] };
    },
    observeCall: (event: Parameters<typeof tracker.observeToolCall>[0], ctx: Parameters<typeof tracker.observeToolCall>[2]): void => tracker.observeToolCall(event, pi, ctx),
    observeResult: (event: Parameters<typeof tracker.observeToolResult>[0], ctx: Parameters<typeof tracker.observeToolResult>[2]): void => tracker.observeToolResult(event, pi, ctx),
  };
}
