import { estimateTokens } from '../../src/core/estimate.ts';
import { compactStructuredText } from './structured-tool-text.ts';

export function structuredHistoryRegions(entries: readonly Record<string, unknown>[]) {
  const regions: StructuredResearchRegion[] = [];
  const invalid = { valid: false, regions: [] as StructuredResearchRegion[] };
  if (entries.length > 100000) return invalid;
  const ids = new Set<string>();
  const seenCalls = new Set<string>();
  const exchanges: { complete: boolean; pending: Set<string>; startTokens: number; endTokens: number }[] = [];
  const active = new Map<string, { name: string; format: string; exchange: number }>();
  const indexed: { region: StructuredResearchRegion; exchange: number }[] = [];
  let parent: string | null = null;
  let tokens = 0;
  let bytes = 0;
  let checkpoint = -1;
  for (const entry of entries) {
    if (typeof entry.id !== 'string' || !entry.id || ids.has(entry.id) || entry.parentId !== parent) return invalid;
    ids.add(entry.id);
    parent = entry.id;
    if (['compaction', 'context_edit', 'branch_summary'].includes(String(entry.type))) {
      checkpoint = indexed.length;
      for (const pending of active.values()) exchanges[pending.exchange].complete = false;
      active.clear();
    }
    if (entry.type !== 'message') {
      if (active.size || entry.message !== undefined) return invalid;
      continue;
    }
    const message = entry.message as Record<string, unknown> | undefined;
    if (!message || typeof message !== 'object' || Array.isArray(message)) return invalid;
    const blocks = Array.isArray(message.content) ? message.content : [];
    const visible = typeof message.content === 'string' ? message.content : blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');
    bytes += Buffer.byteLength(visible);
    if (bytes > 32 * 1024 * 1024) return invalid;
    if (message.role !== 'toolResult' && active.size) {
      for (const pending of active.values()) exchanges[pending.exchange].complete = false;
      active.clear();
    }
    if (message.role === 'assistant') exchanges.push({ complete: true, pending: new Set(), startTokens: tokens, endTokens: tokens });
    tokens += estimateTokens(visible);
    const current = exchanges.length - 1;
    if (current >= 0) exchanges[current].endTokens = tokens;
    for (const call of blocks.filter(block => block?.type === 'toolCall')) {
      if (message.role !== 'assistant' || typeof call.id !== 'string' || !call.id || seenCalls.has(call.id) || typeof call.name !== 'string' || !call.name) return invalid;
      seenCalls.add(call.id);
      const args = call.arguments;
      const sourcePath = args && typeof args.path === 'string' ? args.path : '';
      const source = /\.(?:ts|tsx|js|jsx|mjs|cjs|rs|go|py|java|c|cpp|h)$/.test(sourcePath)
        && !/(?:^|[/\\_.-])(?:agents?|skills?|specs?|plans?|reviews?|readme|todo|instructions?|prompts?|polic(?:y|ies))(?:[/\\_.-]|$)/i.test(sourcePath);
      const validArgs = args && typeof args === 'object' && Object.keys(args).every(key => ['path', 'offset', 'limit'].includes(key))
        && ['offset', 'limit'].every(key => args[key] === undefined || (Number.isSafeInteger(args[key]) && args[key] > 0));
      exchanges[current].pending.add(call.id);
      active.set(call.id, { name: call.name, format: source && validArgs ? 'source' : 'unknown', exchange: current });
    }
    if (message.role !== 'toolResult') continue;
    if (typeof message.toolCallId !== 'string' || !active.has(message.toolCallId)
      || typeof message.toolName !== 'string' || !message.toolName || typeof message.isError !== 'boolean') return invalid;
    const pending = active.get(message.toolCallId);
    const paired = !!pending && pending.name === message.toolName;
    if (pending) {
      exchanges[pending.exchange].pending.delete(String(message.toolCallId));
      if (!paired) exchanges[pending.exchange].complete = false;
    }
    active.delete(String(message.toolCallId));
    indexed.push({ exchange: pending?.exchange ?? -1, region: {
      role: 'toolResult', toolName: String(message.toolName), paired, completeExchange: false, recent: true,
      content: blocks, format: pending?.format ?? 'unknown', isError: message.isError === true,
      details: message.details, structuredContent: message.structuredContent,
      metadataUnknown: Object.keys(message).some(key => !['role', 'toolName', 'toolCallId', 'content', 'isError', 'timestamp', 'durationMs', 'details', 'structuredContent'].includes(key))
        || (message.isError !== undefined && typeof message.isError !== 'boolean'),
    } });
  }
  if (indexed.length > 2000) return invalid;
  const currentExchange = exchanges.length - 1;
  const complete = exchanges.map((exchange, index) => index !== currentExchange && exchange.complete && !exchange.pending.size ? index : -1).filter(index => index >= 0);
  const protectedTurns = new Set(complete.slice(-2));
  for (const [index, item] of indexed.entries()) {
    const exchange = exchanges[item.exchange];
    const completeExchange = !!exchange && exchange.complete && !exchange.pending.size && index >= checkpoint;
    regions.push({ ...item.region, completeExchange,
      recent: !completeExchange || item.exchange === currentExchange || protectedTurns.has(item.exchange) || tokens - exchange.endTokens <= 16000 });
  }
  return { valid: true, regions };
}

export interface StructuredResearchRegion {
  readonly role: string;
  readonly toolName: string;
  readonly paired: boolean;
  readonly completeExchange: boolean;
  readonly recent: boolean;
  readonly content: readonly unknown[];
  readonly format: string;
  readonly isError?: boolean;
  readonly details?: unknown;
  readonly structuredContent?: unknown;
  readonly metadataUnknown?: boolean;
}

export function analyzeStructuredRegions(
  regions: readonly StructuredResearchRegion[],
  footer = '[pi-context: lossy research preview; omitted text requires authorized context_recover; not a production edit]',
  maxEntries = 2000,
) {
  const result = { valid: true, productionQualified: 0, identityUnknown: 0, singleText: 0, protectedOrUnknown: 0, protectedSingleText: 0, typeUnknown: 0, noProposal: 0, algorithmReducible: 0, nonpositiveNet: 0, sourceResearchPositive: 0, netSavingsTokens: 0 };
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || regions.length > maxEntries) return { ...result, valid: false };
  let bytes = 0;
  for (const region of regions) {
    const blocks = region.content;
    if (!Array.isArray(blocks) || blocks.length !== 1 || !blocks[0] || typeof blocks[0] !== 'object') {
      result.protectedOrUnknown++;
      continue;
    }
    const block = blocks[0] as Record<string, unknown>;
    if (block.type !== 'text' || typeof block.text !== 'string' || Object.keys(block).some(key => key !== 'type' && key !== 'text')) {
      result.protectedOrUnknown++;
      continue;
    }
    bytes += Buffer.byteLength(block.text);
    if (bytes > 8 * 1024 * 1024) return { valid: false, productionQualified: 0, identityUnknown: 0, singleText: 0, protectedOrUnknown: 0, protectedSingleText: 0, typeUnknown: 0, noProposal: 0, algorithmReducible: 0, nonpositiveNet: 0, sourceResearchPositive: 0, netSavingsTokens: 0 };
    result.singleText++;
    result.identityUnknown++;
    if (region.format === 'unknown') result.typeUnknown++;
    if (region.role !== 'toolResult' || region.toolName !== 'read' || !region.paired || !region.completeExchange || region.recent
      || region.isError || region.metadataUnknown || region.details !== undefined || region.structuredContent !== undefined || region.format !== 'source'
      || !block.text.isWellFormed() || /\x1b|\b(?:error|warn(?:ing)?|fail(?:ed|ure)?|panic|exception|traceback|assertion)\b|^(?:@@\s|---\s|\+\+\+\s)/im.test(block.text)
      || estimateTokens(block.text) < 400) {
      result.protectedOrUnknown++;
      result.protectedSingleText++;
      continue;
    }
    const proposal = compactStructuredText(block.text, { footer });
    if (!proposal) { result.noProposal++; continue; }
    result.algorithmReducible++;
    const savings = estimateTokens(block.text) - estimateTokens(proposal.text);
    if (savings <= 0) { result.nonpositiveNet++; continue; }
    result.sourceResearchPositive++;
    result.netSavingsTokens += savings;
  }
  return result;
}
