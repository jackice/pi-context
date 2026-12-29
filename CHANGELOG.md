# Changelog

## 0.1.6 — 2026-12-29

- Align oversized targeted recovery with full journal ownership validation: check entry IDs, parent ancestry, raw-entry ordering, prior target edits, batch uniqueness, finalize `plannedCount`, and strict replacement shape.
- Bound targeted recovery scans to a single pass with a hard 10,000-entry / 32 MiB ceiling.

## 0.1.5 — 2026-12-29

- Gate restore draft submission on a valid current snapshot.
- Allow authorized recovery of a uniquely verified target when full journal reconciliation exceeds the scan budget, without skipping ownership or hash checks.
- Sync README installation and version notes with the current alpha release.

## 0.1.4 — 2026-12-28

- Resolve real paths before comparing the registered `context_recover` tool with this extension so symlinked Pi installations do not trigger a false collision.

## 0.1.3 — 2026-12-28

- Show verified transcript notices for every committed shake regardless of whether scheduling was manual or automatic; omit source labels and tolerate legacy persisted source fields.

## 0.1.2 — 2026-12-28

- Show verified `Shaken`, `Partially shaken` and `Restored` records in the interactive transcript after reconciling committed edits; keep notices out of model context and deduplicate by batch across reload/tree.

## 0.1.1 — 2026-12-23

- Add opt-in automatic strict R1 scheduling at safe completed execution boundaries.
- Retain default observe mode, protected recent exchanges, full Anchors, verified ownership and authorized recovery.
- Require observable context pressure, minimum net savings and branch-scoped cooldown after verified commits.
- Preserve restore/manual priority and expose automatic skip reasons without extra model calls.
- Keep lossy structured compression, R2 and endpoint policies disabled. Natural-task coverage, caching and overall benefit remain unestablished; the original H5 gate has not passed.

## 0.1.0-alpha.2 — 2026-12-22

- Declare host-provided runtime packages as wildcard peers and keep local development versions separate to avoid duplicate runtime modules.

## 0.1.0-alpha.1 — Unreleased

- Prepare an opt-in experimental observe/manual strict native-read deduplicator.
- Preserve complete visible Anchors, protected recent exchanges and positive net savings.
- Add persisted prepare/edit/finalize ownership, branch-scoped scheduling and partial-write reconciliation.
- Add independently authorized UTF-8 recovery and confirmed safe-boundary restore, including off mode.
- Bound journal scanning and report unknown/failed state without claiming successful restoration.
- Distinguish live tool evidence from verified historical native-summary references.
- Keep auto, R2 log reduction, endpoint deduplication and custom rendering disabled.
- Natural-task coverage, broad quality and cost benefits remain unestablished; the original H5 gate has not passed.

This is not a stable release. Publication and daily-environment deployment require separate approval.
