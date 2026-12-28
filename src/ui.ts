import type { JournalResult, ReconciledBatch } from './integration/journal.ts';
import type { ShakePlan } from './core/types.ts';

export const SHAKE_NOTICE_TYPE = 'pi-context.shake.v1';

export interface ShakeNoticeData {
  readonly schemaVersion: 1;
  readonly batchId: string;
  readonly kind: 'shake' | 'restore';
  readonly state: 'Applied' | 'Partial' | 'Restored';
  readonly source: 'auto' | 'manual';
  readonly regions: number;
  readonly plannedRegions: number;
  readonly estimatedSavings: number;
}

export interface NoticeComponent {
  render(width: number): readonly string[];
  invalidate(): void;
}

interface NoticeStyle {
  fg(color: 'accent' | 'success' | 'muted' | 'dim', text: string): string;
}

export function parseShakeNotice(value: unknown): ShakeNoticeData | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
  const data = value as Record<string, unknown>;
  if (data.schemaVersion !== 1 || typeof data.batchId !== 'string' || !data.batchId.length
    || (data.kind !== 'shake' && data.kind !== 'restore')
    || !['Applied', 'Partial', 'Restored'].includes(data.state as string)
    || (data.source !== 'auto' && data.source !== 'manual')
    || typeof data.regions !== 'number' || !Number.isInteger(data.regions) || data.regions < 1
    || typeof data.plannedRegions !== 'number' || !Number.isInteger(data.plannedRegions) || data.plannedRegions < data.regions
    || typeof data.estimatedSavings !== 'number' || !Number.isFinite(data.estimatedSavings)) return;
  if (data.kind === 'restore' && data.state !== 'Restored') return;
  if (data.kind === 'shake' && (data.state === 'Restored' || data.estimatedSavings <= 0)) return;
  return data as unknown as ShakeNoticeData;
}

function formatTokenCount(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(value);
}

export function formatShakeNotice(data: ShakeNoticeData): string {
  const title = data.kind === 'restore' ? 'Restored' : data.state === 'Partial' ? 'Partially shaken' : 'Shaken';
  const regions = data.state === 'Partial' ? `${data.regions}/${data.plannedRegions}` : String(data.regions);
  const suffix = `${regions} region${data.regions === 1 && data.plannedRegions === 1 ? '' : 's'}`;
  if (data.kind === 'restore') return `${title} · estimated increase ${formatTokenCount(Math.abs(data.estimatedSavings))} tokens · ${suffix}`;
  return `${title} · estimated −${formatTokenCount(Math.max(0, data.estimatedSavings))} tokens · ${suffix}`;
}

export function renderShakeNotice(data: unknown, expanded: boolean, style: NoticeStyle): NoticeComponent {
  const parsed = parseShakeNotice(data);
  if (!parsed) return { render: () => [], invalidate: () => {} };
  const plain = formatShakeNotice(parsed);
  const help = expanded ? `batch ${parsed.batchId} · ${parsed.source}` : undefined;
  return {
    render(width: number): readonly string[] {
      const limit = Math.max(1, width);
      const lines = [style.fg(parsed.kind === 'restore' ? 'success' : 'accent', [...plain].slice(0, limit).join(''))];
      if (help && limit > 2) lines.push(style.fg('muted', [...help].slice(0, limit).join('')));
      return lines;
    },
    invalidate: () => {},
  };
}

export function pendingShakeNotices(journal: JournalResult, branch: readonly { type: string; customType?: string; data?: unknown }[]): ShakeNoticeData[] {
  if (journal.conflicts.length) return [];
  const shown = new Set<string>();
  for (const entry of branch) {
    if (entry.type !== 'custom' || entry.customType !== SHAKE_NOTICE_TYPE) continue;
    const parsed = parseShakeNotice(entry.data);
    if (parsed) shown.add(parsed.batchId);
  }
  const notices: ShakeNoticeData[] = [];
  for (const batch of journal.batches) {
    if (shown.has(batch.batchId)) continue;
    const notice = noticeForBatch(batch);
    if (notice) notices.push(notice);
  }
  return notices;
}

function noticeForBatch(batch: ReconciledBatch): ShakeNoticeData | undefined {
  if (batch.kind === 'shake' && (batch.state === 'Applied' || batch.state === 'Partial')) {
    const applied = batch.targets.filter(target => target.state === 'Applied');
    if (!applied.length) return;
    return { schemaVersion: 1, batchId: batch.batchId, kind: 'shake', state: batch.state, source: batch.requestId?.startsWith('auto:') ? 'auto' : 'manual', regions: applied.length, plannedRegions: batch.targets.length, estimatedSavings: applied.reduce((sum, target) => sum + target.estimatedSavings, 0) };
  }
  if (batch.kind === 'restore' && batch.state === 'Restored') {
    return { schemaVersion: 1, batchId: batch.batchId, kind: 'restore', state: 'Restored', source: 'manual', regions: batch.targets.length, plannedRegions: batch.targets.length, estimatedSavings: batch.targets.reduce((sum, target) => sum + target.estimatedSavings, 0) };
  }
}

export function contextStatus(mode: string, journal: JournalResult, pending: string, restores: number, preview?: ShakePlan, manualReason?: string, restoreReason?: string): string {
  const savings = journal.owned.reduce((total, entry) => total + entry.estimatedSavings, 0);
  const summaryOnly = journal.historicalReferences.filter((reference) => !reference.anchorVisible).length;
  const batches = journal.batches.filter(batch => batch.state !== 'Applied' && batch.state !== 'Restored' || batch.missingFinalize).map(batch => `${batch.batchId}: ${batch.state}${batch.missingFinalize ? ' missingFinalize' : ''}`);
  return `pi-context · ${mode} · ${summaryOnly} summary-only historical references (recovery authorization required) · ${journal.owned.length} verified edits · estimated ${savings} tokens reduced · ${preview?.edits.length ?? 0} candidates (${preview?.reason ?? 'invalid_snapshot'}; estimated ${preview?.estimatedSavings ?? 0} tokens) · manual ${pending}${manualReason ? ` (${manualReason})` : ''} · ${restores} restore pending${restoreReason ? ` (${restoreReason})` : ''}${batches.length ? ` · batches ${batches.join(', ')}` : ''}${journal.conflicts.length ? ` · ${journal.conflicts.join(', ')}` : ''}`;
}
