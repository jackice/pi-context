import type { ExtensionAPI, ExtensionContext, SessionEntry, TurnEndEvent } from '@earendil-works/pi-coding-agent';
import type { ContextConfig } from '../config.ts';
import { estimateTokens } from '../core/estimate.ts';
import type { JournalResult } from './journal.ts';

export interface AutoStatus {
  readonly state: 'idle' | 'skipped' | 'submitted' | 'verified';
  readonly reason?: string;
  readonly pressureRatio?: number;
  readonly cooldownRemaining: number;
  readonly batchId?: string;
}

export interface AutoPressure {
  readonly ratio?: number;
  readonly reason?: string;
}

export interface AutoCooldown {
  readonly remaining: number;
  readonly reason?: string;
}

const AUTO_REQUEST = /^auto:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const nonnegativeInteger = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

export function autoPressure(event: TurnEndEvent, ctx: ExtensionContext, pi: Pick<ExtensionAPI, 'getAllTools' | 'getActiveTools'>, config: ContextConfig): AutoPressure {
  if (!Number.isFinite(config.autoPressureRatio) || config.autoPressureRatio <= 0 || config.autoPressureRatio > 1
    || !nonnegativeInteger(config.minSavingsTokens) || config.minSavingsTokens < 4000 || !nonnegativeInteger(config.minTurnsBetweenAuto)) return { reason: 'invalid_auto_config' };
  const window = ctx.model?.contextWindow;
  if (window === undefined || !Number.isSafeInteger(window) || window <= 0) return { reason: 'model_unavailable' };
  const usage = typeof ctx.getContextUsage === 'function' ? ctx.getContextUsage() : undefined;
  if (!usage || usage.tokens === null || usage.percent === null) return { reason: 'usage_unavailable' };
  if (!nonnegativeInteger(usage.tokens) || !Number.isFinite(usage.percent) || usage.percent < 0 || usage.contextWindow !== window
    || Math.abs(usage.percent - usage.tokens / window * 100) > 1e-6 * Math.max(1, usage.percent)) return { reason: 'invalid_usage' };
  if (typeof ctx.getSystemPrompt !== 'function') return { reason: 'projection_unavailable' };
  const prompt = ctx.getSystemPrompt();
  if (typeof prompt !== 'string') return { reason: 'projection_unavailable' };

  // 公开 usage 不含本边界预览草稿，且宿主的字符估计低估非 ASCII；用现有估计器交叉校准。
  // 这是包含公开工具定义的启发式压力，不声称是供应商 tokenizer 的严格上界。
  let bytes = 0;
  let parts = 64000;
  let tokens = 0;
  function text(value: string): boolean {
    if (value.length > config.maxScanBytes - bytes) return false;
    bytes += Buffer.byteLength(value, 'utf8');
    if (bytes > config.maxScanBytes) return false;
    tokens += estimateTokens(value);
    return true;
  }
  function value(item: unknown, depth = 0): boolean {
    if (--parts < 0 || depth > 64) return false;
    if (typeof item === 'string') return text(item);
    if (item === null || item === undefined || typeof item === 'boolean') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if (typeof item !== 'object') return false;
    if (Array.isArray(item)) {
      if (item.length > parts) return false;
      for (const child of item) if (!value(child, depth + 1)) return false;
    } else {
      for (const key in item) {
        if (!Object.hasOwn(item, key)) continue;
        if (!text(key) || !value((item as Record<string, unknown>)[key], depth + 1)) return false;
      }
    }
    return true;
  }
  if (!text(prompt) || event.context.contextEntries.length > config.maxScanEntries) return { reason: 'projection_unavailable' };
  for (const entry of event.context.contextEntries) {
    for (const message of entry.messages) {
      if (message.role === 'system' || (message.role === 'bashExecution' && message.excludeFromContext)) continue;
      const visible = message.role === 'compactionSummary' || message.role === 'branchSummary'
        ? message.summary
        : message.role === 'bashExecution' ? [message.command, message.output]
        : message.content;
      if (!value(visible)) return { reason: 'projection_unavailable' };
    }
  }
  const activeNames = new Set(pi.getActiveTools());
  const tools = pi.getAllTools().filter(tool => activeNames.has(tool.name));
  if (tools.length > parts) return { reason: 'projection_unavailable' };
  for (const tool of tools) if (!text(tool.name) || !text(tool.description) || !value(tool.parameters)) return { reason: 'projection_unavailable' };
  const ratio = Math.max(usage.tokens, tokens) / window;
  return { ratio, ...(ratio < config.autoPressureRatio ? { reason: 'below_pressure' } : {}) };
}

export function autoCooldown(branch: readonly SessionEntry[], journal: JournalResult, configuredTurns: number): AutoCooldown {
  const minimum = configuredTurns;
  if (!nonnegativeInteger(minimum)) return { remaining: 4, reason: 'unknown_execution_rounds' };
  const editIds = new Set<string>();
  for (const batch of journal.batches) {
    if (batch.kind !== 'shake' || !batch.requestId || !AUTO_REQUEST.test(batch.requestId)) continue;
    // 只有 journal 核验过的真实匹配编辑才建立冷却；prepare/finalize 草稿不是成功证据。
    for (const target of batch.targets) if (target.editId) editIds.add(target.editId);
  }
  if (!editIds.size) return { remaining: 0 };
  let latestEdit = branch.length - 1;
  while (latestEdit >= 0 && !editIds.has(branch[latestEdit].id)) latestEdit--;
  if (latestEdit < 0) return { remaining: 0 };
  let completed = 0;
  let invalid = false;
  let active: { success: boolean; calls: Map<string, string>; results: Set<string> } | undefined;
  const seenCalls = new Set<string>();
  function finish(): void {
    if (!active) return;
    if (active.success) {
      if (active.calls.size !== active.results.size) invalid = true;
      else completed++;
    }
    active = undefined;
  }
  for (let i = latestEdit + 1; i < branch.length; i++) {
    const entry = branch[i];
    if (entry.type !== 'message') {
      // 状态条目不拆分工具交换；会改变可见消息的边界不能补齐先前未完成的交换。
      if (entry.type === 'custom_message' || entry.type === 'compaction' || entry.type === 'branch_summary') finish();
      continue;
    }
    const message = entry.message;
    if (message.role === 'assistant') {
      finish();
      const success = message.stopReason === 'stop' || message.stopReason === 'length' || message.stopReason === 'toolUse';
      if (!success && message.stopReason !== 'error' && message.stopReason !== 'aborted') invalid = true;
      const calls = new Map<string, string>();
      for (const block of message.content) if (block.type === 'toolCall') {
        if (!block.id || calls.has(block.id) || seenCalls.has(block.id)) invalid = true;
        seenCalls.add(block.id);
        calls.set(block.id, block.name);
      }
      if (success && (message.stopReason === 'toolUse') !== (calls.size > 0)) invalid = true;
      active = { success, calls, results: new Set() };
    } else if (message.role === 'toolResult') {
      if (!active || active.calls.get(message.toolCallId) !== message.toolName || active.results.has(message.toolCallId)) invalid = true;
      else active.results.add(message.toolCallId);
    } else finish();
  }
  finish();
  return invalid ? { remaining: minimum, reason: 'unknown_execution_rounds' } : { remaining: Math.max(0, minimum - completed) };
}
