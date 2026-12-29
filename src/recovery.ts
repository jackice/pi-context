import { createHash } from 'node:crypto';
import type { HostEntry, PrepareData } from './integration/journal.ts';
import { exactKeys, parseFinalize, parsePrepare, reconcile, record, validText, withinScanBudget } from './integration/journal.ts';
import { paginateOriginal } from './core/recovery-page.ts';
export interface RecoveryPorts {
  readonly maxScanEntries?: number;
  readonly maxScanBytes?: number;
  getState(): { sessionId: string; leafId: string | null; branch: readonly HostEntry[] };
  authorize(request: { entryId: string; startByte: number; endByte: number; originalHash: string }): Promise<boolean>;
}
const MAX_TARGETED_ENTRIES = 10000;
const MAX_TARGETED_BYTES = 32 * 1024 * 1024;
function singleText(message: unknown): string | undefined {
  if (!record(message) || !Array.isArray(message.content) || message.content.length !== 1) return undefined;
  const block: unknown = message.content[0];
  if (!record(block) || !exactKeys(block, ['type', 'text']) || block.type !== 'text' || !validText(block.text)) return undefined;
  return block.text;
}
function strictReplacementText(replacement: unknown): string | undefined {
  if (!record(replacement) || !exactKeys(replacement, ['content']) || !Array.isArray(replacement.content) || replacement.content.length !== 1) return undefined;
  const block: unknown = replacement.content[0];
  if (!record(block) || !exactKeys(block, ['type', 'text']) || block.type !== 'text' || !validText(block.text) || block.text.length === 0) return undefined;
  return block.text;
}
function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
function targetedOriginal(entryId: string, branch: readonly HostEntry[]): { text: string; hash: string } {
  if (branch.length > MAX_TARGETED_ENTRIES || !withinScanBudget(branch, MAX_TARGETED_BYTES)) throw new Error('recovery_unavailable');
  let prepare: { index: number; end: number; data: PrepareData; target: PrepareData['targets'][number] } | undefined;
  let active: { index: number; data: PrepareData; end: number } | undefined;
  let raw: { entry: HostEntry; index: number } | undefined;
  const seenIds = new Set<string>();
  const batchIds = new Set<string>();
  const edits: { entry: HostEntry; index: number }[] = [];
  for (let index = 0; index < branch.length; index++) {
    const entry = branch[index];
    if (typeof entry.id !== 'string' || entry.id.length === 0 || seenIds.has(entry.id)
      || entry.parentId !== (index === 0 ? null : branch[index - 1].id)) throw new Error('recovery_unavailable');
    seenIds.add(entry.id);
    if (entry.id === entryId) raw = { entry, index };
    if (entry.type === 'context_edit' && entry.targetId === entryId) edits.push({ entry, index });
    if (entry.type !== 'custom') continue;
    if (entry.customType === 'pi-context.prepare.v1') {
      if (active) {
        active.end = index;
        if (prepare && prepare.index === active.index) prepare.end = index;
      }
      const data = parsePrepare(entry.data);
      if (!data || batchIds.has(data.batchId)) throw new Error('recovery_unavailable');
      batchIds.add(data.batchId);
      const target = data.targets.find((item) => item.targetId === entryId);
      if (target) {
        if (prepare || data.kind !== 'shake' || target.strategy !== 'R1' || target.beforeHash !== target.originalHash) throw new Error('recovery_unavailable');
        prepare = { index, end: branch.length, data, target };
      }
      active = { index, data, end: branch.length };
    } else if (entry.customType === 'pi-context.finalize.v1') {
      const data = parseFinalize(entry.data);
      if (!data || !active || data.batchId !== active.data.batchId || data.plannedCount !== active.data.targets.length) throw new Error('recovery_unavailable');
      active.end = index;
      if (prepare && prepare.index === active.index) prepare.end = index;
      active = undefined;
    }
  }
  if (!prepare || !raw || raw.index >= prepare.index) throw new Error('recovery_unavailable');
  if (edits.some((item) => item.index < prepare.index)) throw new Error('recovery_unavailable');
  const inInterval = edits.filter((item) => item.index > prepare.index && item.index < prepare.end);
  if (inInterval.length !== 1) throw new Error('recovery_unavailable');
  const edit = inInterval[0];
  if (edits.some((item) => item.index > edit.index)) throw new Error('recovery_unavailable');
  const replacement = strictReplacementText(edit.entry.replacement);
  if (replacement === undefined || textHash(replacement) !== prepare.target.replacementHash) throw new Error('recovery_unavailable');
  const entry = raw.entry;
  if (entry.type !== 'message' || !record(entry.message) || entry.message.role !== 'toolResult') throw new Error('recovery_unavailable');
  const original = singleText(entry.message);
  if (original === undefined || textHash(original) !== prepare.target.originalHash) throw new Error('recovery_unavailable');
  return { text: original, hash: prepare.target.originalHash };
}
function originalFor(entryId: string, branch: readonly HostEntry[], budget: Pick<RecoveryPorts, 'maxScanEntries' | 'maxScanBytes'>): { text: string; hash: string } {
  const journal = reconcile(branch, budget);
  if (journal.conflicts.includes('scan_budget_exceeded')) return targetedOriginal(entryId, branch);
  // Conflicts never grant historical ownership, even on the read-only path.
  if (journal.conflicts.includes('journal_conflict')) throw new Error('recovery_unavailable');
  let originalHash: string | undefined;
  for (const batch of journal.batches) {
    if (batch.kind !== 'shake') continue;
    const recognized = batch.targets.find((target) => target.targetId === entryId && target.editId !== null && target.state !== 'Prepared');
    if (recognized) {
      originalHash = recognized.originalHash;
      break;
    }
  }
  const entry = branch.find((item) => item.id === entryId);
  if (!originalHash || !entry || entry.type !== 'message' || typeof entry.message !== 'object' || entry.message === null || !('role' in entry.message) || entry.message.role !== 'toolResult' || !('content' in entry.message) || !Array.isArray(entry.message.content) || entry.message.content.length !== 1) throw new Error('recovery_unavailable');
  const block: unknown = entry.message.content[0];
  if (typeof block !== 'object' || block === null || !('type' in block) || block.type !== 'text' || !('text' in block) || typeof block.text !== 'string') throw new Error('recovery_unavailable');
  // Reconciliation has already verified the original and actual edit hashes.
  return { text: block.text, hash: originalHash };
}
export async function recoverOwned(params: { entryId: string; cursor?: number; maxBytes?: number }, ports: RecoveryPorts) {
  if (typeof params !== 'object' || params === null || Array.isArray(params)
    || Object.keys(params).some((key) => key !== 'entryId' && key !== 'cursor' && key !== 'maxBytes')
    || typeof params.entryId !== 'string'
    || (params.cursor !== undefined && (!Number.isSafeInteger(params.cursor) || params.cursor < 0))
    || (params.maxBytes !== undefined && (!Number.isInteger(params.maxBytes) || params.maxBytes < 4 || params.maxBytes > 16384))) {
    throw new Error('invalid_recovery_request');
  }
  // Snapshot request and scope primitives; callers may reuse mutable objects.
  const { entryId, cursor, maxBytes } = params;
  const { sessionId, leafId, branch } = ports.getState();
  const budget = { maxScanEntries: ports.maxScanEntries, maxScanBytes: ports.maxScanBytes };
  const original = originalFor(entryId, branch, budget);
  const page = paginateOriginal(original.text, cursor, maxBytes);
  let permitted: boolean;
  try {
    // Authorization is caller-owned and independent for every page.
    permitted = await ports.authorize({ entryId, startByte: page.startByte, endByte: page.endByte, originalHash: original.hash });
  } catch (error) {
    // Keep only known non-content outcomes; never forward UI/host diagnostics.
    const code = error instanceof Error && (error.message === 'authorization_cancelled' || error.message === 'authorization_denied')
      ? error.message : 'authorization_unavailable';
    throw new Error(code);
  }
  if (permitted !== true) throw new Error('authorization_denied');
  const after = ports.getState();
  if (sessionId !== after.sessionId || leafId !== after.leafId) throw new Error('authorization_scope_changed');
  let verified: { text: string; hash: string };
  try {
    verified = originalFor(entryId, after.branch, budget);
  } catch {
    throw new Error('authorization_scope_changed');
  }
  if (original.hash !== verified.hash) throw new Error('authorization_scope_changed');
  return { entryId, ...page };
}
