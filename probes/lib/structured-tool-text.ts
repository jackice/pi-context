export interface StructuredTextOptions {
  readonly footer: string;
  readonly maxLines?: number;
  readonly headLines?: number;
  readonly tailLines?: number;
  readonly maxLineChars?: number;
}

export interface StructuredTextProposal {
  readonly text: string;
  readonly inputBytes: number;
  readonly outputBytes: number;
  readonly keptLineNumbers: readonly number[];
  readonly omittedRanges: readonly { startLine: number; endLine: number }[];
  readonly omittedLines: number;
  readonly truncatedLines: number;
  readonly truncatedCodePoints: number;
}

// 改编来源和完整许可见 THIRD_PARTY_NOTICES；仅离线使用，不证明工具资格或语义保真。
const SIGNAL_LINE = /(?:^|\s)(?:error|fail(?:ed|ure)?|panic|exception|traceback|assertion|warn(?:ing)?)\b|^(?:@@\s|---\s|\+\+\+\s|#{1,3}\s|(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|const|enum)\s|(?:pub\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl|mod)\s|(?:async\s+)?def\s)/i;

export function compactStructuredText(text: string, options: StructuredTextOptions): StructuredTextProposal | undefined {
  if (text.length > 8 * 1024 * 1024 || options.footer.length > 65536) return;
  if (!text.isWellFormed() || !options.footer.isWellFormed() || !options.footer) return;
  const inputBytes = Buffer.byteLength(text);
  if (inputBytes > 8 * 1024 * 1024 || Buffer.byteLength(options.footer) > 65536) return;
  const limits = [options.maxLines ?? 20, options.headLines ?? 6, options.tailLines ?? 4, options.maxLineChars ?? 240];
  if (limits.some((value) => !Number.isSafeInteger(value) || value < 1 || value > 65536)) return;
  const maxLines = Math.max(4, limits[0]);
  const headLines = Math.min(limits[1], Math.floor(maxLines / 2));
  const tailLines = Math.min(limits[2], Math.floor(maxLines / 3));
  const maxLineChars = Math.max(60, limits[3]);
  const crlf = text.includes('\r\n');
  const withoutCrlf = text.replaceAll('\r\n', '');
  if (withoutCrlf.includes('\r') || (crlf && withoutCrlf.includes('\n'))) return;
  const newline = crlf ? '\r\n' : '\n';
  const lines = text.split(newline);
  const keep = new Set<number>();
  if (lines.length <= Math.min(maxLines, headLines + tailLines + 2)) {
    if (text.length < maxLineChars * 3) return;
    for (let i = 0; i < lines.length; i++) keep.add(i);
  } else {
    for (let i = 0; i < headLines; i++) keep.add(i);
    for (let i = lines.length - tailLines; i < lines.length; i++) keep.add(i);
    const signals: number[] = [];
    for (let i = headLines; i < lines.length - tailLines; i++) {
      if (SIGNAL_LINE.test(lines[i].trim())) signals.push(i);
    }
    const middleBudget = maxLines - headLines - tailLines;
    if (signals.length <= middleBudget) {
      for (const i of signals) keep.add(i);
    } else {
      for (let k = 0; k < middleBudget; k++) keep.add(signals[Math.floor(k * signals.length / middleBudget)]);
    }
  }
  const kept = [...keep].sort((a, b) => a - b);
  const out: string[] = [];
  const omittedRanges: { startLine: number; endLine: number }[] = [];
  let previous = -1;
  let truncatedLines = 0;
  let truncatedCodePoints = 0;
  for (const index of kept) {
    const skipped = index - previous - 1;
    if (skipped > 0) {
      omittedRanges.push({ startLine: previous + 2, endLine: index });
      out.push(`… [${skipped} ${skipped === 1 ? 'line' : 'lines'} omitted]`);
    }
    const line = lines[index];
    let offset = 0;
    let codePoints = 0;
    let prefixEnd = 0;
    while (offset < line.length) {
      offset += line.codePointAt(offset)! > 0xffff ? 2 : 1;
      codePoints++;
      if (codePoints === maxLineChars - 1) prefixEnd = offset;
    }
    if (codePoints > maxLineChars) {
      out.push(line.slice(0, prefixEnd) + '…');
      truncatedLines++;
      truncatedCodePoints += codePoints - maxLineChars + 1;
    } else out.push(line);
    previous = index;
  }
  if (previous < lines.length - 1) omittedRanges.push({ startLine: previous + 2, endLine: lines.length });
  out.push(options.footer);
  const candidate = out.join(newline);
  const outputBytes = Buffer.byteLength(candidate);
  if (candidate.length >= text.length * 0.6 || outputBytes >= inputBytes) return;
  return {
    text: candidate, inputBytes, outputBytes,
    keptLineNumbers: kept.map((index) => index + 1), omittedRanges,
    omittedLines: lines.length - kept.length, truncatedLines, truncatedCodePoints,
  };
}
