# Native Pi format feasibility — controlled local samples

## Scope

Two independently authored synthetic source shapes reflect interface-field mapping and delivery-path investigation. A local controlled provider requests each file exactly once through the real Pi native `read`. No private source, remote provider, extension replacement, context edit, or production configuration is used.

This is **not** two independently observed natural task types, a semantic-quality assessment, a recent-protection test, or F1 acceptance. The fixtures repeat function templates and may exaggerate algorithmic compression relative to real projects. The algorithm is explicitly lossy.

## Reproduce

```sh
bun probes/structured-native-format.mjs
bun test tests/eval/structured-tool-text.test.ts tests/eval/structured-coverage.test.ts
bun run typecheck
```

## Observed result

- Three local provider requests, zero remote requests, zero context edits.
- Both persisted native tool results contain exactly one text block, with `isError=false`, matching call IDs, and exact original source bytes including final newline.
- Both source bodies also match the subsequent actual serialized provider request. Neither result has `details` or `structuredContent` in this isolated host configuration.
- Unlike the private historical wrappers, these outputs contain no added line numbering, file tags, editing instructions, or truncation footer.
- Interface mapping fixture: 12,980 input bytes → 1,085 proposal bytes, including explicit lossy footer.
- Delivery path fixture: 16,676 input bytes → 1,160 proposal bytes, including explicit lossy footer.
- Both inputs exceed the 400 estimated-token threshold. No production eligibility follows: recent-window protection and tool-observation provenance for a new strategy are not implemented or evaluated here.
- All 24 directed algorithm/filter tests pass (107 assertions); typecheck passes.
- The probe closes the host and local HTTP server and removes its synthetic temporary workspace. It saves only an aggregate synthetic result in `raw/structured-native-format.json`.

## Gate status

`taskTypeCoverageGatePassed=false`, `productionQualified=0`, `naturalTaskExecutions=0`. F0/F1 remain incomplete. The public host format supports a narrowly demonstrated byte-preserving extraction path; this does not prove full metadata contracts across other providers, host versions, tool overrides, or truncation/ranged reads.

## Next prerequisite

Freeze two meaningful synthetic task specifications with hidden fact assertions and independent reference answers. Review them independently before any prospective model budget request. Natural tool selection, the unchanged recent-protection windows, provenance, and preservation of omitted facts must be measured rather than forced. No runtime write path or automatic mode is authorized by this result.
