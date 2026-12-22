import type { HostEntry } from './integration/journal.ts';
import { reconcile } from './integration/journal.ts';
import { paginateOriginal } from './core/recovery-page.ts';
export interface RecoveryPorts {
  readonly maxScanEntries?: number;
  readonly maxScanBytes?: number;
  getState(): { sessionId: string; leafId: string | null; branch: readonly HostEntry[] };
  authorize(request: { entryId: string; startByte: number; endByte: number; originalHash: string }): Promise<boolean>;
}
function originalFor(entryId: string, branch: readonly HostEntry[], budget: Pick<RecoveryPorts, 'maxScanEntries' | 'maxScanBytes'>): { text: string; hash: string } {
  const journal = reconcile(branch, budget);
  // Conflicts never grant historical ownership, even on the read-only path.
  if (journal.conflicts.includes('journal_conflict') || journal.conflicts.includes('scan_budget_exceeded')) throw new Error('recovery_unavailable');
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
