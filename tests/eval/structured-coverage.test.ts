import { expect, test } from 'bun:test';
import { analyzeStructuredRegions, structuredHistoryRegions } from '../../probes/lib/structured-coverage.ts';

const text = Array.from({ length: 100 }, (_, i) => `const item${i} = ${i};`).join('\n');
const region = { role: 'toolResult', toolName: 'read', paired: true, completeExchange: true, recent: false, content: [{ type: 'text', text }], format: 'source' };

test('source proposals are lossy research only, never production-qualified', () => {
  const result = analyzeStructuredRegions([region]);
  expect(result.sourceResearchPositive).toBe(1);
  expect(result.productionQualified).toBe(0);
  expect(result.identityUnknown).toBe(1);
  expect(result.netSavingsTokens).toBeGreaterThan(0);
});

test('protected formats, roles, recovery, metadata, images and bad pairing never enter savings', () => {
  const variants = [
    { format: 'unknown' }, { format: 'diagnostic' }, { format: 'test' }, { format: 'diff' }, { format: 'config' }, { format: 'machine' },
    { role: 'custom' }, { role: 'assistant' }, { toolName: 'context_recover' }, { toolName: 'bash' },
    { paired: false }, { completeExchange: false }, { recent: true }, { isError: true },
    { details: {} }, { structuredContent: text },
    { content: [{ type: 'text', text }, { type: 'image', data: 'x' }] },
    { content: [{ type: 'text', text, extra: true }] },
  ];
  for (const variant of variants) {
    const result = analyzeStructuredRegions([{ ...region, ...variant }]);
    expect(result.sourceResearchPositive).toBe(0);
    expect(result.netSavingsTokens).toBe(0);
  }
});

test('diagnostic signals in claimed source and nonpositive footer savings are excluded', () => {
  expect(analyzeStructuredRegions([{ ...region, content: [{ type: 'text', text: text + '\nwarning: incomplete result' }] }]).sourceResearchPositive).toBe(0);
  expect(analyzeStructuredRegions([region], 'x'.repeat(10000)).sourceResearchPositive).toBe(0);
});

test('bounded input fails closed and reports unknown instead of partial totals', () => {
  expect(analyzeStructuredRegions([region, region], undefined, 1).valid).toBe(false);
});

test('history conversion protects recent whole exchanges and rejects broken lineage', () => {
  const entries: Record<string, unknown>[] = [];
  const add = (message: unknown) => entries.push({ id: `e${entries.length}`, parentId: entries.length ? `e${entries.length - 1}` : null, type: 'message', message });
  add({ role: 'assistant', content: [{ type: 'toolCall', id: 'r', name: 'read', arguments: { path: '/fixture/module.ts' } }] });
  add({ role: 'toolResult', isError: false, toolName: 'read', toolCallId: 'r', content: [{ type: 'text', text }] });
  for (let i = 0; i < 4; i++) {
    add({ role: 'assistant', content: [{ type: 'toolCall', id: `x${i}`, name: 'read', arguments: { path: `/fixture/m${i}.ts` } }] });
    add({ role: 'toolResult', isError: false, toolName: 'read', toolCallId: `x${i}`, content: [{ type: 'text', text: 'const padding = "' + 'a'.repeat(18000) + '";' }] });
  }
  add({ role: 'assistant', content: [{ type: 'text', text: 'done' }] });
  const converted = structuredHistoryRegions(entries);
  expect(converted.valid).toBe(true);
  expect(converted.regions[0].recent).toBe(false);
  expect(converted.regions.at(-1)?.recent).toBe(true);
  expect(analyzeStructuredRegions(converted.regions).sourceResearchPositive).toBeGreaterThan(0);
  expect(structuredHistoryRegions([{ ...entries[0], parentId: 'missing' }]).valid).toBe(false);
});

test('late and reused results cannot become eligible history regions', () => {
  const messages = [
    { role: 'assistant', content: [{ type: 'toolCall', id: 'r', name: 'read', arguments: { path: '/fixture/module.ts' } }] },
    { role: 'user', content: 'interrupt' },
    { role: 'toolResult', isError: false, toolName: 'read', toolCallId: 'r', content: [{ type: 'text', text }] },
  ];
  const entries = messages.map((message, i) => ({ type: 'message', id: `e${i}`, parentId: i ? `e${i - 1}` : null, message }));
  const converted = structuredHistoryRegions(entries);
  expect(converted.regions.every(region => !region.paired || !region.completeExchange)).toBe(true);
});

function history(messages: Record<string, unknown>[]) {
  return messages.map((message, i) => ({ id: `n${i}`, parentId: i ? `n${i - 1}` : null, type: 'message', message }));
}
function exchange(id: string, value = text) {
  return [
    { role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', arguments: { path: '/fixture/module.ts' } }] },
    { role: 'toolResult', isError: false, toolName: 'read', toolCallId: id, content: [{ type: 'text', text: value }] },
  ];
}
test('current exchange does not consume completed protection slots and suffix excludes result itself', () => {
  const entries = history([...exchange('old'), ...exchange('target'), ...exchange('large', 'x'.repeat(80000)), { role: 'assistant', content: 'done' }]);
  const result = structuredHistoryRegions(entries);
  expect(result.regions[1].recent).toBe(true);
  expect(result.regions[2].recent).toBe(true);
});
test('unknown metadata, malformed errors and result ids fail closed', () => {
  for (const extra of [{ usage: {} }, { nestedCalls: [] }, { strange: true }, { isError: 'true' }, { toolCallId: ['old'] }]) {
    const messages = [...exchange('old'), ...exchange('large', 'x'.repeat(80000)), ...exchange('tail'), ...exchange('last'), { role: 'assistant', content: 'done' }];
    Object.assign(messages[1], extra);
    const result = structuredHistoryRegions(history(messages));
    expect(!result.valid || analyzeStructuredRegions(result.regions).sourceResearchPositive === 0).toBe(true);
  }
});
test('duplicate and orphan results invalidate ancestry instead of retaining old eligibility', () => {
  const pair = exchange('old');
  for (const result of [pair[1], { ...pair[1], toolCallId: 'orphan' }]) {
    expect(structuredHistoryRegions(history([...pair, result])).valid).toBe(false);
  }
});
test('top-level custom message interrupts pending exchange', () => {
  const entries = history(exchange('old'));
  entries.splice(1, 0, { id: 'custom', parentId: 'n0', type: 'custom_message', message: undefined });
  entries[2].parentId = 'custom';
  expect(structuredHistoryRegions(entries).valid).toBe(false);
});
test('region cap rejects rather than silently truncating', () => {
  const messages = Array.from({ length: 2001 }, (_, i) => exchange(`r${i}`, 'small')).flat();
  expect(structuredHistoryRegions(history(messages)).valid).toBe(false);
});
test('single text denominator partitions into protected, no proposal and positive', () => {
  const result = analyzeStructuredRegions([region], 'x'.repeat(10000));
  expect(result.noProposal).toBe(1);
  expect(result.typeUnknown).toBe(0);
  expect(result.singleText).toBe(result.protectedSingleText + result.noProposal + result.nonpositiveNet + result.sourceResearchPositive);
});

test('malformed message entries and disguised calls reject the source', () => {
  for (const value of [null, 1, 'invalid', []]) {
    expect(structuredHistoryRegions([{ id: 'a', parentId: null, type: 'message', message: value }]).valid).toBe(false);
  }
  const disguised = history(exchange('a'));
  disguised[0].type = 'custom';
  expect(structuredHistoryRegions(disguised).valid).toBe(false);
});
test('success status and tool names must be explicit and typed', () => {
  const missingStatus = exchange('a');
  Reflect.deleteProperty(missingStatus[1], 'isError');
  expect(structuredHistoryRegions(history(missingStatus)).valid).toBe(false);
  for (const name of [undefined, '', 1]) {
    const messages = exchange('a');
    Object.assign(messages[0].content[0], { name });
    Object.assign(messages[1], { toolName: name, isError: false });
    expect(structuredHistoryRegions(history(messages)).valid).toBe(false);
  }
});
