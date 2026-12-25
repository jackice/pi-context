# Strict R1 automatic scheduling — 0.1.1

The maintainer explicitly authorized strict R1 auto scheduling, npm 0.1.1 publication and opt-in deployment. This changes scheduling acceptance, not the original H5 quality/benefit result. Natural coverage, caching and general benefit remain unestablished. OMP lossy structure compression, R2 and endpoint policies are not enabled.

Default mode remains observe. Explicit `/context auto` or global `mode:auto` enables safe-boundary scheduling. Restore/manual work takes priority. Auto requires consistent public usage/model-window information, a bounded effective-system-prompt/model-visible-message/active-tool-definition heuristic cross-check, pressure >=60%, verified R1 plan net savings >=4,000 estimated tokens, and four completed execution turns by default. Cooldown derives from active-branch journal-matched edit IDs and survives reload/fork lineage; configured zero disables cooldown. Unknown estimates, rounds or conflicts skip work. No forced continuation, compaction or model request.

## Final local verification

- `bun run typecheck`: pass.
- `bun test tests/contract/auto.test.ts tests/contract/runtime.test.ts tests/contract/entry.test.ts`: 48 pass, 0 fail.
- `bun run test:unit`: 294 pass, 0 fail.
- `bun run test:contract`: 166 pass, 0 fail.
- `bun run build`: pass; host packages external.
- `node probes/auto-release-preflight.mjs`: pass. Ten controlled local requests, zero remote requests; protected early boundary has zero edits, delayed safe boundary has one auto-prefixed batch. Original 24,600-byte native read remains unchanged, next request contains the 281-byte replacement and complete Anchor.
- `node probes/h6-package.mjs`: pass. Six allowlisted package files; installed tarball, six authorized recovery pages, off restore, uninstall/reinstall and public same-session resume. Original projection equivalent, no duplicate reductions, no cleanup errors.
- Final tarball integrity: `sha512-RJrCa1n9di7+F0AeTwPtIwh8GTO1ylNe525WRxYoLal0PH9uYJFDP0zupl2KgxpZi55nXEkmPU48C6rOcb3HMA==`.

## Independent review

Review found no production-code defect or P0/P1 in the final patch. Pressure regressions cover effective system prompt counted once, inactive tool exclusion, non-visible `details` exclusion, visible bash/summary content, and excluded bash output. The inactive-tool positive control explicitly activates the large definition. Bash output and branch summary each contribute 30,000 tokens, so both must be counted to cross the fixture threshold. Final review requested this discriminating fixture and correction of the evidence paragraph; both were applied and the checks above rerun.

Registry publication and deployment verification are recorded separately when observed. No stable quality or natural-task savings claim follows from controlled fixtures. Production deployment is opt-in; existing session-scoped mode overrides take precedence over global mode changes.
