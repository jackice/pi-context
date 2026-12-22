export function estimateTokens(text: string): number {
  let weighted = 0;
  for (const char of text) weighted += (char.codePointAt(0) ?? 0) > 0x7f ? 1 : 0.25;
  return Math.ceil(weighted);
}

export function isWellFormed(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const value = text.charCodeAt(i);
    if (value >= 0xd800 && value <= 0xdbff) {
      const next = text.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (value >= 0xdc00 && value <= 0xdfff) return false;
  }
  return true;
}
