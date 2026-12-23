# Strict R1 automatic scheduling — 0.1.1

The maintainer explicitly authorized strict R1 auto scheduling, npm 0.1.1 publication and opt-in deployment. This changes the scheduling acceptance scope, not the original H5 quality/benefit result. Natural coverage, caching and general benefit remain unestablished. OMP lossy structure compression, R2 and endpoint policies are not enabled.

Default mode remains observe. Explicit `/context auto` or global `mode:auto` enables safe-boundary scheduling. Restore/manual work takes priority. Auto requires consistent public usage/model-window information, a bounded projection/system-prompt/active-tool-definition heuristic cross-check, pressure >=60%, positive verified R1 plan net savings >=4,000 estimated tokens, and four completed execution turns by default. Cooldown is derived from active-branch journal-matched edit IDs, survives reload/fork lineage, and accepts configured zero. Unknown estimates/rounds/conflicts skip work. No forced continuation, compaction or model request.

## Fresh verification

- `bun run typecheck`: pass.
- `bun test tests/contract/auto.test.ts tests/contract/runtime.test.ts tests/contract/entry.test.ts`: 45 pass / 0 fail.
- `bun run test:unit`: 294 pass / 0 fail.
- `bun run test:contract`: 163 pass / 0 fail.
- `bun run build`: pass; host packages external.
- `node probes/auto-release-preflight.mjs`: pass; real isolated Pi + controlled local provider, no remote requests. Explicit auto activation makes zero provider calls. Protected early boundary produces 0 edits, delayed safe boundary produces 1 auto-prefixed batch, native read original 24,600 bytes retained, next provider payload replacement 281 bytes and full Anchor retained. Ten local requests only.
- `node probes/h6-package.mjs`: pass; six package files, installed tarball loading, six authorized recovery pages, off restore, uninstall/reinstall, public same-session resume, original projection equivalent and no duplicate reductions. No cleanup errors.
- Final tarball dry-run: six allowlisted files, no bundled dependencies; SHA-512 integrity `sha512-d1yM3RQYRfVP7xN5ImdFRVHgeYfUnCU7xWzU8ClJIMYI4pFIXWxtHzqOl0FqoboLk96ugyFPtc8unss+IqtuZQ==`.

Independent review found no P0/P1 and two P2 pressure overestimation issues: persisted system prompt counted twice and inactive tool schemas counted. Both were fixed; regression tests now pass. A post-fix independent review response is pending. Registry publication and deployment checks remain pending. No stable quality or natural-task savings claim follows from controlled fixtures. Production deployment is explicitly authorized: preserve/backup config, pin 0.1.1, enable auto explicitly, and avoid model calls in user sessions. Existing session-scoped mode overrides take precedence over global mode changes.
