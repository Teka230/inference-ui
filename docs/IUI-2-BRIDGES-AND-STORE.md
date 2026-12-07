# IUI-2 — Ponts Registry / Connect & Persistance SQLite

## 1. Registry Bridge (`src/registry-bridge.ts`)

- **Autorité préservée** : Inference Registry reste seul décisionnaire sur la compatibilité (`eligible | candidate | unknown | excluded`).
- **Transport loopback fail-closed** : `createHttpRegistryPort` refuse par défaut tout hôte non-loopback (`allowNonLoopback` explicite requis) et supporte `POST /v1/catalog/search` (`IR-4C`) ainsi que `POST /v1/match` (`IR-1`).
- **`verifyProfileEligible(query, profileId)`** : retourne `eligible: true` uniquement si le profil exact est présent dans le scope et qualifié `eligible` sans restriction.

## 2. Connect Bridge & Context Projector (`src/connect-bridge.ts`)

- **Projecteur de contexte (`projectContextSnapshotToConversation`)** :
  - Lit uniquement `snapshot.ancestorNodeIds` (INV-01).
  - Construit un `ConversationContext` conforme à `IC-3C2` : paires alternées `user` / `assistant`, max `128` messages, max `262 144` octets UTF-8, sans octet NUL, avec `includedNodeIds` et `droppedNodeIds` explicites.
- **Cycle d'exécution (`createConnectBridge`)** :
  - `dispatchAndStart` : enregistre le run et synchronise le reçu initial (`authorizing`/`running`/`failed`/`disconnected`).
  - `consumeRunStream` : consomme le flux `ConnectExecutionPort.stream()`, applique les transitions et artefacts (`sha256` vérifié), projette les mutations de surface sous garde **INV-06** (`rejectedSurfaceUpdates` en cas de conflit de révision ou fin de run).
  - `submitApprovalDecision` / `requestInterrupt` : n'inventent jamais localement `approval_decided` ni `cancelled`.
  - `reconcileRun` / `releaseRun` : réconciliation autoritaire depuis `disconnected` et libération après état terminal.

## 3. SQLite Event Store (`src/sqlite-store.ts`)

- Tables `STRICT` (`graphs`, `events`, `checkpoints`), `PRAGMA user_version=1`.
- `attachRuntime(runtime, { checkpointEvery })` persiste automatiquement chaque événement commité avec OCC (`expectedLastSeq: event.seq - 1`).
- `loadGraph()` recharge les événements, vérifie chaque checksum SHA-256, rejoue via `replayEvents()` sans effets externes (**INV-09**) et valide les checkpoints.
