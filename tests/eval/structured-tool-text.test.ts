import { describe, expect, test } from 'bun:test';
import { compactStructuredText } from '../../probes/lib/structured-tool-text.ts';

const footer = '[pi-context: lossy preview; recover original with authorization]';
const body = Array.from({ length: 100 }, (_, i) => `row ${i}: ${'payload '.repeat(20)}`).join('\n');

describe('offline structured text adaptation', () => {
  test('short input remains verbatim by returning no proposal', () => {
    expect(compactStructuredText('short\ntext', { footer })).toBeUndefined();
  });
  test('retains ordered head/tail and accounts for every omitted line', () => {
    const result = compactStructuredText(body, { footer })!;
    expect(result.text.startsWith('row 0:')).toBe(true);
    expect(result.text).toContain('row 99:');
    expect(result.text.endsWith(footer)).toBe(true);
    expect(result.keptLineNumbers).toEqual([1, 2, 3, 4, 5, 6, 97, 98, 99, 100]);
    expect(result.omittedLines).toBe(90);
    expect(result.truncatedLines).toBe(0);
    expect(result.omittedRanges).toEqual([{ startLine: 7, endLine: 96 }]);
    expect(result.outputBytes).toBe(Buffer.byteLength(result.text));
    expect(result.inputBytes).toBe(Buffer.byteLength(body));
  });
  test('signal sampling is explicitly lossy, never claims all diagnostics retained', () => {
    const input = Array.from({ length: 100 }, (_, i) => `warning ${i} ${'detail '.repeat(30)}`).join('\n');
    const result = compactStructuredText(input, { footer })!;
    expect(result.keptLineNumbers.length).toBe(20);
    expect(result.omittedLines).toBe(80);
    expect(result.text).not.toContain('warning 95 ');
  });
  test('CJK and emoji line clamps do not split code points', () => {
    const input = '中'.repeat(58) + '😀'.repeat(1000);
    const result = compactStructuredText(input, { footer, maxLineChars: 60 })!;
    expect(result.text.isWellFormed()).toBe(true);
    expect(result.text.split('\n')[0]).toBe('中'.repeat(58) + '😀…');
    expect(result.truncatedLines).toBe(1);
    expect(result.omittedLines).toBe(0);
    expect(result.truncatedCodePoints).toBe(999);
  });
  test('CRLF kept lines and generated separators retain CRLF', () => {
    const result = compactStructuredText(body.replaceAll('\n', '\r\n'), { footer })!;
    expect(result.text.replaceAll('\r\n', '')).not.toContain('\n');
    expect(result.text).not.toContain('\r\r');
    expect(result.omittedLines).toBe(90);
  });
  test('footer overhead is included in positive byte savings', () => {
    expect(compactStructuredText(body, { footer: 'x'.repeat(body.length) })).toBeUndefined();
  });
  test('rejects malformed Unicode in either input or footer', () => {
    expect(compactStructuredText(body + '\ud800', { footer })).toBeUndefined();
    expect(compactStructuredText(body, { footer: '\udfff' })).toBeUndefined();
  });
  test('invalid limits and mixed newline formats fail closed', () => {
    for (const value of [NaN, Infinity, -1, 0, 1.5]) {
      expect(compactStructuredText(body, { footer, maxLines: value })).toBeUndefined();
    }
    expect(compactStructuredText(body + '\r\nend', { footer })).toBeUndefined();
  });
  test('oversized input is rejected and results are deterministic without mutation', () => {
    expect(compactStructuredText('x'.repeat(8 * 1024 * 1024 + 1), { footer })).toBeUndefined();
    const options = Object.freeze({ footer });
    expect(compactStructuredText(body, options)).toEqual(compactStructuredText(body, options));
    expect(body.split('\n')).toHaveLength(100);
  });
});

test('small maxLines never retains more original lines than its budget', () => {
  const value = Array.from({ length: 7 }, (_, i) => `${i}: ${'x'.repeat(1000)}`).join('\n');
  const proposal = compactStructuredText(value, { footer: '[lossy]', maxLines: 6 });
  expect(proposal).toBeDefined();
  expect(proposal!.keptLineNumbers.length).toBeLessThanOrEqual(6);
});
