import { createHash } from 'node:crypto';
import type { HostEntry, PrepareData } from './integration/journal.ts';
import { parseFinalize, parsePrepare, reconcile } from './integration/journal.ts';
import { paginateOriginal } from './core/recovery-page.ts';
export interface RecoveryPorts {
  readonly maxScanEntries?: number;
  readonly maxScanBytes?: number;
  getState(): { sessionId: string; leafId: string | null; branch: readonly HostEntry[] };
  authorize(request: { entryId: string; startByte: number; endByte: number; originalHash: string }): Promise<boolean>;
}
function singleText(message: unknown): string | undefined {
  if (typeof message !== 'object' || message === null || !('content' in message) || !Array.isArray(message.content) || message.content.length !== 1) return undefined;
  const block: unknown = message.content[0];
  if (typeof block !== 'object' || block === null || !('type' in block) || block.type !== 'text' || !('text' in block) || typeof block.text !== 'string') return undefined;
  return block.text;
}
function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
function targetedOriginal(entryId: string, branch: readonly HostEntry[]): { text: string; hash: string } {
  let prepare: { index: number; data: PrepareData; target: PrepareData['targets'][number] } | undefined;
  for (let index = 0; index < branch.length; index++) {
    const entry = branch[index];
    if (entry.type !== 'custom' || entry.customType !== 'pi-context.prepare.v1') continue;
    const data = parsePrepare(entry.data);
    if (!data) throw new Error('recovery_unavailable');
    const target = data.targets.find(item => item.targetId === entryId);
    if (!target) continue;
    if (prepare || data.kind !== 'shake' || target.strategy !== 'R1' || target.beforeHash !== target.originalHash) throw new Error('recovery_unavailable');
    prepare = { index, data, target };
  }
  if (!prepare) throw new Error('recovery_unavailable');
  let end = branch.length;
  for (let index = prepare.index + 1; index < branch.length; index++) {
    const entry = branch[index];
    if (entry.type === 'custom' && entry.customType === 'pi-context.prepare.v1') { end = index; break; }
    if (entry.type === 'custom' && entry.customType === 'pi-context.finalize.v1') {
      const finalize = parseFinalize(entry.data);
      if (!finalize) throw new Error('recovery_unavailable');
      if (finalize.batchId === prepare.data.batchId) { end = index; break; }
    }
  }
  let editIndex = -1;
  for (let index = prepare.index + 1; index < end; index++) {
    const entry = branch[index];
    if (entry.type !== 'context_edit' || entry.targetId !== entryId) continue;
    if (editIndex !== -1) throw new Error('recovery_unavailable');
    const replacement = singleText(entry.replacement);
    if (replacement === undefined || textHash(replacement) !== prepare.target.replacementHash) throw new Error('recovery_unavailable');
    editIndex = index;
  }
  if (editIndex === -1) throw new Error('recovery_unavailable');
  for (let index = editIndex + 1; index < branch.length; index++) {
    const entry = branch[index];
    if (entry.type === 'context_edit' && entry.targetId === entryId) throw new Error('recovery_unavailable');
  }
  const raw = branch.find(entry => entry.id === entryId);
  if (!raw || raw.type !== 'message' || typeof raw.message !== 'object' || raw.message === null || !('role' in raw.message) || raw.message.role !== 'toolResult') throw new Error('recovery_unavailable');
  const original = singleText(raw.message);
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
