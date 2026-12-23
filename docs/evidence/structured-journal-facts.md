# Journal investigation fact rubric — offline draft

## Scope

Nine semantic fact groups cover scan defaults, history/projection exhaustion, recognized recovery history, per-page authorization, post-await scope/hash checks, unknown pending state, verified restore completion and safe boundary ordering. Inputs are the nine exact source hashes from `structured-real-source-preflight.json`. Only journal.ts was a research-positive region in that controlled reading sequence; other modules stayed protected. Per-file preview omissions for protected modules are hypothetical, not actual controlled-preflight omissions.

## Review

An independent read-only review found no P0/P1 and confirmed the nine core fact groups against current source. It identified P2 completeness gaps: projection's owned-anchor guard, explicit journal_conflict vs scan_budget_exceeded behavior, scope_changed, source-anchor coverage, separate scan/projection constants, recognized historical edit vs current ownership, hidden scalar binding, and hypothetical omission scope. Revisions add those distinctions and anchors, explicit offline-filter qualification per fact, and task JSON binding. The runtime evidence symbol list was also completed (P3).

Final independent closure: limited READY for the revised offline fact rubric and local materialization allowlist; no remaining P0/P1/P2 findings. This is not READY for execution or compression-quality evaluation. Future model answers still require independent semantic grading.

## Local verification

Run:

```
node --check tests/eval/structured-journal-facts.mjs
node --check probes/structured-journal-facts.mjs
bun probes/structured-journal-facts.mjs
node probes/structured-journal-workspace.mjs
```

Result: 9 fact groups, 27 receipt-schema negative checks, all 9 source hashes matched. No remote calls. Receipt rejection checks verify bookkeeping only; no model answers have been graded. Semantic grading must allow correct paraphrases and additional valid evidence, reject omitted/contradictory claims, and separately assess absent-context uncertainty rather than rewarding guesses from a different constant.

## Remaining gates

- Revised rubric and local materialization allowlist independently closed; this does not authorize execution or establish compression quality.
- Local materialization allowlist test now passes: exactly nine hash-bound public modules plus TASK.txt, rejecting an extra hidden file or mutated source before any write. Temporary directory cleanup passed. `node probes/structured-journal-workspace.mjs` generated `raw/structured-journal-workspace.json`.
- This does not verify a future collector or sandbox file access: no model session was launched. Hidden task/rubric files must never enter tool-visible inputs, and a future runner requires its own boundary check.
- Natural reading order/eligibility remains unknown; one controlled positive region is not two task types.
- New strategy journal/recovery and metadata/projection capability checks remain incomplete.
- No prospective execution budget, runtime strategy, production edit or automatic mode is authorized. `executionApproved:false` remains unchanged.
