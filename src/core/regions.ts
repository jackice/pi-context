import type { Region, PlanOptions } from './types.ts';
export function boundedRegions(regions: readonly Region[], options: PlanOptions): readonly Region[] {
  let start = regions.length;
  let bytes = 0;
  while (start > 0 && regions.length - start < options.maxScanEntries) {
    const size = Buffer.byteLength(regions[start - 1].text);
    if (bytes + size > options.maxScanBytes) break;
    bytes += size; start--;
  }
  if (start > 0 && start < regions.length) {
    const cutExchange = regions[start - 1].exchange;
    while (start < regions.length && regions[start].exchange === cutExchange) start++;
  }
  return regions.slice(start);
}
