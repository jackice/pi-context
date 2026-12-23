# Structured tool F1 task and format verification

Date: 2026-12-23
Status: source-context verification complete; F1 gate NOT PASSED.

## Method and scope

Only the four positive sources from the frozen v3 report were read locally. Source SHA-256 was checked before and after the detailed binding pass. Each positive region was bound to its historical tool-result entry ID/text hash and the preceding user-task entry ID/text hash. These bindings are private, mode 0600, at `~/.pi/agent/pi-context-eval/structured-coverage-20261223-reviewed-v3/format-review-source-bindings.json`. No raw task text, private source paths or business code are reproduced here. No current working-tree source was read to infer historical format. No remote model call occurred.

## Task context classification

| Anonymous source | Historical user-request context | Regions | Qualification limit |
|---|---|---:|---|
| source-71 | Cross-layer client/server API inventory and documentation | 9 | Code comprehension/documentation, not feature implementation or refactoring |
| source-102 | Investigating uploaded-file path behavior and environment differences | 2 | Bug investigation, not proof of an executed fix |
| source-103 | Tracing consumer-message field mapping and persistence behavior | 2 | Code comprehension/data-flow analysis, not an implementation task |
| source-236 | Project architecture, query layering and API behavior/change-feasibility analysis | 2 | Mixed analysis conversation, not proof of workflow implementation |

Classification is based on actual historical user instructions associated with each region, not source suffixes or keyword-only labeling. These are source-scoped research observations, not independent task runs or globally deduplicated regions. No claim is made that all six original H5 classes are covered.

## Actual content format

All 15 positive bodies are **numbered source listings embedded in a read-tool envelope**. The inspected portions contain JavaScript request functions or Java imports, classes, methods and annotations. They are not merely JSON configuration renamed as source. However, all contain file/line identity and editing-instruction envelope text. Eight additionally contain historical truncation/range indications; seven have no detected such indication, which is not proof of completeness.

The initial import/declaration regex matched zero because the real body has line-number prefixes. Removing prefixes for local inspection showed actual source syntax; prefixes were not removed from the compressor input or the historical evidence.

These envelopes and truncation semantics have not been authenticated against a public native/compatible read contract. They cannot be treated as plain source format or production-eligible tools solely from their historical `read` name and path suffix. No wrapper stripping, truncation-warning removal, synthetic provenance or parser fallback was performed.

## Gate decision

- Original algorithmic v3 figures remain 4 files / 15 raw source-research proposals, not qualified coverage.
- Verified native/compatible identity: unknown for all 15.
- Verified supported plain-source envelope: zero.
- Task types with independently verified **supported-format** positive opportunity: zero.
- F1 two-type investment gate: **not passed**.
- F2 calls, runtime strategy, manual/auto activation and release: not authorized by this result.

Next decision must explicitly choose whether to study this numbered-read envelope through its public implementation contract or seek native-Pi plain-text opportunities. This review does not silently broaden the approved plain-text filter or erase the raw findings. Existing alpha.2 and strict R1 are unchanged.
