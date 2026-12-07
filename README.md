# Inference UI (`inference-ui`)

**Provider-neutral, renderer-agnostic non-linear agentic interaction core (IUI-1 + IUI-2).**

Inference UI is the third brick of the ecosystem alongside **Inference Registry** (capability discovery & compatibility matching) and **Inference Connect** (execution ports & lifecycle control).

It is **not** a chatbot with branches. It is an event-driven headless interaction engine where multiple exploratory branches share an explicit lineage while owning independent interactions, inference runs, interactive surfaces, and artifacts.

## Core Principles

- **Four distinct fundamental objects**: `InteractionGraph`, `InferenceRunReference`, `SurfaceReference`, and `ArtifactReference` (no forced 1:1 relationship).
- **Non-chatbot-centric**: `chat_turn` is one `InteractionNodeKind` among many (`surface_mutation`, `surface_projection`, `inference_dispatch`, `approval_request`, `approval_decision`, `artifact_emission`, `convergence`, `system_note`).
- **Three UI generation modes**: `SurfaceDescriptor` supports `component-based`, `declarative` (e.g. A2UI-compatible specs), and `code-based` (isolated sandbox metadata) without coupling the core to a renderer or sandbox.
- **Event-driven, durable & replayable**: append-only `InteractionEvent` log, optimistic concurrency control (`revision`), stale-response guard (`INV-06`), SQLite event store (`node:sqlite`), and pure side-effect-free replay (`INV-09`).
- **Respects ecosystem boundaries**: Inference Connect remains authoritative for execution (`ConnectBridge`); Inference Registry remains authoritative for capability discovery (`RegistryBridge`).

## Quick Start

Requires Node.js >= 22.16.0 (zero npm dependencies, native `--experimental-strip-types`).

```sh
npm run explorer
# Optional headless examples and full integration suite (see below)
npm test
npm run example
npm run example:iui2
npm run example:live-ollama
npm run explorer:ollama
```

The simulated Explorer is standalone: clone this repository, use Node >= 22.16.0,
then run `npm run explorer` and open http://127.0.0.1:8790. No model or sibling
repository is loaded in simulated mode.

For `npm test`, the full TypeScript check, and live integration examples, clone
`inference-connect` and `inference-registry` as sibling directories. IUI-3B was
qualified with Connect `28556af` and Registry `3012a91`. The simulated Explorer
alone does not require these repositories.

To exercise a local edit during an inference, select the architecture branch,
start a run with prompt `approve` targeting **Analysis summary**, wait for the
approval request, switch to **Surfaces**, edit the text and Apply. Return to
**Runs & artifacts** and Approve. The simulated run completes; the newer local
surface text remains intact. No real inference is executed in this mode.

Strict TypeScript check (requires `tsc` + `@types/node` available in the environment):

```sh
npm run typecheck
```

## Documentation

- [IUI-1A Ecosystem Audit](docs/AUDIT-IUI-1A.md)
- [Core Contracts & Invariants](docs/CONTRACTS.md)
- [IUI-2 Bridges & SQLite Store](docs/IUI-2-BRIDGES-AND-STORE.md)
- [Open Source References](docs/OSS-REFERENCES.md)
- [Architecture Decision Records](docs/adr/ADR-001-four-fundamental-objects.md)
- [Qualification Report (IUI-1)](docs/QUALIFICATION-IUI-1.md)
- [Qualification Report (IUI-2)](docs/QUALIFICATION-IUI-2.md)
- [Qualification Report (IUI-2B 3-Brick E2E + Live Ollama)](docs/QUALIFICATION-IUI-2B-E2E.md)
- [Qualification Report (IUI-3 Projection & Explorer)](docs/QUALIFICATION-IUI-3.md)
- [Qualification Report (IUI-3B Explorer Hardening)](docs/QUALIFICATION-IUI-3B.md)

## License

Apache-2.0
