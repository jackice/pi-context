import { createHash } from "node:crypto";

export function paginateOriginal(
  text: string,
  cursor = 0,
  maxBytes = 16384,
): {
  text: string;
  startByte: number;
  endByte: number;
  nextCursor: number | null;
  totalBytes: number;
  originalHash: string;
} {
  if (!Number.isInteger(maxBytes) || maxBytes < 4 || maxBytes > 16384) {
    throw new RangeError("maxBytes must be an integer from 4 to 16384");
  }
  if (!Number.isInteger(cursor) || cursor < 0) {
    throw new RangeError("cursor must be a nonnegative integer UTF-8 boundary");
  }

  let totalBytes = 0;
  let startIndex = cursor === 0 ? 0 : -1;
  let endIndex = 0;
  let endByte = cursor;
  const byteLimit = cursor + maxBytes;

  // 扫描完整原文，拒绝当前页以外的不成对 surrogate。
  // 同步记录字符串索引与字节偏移，避免分配完整 UTF-8 缓冲区。
  for (let index = 0; index < text.length;) {
    if (totalBytes === cursor) startIndex = index;
    const codeUnit = text.charCodeAt(index);
    let codeUnits = 1;
    let byteWidth: number;
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const lowSurrogate = text.charCodeAt(index + 1);
      if (!(lowSurrogate >= 0xdc00 && lowSurrogate <= 0xdfff)) {
        throw new TypeError("Original text contains an unpaired surrogate");
      }
      codeUnits = 2;
      byteWidth = 4;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new TypeError("Original text contains an unpaired surrogate");
    } else {
      byteWidth = codeUnit <= 0x7f ? 1 : codeUnit <= 0x7ff ? 2 : 3;
    }
    const nextByte = totalBytes + byteWidth;
    if (totalBytes >= cursor && nextByte <= byteLimit) {
      endIndex = index + codeUnits;
      endByte = nextByte;
    }
    totalBytes = nextByte;
    index += codeUnits;
  }

  if (cursor === totalBytes) startIndex = endIndex = text.length;
  if (startIndex === -1) {
    throw new RangeError("cursor must be within the original at a UTF-8 boundary");
  }

  return {
    text: text.slice(startIndex, endIndex),
    startByte: cursor,
    endByte,
    nextCursor: endByte === totalBytes ? null : endByte,
    totalBytes,
    originalHash: createHash("sha256").update(text, "utf8").digest("hex"),
  };
}
