import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { ExtensionAPI, ExtensionContext, SessionEntry, ToolCallEvent, ToolResultEvent, TurnEndEvent } from '@earendil-works/pi-coding-agent';
import type { AnchorDependency, ReadProof, Region, Snapshot } from '../core/types.ts';

export type SnapshotContext = Pick<ExtensionContext, 'cwd'> & {
  readonly sessionManager: Pick<ExtensionContext['sessionManager'], 'getSessionId' | 'getSessionFile' | 'getBranch' | 'getEntry'>;
};
export interface SnapshotOwnership {
  readonly anchors: readonly AnchorDependency[];
  readonly protectedAnchorIds?: ReadonlySet<string>;
  readonly restoredIds?: ReadonlySet<string>;
}
export interface SnapshotLimits {
  readonly maxScanEntries?: number;
  readonly maxScanBytes?: number;
}
export interface SnapshotTracker {
  observeToolCall(event: ToolCallEvent, pi: Pick<ExtensionAPI, 'getAllTools'>, ctx: SnapshotContext): void;
  observeToolResult(event: ToolResultEvent, pi: Pick<ExtensionAPI, 'getAllTools'>, ctx: SnapshotContext): void;
  snapshot(event: TurnEndEvent, ctx: SnapshotContext, ownership?: SnapshotOwnership, limits?: SnapshotLimits): Snapshot;
  reset(): void;
}

const MAX_ENTRIES = 2000;
const MAX_BYTES = 8 * 1024 * 1024;
const invalid = (): Snapshot => ({ valid: false, regions: [], anchors: [] });

// 元数据对象键序不影响身份；正文仍按未经规范化的字符串校验。
function canonical(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}
function hash(value: unknown): string { return createHash('sha256').update(canonical(value)).digest('hex'); }
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function singleText(content: unknown): string | undefined {
  if (!Array.isArray(content) || content.length !== 1 || !object(content[0]) || content[0].type !== 'text' || typeof content[0].text !== 'string') return undefined;
  if (Object.keys(content[0]).some(key => key !== 'type' && key !== 'text')) return undefined;
  return content[0].text;
}
function textOf(message: unknown): string {
  if (!object(message)) return '';
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content.filter(object).filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');
}
function metadata(value: Record<string, unknown>): unknown {
  return { details: value.details, usage: value.usage, isError: value.isError };
}
function wireReadOutput(content: unknown): unknown {
  if (!Array.isArray(content)) return undefined;
  if (content.length !== 1 || !object(content[0]) || content[0].type !== 'text' || typeof content[0].text !== 'string') return undefined;
  return content[0].text;
}
function trustedStructuredContent(value: unknown, content: unknown): boolean {
  // Pi ToolResultMessage 的模型可见字段仅 content；structuredContent 不参与 provider message 序列化。
  return value === undefined || value === wireReadOutput(content);
}
function resultHash(value: Record<string, unknown>): string {
  return hash({ content: value.content, metadata: metadata(value), toolName: value.toolName, toolCallId: value.toolCallId });
}
function readArgs(input: Record<string, unknown>): { path: string; key: string } | undefined {
  if (typeof input.path !== 'string' || !input.path || Object.keys(input).some(k => !['path', 'offset', 'limit'].includes(k))) return;
  const offset = input.offset ?? 1;
  if (!Number.isSafeInteger(offset) || Number(offset) < 1) return;
  if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || Number(input.limit) < 1)) return;
  return { path: input.path, key: canonical({ offset, limit: input.limit }) };
}
function protectedDocument(path: string): boolean {
  return /(?:^|[/\\_.-])(agents?|skills?|specs?|plans?|reviews?|readme|todo|instructions?|prompts?|polic(?:y|ies))(?:[/\\_.-]|$)/i.test(path);
}
// 只在公开工具事件中验证文件身份，不读取当前正文推断历史。
function safePath(cwd: string, path: string): { cwd: string; path: string; identity: string } | undefined {
  if (path.split(/[/\\]/).includes('..') || path.startsWith('~') || path.includes('\0')) return;
  try {
    const root = realpathSync(cwd);
    const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
    // 逐段拒绝符号链接；先解析完整路径会掩盖别名。
    const rel = relative(root, absolute);
    if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) return;
    let cursor = root;
    for (const part of rel.split(sep)) {
      cursor = resolve(cursor, part);
      if (lstatSync(cursor).isSymbolicLink()) return;
    }
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.nlink !== 1 || realpathSync(absolute) !== absolute) return;
    return { cwd: root, path: absolute, identity: `${stat.dev}:${stat.ino}` };
  } catch { return; } // 无法检查的文件身份不能作为可信证据。
}
function builtin(pi: Pick<ExtensionAPI, 'getAllTools'>, name: string): boolean {
  const matches = pi.getAllTools().filter(tool => tool.name === name);
  return matches.length === 1 && name === 'read' && matches[0].sourceInfo.source === 'builtin' && matches[0].sourceInfo.path === 'builtin:read';
}
interface Observation {
  readonly callId: string;
  readonly name: string;
  readonly inputHash: string;
  readonly order: number;
  readonly epoch: number;
  readonly cwd: string;
  readonly path?: string;
  readonly identity?: string;
  readonly argsKey?: string;
  readonly trusted: boolean;
  readonly result?: string;
  readonly metadataKey?: string;
}
interface PersistedObservation { readonly observed: Observation; readonly assistantId: string; }
function limit(value: number | undefined, maximum: number): number {
  return value === undefined ? maximum : Number.isSafeInteger(value) && value > 0 ? Math.min(value, maximum) : 0;
}

// 在序列化前用有界遍历拒绝超大内容，避免仅为测量复制整个历史正文。
function boundedBytes(value: unknown, budget: number): number {
  let bytes = 0;
  let nodes = 0;
  function visit(current: unknown): void {
    if (++nodes > budget || bytes > budget) { bytes = budget + 1; return; }
    if (typeof current === 'string') {
      for (let i = 0; i < current.length && bytes <= budget; i++) {
        const code = current.charCodeAt(i);
        if (code < 0x80) bytes += code < 0x20 || code === 0x22 || code === 0x5c ? 6 : 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff && i + 1 < current.length && current.charCodeAt(i + 1) >= 0xdc00 && current.charCodeAt(i + 1) <= 0xdfff) { bytes += 4; i++; }
        else bytes += 3;
      }
      bytes += 2;
    } else if (Array.isArray(current)) {
      bytes += 2;
      for (const item of current) { if (bytes > budget) break; bytes++; visit(item); }
    } else if (object(current)) {
      bytes += 2;
      for (const key in current) {
        if (bytes > budget) break;
        if (Object.hasOwn(current, key)) { visit(key); bytes += 2; visit(current[key]); }
      }
    } else bytes += 8;
  }
  visit(value);
  return bytes;
}

export function createSnapshotTracker(): SnapshotTracker {
  let scope = '';
  let cwd = '';
  let epoch = 0;
  let order = 0;
  const seenCalls = new Set<string>();
  let identityUncertain = false;
  const pending = new Map<string, Observation>();
  const persisted = new Map<string, PersistedObservation>();
  function reset(): void { scope = ''; cwd = ''; epoch = 0; order = 0; pending.clear(); persisted.clear(); seenCalls.clear(); identityUncertain = false; }
  function session(ctx: SnapshotContext, activeCallId?: string): void {
    const key = canonical([ctx.sessionManager.getSessionId(), ctx.sessionManager.getSessionFile()]);
    if (scope !== key) {
      reset(); scope = key;
      const existing = ctx.sessionManager.getBranch();
      if (existing.length > MAX_ENTRIES) identityUncertain = true;
      else {
        let latestAssistant: SessionEntry | undefined;
        for (let i = existing.length - 1; i >= 0; i--) {
          const entry = existing[i];
          if (entry.type === 'message' && entry.message.role === 'assistant') { latestAssistant = entry; break; }
        }
        for (const entry of existing) if (entry.type === 'message' && entry.message.role === 'assistant') {
          for (const block of entry.message.content) if (block.type === 'toolCall') {
            if (entry === latestAssistant && activeCallId !== undefined) continue;
            seenCalls.add(block.id);
          }
        }
      }
    }
    if (cwd !== ctx.cwd) { epoch++; cwd = ctx.cwd; }
  }
  function boundedStore<K, V>(map: Map<K, V>, key: K, value: V): void {
    map.set(key, value);
    if (map.size > MAX_ENTRIES) { const first = map.keys().next(); if (!first.done) map.delete(first.value); }
  }
  return {
    reset,
    observeToolCall(event, pi, ctx) {
      session(ctx, event.toolCallId);
      const trusted = !event.parentToolCallId && builtin(pi, event.toolName);
      if (!trusted) epoch++;
      const args = trusted ? readArgs(event.input) : undefined;
      const path = args ? safePath(ctx.cwd, args.path) : undefined;
      const previous = pending.get(event.toolCallId);
      const reused = seenCalls.has(event.toolCallId);
      if (seenCalls.size >= 10000) identityUncertain = true;
      else seenCalls.add(event.toolCallId);
      if (reused) {
        identityUncertain = true;
        persisted.clear();
      }
      boundedStore(pending, event.toolCallId, {
        callId: event.toolCallId, name: event.toolName, inputHash: hash(event.input), order: order++, epoch,
        cwd: ctx.cwd, path: path?.path, identity: path?.identity, argsKey: args?.key,
        trusted: trusted && !previous && !identityUncertain && !reused && path !== undefined,
      });
    },
    observeToolResult(event, pi, ctx) {
      session(ctx);
      const call = pending.get(event.toolCallId);
      if (!call) { epoch++; return; }
      const args = readArgs(event.input);
      const path = args ? safePath(ctx.cwd, args.path) : undefined;
      const content = singleText(event.content);
      // 原生 read structuredContent 是 content 文本的机器可读重复值，不会投影进模型消息。
      const detailsSafe = event.details === undefined || (object(event.details) && Object.keys(event.details).length === 0);
      const trusted = call.trusted && call.result === undefined && builtin(pi, event.toolName) && !event.parentToolCallId && event.toolName === call.name && call.inputHash === hash(event.input) && call.cwd === ctx.cwd && call.path === path?.path && call.identity === path?.identity && content !== undefined && !event.isError && detailsSafe && trustedStructuredContent(event.structuredContent, event.content) && event.usage === undefined;
      boundedStore(pending, event.toolCallId, { ...call, trusted, result: resultHash(event as unknown as Record<string, unknown>), metadataKey: hash(metadata(event as unknown as Record<string, unknown>)) });
    },
    snapshot(event, ctx, ownership = { anchors: [] }, limits = {}) {
      session(ctx);
      const maxEntries = limit(limits.maxScanEntries, MAX_ENTRIES);
      const maxBytes = limit(limits.maxScanBytes, MAX_BYTES);
      if (!maxEntries || !maxBytes || event.outcome !== 'completed' || event.context.pendingMessages.length || event.entries.some(d => d.type === 'compaction')) return invalid();
      const branch = ctx.sessionManager.getBranch();
      // getBranch 返回活动祖先链；适配层只检查有界后缀。
      const ancestry = new Map<string, SessionEntry>();
      let ancestryBytes = 0;
      for (let i = branch.length - 1; i >= 0 && ancestry.size < maxEntries; i--) {
        const entry = branch[i];
        const bytes = boundedBytes(entry, maxBytes - ancestryBytes);
        if (ancestryBytes + bytes > maxBytes) break;
        ancestryBytes += bytes; ancestry.set(entry.id, entry);
      }
      const historicalCalls = new Set<string>();
      const duplicateCalls = new Set<string>();
      const historicalResults = new Set<string>();
      for (const entry of ancestry.values()) {
        if (entry.type !== 'message') continue;
        if (entry.message.role === 'assistant') {
          for (const block of entry.message.content) if (block.type === 'toolCall') {
            if (historicalCalls.has(block.id)) duplicateCalls.add(block.id);
            historicalCalls.add(block.id);
          }
        } else if (entry.message.role === 'toolResult') {
          if (historicalResults.has(entry.message.toolCallId)) duplicateCalls.add(entry.message.toolCallId);
          historicalResults.add(entry.message.toolCallId);
        }
      }
      const current = ctx.sessionManager.getEntry(event.messageEntryId);
      if (!current || current.type !== 'message' || !ancestry.has(current.id) || hash(current.message) !== hash(event.message) || event.toolResults.length !== event.toolResultEntryIds.length || new Set(event.toolResultEntryIds).size !== event.toolResultEntryIds.length) return invalid();
      const currentCalls = current.message.role === 'assistant' ? current.message.content.filter(block => block.type === 'toolCall') : [];
      const currentCallMap = new Map(currentCalls.map(call => [call.id, call]));
      if (current.message.role !== 'assistant' || currentCalls.length !== event.toolResults.length || currentCallMap.size !== currentCalls.length) return invalid();
      const currentResultIds = new Set<string>();
      for (let i = 0; i < event.toolResultEntryIds.length; i++) {
        const id = event.toolResultEntryIds[i];
        const entry = ctx.sessionManager.getEntry(id);
        const result = event.toolResults[i];
        if (!entry || entry.type !== 'message' || entry.message.role !== 'toolResult' || !ancestry.has(id) || hash(entry.message) !== hash(result)) return invalid();
        const call = currentCallMap.get(result.toolCallId);
        if (!call || call.name !== result.toolName || currentResultIds.has(result.toolCallId)) return invalid();
        currentResultIds.add(result.toolCallId);
        const observed = pending.get(result.toolCallId);
        if (observed && observed.inputHash === hash(call.arguments) && observed.result === resultHash(entry.message as unknown as Record<string, unknown>)) {
          boundedStore(persisted, id, { observed, assistantId: current.id });
        }
      }
      // 完整边界消费本轮观察；重复读取快照只使用已绑定持久 ID 的记录。
      for (const call of currentCalls) pending.delete(call.id);
      const projected = event.context.contextEntries;
      const selected: typeof projected = [];
      let bytes = 0;
      for (let i = projected.length - 1; i >= 0 && selected.length < maxEntries; i--) {
        const item = projected[i];
        const size = boundedBytes(item, maxBytes - bytes);
        if (bytes + size > maxBytes) break;
        bytes += size; selected.push(item);
      }
      selected.reverse();
      const selectedIds = new Set<string>();
      const edited = new Set<string>();
      for (const entry of ancestry.values()) if (entry.type === 'context_edit') edited.add(entry.targetId);
      for (const draft of event.entries) if (draft.type === 'context_edit') edited.add(draft.targetId);
      const regions: Region[] = [];
      let exchange = '';
      let turn = 0;
      let localEpoch = 0;
      let calls: { id: string; name: string; arguments: Record<string, unknown> }[] = [];
      let callMap = new Map<string, (typeof calls)[number]>();
      let results = new Set<string>();
      let group: number[] = [];
      let groupValid = true;
      let mixed = false;
      function finish(): void {
        const complete = groupValid && calls.length === results.size;
        const toolRegions = group.map(index => regions[index]).filter(region => region.role === 'toolResult');
        const observedByCall = new Map(toolRegions.map(region => { const observed = persisted.get(region.id)?.observed; return [observed?.callId, observed] as const; }));
        const observedOrders = calls.map(call => observedByCall.get(call.id)?.order);
        if (toolRegions.some(region => !persisted.get(region.id)?.observed.trusted) || observedOrders.some((value, i) => value === undefined || (i > 0 && value <= (observedOrders[i - 1] ?? Infinity)))) mixed = true;
        for (const index of group) {
          const region = regions[index];
          regions[index] = { ...region, completed: complete, ...(complete && !mixed ? {} : { proof: undefined }) };
        }
        if (!complete || mixed) localEpoch++;
      }
      for (const item of selected) {
        const id = item.sourceEntry.id;
        if (selectedIds.has(id)) return invalid();
        selectedIds.add(id);
        const raw = ancestry.get(id);
        // 不重新引入 checkpoint 外或无法核验祖先关系的内容。
        if (!raw) continue;
        if (hash(raw) !== hash(item.sourceEntry)) return invalid();
        if (item.messages.length === 0) {
          if (raw.type === 'message' || raw.type === 'compaction' || raw.type === 'branch_summary') {
            finish(); exchange = ''; calls = []; callMap.clear(); results = new Set(); group = []; localEpoch++;
          }
          continue;
        }
        if (item.messages.length !== 1 || raw.type !== 'message') {
          finish(); exchange = ''; calls = []; callMap.clear(); results = new Set(); group = []; localEpoch++;
          continue;
        }
        const message = item.messages[0];
        if (message.role === 'assistant') {
          finish();
          exchange = id; turn++;
          calls = message.content.filter(block => block.type === 'toolCall');
          callMap = new Map(calls.map(call => [call.id, call]));
          results = new Set(); group = [];
          groupValid = callMap.size === calls.length && !calls.some(call => duplicateCalls.has(call.id));
          mixed = calls.some(call => call.name !== 'read');
          if (mixed) localEpoch++;
        } else if (message.role !== 'toolResult') {
          finish(); exchange = id; calls = []; callMap.clear(); results = new Set(); group = []; groupValid = true; mixed = false;
        }
        if (message.role === 'toolResult' && !exchange) continue; // 尾部截断只保留完整交换。
        const role: Region['role'] = message.role === 'assistant' || message.role === 'user' || message.role === 'toolResult' ? message.role : 'custom';
        let proof: ReadProof | undefined;
        const original = raw.message;
        const changed = edited.has(id) || hash(original) !== hash(message);
        let document = false;
        if (message.role === 'toolResult') {
          const call = callMap.get(message.toolCallId);
          if (!call || call.name !== message.toolName || results.has(message.toolCallId)) groupValid = false;
          results.add(message.toolCallId);
          const record = persisted.get(id);
          const observed = record?.observed;
          document = typeof call?.arguments.path === 'string' && protectedDocument(call.arguments.path);
          const allowedKeys = ['role', 'content', 'toolCallId', 'toolName', 'details', 'structuredContent', 'usage', 'isError', 'timestamp', 'durationMs'];
          if (observed?.trusted && record?.assistantId === exchange && call && observed.inputHash === hash(call.arguments) && observed.result === resultHash(original as unknown as Record<string, unknown>) && !Object.keys(original).some(key => !allowedKeys.includes(key)) && !changed && !mixed && singleText(message.content) !== undefined && observed.path && observed.argsKey && observed.metadataKey) {
            proof = { contract: 'builtin:read', cwd: observed.cwd, path: observed.path, argsKey: observed.argsKey, epoch: `${observed.epoch}:${localEpoch}:${observed.identity}`, reliablePath: true, complete: true, metadataKey: observed.metadataKey };
          } else if (!observed?.trusted) localEpoch++;
        }
        group.push(regions.length);
        regions.push({ id, role, ...(message.role === 'toolResult' ? { tool: message.toolName } : {}), text: textOf(message), turn, exchange, batch: exchange, completed: false, current: exchange === event.messageEntryId, singleText: 'content' in message && singleText(message.content) !== undefined, error: message.role === 'toolResult' && message.isError, protectedDocument: document, edited: changed, restored: ownership.restoredIds?.has(id) ?? false, ...(proof ? { proof } : {}) });
      }
      finish();
      // 固定依赖单独限制预算，不让 core 搜索无限历史。
      if (ownership.anchors.length + (ownership.protectedAnchorIds?.size ?? 0) > maxEntries) return invalid();
      let anchorBytes = 0;
      for (const id of ownership.protectedAnchorIds ?? []) {
        if (id.length > maxBytes - anchorBytes) return invalid();
        anchorBytes += Buffer.byteLength(id);
        if (anchorBytes > maxBytes) return invalid();
      }
      const index = new Map(regions.map((region, order) => [region.id, { region, order }]));
      for (const anchor of ownership.anchors) {
        anchorBytes += Buffer.byteLength(anchor.originalText);
        const target = index.get(anchor.targetId);
        const retained = index.get(anchor.anchorId);
        if (anchorBytes > maxBytes || !target || !retained || retained.region.edited || !retained.region.singleText || retained.region.text !== anchor.originalText || target.order >= retained.order) return invalid();
      }
      return { valid: true, regions, anchors: ownership.anchors.map(anchor => ({ ...anchor })), protectedAnchorIds: ownership.protectedAnchorIds };
    },
  };
}
