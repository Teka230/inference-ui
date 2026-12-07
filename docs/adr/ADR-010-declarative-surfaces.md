# ADR-010 — Bounded declarative surfaces and explicit contextual actions

Status: accepted for IUI-5A/5B.

The workspace needs interactions beyond a chronological chat without executing
arbitrary generated code. Introduce an optional, versioned IUI-native dialect
`iui-declarative/v1` inspired by declarative UI approaches such as A2UI, not
an implementation of their protocol.

- Descriptors declare scalar fields and component trees. The reducer validates
  initial and subsequent state, including run-originated updates and replay.
- The renderer maps an allowlist to native DOM elements and text nodes only.
  Unknown dialects and code-based surfaces are not executed.
- An explicit action request names the component and the expected surface
  revision; input actions additionally carry their scalar value. The gateway
  resolves the action against the current stored descriptor rather than
  trusting a supplied prompt, patch or destination.
- A local mutation records provenance and never dispatches inference. An
  inference action dispatches through the configured RunDispatcher using only
  declared surface fields as contextual data. Its target is absent or the
  same surface (which must have a text field). Branch lineage context may
  also be used by the dispatcher according to the existing context contract.
- Existing run/approval lifecycle and stale-surface guards remain authoritative.
  The existing general mutation/run APIs are retained for trusted local
  Explorer operations; this is not a per-user authorization boundary.

Bound field, component, nesting, string and prompt sizes. No arbitrary URLs,
scripts, expression language, dynamic imports or model-provided executable
actions. The dialect does not guarantee that a model will treat context text
as inert data; approval and execution controls remain outside the renderer.

Generation/evolution of a descriptor from inference is IUI-5C; durable
presentation preferences are IUI-5D. Legacy surface descriptors remain valid.
