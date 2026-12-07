# IUI-5A / 5B — Declarative surfaces and contextual actions

Base: IUI-4 Interactive Workspace, `cbfd391`.

## Demonstration

Run `npm run explorer` on a new database. In architecture / Analysis summary:

1. Adjust a number, choice, checkbox or note and Apply.
2. Clear summary is local; Generate summary dispatches a run using the saved
   constraints; Approval demo dispatches the simulated approval path.
3. Observe run status, approval, streaming and artifacts in the same branch.
4. During approval, Apply a newer local change; the late run must not overwrite it.
5. Prototype remains an independent workspace with a legacy surface.

Add surface / interactive declarative accepts an explicit JSON spec and initial
state. There is no automatic inference on rendering or input edits.

## Observed checks

- Native Node test suite: 53/53 passed (including HTTP integration, DOM double,
  strict schema/state validation and previous regression suite).
- Same-origin HTTP action requests reject unauthorized payload fields, bad
  components/values, wrong branches and stale revisions.
- Simulated contextual inference uses the saved selected fields, approval
  resumes through the dispatcher, late writes are rejected and replay is deterministic.
- Browser client DOM double checks typed number/boolean/choice values, explicit
  action IDs and inert HTML-looking text.
- Standalone simulated server startup verified by the existing test.

## Limitations

Real browser visual/interaction QA remains open: the Chromium launcher exists
but its executable is missing. Strict typecheck not rerun: tsc unavailable.
No live Ollama qualification. No claim of full A2UI protocol compatibility,
model-generated descriptors, sandboxed code execution or persisted workspace layout.
