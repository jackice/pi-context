# pi-context

Recoverable strict tool-output deduplication for Pi. Version `0.1.6` is the current alpha release; `0.1.3` adds source-neutral verified TUI transcript notices, `0.1.1` adds explicitly enabled automatic scheduling for strict R1, `0.1.4` fixes symlink-installed tool collision detection, `0.1.5` adds restore snapshot gating and targeted recovery for oversized histories, and `0.1.6` aligns oversized targeted recovery with full journal ownership validation. It is **not a general-purpose or lossless context compressor**, and broad natural-task benefit remains unestablished.

## Status and limitations

Scoped functional-safety acceptance passed on Pi 1.9.1: strict native-read deduplication, persisted ownership reconciliation, independently authorized recovery, safe-boundary restore, branch isolation and isolated package roundtrips. This does not establish broad compatibility or natural-task benefit. The original H5 quality/benefit gate remains unaccepted. Log reduction (R2), endpoint deduplication and lossy structured compression remain disabled. Verified commits and restores render a TUI-only transcript notice; these notices do not enter model context and are not appended for uncommitted drafts.

Natural-history discovery did not establish eligible opportunities under the current conservative rules. Expect frequent no-ops. Token reduction is an estimate, not provider billing or quota savings. Context edits do not shrink the Session file.

## Installation and opt-in use

Install the explicitly pinned version with `pi install npm:@jackice/pi-context@0.1.6`, then reload or restart Pi. The package remains on the conservative `alpha` distribution tag. To build the source locally with an existing Pi installation:

```sh
bun install --ignore-scripts
bun run build
npm pack --dry-run
```

Load only `dist/index.js` through Pi's public extension loader. Do not load anything under `probes/` in daily sessions. Start with an isolated agent directory and synthetic project. Default mode is `observe`; no production configuration is changed by building this repository. Do not upgrade Pi to install this extension.

## Commands

- `/context`: verified status and failure reasons. In interactive sessions, each verified batch also appends one `Shaken`, `Partially shaken`, or `Restored` transcript notice; reloading the same branch does not duplicate it.
- `/context off` / `/context observe` / `/context auto`: stop new pruning, enable manual requests, or explicitly enable automatic strict R1 scheduling. Mode changes persist only in the active session branch.
- `/shake preview`: read-only plan; it neither schedules work nor promises savings.
- `/shake`: schedule one attempt at the next safe completed tool boundary. It does not call a model or immediately change the next request. No candidates ends the request as a no-op; it is not continuous background pruning.
- `/shake cancel`: cancel an unsubmitted request.
- `/context recover <entry-id> [cursor]`: independently authorized original-text pagination without a model call. The `context_recover` tool uses the same per-page checks.
- `/context restore [entry-id]`: confirm and schedule reverse edits at a safe boundary, including in off mode.
- `/context restore cancel`: cancel remaining unsubmitted restoration work.

Reading originals does not restore model context. Recovery is limited to verified reductions in the active branch; arbitrary paths, sessions and forged references are rejected. UTF-8 cursors are byte offsets. Requests can remain pending when no safe tool boundary is reachable. Failed/unknown state is never proof of completion.

## Safety and compatibility

Only strictly identical, complete native-read results with verified runtime identity can be reduced. Different versions, uncertain paths/ranges, parallel or incomplete exchanges, errors, mixed content, unknown tools and independent metadata stay unchanged. Recent 16K estimated tokens and two execution turns remain protected. A complete, original visible Anchor is required at reduction time and is not reduced again.

Source-enriched read results with independent metadata remain unchanged; pi-sources can therefore make Shake a no-op. Companion workflow approval/tool policies remain authoritative and may reject model-triggered recovery. This project does not modify companion extensions to bypass their policies.

Native compaction is controlled by Pi. Verified historical references in native summaries do not promise raw text remains visible. Recovery still requires the original Session, branch/hash verification and fresh authorization. This extension does not reconstruct checkpoint-external context or override native compaction.

Journal reconciliation is bounded, by default 2,000 ancestor entries and 8 MiB. Exhaustion fails closed with `scan_budget_exceeded`: writes and recovery are unavailable when ownership is unknown. This is a large-session limitation, not unbounded-history support. Wildcard peers follow the host loader contract; Pi 1.9.1 is the verified baseline, not certification of every future release.

## Configuration

Configuration is read only from `pi-context.json` in the public Pi agent directory, normally `~/.pi/agent/`. No file is needed for defaults. Project instructions are never configuration. Invalid configuration disables new pruning but does not bypass recovery authorization.

```json
{"version":1,"mode":"observe","protectRecentTokens":16000,"protectRecentExecutionTurns":2,"minSavingsTokens":4000,"targetSavingsTokens":8000,"autoPressureRatio":0.60,"minRegionTokens":400,"maxEditsPerBoundary":16,"minTurnsBetweenAuto":4,"maxScanEntries":2000,"maxScanBytes":8388608,"maxRecoveryBytes":16384,"enableLogReduction":false}
```

Unknown fields are rejected. Protection/savings floors cannot be lowered below defaults. Limits: 1–64 edits, 4–16384 recovery bytes, up to 10,000 scan entries and 32 MiB. R2 remains disabled even if its configuration field is accepted.

Auto remains opt-in: set `mode` to `auto` in the global file or run `/context auto`. At safe completed execution boundaries, restore work and manual requests take priority. Auto requires reliable public context usage and model-window information, at least 60% estimated pressure, at least 4,000 estimated net tokens saved, and, by default, four completed execution turns since the last verified successful automatic batch (`minTurnsBetweenAuto`, where zero disables cooldown). Unknown pressure, conflicts or incomplete ownership scans produce a no-op. Automatic scheduling never widens R1 eligibility or recent protection, calls a model, forces continuation, or overrides native compaction. `/context` reports the automatic state and skip reason. Frequent no-ops are expected; automatic scheduling does not establish cache-aware savings. Revert to `/context observe` or `/context off` to stop automatic edits.

## Disable, restore and uninstall

Use `/context off` to stop new reductions. Confirm and schedule `/context restore`, reach a safe tool boundary, then inspect verified status before removing the extension. Uninstall does **not** undo persisted edits. Keep the original Session for authorized recovery. If restore cannot complete, preserve the Session and explicitly accept the residual projection; do not claim context has been restored. Reinstallation does not automatically undo or replay old plans.

## Development and evidence

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run test:unit
bun run test:contract
bun run build
npm pack --dry-run
```

CI uses synthetic unit/contract fixtures and no personal credentials. Real-host and provider evidence was collected separately; private/raw logs are intentionally excluded from Git. The local checkout may contain additional diagnostics that are not part of the public source snapshot. Tests do not establish natural-task benefit. Automatic strict R1 scheduling is separately verified for 0.1.1 and later; it does not convert the original H5 benefit gate into a pass.

ESM output keeps packages external and does not bundle Pi or pi-tui. License: MIT.
