import { estimateTokens } from './estimate.ts';
import type { Region, PlanOptions } from './types.ts';

export function protectedIds(regions: readonly Region[], options: PlanOptions): Set<string> {
  const exchanges = new Set<string>();
  const turns = new Set<number>();
  let recentTokens = 0;
  for (let i = regions.length - 1; i >= 0; i--) {
    const region = regions[i];
    if ((region.role === 'assistant' || region.role === 'toolResult') && region.completed && !region.current && turns.size < options.protectRecentExecutionTurns) turns.add(region.turn);
    if (recentTokens < options.protectRecentTokens) exchanges.add(region.exchange);
    recentTokens += estimateTokens(region.text);
    if (region.current || !region.completed) exchanges.add(region.exchange);
  }
  for (const region of regions) if (turns.has(region.turn)) exchanges.add(region.exchange);
  const ids = new Set<string>();
  for (const region of regions) if (exchanges.has(region.exchange)) ids.add(region.id);
  return ids;
}
