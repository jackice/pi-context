# Structured tool F1 filter component

Date: 2026-12-23
Status: code/filter review limited READY; task-context and format verification completed with unsupported numbered-read envelopes. F1 gate not passed.

## Scope

`probes/lib/structured-coverage.ts` consumes offline research regions, never host events or production drafts. It imports the existing production estimator and the offline MIT-adapted selector. No runtime entry imports it. All historical tool identities remain unknown and `productionQualified` is always zero.

The caller must independently establish pairing, complete exchanges, recent protection and format. The component does not infer these facts. In particular, `format: source` is caller-supplied research classification, not a proven historical type or an allowlist for production.

## Filtering

Only single plain text read results marked as paired, complete, outside recent protection and source research are analyzed for potential savings. Error results, unknown tools/roles, recovery results, mixed blocks, extra text-block fields, details/structuredContent, unknown/config/machine/test/diff/diagnostic formats and diagnostic signals are excluded. This conservative signal exclusion can have false negatives; absence of signals is not a safety proof.

Limits: default 2,000 regions, 8 MiB accumulated plain text. Exceeding a limit invalidates the aggregate, with no partial savings reported. Every positive proposal includes the actual research footer in both UTF-8 and token calculations. Source savings are a separate lossy research layer, not usable production coverage or billing savings.

## Verification

Behavior-level RED: 2 failed / 2 passed before implementation (missing positive result and missing budget failure).

After final code edit:

- `bun test tests/eval/structured-tool-text.test.ts tests/eval/structured-coverage.test.ts`: 13 passed, 0 failed, 76 assertions.
- `bun run typecheck`: passed.

Initial component step read no historical source. The subsequent bounded scanner read only the existing frozen authorized source manifest. No model calls; no changes to installed alpha, production src or other extensions.

## Remaining gate

The initial 15-test implementation and its 260-source / 88-proposal output are superseded and must not be used for acceptance: independent review found recent-window, current-turn, metadata, pairing, context-injection and denominator defects.

After synthetic RED (6 new failures) and fixes, final targeted verification passed 22 tests / 98 assertions and typecheck. An independent output directory was used for the same frozen 261-source manifest: 149 analyzed, 111 conservatively rejected, 1 changed source skipped. Four analyzed files contain 15 positive source-research proposals. Production qualification remains zero. The smaller analyzed denominator reflects whole-source fail-closed pairing and resource checks, not verified absence of opportunities in rejected sources. Rejection reasons are currently aggregated as rejected and must not be interpreted as a breakdown by cause.

The v2 report is superseded for acceptance by the malformed-record correction. Current private report: `~/.pi/agent/pi-context-eval/structured-coverage-20261223-reviewed-v3/report.json`. No original text or paths appear in the report. Source hashes were checked before and after analyzed inputs. Every valid row passed the partition check: singleText = protectedSingleText + noProposal + nonpositiveNet + sourceResearchPositive. typeUnknown is a subset count; algorithmReducible is counted before token-net filtering, while noProposal includes byte/selector/footer rejection. These counts are per-file ancestors and may overlap; they are not global unique regions, verified format safety, task categories or billing savings.


## Malformed-record revision

The second review found four further P2 issues: null/primitive message entries could be skipped during pending calls; non-message entries could masquerade as assistant messages; missing isError could be treated as success; missing tool names could pair and consume protection slots. New consumer tests first failed twice, then the converter was changed to reject these records at source scope. UTF-8 decoding in the scanner is now fatal rather than replacement-based.

After final code edits: 24 tests passed, 0 failed, 107 assertions; typecheck and scanner syntax check passed. The same frozen manifest was rescanned into v3: 261 files, 149 analyzed, 4 positive sources / 15 research proposals, productionQualified 0, categoryGate not-reviewed, remoteRequests 0. These unchanged counts do not mean the previous defects were harmless. Original record order validation and genuine source-format verification remain limitations; no production inference is allowed. Independent review confirmed all four malformed findings closed with no directly related blocker; limited code/filter READY only. The reviewer did not access private inputs or verify the historical counts.

Independent code/filter review is limited READY. Cross-checking the four positive sources against the twelve previously category-reviewed windows found no exact source-path plus source-hash matches, so category labels were not inherited. Subsequent local inspection bound all 15 regions to actual historical task instructions and text hashes: API inventory/documentation, bug investigation, consumer data-flow analysis and mixed architecture/API analysis. All 15 bodies are numbered source listings in read-tool envelopes; 8 have truncation/range indications. Native/compatible tool identity and supported-envelope semantics remain unverified. They cannot count as plain-source qualified coverage. See `structured-tool-format-review.md`: supported-format positive task types = 0; F1 gate remains not passed. No F2 call is authorized by these tests.
