# ADR-009 — Multi-branch workspace projection

Status: accepted for IUI-4.

## Context

IUI-3 provides a single selected branch workspace. The next user-facing
increment must keep independent explorations visible and actionable at once,
without treating a chat turn as the unit of every interaction.

## Decision

- Introduce the read-only, pure `interactive-workspace/v1` projection, containing
  the global DAG and one to four selected branch workspaces from the same
  graph revision. Each panel has branch-local chat turns and existing scope,
  surfaces, runs, artifacts and provenance references.
- The gateway exposes `GET /api/workspace?branch=...&branch=...` on the existing
  loopback trust boundary. No partial snapshots, no implicit mutations, no
  new execution authority. Default selection is the first two non-root
  branches (or the first lane if none exist).
- Client pins, view mode and editor focus are presentation state only.
  Each panel's editor, composer, live monitor and history are independently
  refreshed; changes in branch B do not replace a focused form in A.
- Reuse all existing mutation, run, approval, fork, replay and convergence
  commands. All actions capture their branch or run IDs, not a global
  selected branch. Explicit convergence uses the pinned heads and creates a
  new comparison branch. No automated synthesis or source rewrites.
- Chat turns are optional context records, not fabricated assistant turns.
  Run outputs are reported from the dispatcher. Recording a turn does not
  invoke inference; the separate composer explicitly requests execution.

## Consequences

The UI is renderer-neutral at its core and can later be integrated into
CodPets or another host. The panel layout is not a persisted document, a
drag-and-drop canvas, a native provider session manager or an A2UI runtime.
No provider or core event schemas change. Dynamic code remains metadata only.
