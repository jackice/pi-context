import { createHash, randomUUID } from 'node:crypto';

export interface HostEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly message?: unknown;
  readonly replacement?: unknown;
  readonly customType?: string;
  readonly targetId?: string;
  readonly data?: unknown;
}
export interface PrepareTarget {
  readonly targetId: string;
  readonly originalHash: string;
  readonly beforeHash: string;
  readonly replacementHash: string;
  readonly strategy: 'R1' | 'R2' | 'restore';
  readonly anchorId: string | null;
  readonly anchorHash: string | null;
  readonly estimatedSavings: number;
  readonly role: 'toolResult';
}
export interface PrepareData {
  readonly schemaVersion: 1;
  readonly batchId: string;
  readonly kind: 'shake' | 'restore';
  readonly requestId: string | null;
  readonly targets: readonly PrepareTarget[];
}
export interface FinalizeData { readonly batchId: string; readonly plannedCount: number }
export interface BatchTargetInput {
  readonly targetId: string;
  readonly originalText: string;
  readonly beforeText: string;
  readonly replacement: string;
  readonly strategy: PrepareTarget['strategy'];
  readonly anchorId: string | null;
  readonly anchorHash: string | null;
  readonly estimatedSavings: number;
  readonly role: 'toolResult';
}
export interface BatchInput {
  readonly batchId?: string;
  readonly kind: PrepareData['kind'];
  readonly requestId: string | null;
  readonly targets: readonly BatchTargetInput[];
  readonly maxEditsPerBoundary?: number;
}
export interface EditDraft {
  readonly type: 'context_edit';
  readonly targetId: string;
  readonly replacement: { readonly content: readonly [{ readonly type: 'text'; readonly text: string }] };
}
export interface JournalBatch {
  readonly batchId: string;
  readonly prepareDraft: { readonly type: 'custom'; readonly customType: 'pi-context.prepare.v1'; readonly data: PrepareData };
  readonly edits: readonly EditDraft[];
  readonly finalizeDraft: { readonly type: 'custom'; readonly customType: 'pi-context.finalize.v1'; readonly data: FinalizeData };
}
export type TargetState = 'Prepared' | 'Applied' | 'Superseded' | 'Restored';
export interface ReconciledTarget extends PrepareTarget {
  readonly state: TargetState;
  readonly editId: string | null;
}
export interface ReconciledBatch {
  readonly batchId: string;
  readonly prepareId: string;
  readonly kind: PrepareData['kind'];
  readonly requestId: string | null;
  readonly state: TargetState | 'Partial';
  readonly missingFinalize: boolean;
  readonly targets: readonly ReconciledTarget[];
}
export interface OwnedTarget extends PrepareTarget { readonly batchId: string; readonly editId: string }
export interface HistoricalReference {
  readonly targetId: string;
  readonly anchorId: string;
  readonly anchorVisible: boolean;
}
export interface JournalResult {
  readonly batches: readonly ReconciledBatch[];
  readonly owned: readonly OwnedTarget[];
  readonly historicalReferences: readonly HistoricalReference[];
  readonly restoredTargetIds: ReadonlySet<string>;
  readonly protectedAnchorIds: ReadonlySet<string>;
  readonly conflicts: readonly ('journal_conflict' | 'anchor_conflict' | 'scan_budget_exceeded')[];
  readonly canWrite: boolean;
}

const MAX_PREPARE_BYTES = 64 * 1024;
const MAX_SCAN_ENTRIES = 2000;
const MAX_SCAN_BYTES = 8 * 1024 * 1024;
const MAX_SCAN_PARTS = 64 * 1024;

// Inspect structure without serialization or copying history. Bound empty parts,
// nesting and keys too: a byte-only budget does not bound empty object graphs.
export function withinScanBudget(value: unknown, maxBytes: number): boolean {
  let bytes = 0;
  let parts = MAX_SCAN_PARTS;
  function charge(text: string): boolean {
    if (text.length > maxBytes - bytes) return false;
    bytes += Buffer.byteLength(text, 'utf8');
    return bytes <= maxBytes;
  }
  function visit(item: unknown, depth: number): boolean {
    if (--parts < 0 || depth > 64) return false;
    if (typeof item === 'string') return charge(item);
    if (item === null || typeof item !== 'object') return true;
    if (Array.isArray(item)) {
      if (item.length > parts) return false;
      for (const child of item) if (!visit(child, depth + 1)) return false;
    } else {
      for (const key in item) {
        if (!Object.hasOwn(item, key)) continue;
        if (!charge(key) || !visit((item as Record<string, unknown>)[key], depth + 1)) return false;
      }
    }
    return true;
  }
  return visit(value, 0);
}
const MAX_PROJECTION_ENTRIES = 2000;
const MAX_PROJECTION_PARTS = 2000;
const MAX_PROJECTION_BYTES = 8 * 1024 * 1024;
const MAX_PROJECTION_MATCH_WORK = 16 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const PREPARE = 'pi-context.prepare.v1';
const FINALIZE = 'pi-context.finalize.v1';
const TARGET_KEYS = ['targetId', 'originalHash', 'beforeHash', 'replacementHash', 'strategy', 'anchorId', 'anchorHash', 'estimatedSavings', 'role'];

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}
export function validText(value: unknown): value is string {
  return typeof value === 'string' && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
}
function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
function singleText(message: unknown): string | undefined {
  if (!record(message) || !Array.isArray(message.content) || message.content.length !== 1) return;
  const block: unknown = message.content[0];
  if (record(block) && exactKeys(block, ['type', 'text']) && block.type === 'text' && validText(block.text)) return block.text;
}

export function parsePrepare(value: unknown): PrepareData | undefined {
  if (!record(value) || !exactKeys(value, ['schemaVersion', 'batchId', 'kind', 'requestId', 'targets']) || value.schemaVersion !== 1
    || typeof value.batchId !== 'string' || !UUID.test(value.batchId) || (value.kind !== 'shake' && value.kind !== 'restore')
    || (value.requestId !== null && (typeof value.requestId !== 'string' || !value.requestId.length))
    || !Array.isArray(value.targets) || value.targets.length < 1 || value.targets.length > 64) return;
  const ids = new Set<string>();
  for (const target of value.targets as readonly unknown[]) {
    if (!record(target) || !exactKeys(target, TARGET_KEYS) || typeof target.targetId !== 'string' || !target.targetId.length || ids.has(target.targetId)
      || target.role !== 'toolResult' || typeof target.estimatedSavings !== 'number' || !Number.isFinite(target.estimatedSavings)) return;
    ids.add(target.targetId);
    for (const key of ['originalHash', 'beforeHash', 'replacementHash'] as const) if (typeof target[key] !== 'string' || !HASH.test(target[key])) return;
    if (value.kind === 'restore') {
      if (target.strategy !== 'restore' || target.anchorId !== null || target.anchorHash !== null || target.replacementHash !== target.originalHash || target.estimatedSavings >= 0) return;
    } else {
      if ((target.strategy !== 'R1' && target.strategy !== 'R2') || target.beforeHash !== target.originalHash || target.replacementHash === target.originalHash || target.estimatedSavings <= 0) return;
      if (target.strategy === 'R1') {
        if (typeof target.anchorId !== 'string' || !target.anchorId.length || target.anchorId === target.targetId || typeof target.anchorHash !== 'string' || !HASH.test(target.anchorHash) || target.anchorHash !== target.originalHash) return;
      } else if (target.anchorId !== null || target.anchorHash !== null) return;
    }
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_PREPARE_BYTES) return;
  return value as unknown as PrepareData;
}

export function parseFinalize(value: unknown): FinalizeData | undefined {
  if (!record(value) || !exactKeys(value, ['batchId', 'plannedCount']) || typeof value.batchId !== 'string' || !UUID.test(value.batchId)
    || typeof value.plannedCount !== 'number' || !Number.isInteger(value.plannedCount) || value.plannedCount < 1 || value.plannedCount > 64) return;
  return value as unknown as FinalizeData;
}

export function buildBatch(input: BatchInput): JournalBatch | undefined {
  const limit = input.maxEditsPerBoundary ?? 16;
  if (!Number.isInteger(limit) || limit < 1 || limit > 64) return;
  const batchId = input.batchId ?? randomUUID();
  if (!UUID.test(batchId)) return;
  const targets: PrepareTarget[] = [];
  const edits: EditDraft[] = [];
  const ids = new Set<string>();
  const data: PrepareData = { schemaVersion: 1, batchId, kind: input.kind, requestId: input.requestId, targets };
  for (const candidate of input.targets) {
    if (edits.length === limit) break;
    if (ids.has(candidate.targetId) || !validText(candidate.originalText) || !validText(candidate.beforeText) || !validText(candidate.replacement) || !candidate.replacement.length) return;
    ids.add(candidate.targetId);
    const target: PrepareTarget = { targetId: candidate.targetId, originalHash: textHash(candidate.originalText), beforeHash: textHash(candidate.beforeText), replacementHash: textHash(candidate.replacement), strategy: candidate.strategy, anchorId: candidate.anchorId, anchorHash: candidate.anchorHash, estimatedSavings: candidate.estimatedSavings, role: candidate.role };
    targets.push(target);
    if (Buffer.byteLength(JSON.stringify(data), 'utf8') > MAX_PREPARE_BYTES) {
      targets.pop();
      if (Buffer.byteLength(JSON.stringify({ ...data, targets: [target] }), 'utf8') > MAX_PREPARE_BYTES) continue;
      break;
    }
    if (!parsePrepare(data)) return;
    edits.push({ type: 'context_edit', targetId: target.targetId, replacement: { content: [{ type: 'text', text: candidate.replacement }] } });
  }
  if (!edits.length) return;
  return { batchId, prepareDraft: { type: 'custom', customType: PREPARE, data }, edits, finalizeDraft: { type: 'custom', customType: FINALIZE, data: { batchId, plannedCount: targets.length } } };
}

interface Interval {
  readonly data: PrepareData;
  readonly entry: HostEntry;
  readonly start: number;
  end: number;
  finalized: boolean;
  invalid: boolean;
}
interface MutableTarget extends PrepareTarget { state: TargetState; editId: string | null }
interface MutableBatch {
  batchId: string;
  prepareId: string;
  kind: PrepareData['kind'];
  requestId: string | null;
  state: TargetState | 'Partial';
  missingFinalize: boolean;
  targets: MutableTarget[];
}

export function reconcile(branch: readonly HostEntry[], options: {
  readonly maxScanEntries?: number;
  readonly maxScanBytes?: number;
  readonly visibleTargetIds?: ReadonlySet<string>;
  readonly projectionEntries?: readonly { readonly sourceEntry: { readonly id: string; readonly type: string }; readonly messages: readonly unknown[] }[];
} = {}): JournalResult {
  const maxEntries = options.maxScanEntries ?? MAX_SCAN_ENTRIES;
  const maxBytes = options.maxScanBytes ?? MAX_SCAN_BYTES;
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1
    || branch.length > maxEntries || !withinScanBudget(branch, maxBytes)) {
    return { batches: [], owned: [], historicalReferences: [], restoredTargetIds: new Set(), protectedAnchorIds: new Set(), conflicts: ['scan_budget_exceeded'], canWrite: false };
  }
  const conflicts = new Set<'journal_conflict' | 'anchor_conflict' | 'scan_budget_exceeded'>();
  const originals = new Map<string, { entry: HostEntry; index: number; hash: string }>();
  const entryIds = new Set<string>();
  const editsByTarget = new Map<string, { entry: HostEntry; index: number }[]>();
  const intervals: Interval[] = [];
  const byBatch = new Map<string, Interval>();
  const invalidBatchIds = new Set<string>();
  let active: Interval | undefined;
  let ancestryInvalid = false;
  for (let index = 0; index < branch.length; index++) {
    const entry = branch[index];
    if (!entry.id || entryIds.has(entry.id) || entry.parentId !== (index === 0 ? null : branch[index - 1].id)) ancestryInvalid = true;
    entryIds.add(entry.id);
    if (entry.type === 'message' && record(entry.message) && entry.message.role === 'toolResult') {
      // Hash lazily and at most once per raw entry in this synchronous call.
      // Unrelated tools and unknown prepare targets never need a content hash.
      let hash: string | undefined;
      originals.set(entry.id, { entry, index, get hash() {
        if (hash === undefined) {
          const text = singleText(entry.message);
          hash = text === undefined ? '' : textHash(text);
        }
        return hash;
      } });
    }
    if (entry.type === 'context_edit' && entry.targetId) {
      const list = editsByTarget.get(entry.targetId) ?? [];
      list.push({ entry, index });
      editsByTarget.set(entry.targetId, list);
    }
    if (entry.type !== 'custom') continue;
    if (entry.customType === PREPARE) {
      const data = parsePrepare(entry.data);
      if (active) active.end = index;
      if (!data) {
        conflicts.add('journal_conflict');
        if (active) active.invalid = true;
        const namedId = record(entry.data) && typeof entry.data.batchId === 'string' ? entry.data.batchId : undefined;
        if (namedId) {
          invalidBatchIds.add(namedId);
          const named = byBatch.get(namedId);
          if (named) named.invalid = true;
        }
        active = undefined;
        continue;
      }
      const interval: Interval = { data, entry, start: index, end: branch.length, finalized: false, invalid: invalidBatchIds.has(data.batchId) };
      const previous = byBatch.get(data.batchId);
      if (previous) { previous.invalid = true; interval.invalid = true; conflicts.add('journal_conflict'); }
      byBatch.set(data.batchId, interval);
      intervals.push(interval);
      active = interval;
    } else if (entry.customType === FINALIZE) {
      const data = parseFinalize(entry.data);
      if (!data || !active || data.batchId !== active.data.batchId || data.plannedCount !== active.data.targets.length) {
        conflicts.add('journal_conflict');
        if (active) { active.invalid = true; active.end = index; }
        // Remember the identity even when finalize precedes its prepare.
        const namedId = record(entry.data) && typeof entry.data.batchId === 'string' ? entry.data.batchId : undefined;
        if (namedId) {
          invalidBatchIds.add(namedId);
          const named = byBatch.get(namedId);
          if (named) named.invalid = true;
        }
        active = undefined;
      } else {
        active.end = index;
        active.finalized = true;
        active = undefined;
      }
    }
  }
  if (ancestryInvalid) conflicts.add('journal_conflict');
  const batches: MutableBatch[] = [];
  const owned = new Map<string, OwnedTarget>();
  const ownedState = new Map<string, MutableTarget>();
  const restoredTargetIds = new Set<string>();
  for (const interval of intervals) {
    const targets: MutableTarget[] = interval.data.targets.map((target) => ({ ...target, state: 'Prepared', editId: null }));
    const batch: MutableBatch = { batchId: interval.data.batchId, prepareId: interval.entry.id, kind: interval.data.kind, requestId: interval.data.requestId, state: 'Prepared', missingFinalize: !interval.finalized, targets };
    batches.push(batch);
    if (interval.invalid || ancestryInvalid) continue;
    let invalid = false;
    const matches: { target: MutableTarget; edit: HostEntry }[] = [];
    for (const target of targets) {
      const raw = originals.get(target.targetId);
      const history = editsByTarget.get(target.targetId) ?? [];
      let prior: HostEntry | undefined;
      const inInterval: HostEntry[] = [];
      for (const item of history) {
        if (item.index < interval.start) prior = item.entry;
        else if (item.index < interval.end) inInterval.push(item.entry);
      }
      const before = prior ? singleText(prior.replacement) : undefined;
      const priorOwner = owned.get(target.targetId);
      if (!raw || raw.index >= interval.start || raw.hash !== target.originalHash || (prior ? before === undefined || textHash(before) !== target.beforeHash : raw.hash !== target.beforeHash)
        || (interval.data.kind === 'shake' && (prior !== undefined || restoredTargetIds.has(target.targetId)))
        || (interval.data.kind === 'restore' && (!priorOwner || priorOwner.editId !== prior?.id || priorOwner.originalHash !== target.originalHash || priorOwner.replacementHash !== target.beforeHash))) {
        invalid = true;
        break;
      }
      if (inInterval.length > 1) { invalid = true; break; }
      if (inInterval.length === 0) continue;
      const edit = inInterval[0];
      const replacement = singleText(edit.replacement);
      if (!record(edit.replacement) || !exactKeys(edit.replacement, ['content']) || replacement === undefined || !replacement.length || textHash(replacement) !== target.replacementHash) { invalid = true; break; }
      matches.push({ target, edit });
    }
    if (invalid) { conflicts.add('journal_conflict'); continue; }
    for (const { target, edit } of matches) {
      target.editId = edit.id;
      if (interval.data.kind === 'restore') {
        target.state = 'Restored';
        const previous = ownedState.get(target.targetId);
        if (previous) previous.state = 'Restored';
        owned.delete(target.targetId);
        ownedState.delete(target.targetId);
        restoredTargetIds.add(target.targetId);
      } else {
        target.state = 'Applied';
        owned.set(target.targetId, { ...target, batchId: interval.data.batchId, editId: edit.id });
        ownedState.set(target.targetId, target);
      }
    }
  }
  // Ownership survives only while the latest actual edit is the one we verified.
  for (const [targetId, owner] of owned) {
    const history = editsByTarget.get(targetId)!;
    if (history[history.length - 1].entry.id !== owner.editId) {
      ownedState.get(targetId)!.state = 'Superseded';
      owned.delete(targetId);
    }
  }
  const projection = options.projectionEntries;
  const projectedById = projection && new Map<string, (typeof projection)[number]>();
  const projectedTexts: { text: string; bytes: number; historical: boolean }[] = [];
  let projectionValid = true;
  let projectionBytes = 0;
  let projectionParts = 0;
  let matchWork = MAX_PROJECTION_MATCH_WORK;
  function chargeText(text: string): number {
    // Length checks reject huge inputs before traversing their UTF-8 bytes.
    if (text.length > MAX_PROJECTION_BYTES - projectionBytes) { projectionValid = false; return 0; }
    const bytes = Buffer.byteLength(text, 'utf8');
    projectionBytes += bytes;
    if (projectionBytes > MAX_PROJECTION_BYTES) projectionValid = false;
    return bytes;
  }
  function addText(text: string, historical: boolean): void {
    const bytes = chargeText(text);
    if (projectionValid) projectedTexts.push({ text, bytes, historical });
  }
  function chargeMatch(work: number): boolean {
    if (work > matchWork) { conflicts.add('anchor_conflict'); projectionValid = false; return false; }
    matchWork -= work;
    return true;
  }
  // Bound collection once, including empty messages/blocks, before any owner can
  // repeatedly search it. Uninspected context is not evidence of a safe anchor.
  let hasOwnedAnchor = false;
  for (const owner of owned.values()) if (owner.anchorId) { hasOwnedAnchor = true; break; }
  if (projection && hasOwnedAnchor) {
    if (projection.length > MAX_PROJECTION_ENTRIES) projectionValid = false;
    for (let i = 0; projectionValid && i < projection.length; i++) {
      const entry = projection[i];
      chargeText(entry.sourceEntry.id);
      if (entry.messages.length > 0) projectedById!.set(entry.sourceEntry.id, entry);
      if (entry.messages.length > MAX_PROJECTION_PARTS - projectionParts) { projectionValid = false; break; }
      projectionParts += entry.messages.length;
      for (const message of entry.messages) {
        if (!projectionValid) break;
        if (!record(message)) continue;
        if (message.role === 'bashExecution') {
          if (message.excludeFromContext === true) continue;
          if (typeof message.command === 'string') addText(message.command, false);
          if (typeof message.output === 'string') addText(message.output, false);
        }
        const summary = message.role === 'compactionSummary' || message.role === 'branchSummary';
        const historical = (message.role === 'compactionSummary' && entry.sourceEntry.type === 'compaction')
          || (message.role === 'branchSummary' && entry.sourceEntry.type === 'branch_summary');
        if (summary && typeof message.summary === 'string') addText(message.summary, historical);
        if (typeof message.content === 'string') addText(message.content, historical);
        else if (Array.isArray(message.content)) {
          if (message.content.length > MAX_PROJECTION_PARTS - projectionParts) { projectionValid = false; break; }
          projectionParts += message.content.length;
          for (const block of message.content as readonly unknown[]) {
            if (!projectionValid) break;
            if (record(block) && block.type === 'text' && typeof block.text === 'string') addText(block.text, historical);
          }
        }
      }
    }
  }
  if (!projectionValid) conflicts.add('anchor_conflict');
  const visibleIds = projectedById ?? options.visibleTargetIds;
  const protectedAnchorIds = new Set<string>();
  const historicalReferences: HistoricalReference[] = [];
  for (const owner of owned.values()) {
    if (!projectionValid) break;
    if (!owner.anchorId) continue;
    let historical = false;
    if (visibleIds && !visibleIds.has(owner.targetId)) {
      // Native summaries may carry an exact verified replacement, never create
      // ownership. Ordinary prose copies retain the full live-anchor requirement.
      const replacement = singleText(editsByTarget.get(owner.targetId)!.at(-1)!.entry.replacement)!;
      let summaryCopy = false;
      let ordinaryCopy = false;
      for (const { text, bytes, historical: summary } of projectedTexts) {
        if (summary && summaryCopy) continue;
        // Charge both operands before includes, even for empty text. This bounds
        // total matching work across owners rather than only each individual scan.
        if (!chargeMatch(bytes + replacement.length + 1)) break;
        if (text.includes(replacement)) {
          if (summary) summaryCopy = true;
          else { ordinaryCopy = true; break; }
        }
      }
      if (!projectionValid) break;
      if (!summaryCopy && !ordinaryCopy) continue;
      historical = summaryCopy && !ordinaryCopy;
    }
    const anchor = originals.get(owner.anchorId);
    const raw = originals.get(owner.targetId)!;
    const projectedAnchor = projectedById?.get(owner.anchorId);
    let fullAnchorVisible = !projectedById;
    if (projectedAnchor?.messages.length === 1 && record(projectedAnchor.messages[0]) && projectedAnchor.messages[0].role === 'toolResult') {
      const text = singleText(projectedAnchor.messages[0]);
      const original = singleText(anchor?.entry.message);
      fullAnchorVisible = text !== undefined && original !== undefined && chargeMatch(text.length + original.length + 1) && text === original;
    }
    if (!projectionValid) break;
    const validAnchor = anchor && anchor.index > raw.index && anchor.index < byBatch.get(owner.batchId)!.start && anchor.hash === owner.anchorHash && (editsByTarget.get(owner.anchorId)?.length ?? 0) === 0;
    const anchorProjected = !visibleIds || visibleIds.has(owner.anchorId);
    if (!validAnchor || (anchorProjected ? !fullAnchorVisible : !historical)) conflicts.add('anchor_conflict');
    else {
      if (anchorProjected) protectedAnchorIds.add(owner.anchorId);
      if (historical) historicalReferences.push({ targetId: owner.targetId, anchorId: owner.anchorId, anchorVisible: anchorProjected });
    }
  }
  // A bounded scan that stops early cannot make any positive visibility claim.
  if (!projectionValid) {
    conflicts.add('scan_budget_exceeded');
    return { batches: [], owned: [], historicalReferences: [], restoredTargetIds: new Set(), protectedAnchorIds: new Set(), conflicts: [...conflicts], canWrite: false };
  }
  for (const batch of batches) {
    const applied = batch.targets.filter((target) => target.state === 'Applied').length;
    const restored = batch.targets.filter((target) => target.state === 'Restored').length;
    const superseded = batch.targets.filter((target) => target.state === 'Superseded').length;
    batch.state = restored === batch.targets.length ? 'Restored' : applied === batch.targets.length ? 'Applied' : superseded === batch.targets.length ? 'Superseded' : applied + restored + superseded > 0 ? 'Partial' : 'Prepared';
  }
  return { batches, owned: [...owned.values()], historicalReferences, restoredTargetIds, protectedAnchorIds, conflicts: [...conflicts], canWrite: conflicts.size === 0 };
}
