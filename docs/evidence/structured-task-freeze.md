# Structured tool semantic task seeds

Status: independent review NOT_READY for compression-quality task use. Revised fixtures are checker-only unit inputs, not prospective compression tasks. No runtime strategy or prospective execution is authorized by this record.

## Files

- `tests/eval/structured-task-specs.mjs`: independently authored interface-field mapping and delivery failure-policy task seeds. Public prompts and source maps are separate from hidden answers/evidence in the module; the module itself must never be copied into a model workspace.
- `probes/structured-task-freeze.mjs`: deterministic reference and negative checks plus a hash manifest in `raw/structured-task-freeze.json`.

## Local verification

Run `node --check tests/eval/structured-task-specs.mjs`, `node --check probes/structured-task-freeze.mjs`, and `node probes/structured-task-freeze.mjs`.

Two reference reports accepted. All 43 per-fact omission/wrong-value/evidence and input-mutation/extra-field negative checks rejected. The manifest binds prompt, each original source, hidden facts and evidence hashes. No private source or remote request is involved.

## Explicit limitations

These are checker-only unit fixtures, not compression-quality workloads. The source files are below the default 400-token threshold and their complete context is below 16K: they cannot produce eligible regions with unchanged protection. No padding, compulsory reread, or reduced protection threshold is authorized. Task-type coverage, natural executions, and production qualification remain zero.

Reference reports are manually derived from the source; the deterministic checker is not independent proof of reasoning quality. Revised prompts define scalar types, source-field tracing and expression serialization. The ambiguous attempt field is renamed parkFromAttempt. Evidence may include extra valid exported-symbol references; protected files are compared by name and bytes independent of key order. Negative checks retain wrong and omitted facts and invalid evidence rejection. These changes do not replace independent review of future realistic workloads. Hidden fact definitions are local evaluation data: runtime workspace separation still needs an integration test before model execution. Final answers and reference implementations must never enter tool-visible files or failure diagnostics.

## Independent review findings

The reviewer found P1 ambiguity in exact-answer serialization, P1 ambiguity in maxAttemptInclusive, and P1 lack of any possible eligible source region; P2 issues covered evidence supersets, file-map ordering, and unverified hidden-workspace claims. The scoring ambiguities and P2 issues were revised locally, with explicit order/superset acceptance checks. The compression workload finding remains open: the present fixtures are deliberately downgraded to checker-only scope, not relabeled READY or counted as two-type coverage. Meaningful long workloads and runtime hidden-data isolation require separate implementation and review before any budget request.

Existing native-format fixtures remain controlled repetitive-format probes and are not reused as these task sources. This freeze does not establish F0 journal/recovery compatibility, F1 two-type potential coverage, or F2 quality acceptance. The installed alpha and production entrypoints are unchanged.
