import { createHash } from 'node:crypto';
import { estimateTokens, isWellFormed } from './estimate.ts';
import { boundedRegions } from './regions.ts';
import { protectedIds } from './protection.ts';
import type { Snapshot, PlanOptions, ShakePlan, Region } from './types.ts';

export function validatePlan(snapshot: Snapshot, plan: ShakePlan, options: PlanOptions): boolean {
  if (!snapshot.valid || plan.edits.length > options.maxEditsPerBoundary) return false;
  const regions = boundedRegions(snapshot.regions, options);
  const index = new Map(regions.map((region, order) => [region.id, { region, order }]));
  if (index.size !== regions.length) return false;
  const protection = protectedIds(regions, options);
  const targets = new Set<string>();
  const anchors = new Set([...snapshot.anchors.map((anchor) => anchor.anchorId), ...(snapshot.protectedAnchorIds ?? [])]);
  let savings = 0;
  const safe = (region: Region): boolean => region.role === 'toolResult' && region.tool === 'read' && region.singleText && !region.error && !region.protectedDocument && !region.current && region.completed && !region.edited && !region.restored && region.proof?.contract === 'builtin:read' && region.proof.complete && region.proof.reliablePath && isWellFormed(region.text);
  for (const dependency of snapshot.anchors) {
    const anchor = index.get(dependency.anchorId)?.region ?? snapshot.regions.find((region) => region.id === dependency.anchorId);
    if (!anchor || anchor.role !== 'toolResult' || !anchor.singleText || anchor.error || !anchor.completed || anchor.edited || !isWellFormed(anchor.text) || anchor.text !== dependency.originalText) return false;
  }
  const proofKey = (region: Region): string => {
    const proof = region.proof;
    return JSON.stringify(proof ? [proof.contract, proof.cwd, proof.path, proof.argsKey, proof.epoch, proof.metadataKey, proof.complete, proof.reliablePath] : null);
  };
  const latestByProof = new Map<string, string>();
  for (const region of regions) if (safe(region)) {
    latestByProof.set(JSON.stringify([proofKey(region), createHash('sha256').update(region.text).digest('hex')]), region.id);
  }
  for (const edit of plan.edits) {
    const target = index.get(edit.targetId);
    const anchor = index.get(edit.anchorId);
    if (!target || !anchor || targets.has(edit.targetId) || protection.has(edit.targetId) || anchors.has(edit.targetId)) return false;
    if (!safe(target.region) || !safe(anchor.region) || target.order >= anchor.order || target.region.turn >= anchor.region.turn || target.region.batch === anchor.region.batch || target.region.text !== anchor.region.text) return false;
    if (proofKey(target.region) !== proofKey(anchor.region)) return false;
    if (estimateTokens(target.region.text) < options.minRegionTokens) return false;
    const latestKey = JSON.stringify([proofKey(anchor.region), edit.originalHash]);
    if (latestByProof.get(latestKey) !== anchor.region.id) return false;
    if (createHash('sha256').update(target.region.text).digest('hex') !== edit.originalHash || !edit.replacement) return false;
    const prefix = `[pi-context: duplicate read reduced; historical snapshot in entry ${edit.anchorId}, complete at reduction time; native compaction may omit original text; original ${edit.targetId}; batch `;
    const suffix = `; authorization required; recover via context_recover(entryId="${edit.targetId}")]`;
    if (!edit.replacement.startsWith(prefix) || !edit.replacement.endsWith(suffix)) return false;
    const batch = edit.replacement.slice(prefix.length, edit.replacement.length - suffix.length);
    if (!batch || /[\r\n\[\]]/u.test(batch)) return false;
    const actual = estimateTokens(target.region.text) - estimateTokens(edit.replacement);
    if (actual <= 0 || actual !== edit.savings) return false;
    savings += actual;
    targets.add(edit.targetId);
  }
  for (const edit of plan.edits) if (targets.has(edit.anchorId)) return false;
  return savings === plan.estimatedSavings && (plan.edits.length === 0 || savings >= options.minSavingsTokens);
}
