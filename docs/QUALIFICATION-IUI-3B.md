# IUI-3B — Explorer hardening

Date: 2026-12-07. Base: IUI-3 `3cfa49f`. Node v24.22.3.
Sibling integration dependencies: Connect `28556af`, Registry `3012a91`.

**Verdict: GO for automated headless/gateway qualification; browser QA remains open.**

## Changes

- Simulated launcher no longer evaluates Inference Connect imports; the live
  Ollama dispatcher is dynamically loaded only in live mode.
- Latest refresh and provenance requests win; stale branch workspaces cannot
  replace the selected one. Old branch controls are cleared immediately during
  navigation and commands target the branch captured when rendered.
- Graph lanes and nodes are keyboard-operable with Tab, Enter and Space;
  accessible names, selected state, focus styling and graph focus restoration.
- Local state editors are available on component-based and declarative surfaces,
  with expected revision and no inference dispatch. Code-based remains metadata
  only. Focused forms are retained during background refresh including movement
  from field to action. Revision conflicts remain explicit rather than overwriting.
- No new runtime dependency or change to authority/permission boundaries.

## Observed evidence

| Verification | Result |
| --- | --- |
| Full `npm test` with the sibling dependencies | 44/44 PASS |
| Out-of-order workspace and provenance responses (DOM double) | PASS |
| Captured branch + expected revision + literal string edit (DOM double) | PASS |
| Keyboard activation and focused-form preservation (DOM double) | PASS |
| Standalone simulated launcher in isolated temp directory, HTTP capabilities | PASS |
| Local declarative edit during simulated approval, completion without overwrite | PASS |
| Client JavaScript syntax, diff whitespace | PASS |

No actual Chromium executable was available in the execution environment, and
the originating browser was not connected. DOM-double tests are not evidence
of actual SVG rendering or native focus behavior. Strict TypeScript typecheck
not rerun because tsc is not installed in this environment. Live Ollama was not
rerun; its dispatcher was extracted without changing its execution semantics.

## Manual browser acceptance

1. Launch `npm run explorer` and open the URL displayed by the launcher.
2. Select architecture and prototype rapidly; verify the selected lane matches
   the workspace and no previous branch's controls remain.
3. Tab through graph lanes and nodes, activate with Enter or Space, check focus.
4. Select architecture, Runs & artifacts, prompt `approve`, target Analysis
   summary. Run and wait for approval.
5. Open Surfaces, edit Analysis summary text, Apply. Return to Runs & artifacts,
   Approve. Verify completed run, generated artifact, and preserved local text.
6. Repeat with Reject, check cancelled status; verify replay.
7. Check visual layout, native keyboard behavior, console and SSE reconnection.
