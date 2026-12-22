import type { HostEntry } from './integration/journal.ts';

export type ContextMode = 'off' | 'observe' | 'auto';
export type ContextCommand =
  | { readonly kind: 'status' }
  | { readonly kind: 'mode'; readonly mode: ContextMode }
  | { readonly kind: 'recover'; readonly entryId: string; readonly cursor: number }
  | { readonly kind: 'restore'; readonly targetIds?: readonly string[] }
  | { readonly kind: 'cancel' };
export type ShakeCommand = { readonly kind: 'preview' | 'schedule' | 'cancel' };
export interface RequestIntent {
  readonly requestId: string;
  readonly state: 'pending' | 'cancelled' | 'completed' | 'failed';
  readonly targetIds?: readonly string[];
  readonly reason?: string;
}
export interface SessionIntent {
  readonly mode?: ContextMode;
  readonly manual?: RequestIntent;
  readonly restore?: RequestIntent;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;
export function parseContextCommand(args: string): ContextCommand | undefined {
  const words = args.trim().split(/\s+/u).filter(Boolean);
  const [verb, id, cursor] = words;
  if (words.length === 0 || verb === 'status' && words.length === 1) return { kind: 'status' };
  if (words.length === 1 && (verb === 'off' || verb === 'observe' || verb === 'auto')) return { kind: 'mode', mode: verb };
  if (verb === 'restore' && words.length <= 2) {
    if (id === 'cancel') return { kind: 'cancel' };
    if (id === undefined) return { kind: 'restore' };
    if (ID.test(id)) return { kind: 'restore', targetIds: [id] };
  }
  if (verb === 'recover' && words.length >= 2 && words.length <= 3 && ID.test(id) && (cursor === undefined || /^(0|[1-9][0-9]*)$/u.test(cursor) && Number.isSafeInteger(Number(cursor)))) return { kind: 'recover', entryId: id, cursor: cursor === undefined ? 0 : Number(cursor) };
  return undefined;
}

export function parseShakeCommand(args: string): ShakeCommand | undefined {
  const value = args.trim();
  if (!value || value === 'schedule') return { kind: 'schedule' };
  if (value === 'preview' || value === 'cancel') return { kind: value };
  return undefined;
}

export function resolveSessionIntent(branch: readonly HostEntry[]): SessionIntent {
  const entries = new Map<string, { entry: HostEntry; order: number }>();
  for (let i = 0; i < branch.length; i++) {
    if (entries.has(branch[i].id)) return {};
    entries.set(branch[i].id, { entry: branch[i], order: i });
  }
  const lineage: HostEntry[] = [];
  let node = branch[branch.length - 1];
  let lastOrder = branch.length;
  while (node) {
    const current = entries.get(node.id);
    if (!current || current.order >= lastOrder) return {};
    lineage.push(node); lastOrder = current.order;
    if (node.parentId === null) break;
    const parent = entries.get(node.parentId);
    if (!parent) return {};
    node = parent.entry;
  }
  const result: { mode?: ContextMode; manual?: RequestIntent; restore?: RequestIntent } = {};
  for (const entry of lineage.reverse()) {
    if (entry.type !== 'custom' || entry.customType !== 'pi-context.intent.v1' || typeof entry.data !== 'object' || entry.data === null || Array.isArray(entry.data)) continue;
    const data = entry.data as Record<string, unknown>;
    if (data.schemaVersion !== 1 || typeof data.requestId !== 'string' || !data.requestId || !['pending', 'cancelled', 'completed', 'failed'].includes(String(data.state))) continue;
    if (Object.keys(data).some(key => !['schemaVersion', 'requestId', 'kind', 'state', 'mode', 'targetIds', 'reason'].includes(key))) continue;
    if (data.kind === 'mode') {
      if (data.targetIds !== undefined || data.reason !== undefined || data.state !== 'completed' || !['off', 'observe', 'auto'].includes(String(data.mode))) continue;
      result.mode = data.mode as ContextMode;
    } else if (data.kind === 'manual' || data.kind === 'restore') {
      if (data.mode !== undefined || (data.reason !== undefined && (data.state !== 'failed' || typeof data.reason !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/u.test(data.reason))) || (data.state === 'failed' && data.reason === undefined)) continue;
      const ids = data.targetIds;
      if (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !ID.test(id)) || new Set(ids).size !== ids.length)) continue;
      result[data.kind] = { requestId: data.requestId, state: data.state as RequestIntent['state'], ...(ids === undefined ? {} : { targetIds: [...ids as string[]] }), ...(typeof data.reason === 'string' ? { reason: data.reason } : {}) };
    }
  }
  return result;
}
