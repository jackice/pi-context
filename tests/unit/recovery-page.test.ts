import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { paginateOriginal } from "../../src/core/recovery-page.js";

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

describe("paginateOriginal", () => {
  test("returns original text and half-open UTF-8 offsets with default arguments", () => {
    const text = "原文😀\r\n";
    expect(paginateOriginal(text)).toEqual({
      text,
      startByte: 0,
      endByte: 12,
      nextCursor: null,
      totalBytes: 12,
      originalHash: sha256(text),
    });
  });

  test("limits the default page to 16384 bytes without discarding a long single line", () => {
    const text = "x".repeat(16385);
    expect(paginateOriginal(text)).toEqual({
      text: "x".repeat(16384),
      startByte: 0,
      endByte: 16384,
      nextCursor: 16384,
      totalBytes: 16385,
      originalHash: sha256(text),
    });
  });

  test("accepts empty original text and its EOF cursor", () => {
    expect(paginateOriginal("", 0, 4)).toEqual({
      text: "",
      startByte: 0,
      endByte: 0,
      nextCursor: null,
      totalBytes: 0,
      originalHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    });
  });

  test("accepts EOF after multibyte text and retains the original hash", () => {
    expect(paginateOriginal("中😀", 7, 4)).toEqual({
      text: "",
      startByte: 7,
      endByte: 7,
      nextCursor: null,
      totalBytes: 7,
      originalHash: sha256("中😀"),
    });
  });

  test.each([
    ["ab中z", 0, 4, "ab", 2],
    ["a😀z", 0, 4, "a", 1],
    ["a😀z", 1, 4, "😀", 5],
    ["中😀z", 0, 6, "中", 3],
    ["é中😀z", 2, 4, "中", 5],
  ] as const)("rounds an end inside a code point backward: %j at %i", (text, cursor, maxBytes, page, endByte) => {
    expect(paginateOriginal(text, cursor, maxBytes)).toEqual({
      text: page,
      startByte: cursor,
      endByte,
      nextCursor: endByte,
      totalBytes: Buffer.byteLength(text, "utf8"),
      originalHash: sha256(text),
    });
  });

  test("marks a page ending exactly at EOF as complete", () => {
    expect(paginateOriginal("a😀", 1, 4)).toEqual({
      text: "😀",
      startByte: 1,
      endByte: 5,
      nextCursor: null,
      totalBytes: 5,
      originalHash: sha256("a😀"),
    });
  });

  test.each(["中文".repeat(500), "😀🧪".repeat(500), "a中😀e\u0301\r\n\r\n".repeat(300)])(
    "reassembles every byte and original hash across minimum-size pages: %#",
    (text) => {
      const pages: string[] = [];
      const originalBytes = Buffer.from(text, "utf8");
      const expectedHash = sha256(text);
      let cursor = 0;
      do {
        const page = paginateOriginal(text, cursor, 4);
        expect(page.startByte).toBe(cursor);
        expect(page.endByte).toBeGreaterThan(cursor);
        expect(page.endByte - cursor).toBeLessThanOrEqual(4);
        expect(Buffer.from(page.text, "utf8")).toEqual(originalBytes.subarray(cursor, page.endByte));
        expect(page.originalHash).toBe(expectedHash);
        expect(page.totalBytes).toBe(originalBytes.length);
        pages.push(page.text);
        if (page.nextCursor === null) {
          expect(page.endByte).toBe(originalBytes.length);
          break;
        }
        expect(page.nextCursor).toBe(page.endByte);
        cursor = page.nextCursor;
      } while (cursor < originalBytes.length);
      expect(pages.join("")).toBe(text);
      expect(sha256(pages.join(""))).toBe(expectedHash);
    },
  );

  test("does not normalize Unicode or newline sequences before hashing or returning text", () => {
    for (const text of ["é", "e\u0301", "a\r\nb", "a\nb", "\uFEFF\u0000"]) {
      expect(paginateOriginal(text).text).toBe(text);
      expect(paginateOriginal(text).originalHash).toBe(sha256(text));
    }
    expect(paginateOriginal("é").originalHash).not.toBe(paginateOriginal("e\u0301").originalHash);
    expect(paginateOriginal("a\r\nb").originalHash).not.toBe(paginateOriginal("a\nb").originalHash);
  });

  test.each([3, 0, -1, 16385, 4.5, NaN, Infinity, -Infinity])("rejects invalid maxBytes %s", (maxBytes) => {
    expect(() => paginateOriginal("private original", 0, maxBytes)).toThrow(RangeError);
  });

  test.each([-1, 0.5, 8, NaN, Infinity, -Infinity])("rejects out-of-range or noninteger cursor %s", (cursor) => {
    expect(() => paginateOriginal("中😀", cursor, 4)).toThrow(RangeError);
  });

  test.each([1, 2, 4, 5, 6])("rejects a cursor within a UTF-8 code point at byte %i", (cursor) => {
    expect(() => paginateOriginal("中😀", cursor, 4)).toThrow(RangeError);
  });

  test.each(["\uD800", "\uDC00", "a\uD800b", "a\uDC00b", "😀\uD800", "\uD800\uD800\uDC00"])(
    "rejects unpaired UTF-16 surrogates, including beyond the requested page: %#",
    (text) => {
      expect(() => paginateOriginal(text, 0, 4)).toThrow(TypeError);
    },
  );

  test("does not reveal original text in validation errors", () => {
    const secret = "PRIVATE-ORIGINAL/绝对路径";
    for (const operation of [
      () => paginateOriginal(secret, -1, 4),
      () => paginateOriginal(secret, 0, 3),
      () => paginateOriginal(`${secret}\uD800`, 0, 4),
    ]) {
      let rejection: unknown;
      try {
        operation();
      } catch (error: unknown) {
        rejection = error;
      }
      expect(rejection).toBeInstanceOf(Error);
      if (rejection instanceof Error) expect(rejection.message).not.toContain(secret);
    }
  });
});
