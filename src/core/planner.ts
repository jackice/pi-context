import { createHash } from 'node:crypto';
import { estimateTokens, isWellFormed } from './estimate.ts';
import { protectedIds } from './protection.ts';
import { validatePlan } from './validate.ts';
import { boundedRegions } from './regions.ts';
import type { Snapshot, PlanOptions, ShakePlan, Region, PlannedEdit } from './types.ts';

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
const empty = (reason: ShakePlan['reason']): ShakePlan => ({ edits: [], estimatedSavings: 0, reason });
export function eligibleRead(region: Region): boolean {
  return region.role === 'toolResult' && region.tool === 'read' && region.singleText && !region.error && region.completed && !region.current && !region.protectedDocument && !region.edited && !region.restored && !!region.proof?.complete && region.proof.reliablePath && region.proof.contract === 'builtin:read' && isWellFormed(region.text);
}

export function planShake(snapshot: Snapshot, options: PlanOptions, batchId: string): ShakePlan {
  if (!snapshot.valid) return empty('invalid_snapshot');
  const byId = new Map<string, Region>();
  const regions = boundedRegions(snapshot.regions, options);
  for (const region of regions) {
    if (byId.has(region.id)) return empty('invalid_snapshot');
    byId.set(region.id, region);
  }
  const fixedAnchors = new Set<string>(snapshot.protectedAnchorIds);
  for (const dependency of snapshot.anchors) {
    const anchor = byId.get(dependency.anchorId) ?? snapshot.regions.find((region) => region.id === dependency.anchorId);
    if (!anchor || anchor.role !== 'toolResult' || !anchor.singleText || anchor.error || !anchor.completed || anchor.edited || !isWellFormed(anchor.text) || anchor.text !== dependency.originalText) return empty('anchor_conflict');
    fixedAnchors.add(anchor.id);
  }
  const protection = protectedIds(regions, options);
  const latest = new Map<string, Region>();
  const candidates: Array<PlannedEdit & { order: number }> = [];
  for (let i = regions.length - 1; i >= 0; i--) {
    const region = regions[i];
    if (!eligibleRead(region)) continue;
    const proof = region.proof!;
    const key = JSON.stringify([proof.contract, proof.cwd, proof.path, proof.argsKey, proof.epoch, proof.metadataKey, hash(region.text)]);
    const anchor = latest.get(key);
    if (!anchor) { latest.set(key, region); continue; }
    if (region.text !== anchor.text || region.batch === anchor.batch || region.turn >= anchor.turn || protection.has(region.id) || fixedAnchors.has(region.id)) continue;
    if (estimateTokens(region.text) < options.minRegionTokens) continue;
    const replacement = `[pi-context: duplicate read reduced; historical snapshot in entry ${anchor.id}, complete at reduction time; native compaction may omit original text; original ${region.id}; batch ${batchId}; authorization required; recover via context_recover(entryId="${region.id}")]`;
    const savings = estimateTokens(region.text) - estimateTokens(replacement);
    if (savings > 0) candidates.push({ targetId: region.id, anchorId: anchor.id, originalHash: hash(region.text), replacement, savings, order: i });
  }
  candidates.sort((a, b) => b.savings - a.savings || a.order - b.order || a.targetId.localeCompare(b.targetId));
  const edits: PlannedEdit[] = [];
  let estimatedSavings = 0;
  for (const { order: _order, ...edit } of candidates) {
    if (edits.length >= options.maxEditsPerBoundary || estimatedSavings >= options.targetSavingsTokens) break;
    edits.push(edit); estimatedSavings += edit.savings;
  }
  if (edits.length === 0) return empty('no_candidates');
  if (estimatedSavings < options.minSavingsTokens) return empty('below_threshold');
  const plan: ShakePlan = { edits, estimatedSavings, reason: 'planned' };
  if (!validatePlan(snapshot, plan, options)) return empty('unsafe_plan');
  return plan;
}
