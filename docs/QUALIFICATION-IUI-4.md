# IUI-4 — Interactive Workspace

Date: 2026-12-07. Base: IUI-3B `844b2ec`.
Node v24.22.3; integration siblings Connect `28556af` and Registry `3012a91`.

**Verdict: GO for automated MVP qualification; real browser QA open.**

## Delivered

- Default workspace shows independent, pinned branch panels, with the original
  graph inspector still available. Up to four visible branches.
- Single-revision batch read of graph and selected panels; bounds and
  duplicate/unknown IDs rejected.
- Per-panel surface editing, inference composer, run/approval/artifact
  monitoring and branch-local context chat. No implicit inference on chat
  records or surface edits. Context scope and provenance remain inspectable.
- Independent refresh regions; focused draft stays mounted while a sibling
  updates. Old snapshots cannot reinstate unpinned panels.
- Explicit convergence from pinned heads, preserving sources.
- All existing runtime contracts, loopback security, OCC and stale-response
  guards retained.

## Observed automated evidence

| Check | Result |
| --- | --- |
| Full test suite (including integration siblings) | 49/49 PASS |
| Workspace snapshot coherence, isolation, invalid pin lists, cross-origin denial | PASS |
| Parallel simulated runs with A paused, B complete; local edit, approval, convergence, replay | PASS |
| Client DOM double: simultaneous panels, separate branch requests, editing during sibling refresh | PASS |
| Client DOM double: late snapshot discarded after unpin | PASS |
| Standalone simulated launcher with seeded interactive workspace | PASS |
| Syntax check and git diff --check | PASS |

## Manual browser acceptance

1. Launch npm run explorer. Default workspace contains architecture and prototype.
2. Launch the README's two-run scenario and verify the approval does not
   hold up the sibling run. Check both artifacts and surface state.
3. Type into A while B streams. Verify B remains live and A's focused field
   survives background updates. Exercise keyboard and narrow layout.
4. Add a context turn and verify it appears only on its branch.
5. Pin and unpin; converge selected heads; verify sources survive and the
   new branch is offered. Open Graph inspector and verify deterministic replay.
6. Check console, SSE reconnect, native focus and responsive visual layout.

## Limits / unproved

No browser executable is available in this executor; DOM doubles do not
qualify visual rendering or native accessibility. TypeScript compiler is
not installed here, so strict typecheck was not rerun. Ollama live was not
rerun. Pin preferences are session-local; model execution is simulated for
this qualification. A complete A2UI renderer, code sandbox, persistent canvas,
automatic AI synthesis, and real provider-session resumption remain outside
this increment. Context records and run requests are intentionally separate.
