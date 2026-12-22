import type { JournalResult } from './integration/journal.ts';
import type { ShakePlan } from './core/types.ts';
export function contextStatus(mode: string, journal: JournalResult, pending: string, restores: number, preview?: ShakePlan, manualReason?: string, restoreReason?: string): string {
  const savings = journal.owned.reduce((total, entry) => total + entry.estimatedSavings, 0);
  const summaryOnly = journal.historicalReferences.filter((reference) => !reference.anchorVisible).length;
  const batches = journal.batches.filter(batch => batch.state !== 'Applied' && batch.state !== 'Restored' || batch.missingFinalize).map(batch => `${batch.batchId}: ${batch.state}${batch.missingFinalize ? ' missingFinalize' : ''}`);
  return `pi-context · ${mode} · ${summaryOnly} summary-only historical references (recovery authorization required) · ${journal.owned.length} verified edits · estimated ${savings} tokens reduced · ${preview?.edits.length ?? 0} candidates (${preview?.reason ?? 'invalid_snapshot'}; estimated ${preview?.estimatedSavings ?? 0} tokens) · manual ${pending}${manualReason ? ` (${manualReason})` : ''} · ${restores} restore pending${restoreReason ? ` (${restoreReason})` : ''}${batches.length ? ` · batches ${batches.join(', ')}` : ''}${journal.conflicts.length ? ` · ${journal.conflicts.join(', ')}` : ''}`;
}
