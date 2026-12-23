# Structured tool compression: F0 audit record

Status: partial; source extraction boundary verified, no runtime or distribution approval.

## Frozen upstream identity

Commit: `95573017c5dbbce23a03b38b9db43bed0d8a1d3b` in [oh-my-pi](https://github.com/can1357/oh-my-pi/tree/95573017c5dbbce23a03b38b9db43bed0d8a1d3b).

| File | SHA-256 |
| --- | --- |
| packages/utils/src/shake-text.ts | a094dcf1109f222559f22fdb350152170bff42f13bc797c15539e2eda8304804 |
| LICENSE | 16c45f9d667442781f03fa198914cc39abcaa48ec5ed8f644643e554ca2fbf63 |
| packages/utils/LICENSE | 90179611795093ae17d4a6bc6e06da450a8e54bbeb147a065b4127e1e4b407a7 |

Both license files are MIT. The package license names Can Bölük and Stencil Labs, Inc.; the root also names Mario Zechner. Retain the complete root and package copyright notices and full MIT permission/disclaimer when extracting substantial code. No separate NOTICE was found at the checked root/packages/utils locations; this is not an assertion about the entire repository.

## Exact proposed extraction closure

`CompactShakeTextOptions`, `clampLine`, `compactShakeText`, `SIGNAL_LINE`, and the four default compact constants form a self-contained JavaScript/TypeScript closure. They use no imported functions. The file-level spill-url import is referenced by other exports, not this closure.

Do not copy the entire module: exclude spill URL parsing/rendering, placeholder/matching protocols and block matching. Do not add @oh-my-pi/pi-utils, omptype, pi-natives or Bun runtime requirements. The package's declared dependencies do not become dependencies of the isolated pure closure.

The pure selection closure has now been adapted into `probes/lib/structured-tool-text.ts`, for offline use only. `THIRD_PARTY_NOTICES` retains the complete frozen root and utils licenses and identifies the source commit and adaptation changes. The npm files allowlist includes the notice; `npm pack --dry-run --json` confirms its inclusion. No release or deployment was performed. The adaptation is not imported by the runtime entry point.

## Offline extraction verification (2026-12-23)

Consumer tests first exposed four missing compression behaviors; after implementation, `bun test tests/eval/structured-tool-text.test.ts` passed 9 tests / 33 assertions. `bun run typecheck` passed. The pack dry run contains six files including the complete notice.

Adaptation differences: UTF-8 byte/input limits, rejection of malformed Unicode and mixed newline styles, Unicode code-point-safe line clamps, CRLF preservation, and explicit omitted ranges / truncated-line / removed-code-point counts. Footer bytes are included before accepting positive byte savings. Character reduction is still not token or provider-wire savings. A test deliberately demonstrates that sampling can omit warning lines: this helper does not establish tool eligibility or quality preservation.

F1 type/protection/coverage classification and independent review are not complete. No historical data was read for this extraction step. Runtime journal and recovery gates below remain unpassed.

## Observed algorithm limitations

The upstream algorithm splits the complete input into lines, samples structural signals when their count exceeds the middle budget, clamps lines using UTF-16 slice, and accepts output below 60% of original character length. Signal sampling may omit warnings/errors; line clamps may split surrogate pairs. These are explicit adaptation/test requirements, not safe defaults to inherit silently. Character reduction is not token, wire, cost or quality reduction.

## Public host mechanism versus new strategy evidence

Existing alpha evidence demonstrates public content-only replacement, journal reconciliation and authorized original-text recovery for strict R1. It does not validate a new no-Anchor ownership schema or policy. No claim is made that the present R1 journal can accept structured compression.

Remaining F0 gates: design a separately identifiable policy/schema; reject incompatible or malformed journals; verify content/metadata and serialized wire equality outside replacement; test interrupted prepare/edit/finalize, branch/restart/native compaction, and authorization with the new policy. Use isolated synthetic sessions only. Until these pass there is no runtime write path for the new policy.

## Verification commands

Read frozen files with `git -C oh-my-pi show <commit>:<path>` and hash each stream with `shasum -a 256`. Inspect the frozen utils package manifest and license tree. No model calls, upstream edits, session writes or production configuration changes were performed.
