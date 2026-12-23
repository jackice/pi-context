# Real public source preflight — controlled feasibility only

## Method

`bun probes/structured-real-source-preflight.mjs` copies nine actual tracked pi-context source modules verbatim into an isolated workspace. A local controlled provider requests each file once in serial order. Native read results and the final provider wire must equal the original source bytes. No repeated templates, added source padding, private history, context edits, or remote model calls are used.

This is one deliberately ordered reading sequence, not two natural task executions. It does not show that a model would select this order or read all modules. The offline filter retains unknown provenance and cannot certify a production strategy.

## Observed gate

- 10 local requests, 0 remote, 0 edits.
- All nine native bodies and wire texts match source; no metadata or host truncation in this isolated configuration.
- An early prefix produces zero research-positive proposals under unchanged protection.
- Final history: 9 complete text regions, 8 protected, 1 research-positive (journal.ts), 6,030 estimated net tokens with the filter's explicit lossy footer.
- journal.ts original 25,355 bytes; the separate detailed preview with the same footer is recorded in raw/structured-real-source-preflight.json. Different footer strings in the per-file format summary must not be conflated.
- The first module leaves the 16K suffix and last-two-exchange protection; the other eight remain protected. No threshold is lowered.
- Omitted code includes resource budget checks. Mechanical savings are not fact preservation.
- All original source bytes are checked again unchanged after the run. The temporary host and directory are closed/removed.

Verification: node syntax check; real local-host probe; 24 algorithm/filter tests (107 assertions); typecheck all pass.

## Candidate task boundary

A single future diagnostic task may investigate the journal scan budget and the recovery/control path across these modules. Public instructions should ask for defaults, overflow behavior, projection handling, and authorization rechecks with file/symbol evidence; they must not prescribe tool order, rereads, or mention hidden expected values. Hidden facts must include both retained and omitted branches, including the default entries/bytes, scan_budget_exceeded, canWrite=false, and empty ownership on unknown history. All inputs must be bound to the observed source hashes before freezing any task.

Not yet frozen as an execution task: the preflight deliberately orders reads, and this result covers one codebase and one candidate region. It does not pass the two-independent-task-type gate. No prospective budget or runtime integration is authorized here. The small structured-task-specs.mjs fixtures remain checker-only and are not promoted.
