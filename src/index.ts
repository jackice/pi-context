import { readFileSync, existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { DEFAULT_CONFIG, parseConfig } from './config.ts';
import { createRuntime } from './integration/runtime.ts';
import type { JournalResult } from './integration/journal.ts';
import { parseContextCommand, parseShakeCommand, resolveSessionIntent } from './commands.ts';
import { recoverOwned } from './recovery.ts';
import { contextStatus, pendingShakeNotices, renderShakeNotice, SHAKE_NOTICE_TYPE, type ShakeNoticeData } from './ui.ts';

function canonicalPath(value: string): string {
  try { return realpathSync(value); } catch { return path.resolve(value); }
}

export default function piContext(pi: ExtensionAPI): void {
  const configPath = path.join(getAgentDir(), 'pi-context.json');
  let config = DEFAULT_CONFIG;
  let invalidConfig = false;
  try {
    if (existsSync(configPath)) {
      const parsed = parseConfig(JSON.parse(readFileSync(configPath, 'utf8')));
      if (parsed.ok) config = parsed.config; else invalidConfig = true;
    }
  } catch { invalidConfig = true; }
  const runtime = createRuntime(pi, config);
  let mode = invalidConfig ? 'off' as const : config.mode;
  runtime.setMode(mode);
  let collision = false;
  let recordedManual: string | undefined;
  const emitShakeNotices = (ctx: ExtensionContext, journal: JournalResult): void => {
    if (ctx.mode !== 'tui') return;
    for (const notice of pendingShakeNotices(journal, ctx.sessionManager.getBranch())) pi.appendEntry<ShakeNoticeData>(SHAKE_NOTICE_TYPE, notice);
  };
  const syncIntentCompletion = (ctx: ExtensionContext): void => {
    const journal = runtime.reconcile(ctx);
    emitShakeNotices(ctx, journal);
    if (journal.conflicts.includes('scan_budget_exceeded')) return;
    const status = runtime.controller.status().manual;
    if (['applied', 'partial', 'failed', 'no-op'].includes(status) && recordedManual !== status) {
      persist('manual', status === 'failed' || status === 'partial' ? 'failed' : 'completed', status === 'failed' || status === 'partial' ? { reason: status === 'partial' ? 'partial_batch' : 'batch_unverified' } : {}); recordedManual = status;
    }
    const intent = resolveSessionIntent(ctx.sessionManager.getBranch());
    const restore = runtime.restoreStatus();
    if (intent.restore?.state === 'pending' && (restore.state === 'completed' || restore.state === 'failed')) persist('restore', restore.state, { targetIds: intent.restore.targetIds, ...(restore.reason ? { reason: restore.reason } : {}) });
  };
  const scope = (ctx: ExtensionContext): string => `${ctx.sessionManager.getSessionId()}:${ctx.cwd}`;
  const notify = (ctx: ExtensionContext, text: string, level: 'info' | 'warning' | 'error' = 'info'): void => {
    if (ctx.mode === 'tui') ctx.ui.notify(text, level);
    else console.error(JSON.stringify({ type: 'pi-context.status', text, level }));
  };
  const persist = (kind: 'manual' | 'restore' | 'mode', state: 'pending' | 'cancelled' | 'completed' | 'failed', extra: Record<string, unknown> = {}): void => pi.appendEntry('pi-context.intent.v1', { schemaVersion: 1, requestId: randomUUID(), kind, state, ...extra });
  const recovery = async (entryId: string, cursor: number | undefined, maxBytes: number | undefined, ctx: ExtensionContext, signal?: AbortSignal) => recoverOwned({ entryId, cursor, maxBytes: Math.min(maxBytes ?? config.maxRecoveryBytes, config.maxRecoveryBytes) }, {
    maxScanEntries: config.maxScanEntries,
    maxScanBytes: config.maxScanBytes,
    getState: () => ({ sessionId: ctx.sessionManager.getSessionId(), leafId: ctx.sessionManager.getLeafId(), branch: ctx.sessionManager.getBranch() }),
    authorize: async (request) => {
      if (ctx.mode !== 'tui' || !ctx.hasUI || signal?.aborted) return false;
      const decision = await ctx.ui.select(`Recover original\nEntry: ${request.entryId}\nBytes: ${request.startByte}-${request.endByte}\nSHA-256: ${request.originalHash}`, ['Deny', 'Allow once'], { signal, blockedKind: 'permission' });
      return !signal?.aborted && decision === 'Allow once';
    },
  });
  pi.registerTool({ name: 'context_recover', label: 'Recover context original', description: 'Read one authorized page of an original tool result reduced by pi-context in this active session branch.', parameters: Type.Object({ entryId: Type.String(), cursor: Type.Optional(Type.Integer({ minimum: 0 })), maxBytes: Type.Optional(Type.Integer({ minimum: 4, maximum: 16384 })) }), execute: async (_id, params, signal, _update, ctx) => {
    try { const page = await recovery(params.entryId, params.cursor, params.maxBytes, ctx, signal); return { content: [{ type: 'text', text: JSON.stringify(page) }], details: page }; }
    catch (error) { const code = error instanceof Error ? error.message : 'recovery_unavailable'; return { content: [{ type: 'text', text: code }], details: undefined, isError: true }; }
  } });
  const restoreIntents = (ctx: ExtensionContext): void => {
    runtime.reset(); recordedManual = undefined;
    const intent = resolveSessionIntent(ctx.sessionManager.getBranch());
    const restoredMode = intent.mode ?? config.mode;
    mode = invalidConfig ? 'off' : restoredMode;
    runtime.setMode(mode);
    const journal = runtime.reconcile(ctx);
    emitShakeNotices(ctx, journal);
    if (!invalidConfig && intent.manual?.state === 'pending') {
      const committed = journal.batches.find(batch => batch.requestId === intent.manual?.requestId);
      runtime.setManualRequestId(intent.manual.requestId); runtime.controller.requestManual(scope(ctx));
      if (committed) { runtime.controller.submitted(committed.batchId); runtime.reconcile(ctx); }
    }
    if (intent.restore?.state === 'pending') {
      const ids = intent.restore.targetIds ?? journal.owned.map(entry => entry.targetId);
      if (ids.length) { runtime.scheduleRestore(ids, scope(ctx), intent.restore.requestId); runtime.reconcile(ctx); }
      else if (!journal.conflicts.includes('scan_budget_exceeded')) persist('restore', 'failed', { reason: 'projection_unavailable' });
    }
  };
  pi.on('session_start', (_event, ctx) => {
    const recoveryTool = pi.getAllTools().find((tool) => tool.name === 'context_recover');
    collision = recoveryTool !== undefined && canonicalPath(recoveryTool.sourceInfo.path) !== canonicalPath(fileURLToPath(import.meta.url));
    restoreIntents(ctx);
  });
  pi.on('session_tree', (_event, ctx) => restoreIntents(ctx));
  pi.on('tool_call', (event, ctx) => runtime.observeCall(event, ctx));
  pi.on('tool_result', (event, ctx) => runtime.observeResult(event, ctx));
  pi.on('turn_end', (event, ctx) => {
    if (collision) return;
    return runtime.onTurnEnd(event, ctx);
  });
  pi.on('agent_settled', (_event, ctx) => { syncIntentCompletion(ctx); });
  if (typeof pi.registerEntryRenderer === 'function') {
    pi.registerEntryRenderer<ShakeNoticeData>(SHAKE_NOTICE_TYPE, (entry, { expanded }, theme) => renderShakeNotice(entry.data, expanded, theme));
  }
  pi.registerCommand('shake', { description: 'Preview or schedule conservative context hygiene', handler: async (args, ctx) => {
    const command = parseShakeCommand(args);
    if (!command) { notify(ctx, 'Invalid /shake arguments', 'error'); return; }
    if (command.kind === 'cancel') {
      if (!runtime.controller.status().batchId && runtime.reconcile(ctx).conflicts.includes('scan_budget_exceeded')) { notify(ctx, 'Cannot verify cancellation: scan_budget_exceeded', 'warning'); return; }
      if (runtime.controller.cancelManual()) { persist('manual', 'cancelled'); notify(ctx, 'Shake cancelled'); }
      else notify(ctx, runtime.controller.status().batchId ? 'Shake already submitted; cannot cancel' : 'No unsubmitted Shake request to cancel', 'warning');
      return;
    }
    if (command.kind === 'preview') { notify(ctx, JSON.stringify(runtime.previewCurrent(ctx))); return; }
    if (invalidConfig || collision || mode === 'off') { notify(ctx, 'New context edits disabled', 'warning'); return; }
    if (runtime.controller.requestManual(scope(ctx))) {
      recordedManual = undefined;
      const requestId = randomUUID(); runtime.setManualRequestId(requestId);
      pi.appendEntry('pi-context.intent.v1', { schemaVersion: 1, requestId, kind: 'manual', state: 'pending' });
      notify(ctx, 'Shake pending until the next safe completed execution turn');
    }
  } });
  pi.registerCommand('context', { description: 'Context status, mode, authorized recovery and scheduled restore', handler: async (args, ctx) => {
    const command = parseContextCommand(args);
    if (!command) { notify(ctx, 'Invalid /context arguments', 'error'); return; }
    if (command.kind === 'status') {
      const journal = runtime.reconcile(ctx);
      emitShakeNotices(ctx, journal);
      const intent = resolveSessionIntent(ctx.sessionManager.getBranch());
      const restore = runtime.restoreStatus();
      const auto = runtime.autoStatus();
      notify(ctx, `${contextStatus(mode, journal, runtime.controller.status().manual, runtime.restorePending().length, runtime.previewCurrent(ctx), runtime.manualReason() ?? intent.manual?.reason, restore.reason ?? intent.restore?.reason)} · auto ${auto.state}${auto.reason ? ` (${auto.reason})` : ''} · pressure ${auto.pressureRatio === undefined ? 'unknown' : `${(auto.pressureRatio * 100).toFixed(1)}%`} · cooldown ${auto.cooldownRemaining}`); return;
    }
    if (command.kind === 'mode') {
      if (collision && command.mode !== 'off') { notify(ctx, 'New context edits disabled: context_recover tool collision', 'warning'); return; }
      if (invalidConfig && command.mode !== 'off') { notify(ctx, 'Invalid global configuration: new context edits remain disabled until reload with valid configuration', 'warning'); return; }
      mode = command.mode; runtime.setMode(mode); persist('mode', 'completed', { mode }); notify(ctx, `Context mode ${mode}`); return;
    }
    if (command.kind === 'recover') { try { notify(ctx, JSON.stringify(await recovery(command.entryId, command.cursor, undefined, ctx))); } catch { notify(ctx, 'Recovery refused or unavailable', 'error'); } return; }
    if (command.kind === 'cancel') {
      if (!runtime.restoreStatus().submitted && runtime.reconcile(ctx).conflicts.includes('scan_budget_exceeded')) { notify(ctx, 'Cannot verify cancellation: scan_budget_exceeded', 'warning'); return; }
      if (runtime.cancelRestore()) { persist('restore', 'cancelled'); notify(ctx, 'Restore cancelled'); }
      else notify(ctx, runtime.restoreStatus().submitted ? 'Restore already submitted; cannot cancel' : 'No unsubmitted restore request to cancel', 'warning');
      return;
    }
    if (collision) { notify(ctx, 'Restore disabled: context_recover tool collision', 'warning'); return; }
    const journal = runtime.reconcile(ctx);
    if (runtime.restorePending().length > 0) { notify(ctx, 'A restore request is already pending; cancel it explicitly before replacing it', 'warning'); return; }
    const restorable = runtime.restoreEligible(journal, ctx.sessionManager.buildSessionProjection().entries);
    const ids = command.targetIds ?? restorable;
    const eligible = ids.filter(id => restorable.includes(id));
    if (!eligible.length || eligible.length !== ids.length) { notify(ctx, 'Restore unavailable: targets must be verified owned edits in the current projection', 'warning'); return; }
    const increase = journal.owned.filter((entry) => eligible.includes(entry.targetId)).reduce((sum, entry) => sum + entry.estimatedSavings, 0);
    const confirmedScope = scope(ctx);
    const confirmedLeaf = ctx.sessionManager.getLeafId();
    if (journal.conflicts.includes('journal_conflict') || journal.conflicts.includes('scan_budget_exceeded') || ctx.mode !== 'tui' || !await ctx.ui.confirm('Restore reduced context?', `${eligible.length} entries; estimated increase ${increase} tokens. Commit at next safe execution boundary.`)) { notify(ctx, 'Restore not scheduled'); return; }
    if (scope(ctx) !== confirmedScope || ctx.sessionManager.getLeafId() !== confirmedLeaf) { notify(ctx, 'Restore scope changed; request again', 'warning'); return; }
    if (runtime.restorePending().length > 0) { notify(ctx, 'Another restore request became pending; cancel it before replacing', 'warning'); return; }
    const requestId = randomUUID();
    runtime.scheduleRestore(eligible, confirmedScope, requestId);
    pi.appendEntry('pi-context.intent.v1', { schemaVersion: 1, requestId, kind: 'restore', state: 'pending', targetIds: eligible });
    notify(ctx, 'Restore pending at next safe completed execution turn');
  } });
}
