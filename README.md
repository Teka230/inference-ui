# Inference UI (`inference-ui`)

**Provider-neutral, renderer-agnostic non-linear agentic interaction core (IUI-1 through IUI-5B).**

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

The default **Interactive Workspace** (IUI-4) displays two independent
explorations side by side. Pin up to four branches; each has visible surfaces,
its own inference composer, independent live runs/artifacts and branch-local
chat turns. The **Graph inspector** button restores the previous single-branch
Explorer with the DAG, historical forks, explicit convergence and replay.

The architecture branch now includes an interactive `iui-declarative/v1`
surface (IUI-5A/5B). Apply typed local changes to its constraints, then use
**Generate summary** or **Approval demo** to explicitly dispatch inference
with saved contextual fields. **Clear summary** is local-only. The dialect
is IUI-native, not full A2UI compatibility. Model-generated descriptors
and durable workspace layout remain future work.

Try the following in simulated mode:

1. On architecture, enter `approve` and target **Analysis summary**.
2. On prototype, launch a second run targeting **Prototype notes**.
3. While architecture waits for approval, prototype can finish independently.
4. Edit the architecture surface text, Apply, then Approve. The original run
   completes while the newer local surface text is preserved.
5. Record a context turn in either branch without triggering inference.
6. Enter a name and **Converge pinned heads**. A new comparison branch is
   created without modifying source branches. Pin it manually if four slots
   are already occupied.

Run execution and approval still belong to the dispatcher. Simulated outputs
are fixtures, not model-generated answers. Pins are presentation preferences
for the current page, not durable graph state.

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
- [Qualification Report (IUI-4 Interactive Workspace)](docs/QUALIFICATION-IUI-4.md)
- [Qualification Report (IUI-5A/5B)](docs/QUALIFICATION-IUI-5AB.md)
- [ADR-010: Declarative surfaces and actions](docs/adr/ADR-010-declarative-surfaces.md)
- [ADR-009: Multi-branch workspace projection](docs/adr/ADR-009-interactive-workspace.md)

## License

Apache-2.0
